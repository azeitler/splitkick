use axum::extract::ws::{Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::net::IpAddr;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::sync::{broadcast, mpsc};

use super::dispatch::dispatch_command;
use super::{WsBroadcaster, WsEvent};

/// Commands that must preserve WebSocket receive order.
///
/// Terminal input is the critical case: xterm.js emits small `onData` chunks
/// that the browser forwards as independent `terminal_write` invokes. If each
/// invoke is spawned as an independent task, those tasks can race for the PTY
/// writer lock and reorder typed characters (e.g. `hello world` → `hewollo ld`).
fn command_must_run_in_ws_order(command: &str) -> bool {
    matches!(command, "terminal_write")
}

/// Compression a client asked for with `?compress=` on the WebSocket URL.
///
/// tungstenite has no permessage-deflate, so large command responses are
/// gzipped by hand and sent as binary frames. Small frames stay text: they
/// gain little, and the client handles text without an async step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WsCompression {
    Off,
    Gzip,
}

impl WsCompression {
    pub fn from_query(value: Option<&str>) -> Self {
        match value {
            Some("gzip") => Self::Gzip,
            _ => Self::Off,
        }
    }
}

/// Responses at or above this size are gzipped for a client that asked.
/// JSON shrinks 5-10x; a session window (80 KB) or a session list (500 KB)
/// is most of a remote client's traffic.
const COMPRESS_MIN_BYTES: usize = 8 * 1024;

/// Turn a serialized response into the frame to send.
fn encode_response(json: String, compression: WsCompression) -> Message {
    if compression == WsCompression::Gzip && json.len() >= COMPRESS_MIN_BYTES {
        use std::io::Write;
        let mut encoder = flate2::write::GzEncoder::new(
            Vec::with_capacity(json.len() / 4),
            flate2::Compression::fast(),
        );
        if encoder.write_all(json.as_bytes()).is_ok() {
            if let Ok(bytes) = encoder.finish() {
                return Message::Binary(bytes.into());
            }
        }
    }
    Message::Text(json.into())
}

async fn dispatch_invoke_response(
    app: AppHandle,
    id: String,
    command: String,
    args: Value,
    peer: Option<IpAddr>,
) -> InvokeResponse {
    match super::sender::with_peer(peer, dispatch_command(&app, &command, args)).await {
        Ok(data) => InvokeResponse {
            msg_type: "response".to_string(),
            id,
            data: Some(data),
            error: None,
        },
        Err(err) => InvokeResponse {
            msg_type: "error".to_string(),
            id,
            data: None,
            error: Some(err),
        },
    }
}

fn spawn_dispatch_response(
    app: AppHandle,
    id: String,
    command: String,
    args: Value,
    tx: mpsc::UnboundedSender<Message>,
    compression: WsCompression,
    peer: Option<IpAddr>,
) {
    // Every command runs on the blocking pool. Most dispatch targets are
    // `async fn`s that still do synchronous work: git/CLI processes, file I/O,
    // and the global std `PROJECTS_LOCK` in `projects::storage`. On the async
    // runtime, a burst of such commands (a remote client with many projects
    // connecting) blocks every tokio worker, and the WebSocket loop stops
    // sending heartbeats and responses until the burst drains.
    tokio::task::spawn_blocking(move || {
        let resp =
            tauri::async_runtime::block_on(dispatch_invoke_response(app, id, command, args, peer));
        if let Ok(json) = serde_json::to_string(&resp) {
            let _ = tx.send(encode_response(json, compression));
        }
    });
}

/// Spawn a command that must preserve WebSocket receive order.
///
/// Each task waits for the previous ordered task before dispatching, so
/// independent PTY writer lock acquisitions cannot reorder input chunks.
/// The connection select loop stays free for heartbeats and broadcast events
/// (unlike awaiting dispatch inline in the receive arm).
fn spawn_ordered_dispatch_response(
    app: AppHandle,
    id: String,
    command: String,
    args: Value,
    tx: mpsc::UnboundedSender<Message>,
    previous: Option<tokio::task::JoinHandle<()>>,
    compression: WsCompression,
    peer: Option<IpAddr>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        if let Some(previous) = previous {
            // A cancelled/panicked predecessor must not drop subsequent ordered
            // input forever — continue the chain regardless of join outcome.
            let _ = previous.await;
        }
        let resp = dispatch_invoke_response(app, id, command, args, peer).await;
        if let Ok(json) = serde_json::to_string(&resp) {
            let _ = tx.send(encode_response(json, compression));
        }
    })
}

/// Route a client invoke: ordered commands chain serially; everything else
/// dispatches independently so long-running work cannot block the WS loop.
fn dispatch_client_invoke(
    app: &AppHandle,
    id: String,
    command: String,
    args: Value,
    resp_tx: &mpsc::UnboundedSender<Message>,
    ordered_tail: &mut Option<tokio::task::JoinHandle<()>>,
    compression: WsCompression,
    peer: Option<IpAddr>,
) {
    if command_must_run_in_ws_order(&command) {
        *ordered_tail = Some(spawn_ordered_dispatch_response(
            app.clone(),
            id,
            command,
            args,
            resp_tx.clone(),
            ordered_tail.take(),
            compression,
            peer,
        ));
    } else {
        spawn_dispatch_response(
            app.clone(),
            id,
            command,
            args,
            resp_tx.clone(),
            compression,
            peer,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_input_writes_run_in_websocket_order() {
        assert!(command_must_run_in_ws_order("terminal_write"));
        assert!(!command_must_run_in_ws_order("terminal_resize"));
        assert!(!command_must_run_in_ws_order("create_session"));
    }

    #[test]
    fn compression_is_opt_in_per_query() {
        assert_eq!(WsCompression::from_query(Some("gzip")), WsCompression::Gzip);
        assert_eq!(WsCompression::from_query(None), WsCompression::Off);
        assert_eq!(WsCompression::from_query(Some("br")), WsCompression::Off);
    }

    #[test]
    fn large_responses_are_gzipped_for_clients_that_ask() {
        use std::io::Read;
        let large = format!(
            r#"{{"type":"response","id":"1","data":"{}"}}"#,
            "x".repeat(20_000)
        );

        let Message::Binary(bytes) = encode_response(large.clone(), WsCompression::Gzip) else {
            panic!("large response must be a binary gzip frame");
        };
        assert!(bytes.len() < large.len() / 10);
        let mut text = String::new();
        flate2::read::GzDecoder::new(&bytes[..])
            .read_to_string(&mut text)
            .unwrap();
        assert_eq!(text, large);

        // Old clients never get binary frames.
        assert!(matches!(
            encode_response(large, WsCompression::Off),
            Message::Text(_)
        ));
        // Small responses stay text: no async step on the client.
        assert!(matches!(
            encode_response(r#"{"type":"response"}"#.into(), WsCompression::Gzip),
            Message::Text(_)
        ));
    }
}

/// Typed client message parsed from JSON with `"type"` tag.
#[derive(Deserialize)]
#[serde(tag = "type")]
enum WsClientMessage {
    /// Standard command invocation: `{ type: "invoke", id, command, args }`.
    #[serde(rename = "invoke")]
    Invoke {
        id: String,
        command: String,
        #[serde(default)]
        args: Value,
    },
    /// Request buffered terminal events after a full page refresh.
    #[serde(rename = "terminal_replay")]
    TerminalReplay { terminal_id: String, last_seq: u64 },
}

/// Legacy invoke request without `type` field (backwards compat).
#[derive(Deserialize)]
struct InvokeRequest {
    id: String,
    command: String,
    #[serde(default)]
    args: Value,
}

#[derive(Serialize)]
struct InvokeResponse {
    #[serde(rename = "type")]
    msg_type: String,
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// Handle a single WebSocket connection.
///
/// Architecture (optimised for multi-client streaming):
///
/// 1. **No event forwarder task** — the main select loop reads directly from
///    the broadcast channel, eliminating the intermediate mpsc hop.
///
/// 2. **Command dispatch is spawned** as separate tokio tasks so it never
///    blocks event delivery. Responses come back via an unbounded channel.
///    Order-sensitive commands (`terminal_write`) chain through
///    `spawn_ordered_dispatch_response` so receive order is preserved without
///    awaiting inline in the select loop.
///
/// 3. **Batched writes** — after receiving the first message, we drain
///    additional pending messages with `try_recv()` and write them all with
///    `SinkExt::feed()` before a single `SinkExt::flush()`.
///
/// 4. **Events are pre-serialized** (`Arc<str>`) in the broadcast channel,
///    so no per-client JSON work is needed here.
pub async fn handle_ws_connection(
    socket: WebSocket,
    app: AppHandle,
    mut event_rx: broadcast::Receiver<WsEvent>,
    compression: WsCompression,
    peer: Option<IpAddr>,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();

    // Channel for command dispatch responses. Unbounded because command
    // responses are infrequent (user-initiated) and must never be dropped.
    let (resp_tx, mut resp_rx) = mpsc::unbounded_channel::<Message>();

    // Tail of the per-connection ordered-command chain. Only `terminal_write`
    // (and any future `command_must_run_in_ws_order` entries) use this; other
    // commands still fan out independently.
    let mut ordered_dispatch_tail: Option<tokio::task::JoinHandle<()>> = None;

    // Heartbeat: server-driven protocol ping every PING_INTERVAL. If no
    // inbound traffic (pong, text, ping) for PONG_TIMEOUT, treat connection as
    // dead and break — the client reloads and performs a fresh bootstrap.
    //
    // Also send an app-level heartbeat text frame. Browser JS does not expose
    // protocol ping/pong frames to `WebSocket.onmessage`, so the frontend
    // liveness watchdog needs a normal message during otherwise-idle terminal
    // sessions. Without this, web access reloads every ~50s of no app events.
    const PING_INTERVAL: Duration = Duration::from_secs(20);
    const PONG_TIMEOUT: Duration = Duration::from_secs(45);
    const APP_HEARTBEAT_JSON: &str = r#"{"type":"heartbeat"}"#;
    let mut ping_interval = tokio::time::interval(PING_INTERVAL);
    ping_interval.tick().await; // skip immediate fire
    let mut last_inbound = Instant::now();

    // Main loop — four event sources, never blocks on command dispatch.
    loop {
        tokio::select! {
            // Biased, client messages first: after the workers were busy, the
            // tick and the client's pong can be ready at once. An unbiased
            // pick could run the idle check before reading the pong and drop
            // a client that answered.
            biased;

            // ── Incoming command from client ──────────────────────────
            msg = ws_rx.next() => {
                last_inbound = Instant::now();
                match msg {
                    Some(Ok(Message::Text(text))) => {
                        match serde_json::from_str::<WsClientMessage>(&text) {
                            Ok(WsClientMessage::Invoke { id, command, args }) => {
                                dispatch_client_invoke(
                                    &app,
                                    id,
                                    command,
                                    args,
                                    &resp_tx,
                                    &mut ordered_dispatch_tail,
                                    compression,
                                    peer,
                                );
                            }
                            Ok(WsClientMessage::TerminalReplay { terminal_id, last_seq }) => {
                                // Restore terminal output after a full page refresh.
                                // Batch feed+single flush (same coalescing as live
                                // event delivery) instead of one flush per event.
                                if let Some(broadcaster) = app.try_state::<WsBroadcaster>() {
                                    let events = broadcaster.replay_terminal_events(&terminal_id, last_seq);
                                    if feed_terminal_replay(&mut ws_tx, events).await.is_err() {
                                        break;
                                    }
                                }
                            }
                            Err(e) => {
                                // Try legacy format (no "type" field — old clients send bare invoke)
                                match serde_json::from_str::<InvokeRequest>(&text) {
                                    Ok(req) => {
                                        dispatch_client_invoke(
                                            &app,
                                            req.id,
                                            req.command,
                                            req.args,
                                            &resp_tx,
                                            &mut ordered_dispatch_tail,
                                            compression,
                                            peer,
                                        );
                                    }
                                    Err(_) => {
                                        let resp = InvokeResponse {
                                            msg_type: "error".to_string(),
                                            id: "unknown".to_string(),
                                            data: None,
                                            error: Some(format!("Invalid request: {e}")),
                                        };
                                        if let Ok(json) = serde_json::to_string(&resp) {
                                            if ws_tx.send(Message::Text(json.into())).await.is_err() {
                                                break;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(Message::Ping(data))) => {
                        if ws_tx.send(Message::Pong(data)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) => {} // liveness already bumped above
                    _ => {} // Ignore binary
                }
            }

            // ── Heartbeat tick ───────────────────────────────────────
            _ = ping_interval.tick() => {
                if last_inbound.elapsed() > PONG_TIMEOUT {
                    log::warn!("WS client idle > {PONG_TIMEOUT:?}, dropping connection");
                    break;
                }
                if ws_tx.send(Message::Ping(vec![].into())).await.is_err() {
                    break;
                }
                if ws_tx
                    .send(Message::Text(APP_HEARTBEAT_JSON.into()))
                    .await
                    .is_err()
                {
                    break;
                }
            }

            // ── Command response from a spawned dispatch task ────────
            Some(frame) = resp_rx.recv() => {
                // Feed this response then drain any other pending messages.
                if feed_and_drain(&mut ws_tx, &mut event_rx, &mut resp_rx, frame).await.is_err() {
                    break;
                }
            }

            // ── Broadcast event (direct from broadcast channel) ──────
            result = event_rx.recv() => {
                match result {
                    Ok(first_event) => {
                        if feed_and_drain(&mut ws_tx, &mut event_rx, &mut resp_rx, Message::Text(first_event.json.to_string().into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(n)) => {
                        log::warn!("WS client lagged, skipped {n} events");
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }

    log::trace!("WebSocket client disconnected");
}

/// Maximum additional messages to drain after the first in a single flush cycle.
const DRAIN_MAX: usize = 32;

/// Feed the first message, then non-blocking drain up to `DRAIN_MAX` more
/// pending messages from both the broadcast and command response channels.
/// Finishes with a single `flush()` to coalesce into fewer syscalls.
async fn feed_and_drain(
    ws_tx: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    event_rx: &mut broadcast::Receiver<WsEvent>,
    resp_rx: &mut mpsc::UnboundedReceiver<Message>,
    first: Message,
) -> Result<(), axum::Error> {
    ws_tx.feed(first).await?;

    // Non-blocking drain: grab whatever is already pending.
    for _ in 0..DRAIN_MAX {
        // Try broadcast events first (high volume during streaming)
        match event_rx.try_recv() {
            Ok(ev) => {
                ws_tx
                    .feed(Message::Text(ev.json.to_string().into()))
                    .await?;
                continue;
            }
            Err(broadcast::error::TryRecvError::Lagged(n)) => {
                log::warn!("WS client lagged during drain, skipped {n} events");
                continue;
            }
            _ => {}
        }
        // Try command responses
        match resp_rx.try_recv() {
            Ok(frame) => {
                ws_tx.feed(frame).await?;
                continue;
            }
            Err(_) => break, // Nothing pending — stop draining
        }
    }

    ws_tx.flush().await?;
    Ok(())
}

/// Batch-send pre-serialized terminal replay events with a single flush.
///
/// Full-refresh terminal replay can be thousands of `terminal:output` frames;
/// flushing once per frame multiplies syscalls. `Message::Text` still needs
/// an owned string (axum/tungstenite), so `Arc<str>::to_string()` is
/// unavoidable here — the win is write coalescing, not allocation avoidance.
async fn feed_terminal_replay(
    ws_tx: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    events: Vec<(u64, std::sync::Arc<str>)>,
) -> Result<(), axum::Error> {
    if events.is_empty() {
        return Ok(());
    }

    for (_seq, json) in events {
        ws_tx.feed(Message::Text(json.to_string().into())).await?;
    }
    ws_tx.flush().await?;
    Ok(())
}
