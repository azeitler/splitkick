//! The last moments before a restart or a quit (#183).
//!
//! A message is safe once its run has a saved process (the next start follows
//! it) or has ended. Between "accepted" and "the CLI runs" it is not: the
//! process would take it along. So every exit first stops new sends, then
//! waits, with a limit, until no send is left in that window.
//!
//! Lock order: this lock is always the innermost one. It is taken under the
//! send slots and under the metadata lock, and takes no other lock itself.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use serde_json::Value;

/// How long a send may hold up the restart. Below the 20 s that systemd gives
/// the server to stop (`TimeoutStopSec`).
const LIMIT: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_millis(50);

/// The answer to a send that comes too late. The frontend puts the message
/// into the queue when it reads this (`isDuplicateSendError` in chat.ts).
pub(crate) const REFUSED: &str =
    "Splitkick is about to restart. The message was not sent; it can be sent after the restart.";

pub(crate) static RESTART_HOLD: Lazy<RestartHold> = Lazy::new(RestartHold::default);

#[derive(Default)]
struct State {
    /// Set while sends are held: when the wait gives up.
    deadline: Option<Instant>,
    /// Messages that left a queue and that no send has claimed yet, by session.
    handed_out: HashMap<String, (Instant, Value)>,
}

#[derive(Default)]
pub(crate) struct RestartHold(Mutex<State>);

impl RestartHold {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
    }

    pub(crate) fn is_held(&self) -> bool {
        self.state().deadline.is_some()
    }

    /// The restart does not happen: sends are allowed again.
    pub(crate) fn release(&self) {
        self.state().deadline = None;
    }

    /// Take a message out of a queue, to send it. False while sends are held:
    /// it must stay in the queue.
    pub(crate) fn hand_out(&self, session_id: &str, message: &Value) -> bool {
        let mut state = self.state();
        if state.deadline.is_some() {
            return false;
        }
        state
            .handed_out
            .insert(session_id.to_string(), (Instant::now(), message.clone()));
        true
    }

    /// The handed-out message that this send carries. Call it once the send
    /// owns its slot, so the message is never out of sight.
    pub(crate) fn claim(
        &self,
        session_id: &str,
        carries: impl FnOnce(&Value) -> bool,
    ) -> Option<Value> {
        let mut state = self.state();
        if !carries(&state.handed_out.get(session_id)?.1) {
            return None;
        }
        state.handed_out.remove(session_id).map(|(_, value)| value)
    }

    /// The message is back in a queue.
    pub(crate) fn put_back(&self, session_id: &str) {
        self.state().handed_out.remove(session_id);
    }

    /// Sessions whose handed-out message no send has claimed. A client that
    /// went away with one counts for a limited time only.
    pub(crate) fn handed_out_sessions(&self) -> Vec<String> {
        let mut state = self.state();
        state.handed_out.retain(|_, (at, _)| at.elapsed() < LIMIT);
        state.handed_out.keys().cloned().collect()
    }

    /// Hold new sends and wait until `pending` finds none. False when the
    /// limit is over first. A second exit path does not wait again.
    pub(crate) fn wait(&self, pending: impl Fn() -> Vec<String>) -> bool {
        self.wait_for(LIMIT, pending)
    }

    fn wait_for(&self, limit: Duration, pending: impl Fn() -> Vec<String>) -> bool {
        let deadline = *self
            .state()
            .deadline
            .get_or_insert_with(|| Instant::now() + limit);
        let mut waited = false;
        loop {
            let sessions = pending();
            if sessions.is_empty() {
                if waited {
                    log::info!("[Restart] every accepted message has its process");
                }
                return true;
            }
            if Instant::now() >= deadline {
                log::warn!("[Restart] still starting; the restart goes on: {sessions:?}");
                return false;
            }
            if !waited {
                log::info!("[Restart] waiting for messages that are starting: {sessions:?}");
                waited = true;
            }
            std::thread::sleep(POLL);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::Cell;

    #[test]
    fn nothing_to_wait_for_returns_at_once_and_holds_new_sends() {
        let hold = RestartHold::default();
        assert!(!hold.is_held());
        let started = Instant::now();
        assert!(hold.wait(Vec::new));
        assert!(started.elapsed() < POLL);
        assert!(hold.is_held());
        hold.release();
        assert!(!hold.is_held());
    }

    #[test]
    fn waits_until_the_send_has_its_process() {
        let hold = RestartHold::default();
        let polls = Cell::new(0);
        assert!(hold.wait(|| {
            polls.set(polls.get() + 1);
            if polls.get() < 4 {
                vec!["s".to_string()]
            } else {
                Vec::new()
            }
        }));
        assert_eq!(polls.get(), 4);
    }

    #[test]
    fn a_hanging_send_blocks_only_until_the_limit_and_only_once() {
        let hold = RestartHold::default();
        let hangs = || vec!["s".to_string()];
        let started = Instant::now();
        assert!(!hold.wait_for(Duration::from_millis(200), hangs));
        assert!(started.elapsed() >= Duration::from_millis(200));
        let again = Instant::now();
        assert!(!hold.wait_for(Duration::from_secs(60), hangs));
        assert!(again.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn a_handed_out_message_counts_until_its_send_claims_it() {
        let hold = RestartHold::default();
        assert!(hold.hand_out("s", &json!({"id": "a"})));
        assert_eq!(hold.handed_out_sessions(), ["s"]);
        // Another message of the session does not take it.
        assert_eq!(hold.claim("s", |m| m["id"] == "b"), None);
        assert_eq!(
            hold.claim("s", |m| m["id"] == "a"),
            Some(json!({"id": "a"}))
        );
        assert!(hold.handed_out_sessions().is_empty());

        assert!(hold.hand_out("s", &json!({"id": "c"})));
        hold.put_back("s");
        assert!(hold.handed_out_sessions().is_empty());
    }

    #[test]
    fn a_held_queue_hands_nothing_out() {
        let hold = RestartHold::default();
        hold.wait(Vec::new);
        assert!(!hold.hand_out("s", &json!({"id": "a"})));
        assert!(hold.handed_out_sessions().is_empty());
    }
}
