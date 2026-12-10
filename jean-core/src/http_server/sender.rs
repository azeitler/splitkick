//! "Sent by" attribution for prompts from remote clients.
//!
//! The WebSocket and `/api/invoke` handlers run each command inside
//! [`with_peer`], which holds the TCP peer address of the connection. A
//! command that records its sender (today: `send_chat_message`) calls
//! [`current_sent_by`]. Only a direct tailnet peer (`100.64.0.0/10`,
//! `fd7a:115c:a1e0::/48`) is looked up, with `tailscale whois`. WireGuard
//! binds these addresses to a node key, so the answer is reliable.
//!
//! Fails closed: loopback (`tailscale serve`, Cloudflare Tunnel, this
//! machine), LAN peers, a missing CLI, a timeout or an error all give
//! `None`. Headers are never read. The identity is a label only; it never
//! decides access (the token check is unchanged).
//! Background: `docs/developer/tailscale-identity.md`.

use std::collections::HashMap;
use std::future::Future;
use std::net::IpAddr;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use crate::chat::types::SentBy;

use super::server::{is_tailscale_ipv4, is_tailscale_ipv6};

/// A send waits at most this long for a lookup that is not cached yet.
const WHOIS_TIMEOUT: Duration = Duration::from_secs(3);
/// A tailnet IP can move to another node, so answers expire.
const FOUND_TTL: Duration = Duration::from_secs(5 * 60);
/// A failed lookup is retried after this, not on every send.
const MISS_TTL: Duration = Duration::from_secs(30);

tokio::task_local! {
    static PEER_IP: Option<IpAddr>;
}

type Cache = HashMap<IpAddr, (Instant, Option<SentBy>)>;
static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// Run `f` with `peer` as the connection's peer address.
pub async fn with_peer<F: Future>(peer: Option<IpAddr>, f: F) -> F::Output {
    PEER_IP.scope(peer, f).await
}

/// The sender of the command that runs now. `None` outside [`with_peer`]
/// (native app, MCP, schedules) and for every peer that is not a tailnet
/// address.
pub async fn current_sent_by() -> Option<SentBy> {
    let peer = PEER_IP.try_with(|peer| *peer).ok().flatten()?;
    lookup(peer).await
}

/// The sender of a `send_chat_message` with text `message`. A queued message
/// that a client dequeued (`queued_message_id`) keeps the sender the server
/// stored when it was queued, also when it was queued without one, but only
/// when the send carries the stored text: the client names the message, it
/// cannot attach the sender to other text. Any other send gets the
/// connection's sender.
pub async fn sent_by_for_send(queued_message_id: Option<&str>, message: &str) -> Option<SentBy> {
    let stored = queued_message_id.and_then(|id| crate::chat::take_dequeued_sender(id, message));
    match stored {
        Some(stored) => stored,
        None => current_sent_by().await,
    }
}

/// The peer address of a new request or connection. Starts its lookup in
/// the background, so a later send finds it cached and does not wait.
/// Used by every handler that runs commands (`/ws`, `/api/invoke`).
pub fn connection_peer(addr: std::net::SocketAddr) -> Option<IpAddr> {
    let peer = addr.ip();
    prewarm_with(peer, |ip| super::tailscale::whois(ip, WHOIS_TIMEOUT));
    Some(peer)
}

fn prewarm_with<W>(peer: IpAddr, whois: W)
where
    W: FnOnce(IpAddr) -> Result<Option<SentBy>, String> + Send + 'static,
{
    // Cached or not a tailnet address: nothing to do, no task.
    if !is_tailnet(peer) || cached(peer.to_canonical()).is_some() {
        return;
    }
    tokio::spawn(async move {
        lookup_with(peer, whois).await;
    });
}

fn is_tailnet(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v4) => is_tailscale_ipv4(v4),
        IpAddr::V6(v6) => is_tailscale_ipv6(v6),
    }
}

async fn lookup(peer: IpAddr) -> Option<SentBy> {
    lookup_with(peer, |ip| super::tailscale::whois(ip, WHOIS_TIMEOUT)).await
}

async fn lookup_with<W>(peer: IpAddr, whois: W) -> Option<SentBy>
where
    W: FnOnce(IpAddr) -> Result<Option<SentBy>, String> + Send + 'static,
{
    let peer = peer.to_canonical();
    if !is_tailnet(peer) {
        return None;
    }
    if let Some(cached) = cached(peer) {
        return cached;
    }
    let found = match tokio::task::spawn_blocking(move || whois(peer)).await {
        Ok(Ok(found)) => found,
        Ok(Err(e)) => {
            log::warn!("[Sender] tailscale whois failed: {e}");
            None
        }
        Err(e) => {
            log::warn!("[Sender] tailscale whois task failed: {e}");
            None
        }
    };
    if let Ok(mut cache) = CACHE.lock() {
        cache.insert(peer, (Instant::now(), found.clone()));
    }
    found
}

/// `Some(answer)` when a fresh answer is cached, `None` when a lookup is due.
fn cached(peer: IpAddr) -> Option<Option<SentBy>> {
    let cache = CACHE.lock().ok()?;
    let (at, found) = cache.get(&peer)?;
    let ttl = if found.is_some() { FOUND_TTL } else { MISS_TTL };
    (at.elapsed() < ttl).then(|| found.clone())
}

/// Put an answer into the cache (tests in other modules).
#[cfg(test)]
pub(crate) fn seed_for_test(peer: IpAddr, sent_by: Option<SentBy>) {
    if let Ok(mut cache) = CACHE.lock() {
        cache.insert(peer.to_canonical(), (Instant::now(), sent_by));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    fn alice() -> SentBy {
        SentBy {
            login: Some("alice@example.com".to_string()),
            display_name: Some("Alice Example".to_string()),
            device: "laptop".to_string(),
            tags: vec![],
        }
    }

    #[test]
    fn only_tailnet_addresses_count() {
        assert!(is_tailnet("100.64.0.1".parse().unwrap()));
        assert!(is_tailnet("100.127.255.254".parse().unwrap()));
        assert!(is_tailnet("fd7a:115c:a1e0::1".parse().unwrap()));
        // IPv4-mapped IPv6 from a dual-stack listener.
        assert!(is_tailnet("::ffff:100.64.0.1".parse().unwrap()));
        assert!(!is_tailnet("127.0.0.1".parse().unwrap()));
        assert!(!is_tailnet("::1".parse().unwrap()));
        assert!(!is_tailnet("192.168.1.10".parse().unwrap()));
        assert!(!is_tailnet("100.128.0.1".parse().unwrap()));
    }

    #[tokio::test]
    async fn loopback_is_never_looked_up() {
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        let found = lookup_with("127.0.0.1".parse().unwrap(), move |_| {
            counter.fetch_add(1, Ordering::SeqCst);
            Ok(Some(alice()))
        })
        .await;
        assert_eq!(found, None);
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn tailnet_peer_is_looked_up_once_and_cached() {
        let peer: IpAddr = "100.64.10.1".parse().unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        for _ in 0..2 {
            let counter = calls.clone();
            let found = lookup_with(peer, move |_| {
                counter.fetch_add(1, Ordering::SeqCst);
                Ok(Some(alice()))
            })
            .await;
            assert_eq!(found, Some(alice()));
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn prewarm_caches_a_tailnet_peer_for_the_next_send() {
        let peer: IpAddr = "100.64.10.3".parse().unwrap();
        let (done_tx, done_rx) = tokio::sync::oneshot::channel();
        prewarm_with(peer, move |_| {
            let _ = done_tx.send(());
            Ok(Some(alice()))
        });
        done_rx.await.unwrap();
        // The lookup task stores its answer right after whois returns.
        for _ in 0..100 {
            if cached(peer).is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        // The send finds it cached: whois does not run again.
        let found = lookup_with(peer, |_| panic!("whois must not run again")).await;
        assert_eq!(found, Some(alice()));
    }

    #[tokio::test]
    async fn prewarm_skips_loopback() {
        prewarm_with("127.0.0.1".parse().unwrap(), |_| {
            panic!("whois must not run for loopback")
        });
        tokio::task::yield_now().await;
    }

    #[tokio::test]
    async fn a_failed_whois_gives_no_sender() {
        let found = lookup_with("100.64.10.2".parse().unwrap(), |_| {
            Err("timeout: no answer".to_string())
        })
        .await;
        assert_eq!(found, None);
    }

    #[tokio::test]
    async fn no_peer_scope_gives_no_sender() {
        assert_eq!(current_sent_by().await, None);
        assert_eq!(with_peer(None, current_sent_by()).await, None);
        let loopback = Some("127.0.0.1".parse().unwrap());
        assert_eq!(with_peer(loopback, current_sent_by()).await, None);
    }
}
