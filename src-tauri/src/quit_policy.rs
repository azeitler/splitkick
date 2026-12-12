//! When Splitkick quits, stays in the background, or asks first.
//!
//! Pure functions, so every quit path is tested here. The callers are
//! `RunEvent::ExitRequested` in `lib.rs`, the app menu's Quit (`app_menu.rs`)
//! and the tray's Quit (`tray.rs`). A macOS logout or shutdown sends
//! `terminate:` straight to the app and passes none of them, so it never waits
//! on a dialog. See docs/developer/background-running.md.

/// The `close_window_action` and `quit_with_schedules` preference values.
pub(crate) const BACKGROUND: &str = "background";
pub(crate) const QUIT: &str = "quit";

#[derive(Debug, PartialEq)]
pub(crate) enum ExitAction {
    Quit,
    HideForSessions,
    StayInBackground,
}

/// Whether closing the last window keeps the app running. `preference` is
/// `close_window_action`: unset keeps it running while a schedule is enabled.
/// With no way back (Linux, or Windows with no tray icon) the app always quits.
pub(crate) fn stays_in_background(
    preference: Option<&str>,
    schedules_enabled: bool,
    has_way_back: bool,
) -> bool {
    has_way_back
        && match preference {
            Some(BACKGROUND) => true,
            Some(QUIT) => false,
            _ => schedules_enabled,
        }
}

/// What to do when Tauri is about to exit. `code` is `None` when the last
/// window closed and `Some` for an explicit `app.exit`.
///
/// - `quit_authorised`: a Quit that already passed its checks, or a relaunch.
/// - `background_requested`: the user chose "Keep running in background".
pub(crate) fn exit_action(
    code: Option<i32>,
    quit_authorised: bool,
    background_requested: bool,
    nonsurvivable_sessions: bool,
    keep_running: bool,
) -> ExitAction {
    if quit_authorised {
        ExitAction::Quit
    } else if background_requested {
        ExitAction::StayInBackground
    } else if nonsurvivable_sessions {
        ExitAction::HideForSessions
    } else if code.is_none() && keep_running {
        ExitAction::StayInBackground
    } else {
        ExitAction::Quit
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum QuitSource {
    /// The app menu's Quit, or Cmd+Q. Only macOS has an app menu
    /// (`app_menu.rs`); elsewhere only the tests build this variant.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    AppMenu,
    /// The tray's Quit. Always the sure way out: it ignores the remembered
    /// Cmd+Q answer, but warns about schedules and sessions.
    Tray,
}

#[derive(Debug, PartialEq)]
pub(crate) enum QuitDecision {
    Quit,
    GoToBackground,
    Ask(QuitQuestion),
}

/// One dialog for every reason to stop and ask.
#[derive(Debug, PartialEq)]
pub(crate) struct QuitQuestion {
    /// Enabled schedules stop firing.
    pub schedules: bool,
    /// Runs that do not survive a quit are interrupted.
    pub sessions: bool,
    /// Offer "Keep running in background" and "Don't ask again".
    pub offer_background: bool,
}

pub(crate) fn quit_decision(
    source: QuitSource,
    schedules_enabled: bool,
    nonsurvivable_sessions: bool,
    remembered: Option<&str>,
    has_way_back: bool,
) -> QuitDecision {
    let schedules = schedules_enabled && has_way_back;
    let ask = |schedules: bool, offer_background: bool| {
        if schedules || nonsurvivable_sessions {
            QuitDecision::Ask(QuitQuestion {
                schedules,
                sessions: nonsurvivable_sessions,
                offer_background,
            })
        } else {
            QuitDecision::Quit
        }
    };
    match source {
        QuitSource::Tray => ask(schedules, false),
        QuitSource::AppMenu if !schedules => ask(false, false),
        // The process stays, so running sessions keep going: no dialog.
        QuitSource::AppMenu if remembered == Some(BACKGROUND) => QuitDecision::GoToBackground,
        QuitSource::AppMenu if remembered == Some(QUIT) => ask(false, false),
        QuitSource::AppMenu => ask(true, true),
    }
}

/// The dialog text. `product` is the app name.
pub(crate) fn question_text(question: &QuitQuestion, product: &str) -> (String, String) {
    let title = if question.schedules {
        format!("Quit {product}?")
    } else {
        "Sessions are still running".to_string()
    };
    let mut lines = Vec::new();
    if question.schedules {
        lines.push(format!(
            "Schedules will not run until you open {product} again."
        ));
    }
    if question.sessions {
        lines.push(
            "One or more sessions are actively processing. Quitting now will interrupt them."
                .to_string(),
        );
    }
    (title, lines.join("\n\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unset_preference_stays_only_with_schedules() {
        assert!(stays_in_background(None, true, true));
        assert!(!stays_in_background(None, false, true));
    }

    #[test]
    fn explicit_background_stays_without_schedules() {
        assert!(stays_in_background(Some(BACKGROUND), false, true));
    }

    #[test]
    fn explicit_quit_quits_with_schedules() {
        assert!(!stays_in_background(Some(QUIT), true, true));
    }

    #[test]
    fn no_way_back_always_quits() {
        assert!(!stays_in_background(Some(BACKGROUND), true, false));
        assert!(!stays_in_background(None, true, false));
    }

    #[test]
    fn closing_the_last_window_stays_in_background() {
        assert_eq!(
            exit_action(None, false, false, false, true),
            ExitAction::StayInBackground
        );
    }

    #[test]
    fn closing_the_last_window_without_keep_running_quits() {
        assert_eq!(
            exit_action(None, false, false, false, false),
            ExitAction::Quit
        );
    }

    #[test]
    fn an_unauthorised_explicit_exit_is_not_kept() {
        assert_eq!(
            exit_action(Some(0), false, false, false, true),
            ExitAction::Quit
        );
    }

    #[test]
    fn a_running_session_still_hides_the_windows() {
        assert_eq!(
            exit_action(None, false, false, true, true),
            ExitAction::HideForSessions
        );
    }

    #[test]
    fn an_authorised_quit_wins_over_everything() {
        assert_eq!(
            exit_action(Some(0), true, true, true, true),
            ExitAction::Quit
        );
    }

    /// `relaunch_app` authorises its exit: a restart to update never hides
    /// the windows, even while a session runs.
    #[test]
    fn a_relaunch_quits_while_a_session_runs() {
        assert_eq!(
            exit_action(Some(0), true, false, true, false),
            ExitAction::Quit
        );
    }

    #[test]
    fn keep_running_in_background_stays_without_schedules() {
        assert_eq!(
            exit_action(None, false, true, true, false),
            ExitAction::StayInBackground
        );
    }

    fn asked(schedules: bool, sessions: bool, offer_background: bool) -> QuitDecision {
        QuitDecision::Ask(QuitQuestion {
            schedules,
            sessions,
            offer_background,
        })
    }

    #[test]
    fn cmd_q_without_schedules_or_sessions_quits() {
        assert_eq!(
            quit_decision(QuitSource::AppMenu, false, false, None, true),
            QuitDecision::Quit
        );
    }

    #[test]
    fn cmd_q_with_sessions_only_keeps_the_sessions_dialog() {
        assert_eq!(
            quit_decision(QuitSource::AppMenu, false, true, None, true),
            asked(false, true, false)
        );
    }

    #[test]
    fn cmd_q_with_schedules_asks_once_with_both_reasons() {
        assert_eq!(
            quit_decision(QuitSource::AppMenu, true, false, None, true),
            asked(true, false, true)
        );
        assert_eq!(
            quit_decision(QuitSource::AppMenu, true, true, None, true),
            asked(true, true, true)
        );
    }

    #[test]
    fn cmd_q_remembered_background_goes_to_background() {
        assert_eq!(
            quit_decision(QuitSource::AppMenu, true, true, Some(BACKGROUND), true),
            QuitDecision::GoToBackground
        );
    }

    #[test]
    fn cmd_q_remembered_quit_still_warns_about_sessions() {
        assert_eq!(
            quit_decision(QuitSource::AppMenu, true, false, Some(QUIT), true),
            QuitDecision::Quit
        );
        assert_eq!(
            quit_decision(QuitSource::AppMenu, true, true, Some(QUIT), true),
            asked(false, true, false)
        );
    }

    #[test]
    fn tray_quit_ignores_the_remembered_answer_but_warns() {
        assert_eq!(
            quit_decision(QuitSource::Tray, true, false, Some(BACKGROUND), true),
            asked(true, false, false)
        );
        assert_eq!(
            quit_decision(QuitSource::Tray, true, true, None, true),
            asked(true, true, false)
        );
        assert_eq!(
            quit_decision(QuitSource::Tray, false, false, None, true),
            QuitDecision::Quit
        );
    }

    #[test]
    fn schedules_do_not_count_without_a_way_back() {
        assert_eq!(
            quit_decision(QuitSource::AppMenu, true, false, None, false),
            QuitDecision::Quit
        );
    }

    #[test]
    fn the_dialog_names_every_reason() {
        let (title, text) = question_text(
            &QuitQuestion {
                schedules: true,
                sessions: true,
                offer_background: true,
            },
            "Splitkick",
        );
        assert_eq!(title, "Quit Splitkick?");
        assert!(text.contains("Schedules will not run until you open Splitkick again."));
        assert!(text.contains("interrupt them"));
    }
}
