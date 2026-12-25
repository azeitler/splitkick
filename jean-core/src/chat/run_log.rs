//! Run log storage for JSONL-based persistence
//!
//! This module handles writing and reading JSONL log files that contain
//! the raw Claude CLI output. Each run (Claude execution) gets its own file.

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use once_cell::sync::Lazy;
use serde_json::Value;
use uuid::Uuid;

use crate::activity::{ActivityKind, NewActivity};
use crate::http_server::EmitExt;

use super::storage::{
    get_session_dir, list_all_session_ids, load_metadata, update_metadata_if_exists,
    with_existing_metadata_mut, with_metadata_mut,
};
use super::types::{
    is_claude_compaction_summary_text, Backend, ChatMessage, ContentBlock, LimitHit,
    LoadedMessages, MessageRole, RunEntry, RunError, RunErrorKind, RunStatus, SessionMetadata,
    ToolCall, UnsentPrompt, UsageData,
};

/// Names this app process in `SessionMetadata::unsent`.
static APP_INSTANCE: Lazy<String> = Lazy::new(|| Uuid::new_v4().to_string());

/// Marks a queued message that the next start sends without waiting for a
/// client: the restart itself stopped it.
pub(crate) const AFTER_RESTART: &str = "afterRestart";

// ============================================================================
// Run Log Writer
// ============================================================================

/// Writer for streaming JSONL log output
pub struct RunLogWriter {
    app: tauri::AppHandle,
    session_id: String,
    worktree_id: String,
    session_name: String,
    order: u32,
    run_id: String,
    #[allow(dead_code)] // Will be used when detached streaming is fully connected
    file: File,
}

impl RunLogWriter {
    /// Get the run ID
    pub fn run_id(&self) -> &str {
        &self.run_id
    }

    /// Write a line to the JSONL log file (sync, immediate)
    #[allow(dead_code)] // Will be used when detached streaming is fully connected
    pub fn write_line(&mut self, line: &str) -> Result<(), String> {
        log::trace!(
            "RunLogWriter: writing line ({} bytes) to run {}",
            line.len(),
            self.run_id
        );

        writeln!(self.file, "{line}").map_err(|e| format!("Failed to write to run log: {e}"))?;

        // Flush immediately for crash safety
        self.file
            .flush()
            .map_err(|e| format!("Failed to flush run log: {e}"))?;

        Ok(())
    }

    /// Mark the run as completed and update the metadata
    pub fn complete(
        &mut self,
        assistant_message_id: &str,
        claude_session_id: Option<&str>,
        usage: Option<UsageData>,
        limit_hit: Option<LimitHit>,
    ) -> Result<(), String> {
        let now = now_timestamp();
        let run_id = self.run_id.clone();
        let claude_sid = claude_session_id.map(|s| s.to_string());

        let mut checkpoint_id: Option<String> = None;

        with_metadata_mut(
            &self.app,
            &self.session_id,
            &self.worktree_id,
            &self.session_name,
            self.order,
            |metadata| {
                if let Some(run) = metadata.find_run_mut(&run_id) {
                    run.status = RunStatus::Completed;
                    run.ended_at = Some(now);
                    run.assistant_message_id = Some(assistant_message_id.to_string());
                    run.claude_session_id = claude_sid.clone();
                    run.usage = usage.clone();
                    run.limit_hit = limit_hit.clone();
                    checkpoint_id = run.checkpoint_id.clone();
                }

                // Update metadata's claude_session_id for resumption
                if let Some(sid) = claude_sid {
                    metadata.claude_session_id = Some(sid);
                }

                // A fork's continuation marker is consumed by the first turn that
                // finishes, not by the first that starts. A cancelled or crashed
                // first turn leaves it set, so the retry forks again. Clearing it
                // at the start would drop `--fork-session` while the source's
                // resume id is still on the session, and the next send would
                // append the fork's turns to the source transcript.
                metadata.pending_fork = None;
                // Same for a move: a cancelled first turn in the new worktree
                // must still get the move handoff on retry.
                metadata.pending_move = None;
                // And for a restarted agent's handoff of its previous session.
                metadata.pending_handoff_from = None;

                Ok(())
            },
        )?;

        // Capture end-of-turn tree + file list for the AI checkpoint.
        if let Some(cp_id) = checkpoint_id {
            if let Err(e) = crate::projects::checkpoints::finalize_checkpoint(
                &self.app,
                &self.worktree_id,
                &cp_id,
            ) {
                log::warn!(
                    "[Checkpoint] finalize on complete failed run={} cp={}: {e}",
                    self.run_id,
                    cp_id
                );
            }
        }

        self.record_activity(ActivityKind::SessionCompleted);
        crate::session_backup::request_backup_soon();

        log::trace!("Run completed: {}", self.run_id);
        Ok(())
    }

    /// Mark the run as cancelled and update the metadata.
    /// If a `claude_session_id` is provided, persist it so the next run can resume context.
    pub fn cancel(
        &mut self,
        assistant_message_id: Option<&str>,
        claude_session_id: Option<&str>,
    ) -> Result<(), String> {
        let now = now_timestamp();
        let run_id = self.run_id.clone();
        let asst_id = assistant_message_id.map(|s| s.to_string());
        let claude_sid = claude_session_id.map(|s| s.to_string());
        let mut checkpoint_id: Option<String> = None;

        with_metadata_mut(
            &self.app,
            &self.session_id,
            &self.worktree_id,
            &self.session_name,
            self.order,
            |metadata| {
                if let Some(run) = metadata.find_run_mut(&run_id) {
                    checkpoint_id = run.checkpoint_id.clone();
                    run.status = RunStatus::Cancelled;
                    run.ended_at = Some(now);
                    run.cancelled = true;
                    run.assistant_message_id = asst_id;
                    run.claude_session_id = claude_sid.clone();
                }

                // Persist session ID so the next run can --resume with full context
                if let Some(sid) = claude_sid {
                    metadata.claude_session_id = Some(sid);
                }

                Ok(())
            },
        )?;

        // Still finalize so the user can review / restore partial AI changes.
        if let Some(cp_id) = checkpoint_id {
            if let Err(e) = crate::projects::checkpoints::finalize_checkpoint(
                &self.app,
                &self.worktree_id,
                &cp_id,
            ) {
                log::warn!(
                    "[Checkpoint] finalize on cancel failed run={} cp={}: {e}",
                    self.run_id,
                    cp_id
                );
            }
        }

        self.record_activity(ActivityKind::SessionCancelled);
        crate::session_backup::request_backup_soon();

        log::trace!("Run cancelled: {}", self.run_id);
        Ok(())
    }

    /// Mark the run as crashed (for recovery)
    #[allow(dead_code)]
    pub fn mark_crashed(&mut self) -> Result<(), String> {
        let now = now_timestamp();
        let run_id = self.run_id.clone();

        with_metadata_mut(
            &self.app,
            &self.session_id,
            &self.worktree_id,
            &self.session_name,
            self.order,
            |metadata| {
                if let Some(run) = metadata.find_run_mut(&run_id) {
                    run.status = RunStatus::Crashed;
                    run.ended_at = Some(now);
                    run.recovered = true;
                }
                Ok(())
            },
        )?;

        self.record_activity(ActivityKind::SessionCrashed);
        crate::session_backup::request_backup_soon();

        log::trace!("Run marked as crashed: {}", self.run_id);
        Ok(())
    }

    /// Record the error this run ended with. An aborted send keeps the user
    /// message so the UI can send it again.
    pub fn set_run_error(&mut self, mut error: RunError) -> Result<(), String> {
        let run_id = self.run_id.clone();
        with_metadata_mut(
            &self.app,
            &self.session_id,
            &self.worktree_id,
            &self.session_name,
            self.order,
            |metadata| {
                if let Some(run) = metadata.find_run_mut(&run_id) {
                    if error.kind == RunErrorKind::Aborted && error.retry_message.is_none() {
                        error.retry_message = Some(run.user_message.clone());
                    }
                    run.run_error = Some(error.clone());
                }
                Ok(())
            },
        )
    }

    /// Set the PID of the detached Claude CLI process
    #[allow(dead_code)] // PID is now set via pid_callback, but kept for potential future use
    pub fn set_pid(&mut self, pid: u32) -> Result<(), String> {
        let run_id = self.run_id.clone();

        with_metadata_mut(
            &self.app,
            &self.session_id,
            &self.worktree_id,
            &self.session_name,
            self.order,
            |metadata| {
                if let Some(run) = metadata.find_run_mut(&run_id) {
                    run.set_process(pid);
                }
                Ok(())
            },
        )?;

        log::trace!("Set PID {} for run: {}", pid, self.run_id);
        Ok(())
    }

    /// Get the path to the JSONL output file for this run
    pub fn output_file_path(&self) -> Result<PathBuf, String> {
        let session_dir = get_session_dir(&self.app, &self.session_id)?;
        Ok(session_dir.join(format!("{}.jsonl", self.run_id)))
    }

    /// Get the path to the input file for this run
    pub fn input_file_path(&self) -> Result<PathBuf, String> {
        let session_dir = get_session_dir(&self.app, &self.session_id)?;
        Ok(session_dir.join(format!("{}.input.jsonl", self.run_id)))
    }

    /// Get the session ID
    #[allow(dead_code)] // Will be used when detached streaming is fully connected
    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    /// Resume an existing run - opens the run for updating its metadata.
    ///
    /// This is used when resuming a detached process that was still running
    /// after the app restarted.
    pub fn resume(app: &tauri::AppHandle, session_id: &str, run_id: &str) -> Result<Self, String> {
        let session_dir = get_session_dir(app, session_id)?;
        let jsonl_path = session_dir.join(format!("{run_id}.jsonl"));

        // Open existing file in append mode
        let file = OpenOptions::new()
            .append(true)
            .open(&jsonl_path)
            .map_err(|e| format!("Failed to open run log file for resume: {e}"))?;

        // Load metadata
        let metadata = load_metadata(app, session_id)?
            .ok_or_else(|| format!("No metadata found for session: {session_id}"))?;

        log::trace!("Resumed RunLogWriter for run: {run_id}");

        Ok(Self {
            app: app.clone(),
            session_id: session_id.to_string(),
            worktree_id: metadata.worktree_id.clone(),
            session_name: metadata.name.clone(),
            order: metadata.order,
            run_id: run_id.to_string(),
            file,
        })
    }

    /// Set the Codex thread ID and (optionally) turn ID on the run entry.
    /// Called after thread/start or thread/resume returns the thread ID,
    /// and again after turn/started returns the turn ID.
    pub fn set_codex_ids(&mut self, thread_id: &str, turn_id: Option<&str>) -> Result<(), String> {
        let run_id = self.run_id.clone();
        let tid = thread_id.to_string();
        let tuid = turn_id.map(|s| s.to_string());

        with_metadata_mut(
            &self.app,
            &self.session_id,
            &self.worktree_id,
            &self.session_name,
            self.order,
            |metadata| {
                if let Some(run) = metadata.find_run_mut(&run_id) {
                    run.codex_thread_id = Some(tid);
                    run.codex_turn_id = tuid;
                }
                metadata.codex_thread_id = Some(thread_id.to_string());
                Ok(())
            },
        )?;

        log::trace!(
            "Set codex IDs for run {}: thread={thread_id}, turn={turn_id:?}",
            self.run_id
        );
        Ok(())
    }

    /// Clear the Codex turn ID (turn completed successfully).
    pub fn clear_codex_turn_id(&mut self) -> Result<(), String> {
        let run_id = self.run_id.clone();

        with_metadata_mut(
            &self.app,
            &self.session_id,
            &self.worktree_id,
            &self.session_name,
            self.order,
            |metadata| {
                if let Some(run) = metadata.find_run_mut(&run_id) {
                    run.codex_turn_id = None;
                }
                Ok(())
            },
        )?;

        Ok(())
    }

    /// Mark the run as crashed (used when resume fails)
    pub fn crash(&mut self) -> Result<(), String> {
        let now = now_timestamp();
        let run_id = self.run_id.clone();

        with_metadata_mut(
            &self.app,
            &self.session_id,
            &self.worktree_id,
            &self.session_name,
            self.order,
            |metadata| {
                if let Some(run) = metadata.find_run_mut(&run_id) {
                    run.status = RunStatus::Crashed;
                    run.ended_at = Some(now);
                    run.recovered = true;
                    run.assistant_message_id = Some(uuid::Uuid::new_v4().to_string());
                }
                Ok(())
            },
        )?;

        self.record_activity(ActivityKind::SessionCrashed);
        crate::session_backup::request_backup_soon();

        log::trace!("Run marked as crashed: {}", self.run_id);
        Ok(())
    }

    /// Add this run to the activity log that the Home feed reads.
    ///
    /// A run is one chat turn, not one session, so this fires on every turn. The
    /// feed wants the latest outcome per session and nothing more, so the record
    /// replaces the session's previous one. One key covers all three outcomes:
    /// a session that finished and was then cancelled reads as cancelled,
    /// rather than showing both.
    fn record_activity(&self, kind: ActivityKind) {
        crate::activity::record_replacing(
            &self.app,
            kind,
            NewActivity::for_worktree(self.worktree_id.clone())
                .session(self.session_id.clone(), self.session_name.clone())
                .dedupe_key(format!("run-outcome:{}", self.session_id)),
        );
    }
}

/// Start a new run - creates JSONL file and updates metadata
#[allow(clippy::too_many_arguments)]
pub fn start_run(
    app: &tauri::AppHandle,
    session_id: &str,
    worktree_id: &str,
    session_name: &str,
    order: u32,
    user_message_id: &str,
    user_message: &str,
    model: Option<&str>,
    execution_mode: Option<&str>,
    thinking_level: Option<&str>,
    effort_level: Option<&str>,
    backend: Option<Backend>,
    custom_profile_name: Option<&str>,
    sent_by: Option<crate::chat::types::SentBy>,
    unsent_request: Value,
) -> Result<RunLogWriter, String> {
    let run_id = Uuid::new_v4().to_string();
    let now = now_timestamp();

    // Ensure session directory exists
    let session_dir = get_session_dir(app, session_id)?;

    // Create JSONL file
    let jsonl_path = session_dir.join(format!("{run_id}.jsonl"));
    log::trace!("Creating run log file at: {jsonl_path:?}");
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&jsonl_path)
        .map_err(|e| format!("Failed to create run log file: {e}"))?;

    // Write metadata header as first line (ensures file is never empty)
    let meta = serde_json::json!({
        "_run_meta": true,
        "run_id": run_id,
        "session_id": session_id,
        "worktree_id": worktree_id,
        "user_message_id": user_message_id,
        "model": model,
        "execution_mode": execution_mode,
        "thinking_level": thinking_level,
        "started_at": now,
    });
    writeln!(file, "{meta}").map_err(|e| format!("Failed to write run log header: {e}"))?;
    file.flush()
        .map_err(|e| format!("Failed to flush run log header: {e}"))?;
    log::trace!("Run log file created with metadata header");

    // Add run entry to metadata
    let run_entry = RunEntry {
        run_id: run_id.clone(),
        user_message_id: user_message_id.to_string(),
        user_message: user_message.to_string(),
        model: model.map(|s| s.to_string()),
        execution_mode: execution_mode.map(|s| s.to_string()),
        thinking_level: thinking_level.map(|s| s.to_string()),
        effort_level: effort_level.map(|s| s.to_string()),
        backend: backend.clone(),
        custom_profile_name: custom_profile_name.map(|s| s.to_string()),
        started_at: now,
        ended_at: None,
        status: RunStatus::Running,
        assistant_message_id: None,
        cancelled: false,
        recovered: false,
        claude_session_id: None,
        pid: None, // Set later via set_pid() after spawning detached process
        pid_start: None,
        usage: None, // Set on completion via complete()
        codex_thread_id: None,
        codex_turn_id: None,
        cursor_chat_id: None,
        grok_session_id: None,
        kimi_session_id: None,
        antigravity_session_id: None,
        checkpoint_id: None,
        limit_hit: None,
        run_error: None,
        sent_by,
    };

    with_metadata_mut(
        app,
        session_id,
        worktree_id,
        session_name,
        order,
        |metadata| {
            // Guard: if there's already a Running run, reject to prevent duplicates.
            // This is a safety net — the primary guard is in send_chat_message.
            let has_running = metadata.runs.iter().any(|r| r.status == RunStatus::Running);
            if has_running {
                return Err(format!(
                    "Session {session_id} already has a Running run — refusing to create duplicate"
                ));
            }

            if let Some(ref b) = backend {
                metadata.backend = b.clone();
            }
            metadata.runs.push(run_entry.clone());
            metadata.unsent = Some(UnsentPrompt {
                run_id: run_id.clone(),
                instance: APP_INSTANCE.clone(),
                request: unsent_request.clone(),
            });
            Ok(())
        },
    )?;

    log::trace!(
        "Started run {} for session {} (user_message_id: {})",
        run_id,
        session_id,
        user_message_id
    );

    Ok(RunLogWriter {
        app: app.clone(),
        session_id: session_id.to_string(),
        worktree_id: worktree_id.to_string(),
        session_name: session_name.to_string(),
        order,
        run_id,
        file,
    })
}

/// The CLI of the run starts now: from here on its prompt must not be sent a
/// second time. When this cannot be saved, the CLI must not start.
pub fn mark_prompt_sent(app: &tauri::AppHandle, session_id: &str) -> Result<(), String> {
    with_existing_metadata_mut(app, session_id, |metadata| metadata.unsent = None)
}

/// Put the prompt of a run whose CLI never started back at the front of the
/// queue, and remove the run. Returns that run. Only once per prompt: if the
/// app ends again at the same point, the run stays, as a crashed one (#183).
fn requeue_never_started(metadata: &mut SessionMetadata) -> Option<RunEntry> {
    let unsent = metadata.unsent.as_ref()?;
    if unsent.instance == *APP_INSTANCE || unsent.request["resent"] == true {
        return None;
    }
    let index = metadata.runs.iter().position(|run| {
        run.run_id == unsent.run_id
            && run.status == RunStatus::Running
            && run.pid.is_none()
            && run.codex_turn_id.is_none()
    })?;
    let mut request = metadata.unsent.take()?.request;
    request["resent"] = Value::Bool(true);
    request[AFTER_RESTART] = Value::Bool(true);
    metadata.queued_messages.insert(0, request);
    Some(metadata.runs.remove(index))
}

/// Write the input file for a detached Claude CLI run.
///
/// The input file contains the user message in stream-json format,
/// which Claude CLI reads via stdin redirection.
pub fn write_input_file(
    app: &tauri::AppHandle,
    session_id: &str,
    run_id: &str,
    message: &str,
) -> Result<PathBuf, String> {
    let session_dir = get_session_dir(app, session_id)?;
    let input_path = session_dir.join(format!("{run_id}.input.jsonl"));

    log::trace!("Writing input file at: {input_path:?}");

    // Create the stream-json input message format
    let input_message = serde_json::json!({
        "type": "user",
        "message": {
            "role": "user",
            "content": message
        }
    });

    let mut file =
        File::create(&input_path).map_err(|e| format!("Failed to create input file: {e}"))?;

    writeln!(file, "{input_message}").map_err(|e| format!("Failed to write input message: {e}"))?;

    file.flush()
        .map_err(|e| format!("Failed to flush input file: {e}"))?;

    log::trace!("Input file written successfully");

    Ok(input_path)
}

/// Delete the input file for a run (cleanup after completion).
pub fn delete_input_file(
    app: &tauri::AppHandle,
    session_id: &str,
    run_id: &str,
) -> Result<(), String> {
    let session_dir = get_session_dir(app, session_id)?;
    let input_path = session_dir.join(format!("{run_id}.input.jsonl"));

    if input_path.exists() {
        fs::remove_file(&input_path).map_err(|e| format!("Failed to delete input file: {e}"))?;
        log::trace!("Deleted input file: {input_path:?}");
    }

    Ok(())
}

// ============================================================================
// Run Log Reader & Parser
// ============================================================================

/// Get the path to a run's JSONL file
pub fn get_run_log_path(
    app: &tauri::AppHandle,
    session_id: &str,
    run_id: &str,
) -> Result<PathBuf, String> {
    let session_dir = get_session_dir(app, session_id)?;
    Ok(session_dir.join(format!("{run_id}.jsonl")))
}

/// Read all lines from a run's JSONL file
pub fn read_run_log(
    app: &tauri::AppHandle,
    session_id: &str,
    run_id: &str,
) -> Result<Vec<String>, String> {
    let path = get_run_log_path(app, session_id, run_id)?;

    if !path.exists() {
        return Ok(vec![]);
    }

    let file = File::open(&path).map_err(|e| format!("Failed to open run log: {e}"))?;

    let reader = BufReader::new(file);
    let lines: Result<Vec<_>, _> = reader.lines().collect();

    lines.map_err(|e| format!("Failed to read run log: {e}"))
}

/// Extract plain text from a tool_result `content` field.
///
/// Content can be a plain string (most tools) OR an array of content blocks
/// (Task/Agent subagent reports return `[{ "type": "text", "text": "..." }]`).
/// Shared by live streaming and history rebuild so reloaded sessions keep reports.
pub(crate) fn tool_result_content_to_string(content: &serde_json::Value) -> String {
    if let Some(s) = content.as_str() {
        return s.to_string();
    }
    if let Some(arr) = content.as_array() {
        return arr
            .iter()
            .filter_map(|item| {
                if item.get("type").and_then(|t| t.as_str()) == Some("text") {
                    item.get("text")
                        .and_then(|t| t.as_str())
                        .map(|s| s.to_string())
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
    }
    String::new()
}

/// Parse JSONL lines and build a ChatMessage
/// This replicates the parsing logic from execute_claude_streaming
pub fn parse_run_to_message(lines: &[String], run: &RunEntry) -> Result<ChatMessage, String> {
    let mut content = String::new();
    let mut tool_calls: Vec<ToolCall> = Vec::new();
    let mut content_blocks: Vec<ContentBlock> = Vec::new();
    // Track tool IDs that received error responses (is_error: true).
    // Used to filter out denied blocking tools (AskUserQuestion/ExitPlanMode)
    // that Claude retried multiple times.
    let mut errored_tool_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut errored_tool_outputs: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    // OpenCode echoes the user prompt as the first text block in assistant messages.
    // Skip it during replay so the prompt doesn't appear twice.
    let mut skipped_prompt_echo = false;
    let mut errors = super::claude::ClaudeRunErrorState::default();

    // Mirror live-stream Monitor gating (see claude.rs): while a Monitor tool
    // call is armed and its initial post-arm result has fired, subsequent
    // assistant text is a per-notification wake-up and must NOT be written
    // into the chat message `content` — otherwise all tick text lands in the
    // persisted chat blob when the run completes.
    struct MonitorArm {
        initial_turn_finished: bool,
    }
    let mut armed_monitors: std::collections::HashMap<String, MonitorArm> =
        std::collections::HashMap::new();
    // Reconstruct per-tool Monitor event logs so they survive session reload.
    // Frontend MonitorExpanded consumes `tool_call.output` when in-memory
    // `events` are empty (after reload). Each entry encodes
    // `<unix_ms>|<text>` so the UI can render real relative timestamps.
    let mut monitor_event_log: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    // Track the most recent timestamp seen in the stream (from user-msg
    // ISO 8601 `timestamp` field). System and assistant messages don't
    // carry explicit timestamps, so we fall back to this.
    let mut last_ms: u64 = (run.started_at as u64).saturating_mul(1000);
    fn parse_iso8601_ms(s: &str) -> Option<u64> {
        // Very small ISO 8601 parser: "YYYY-MM-DDTHH:MM:SS(.fff)?Z".
        // Good enough for Claude CLI's output; avoids pulling a date lib.
        use std::num::ParseIntError;
        fn part(s: &str, a: usize, b: usize) -> Result<i64, ParseIntError> {
            s[a..b].parse::<i64>()
        }
        if s.len() < 19 {
            return None;
        }
        let year = part(s, 0, 4).ok()?;
        let month = part(s, 5, 7).ok()?;
        let day = part(s, 8, 10).ok()?;
        let hour = part(s, 11, 13).ok()?;
        let minute = part(s, 14, 16).ok()?;
        let second = part(s, 17, 19).ok()?;
        // Optional .fff
        let mut ms: i64 = 0;
        let mut idx = 19;
        if s.as_bytes().get(idx) == Some(&b'.') {
            idx += 1;
            let end = s[idx..]
                .find(|c: char| !c.is_ascii_digit())
                .map(|n| idx + n)
                .unwrap_or(s.len());
            if let Ok(frac) = part(s, idx, end) {
                let digits = (end - idx) as u32;
                ms = match digits {
                    1 => frac * 100,
                    2 => frac * 10,
                    3 => frac,
                    _ => frac / 10i64.pow(digits - 3),
                };
            }
        }
        // Days-since-epoch via civil_from_days (no leap-second concerns here).
        let y = if month <= 2 { year - 1 } else { year };
        let era = y.div_euclid(400);
        let yoe = (y - era * 400) as i64;
        let doy = (153 * (month + (if month > 2 { -3 } else { 9 })) + 2) / 5 + day - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        let days = era * 146097 + doe - 719468;
        let total_secs = days * 86400 + hour * 3600 + minute * 60 + second;
        Some((total_secs * 1000 + ms) as u64)
    }

    for line in lines {
        if line.trim().is_empty() {
            continue;
        }

        let msg: serde_json::Value = match serde_json::from_str(line) {
            Ok(m) => m,
            Err(_) => continue,
        };

        // Skip metadata header line (has _run_meta: true)
        if msg
            .get("_run_meta")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            continue;
        }

        // Track parent_tool_use_id for sub-agent tool calls
        // Must reset to None for root-level messages, otherwise parallel Tasks get wrong parent
        let current_parent_tool_use_id = msg
            .get("parent_tool_use_id")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        // Update last-seen absolute timestamp from message's `timestamp` field.
        if let Some(ts_str) = msg.get("timestamp").and_then(|v| v.as_str()) {
            if let Some(ms) = parse_iso8601_ms(ts_str) {
                last_ms = ms;
            }
        }

        let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let observed = errors.observe(&msg);

        match msg_type {
            "steered_user_message" => {
                if let Some(text) = msg.get("text").and_then(|v| v.as_str()) {
                    content_blocks.push(ContentBlock::UserInput {
                        text: text.to_string(),
                    });
                }
            }
            "assistant" => {
                // Claude synthetic API errors: held back like the live
                // stream does (#112), released when the run goes on.
                if let Some(text) = observed.release {
                    content.push_str(&text);
                    content_blocks.push(ContentBlock::Text { text });
                }
                if observed.hold {
                    continue;
                }

                // Text-routing gate (mirrors live-stream logic): if ANY armed
                // Monitor has initial_turn_finished=true, this assistant turn
                // is a per-notification wake-up, so skip its text from chat.
                let in_monitor_wakeup = armed_monitors.values().any(|a| a.initial_turn_finished);

                if let Some(message) = msg.get("message") {
                    if let Some(blocks) = message.get("content").and_then(|c| c.as_array()) {
                        for block in blocks {
                            let block_type =
                                block.get("type").and_then(|v| v.as_str()).unwrap_or("");

                            match block_type {
                                "text" => {
                                    if let Some(text) = block.get("text").and_then(|v| v.as_str()) {
                                        // Skip CLI placeholder text emitted when extended
                                        // thinking starts before any real text content
                                        if text == "(no content)"
                                            || is_claude_compaction_summary_text(text)
                                        {
                                            continue;
                                        }
                                        if !skipped_prompt_echo
                                            && content_blocks.is_empty()
                                            && text.trim() == run.user_message.trim()
                                        {
                                            skipped_prompt_echo = true;
                                            continue;
                                        }
                                        // Route this block's text to either chat or
                                        // Monitor event log. We split on lines so we
                                        // can peel off `[Monitor notification...]`
                                        // fragments that the CLI bakes into Claude's
                                        // assistant text when Monitor output drains
                                        // mid-turn. CLI emits multiple shapes
                                        // (`[Monitor notification]`,
                                        // `[Monitor notification: <payload>]`, …);
                                        // prefix match without closing bracket catches all.
                                        let monitor_target = if !armed_monitors.is_empty()
                                            || in_monitor_wakeup
                                        {
                                            armed_monitors.iter().next().map(|(id, _)| id.clone())
                                        } else {
                                            None
                                        };

                                        let mut chat_buf = String::new();
                                        for raw_line in text.split_inclusive('\n') {
                                            let trimmed = raw_line.trim_end_matches('\n');
                                            let is_notification = trimmed
                                                .trim_start()
                                                .starts_with("[Monitor notification");
                                            if is_notification || in_monitor_wakeup {
                                                // Flush any queued chat text first.
                                                if !chat_buf.is_empty() {
                                                    content.push_str(&chat_buf);
                                                    content_blocks.push(ContentBlock::Text {
                                                        text: chat_buf.clone(),
                                                    });
                                                    chat_buf.clear();
                                                }
                                                if let Some(ref id) = monitor_target {
                                                    let line = trimmed.trim();
                                                    if !line.is_empty() {
                                                        monitor_event_log
                                                            .entry(id.clone())
                                                            .or_default()
                                                            .push(format!("{last_ms}|{line}"));
                                                    }
                                                }
                                            } else {
                                                chat_buf.push_str(raw_line);
                                            }
                                        }
                                        if !chat_buf.is_empty() {
                                            content.push_str(&chat_buf);
                                            content_blocks
                                                .push(ContentBlock::Text { text: chat_buf });
                                        }
                                    }
                                }
                                "tool_use" => {
                                    let id = block
                                        .get("id")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string();
                                    let name = block
                                        .get("name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string();
                                    let input = block
                                        .get("input")
                                        .cloned()
                                        .unwrap_or(serde_json::Value::Null);

                                    // Track armed Monitors so we can gate subsequent text.
                                    if name == "Monitor" {
                                        armed_monitors.insert(
                                            id.clone(),
                                            MonitorArm {
                                                initial_turn_finished: false,
                                            },
                                        );
                                    }

                                    tool_calls.push(ToolCall {
                                        id: id.clone(),
                                        name,
                                        input,
                                        output: None,
                                        parent_tool_use_id: current_parent_tool_use_id.clone(),
                                    });

                                    content_blocks.push(ContentBlock::ToolUse { tool_call_id: id });
                                }
                                "thinking" => {
                                    if let Some(thinking) =
                                        block.get("thinking").and_then(|v| v.as_str())
                                    {
                                        content_blocks.push(ContentBlock::Thinking {
                                            thinking: thinking.to_string(),
                                        });
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
            // The turn ended at this question or plan: it has no answer yet.
            "user" if super::claude::is_dialog_end_turn_result(&msg) => {}
            "user" => {
                // User messages contain tool results
                if let Some(message) = msg.get("message") {
                    if let Some(blocks) = message.get("content").and_then(|c| c.as_array()) {
                        for block in blocks {
                            let block_type =
                                block.get("type").and_then(|v| v.as_str()).unwrap_or("");

                            if block_type == "tool_result" {
                                let tool_id = block
                                    .get("tool_use_id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                // Content can be a string OR an array of content blocks
                                // (Task/Agent subagent final reports use the array shape).
                                let output = block
                                    .get("content")
                                    .map(tool_result_content_to_string)
                                    .unwrap_or_default();
                                let is_error = block
                                    .get("is_error")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);

                                // Track errored tool results for filtering
                                if is_error && !tool_id.is_empty() {
                                    errored_tool_ids.insert(tool_id.to_string());
                                    errored_tool_outputs
                                        .insert(tool_id.to_string(), output.clone());
                                }

                                // For armed Monitors, capture the tool_result text
                                // into the event log instead of overwriting .output
                                // (which we'll fill with the event log at the end).
                                if armed_monitors.contains_key(tool_id) {
                                    if !output.is_empty() {
                                        monitor_event_log
                                            .entry(tool_id.to_string())
                                            .or_default()
                                            .push(format!("{last_ms}|{output}"));
                                    }
                                } else if let Some(tc) =
                                    tool_calls.iter_mut().find(|t| t.id == tool_id)
                                {
                                    // Non-Monitor tool: normal output update
                                    tc.output = Some(output);
                                }
                            }
                        }
                    }
                }
            }
            "result" => {
                // Each `result` closes a turn; flip the post-arm flag on every
                // armed Monitor so subsequent assistant text is gated out.
                for arm in armed_monitors.values_mut() {
                    arm.initial_turn_finished = true;
                }
                // Advance wall-clock cursor by this turn's duration so
                // Monitor event timestamps within the next turn are distinct.
                if let Some(dur) = msg.get("duration_ms").and_then(|v| v.as_u64()) {
                    last_ms = last_ms.saturating_add(dur);
                }
                // Use result if we somehow missed content (not an error
                // result: the error banner shows that)
                if content.is_empty() && errors.run_error.is_none() {
                    if let Some(result) = msg.get("result").and_then(|v| v.as_str()) {
                        content = result.to_string();
                    }
                }
            }
            "system" => {
                let subtype = msg.get("subtype").and_then(|v| v.as_str()).unwrap_or("");
                let tool_id = msg.get("tool_use_id").and_then(|v| v.as_str());

                // Capture Monitor lifecycle events into its event log.
                if matches!(
                    subtype,
                    "task_started" | "task_updated" | "task_notification"
                ) {
                    if let Some(id) = tool_id.filter(|id| armed_monitors.contains_key(*id)) {
                        let line = match subtype {
                            "task_started" => {
                                let desc = msg
                                    .get("description")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                if desc.is_empty() {
                                    "task started".to_string()
                                } else {
                                    format!("task started — {desc}")
                                }
                            }
                            "task_updated" => {
                                let s = msg
                                    .get("patch")
                                    .and_then(|p| p.get("status"))
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("updated");
                                format!("task {s}")
                            }
                            "task_notification" => {
                                let s = msg
                                    .get("status")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("update");
                                let summary =
                                    msg.get("summary").and_then(|v| v.as_str()).unwrap_or("");
                                if summary.is_empty() {
                                    s.to_string()
                                } else {
                                    format!("{s} — {summary}")
                                }
                            }
                            _ => String::new(),
                        };
                        if !line.is_empty() {
                            monitor_event_log
                                .entry(id.to_string())
                                .or_default()
                                .push(format!("{last_ms}|{line}"));
                        }
                    }
                }

                // Disarm Monitor on task_notification { status: "completed" |
                // "error" | "timeout" } so any final summary turn after it
                // lands in chat (as intended).
                if subtype == "task_notification" {
                    let status = msg.get("status").and_then(|v| v.as_str());
                    if matches!(status, Some("completed") | Some("error") | Some("timeout")) {
                        if let Some(id) = tool_id {
                            armed_monitors.remove(id);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    // Materialize Monitor event logs onto each Monitor tool_call.output.
    // Frontend MonitorExpanded falls back to parsing `output` line-by-line
    // when in-memory `events` is empty (after session reload).
    for tc in tool_calls.iter_mut() {
        if tc.name == "Monitor" {
            if let Some(events) = monitor_event_log.remove(&tc.id) {
                if !events.is_empty() {
                    tc.output = Some(events.join("\n"));
                }
            }
        }
    }

    // Filter out blocking tool calls (AskUserQuestion/plan approval) that received
    // error responses. When Jean denies a blocking tool, it sends back an error
    // tool_result. Claude may retry the same tool multiple times, producing duplicate
    // question/plan UIs on recovery. Only filter generic errored blocking tools when
    // non-errored blocking tools of the same type remain — never remove ALL blocking
    // tools, as the last one may be the legitimate pending one.
    //
    // Exception: if Claude CLI says the tool is unavailable/not enabled, there is
    // no pending UI to answer. Drop it unconditionally so Jean does not park the
    // session on an impossible AskUserQuestion/ExitPlanMode approval.
    if !errored_tool_ids.is_empty() {
        let is_unavailable_error = |id: &str| {
            errored_tool_outputs.get(id).is_some_and(|output| {
                output.contains("No such tool available")
                    || output.contains("not enabled in this context")
            })
        };

        let errored_blocking: std::collections::HashSet<String> = tool_calls
            .iter()
            .filter(|tc| {
                (tc.name == "AskUserQuestion"
                    || tc.name == "ExitPlanMode"
                    || tc.name == "CodexPlan"
                    || tc.name == "question")
                    && errored_tool_ids.contains(&tc.id)
            })
            .map(|tc| tc.id.clone())
            .collect();

        let unavailable_blocking: std::collections::HashSet<String> = errored_blocking
            .iter()
            .filter(|id| is_unavailable_error(id))
            .cloned()
            .collect();

        if !unavailable_blocking.is_empty() {
            tool_calls.retain(|tc| !unavailable_blocking.contains(&tc.id));
            content_blocks.retain(|cb| {
                if let ContentBlock::ToolUse { tool_call_id } = cb {
                    !unavailable_blocking.contains(tool_call_id)
                } else {
                    true
                }
            });
        }

        let errored_blocking: std::collections::HashSet<String> = errored_blocking
            .difference(&unavailable_blocking)
            .cloned()
            .collect();

        if !errored_blocking.is_empty() {
            // Only filter if non-errored blocking tools remain — never remove all
            let has_non_errored_blocking = tool_calls.iter().any(|tc| {
                (tc.name == "AskUserQuestion"
                    || tc.name == "ExitPlanMode"
                    || tc.name == "CodexPlan"
                    || tc.name == "question")
                    && !errored_tool_ids.contains(&tc.id)
            });

            if has_non_errored_blocking {
                tool_calls.retain(|tc| !errored_blocking.contains(&tc.id));
                content_blocks.retain(|cb| {
                    if let ContentBlock::ToolUse { tool_call_id } = cb {
                        !errored_blocking.contains(tool_call_id)
                    } else {
                        true
                    }
                });
            }
        }
    }

    // The run ended with the held error: the error banner shows it. Runs
    // stored before run errors existed keep the text, or it would be lost.
    let ended_with_error = errors.run_error.is_some() && run.run_error.is_some();
    if let Some(text) = errors.take_held().filter(|_| !ended_with_error) {
        content.push_str(&text);
        content_blocks.push(ContentBlock::Text { text });
    }

    Ok(ChatMessage {
        sent_by: None,
        id: run
            .assistant_message_id
            .clone()
            .unwrap_or_else(|| Uuid::new_v4().to_string()),
        session_id: String::new(), // Will be set by caller
        role: MessageRole::Assistant,
        content,
        timestamp: run.ended_at.unwrap_or(run.started_at),
        tool_calls,
        content_blocks,
        cancelled: run.cancelled,
        plan_approved: false,
        model: None,
        backend: None,
        execution_mode: None,
        thinking_level: None,
        effort_level: None,
        recovered: run.recovered,
        usage: run.usage.clone(), // Token usage from metadata
    })
}

fn should_inject_synthetic_exit_plan(
    backend: &Backend,
    run: &RunEntry,
    assistant_msg: &ChatMessage,
) -> bool {
    // Codex history recovery is handled in parse_codex_run_to_message(), which
    // now covers both structured plan events and plain-text final answers.
    let base_match = run.status == RunStatus::Completed
        && run.execution_mode.as_deref() == Some("plan")
        && !assistant_msg.cancelled
        && !assistant_msg.content.trim().is_empty()
        && !assistant_msg
            .tool_calls
            .iter()
            .any(|tc| tc.name == "ExitPlanMode" || tc.name == "CodexPlan");

    match backend {
        Backend::Opencode
        | Backend::Pi
        | Backend::Commandcode
        | Backend::Kimi
        | Backend::Antigravity => base_match,
        // Grok owns live injection in grok.rs; recover plan tool on history reload
        // only when assistant text looks like a real plan (not research preamble).
        Backend::Grok => {
            base_match && crate::chat::grok::looks_like_plan_content(&assistant_msg.content)
        }
        Backend::Cursor => false, // Plan approval only on real createPlanToolCall / interaction_query
        _ => false,
    }
}

fn should_inject_synthetic_enter_plan(
    _backend: &Backend,
    _run: &RunEntry,
    _assistant_msg: &ChatMessage,
) -> bool {
    false
}

fn inject_synthetic_enter_plan(_run_id: &str, _assistant_msg: &mut ChatMessage) {}

fn inject_synthetic_exit_plan(backend: &Backend, run_id: &str, assistant_msg: &mut ChatMessage) {
    let synthetic_id = format!("synthetic-exit-plan-{run_id}");
    // Codex uses CodexPlan with plan content; OpenCode uses ExitPlanMode (empty input)
    let (tool_name, input) = if matches!(backend, Backend::Codex) {
        // Only remove text blocks whose content is part of the plan text
        let plan_text = &assistant_msg.content;
        assistant_msg.content_blocks.retain(|cb| match cb {
            ContentBlock::Text { text } => !plan_text.contains(text.as_str()),
            _ => true,
        });
        (
            "CodexPlan",
            serde_json::json!({
                "plan": assistant_msg.content,
                "source": "codex",
            }),
        )
    } else if matches!(backend, Backend::Kimi) {
        (
            "ExitPlanMode",
            serde_json::json!({
                "plan": assistant_msg.content,
                "source": "kimi",
            }),
        )
    } else if matches!(backend, Backend::Antigravity) {
        (
            "ExitPlanMode",
            serde_json::json!({
                "plan": assistant_msg.content,
                "source": "antigravity",
            }),
        )
    } else if matches!(backend, Backend::Grok) {
        (
            "ExitPlanMode",
            serde_json::json!({
                "plan": assistant_msg.content,
                "source": "grok",
            }),
        )
    } else {
        ("ExitPlanMode", serde_json::json!({}))
    };
    assistant_msg.tool_calls.push(ToolCall {
        id: synthetic_id.clone(),
        name: tool_name.to_string(),
        input,
        output: None,
        parent_tool_use_id: None,
    });
    assistant_msg.content_blocks.push(ContentBlock::ToolUse {
        tool_call_id: synthetic_id,
    });
}

// ============================================================================
// Message Loading
// ============================================================================

/// A session load at least this slow is logged at info level.
const SLOW_LOAD_LOG_MS: u128 = 500;

/// Load all messages for a session by parsing JSONL files
/// Returns messages in chronological order (user message, then assistant response)
pub fn load_session_messages(
    app: &tauri::AppHandle,
    session_id: &str,
) -> Result<Vec<ChatMessage>, String> {
    Ok(load_session_messages_window(app, session_id, None, None)?.messages)
}

struct RenderableRunWindow {
    run_indices: Vec<usize>,
    start_index: usize,
}

fn select_renderable_run_window<F>(
    runs: &[RunEntry],
    limit: Option<usize>,
    before_run_index: Option<usize>,
    is_renderable: F,
) -> RenderableRunWindow
where
    F: FnMut(usize, &RunEntry) -> bool,
{
    let end = before_run_index.unwrap_or(runs.len()).min(runs.len());
    let max_renderable = limit.unwrap_or(usize::MAX);
    let mut run_indices = Vec::new();
    let mut is_renderable = is_renderable;

    if max_renderable > 0 {
        for index in (0..end).rev() {
            if is_renderable(index, &runs[index]) {
                run_indices.push(index);
                if run_indices.len() >= max_renderable {
                    break;
                }
            }
        }
    }

    run_indices.reverse();
    let start_index = run_indices.first().copied().unwrap_or(0);

    RenderableRunWindow {
        run_indices,
        start_index,
    }
}

fn run_uses_codex_history_parser(metadata_backend: &Backend, run: &RunEntry) -> bool {
    if run.model.is_some() {
        run.model
            .as_deref()
            .map(crate::is_codex_model)
            .unwrap_or(false)
    } else {
        metadata_backend == &Backend::Codex
    }
}

fn run_uses_pi_history_parser(metadata_backend: &Backend, run: &RunEntry) -> bool {
    run.backend.as_ref() == Some(&Backend::Pi)
        || run
            .model
            .as_deref()
            .map(crate::is_pi_model)
            .unwrap_or(false)
        || (run.model.is_none() && metadata_backend == &Backend::Pi)
}

fn run_uses_grok_history_parser(metadata_backend: &Backend, run: &RunEntry) -> bool {
    run.backend.as_ref() == Some(&Backend::Grok)
        || run
            .model
            .as_deref()
            .map(crate::is_grok_model)
            .unwrap_or(false)
        || (run.model.is_none() && metadata_backend == &Backend::Grok)
}

fn run_uses_kimi_history_parser(metadata_backend: &Backend, run: &RunEntry) -> bool {
    run.backend.as_ref() == Some(&Backend::Kimi)
        || run
            .model
            .as_deref()
            .map(crate::is_kimi_model)
            .unwrap_or(false)
        || (run.model.is_none() && metadata_backend == &Backend::Kimi)
}

fn run_uses_antigravity_history_parser(metadata_backend: &Backend, run: &RunEntry) -> bool {
    run.backend.as_ref() == Some(&Backend::Antigravity)
        || run
            .model
            .as_deref()
            .is_some_and(|model| model.starts_with("antigravity/"))
        || (run.model.is_none() && metadata_backend == &Backend::Antigravity)
}

fn cancelled_codex_run_has_visible_artifacts(
    app: &tauri::AppHandle,
    session_id: &str,
    metadata_backend: &Backend,
    run: &RunEntry,
) -> bool {
    if run.status != RunStatus::Cancelled || run.assistant_message_id.is_some() {
        return false;
    }
    if !run_uses_codex_history_parser(metadata_backend, run) {
        return false;
    }

    let Ok(lines) = read_run_log(app, session_id, &run.run_id) else {
        return false;
    };

    super::codex::codex_run_log_has_visible_assistant_artifacts(
        &lines,
        run.execution_mode.as_deref() == Some("plan"),
    )
}

/// Load a window of messages for a session by parsing JSONL files.
///
/// - `limit`: max number of renderable runs (most recent within window) to parse. `None` = all.
/// - `before_run_index`: only parse runs strictly before this index. `None` = up to end.
///
/// Returned `LoadedMessages.loaded_run_start_index` is the index of the first run actually
/// parsed; subsequent paginated loads should pass that value as `before_run_index`.
pub fn load_session_messages_window(
    app: &tauri::AppHandle,
    session_id: &str,
    limit: Option<usize>,
    before_run_index: Option<usize>,
) -> Result<LoadedMessages, String> {
    let started = std::time::Instant::now();
    let loaded = load_session_messages_inner(app, session_id, limit, before_run_index);
    // Info level on purpose: this is what a memory spike is matched against (#128).
    let elapsed_ms = started.elapsed().as_millis();
    if elapsed_ms >= SLOW_LOAD_LOG_MS {
        let runs = loaded.as_ref().map_or(0, |loaded| loaded.total_runs);
        log::info!("[LoadMessages] slow load session={session_id} limit={limit:?} runs={runs} in {elapsed_ms} ms");
    }
    loaded
}

fn load_session_messages_inner(
    app: &tauri::AppHandle,
    session_id: &str,
    limit: Option<usize>,
    before_run_index: Option<usize>,
) -> Result<LoadedMessages, String> {
    let metadata = match load_metadata(app, session_id)? {
        Some(m) => m,
        None => {
            log::debug!("[LoadMessages] session={session_id} no metadata found");
            return Ok(LoadedMessages {
                messages: vec![],
                total_runs: 0,
                loaded_run_start_index: 0,
            });
        }
    };

    let total_runs = metadata.runs.len();
    let cancelled_artifact_run_indices = std::cell::RefCell::new(std::collections::HashSet::new());
    let mut is_renderable = |index: usize, run: &RunEntry| {
        if run.is_renderable_in_chat_history() {
            return true;
        }
        if cancelled_codex_run_has_visible_artifacts(app, session_id, &metadata.backend, run) {
            cancelled_artifact_run_indices.borrow_mut().insert(index);
            return true;
        }
        false
    };
    let window =
        select_renderable_run_window(&metadata.runs, limit, before_run_index, &mut is_renderable);

    log::debug!(
        "[LoadMessages] session={session_id} metadata has {} runs (backend={:?}) — renderable window start={} count={}",
        total_runs,
        metadata.backend,
        window.start_index,
        window.run_indices.len(),
    );

    let mut messages = Vec::new();

    for run_index in &window.run_indices {
        let run = &metadata.runs[*run_index];

        // Add user message
        messages.push(ChatMessage {
            id: run.user_message_id.clone(),
            session_id: session_id.to_string(),
            role: MessageRole::User,
            content: run.user_message.clone(),
            timestamp: run.started_at,
            tool_calls: vec![],
            content_blocks: vec![],
            cancelled: false,
            plan_approved: false,
            model: run.model.clone(),
            backend: run.backend.clone(),
            execution_mode: run.execution_mode.clone(),
            thinking_level: run.thinking_level.clone(),
            effort_level: run.effort_level.clone(),
            recovered: false,
            usage: None, // User messages don't have token usage
            sent_by: run.sent_by.clone(),
        });

        // Add assistant message for every run that should render assistant output.
        // Running logs contain partial JSONL snapshots that we can surface on reload.
        if run.renders_assistant_message()
            || cancelled_artifact_run_indices.borrow().contains(run_index)
        {
            // One corrupt/missing run log must not abort the whole history load —
            // provider-switch handoff and UI history both depend on partial success.
            let lines = match read_run_log(app, session_id, &run.run_id) {
                Ok(lines) => lines,
                Err(e) => {
                    log::warn!(
                        "[LoadMessages] session={session_id} run={} failed to read log: {e}",
                        run.run_id
                    );
                    let mut placeholder = ChatMessage {
                        sent_by: None,
                        id: run
                            .assistant_message_id
                            .clone()
                            .unwrap_or_else(|| format!("missing-{}", run.run_id)),
                        session_id: session_id.to_string(),
                        role: MessageRole::Assistant,
                        content:
                            "*Assistant response unavailable (run log missing or unreadable).*"
                                .to_string(),
                        timestamp: run.ended_at.unwrap_or(run.started_at),
                        tool_calls: vec![],
                        content_blocks: vec![],
                        cancelled: run.cancelled,
                        plan_approved: false,
                        model: run.model.clone(),
                        backend: None,
                        execution_mode: run.execution_mode.clone(),
                        thinking_level: run.thinking_level.clone(),
                        effort_level: run.effort_level.clone(),
                        recovered: run.recovered,
                        usage: run.usage.clone(),
                    };
                    if run.status == RunStatus::Running {
                        placeholder.id = format!("running-{}", run.run_id);
                    }
                    messages.push(placeholder);
                    continue;
                }
            };

            // Parse JSONL content — route by backend.
            // Per-run model is authoritative when present. Only fall back to
            // session-level metadata.backend for legacy runs with no model stored.
            let use_codex_parser = run_uses_codex_history_parser(&metadata.backend, run);
            let parse_result = if use_codex_parser {
                super::codex::parse_codex_run_to_message(&lines, run)
            } else if run_uses_pi_history_parser(&metadata.backend, run) {
                super::pi::parse_pi_run_to_message(&lines, run)
            } else if run_uses_grok_history_parser(&metadata.backend, run) {
                super::grok::parse_grok_run_to_message(&lines, run)
            } else if run_uses_kimi_history_parser(&metadata.backend, run) {
                super::kimi::parse_kimi_run_to_message(&lines, run)
            } else if run_uses_antigravity_history_parser(&metadata.backend, run) {
                super::antigravity::parse_antigravity_run_to_message(&lines, run)
            } else {
                parse_run_to_message(&lines, run)
            };
            let mut assistant_msg = match parse_result {
                Ok(msg) => msg,
                Err(e) => {
                    log::warn!(
                        "[LoadMessages] session={session_id} run={} failed to parse log: {e}",
                        run.run_id
                    );
                    ChatMessage {
                        sent_by: None,
                        id: run
                            .assistant_message_id
                            .clone()
                            .unwrap_or_else(|| format!("unparsed-{}", run.run_id)),
                        session_id: session_id.to_string(),
                        role: MessageRole::Assistant,
                        content: "*Assistant response unavailable (run log parse failed).*"
                            .to_string(),
                        timestamp: run.ended_at.unwrap_or(run.started_at),
                        tool_calls: vec![],
                        content_blocks: vec![],
                        cancelled: run.cancelled,
                        plan_approved: false,
                        model: run.model.clone(),
                        backend: None,
                        execution_mode: run.execution_mode.clone(),
                        thinking_level: run.thinking_level.clone(),
                        effort_level: run.effort_level.clone(),
                        recovered: run.recovered,
                        usage: run.usage.clone(),
                    }
                }
            };
            let is_cursor_run = run
                .model
                .as_deref()
                .map(crate::is_cursor_model)
                .unwrap_or(metadata.backend == Backend::Cursor);
            if is_cursor_run {
                let original_content = assistant_msg.content.clone();
                let normalized_content = super::cursor::normalize_cursor_content(&original_content);
                if normalized_content != assistant_msg.content {
                    assistant_msg.content = normalized_content.clone();
                    if let Some(ContentBlock::Text { text }) = assistant_msg
                        .content_blocks
                        .iter_mut()
                        .find(|block| matches!(block, ContentBlock::Text { text } if text == &original_content))
                    {
                        *text = normalized_content;
                    }
                }
            }
            let run_backend = run.backend.as_ref().unwrap_or(&metadata.backend);
            assistant_msg.session_id = session_id.to_string();
            if run.status == RunStatus::Running {
                assistant_msg.id = format!("running-{}", run.run_id);
            } else if run.status == RunStatus::Cancelled && run.assistant_message_id.is_none() {
                assistant_msg.id = format!("cancelled-{}", run.run_id);
            }

            if should_inject_synthetic_enter_plan(run_backend, run, &assistant_msg) {
                inject_synthetic_enter_plan(&run.run_id, &mut assistant_msg);
            }

            // OpenCode/Codex can complete plan-mode runs without a native
            // ExitPlanMode/CodexPlan tool. Recreate the synthetic marker so
            // recovered sessions render the same approval affordances.
            if should_inject_synthetic_exit_plan(run_backend, run, &assistant_msg) {
                inject_synthetic_exit_plan(run_backend, &run.run_id, &mut assistant_msg);
            }

            // The backend answered only with an error, or the run failed
            // before any output: the error banner shows it, so there is no
            // reply to render (#112). The banner then offers Retry.
            if run.run_error.as_ref().is_some_and(|e| {
                matches!(
                    e.kind,
                    RunErrorKind::ApiError | RunErrorKind::AuthFailed | RunErrorKind::Crashed
                )
            }) && assistant_msg.content.is_empty()
                && assistant_msg.content_blocks.is_empty()
                && assistant_msg.tool_calls.is_empty()
            {
                continue;
            }

            // For crashed runs with no content (only metadata header), add placeholder
            if run.status == RunStatus::Crashed
                && assistant_msg.content.is_empty()
                && assistant_msg.tool_calls.is_empty()
            {
                assistant_msg.content =
                    "*Response lost - Splitkick was closed before receiving a response.*"
                        .to_string();
            }

            // For completed runs with no content, add placeholder so the
            // assistant message isn't rendered as invisible/empty (#188).
            if run.status == RunStatus::Completed
                && assistant_msg.content.is_empty()
                && assistant_msg.tool_calls.is_empty()
            {
                log::warn!(
                    "Completed run {} for session {} has empty JSONL content",
                    run.run_id,
                    session_id
                );
                assistant_msg.content =
                    "*Response content was not captured for this completed run.*".to_string();
            }

            messages.push(assistant_msg);
        }
    }

    Ok(LoadedMessages {
        messages,
        total_runs,
        loaded_run_start_index: window.start_index,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::chat::storage::{load_metadata, with_metadata_mut};
    use crate::chat::types::PendingFork;
    use crate::runtime::RuntimeContext;

    fn start_test_run(app: &RuntimeContext, session_id: &str) {
        start_run(
            app,
            session_id,
            "worktree-1",
            "Starting",
            0,
            "user-1",
            "go",
            None,
            None,
            None,
            None,
            Some(Backend::Claude),
            None,
            None,
            serde_json::json!({ "id": "q", "message": "go" }),
        )
        .unwrap();
    }

    fn run_status(app: &RuntimeContext, session_id: &str) -> RunStatus {
        load_metadata(app, session_id).unwrap().unwrap().runs[0]
            .status
            .clone()
    }

    /// A page load (reload, another client) calls `check_resumable_sessions`
    /// while a send is still starting its CLI: the run is `Running` with no
    /// pid. It must stay running (#97).
    #[test]
    fn recovery_leaves_a_run_whose_send_is_still_starting() {
        let temp = tempfile::tempdir().unwrap();
        let app = RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let session_id = "session-97-starting";
        start_test_run(&app, session_id);

        let claim = crate::chat::commands::SendClaim::try_acquire(session_id).unwrap();
        let recovered = recover_incomplete_runs(&app).unwrap();
        assert!(recovered.iter().all(|run| run.session_id != session_id));
        assert_eq!(run_status(&app, session_id), RunStatus::Running);

        // Once nothing owns the run any more, it is a crash.
        drop(claim);
        recover_incomplete_runs(&app).unwrap();
        assert_eq!(run_status(&app, session_id), RunStatus::Crashed);
    }

    /// The next app start: the run belongs to a process that is gone.
    fn as_from_an_earlier_app(app: &RuntimeContext, session_id: &str) {
        with_existing_metadata_mut(app, session_id, |m| {
            m.unsent.as_mut().unwrap().instance = "earlier".to_string();
        })
        .unwrap();
    }

    /// #183: the app ended after the run was saved and before its CLI started.
    /// The message goes back to the front of the queue, once.
    #[test]
    fn a_run_whose_cli_never_started_goes_back_into_the_queue_once() {
        let temp = tempfile::tempdir().unwrap();
        let app = RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let session_id = "session-183-never-started";
        start_test_run(&app, session_id);
        with_existing_metadata_mut(&app, session_id, |m| {
            m.queued_messages
                .push(serde_json::json!({ "id": "later", "message": "later" }));
        })
        .unwrap();
        as_from_an_earlier_app(&app, session_id);

        let recovered = recover_incomplete_runs(&app).unwrap();
        assert!(recovered
            .iter()
            .any(|run| run.session_id == session_id && !run.resumable));
        recover_incomplete_runs(&app).unwrap();

        let metadata = load_metadata(&app, session_id).unwrap().unwrap();
        assert!(metadata.runs.is_empty());
        assert!(metadata.unsent.is_none());
        let ids: Vec<_> = metadata.queued_messages.iter().map(|m| &m["id"]).collect();
        assert_eq!(ids, ["q", "later"]);
        assert_eq!(metadata.queued_messages[0]["resent"], true);
        assert_eq!(metadata.queued_messages[0][AFTER_RESTART], true);
        let logs = std::fs::read_dir(get_session_dir(&app, session_id).unwrap())
            .unwrap()
            .flatten()
            .filter(|entry| entry.path().extension().is_some_and(|e| e == "jsonl"))
            .count();
        assert_eq!(logs, 0);
    }

    /// Nothing is sent again when the CLI may have started, when the message
    /// was sent again before, or when this very process accepted it.
    #[test]
    fn a_message_that_may_have_been_sent_stays_a_crashed_run() {
        let temp = tempfile::tempdir().unwrap();
        let app = RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        type Case = (&'static str, fn(&RuntimeContext, &str));
        let cases: [Case; 4] = [
            ("cli-started", |app, id| mark_prompt_sent(app, id).unwrap()),
            ("has-pid", |app, id| {
                as_from_an_earlier_app(app, id);
                with_existing_metadata_mut(app, id, |m| m.runs[0].pid = Some(u32::MAX - 1))
                    .unwrap();
            }),
            ("resent-before", |app, id| {
                as_from_an_earlier_app(app, id);
                with_existing_metadata_mut(app, id, |m| {
                    m.unsent.as_mut().unwrap().request["resent"] = Value::Bool(true);
                })
                .unwrap();
            }),
            ("same-process", |_, _| {}),
        ];
        for (session_id, prepare) in cases {
            start_test_run(&app, session_id);
            prepare(&app, session_id);
            recover_incomplete_runs(&app).unwrap();
            assert_eq!(
                run_status(&app, session_id),
                RunStatus::Crashed,
                "{session_id}"
            );
            let metadata = load_metadata(&app, session_id).unwrap().unwrap();
            assert!(metadata.queued_messages.is_empty(), "{session_id}");
        }
    }

    /// The sender of a remote prompt is saved on the run and comes back on
    /// the user message, so every client sees who sent it.
    #[test]
    fn user_message_keeps_its_sender() {
        let temp = tempfile::tempdir().unwrap();
        let app = RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let session_id = "session-sent-by";
        let sender = crate::chat::types::SentBy {
            login: Some("alice@example.com".to_string()),
            display_name: Some("Alice Example".to_string()),
            device: "laptop".to_string(),
            tags: vec![],
        };
        start_run(
            &app,
            session_id,
            "worktree-1",
            "Starting",
            0,
            "user-1",
            "go",
            None,
            None,
            None,
            None,
            Some(Backend::Claude),
            None,
            Some(sender.clone()),
            Value::Null,
        )
        .unwrap();

        let messages = load_session_messages(&app, session_id).unwrap();
        let user = messages.iter().find(|m| m.id == "user-1").unwrap();
        assert_eq!(user.sent_by.as_ref(), Some(&sender));
    }

    const OPEN_QUESTION_LINES: &str = concat!(
        r#"{"type":"system","subtype":"init","session_id":"claude-sid-155"}"#,
        "\n",
        r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_cmd","name":"Bash","input":{}}]}}"#,
        "\n",
        r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_cmd","content":"ok"}]}}"#,
        "\n",
        r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_q","name":"AskUserQuestion","input":{}}]}}"#,
        "\n",
    );

    /// A real run log of CLI 2.1.331: the permission answer ended the turn
    /// at the question (deny + interrupt), and the CLI wrote its own
    /// "rejected" tool result and an error result.
    const END_TURN_RUN_LOG: &str = include_str!("testdata/dialog_end_turn_run_log.jsonl");

    /// The CLI's own result for the ended question is not an answer, and the
    /// run did not fail: the session waits on the question.
    #[test]
    fn a_turn_ended_at_a_question_still_waits_and_has_no_error() {
        let lines: Vec<String> = END_TURN_RUN_LOG.lines().map(str::to_string).collect();
        assert_eq!(lines.len(), 4, "tool_use, tool_result, text, result");

        assert_eq!(open_dialog_kind(lines.iter().cloned()), Some("question"));

        let mut run = sample_run();
        run.backend = Some(Backend::Claude);
        let message = parse_run_to_message(&lines, &run).unwrap();
        assert_eq!(message.tool_calls.len(), 1);
        assert_eq!(message.tool_calls[0].name, "AskUserQuestion");
        assert_eq!(message.tool_calls[0].output, None);
        assert_eq!(message.content, "");

        let mut errors = crate::chat::claude::ClaudeRunErrorState::default();
        for line in &lines {
            errors.observe(&serde_json::from_str(line).unwrap());
        }
        assert_eq!(errors.run_error, None);
    }

    /// #155: only a question or plan with no tool result is still open.
    #[test]
    fn finds_the_question_a_run_ended_on() {
        let lines = || OPEN_QUESTION_LINES.lines().map(str::to_string);
        assert_eq!(open_dialog_kind(lines()), Some("question"));

        let answered = lines().chain(std::iter::once(
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_q","content":"Teal"}]}}"#
                .to_string(),
        ));
        assert_eq!(open_dialog_kind(answered), None);

        let plan = std::iter::once(
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_p","name":"ExitPlanMode","input":{}}]}}"#
                .to_string(),
        );
        assert_eq!(open_dialog_kind(plan), Some("plan"));
    }

    /// #155: the app quit (or crashed) while a Claude run waited on a
    /// question, and the CLI ended there. On the next start the run counts as
    /// paused: completed, waiting for the answer, and resumable.
    #[test]
    fn recovery_keeps_a_run_that_ended_on_a_question_waiting() {
        let temp = tempfile::tempdir().unwrap();
        let app = RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let session_id = "session-155-paused";
        start_test_run(&app, session_id);
        let run_id = load_metadata(&app, session_id).unwrap().unwrap().runs[0]
            .run_id
            .clone();
        let path = get_session_dir(&app, session_id)
            .unwrap()
            .join(format!("{run_id}.jsonl"));
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();
        std::io::Write::write_all(&mut file, OPEN_QUESTION_LINES.as_bytes()).unwrap();

        recover_incomplete_runs(&app).unwrap();

        let metadata = load_metadata(&app, session_id).unwrap().unwrap();
        assert_eq!(metadata.runs[0].status, RunStatus::Completed);
        assert!(metadata.waiting_for_input);
        assert_eq!(metadata.waiting_for_input_type.as_deref(), Some("question"));
        assert_eq!(
            metadata.claude_session_id.as_deref(),
            Some("claude-sid-155")
        );
    }

    /// #159: the waiting state must be in the saved session. The app quit
    /// right after the CLI ended its turn at a question, before the run was
    /// finalized. The log holds the CLI's closing lines and an error result;
    /// on the next start the session waits on the question, with no error.
    #[test]
    fn recovery_keeps_a_turn_the_cli_ended_at_a_question_waiting() {
        let temp = tempfile::tempdir().unwrap();
        let app = RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let session_id = "session-159-ended-turn";
        start_test_run(&app, session_id);
        let run_id = load_metadata(&app, session_id).unwrap().unwrap().runs[0]
            .run_id
            .clone();
        let path = get_session_dir(&app, session_id)
            .unwrap()
            .join(format!("{run_id}.jsonl"));
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();
        std::io::Write::write_all(&mut file, END_TURN_RUN_LOG.as_bytes()).unwrap();

        recover_incomplete_runs(&app).unwrap();

        let metadata = load_metadata(&app, session_id).unwrap().unwrap();
        assert_eq!(metadata.runs[0].status, RunStatus::Completed);
        assert_eq!(metadata.runs[0].run_error, None);
        assert!(metadata.waiting_for_input);
        assert_eq!(metadata.waiting_for_input_type.as_deref(), Some("question"));
    }

    /// A CLI without `interrupt` gets Splitkick's denial text as the result
    /// of the question. A rebuild from the log must not show it as the answer.
    #[test]
    fn a_denied_question_of_a_cli_without_interrupt_keeps_no_output() {
        let lines: Vec<String> = END_TURN_RUN_LOG
            .lines()
            .take(2)
            .map(|line| {
                let mut value: serde_json::Value = serde_json::from_str(line).unwrap();
                if value["type"] == "user" {
                    value["message"]["content"][0]["content"] =
                        serde_json::json!(crate::chat::claude_dialog::END_TURN_MESSAGE);
                    value["tool_result_meta"][0]["non_execution_kind"] =
                        serde_json::json!("permission-rule");
                }
                value.to_string()
            })
            .collect();

        assert_eq!(open_dialog_kind(lines.iter().cloned()), Some("question"));
        let mut run = sample_run();
        run.backend = Some(Backend::Claude);
        let message = parse_run_to_message(&lines, &run).unwrap();
        assert_eq!(message.tool_calls.len(), 1);
        assert_eq!(message.tool_calls[0].output, None);
    }

    /// A fork's marker must survive the *start* of its first turn and only go
    /// when that turn finishes. Cleared at the start, a cancelled first turn
    /// would lose `--fork-session` while the source's resume id is still on the
    /// session, and the next send would append to the source transcript.
    #[test]
    fn a_pending_fork_survives_a_started_run_and_goes_when_it_completes() {
        let temp = tempfile::tempdir().unwrap();
        let app = RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let (session_id, worktree_id, name) = ("session-fork", "worktree-1", "Fork of x");

        with_metadata_mut(&app, session_id, worktree_id, name, 0, |metadata| {
            metadata.pending_fork = Some(PendingFork::Native);
            metadata.pending_handoff_from = Some("agent-old-session".to_string());
            metadata.pending_move = Some(crate::chat::types::PendingMove {
                from_path: "/old/worktree".to_string(),
            });
            Ok(())
        })
        .unwrap();

        let mut writer = start_run(
            &app,
            session_id,
            worktree_id,
            name,
            0,
            "user-1",
            "go",
            None,
            None,
            None,
            None,
            Some(Backend::Claude),
            None,
            None,
            Value::Null,
        )
        .unwrap();

        assert_eq!(
            load_metadata(&app, session_id)
                .unwrap()
                .unwrap()
                .pending_fork,
            Some(PendingFork::Native),
            "the marker must still be there while the turn runs"
        );
        assert!(
            load_metadata(&app, session_id)
                .unwrap()
                .unwrap()
                .pending_move
                .is_some(),
            "the move marker must still be there while the turn runs"
        );
        assert!(
            load_metadata(&app, session_id)
                .unwrap()
                .unwrap()
                .pending_handoff_from
                .is_some(),
            "a restarted agent's handoff must still be there while the turn runs"
        );

        writer
            .complete("assistant-1", Some("claude-sid-new"), None, None)
            .unwrap();

        assert_eq!(
            load_metadata(&app, session_id)
                .unwrap()
                .unwrap()
                .pending_fork,
            None,
            "a finished turn consumes the marker"
        );
        assert_eq!(
            load_metadata(&app, session_id)
                .unwrap()
                .unwrap()
                .pending_move,
            None,
            "a finished turn consumes the move marker"
        );
        assert_eq!(
            load_metadata(&app, session_id)
                .unwrap()
                .unwrap()
                .pending_handoff_from,
            None,
            "a finished turn consumes a restarted agent's handoff"
        );
    }

    fn sample_run() -> RunEntry {
        RunEntry {
            sent_by: None,
            run_id: "run-123".to_string(),
            user_message_id: "user-123".to_string(),
            user_message: "continue".to_string(),
            model: Some("gpt-5.4".to_string()),
            execution_mode: Some("plan".to_string()),
            thinking_level: None,
            effort_level: None,
            backend: Some(Backend::Codex),
            custom_profile_name: None,
            started_at: 1,
            ended_at: Some(2),
            status: RunStatus::Completed,
            assistant_message_id: Some("assistant-123".to_string()),
            cancelled: false,
            recovered: false,
            claude_session_id: None,
            pid: None,
            pid_start: None,
            usage: None,
            codex_thread_id: None,
            codex_turn_id: None,
            cursor_chat_id: None,
            grok_session_id: None,
            kimi_session_id: None,
            antigravity_session_id: None,
            checkpoint_id: None,
            limit_hit: None,
            run_error: None,
        }
    }

    #[test]
    fn antigravity_history_uses_stream_json_parser() {
        let mut run = sample_run();
        run.backend = Some(Backend::Antigravity);
        run.model = Some("antigravity/auto".to_string());
        let lines = vec![
            r#"{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"Hello from Antigravity"}}"#.to_string(),
            r#"{"event":"result","result":{"status":"SUCCESS","response":"Hello from Antigravity"}}"#.to_string(),
        ];

        assert!(run_uses_antigravity_history_parser(
            &Backend::Antigravity,
            &run
        ));
        let message = super::super::antigravity::parse_antigravity_run_to_message(&lines, &run)
            .expect("Antigravity history message");
        assert_eq!(message.content, "Hello from Antigravity");
    }

    fn sample_assistant_message() -> ChatMessage {
        ChatMessage {
            sent_by: None,
            id: "assistant-123".to_string(),
            session_id: "session-123".to_string(),
            role: MessageRole::Assistant,
            content: "Here is the plan".to_string(),
            timestamp: 2,
            tool_calls: vec![],
            content_blocks: vec![ContentBlock::Text {
                text: "Here is the plan".to_string(),
            }],
            cancelled: false,
            plan_approved: false,
            model: None,
            backend: None,
            execution_mode: None,
            thinking_level: None,
            effort_level: None,
            recovered: false,
            usage: None,
        }
    }

    #[test]
    fn injects_synthetic_exit_plan_for_completed_opencode_plan_runs() {
        let run = sample_run();
        let mut msg = sample_assistant_message();

        assert!(should_inject_synthetic_exit_plan(
            &Backend::Opencode,
            &run,
            &msg,
        ));

        inject_synthetic_exit_plan(&Backend::Opencode, &run.run_id, &mut msg);

        assert_eq!(msg.tool_calls.len(), 1);
        assert_eq!(msg.tool_calls[0].name, "ExitPlanMode");
        assert_eq!(msg.tool_calls[0].id, "synthetic-exit-plan-run-123");
    }

    #[test]
    fn injects_synthetic_exit_plan_for_completed_commandcode_plan_runs() {
        let run = sample_run();
        let mut msg = sample_assistant_message();

        assert!(should_inject_synthetic_exit_plan(
            &Backend::Commandcode,
            &run,
            &msg,
        ));

        inject_synthetic_exit_plan(&Backend::Commandcode, &run.run_id, &mut msg);

        assert_eq!(msg.tool_calls.len(), 1);
        assert_eq!(msg.tool_calls[0].name, "ExitPlanMode");
        assert_eq!(msg.tool_calls[0].id, "synthetic-exit-plan-run-123");
    }

    #[test]
    fn injects_synthetic_exit_plan_for_completed_pi_plan_runs() {
        let run = sample_run();
        let mut msg = sample_assistant_message();

        assert!(should_inject_synthetic_exit_plan(&Backend::Pi, &run, &msg));

        inject_synthetic_exit_plan(&Backend::Pi, &run.run_id, &mut msg);

        assert_eq!(msg.tool_calls.len(), 1);
        assert_eq!(msg.tool_calls[0].name, "ExitPlanMode");
        assert_eq!(msg.tool_calls[0].id, "synthetic-exit-plan-run-123");
    }

    #[test]
    fn injects_synthetic_exit_plan_for_recovered_kimi_plan_runs() {
        let run = sample_run();
        let mut msg = sample_assistant_message();

        assert!(should_inject_synthetic_exit_plan(
            &Backend::Kimi,
            &run,
            &msg
        ));

        inject_synthetic_exit_plan(&Backend::Kimi, &run.run_id, &mut msg);

        assert_eq!(msg.tool_calls[0].name, "ExitPlanMode");
        assert_eq!(msg.tool_calls[0].input["source"], "kimi");
        assert_eq!(msg.tool_calls[0].input["plan"], "Here is the plan");
    }

    #[test]
    fn injects_synthetic_exit_plan_for_recovered_antigravity_plan_runs() {
        let run = sample_run();
        let mut msg = sample_assistant_message();

        assert!(should_inject_synthetic_exit_plan(
            &Backend::Antigravity,
            &run,
            &msg
        ));

        inject_synthetic_exit_plan(&Backend::Antigravity, &run.run_id, &mut msg);

        assert_eq!(msg.tool_calls[0].name, "ExitPlanMode");
        assert_eq!(msg.tool_calls[0].input["source"], "antigravity");
        assert_eq!(msg.tool_calls[0].input["plan"], "Here is the plan");
    }

    #[test]
    fn injects_synthetic_exit_plan_for_recovered_grok_plan_runs() {
        let run = sample_run();
        let plan = r#"# Server Migration Plan

## Overview
Move services between instances without downtime.

## Tasks
1. Start instance a on a free port
2. Start instance b on a free port
3. Run transfer and verify both stay healthy

### Testing
- [ ] Smoke both instances
- [ ] Confirm transfer logs are clean
"#;
        let mut msg = ChatMessage {
            content: plan.to_string(),
            ..sample_assistant_message()
        };

        assert!(should_inject_synthetic_exit_plan(
            &Backend::Grok,
            &run,
            &msg
        ));

        inject_synthetic_exit_plan(&Backend::Grok, &run.run_id, &mut msg);

        assert_eq!(msg.tool_calls[0].name, "ExitPlanMode");
        assert_eq!(msg.tool_calls[0].input["source"], "grok");
        assert_eq!(msg.tool_calls[0].input["plan"], plan);
    }

    #[test]
    fn does_not_inject_grok_plan_for_research_preamble() {
        let run = sample_run();
        let msg = ChatMessage {
            content: "I'll draft a full Hermes integration plan with Hermes profiles as a first-class requirement. Gathering Jean's backend patterns first.".to_string(),
            ..sample_assistant_message()
        };

        assert!(!should_inject_synthetic_exit_plan(
            &Backend::Grok,
            &run,
            &msg
        ));
    }

    #[test]
    fn does_not_inject_for_codex_backend() {
        // Codex handles plan events via its own schema-based parser,
        // so no synthetic injection is needed.
        let run = sample_run();
        let msg = sample_assistant_message();

        assert!(!should_inject_synthetic_exit_plan(
            &Backend::Codex,
            &run,
            &msg,
        ));
    }

    #[test]
    fn does_not_inject_when_exit_plan_mode_already_exists() {
        let run = sample_run();
        let mut msg = sample_assistant_message();
        msg.tool_calls.push(ToolCall {
            id: "existing-exit".to_string(),
            name: "ExitPlanMode".to_string(),
            input: serde_json::json!({"plan": "keep existing"}),
            output: None,
            parent_tool_use_id: None,
        });

        assert!(!should_inject_synthetic_exit_plan(
            &Backend::Opencode,
            &run,
            &msg,
        ));
    }

    #[test]
    fn does_not_inject_for_cursor_when_text_is_not_a_plan() {
        let run = sample_run();
        let msg = ChatMessage {
            content: "Hi — what would you like me to plan?".to_string(),
            ..sample_assistant_message()
        };

        assert!(!should_inject_synthetic_exit_plan(
            &Backend::Cursor,
            &run,
            &msg,
        ));
    }

    #[test]
    fn should_inject_synthetic_enter_plan_always_returns_false() {
        let run = sample_run();
        let msg = sample_assistant_message();

        assert!(!should_inject_synthetic_enter_plan(
            &Backend::Cursor,
            &run,
            &msg,
        ));
    }

    #[test]
    fn inject_synthetic_enter_plan_is_noop_for_cursor() {
        let mut msg = sample_assistant_message();
        let before_tool_count = msg.tool_calls.len();

        inject_synthetic_enter_plan("run-123", &mut msg);

        assert_eq!(msg.tool_calls.len(), before_tool_count);
    }

    #[test]
    fn renderable_window_backfills_past_recent_cancelled_runs() {
        let mut runs = Vec::new();
        for index in 0..3 {
            runs.push(RunEntry {
                run_id: format!("completed-{index}"),
                user_message_id: format!("user-completed-{index}"),
                user_message: format!("completed prompt {index}"),
                started_at: index as u64,
                ended_at: Some(index as u64 + 1),
                ..sample_run()
            });
        }
        for index in 0..10 {
            runs.push(RunEntry {
                run_id: format!("cancelled-{index}"),
                user_message_id: format!("user-cancelled-{index}"),
                user_message: format!("cancelled prompt {index}"),
                started_at: 100 + index as u64,
                ended_at: Some(101 + index as u64),
                status: RunStatus::Cancelled,
                assistant_message_id: None,
                cancelled: true,
                ..sample_run()
            });
        }

        let window = select_renderable_run_window(&runs, Some(10), None, |_, run| {
            run.is_renderable_in_chat_history()
        });

        assert_eq!(window.start_index, 0);
        assert_eq!(window.run_indices, vec![0, 1, 2]);
    }

    #[test]
    fn renderable_window_includes_cancelled_runs_with_assistant_id() {
        let runs = vec![RunEntry {
            run_id: "cancelled-with-assistant".to_string(),
            user_message_id: "user-cancelled".to_string(),
            user_message: "cancelled prompt".to_string(),
            status: RunStatus::Cancelled,
            assistant_message_id: Some("assistant-cancelled".to_string()),
            cancelled: true,
            ..sample_run()
        }];

        let window = select_renderable_run_window(&runs, Some(10), None, |_, run| {
            run.is_renderable_in_chat_history()
        });

        assert_eq!(window.run_indices, vec![0]);
    }

    #[test]
    fn renderable_window_can_include_cancelled_codex_runs_with_persisted_artifacts() {
        let runs = vec![RunEntry {
            run_id: "cancelled-with-artifacts".to_string(),
            user_message_id: "user-cancelled".to_string(),
            user_message: "continue".to_string(),
            status: RunStatus::Cancelled,
            assistant_message_id: None,
            cancelled: true,
            ..sample_run()
        }];

        let window = select_renderable_run_window(&runs, Some(10), None, |_, run| {
            run.is_renderable_in_chat_history() || run.run_id == "cancelled-with-artifacts"
        });

        assert_eq!(window.run_indices, vec![0]);
    }

    #[test]
    fn parse_run_preserves_steered_user_messages() {
        let run = sample_run();
        let lines = vec![
            r#"{"_run_meta":true}"#.to_string(),
            r#"{"type":"steered_user_message","text":"2"}"#.to_string(),
            r#"{"type":"steered_user_message","text":"3"}"#.to_string(),
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]}}"#
                .to_string(),
        ];

        let message = parse_run_to_message(&lines, &run).unwrap();

        assert!(matches!(
            &message.content_blocks[0],
            ContentBlock::UserInput { text } if text == "2"
        ));
        assert!(matches!(
            &message.content_blocks[1],
            ContentBlock::UserInput { text } if text == "3"
        ));
        assert!(matches!(
            &message.content_blocks[2],
            ContentBlock::Text { text } if text == "done"
        ));
    }

    #[test]
    fn parse_run_extracts_task_tool_result_from_content_blocks() {
        let run = sample_run();
        let tool_id = "toolu_task_report";
        let lines = vec![
            serde_json::json!({
                "type": "assistant",
                "message": {
                    "content": [{
                        "type": "tool_use",
                        "id": tool_id,
                        "name": "Task",
                        "input": {
                            "description": "Explore auth",
                            "prompt": "Find how auth works",
                            "subagent_type": "Explore"
                        }
                    }]
                }
            })
            .to_string(),
            serde_json::json!({
                "type": "user",
                "message": {
                    "content": [{
                        "type": "tool_result",
                        "tool_use_id": tool_id,
                        "content": [
                            { "type": "text", "text": "Findings: auth uses JWT middleware." },
                            { "type": "text", "text": "Entry point is `src/auth.rs`." }
                        ]
                    }]
                }
            })
            .to_string(),
        ];

        let msg = parse_run_to_message(&lines, &run).unwrap();

        assert_eq!(msg.tool_calls.len(), 1);
        assert_eq!(msg.tool_calls[0].name, "Task");
        assert_eq!(
            msg.tool_calls[0].output.as_deref(),
            Some("Findings: auth uses JWT middleware.\nEntry point is `src/auth.rs`.")
        );
    }

    #[test]
    fn parse_run_extracts_tool_result_from_string_content() {
        let run = sample_run();
        let tool_id = "toolu_read_file";
        let lines = vec![
            serde_json::json!({
                "type": "assistant",
                "message": {
                    "content": [{
                        "type": "tool_use",
                        "id": tool_id,
                        "name": "Read",
                        "input": { "file_path": "README.md" }
                    }]
                }
            })
            .to_string(),
            serde_json::json!({
                "type": "user",
                "message": {
                    "content": [{
                        "type": "tool_result",
                        "tool_use_id": tool_id,
                        "content": "# Hello\n\nWorld"
                    }]
                }
            })
            .to_string(),
        ];

        let msg = parse_run_to_message(&lines, &run).unwrap();

        assert_eq!(msg.tool_calls.len(), 1);
        assert_eq!(
            msg.tool_calls[0].output.as_deref(),
            Some("# Hello\n\nWorld")
        );
    }

    #[test]
    fn tool_result_content_to_string_handles_shapes() {
        assert_eq!(
            tool_result_content_to_string(&serde_json::json!("plain")),
            "plain"
        );
        assert_eq!(
            tool_result_content_to_string(&serde_json::json!([
                { "type": "text", "text": "a" },
                { "type": "image", "source": {} },
                { "type": "text", "text": "b" }
            ])),
            "a\nb"
        );
        assert_eq!(
            tool_result_content_to_string(&serde_json::json!({ "unexpected": true })),
            ""
        );
    }

    #[test]
    fn parse_run_drops_unavailable_ask_user_question_errors() {
        let run = sample_run();
        let tool_id = "toolu_unavailable_question";
        let lines = vec![
            serde_json::json!({
                "type": "assistant",
                "message": {
                    "content": [{
                        "type": "tool_use",
                        "id": tool_id,
                        "name": "AskUserQuestion",
                        "input": {
                            "questions": "[{\"question\":\"Pick one\",\"options\":[{\"label\":\"A\"}]}]"
                        }
                    }]
                }
            })
            .to_string(),
            serde_json::json!({
                "type": "user",
                "message": {
                    "content": [{
                        "type": "tool_result",
                        "tool_use_id": tool_id,
                        "is_error": true,
                        "content": "<tool_use_error>Error: No such tool available: AskUserQuestion. AskUserQuestion exists but is not enabled in this context. Use one of the available tools instead.</tool_use_error>"
                    }]
                }
            })
            .to_string(),
        ];

        let msg = parse_run_to_message(&lines, &run).unwrap();

        assert!(msg.tool_calls.is_empty());
        assert!(msg.content_blocks.is_empty());
    }

    #[test]
    fn parse_run_skips_claude_compaction_summary_text() {
        let run = RunEntry {
            sent_by: None,
            run_id: "run-compact".to_string(),
            user_message_id: "user-compact".to_string(),
            user_message: "continue".to_string(),
            model: Some("claude-sonnet-4-6".to_string()),
            execution_mode: Some("yolo".to_string()),
            thinking_level: None,
            effort_level: None,
            backend: Some(Backend::Claude),
            custom_profile_name: None,
            started_at: 1,
            ended_at: Some(2),
            status: RunStatus::Cancelled,
            assistant_message_id: Some("assistant-compact".to_string()),
            cancelled: true,
            recovered: false,
            claude_session_id: None,
            pid: None,
            pid_start: None,
            usage: None,
            codex_thread_id: None,
            codex_turn_id: None,
            cursor_chat_id: None,
            grok_session_id: None,
            kimi_session_id: None,
            antigravity_session_id: None,
            checkpoint_id: None,
            limit_hit: None,
            run_error: None,
        };

        let lines = vec![
            r#"{"type":"system","subtype":"compact_boundary","compact_metadata":{"trigger":"auto","pre_tokens":170298}}"#.to_string(),
            serde_json::json!({
                "type": "assistant",
                "message": {
                    "content": [{
                        "type": "text",
                        "text": "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary:\n- old compacted work\n\nContinue the conversation from where it left off without asking the user any further questions."
                    }]
                }
            })
            .to_string(),
            serde_json::json!({
                "type": "assistant",
                "message": {
                    "content": [{
                        "type": "text",
                        "text": "Actual partial response."
                    }]
                }
            })
            .to_string(),
        ];

        let msg = parse_run_to_message(&lines, &run).unwrap();

        assert_eq!(msg.content, "Actual partial response.");
        assert_eq!(msg.content_blocks.len(), 1);
        assert!(matches!(
            &msg.content_blocks[0],
            ContentBlock::Text { text } if text == "Actual partial response."
        ));
    }
}

/// Mark any running run for this session as cancelled (called by cancel_process)
/// This is called synchronously when the user cancels, before emitting chat:cancelled event.
/// This ensures the metadata is updated immediately, not after tail_claude_output times out.
pub fn mark_running_run_cancelled(app: &tauri::AppHandle, session_id: &str) -> Result<(), String> {
    let now = now_timestamp();
    update_metadata_if_exists(app, session_id, |metadata| {
        let mut modified = false;

        for run in &mut metadata.runs {
            if run.status == RunStatus::Running {
                run.status = RunStatus::Cancelled;
                run.ended_at = Some(now);
                run.cancelled = true;
                // Set a placeholder assistant_message_id so this run is NOT treated
                // as undo_send during the race window between this immediate metadata
                // write and the deferred run_log_writer.cancel() in commands.rs.
                // The command handler will overwrite with the real ID (or None for
                // instant cancel with no content).
                run.assistant_message_id = Some(format!("pending-{}", run.run_id));
                modified = true;
                log::trace!(
                    "Marked run {} as cancelled for session {}",
                    run.run_id,
                    session_id
                );
            }
        }
        modified
    })?;

    Ok(())
}

/// Persist partial assistant content to the latest cancelled run's JSONL file.
/// Called by the frontend when a stream is cancelled but partial content was visible.
/// This ensures the content survives app reload (the command handler may not have
/// finished writing the synthetic JSONL line yet).
pub fn persist_partial_cancelled_content(
    app: &tauri::AppHandle,
    session_id: &str,
    content: &str,
    tool_calls: &[ToolCall],
    content_blocks: &[ContentBlock],
) -> Result<(), String> {
    let metadata = match load_metadata(app, session_id)? {
        Some(m) => m,
        None => return Err("No metadata for session".to_string()),
    };

    // Find the latest cancelled run
    let run = metadata
        .runs
        .iter()
        .rev()
        .find(|r| r.status == RunStatus::Cancelled)
        .ok_or("No cancelled run found")?;

    let path = get_run_log_path(app, session_id, &run.run_id)?;

    // Reconcile the frontend's authoritative streaming view with whatever the
    // backend already managed to flush before the kill. The previous "skip if
    // any assistant content exists" logic dropped tool calls in web access mode
    // where the backend's incremental writes lagged behind frontend Zustand state.
    //
    // We scan the existing JSONL for tool_use ids, tool_result ids, and whether
    // any text-bearing assistant block is present. Then we append only the
    // pieces the disk is missing. parse_run_to_message() accumulates tool_calls
    // and text across multiple assistant lines, so appending will not duplicate.
    let existing_lines = read_run_log(app, session_id, &run.run_id).unwrap_or_default();
    let mut existing_tool_use_ids: std::collections::HashSet<String> =
        std::collections::HashSet::new();
    let mut existing_tool_result_ids: std::collections::HashSet<String> =
        std::collections::HashSet::new();
    let mut existing_has_text = false;

    for line in &existing_lines {
        let msg: serde_json::Value = match serde_json::from_str(line) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let blocks = msg
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_array());
        let Some(blocks) = blocks else { continue };
        for block in blocks {
            let block_type = block.get("type").and_then(|v| v.as_str()).unwrap_or("");
            match (msg_type, block_type) {
                ("assistant", "tool_use") => {
                    if let Some(id) = block.get("id").and_then(|v| v.as_str()) {
                        existing_tool_use_ids.insert(id.to_string());
                    }
                }
                ("assistant", "text") => {
                    let text = block.get("text").and_then(|v| v.as_str()).unwrap_or("");
                    if !text.trim().is_empty() && !is_claude_compaction_summary_text(text) {
                        existing_has_text = true;
                    }
                }
                ("user", "tool_result") => {
                    if let Some(id) = block.get("tool_use_id").and_then(|v| v.as_str()) {
                        existing_tool_result_ids.insert(id.to_string());
                    }
                }
                _ => {}
            }
        }
    }

    // Determine what's missing from disk
    let missing_tool_calls: Vec<&ToolCall> = tool_calls
        .iter()
        .filter(|tc| !existing_tool_use_ids.contains(&tc.id))
        .collect();
    let missing_tool_results: Vec<&ToolCall> = tool_calls
        .iter()
        .filter(|tc| tc.output.is_some() && !existing_tool_result_ids.contains(&tc.id))
        .collect();
    let needs_text = !existing_has_text
        && !content.trim().is_empty()
        && !is_claude_compaction_summary_text(content);

    if missing_tool_calls.is_empty() && missing_tool_results.is_empty() && !needs_text {
        log::trace!(
            "JSONL already in sync with frontend payload for session {session_id}, skipping persist"
        );
        return Ok(());
    }

    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("Failed to open run log for partial content: {e}"))?;

    // Build a single synthetic assistant line containing only the blocks the
    // disk is missing. We prefer the order from `content_blocks` when present
    // so text/tool_use interleaving roughly matches the original stream.
    let mut blocks: Vec<serde_json::Value> = Vec::new();
    let mut wrote_text = !needs_text;

    if !content_blocks.is_empty() {
        for cb in content_blocks {
            match cb {
                ContentBlock::Text { text } => {
                    if !wrote_text
                        && !text.trim().is_empty()
                        && !is_claude_compaction_summary_text(text)
                    {
                        blocks.push(serde_json::json!({"type": "text", "text": text}));
                        wrote_text = true;
                    }
                }
                ContentBlock::ToolUse { tool_call_id } => {
                    if existing_tool_use_ids.contains(tool_call_id) {
                        continue;
                    }
                    if let Some(tc) = tool_calls.iter().find(|t| t.id == *tool_call_id) {
                        blocks.push(serde_json::json!({
                            "type": "tool_use",
                            "id": tc.id,
                            "name": tc.name,
                            "input": tc.input
                        }));
                    } else {
                        blocks.push(serde_json::json!({
                            "type": "tool_use",
                            "id": tool_call_id,
                            "name": "",
                            "input": null
                        }));
                    }
                }
                ContentBlock::Thinking { thinking } => {
                    blocks.push(serde_json::json!({"type": "thinking", "thinking": thinking}));
                }
                ContentBlock::UserInput { text } => {
                    blocks.push(serde_json::json!({"type": "user_input", "text": text}));
                }
            }
        }
    }

    // Append any tool_calls that weren't represented in content_blocks (e.g.,
    // when the frontend payload had tool_calls without matching ToolUse blocks).
    for tc in &missing_tool_calls {
        let already_in_blocks = blocks.iter().any(|b| {
            b.get("type").and_then(|v| v.as_str()) == Some("tool_use")
                && b.get("id").and_then(|v| v.as_str()) == Some(tc.id.as_str())
        });
        if already_in_blocks {
            continue;
        }
        blocks.push(serde_json::json!({
            "type": "tool_use",
            "id": tc.id,
            "name": tc.name,
            "input": tc.input
        }));
    }

    // Fallback: text-only when no structured blocks were supplied.
    if blocks.is_empty() && !wrote_text && !content.trim().is_empty() {
        blocks.push(serde_json::json!({"type": "text", "text": content}));
        wrote_text = true;
    }

    if !blocks.is_empty() {
        let synthetic = serde_json::json!({
            "type": "assistant",
            "message": { "content": blocks }
        });
        writeln!(file, "{synthetic}")
            .map_err(|e| format!("Failed to write partial content: {e}"))?;
    }

    // Write any tool_results the disk is missing as separate user messages so
    // parse_run_to_message() can associate outputs with their tool calls.
    for tc in &missing_tool_results {
        let output = tc.output.as_deref().unwrap_or("");
        let tool_result = serde_json::json!({
            "type": "user",
            "message": {
                "content": [{
                    "type": "tool_result",
                    "tool_use_id": tc.id,
                    "content": output
                }]
            }
        });
        writeln!(file, "{tool_result}").map_err(|e| format!("Failed to write tool result: {e}"))?;
    }

    file.flush()
        .map_err(|e| format!("Failed to flush partial content: {e}"))?;

    log::trace!(
        "Reconciled partial cancelled content for session {session_id} \
         (added {} tool_uses, {} tool_results, text_added={}; total payload: {} chars, {} blocks, {} tool calls)",
        missing_tool_calls.len(),
        missing_tool_results.len(),
        wrote_text && needs_text,
        content.len(),
        content_blocks.len(),
        tool_calls.len(),
    );
    Ok(())
}

// ============================================================================
// Recovery Functions
// ============================================================================

/// Info about a recovered run
#[derive(Debug, Clone, serde::Serialize)]
pub struct RecoveredRun {
    pub session_id: String,
    pub worktree_id: String,
    pub run_id: String,
    pub user_message: String,
    /// True if the process is still running and can be resumed
    pub resumable: bool,
    /// Execution mode of the run (plan/build/yolo) for UI status restoration
    pub execution_mode: Option<String>,
    /// Unix timestamp (seconds) when the run started — used to restore elapsed time on reload
    pub started_at: u64,
}

/// A run that kept going while the app was closed: still alive at the next
/// start, or ended on its own with a result.
#[derive(Debug, Clone, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClosedRun {
    pub session_id: String,
    /// The session's name, for the note.
    pub session_name: String,
    pub worktree_id: String,
    /// True = ended while the app was closed; false = still running.
    pub finished: bool,
}

/// Whether `recover_incomplete_runs` already ran in this process. Only its
/// first call sees the runs that outlived the previous process; a later one
/// (a reload, a web client) would count them again.
static FIRST_RECOVERY_DONE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
static CLOSED_RUNS: std::sync::Mutex<Option<Vec<ClosedRun>>> = std::sync::Mutex::new(None);

/// The runs that continued while the app was closed, once per process: the
/// first call returns them, every later call an empty list.
pub fn take_closed_runs() -> Vec<ClosedRun> {
    CLOSED_RUNS
        .lock()
        .ok()
        .and_then(|mut runs| runs.take())
        .unwrap_or_default()
}

/// Check for and recover incomplete runs across all sessions
/// Called on app startup to handle crashed runs from previous session
pub fn recover_incomplete_runs(app: &tauri::AppHandle) -> Result<Vec<RecoveredRun>, String> {
    let session_ids = list_all_session_ids(app)?;
    let mut recovered = Vec::new();
    let first_recovery = !FIRST_RECOVERY_DONE.swap(true, std::sync::atomic::Ordering::SeqCst);
    let mut closed_runs = Vec::new();

    // Sessions with active process/cancel-flag registrations are currently
    // being managed by send_chat_message — skip them entirely. Without this
    // guard, a web-access client refresh would call check_resumable_sessions,
    // mark an already-tailed run as Resumable, and resume_session would start
    // a second tail from the beginning of the file — duplicating every event.
    let actively_managed = super::registry::get_actively_managed_sessions();

    for session_id in session_ids {
        // A send that is still starting its CLI has a `Running` run without a
        // pid or registry entry yet. Without this, a page loaded in that
        // window (a reload, another Web Access client) marked it Crashed (#97).
        if actively_managed.contains(&session_id) || super::commands::has_active_send(&session_id) {
            continue;
        }
        recover_session_runs(app, &session_id, &mut recovered, &mut closed_runs)?;
    }

    if first_recovery {
        if let Ok(mut slot) = CLOSED_RUNS.lock() {
            *slot = Some(closed_runs);
        }
    }

    if !recovered.is_empty() {
        log::trace!("Recovered {} run(s) from previous session", recovered.len());
    }

    Ok(recovered)
}

/// Bring the saved runs of one session in line with their processes: a live one
/// becomes `Resumable`, a dead one gets its final state. Only for a session that
/// nothing in this process follows.
pub(crate) fn recover_session_runs(
    app: &tauri::AppHandle,
    session_id: &str,
    recovered: &mut Vec<RecoveredRun>,
    closed_runs: &mut Vec<ClosedRun>,
) -> Result<(), String> {
    let mut never_started = None;
    // Under the metadata lock: the JSONL reads below can take a while, and a
    // write in that window (a permission change, #101) must not be lost.
    update_metadata_if_exists(app, session_id, |metadata| {
        let metadata_backend = metadata.backend.clone();

        never_started =
            requeue_never_started(metadata).map(|run| (run, metadata.queued_messages.clone()));
        let mut modified = never_started.is_some();
        if let Some((run, _)) = &never_started {
            recovered.push(RecoveredRun {
                session_id: session_id.to_string(),
                worktree_id: metadata.worktree_id.clone(),
                run_id: run.run_id.clone(),
                user_message: run.user_message.clone(),
                resumable: false,
                execution_mode: run.execution_mode.clone(),
                started_at: run.started_at,
            });
        }

        for run in &mut metadata.runs {
            // Handle both Running (normal crash recovery) and Resumable (stale from
            // a previous recovery that never completed — e.g. app crashed twice)
            if run.status == RunStatus::Running || run.status == RunStatus::Resumable {
                let process_alive = run.process_alive();

                if process_alive {
                    run.status = RunStatus::Resumable;
                    modified = true;
                    closed_runs.push(ClosedRun {
                        session_id: session_id.to_string(),
                        session_name: metadata.name.clone(),
                        worktree_id: metadata.worktree_id.clone(),
                        finished: false,
                    });

                    recovered.push(RecoveredRun {
                        session_id: session_id.to_string(),
                        worktree_id: metadata.worktree_id.clone(),
                        run_id: run.run_id.clone(),
                        user_message: run.user_message.clone(),
                        resumable: true,
                        execution_mode: run.execution_mode.clone(),
                        started_at: run.started_at,
                    });

                    log::trace!(
                        "Found resumable run: {} in session {} (PID: {:?})",
                        run.run_id,
                        session_id,
                        run.pid
                    );
                } else {
                    // Process is dead - check if it completed successfully
                    let completed = jsonl_has_result_line(app, session_id, &run.run_id);
                    let is_claude =
                        run.backend.as_ref().unwrap_or(&metadata_backend) == &Backend::Claude;
                    // A Claude run that ended at an open question or plan
                    // (app quit or crash while it waited) is paused, not
                    // crashed: it waits for the answer, which resumes it (#155).
                    let paused_on = if is_claude {
                        open_dialog_of_run(app, session_id, run)
                    } else {
                        None
                    };
                    if let Some(kind) = paused_on {
                        metadata.waiting_for_input = true;
                        metadata.waiting_for_input_type = Some(kind.to_string());
                    }

                    if completed || paused_on.is_some() {
                        run.status = RunStatus::Completed;
                        closed_runs.push(ClosedRun {
                            session_id: session_id.to_string(),
                            session_name: metadata.name.clone(),
                            worktree_id: metadata.worktree_id.clone(),
                            finished: true,
                        });
                        if run.backend.as_ref().unwrap_or(&metadata_backend) == &Backend::Claude {
                            (run.limit_hit, run.run_error) =
                                jsonl_claude_outcome(app, session_id, &run.run_id);
                        }
                        metadata.is_reviewing = false;
                        if metadata.status_override.as_deref() == Some("review") {
                            metadata.status_override = None;
                        }

                        // Recover the provider-owned session id from JSONL so a
                        // turn that completed while Jean was closed keeps its context.
                        if let Some(sid) =
                            extract_session_id_from_jsonl(app, session_id, &run.run_id)
                        {
                            if run.backend.as_ref().unwrap_or(&metadata_backend) == &Backend::Kimi {
                                run.kimi_session_id = Some(sid.clone());
                                metadata.kimi_session_id = Some(sid);
                            } else if run.claude_session_id.is_none() {
                                run.claude_session_id = Some(sid.clone());
                                metadata.claude_session_id = Some(sid);
                            }
                        }
                    } else if run.codex_thread_id.is_some() {
                        // Codex sessions can be resumed via thread/resume even after
                        // Jean crashes — threads are persisted to disk by app-server.
                        // Mark as Resumable so resume_session can recover them.
                        run.status = RunStatus::Resumable;

                        recovered.push(RecoveredRun {
                            session_id: session_id.to_string(),
                            worktree_id: metadata.worktree_id.clone(),
                            run_id: run.run_id.clone(),
                            user_message: run.user_message.clone(),
                            resumable: true,
                            execution_mode: run.execution_mode.clone(),
                            started_at: run.started_at,
                        });

                        log::trace!(
                            "Found resumable Codex run: {} in session {} (thread_id: {:?})",
                            run.run_id,
                            session_id,
                            run.codex_thread_id
                        );

                        modified = true;
                        continue;
                    } else {
                        run.status = RunStatus::Crashed;
                    }
                    if run.ended_at.is_none() {
                        run.ended_at = Some(now_timestamp());
                    }
                    run.recovered = true;
                    if run.assistant_message_id.is_none() {
                        run.assistant_message_id = Some(Uuid::new_v4().to_string());
                    }
                    modified = true;

                    recovered.push(RecoveredRun {
                        session_id: session_id.to_string(),
                        worktree_id: metadata.worktree_id.clone(),
                        run_id: run.run_id.clone(),
                        user_message: run.user_message.clone(),
                        resumable: false,
                        execution_mode: run.execution_mode.clone(),
                        started_at: run.started_at,
                    });

                    log::trace!(
                        "Recovered {} run: {} in session {} (user message: {})",
                        if completed { "completed" } else { "crashed" },
                        run.run_id,
                        session_id,
                        run.user_message.chars().take(50).collect::<String>()
                    );
                }
            }
        }

        modified
    })?;
    if let Some((run, queue)) = never_started {
        log::warn!(
            "The CLI of run {} never started; its message is back in the queue session={session_id}",
            run.run_id
        );
        let session_dir = get_session_dir(app, session_id)?;
        for suffix in ["jsonl", "input.jsonl"] {
            let _ = fs::remove_file(session_dir.join(format!("{}.{suffix}", run.run_id)));
        }
        app.emit_all(
            "queue:updated",
            &serde_json::json!({ "sessionId": session_id, "queue": queue }),
        )
        .ok();
    }
    Ok(())
}

/// The question or plan (`question` / `plan`) a Claude run ended on and that
/// the session must wait for. A plan in yolo mode is approved already.
pub(crate) fn open_dialog_of_run(
    app: &tauri::AppHandle,
    session_id: &str,
    run: &RunEntry,
) -> Option<&'static str> {
    jsonl_open_dialog_kind(app, session_id, &run.run_id)
        .filter(|kind| *kind == "question" || run.execution_mode.as_deref() != Some("yolo"))
}

/// Read Claude's usage-limit stop and API error from the end of a run's
/// JSONL (the limit/error message and the result are the last lines).
fn jsonl_claude_outcome(
    app: &tauri::AppHandle,
    session_id: &str,
    run_id: &str,
) -> (Option<LimitHit>, Option<RunError>) {
    use std::io::{Seek, SeekFrom};
    let mut limit_hit = None;
    let mut errors = super::claude::ClaudeRunErrorState::default();
    let Some(mut file) = get_session_dir(app, session_id)
        .ok()
        .and_then(|dir| File::open(dir.join(format!("{run_id}.jsonl"))).ok())
    else {
        return (None, None);
    };
    let file_len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if file_len > 32768 && file.seek(SeekFrom::End(-32768)).is_err() {
        return (None, None);
    }
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if let Ok(msg) = serde_json::from_str::<serde_json::Value>(&line) {
            super::claude::merge_limit_hit(&mut limit_hit, &msg);
            errors.observe(&msg);
        }
    }
    (limit_hit, errors.run_error)
}

/// The kind (`question` / `plan`) of a Claude `AskUserQuestion` /
/// `ExitPlanMode` call in a run's JSONL that never got a tool result: the run
/// ended while it waited for the user (#155).
fn jsonl_open_dialog_kind(
    app: &tauri::AppHandle,
    session_id: &str,
    run_id: &str,
) -> Option<&'static str> {
    let session_dir = get_session_dir(app, session_id).ok()?;
    let file = File::open(session_dir.join(format!("{run_id}.jsonl"))).ok()?;
    open_dialog_kind(BufReader::new(file).lines().map_while(Result::ok))
}

fn open_dialog_kind(lines: impl Iterator<Item = String>) -> Option<&'static str> {
    let mut open: Vec<(String, &'static str)> = Vec::new();
    for line in lines {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let line_type = value.get("type").and_then(|t| t.as_str());
        if !matches!(line_type, Some("assistant" | "user"))
            || super::claude::is_dialog_end_turn_result(&value)
        {
            continue;
        }
        let blocks = value
            .pointer("/message/content")
            .and_then(|c| c.as_array())
            .into_iter()
            .flatten();
        for block in blocks {
            match block.get("type").and_then(|t| t.as_str()) {
                Some("tool_use") if line_type == Some("assistant") => {
                    let dialog = match block.get("name").and_then(|n| n.as_str()) {
                        Some("AskUserQuestion") => "question",
                        Some("ExitPlanMode") => "plan",
                        _ => continue,
                    };
                    if let Some(id) = block.get("id").and_then(|i| i.as_str()) {
                        open.retain(|(open_id, _)| open_id != id);
                        open.push((id.to_string(), dialog));
                    }
                }
                Some("tool_result") => {
                    if let Some(id) = block.get("tool_use_id").and_then(|i| i.as_str()) {
                        open.retain(|(open_id, _)| open_id != id);
                    }
                }
                _ => {}
            }
        }
    }
    open.last().map(|(_, kind)| *kind)
}

/// Check if a run's JSONL file contains a "type":"result" line,
/// indicating the CLI process completed successfully (vs crashing).
pub fn jsonl_has_result_line(app: &tauri::AppHandle, session_id: &str, run_id: &str) -> bool {
    let session_dir = match get_session_dir(app, session_id) {
        Ok(d) => d,
        Err(_) => return false,
    };
    let jsonl_path = session_dir.join(format!("{run_id}.jsonl"));
    let file = match File::open(&jsonl_path) {
        Ok(f) => f,
        Err(_) => return false,
    };

    // Read from the end — the result line is always the last line.
    // For efficiency, read the last 8KB which is more than enough for the result JSON.
    let file_len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let reader = if file_len > 8192 {
        use std::io::{Seek, SeekFrom};
        let mut f = file;
        let _ = f.seek(SeekFrom::End(-8192));
        BufReader::new(f)
    } else {
        BufReader::new(file)
    };

    // Prefer error over result: legacy Grok ACP hosts wrote both, and salvaging
    // those as completed produced empty "content was not captured" runs (#580).
    let mut has_result = false;
    let mut has_error = false;
    for line in reader.lines() {
        if let Ok(line) = line {
            // Compact JSON from serde_json::json! uses no space after `:`.
            if line.contains("\"type\":\"error\"") {
                has_error = true;
            }
            if line.contains("\"type\":\"result\"") {
                has_result = true;
            }
        }
    }
    has_result && !has_error
}

/// Extract the Claude session ID from a run's JSONL file.
/// Looks for the `"session_id"` field in the result line (last ~8KB of file).
/// Returns None if the file doesn't exist, can't be read, or has no session ID.
pub fn extract_session_id_from_jsonl(
    app: &tauri::AppHandle,
    session_id: &str,
    run_id: &str,
) -> Option<String> {
    let session_dir = get_session_dir(app, session_id).ok()?;
    let jsonl_path = session_dir.join(format!("{run_id}.jsonl"));
    let file = File::open(&jsonl_path).ok()?;

    // Read from the end — the session_id is typically in the result line near EOF.
    let file_len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let reader = if file_len > 8192 {
        use std::io::{Seek, SeekFrom};
        let mut f = file;
        let _ = f.seek(SeekFrom::End(-8192));
        BufReader::new(f)
    } else {
        BufReader::new(file)
    };

    let mut last_session_id = None;
    for line in reader.lines().flatten() {
        // Look for session_id in JSON lines (typically in result or system lines)
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
            if let Some(sid) = val.get("session_id").and_then(|v| v.as_str()) {
                if !sid.is_empty() {
                    last_session_id = Some(sid.to_string());
                }
            }
        }
    }

    last_session_id
}

/// Find all runs with status = Running (incomplete runs that need recovery)
#[allow(dead_code)]
pub fn find_incomplete_runs(
    app: &tauri::AppHandle,
    session_id: &str,
) -> Result<Vec<RunEntry>, String> {
    let metadata = match load_metadata(app, session_id)? {
        Some(m) => m,
        None => return Ok(vec![]),
    };

    let incomplete: Vec<RunEntry> = metadata
        .runs
        .into_iter()
        .filter(|r| r.status == RunStatus::Running)
        .collect();

    Ok(incomplete)
}

/// Mark a run as crashed and recovered
#[allow(dead_code)]
pub fn mark_run_as_crashed(
    app: &tauri::AppHandle,
    session_id: &str,
    run_id: &str,
) -> Result<(), String> {
    let now = now_timestamp();
    with_existing_metadata_mut(app, session_id, |metadata| {
        if let Some(run) = metadata.find_run_mut(run_id) {
            run.status = RunStatus::Crashed;
            run.ended_at = Some(now);
            run.recovered = true;
            run.assistant_message_id = Some(Uuid::new_v4().to_string());
        }
    })
}

// ============================================================================
// Cleanup Functions
// ============================================================================

/// Delete all JSONL files for a session (called when deleting session)
#[allow(dead_code)]
pub fn delete_run_logs(app: &tauri::AppHandle, session_id: &str) -> Result<usize, String> {
    let session_dir = get_session_dir(app, session_id)?;

    let mut deleted = 0;

    if session_dir.exists() {
        for entry in fs::read_dir(&session_dir)
            .map_err(|e| format!("Failed to read session directory: {e}"))?
            .flatten()
        {
            let path = entry.path();
            if path.extension().is_some_and(|ext| ext == "jsonl") {
                fs::remove_file(&path).map_err(|e| format!("Failed to delete run log: {e}"))?;
                deleted += 1;
            }
        }
    }

    Ok(deleted)
}

// ============================================================================
// Utility Functions
// ============================================================================

fn now_timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
