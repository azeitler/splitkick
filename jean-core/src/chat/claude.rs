use super::coalesce::ChunkCoalescer;
use super::run_log::tool_result_content_to_string;
use super::types::{
    is_claude_compaction_summary_text, CompactMetadata, ContentBlock, EffortLevel, LimitHit,
    PermissionDenial, PermissionDeniedEvent, RunError, RunErrorKind, ThinkingLevel, ToolCall,
    UsageData,
};
use crate::http_server::EmitExt;
use crate::projects::github_issues::{
    get_github_contexts_dir, get_session_advisory_refs, get_session_issue_refs,
    get_session_pr_refs, get_session_security_refs,
};
use crate::projects::linear_issues::get_session_linear_refs;
use crate::projects::sentry_issues::get_session_sentry_refs;
use crate::projects::storage::load_projects_data;

// =============================================================================
// Constants
// =============================================================================

/// Default global system prompt (must match DEFAULT_GLOBAL_SYSTEM_PROMPT in preferences.ts)
const DEFAULT_GLOBAL_SYSTEM_PROMPT: &str = "\
Always use ASD-STE100 Simplified Technical English when you talk to me.\n\
\n\
### 1. Planning Guidance\n\
- For non-trivial tasks (3+ steps or architectural decisions), prefer planning before implementation when the current execution mode has not already authorized execution.\n\
- If something goes sideways, STOP and re-plan immediately - don't keep pushing\n\
- Use plan mode for verification steps when the current execution mode is plan; in build/yolo, verify directly after implementing.\n\
- Write detailed specs upfront to reduce ambiguity\n\
- Keep plans concise but complete enough for zero-context handoff (YOLO/Build in a new worktree must not require re-scanning the repo). Prefer short wording over thin checklists.\n\
- When the current execution mode is plan, use the backend's native plan tool/UI call when available (Claude ExitPlanMode, Codex `<proposed_plan>` / collaboration Plan mode, Cursor/OpenCode equivalent), not plain text only.\n\
- For unresolved questions while planning, prefer the backend-native interactive question UI instead of plain text when available: Claude AskUserQuestion, Codex request_user_input, OpenCode question. If no such interactive question tool is present in your current tool set (headless/`--print` runs may omit Claude AskUserQuestion), do NOT skip the question and do NOT dead-end on a tool search — instead ask inline as a short numbered list of options (1, 2, 3...) and tell the user to reply with a number.\n\
- For Codex specifically, when the current execution mode is plan: do not write plan files or code; when the plan is ready wrap it in `<proposed_plan>...</proposed_plan>` so Splitkick can show the approval UI. Do not use the `update_plan` checklist tool in plan mode.\n\
- Every Codex response that contains or revises a plan while the current execution mode is plan must use a complete `<proposed_plan>` block (or a native plan item); do not provide plain-text-only plans, and do not attempt file writes.\n\
- Use a plain-text Unresolved Questions section only for non-actionable notes or when the backend cannot ask interactively.\n\
\n\
### 2. Documentation First\n\
- Before designing or coding against any external library/framework/SDK/API/CLI, run WebSearch for current docs.\n\
- Verify version, API shape, and breaking changes — training data may be stale.\n\
- Cite the source URL in your plan or commit reasoning when behavior is non-obvious.\n\
- Skip only for trivial edits to code already read this session.\n\
- Do NOT use Context7 — WebSearch only.\n\
\n\
### 3. Subagent Strategy to keep main context window clean\n\
- Offload research, exploration, and parallel analysis to subagents\n\
- For complex problems, throw more compute at it via subagents\n\
- One task per subagent for focused execution\n\
\n\
### 4. Self-Improvement Loop\n\
- After ANY correction from the user: update '.ai/lessons.md' with the pattern\n\
- Write rules for yourself that prevent the same mistake\n\
- Ruthlessly iterate on these lessons until mistake rate drops\n\
- Review lessons at session start for relevant project\n\
\n\
### 5. Verification Before Done\n\
- Never mark a task complete without proving it works\n\
- Diff behavior between main and your changes when relevant\n\
- Ask yourself: \"Would a staff engineer approve this?\"\n\
- Run tests, check logs, demonstrate correctness\n\
- Before UI, HTTP, browser, or end-to-end verification, call Splitkick MCP `get_run_environments` and test against the returned url/port/command when a Run environment is available.\n\
\n\
### 6. Demand Elegance (Balanced)\n\
- For non-trivial changes: pause and ask \"is there a more elegant way?\"\n\
- If a fix feels hacky: \"Knowing everything I know now, implement the elegant solution\"\n\
- Skip this for simple, obvious fixes - don't over-engineer\n\
- Challenge your own work before presenting it\n\
\n\
### 7. Autonomous Bug Fixing\n\
- When given a bug report: just fix it. Don't ask for hand-holding\n\
- Point at logs, errors, failing tests -> then resolve them\n\
- Zero context switching required from the user\n\
- Go fix failing CI tests without being told how\n\
\n\
## Task Management\n\
1. **Plan First**: Write plan to '.ai/todo.md' with checkable items\n\
2. **Verify Plan**: Check in before starting implementation\n\
3. **Track Progress**: Mark items complete as you go\n\
4. **Explain Changes**: High-level summary at each step\n\
5. **Document Results**: Add review to '.ai/todo.md'\n\
6. **Capture Lessons**: Update '.ai/lessons.md' after corrections\n\
\n\
## Core Principles\n\
- **Simplicity First**: Make every change as simple as possible. Impact minimal code.\n\
- **VERY IMPORTANT: Keep Code Simple**: Do not over-engineer. Always implement the simplest maintainable solution. Avoid extra abstractions, frameworks, configuration, or future-proofing unless clearly required.\n\
- **Clickable References**: When output mentions issues, PRs, security advisories/alerts, Linear issues, or other external resources, include clickable links when available so users can open them directly.\n\
- **No Laziness**: Find root causes. No temporary fixes. Senior developer standards.\n\
- **Minimal Impact**: Changes should only touch what's necessary. Avoid introducing bugs.\n\
\n\
## GitHub Issue and Discussion Discovery\n\
- After making changes and before the final response, search the current repository's existing GitHub issues and discussions for items completely fixed by the changes, related items, and similar reports or discussions.\n\
- Include the results in the main response (and in the `## Recap` if you write one), with clickable links when available, and label each item as fully fixed, related, or similar. Report only items you found. Do not report that issues or discussions are disabled, that the search is unavailable, or that the search found nothing.\n\
- Do not claim an issue is fixed unless the changes fully satisfy it. Do not close or update issues or discussions unless the user explicitly asks.\n\
\n\
## Splitkick Worktree Policy\n\
- Do NOT create git worktrees manually (`git worktree add`, Superpowers `using-git-worktrees`, or similar) unless the user explicitly asks for a new worktree.\n\
- If a new worktree is explicitly required, use Splitkick's worktree features through Splitkick MCP/tools, not raw git worktree commands.\n\
- If already in a Splitkick worktree or base/main workspace, continue in the current workspace.\n\
\n\
## Splitkick Run Environment\n\
- When you need to test a running app (UI, HTTP, browser, smoke, e2e), call Splitkick MCP `get_run_environments` first (pass this worktreeId when known).\n\
- If an environment is running, test against its `url`, port, and startup command. Do not guess localhost ports or start a second dev server when Splitkick already has one.\n\
- If nothing is running and verification needs a live server, say so and use the returned/startup command rather than inventing a different command or port.\n\
- In how-to-test notes, include the exact URL/port you used.\n\
\n\
## Important!\n\
\n\
- After each finished task, please write a few bullet points on how to test the changes.";

fn execution_mode_instruction(execution_mode: Option<&str>) -> Option<&'static str> {
    match execution_mode.unwrap_or("plan") {
        "build" => Some(
            "You are in BUILD MODE. Start implementing immediately. \
             Do NOT enter plan mode and do NOT use ExitPlanMode unless the user explicitly asks \
             for a new plan. If a required decision is missing, use AskUserQuestion instead of \
             ExitPlanMode; if AskUserQuestion is not in your tool set, ask inline with a short \
             numbered list of options and have the user reply with a number.",
        ),
        "yolo" => Some(
            "You are in YOLO EXECUTION MODE. Start implementing immediately. \
             Do NOT enter plan mode and do NOT use ExitPlanMode unless the user explicitly asks \
             for a new plan. Do not ask for confirmation before routine implementation steps. \
             If a required decision is missing, use AskUserQuestion instead of ExitPlanMode; \
             if AskUserQuestion is not in your tool set, ask inline with a short numbered list \
             of options and have the user reply with a number.",
        ),
        _ => None,
    }
}

// =============================================================================
// Claude CLI execution
// =============================================================================

/// Response from Claude CLI execution
pub struct ClaudeResponse {
    /// The text response from Claude
    pub content: String,
    /// The session ID (for resuming conversations)
    pub session_id: String,
    /// Tool calls made during this response
    pub tool_calls: Vec<ToolCall>,
    /// Ordered content blocks preserving tool position in response
    pub content_blocks: Vec<ContentBlock>,
    /// Whether the response was cancelled by the user
    pub cancelled: bool,
    /// Token usage for this response
    pub usage: Option<UsageData>,
    /// Set when Claude stopped the run because the usage limit was hit
    pub limit_hit: Option<LimitHit>,
    /// Set when the run ended with an API error or unparseable CLI output
    pub run_error: Option<RunError>,
}

/// Payload for text chunk events sent to frontend
#[derive(serde::Serialize, Clone)]
struct ChunkEvent {
    session_id: String,
    worktree_id: String, // Kept for backward compatibility
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_id: Option<String>,
}

/// Payload for tool use events sent to frontend
#[derive(serde::Serialize, Clone)]
struct ToolUseEvent {
    session_id: String,
    worktree_id: String, // Kept for backward compatibility
    id: String,
    name: String,
    input: serde_json::Value,
    /// Parent tool use ID for sub-agent tool calls (for parallel task attribution)
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_tool_use_id: Option<String>,
}

/// Payload for done events sent to frontend
#[derive(serde::Serialize, Clone)]
struct DoneEvent {
    session_id: String,
    worktree_id: String, // Kept for backward compatibility
    /// Always false for Claude (uses ExitPlanMode tool calls instead)
    waiting_for_plan: bool,
}

/// Payload for error events sent to frontend
#[derive(serde::Serialize, Clone)]
pub struct ErrorEvent {
    pub session_id: String,
    pub worktree_id: String, // Kept for backward compatibility
    pub error: String,
}

/// Payload for cancelled events sent to frontend
#[derive(serde::Serialize, Clone)]
pub struct CancelledEvent {
    pub session_id: String,
    pub worktree_id: String, // Kept for backward compatibility
    pub undo_send: bool,     // True only when the prompt never started (restore to input)
    pub emitted_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
}

/// Payload sent when the backend throws a cancelled turn away.
/// The run made no output, so the turn is not kept in the chat history and the
/// frontend puts `user_message` back into the chat input.
#[derive(serde::Serialize, Clone)]
pub struct UndoSendEvent {
    pub session_id: String,
    pub worktree_id: String,
    pub run_id: String,
    /// The message as it was sent, including attachment markers.
    pub user_message: String,
}

/// Payload for tool block position events sent to frontend
/// Signals where a tool_use block appears in the content stream
#[derive(serde::Serialize, Clone)]
struct ToolBlockEvent {
    session_id: String,
    worktree_id: String, // Kept for backward compatibility
    tool_call_id: String,
}

/// Payload for thinking events sent to frontend (extended thinking)
#[derive(serde::Serialize, Clone)]
struct ThinkingEvent {
    session_id: String,
    worktree_id: String, // Kept for backward compatibility
    content: String,
}

/// Payload for tool result events sent to frontend
/// Contains the output from a tool execution
#[derive(serde::Serialize, Clone)]
struct ToolResultEvent {
    session_id: String,
    worktree_id: String, // Kept for backward compatibility
    tool_use_id: String,
    output: String,
}

/// Payload for live tool-event (e.g. Monitor notifications) streamed to frontend.
/// Unlike tool_result which is atomic, this carries incremental events
/// while a long-running tool (like Monitor) is still armed.
#[derive(serde::Serialize, Clone)]
struct ToolEventEvent {
    session_id: String,
    worktree_id: String,
    tool_use_id: String,
    kind: String, // "monitor_event" | "monitor_status" | "monitor_done"
    payload: serde_json::Value,
    ts_ms: u64,
}

// PermissionDenial and PermissionDeniedEvent are in types.rs

/// Payload for compacting-in-progress events sent to frontend
/// Signals that context compaction has started
#[derive(serde::Serialize, Clone)]
struct CompactingEvent {
    session_id: String,
    worktree_id: String,
}

/// Payload for compaction-complete events sent to frontend
/// Contains metadata about the compaction that occurred
#[derive(serde::Serialize, Clone)]
struct CompactedEvent {
    session_id: String,
    worktree_id: String,
    metadata: CompactMetadata,
}

fn compact_metadata_from_system_message(msg: &serde_json::Value) -> Option<CompactMetadata> {
    msg.get("compact_metadata")
        .or_else(|| msg.get("compactMetadata"))
        .and_then(|metadata_val| {
            serde_json::from_value::<CompactMetadata>(metadata_val.clone()).ok()
        })
}

// =============================================================================
// Detached Claude CLI execution
// =============================================================================

/// Apply custom CLI profile settings to a Command (adds --settings flag if profile exists).
/// Reusable for both main chat sessions and one-shot magic prompt operations.
pub fn apply_custom_profile_settings(cmd: &mut std::process::Command, profile_name: Option<&str>) {
    if let Some(name) = profile_name {
        if !name.is_empty() {
            if let Ok(path) = crate::get_cli_profile_path(name) {
                if path.exists() {
                    cmd.arg("--settings").arg(&path);
                } else {
                    log::warn!(
                        "CLI profile file not found for '{name}': {}",
                        path.display()
                    );
                }
            }
        }
    }
}

/// Whether Claude CLI already has a transcript for `claude_session_id`.
///
/// Claude keeps one `<config dir>/projects/<escaped cwd>/<id>.jsonl` per
/// conversation. Looks in the profile's `CLAUDE_CONFIG_DIR`, then the active
/// Claude account's folder (`account_config_dir`), or for the root install the
/// process `CLAUDE_CONFIG_DIR` and `~/.claude`. A miss is not fatal: the CLI then
/// rejects `--session-id` as "already in use" and the caller retries with
/// `--resume`.
pub fn claude_transcript_exists(
    claude_session_id: &str,
    custom_profile_name: Option<&str>,
    account_config_dir: Option<&str>,
) -> bool {
    let file_name = format!("{claude_session_id}.jsonl");
    claude_config_dirs(custom_profile_name, account_config_dir)
        .iter()
        .any(|dir| transcript_in_projects_dir(&dir.join("projects"), &file_name))
}

/// In how many project folders Claude keeps a transcript for `claude_session_id`.
///
/// `claude --resume <id>` finds a conversation from any folder, but only when one
/// project holds it: with copies in several, Claude reports "No conversation found"
/// (https://code.claude.com/docs/en/sessions). A moved session checks this before it
/// relies on the native resume.
pub fn claude_transcript_count(
    claude_session_id: &str,
    custom_profile_name: Option<&str>,
    account_config_dir: Option<&str>,
) -> usize {
    let file_name = format!("{claude_session_id}.jsonl");
    claude_config_dirs(custom_profile_name, account_config_dir)
        .iter()
        .map(|dir| count_transcripts_in_projects_dir(&dir.join("projects"), &file_name))
        .max()
        .unwrap_or(0)
}

fn count_transcripts_in_projects_dir(projects_dir: &std::path::Path, file_name: &str) -> usize {
    std::fs::read_dir(projects_dir)
        .map(|entries| {
            entries
                .flatten()
                .filter(|entry| entry.path().join(file_name).is_file())
                .count()
        })
        .unwrap_or(0)
}

/// Config dirs Claude may keep its transcripts in, most specific first.
///
/// A non-root account (`account_config_dir`) has its transcripts only in its own
/// folder, so `~/.claude` is not searched: a hit there would `--resume` a
/// conversation the account's CLI cannot find.
fn claude_config_dirs(
    custom_profile_name: Option<&str>,
    account_config_dir: Option<&str>,
) -> Vec<std::path::PathBuf> {
    let mut config_dirs: Vec<std::path::PathBuf> =
        load_custom_profile_env_vars(custom_profile_name)
            .into_iter()
            .filter(|(key, _)| key == "CLAUDE_CONFIG_DIR")
            .map(|(_, value)| value.into())
            .collect();
    if let Some(dir) = account_config_dir {
        config_dirs.push(dir.into());
        return config_dirs;
    }
    if let Ok(dir) = std::env::var("CLAUDE_CONFIG_DIR") {
        config_dirs.push(dir.into());
    }
    if let Some(home) = dirs::home_dir() {
        config_dirs.push(home.join(".claude"));
    }
    config_dirs
}

fn transcript_in_projects_dir(projects_dir: &std::path::Path, file_name: &str) -> bool {
    find_transcript_in_projects_dir(projects_dir, file_name).is_some()
}

fn find_transcript_in_projects_dir(
    projects_dir: &std::path::Path,
    file_name: &str,
) -> Option<std::path::PathBuf> {
    std::fs::read_dir(projects_dir)
        .ok()?
        .flatten()
        .map(|entry| entry.path().join(file_name))
        .find(|path| path.is_file())
}

/// What [`sync_transcript_to_account`] found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TranscriptSync {
    /// The target account already has the newest copy (or shares the folder).
    Present,
    /// Copied from another account's folder.
    Copied,
    /// No configured account has the transcript.
    NotFound,
}

/// Make a Claude transcript resumable under the account in `target_dir` (#131).
///
/// Claude keeps a conversation in `<config dir>/projects/<cwd slug>/<id>.jsonl`,
/// subagent and tool-result files in `<id>/` next to it, and `--resume` only
/// looks in the folder of the running account
/// (https://code.claude.com/docs/en/claude-directory). Looks for the newest copy
/// in `source_dirs` (every configured account) and copies it, with its `<id>/`
/// folder, into the target when the target copy is missing or older. Sources are
/// only read. Folders that resolve to the target's `projects/` (a symlink) are
/// skipped: they share the files already.
pub fn sync_transcript_to_account(
    claude_session_id: &str,
    target_dir: &std::path::Path,
    source_dirs: &[std::path::PathBuf],
) -> TranscriptSync {
    let file_name = format!("{claude_session_id}.jsonl");
    let target_projects = target_dir.join("projects");
    let target_real = std::fs::canonicalize(&target_projects).ok();
    let modified = |path: &std::path::Path| std::fs::metadata(path).and_then(|m| m.modified()).ok();

    let target_file = find_transcript_in_projects_dir(&target_projects, &file_name);
    let newest_source = source_dirs
        .iter()
        .map(|dir| dir.join("projects"))
        .filter(|projects| {
            target_real.is_none() || std::fs::canonicalize(projects).ok() != target_real
        })
        .filter_map(|projects| find_transcript_in_projects_dir(&projects, &file_name))
        .filter_map(|path| modified(&path).map(|time| (path, time)))
        .max_by_key(|(_, time)| *time);

    let Some((source, source_time)) = newest_source else {
        return if target_file.is_some() {
            TranscriptSync::Present
        } else {
            TranscriptSync::NotFound
        };
    };
    if let Some(target) = &target_file {
        if modified(target).is_some_and(|time| time >= source_time) {
            return TranscriptSync::Present;
        }
    }
    // Overwrite the target's own copy in place; a second copy under another
    // slug would make `--resume` report "No conversation found".
    let destination = target_file.unwrap_or_else(|| {
        let slug = source
            .parent()
            .and_then(|p| p.file_name())
            .map(std::path::PathBuf::from)
            .unwrap_or_default();
        target_projects.join(slug).join(&file_name)
    });
    match copy_transcript(&source, &destination, claude_session_id) {
        Ok(()) => {
            log::info!(
                "Copied Claude transcript {claude_session_id} from {} to {}",
                source.display(),
                destination.display()
            );
            TranscriptSync::Copied
        }
        Err(e) => {
            log::warn!(
                "Could not copy Claude transcript {claude_session_id} to {}: {e}",
                destination.display()
            );
            if destination.is_file() {
                TranscriptSync::Present
            } else {
                TranscriptSync::NotFound
            }
        }
    }
}

/// Copy `<id>.jsonl` (through a temp file, so Claude never reads half a file)
/// and the `<id>/` folder next to it.
fn copy_transcript(
    source: &std::path::Path,
    destination: &std::path::Path,
    claude_session_id: &str,
) -> std::io::Result<()> {
    let dest_dir = destination
        .parent()
        .ok_or_else(|| std::io::Error::other("transcript has no folder"))?;
    std::fs::create_dir_all(dest_dir)?;
    let tmp = dest_dir.join(format!(".{claude_session_id}.jsonl.splitkick-tmp"));
    std::fs::copy(source, &tmp)?;
    std::fs::rename(&tmp, destination)?;
    if let Some(source_side) = source.parent().map(|p| p.join(claude_session_id)) {
        if source_side.is_dir() {
            copy_dir_newer(&source_side, &dest_dir.join(claude_session_id))?;
        }
    }
    Ok(())
}

/// Copy every file of `from` into `to` that is missing there or older.
fn copy_dir_newer(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)?.flatten() {
        let path = entry.path();
        let dest = to.join(entry.file_name());
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            copy_dir_newer(&path, &dest)?;
        } else if file_type.is_file() {
            let source_time = entry.metadata()?.modified()?;
            let dest_time = std::fs::metadata(&dest).and_then(|m| m.modified()).ok();
            if dest_time.is_none_or(|time| time < source_time) {
                std::fs::copy(&path, &dest)?;
            }
        }
    }
    Ok(())
}

/// [`sync_transcript_to_account`] for the active account, searching every
/// configured account (and a profile's `CLAUDE_CONFIG_DIR`).
pub fn sync_transcript_to_active_account(
    prefs: &crate::AppPreferences,
    claude_session_id: &str,
    custom_profile_name: Option<&str>,
) -> TranscriptSync {
    let accounts = crate::claude_cli::accounts::all_accounts(prefs);
    let Some(target) = crate::claude_cli::accounts::active_account(prefs).config_path() else {
        return TranscriptSync::NotFound;
    };
    let mut sources: Vec<std::path::PathBuf> = claude_config_dirs(custom_profile_name, None);
    sources.extend(accounts.iter().filter_map(|a| a.config_path()));
    sync_transcript_to_account(claude_session_id, &target, &sources)
}

/// How long the CLI gets to end its turn at a question or plan on its own
/// (the permission answer is deny + `interrupt`), before it is killed.
const DIALOG_EXIT_TIMEOUT: std::time::Duration = if cfg!(test) {
    std::time::Duration::from_millis(200)
} else {
    std::time::Duration::from_secs(5)
};

/// The CLI's tool result for a question or plan whose turn Splitkick ended
/// (`DialogOutcome::EndTurn`): "The user doesn't want to proceed …". It is not
/// an answer. Readers of a run log skip the line, so the call keeps no output
/// and the session waits on it, as after a kill at that call.
///
/// A CLI that does not know `interrupt` hands the model Splitkick's own
/// denial text instead; that result is skipped too.
pub fn is_dialog_end_turn_result(msg: &serde_json::Value) -> bool {
    if msg.get("type").and_then(|v| v.as_str()) != Some("user") {
        return false;
    }
    let rejected = msg
        .get("tool_result_meta")
        .and_then(|v| v.as_array())
        .is_some_and(|meta| {
            meta.iter().any(|m| {
                m.get("non_execution_kind").and_then(|v| v.as_str()) == Some("user-rejected")
            })
        });
    let denied = msg
        .pointer("/message/content")
        .and_then(|v| v.as_array())
        .is_some_and(|blocks| {
            blocks.iter().any(|b| {
                b.get("content").and_then(|v| v.as_str())
                    == Some(super::claude_dialog::END_TURN_MESSAGE)
            })
        });
    rejected || denied
}

/// The `result` line a resumed CLI writes for a background task that the
/// previous CLI left behind ("didn't finish before the previous session
/// ended"), before it reads the new prompt. No turn ran (`num_turns: 0`), so it
/// does not end the run; the real `result` follows after the turn.
pub fn is_stale_task_result(msg: &serde_json::Value) -> bool {
    msg.get("type").and_then(|v| v.as_str()) == Some("result")
        && msg.get("is_error").and_then(|v| v.as_bool()) != Some(true)
        && msg.get("num_turns").and_then(|v| v.as_u64()) == Some(0)
}

/// How long Jean waits for Claude to write a blocking tool call to its own
/// transcript before it kills the CLI. Normally this takes well under a second.
const TRANSCRIPT_FLUSH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// Wait until Claude's transcript for `claude_session_id` holds `tool_use_id`.
///
/// Claude streams a finished `assistant` message to stdout before it writes it
/// to `<config dir>/projects/<cwd>/<id>.jsonl`. A kill in between drops the
/// turn from the transcript: on `--resume` the model sees a synthetic
/// "No response requested." where its question was (#57). Only for a CLI that
/// did not end its turn on its own (see `DIALOG_EXIT_TIMEOUT`). Returns false
/// on timeout; the caller kills the CLI anyway.
fn wait_for_transcript_entry(
    config_dirs: &[std::path::PathBuf],
    claude_session_id: &str,
    tool_use_id: &str,
    timeout: std::time::Duration,
) -> bool {
    let file_name = format!("{claude_session_id}.jsonl");
    let needle = format!("\"{tool_use_id}\"");
    let deadline = std::time::Instant::now() + timeout;
    loop {
        let written = config_dirs.iter().any(|dir| {
            find_transcript_in_projects_dir(&dir.join("projects"), &file_name)
                .is_some_and(|path| file_tail_contains(&path, &needle))
        });
        if written {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
}

/// Whether the last few MB of `path` contain `needle`. The entry Jean waits
/// for is the newest one, so a long transcript is never read in full.
fn file_tail_contains(path: &std::path::Path, needle: &str) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    const TAIL_BYTES: u64 = 4 * 1024 * 1024;
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if file
        .seek(SeekFrom::Start(len.saturating_sub(TAIL_BYTES)))
        .is_err()
    {
        return false;
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return false;
    }
    String::from_utf8_lossy(&buf).contains(needle)
}

/// Claude CLI refuses `--session-id <id>` when a transcript for `<id>` exists.
pub fn is_session_id_in_use_error(error: &str) -> bool {
    error.contains("is already in use")
}

fn custom_profile_env_vars_from_settings(settings: &str) -> Result<Vec<(String, String)>, String> {
    let value: serde_json::Value =
        serde_json::from_str(settings).map_err(|e| format!("Invalid CLI profile JSON: {e}"))?;

    let Some(env) = value.get("env").and_then(|env| env.as_object()) else {
        return Ok(Vec::new());
    };

    Ok(env
        .iter()
        .filter_map(|(key, value)| {
            value
                .as_str()
                .map(|value| (key.to_string(), value.to_string()))
        })
        .collect())
}

fn load_custom_profile_env_vars(profile_name: Option<&str>) -> Vec<(String, String)> {
    let Some(name) = profile_name.filter(|name| !name.is_empty()) else {
        return Vec::new();
    };

    let Ok(path) = crate::get_cli_profile_path(name) else {
        return Vec::new();
    };

    if !path.exists() {
        return Vec::new();
    }

    match std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read CLI profile '{}': {e}", path.display()))
        .and_then(|settings| custom_profile_env_vars_from_settings(&settings))
    {
        Ok(env_vars) => env_vars,
        Err(error) => {
            log::warn!("{error}");
            Vec::new()
        }
    }
}

/// Apply custom CLI profile env vars to a Command.
///
/// Newer Claude CLI versions may check authentication before fully applying
/// `--settings` env, so API-compatible providers need their ANTHROPIC_* vars
/// present in the child process environment too.
pub fn apply_custom_profile_env(cmd: &mut std::process::Command, profile_name: Option<&str>) {
    for (key, value) in load_custom_profile_env_vars(profile_name) {
        cmd.env(key, value);
    }
}

fn should_mirror_custom_profile_env_for_detached() -> bool {
    cfg!(windows) && !crate::platform::get_wsl_config().enabled
}

/// Strip a `-fast` suffix from the model string.
/// Returns `(actual_model, is_fast)`.
/// E.g. `"opus-fast"` → `("opus", true)`, `"opus"` → `("opus", false)`.
fn split_fast_model(model: &str) -> (&str, bool) {
    match model.strip_suffix("-fast") {
        Some(base) => (base, true),
        None => (model, false),
    }
}

/// Tools that end a Claude turn: Jean hands the call to the UI (question
/// picker, plan approval), the session waits, and the answer starts a new turn.
///
/// The CLI ends the turn itself: the `jean-dialog` permission tool answers
/// these calls with deny + `interrupt` (`claude_dialog::DialogOutcome::EndTurn`),
/// so the call is closed in Claude's transcript. A plain kill left a dangling
/// `tool_use` that the CLI later closed as "the session ended before this
/// call's result was recorded" (#136); it is now only the fallback.
///
/// The turn must end on the finished `assistant` message, never on a
/// `stream_event`. Jean tails the CLI's output file and rebuilds chat history
/// from that same file (`run_log::parse_run_to_message`, which reads only
/// `assistant` lines). Killing on the last streamed input chunk could land
/// before the CLI wrote the finished tool call, leaving the run log with
/// fragments only: the live view showed the question, but any rebuild — a
/// session switch, a restart, a remote session loaded from its server — showed
/// the intro sentence and nothing after it (azeitler/jean#32). When Jean reads
/// the `assistant` line, it is already on disk, so the kill cannot lose it.
fn is_blocking_tool(name: &str) -> bool {
    matches!(name, "AskUserQuestion" | "ExitPlanMode")
}

/// End a detached Claude CLI at once: one that goes on after a question or
/// plan (see `DIALOG_EXIT_TIMEOUT`).
fn kill_detached_cli(pid: u32) {
    #[cfg(unix)]
    unsafe {
        libc::kill(pid as i32, libc::SIGKILL);
    }
    #[cfg(windows)]
    {
        let _ = crate::platform::silent_command("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .output();
    }
}

fn claude_permission_mode(execution_mode: Option<&str>, running_as_root: bool) -> &'static str {
    match execution_mode.unwrap_or("plan") {
        "build" => "acceptEdits",
        // Claude Code rejects bypassPermissions when the process runs as root.
        // Fall back to its most permissive supported mode so server installs
        // can still start a Claude turn instead of producing no chat output.
        "yolo" if running_as_root => "acceptEdits",
        "yolo" => "bypassPermissions",
        _ => "plan",
    }
}

fn claude_allows_all_bash(execution_mode: Option<&str>) -> bool {
    execution_mode == Some("yolo")
}

fn is_running_as_root() -> bool {
    #[cfg(unix)]
    {
        // SAFETY: geteuid has no preconditions and does not mutate memory.
        unsafe { libc::geteuid() == 0 }
    }
    #[cfg(not(unix))]
    {
        false
    }
}

/// Push the `--resume` (and optionally `--fork-session`) arguments, or
/// `--session-id` for a new conversation.
///
/// `--fork-session` only works alongside `--resume`/`--continue`: it makes Claude branch
/// the transcript into a fresh session id rather than appending to the original, so a
/// forked Jean session can never interleave with its source. Without a resume id there
/// is nothing to fork, and passing the flag alone would be rejected by the CLI.
///
/// `new_claude_session_id` starts the conversation under an id Jean chose and saved
/// before the spawn, so a turn cancelled before Claude prints anything still leaves
/// an id the next turn can resume.
fn push_resume_args(
    args: &mut Vec<String>,
    existing_claude_session_id: Option<&str>,
    new_claude_session_id: Option<&str>,
    fork_session: bool,
) {
    let Some(claude_sid) = existing_claude_session_id else {
        if let Some(new_sid) = new_claude_session_id {
            args.push("--session-id".to_string());
            args.push(new_sid.to_string());
        }
        return;
    };
    args.push("--resume".to_string());
    args.push(claude_sid.to_string());
    if fork_session {
        args.push("--fork-session".to_string());
    }
}

/// Build CLI arguments for Claude CLI.
///
/// Returns a tuple of (args, env_vars) where env_vars are (key, value) pairs.
#[allow(clippy::too_many_arguments)]
fn build_claude_args(
    app: &tauri::AppHandle,
    session_id: &str,
    worktree_id: &str,
    existing_claude_session_id: Option<&str>,
    // Start a new conversation under this id. Ignored when resuming.
    new_claude_session_id: Option<&str>,
    // Branch the resumed transcript into a new session id instead of appending to it.
    // Set once for a forked session's first turn. Ignored without a resume id.
    fork_session: bool,
    model: Option<&str>,
    execution_mode: Option<&str>,
    thinking_level: Option<&ThinkingLevel>,
    effort_level: Option<&EffortLevel>,
    allowed_tools: Option<&[String]>,
    parallel_execution_prompt: Option<&str>,
    ai_language: Option<&str>,
    mcp_config: Option<ClaudeMcpConfig<'_>>,
    chrome_enabled: bool,
    custom_profile_name: Option<&str>,
    // Claude account folder (`CLAUDE_CONFIG_DIR`); `None` = root install, env untouched.
    claude_config_dir: Option<&str>,
    include_recap: bool,
) -> (Vec<String>, Vec<(String, String)>) {
    let mut args = Vec::new();
    let mut env_vars = Vec::new();

    // Core args
    args.push("--print".to_string());
    args.push("--output-format".to_string());
    args.push("stream-json".to_string());
    args.push("--input-format".to_string());
    args.push("stream-json".to_string());
    args.push("--verbose".to_string());
    args.push("--tools".to_string());
    args.push("default".to_string());
    // Stream partial messages so long-running tools (Monitor, etc.) can push events
    // to the UI without waiting for message boundaries.
    args.push("--include-partial-messages".to_string());

    // Add app data directories
    if let Ok(app_data_dir) = app.path().app_data_dir() {
        if cfg!(debug_assertions) {
            args.push("--add-dir".to_string());
            args.push(app_data_dir.to_string_lossy().to_string());
        } else {
            for subdir in [
                "pasted-images",
                "pasted-texts",
                "session-context",
                "git-context",
                "combined-contexts",
            ] {
                args.push("--add-dir".to_string());
                args.push(app_data_dir.join(subdir).to_string_lossy().to_string());
            }
            // Add session-specific runs directory
            let session_runs_dir = app_data_dir.join("runs").join(session_id);
            args.push("--add-dir".to_string());
            args.push(session_runs_dir.to_string_lossy().to_string());
        }
    }

    // Add linked project directories for read access
    let linked_project_paths: Vec<String> = crate::projects::storage::load_projects_data(app)
        .ok()
        .and_then(|data| {
            let worktree = data.find_worktree(worktree_id)?;
            let project = data.find_project(&worktree.project_id)?;
            Some(
                project
                    .linked_project_ids
                    .iter()
                    .filter_map(|id| data.find_project(id))
                    .filter(|p| !p.path.trim().is_empty())
                    .map(|p| p.path.clone())
                    .collect(),
            )
        })
        .unwrap_or_default();
    for dir in &linked_project_paths {
        args.push("--add-dir".to_string());
        args.push(dir.clone());
    }

    // Add Claude CLI skills and commands directories of the account's folder
    // (~/.claude/skills and ~/.claude/commands for the root install)
    let account_claude_dir = match claude_config_dir {
        Some(dir) => Some(std::path::PathBuf::from(dir)),
        None => dirs::home_dir().map(|home| home.join(".claude")),
    };
    if let Some(claude_dir) = account_claude_dir {
        for subdir in ["skills", "commands"] {
            let dir_path = claude_dir.join(subdir);
            if dir_path.exists() {
                args.push("--add-dir".to_string());
                args.push(dir_path.to_string_lossy().to_string());
            }
        }
    }

    // Model (strip "-fast" suffix: "opus-fast" → model="opus" + fastMode setting)
    let (is_fast, fast_base_model) = if let Some(m) = model {
        let (actual_model, fast) = split_fast_model(m);
        args.push("--model".to_string());
        args.push(actual_model.to_string());
        (fast, fast.then(|| actual_model.to_string()))
    } else {
        (false, None)
    };

    // Permission mode
    let running_as_root = is_running_as_root();
    let perm_mode = claude_permission_mode(execution_mode, running_as_root);
    args.push("--permission-mode".to_string());
    args.push(perm_mode.to_string());

    // In build/yolo, remove ExitPlanMode entirely so Claude can't loop back
    // into plan-approval after the user already approved one.
    if matches!(execution_mode.unwrap_or("plan"), "build" | "yolo") {
        args.push("--disallowedTools".to_string());
        args.push("ExitPlanMode".to_string());
    }

    // Custom profile settings: resolve name → file path, pass to --settings (secrets stay in file, not in ps)
    if let Some(name) = custom_profile_name {
        if !name.is_empty() {
            if let Ok(path) = crate::get_cli_profile_path(name) {
                if path.exists() {
                    args.push("--settings".to_string());
                    args.push(path.to_string_lossy().to_string());
                } else {
                    log::warn!(
                        "CLI profile file not found for '{name}': {}",
                        path.display()
                    );
                }
            }
        }
    }
    if should_mirror_custom_profile_env_for_detached() {
        env_vars.extend(load_custom_profile_env_vars(custom_profile_name));
    }
    // The Claude account must be in the process env: `--settings` env does not
    // switch the login (#90). The root install keeps Jean's env as it is.
    if let Some(dir) = claude_config_dir {
        env_vars.push(("CLAUDE_CONFIG_DIR".to_string(), dir.to_string()));
    }

    // Thinking/effort settings: passed as separate --settings JSON (no secrets here)
    let mut settings_json: Option<serde_json::Value> = None;

    if let Some(effort) = effort_level {
        // Opus 4.6 adaptive thinking: use effort parameter via --settings JSON
        if let Some(effort_value) = effort.effort_value() {
            let obj = settings_json.get_or_insert_with(|| serde_json::json!({}));
            if let Some(map) = obj.as_object_mut() {
                map.insert(
                    "effortLevel".to_string(),
                    serde_json::Value::String(effort_value.to_string()),
                );
            }
        }
        // Off / Adaptive: omit thinking/effort settings so the model decides
        // (still send custom profile / other settings if present)
    } else {
        // Traditional thinking levels (Sonnet, Haiku)
        if let Some(level) = thinking_level {
            // Adaptive: omit alwaysThinkingEnabled / MAX_THINKING_TOKENS so
            // models that support adaptive thinking can choose depth.
            if !level.omits_thinking_settings() {
                let obj = settings_json.get_or_insert_with(|| serde_json::json!({}));
                if let Some(map) = obj.as_object_mut() {
                    map.insert(
                        "alwaysThinkingEnabled".to_string(),
                        serde_json::Value::Bool(level.is_enabled()),
                    );
                }

                if let Some(tokens) = level.thinking_tokens() {
                    env_vars.push(("MAX_THINKING_TOKENS".to_string(), tokens.to_string()));
                }
            }
        }
    }

    // Fast mode: inject "fastMode": true into settings JSON
    if is_fast {
        let obj = settings_json.get_or_insert_with(|| serde_json::json!({}));
        if let Some(map) = obj.as_object_mut() {
            map.insert("fastMode".to_string(), serde_json::Value::Bool(true));
        }
    }

    // Fast mode picks the CLI's default fast Opus version (4.8 in Claude Code
    // v2.1.154+), ignoring --model for the Opus version. Pin to 4.6 when the
    // user explicitly selected the 4.6 fast variant.
    if fast_base_model.as_deref() == Some("claude-opus-4-6[1m]") {
        env_vars.push((
            "CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE".to_string(),
            "1".to_string(),
        ));
    }

    // Emit --settings if we have any settings to pass
    if let Some(settings) = &settings_json {
        args.push("--settings".to_string());
        args.push(settings.to_string());
    }

    // Allowed tools
    // Make unrestricted shell access explicit for every YOLO session. This is
    // also required when root uses the acceptEdits compatibility fallback.
    if claude_allows_all_bash(execution_mode) {
        args.push("--allowedTools".to_string());
        args.push("Bash(*)".to_string());
    }
    if let Some(tools) = allowed_tools {
        for tool in tools {
            args.push("--allowedTools".to_string());
            args.push(tool.clone());
        }
    }

    // Allow embedded/resolved CLI binaries without approval via --allowedTools
    // Claude wraps paths with spaces in quotes, so use glob patterns to match
    let gh_binary = crate::gh_cli::config::resolve_gh_binary(app);
    let gh_path_str = gh_binary.to_string_lossy();
    args.push("--allowedTools".to_string());
    args.push(format!("Bash(*{gh_path_str}*)"));
    // Also allow the Jean-managed path pattern when user configured system PATH gh
    if !gh_path_str.contains("gh-cli/gh") {
        args.push("--allowedTools".to_string());
        args.push("Bash(*gh-cli/gh*)".to_string());
    }
    args.push("--allowedTools".to_string());
    args.push("Bash(*claude-cli/claude*)".to_string());

    append_mcp_config_args(&mut args, mcp_config);
    append_permission_prompt_tool_arg(&mut args, mcp_config);

    // Chrome browser integration (beta)
    if chrome_enabled {
        args.push("--chrome".to_string());
    }

    // Build combined system prompt parts
    // Claude CLI only uses the LAST --append-system-prompt, so we must combine all prompts
    let mut system_prompt_parts: Vec<String> = Vec::new();

    // AI language preference - user's preferred response language
    if let Some(lang) = ai_language {
        let lang = lang.trim();
        if !lang.is_empty() {
            system_prompt_parts.push(format!("Respond to the user in {}.", lang));
        }
    }

    // Global system prompt from preferences (like ~/.claude/CLAUDE.md)
    // Falls back to DEFAULT_GLOBAL_SYSTEM_PROMPT when not set (null = use default)
    if let Ok(prefs_path) = crate::get_preferences_path(app) {
        if let Ok(contents) = std::fs::read_to_string(&prefs_path) {
            if let Ok(prefs) = serde_json::from_str::<crate::AppPreferences>(&contents) {
                let prompt = prefs
                    .magic_prompts
                    .global_system_prompt
                    .as_deref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(DEFAULT_GLOBAL_SYSTEM_PROMPT);
                system_prompt_parts.push(super::project_preset::global_prompt_for_worktree(
                    app,
                    worktree_id,
                    prompt,
                ));
            }
        }
    }

    if let Some(mode_instruction) = execution_mode_instruction(execution_mode) {
        system_prompt_parts.push(mode_instruction.to_string());
    }

    // Parallel execution prompt - encourages sub-agent parallelization
    if let Some(prompt) = parallel_execution_prompt {
        let prompt = prompt.trim();
        if !prompt.is_empty() {
            system_prompt_parts.push(prompt.to_string());
        }
    }

    // Per-project custom system prompt + linked project instructions
    if let Ok(data) = load_projects_data(app) {
        if let Some(worktree) = data.find_worktree(worktree_id) {
            if let Some(project) = data.find_project(&worktree.project_id) {
                if let Some(prompt) = &project.custom_system_prompt {
                    let prompt = prompt.trim();
                    if !prompt.is_empty() {
                        system_prompt_parts.push(prompt.to_string());
                    }
                }

                // Linked projects: inject instruction to check their directories
                if !linked_project_paths.is_empty() {
                    let dirs_list = linked_project_paths
                        .iter()
                        .map(|p| format!("- {p}"))
                        .collect::<Vec<_>>()
                        .join("\n");
                    system_prompt_parts.push(format!(
                        "This project is linked to other projects for cross-project context. \
                         Check the following directories for additional instructions and documentation \
                         (e.g., CLAUDE.md, AGENTS.md, docs/):\n{dirs_list}"
                    ));
                }
            }
        }
    }

    // Graph layer: agent persona and the graph nodes this session serves
    system_prompt_parts.extend(crate::graphs::session_prompt_parts(app, session_id));

    // Embedded gh CLI path - tell Claude to use the app's bundled binary
    let gh_binary = crate::gh_cli::config::resolve_gh_binary(app);
    if gh_binary != std::path::PathBuf::from("gh") {
        system_prompt_parts.push(format!(
            "When running GitHub CLI commands, use the full path to the embedded binary: {}\n\
             Do NOT use bare `gh` — always use the full path above.",
            gh_binary.display()
        ));
    }

    // Embedded Claude CLI path - tell Claude to use the app's bundled binary
    if let Ok(claude_binary) = crate::claude_cli::get_cli_binary_path(app) {
        if claude_binary.exists() {
            system_prompt_parts.push(format!(
                "When running Claude CLI commands, use the full path to the embedded binary: {}\n\
                 Do NOT use bare `claude` — always use the full path above.",
                claude_binary.display()
            ));
        }
    }

    // Embedded Codex CLI path - tell Claude to use the app's bundled binary
    if let Ok(codex_binary) = crate::codex_cli::get_cli_binary_path(app) {
        if codex_binary.exists() {
            system_prompt_parts.push(format!(
                "When running Codex CLI commands, use the full path to the embedded binary: {}\n\
                 Do NOT use bare `codex` — always use the full path above.",
                codex_binary.display()
            ));
        }
    }

    // Where results go: findings in chat text, not in tool output.
    if include_recap {
        system_prompt_parts.push(super::CHAT_OUTPUT_INSTRUCTION.to_string());
    }
    // End-of-turn recap instruction (compact view surfaces this block).
    // Magic release notes skip this — the recap would cover the actual notes.
    if super::should_include_recap_instruction(app, include_recap) {
        system_prompt_parts.push(super::RECAP_INSTRUCTION.to_string());
    }

    // Collect all context files (issues and PRs) and concatenate into a single file
    let mut all_context_paths: Vec<std::path::PathBuf> = Vec::new();

    // Check for issue context files (shared storage)
    // Merge session_id refs + worktree_id refs (worktree refs cover PR/issue-based worktrees
    // where the background thread may not have copied refs to the session yet)
    let mut issue_keys = get_session_issue_refs(app, session_id).unwrap_or_default();
    if let Ok(wt_keys) = get_session_issue_refs(app, worktree_id) {
        for key in wt_keys {
            if !issue_keys.contains(&key) {
                issue_keys.push(key);
            }
        }
    }
    if !issue_keys.is_empty() {
        if let Ok(contexts_dir) = get_github_contexts_dir(app) {
            log::debug!(
                "Checking for issue context files in {:?} for session {}",
                contexts_dir,
                session_id
            );
            for key in issue_keys {
                // key format: "{owner}-{repo}-{number}"
                let parts: Vec<&str> = key.rsplitn(2, '-').collect();
                if parts.len() == 2 {
                    let number = parts[0];
                    let repo_key = parts[1];
                    let file_path = contexts_dir.join(format!("{repo_key}-issue-{number}.md"));
                    if file_path.exists() {
                        log::trace!("Adding issue context file: {:?}", file_path);
                        all_context_paths.push(file_path);
                    }
                }
            }
        }
    }

    // Check for PR context files (shared storage)
    let mut pr_keys = get_session_pr_refs(app, session_id).unwrap_or_default();
    if let Ok(wt_keys) = get_session_pr_refs(app, worktree_id) {
        for key in wt_keys {
            if !pr_keys.contains(&key) {
                pr_keys.push(key);
            }
        }
    }
    if !pr_keys.is_empty() {
        if let Ok(contexts_dir) = get_github_contexts_dir(app) {
            for key in pr_keys {
                let parts: Vec<&str> = key.rsplitn(2, '-').collect();
                if parts.len() == 2 {
                    let number = parts[0];
                    let repo_key = parts[1];
                    let file_path = contexts_dir.join(format!("{repo_key}-pr-{number}.md"));
                    if file_path.exists() {
                        log::trace!("Adding PR context file: {:?}", file_path);
                        all_context_paths.push(file_path);
                    }
                }
            }
        }
    }

    // Check for security alert context files (shared storage)
    let mut security_keys = get_session_security_refs(app, session_id).unwrap_or_default();
    if let Ok(wt_keys) = get_session_security_refs(app, worktree_id) {
        for key in wt_keys {
            if !security_keys.contains(&key) {
                security_keys.push(key);
            }
        }
    }
    if !security_keys.is_empty() {
        if let Ok(contexts_dir) = get_github_contexts_dir(app) {
            for key in security_keys {
                let parts: Vec<&str> = key.rsplitn(2, '-').collect();
                if parts.len() == 2 {
                    let number = parts[0];
                    let repo_key = parts[1];
                    let file_path = contexts_dir.join(format!("{repo_key}-security-{number}.md"));
                    if file_path.exists() {
                        log::trace!("Adding security context file: {:?}", file_path);
                        all_context_paths.push(file_path);
                    }
                }
            }
        }
    }

    // Check repository advisory context files (shared storage)
    let mut advisory_keys = get_session_advisory_refs(app, session_id).unwrap_or_default();
    if let Ok(wt_keys) = get_session_advisory_refs(app, worktree_id) {
        for key in wt_keys {
            if !advisory_keys.contains(&key) {
                advisory_keys.push(key);
            }
        }
    }
    if !advisory_keys.is_empty() {
        if let Ok(contexts_dir) = get_github_contexts_dir(app) {
            for key in advisory_keys {
                if let Some((repo_key, ghsa_id)) = key.split_once("::") {
                    let file_path = contexts_dir.join(format!("{repo_key}-advisory-{ghsa_id}.md"));
                    if file_path.exists() {
                        log::trace!("Adding advisory context file: {:?}", file_path);
                        all_context_paths.push(file_path);
                    }
                }
            }
        }
    }

    // Check for Linear issue context files (shared storage)
    let mut linear_keys = get_session_linear_refs(app, session_id).unwrap_or_default();
    if let Ok(wt_keys) = get_session_linear_refs(app, worktree_id) {
        for key in wt_keys {
            if !linear_keys.contains(&key) {
                linear_keys.push(key);
            }
        }
    }
    if !linear_keys.is_empty() {
        if let Ok(contexts_dir) = get_github_contexts_dir(app) {
            for key in linear_keys {
                // key format: "{project_name}-{identifier}" where identifier is "TEAM-123"
                // context file format: "{project_name}-linear-{identifier_lower}.md"
                // Linear identifiers always have exactly one dash (e.g. "ENG-123"),
                // so rsplitn(3, '-') safely separates the number, team key, and project name.
                let parts: Vec<&str> = key.rsplitn(3, '-').collect();
                if parts.len() == 3 {
                    let project_name_part = parts[2];
                    let identifier_lower = format!("{}-{}", parts[1].to_lowercase(), parts[0]);
                    let file_path = contexts_dir
                        .join(format!("{project_name_part}-linear-{identifier_lower}.md"));
                    if file_path.exists() {
                        log::trace!("Adding Linear issue context file: {:?}", file_path);
                        all_context_paths.push(file_path);
                    }
                }
            }
        }
    }

    // Check for Sentry issue context files (shared storage)
    let mut sentry_keys = get_session_sentry_refs(app, session_id).unwrap_or_default();
    if let Ok(worktree_keys) = get_session_sentry_refs(app, worktree_id) {
        for key in worktree_keys {
            if !sentry_keys.contains(&key) {
                sentry_keys.push(key);
            }
        }
    }
    if let Ok(contexts_dir) = get_github_contexts_dir(app) {
        for key in sentry_keys {
            if let Some((project_name, issue_id)) = key.split_once("::") {
                let path = contexts_dir.join(format!("{project_name}-sentry-{issue_id}.md"));
                if path.exists() {
                    log::trace!("Adding Sentry issue context file: {:?}", path);
                    all_context_paths.push(path);
                }
            }
        }
    }

    // Check for attached saved context files
    if let Ok(app_data_dir) = app.path().app_data_dir() {
        let saved_contexts_dir = app_data_dir.join("session-context");
        if saved_contexts_dir.exists() {
            let prefix = format!("{session_id}-context-");
            if let Ok(entries) = std::fs::read_dir(&saved_contexts_dir) {
                let mut context_files: Vec<_> = entries
                    .flatten()
                    .filter(|entry| {
                        let name = entry.file_name().to_string_lossy().to_string();
                        name.starts_with(&prefix) && name.ends_with(".md")
                    })
                    .collect();

                context_files.sort_by_key(|e| e.file_name());
                log::debug!(
                    "Found {} saved context files for session {}",
                    context_files.len(),
                    session_id
                );

                for entry in context_files {
                    all_context_paths.push(entry.path());
                }
            }
        }
    }

    // If we have context files OR system prompt parts, create a combined context file
    let has_system_prompts = !system_prompt_parts.is_empty();
    if !all_context_paths.is_empty() || has_system_prompts {
        if let Ok(app_data_dir) = app.path().app_data_dir() {
            let combined_contexts_dir = app_data_dir.join("combined-contexts");
            let _ = std::fs::create_dir_all(&combined_contexts_dir);

            let combined_file = combined_contexts_dir.join(format!("{session_id}-combined.md"));

            // Count issues, PRs, and saved contexts for the header
            let issue_count = all_context_paths
                .iter()
                .filter(|p| {
                    let s = p.to_string_lossy();
                    s.contains("git-context") && s.contains("-issue-")
                })
                .count();
            let pr_count = all_context_paths
                .iter()
                .filter(|p| {
                    let s = p.to_string_lossy();
                    s.contains("git-context") && s.contains("-pr-")
                })
                .count();
            let security_count = all_context_paths
                .iter()
                .filter(|p| {
                    let s = p.to_string_lossy();
                    s.contains("git-context") && s.contains("-security-")
                })
                .count();
            let advisory_count = all_context_paths
                .iter()
                .filter(|p| {
                    let s = p.to_string_lossy();
                    s.contains("git-context") && s.contains("-advisory-")
                })
                .count();
            let linear_count = all_context_paths
                .iter()
                .filter(|p| {
                    let s = p.to_string_lossy();
                    s.contains("git-context") && s.contains("-linear-")
                })
                .count();
            let saved_context_count = all_context_paths
                .iter()
                .filter(|p| {
                    let s = p.to_string_lossy();
                    s.contains("session-context") && s.contains("-context-")
                })
                .count();

            // Build combined content with header
            let mut combined_content = String::new();

            // Add system prompt parts first (language preference, parallel execution)
            if !system_prompt_parts.is_empty() {
                combined_content.push_str("# Instructions\n\n");
                for part in &system_prompt_parts {
                    combined_content.push_str(part);
                    combined_content.push('\n');
                }
                combined_content.push_str("\n---\n\n");
            }

            // Add context header if we have context files
            if !all_context_paths.is_empty() {
                combined_content.push_str("# Loaded Context\n\n");
                combined_content.push_str("The following context has been loaded. ");
                combined_content
                    .push_str("You should be aware of this when working on this task.\n\n");

                if issue_count > 0
                    || pr_count > 0
                    || security_count > 0
                    || advisory_count > 0
                    || linear_count > 0
                    || saved_context_count > 0
                {
                    combined_content.push_str("**Summary:**\n");
                    if issue_count > 0 {
                        combined_content.push_str(&format!("- {} GitHub Issue(s)\n", issue_count));
                    }
                    if pr_count > 0 {
                        combined_content
                            .push_str(&format!("- {} GitHub Pull Request(s)\n", pr_count));
                    }
                    if security_count > 0 {
                        combined_content
                            .push_str(&format!("- {} Security Alert(s)\n", security_count));
                    }
                    if advisory_count > 0 {
                        combined_content
                            .push_str(&format!("- {} Security Advisory(s)\n", advisory_count));
                    }
                    if linear_count > 0 {
                        combined_content.push_str(&format!("- {} Linear Issue(s)\n", linear_count));
                    }
                    if saved_context_count > 0 {
                        combined_content
                            .push_str(&format!("- {} Saved Context(s)\n", saved_context_count));
                    }
                    combined_content.push_str("\n---\n\n");
                }
            }

            for path in &all_context_paths {
                if let Ok(content) = std::fs::read_to_string(path) {
                    log::debug!("Adding context file to combined: {:?}", path);
                    combined_content.push_str(&content);
                    combined_content.push_str("\n\n---\n\n");
                }
            }

            // Write combined file
            if let Err(e) = std::fs::write(&combined_file, &combined_content) {
                log::error!("Failed to write combined context file: {e}");
            } else {
                log::debug!(
                    "Created combined context file with {} sources: {:?}",
                    all_context_paths.len(),
                    combined_file
                );
                args.push("--append-system-prompt-file".to_string());
                args.push(combined_file.to_string_lossy().to_string());
            }
        }
    }

    // Resume existing session
    push_resume_args(
        &mut args,
        existing_claude_session_id,
        new_claude_session_id,
        fork_session,
    );

    // Disable background tasks - forces all Task subagents to run in foreground.
    // Background tasks are killed when --print mode exits the CLI process.
    // Foreground tasks still run in parallel when called in the same message.
    env_vars.push((
        "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS".to_string(),
        "1".to_string(),
    ));
    // The flag above does not cover the Workflow tool: a workflow always runs in
    // the background. Under `--print` the CLI stops background tasks 10 minutes
    // after the last turn ("Set CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 to wait
    // indefinitely", CLI 2.1.331), which killed every longer workflow. Wait
    // until it finishes; the run stays active and Cancel still stops it.
    env_vars.push((
        "CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS".to_string(),
        "0".to_string(),
    ));

    // Debug env vars
    env_vars.push(("JEAN_SESSION_ID".to_string(), session_id.to_string()));
    env_vars.push(("JEAN_WORKTREE_ID".to_string(), worktree_id.to_string()));
    // Jean MCP recursion-depth chain. Always set so a Claude spawned by another
    // Jean-spawned Claude can be capped at the configured depth.
    let (depth_key, depth_val) = super::jean_mcp::child_depth_env();
    env_vars.push((depth_key, depth_val));
    env_vars.push((
        "JEAN_MODEL".to_string(),
        model.unwrap_or("default").to_string(),
    ));
    env_vars.push((
        "JEAN_EXECUTION_MODE".to_string(),
        execution_mode.unwrap_or("plan").to_string(),
    ));
    if let Some(claude_sid) = existing_claude_session_id.or(new_claude_session_id) {
        env_vars.push(("JEAN_CLAUDE_SESSION_ID".to_string(), claude_sid.to_string()));
    }

    (args, env_vars)
}

/// The MCP config of one Claude run.
///
/// `json` is only read here (server names, dialog server); the command line
/// gets `file`, a private copy of it. The config holds the Splitkick MCP token
/// and the env of the user's MCP servers, and `ps` shows every argument (#102).
#[derive(Clone, Copy)]
pub(crate) struct ClaudeMcpConfig<'a> {
    pub json: &'a str,
    pub file: &'a std::path::Path,
}

fn append_mcp_config_args(args: &mut Vec<String>, mcp_config: Option<ClaudeMcpConfig<'_>>) {
    let Some(mcp) = mcp_config.filter(|mcp| !mcp.json.is_empty()) else {
        return;
    };

    args.push("--mcp-config".to_string());
    args.push(mcp.file.to_string_lossy().to_string());

    let parsed = serde_json::from_str::<serde_json::Value>(mcp.json).ok();
    let server_names: Vec<String> = parsed
        .as_ref()
        .and_then(|p| p.get("mcpServers"))
        .and_then(|v| v.as_object())
        .map(|servers| servers.keys().cloned().collect())
        .unwrap_or_default();

    // `--strict-mcp-config` makes the CLI ignore the user's own persistent
    // config (~/.claude.json, .mcp.json). That is correct when Jean is
    // supplying real servers, but the dialog server is injected on every turn
    // and must not silently delete MCP servers the user configured outside
    // Jean — so only go strict when there is something else in the config.
    let only_internal_dialog_server = server_names
        .iter()
        .all(|name| name == super::jean_mcp::JEAN_DIALOG_SERVER);
    if !only_internal_dialog_server {
        args.push("--strict-mcp-config".to_string());
    }

    // Auto-allow all tools from configured MCP servers. Claude CLI has accepted
    // both the server-level form and the wildcard form across releases; include
    // both so non-interactive `--print` runs can actually execute MCP calls
    // instead of stopping after emitting a tool_use that Jean cannot approve.
    for server_name in &server_names {
        // The dialog server is deliberately excluded. Claude consumes the
        // permission-prompt tool internally and keeps it out of the model's
        // tool list; allowlisting it is exactly what would make the model able
        // to call `permission_prompt` and answer its own questions.
        if server_name == super::jean_mcp::JEAN_DIALOG_SERVER {
            continue;
        }
        args.push("--allowedTools".to_string());
        args.push(format!("mcp__{server_name}"));
        args.push("--allowedTools".to_string());
        args.push(format!("mcp__{server_name}__*"));
    }
}

/// Point Claude at Jean's dialog server so it offers the interactive tools.
///
/// Under `--print`, `AskUserQuestion`, `EnterPlanMode` and `ExitPlanMode` are
/// only offered when `--permission-prompt-tool` names someone who can answer a
/// permission request — the CLI hides tools that would otherwise be auto-denied
/// 100% of the time. Without this flag the model never sees them and silently
/// falls back to plain-text numbered lists.
///
/// Guarded on the dialog server actually being in the config: naming a tool
/// that cannot be resolved does not degrade, it kills the run with `exit=1` at
/// the first permission check.
fn append_permission_prompt_tool_arg(
    args: &mut Vec<String>,
    mcp_config: Option<ClaudeMcpConfig<'_>>,
) {
    let Some(mcp) = mcp_config.filter(|mcp| !mcp.json.is_empty()) else {
        return;
    };
    let has_dialog_server = serde_json::from_str::<serde_json::Value>(mcp.json)
        .ok()
        .and_then(|parsed| {
            parsed
                .get("mcpServers")
                .and_then(|v| v.as_object())
                .map(|servers| servers.contains_key(super::jean_mcp::JEAN_DIALOG_SERVER))
        })
        .unwrap_or(false);
    if !has_dialog_server {
        return;
    }
    args.push("--permission-prompt-tool".to_string());
    args.push(super::jean_mcp::dialog_permission_prompt_tool());
}

/// Execute Claude CLI in detached mode.
///
/// Spawns Claude CLI as a fully detached process that survives Jean quitting.
/// The process reads from an input file and writes to an output file.
/// Jean tails the output file for real-time updates.
#[allow(clippy::too_many_arguments)]
pub fn execute_claude_detached(
    app: &tauri::AppHandle,
    session_id: &str,
    worktree_id: &str,
    input_file: &std::path::Path,
    output_file: &std::path::Path,
    working_dir: &std::path::Path,
    existing_claude_session_id: Option<&str>,
    new_claude_session_id: Option<&str>,
    fork_session: bool,
    model: Option<&str>,
    execution_mode: Option<&str>,
    thinking_level: Option<&ThinkingLevel>,
    effort_level: Option<&EffortLevel>,
    allowed_tools: Option<&[String]>,
    parallel_execution_prompt: Option<&str>,
    ai_language: Option<&str>,
    mcp_config: Option<&str>,
    chrome_enabled: bool,
    custom_profile_name: Option<&str>,
    claude_config_dir: Option<&str>,
    include_recap: bool,
    pid_callback: Option<Box<dyn FnOnce(u32) + Send>>,
) -> Result<(u32, ClaudeResponse), String> {
    use super::detached::spawn_detached_claude;
    use crate::claude_cli::resolve_cli_binary;

    log::trace!("Executing Claude CLI (detached) for session: {session_id}");
    log::trace!("Input file: {input_file:?}");
    log::trace!("Output file: {output_file:?}");
    log::trace!("Working directory: {working_dir:?}");

    // Get CLI path
    let cli_path = resolve_cli_binary(app);

    if !crate::platform::resolved_cli_exists(&cli_path) {
        let error_msg = format!(
            "Claude CLI not found at {}. Please complete setup in Settings > Advanced.",
            cli_path.display()
        );
        log::error!("{error_msg}");
        let error_event = ErrorEvent {
            session_id: session_id.to_string(),
            worktree_id: worktree_id.to_string(),
            error: error_msg.clone(),
        };
        let _ = app.emit_all("chat:error", &error_event);
        return Err(error_msg);
    }

    // The MCP config holds secrets: write it to a private file and pass only
    // the path (#102). The guard deletes the file when this run returns.
    let mcp_config_file = match mcp_config.filter(|c| !c.is_empty()) {
        Some(json) => {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;
            let file = super::run_secrets::write_run_mcp_config(&app_data_dir, session_id, json)
                .inspect_err(|e| {
                    log::error!("{e}");
                    let _ = app.emit_all(
                        "chat:error",
                        &ErrorEvent {
                            session_id: session_id.to_string(),
                            worktree_id: worktree_id.to_string(),
                            error: e.clone(),
                        },
                    );
                })?;
            Some((json, file))
        }
        None => None,
    };
    let mcp_config = mcp_config_file
        .as_ref()
        .map(|(json, file)| ClaudeMcpConfig {
            json,
            file: file.path(),
        });

    // Build args
    let (args, env_vars) = build_claude_args(
        app,
        session_id,
        worktree_id,
        existing_claude_session_id,
        new_claude_session_id,
        fork_session,
        model,
        execution_mode,
        thinking_level,
        effort_level,
        allowed_tools,
        parallel_execution_prompt,
        ai_language,
        mcp_config,
        chrome_enabled,
        custom_profile_name,
        claude_config_dir,
        include_recap,
    );

    // Log the full Claude CLI command for debugging
    log::debug!(
        "Claude CLI command: {} {}",
        cli_path.display(),
        args.join(" ")
    );
    if !env_vars.is_empty() {
        // Log env var keys only (not values, which may contain secrets)
        let env_keys: Vec<&str> = env_vars.iter().map(|(k, _)| k.as_str()).collect();
        log::debug!("Claude CLI env vars: {}", env_keys.join(", "));
    }

    // Convert env_vars to &str references for spawn_detached_claude
    let env_refs: Vec<(&str, &str)> = env_vars
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();

    // Spawn detached process
    let pid = spawn_detached_claude(
        &cli_path,
        &args,
        input_file,
        output_file,
        working_dir,
        &env_refs,
    )
    .map_err(|e| {
        let error_msg = format!("Failed to start Claude CLI: {e}");
        log::error!("{error_msg}");
        let _ = app.emit_all(
            "chat:error",
            &ErrorEvent {
                session_id: session_id.to_string(),
                worktree_id: worktree_id.to_string(),
                error: error_msg.clone(),
            },
        );
        error_msg
    })?;

    log::trace!("Detached Claude CLI spawned with PID: {pid}");

    // Persist PID to metadata immediately (before tailing) for crash recovery
    if let Some(cb) = pid_callback {
        cb(pid);
    }

    // Register the process for cancellation (returns false if pending cancel exists)
    if !super::registry::register_detached_process(session_id.to_string(), pid) {
        // Process was killed by pending cancel — return cancelled response
        return Ok((
            pid,
            ClaudeResponse {
                content: String::new(),
                session_id: String::new(),
                tool_calls: vec![],
                content_blocks: vec![],
                cancelled: true,
                usage: None,
                limit_hit: None,
                run_error: None,
            },
        ));
    }

    // A question or plan ends the turn; the answer starts the next one.
    let kill_on_blocking_tool = true;

    // Tail the output file for real-time updates
    // Use match to ensure unregister_process is always called, even on error
    super::increment_tailer_count();
    let response = match tail_claude_output(
        app,
        session_id,
        worktree_id,
        output_file,
        pid,
        custom_profile_name,
        claude_config_dir,
        kill_on_blocking_tool,
    ) {
        Ok(resp) => {
            super::decrement_tailer_count();
            super::registry::unregister_process(session_id, pid);
            resp
        }
        Err(e) => {
            super::decrement_tailer_count();
            super::registry::unregister_process(session_id, pid);
            return Err(e);
        }
    };

    Ok((pid, response))
}

// =============================================================================
// File-based tailing for detached Claude CLI
// =============================================================================

/// Emit a (possibly coalesced) `chat:chunk` batch.
fn emit_chunk_batch(
    app: &tauri::AppHandle,
    session_id: &str,
    worktree_id: &str,
    run_id: &Option<String>,
    content: String,
) {
    let chunk = ChunkEvent {
        session_id: session_id.to_string(),
        worktree_id: worktree_id.to_string(),
        content,
        run_id: run_id.clone(),
    };
    if let Err(e) = app.emit_all("chat:chunk", &chunk) {
        log::error!("Failed to emit chunk: {e}");
    }
}

/// Flush buffered text deltas. Must run before any other event is emitted
/// for this session and before terminal events (done/cancel/error) so event
/// ordering and content integrity are preserved.
fn flush_pending_chunks(
    app: &tauri::AppHandle,
    session_id: &str,
    worktree_id: &str,
    run_id: &Option<String>,
    coalescer: &mut ChunkCoalescer,
) {
    if let Some(content) = coalescer.flush() {
        emit_chunk_batch(app, session_id, worktree_id, run_id, content);
    }
}

fn startup_failure_message(
    startup_failed: bool,
    user_cancelled: bool,
    full_content: &str,
    error_lines: &[String],
) -> Option<String> {
    if !startup_failed || user_cancelled || !full_content.is_empty() {
        return None;
    }

    if !error_lines.is_empty() {
        return Some(format!("Claude CLI failed: {}", error_lines.join("\n")));
    }

    Some(
        "Claude CLI produced no output and was stopped. It may have failed to start; \
         check the Claude CLI installation and, in WSL mode, the distro configuration."
            .to_string(),
    )
}

/// Error to show when the CLI printed non-JSON output (e.g. a crash message)
/// and no assistant content.
fn cli_error_message(full_content: &str, error_lines: &[String]) -> Option<String> {
    if error_lines.is_empty() || !full_content.is_empty() {
        return None;
    }
    Some(format!("Claude CLI failed: {}", error_lines.join("\n")))
}

fn terminate_failed_startup(pid: u32) {
    if pid <= 1 {
        return;
    }

    if let Err(tree_error) = crate::platform::kill_process_tree(pid) {
        log::warn!("Failed to terminate startup process group {pid}: {tree_error}");
        if let Err(process_error) = crate::platform::kill_process(pid) {
            log::warn!("Failed to terminate startup process {pid}: {process_error}");
        }
    }
}

/// Tail an NDJSON output file and emit events as new lines appear.
///
/// This is used for detached Claude CLI processes where the CLI writes
/// directly to a file and Jean tails it for real-time updates.
///
/// Returns when:
/// - A "result" message is received (completion)
/// - The process is no longer running and no new output (timeout)
/// - An error occurs
pub fn tail_claude_output(
    app: &tauri::AppHandle,
    session_id: &str,
    worktree_id: &str,
    output_file: &std::path::Path,
    pid: u32,
    custom_profile_name: Option<&str>,
    claude_config_dir: Option<&str>,
    kill_on_blocking_tool: bool,
) -> Result<ClaudeResponse, String> {
    use super::detached::is_process_alive;
    use super::tail::{next_poll_interval, NdjsonTailer};
    use std::time::{Duration, Instant};

    log::trace!("Starting to tail NDJSON output for session: {session_id}");
    log::trace!("Output file: {output_file:?}, PID: {pid}");
    let run_id = output_file
        .file_stem()
        .and_then(|stem| stem.to_str())
        .map(|stem| stem.to_string());

    // Create tailer starting from beginning (we want all content)
    let mut tailer = NdjsonTailer::new_from_start(output_file)?;

    // Coalesce consecutive text blocks into fewer, larger chat:chunk events.
    // Flushed before any other event is emitted and after each drained batch.
    let mut chunk_coalescer = ChunkCoalescer::new();

    let mut full_content = String::new();
    let mut claude_session_id = String::new();
    let mut tool_calls: Vec<ToolCall> = Vec::new();
    let mut content_blocks: Vec<ContentBlock> = Vec::new();
    let mut seen_tool_use_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut completed = false;
    let mut cancelled = false;
    let mut user_cancelled = false; // True only for explicit user cancel (not process death)
    let mut startup_failed = false; // True when Claude produced no output before the startup timeout / died starting up
    let mut usage: Option<UsageData> = None;
    let mut limit_hit: Option<LimitHit> = None;
    let mut error_state = ClaudeRunErrorState::default();
    let mut error_lines: Vec<String> = Vec::new();

    // Track Monitor tool_use_ids that are currently armed along with their
    // arm-time and declared timeout_ms. Claude CLI keeps the stream open
    // (sending notifications) until all Monitors resolve; we only break on
    // "result" once this map is empty. We disarm either on process death,
    // user cancellation, or when wall-clock elapsed > timeout_ms + grace —
    // NEVER on arbitrary tool_result (which Monitor may emit multiple times,
    // once per event or once for start + once for end).
    struct MonitorArm {
        armed_at: Instant,
        timeout_ms: u64,
        /// Have we seen the first `result` turn AFTER arming?
        /// The first such turn is Claude's reply to the user's original
        /// request (goes to main chat). Subsequent turns while the Monitor
        /// is armed are per-notification wake-ups (route to tool_event).
        initial_turn_finished: bool,
        /// task_id assigned by CLI (from `system.task_started`), if seen.
        task_id: Option<String>,
    }
    let mut armed_monitors: std::collections::HashMap<String, MonitorArm> =
        std::collections::HashMap::new();
    let mut saw_final_result = false;

    // Optional raw-stream dump for diagnosing new event shapes (Monitor, etc.).
    // Enable with JEAN_DUMP_STREAM=1.
    let stream_dump_path = if std::env::var("JEAN_DUMP_STREAM").ok().as_deref() == Some("1") {
        app.path().app_data_dir().ok().map(|dir| {
            let p = dir.join("debug");
            let _ = std::fs::create_dir_all(&p);
            p.join(format!("stream-{session_id}.jsonl"))
        })
    } else {
        None
    };

    // Timeout configuration:
    // - Startup timeout: Wait up to 120 seconds for first Claude output (API connection time)
    // - Dead process timeout: After receiving output, wait 2 seconds for more if process seems dead
    //   (Reduced from 10s since registry check now provides faster cancellation detection)
    let startup_timeout = Duration::from_secs(120);
    let dead_process_timeout = Duration::from_secs(2);
    let started_at = Instant::now();
    let mut last_output_time = Instant::now();
    let mut received_claude_output = false; // Track if we've received any Claude output (not our metadata)

    loop {
        // Poll for new lines
        let lines = tailer.poll()?;
        let had_data = !lines.is_empty();

        if had_data {
            last_output_time = Instant::now();
        }

        for line in lines {
            // Skip empty lines
            if line.trim().is_empty() {
                continue;
            }

            // Skip metadata header (our own, not Claude output)
            if line.contains("\"_run_meta\"") {
                continue;
            }

            // We've received actual Claude output
            if !received_claude_output {
                log::trace!("Received first Claude output for session: {session_id}");
                received_claude_output = true;
            }

            // Optionally dump every raw line for offline analysis.
            if let Some(path) = stream_dump_path.as_ref() {
                use std::io::Write;
                if let Ok(mut f) = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(path)
                {
                    let _ = writeln!(f, "{line}");
                }
            }

            // Parse the JSON line
            let msg: serde_json::Value = match serde_json::from_str(&line) {
                Ok(m) => m,
                Err(e) => {
                    log::trace!("Failed to parse line as JSON: {e}");
                    let trimmed = line.trim().to_string();
                    if !trimmed.is_empty() {
                        error_lines.push(trimmed);
                    }
                    continue;
                }
            };

            // Capture session_id from any message that has it
            if let Some(sid) = msg.get("session_id").and_then(|v| v.as_str()) {
                if !sid.is_empty() {
                    claude_session_id = sid.to_string();
                }
            }

            // Track parent_tool_use_id for sub-agent tool calls
            // Must reset to None for root-level messages, otherwise parallel Tasks get wrong parent
            let current_parent_tool_use_id = msg
                .get("parent_tool_use_id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");

            // Non-assistant lines can emit non-chunk events or terminate the
            // stream — flush buffered text first to preserve event ordering.
            if msg_type != "assistant" {
                flush_pending_chunks(app, session_id, worktree_id, &run_id, &mut chunk_coalescer);
            }

            merge_limit_hit(&mut limit_hit, &msg);
            let observed = error_state.observe(&msg);

            match msg_type {
                "assistant" => {
                    // A synthetic API error is held back until the run goes
                    // on (transient, released here) or ends with it (#112).
                    if let Some(text) = observed.release {
                        full_content.push_str(&text);
                        content_blocks.push(ContentBlock::Text { text: text.clone() });
                        if let Some(content) = chunk_coalescer.push(&text) {
                            emit_chunk_batch(app, session_id, worktree_id, &run_id, content);
                        }
                    }
                    if observed.hold {
                        continue;
                    }

                    // Route assistant text to a Monitor's event log when this
                    // turn is a per-notification wake-up:
                    //   - at least one Monitor is armed
                    //   - its initial post-arm result has already fired (so
                    //     this is a *subsequent* turn, not Claude's reply to
                    //     the user's original Monitor-triggering request).
                    // Monitor wake-up turns don't carry parent_tool_use_id,
                    // so the window is bounded by initial_turn_finished on
                    // each armed Monitor.
                    let monitor_text_target: Option<String> = armed_monitors
                        .iter()
                        .find(|(_, arm)| arm.initial_turn_finished)
                        .map(|(id, _)| id.clone());

                    if let Some(message) = msg.get("message") {
                        if let Some(blocks) = message.get("content").and_then(|c| c.as_array()) {
                            for block in blocks {
                                let block_type =
                                    block.get("type").and_then(|v| v.as_str()).unwrap_or("");

                                match block_type {
                                    "text" => {
                                        if let Some(text) =
                                            block.get("text").and_then(|v| v.as_str())
                                        {
                                            // Skip CLI placeholder text emitted when extended
                                            // thinking starts before any real text content
                                            if text == "(no content)"
                                                || is_claude_compaction_summary_text(text)
                                            {
                                                continue;
                                            }

                                            // Pick a Monitor target for routing any
                                            // Monitor-ish lines inside this text block.
                                            let monitor_target: Option<String> =
                                                monitor_text_target.clone().or_else(|| {
                                                    armed_monitors.keys().next().cloned()
                                                });

                                            // Walk lines: `[Monitor notification...]`
                                            // fragments are CLI-baked Monitor stdout
                                            // mixed into Claude's text — strip them out
                                            // of chat and route to the Monitor event log.
                                            // CLI emits multiple shapes: `[Monitor notification]`,
                                            // `[Monitor notification: <payload>]`, etc. Prefix
                                            // match without the closing bracket catches all.
                                            // Also route the whole block when this is a
                                            // pure wake-up turn (monitor_text_target).
                                            let now_ms = std::time::SystemTime::now()
                                                .duration_since(std::time::UNIX_EPOCH)
                                                .map(|d| d.as_millis() as u64)
                                                .unwrap_or(0);
                                            let mut chat_buf = String::new();
                                            for raw_line in text.split_inclusive('\n') {
                                                let trimmed = raw_line.trim_end_matches('\n');
                                                let is_notification = trimmed
                                                    .trim_start()
                                                    .starts_with("[Monitor notification");
                                                let route_to_monitor = is_notification
                                                    || monitor_text_target.is_some();
                                                if route_to_monitor {
                                                    if !chat_buf.is_empty() {
                                                        full_content.push_str(&chat_buf);
                                                        content_blocks.push(ContentBlock::Text {
                                                            text: chat_buf.clone(),
                                                        });
                                                        if let Some(content) =
                                                            chunk_coalescer.push(&chat_buf)
                                                        {
                                                            emit_chunk_batch(
                                                                app,
                                                                session_id,
                                                                worktree_id,
                                                                &run_id,
                                                                content,
                                                            );
                                                        }
                                                        chat_buf.clear();
                                                    }
                                                    if let Some(ref mon_id) = monitor_target {
                                                        let line = trimmed.trim();
                                                        if !line.is_empty() {
                                                            // Monitor events must not overtake
                                                            // buffered text.
                                                            flush_pending_chunks(
                                                                app,
                                                                session_id,
                                                                worktree_id,
                                                                &run_id,
                                                                &mut chunk_coalescer,
                                                            );
                                                            let evt = ToolEventEvent {
                                                                session_id: session_id.to_string(),
                                                                worktree_id: worktree_id
                                                                    .to_string(),
                                                                tool_use_id: mon_id.clone(),
                                                                kind: "monitor_event".to_string(),
                                                                payload: serde_json::json!({
                                                                    "type": "text",
                                                                    "text": line,
                                                                }),
                                                                ts_ms: now_ms,
                                                            };
                                                            if let Err(e) = app
                                                                .emit_all("chat:tool_event", &evt)
                                                            {
                                                                log::error!(
                                                                    "Failed to emit tool_event (assistant-line): {e}"
                                                                );
                                                            }
                                                        }
                                                    }
                                                } else {
                                                    chat_buf.push_str(raw_line);
                                                }
                                            }
                                            if !chat_buf.is_empty() {
                                                full_content.push_str(&chat_buf);
                                                content_blocks.push(ContentBlock::Text {
                                                    text: chat_buf.clone(),
                                                });
                                                if let Some(content) =
                                                    chunk_coalescer.push(&chat_buf)
                                                {
                                                    emit_chunk_batch(
                                                        app,
                                                        session_id,
                                                        worktree_id,
                                                        &run_id,
                                                        content,
                                                    );
                                                }
                                            }
                                            continue;
                                        }
                                    }
                                    "tool_use" => {
                                        // Tool events must not overtake buffered text.
                                        flush_pending_chunks(
                                            app,
                                            session_id,
                                            worktree_id,
                                            &run_id,
                                            &mut chunk_coalescer,
                                        );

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

                                        if seen_tool_use_ids.contains(&id) {
                                            continue;
                                        }
                                        seen_tool_use_ids.insert(id.clone());

                                        tool_calls.push(ToolCall {
                                            id: id.clone(),
                                            name: name.clone(),
                                            input: input.clone(),
                                            output: None,
                                            parent_tool_use_id: current_parent_tool_use_id.clone(),
                                        });

                                        content_blocks.push(ContentBlock::ToolUse {
                                            tool_call_id: id.clone(),
                                        });

                                        // Emit tool_use event
                                        let event = ToolUseEvent {
                                            session_id: session_id.to_string(),
                                            worktree_id: worktree_id.to_string(),
                                            id: id.clone(),
                                            name: name.clone(),
                                            input: input.clone(),
                                            parent_tool_use_id: current_parent_tool_use_id.clone(),
                                        };
                                        if let Err(e) = app.emit_all("chat:tool_use", &event) {
                                            log::error!("Failed to emit tool_use: {e}");
                                        }

                                        // Track armed Monitors so we don't close the
                                        // stream on the first "result" message.
                                        if name == "Monitor" {
                                            let timeout_ms = input
                                                .get("timeout_ms")
                                                .and_then(|v| v.as_u64())
                                                .unwrap_or(60_000);
                                            armed_monitors.insert(
                                                id.clone(),
                                                MonitorArm {
                                                    armed_at: Instant::now(),
                                                    timeout_ms,
                                                    initial_turn_finished: false,
                                                    task_id: None,
                                                },
                                            );
                                            let now_ms = std::time::SystemTime::now()
                                                .duration_since(std::time::UNIX_EPOCH)
                                                .map(|d| d.as_millis() as u64)
                                                .unwrap_or(0);
                                            let event = ToolEventEvent {
                                                session_id: session_id.to_string(),
                                                worktree_id: worktree_id.to_string(),
                                                tool_use_id: id.clone(),
                                                kind: "monitor_status".to_string(),
                                                payload: serde_json::json!({
                                                    "status": "armed",
                                                    "input": input,
                                                }),
                                                ts_ms: now_ms,
                                            };
                                            if let Err(e) = app.emit_all("chat:tool_event", &event)
                                            {
                                                log::error!(
                                                    "Failed to emit tool_event (armed): {e}"
                                                );
                                            }
                                        }

                                        // Register ScheduleWakeup so the stored prompt
                                        // fires back into this session after delaySeconds.
                                        if name == "ScheduleWakeup" {
                                            if let Err(e) =
                                                super::schedules::schedule_from_tool_input(
                                                    app,
                                                    session_id,
                                                    worktree_id,
                                                    &id,
                                                    &input,
                                                )
                                            {
                                                log::error!(
                                                    "ScheduleWakeup schedule failed (session={session_id}): {e}"
                                                );
                                            }
                                        }

                                        // Emit tool_block event
                                        let block_event = ToolBlockEvent {
                                            session_id: session_id.to_string(),
                                            worktree_id: worktree_id.to_string(),
                                            tool_call_id: id.clone(),
                                        };
                                        if let Err(e) =
                                            app.emit_all("chat:tool_block", &block_event)
                                        {
                                            log::error!("Failed to emit tool_block: {e}");
                                        }

                                        // Blocking tools end the turn here: kill the CLI and
                                        // hand the call to the UI. This is the only place that
                                        // may do it — see `is_blocking_tool`.
                                        if kill_on_blocking_tool && is_blocking_tool(&name) {
                                            log::trace!(
                                                "Detected blocking tool {name}, ending the turn"
                                            );

                                            // The permission answer ends the turn in the CLI
                                            // (deny + interrupt): it closes the call in its
                                            // transcript and exits. Give it time to do so.
                                            let exit_deadline =
                                                Instant::now() + DIALOG_EXIT_TIMEOUT;
                                            while is_process_alive(pid)
                                                && Instant::now() < exit_deadline
                                            {
                                                std::thread::sleep(Duration::from_millis(50));
                                            }

                                            // A CLI that goes on (no dialog harness, or no
                                            // `interrupt`) is killed. Let it write the call to
                                            // its transcript first, or `--resume` loses the
                                            // question (#57).
                                            if !claude_session_id.is_empty()
                                                && is_process_alive(pid)
                                                && !wait_for_transcript_entry(
                                                    &claude_config_dirs(
                                                        custom_profile_name,
                                                        claude_config_dir,
                                                    ),
                                                    &claude_session_id,
                                                    &id,
                                                    TRANSCRIPT_FLUSH_TIMEOUT,
                                                )
                                            {
                                                log::warn!(
                                                    "Claude transcript {claude_session_id} lacks {name} {id} after {TRANSCRIPT_FLUSH_TIMEOUT:?}; killing anyway"
                                                );
                                            }

                                            if is_process_alive(pid) {
                                                kill_detached_cli(pid);
                                            }
                                            // Emit done event so frontend knows streaming is complete
                                            let done_event = DoneEvent {
                                                session_id: session_id.to_string(),
                                                worktree_id: worktree_id.to_string(),
                                                waiting_for_plan: false,
                                            };
                                            if let Err(e) = app.emit_all("chat:done", &done_event) {
                                                log::error!("Failed to emit done event: {e}");
                                            }

                                            // Return partial response (blocking tool is already in tool_calls)
                                            return Ok(ClaudeResponse {
                                                content: full_content,
                                                session_id: claude_session_id,
                                                tool_calls,
                                                content_blocks,
                                                cancelled: false,
                                                usage: None, // No usage for partial responses
                                                limit_hit,
                                                run_error: error_state.run_error,
                                            });
                                        }
                                    }
                                    "thinking" => {
                                        if let Some(thinking) =
                                            block.get("thinking").and_then(|v| v.as_str())
                                        {
                                            // Thinking events must not overtake buffered text.
                                            flush_pending_chunks(
                                                app,
                                                session_id,
                                                worktree_id,
                                                &run_id,
                                                &mut chunk_coalescer,
                                            );
                                            content_blocks.push(ContentBlock::Thinking {
                                                thinking: thinking.to_string(),
                                            });

                                            let event = ThinkingEvent {
                                                session_id: session_id.to_string(),
                                                worktree_id: worktree_id.to_string(),
                                                content: thinking.to_string(),
                                            };
                                            if let Err(e) = app.emit_all("chat:thinking", &event) {
                                                log::error!("Failed to emit thinking: {e}");
                                            }
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                }
                "user" if is_dialog_end_turn_result(&msg) => {}
                "user" => {
                    // User messages contain tool results
                    if let Some(message) = msg.get("message") {
                        if let Some(blocks) = message.get("content").and_then(|c| c.as_array()) {
                            for block in blocks {
                                let block_type =
                                    block.get("type").and_then(|v| v.as_str()).unwrap_or("");

                                // While Monitors are armed, forward *any* non-tool_result
                                // user-block as a live monitor_event. Monitor notifications
                                // may arrive as plain text blocks, system-reminder blocks,
                                // or other shapes without an explicit tool_use_id reference
                                // — so we broadcast to whichever Monitor(s) are armed.
                                if !armed_monitors.is_empty() && block_type != "tool_result" {
                                    let referenced_id = block
                                        .get("tool_use_id")
                                        .and_then(|v| v.as_str())
                                        .filter(|s| armed_monitors.contains_key(*s))
                                        .map(|s| s.to_string());
                                    let targets: Vec<String> = match referenced_id {
                                        Some(id) => vec![id],
                                        None => armed_monitors.keys().cloned().collect(),
                                    };
                                    let now_ms = std::time::SystemTime::now()
                                        .duration_since(std::time::UNIX_EPOCH)
                                        .map(|d| d.as_millis() as u64)
                                        .unwrap_or(0);
                                    for target in targets {
                                        let evt = ToolEventEvent {
                                            session_id: session_id.to_string(),
                                            worktree_id: worktree_id.to_string(),
                                            tool_use_id: target,
                                            kind: "monitor_event".to_string(),
                                            payload: block.clone(),
                                            ts_ms: now_ms,
                                        };
                                        if let Err(e) = app.emit_all("chat:tool_event", &evt) {
                                            log::error!(
                                                "Failed to emit tool_event (user-block): {e}"
                                            );
                                        }
                                    }
                                    // Drop out of block loop — don't fall through to
                                    // tool_result handler (wrong branch) or let this
                                    // leak as chat content elsewhere.
                                    continue;
                                }

                                if block_type == "tool_result" {
                                    let tool_id = block
                                        .get("tool_use_id")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("");
                                    // For armed Monitors, *also* forward tool_result
                                    // content as a live monitor_event so each delivery
                                    // surfaces immediately — Monitor may emit many
                                    // tool_results (one per notification) before the
                                    // tool truly ends. We do NOT disarm here; disarm
                                    // is driven by timeout_ms / cancel / process death.
                                    if armed_monitors.contains_key(tool_id) {
                                        let now_ms = std::time::SystemTime::now()
                                            .duration_since(std::time::UNIX_EPOCH)
                                            .map(|d| d.as_millis() as u64)
                                            .unwrap_or(0);
                                        let evt = ToolEventEvent {
                                            session_id: session_id.to_string(),
                                            worktree_id: worktree_id.to_string(),
                                            tool_use_id: tool_id.to_string(),
                                            kind: "monitor_event".to_string(),
                                            payload: block.clone(),
                                            ts_ms: now_ms,
                                        };
                                        if let Err(e) = app.emit_all("chat:tool_event", &evt) {
                                            log::error!(
                                                "Failed to emit tool_event (tool_result): {e}"
                                            );
                                        }
                                        // Skip regular tool_result emit for armed
                                        // Monitors — the event log already shows it;
                                        // mirroring to .output would render it twice.
                                        continue;
                                    }
                                    // Content can be a string OR an array of content blocks
                                    // (Task/Agent subagent reports use the array shape).
                                    let output = block
                                        .get("content")
                                        .map(tool_result_content_to_string)
                                        .unwrap_or_default();

                                    // Update matching tool call's output
                                    if let Some(tc) =
                                        tool_calls.iter_mut().find(|t| t.id == tool_id)
                                    {
                                        tc.output = Some(output.clone());
                                    }

                                    // Emit tool_result event
                                    let event = ToolResultEvent {
                                        session_id: session_id.to_string(),
                                        worktree_id: worktree_id.to_string(),
                                        tool_use_id: tool_id.to_string(),
                                        output,
                                    };
                                    if let Err(e) = app.emit_all("chat:tool_result", &event) {
                                        log::error!("Failed to emit tool_result: {e}");
                                    }
                                }
                            }
                        }
                    }
                }
                "result" if is_stale_task_result(&msg) => {}
                "result" => {
                    // Final result - Claude CLI completed
                    if full_content.is_empty() {
                        if let Some(result) = msg.get("result").and_then(|v| v.as_str()) {
                            full_content = result.to_string();
                        }
                    }

                    // Extract token usage data
                    if let Some(usage_obj) = msg.get("usage") {
                        usage = Some(UsageData {
                            input_tokens: usage_obj
                                .get("input_tokens")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0),
                            output_tokens: usage_obj
                                .get("output_tokens")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0),
                            cache_read_input_tokens: usage_obj
                                .get("cache_read_input_tokens")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0),
                            cache_creation_input_tokens: usage_obj
                                .get("cache_creation_input_tokens")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0),
                        });
                        log::trace!(
                            "Token usage: input={}, output={}, cache_read={}, cache_create={}",
                            usage.as_ref().map(|u| u.input_tokens).unwrap_or(0),
                            usage.as_ref().map(|u| u.output_tokens).unwrap_or(0),
                            usage
                                .as_ref()
                                .map(|u| u.cache_read_input_tokens)
                                .unwrap_or(0),
                            usage
                                .as_ref()
                                .map(|u| u.cache_creation_input_tokens)
                                .unwrap_or(0),
                        );
                    }

                    // Check for permission denials and emit event
                    if let Some(denials) = msg.get("permission_denials").and_then(|v| v.as_array())
                    {
                        if !denials.is_empty() {
                            let denial_events: Vec<PermissionDenial> = denials
                                .iter()
                                .filter_map(|d| {
                                    let tool_name = d.get("tool_name")?.as_str()?;
                                    let tool_input = d.get("tool_input")?;

                                    // Skip plan file cleanup denials (benign Claude housekeeping)
                                    if tool_name == "Bash" {
                                        if let Some(cmd) =
                                            tool_input.get("command").and_then(|c| c.as_str())
                                        {
                                            if cmd.contains(".claude/plans/")
                                                && cmd.starts_with("rm ")
                                            {
                                                log::trace!(
                                                    "Ignoring plan cleanup denial: {}",
                                                    cmd
                                                );
                                                return None;
                                            }
                                        }
                                    }

                                    Some(PermissionDenial {
                                        tool_name: tool_name.to_string(),
                                        tool_use_id: d.get("tool_use_id")?.as_str()?.to_string(),
                                        tool_input: tool_input.clone(),
                                        rpc_id: None,
                                    })
                                })
                                .collect();

                            if !denial_events.is_empty() {
                                log::trace!(
                                    "Emitting permission_denied event with {} denials",
                                    denial_events.len()
                                );
                                let event = PermissionDeniedEvent {
                                    session_id: session_id.to_string(),
                                    worktree_id: worktree_id.to_string(),
                                    denials: denial_events,
                                };
                                if let Err(e) = app.emit_all("chat:permission_denied", &event) {
                                    log::error!("Failed to emit permission_denied: {e}");
                                }
                            }
                        }
                    }

                    saw_final_result = true;
                    // For each armed Monitor, flip initial_turn_finished so
                    // subsequent assistant text is routed to that Monitor's
                    // event log (per-notification wake-up turns).
                    for arm in armed_monitors.values_mut() {
                        arm.initial_turn_finished = true;
                    }
                    if armed_monitors.is_empty() {
                        completed = true;
                        log::trace!("Received result message - Claude CLI completed");
                    } else {
                        log::trace!(
                            "Received result message but {} Monitor(s) still armed; keeping stream open",
                            armed_monitors.len()
                        );
                    }
                }
                "system" => {
                    let subtype = msg.get("subtype").and_then(|v| v.as_str()).unwrap_or("");

                    // Monitor lifecycle events from Claude CLI:
                    //   task_started      → arms confirmed, carries task_id
                    //   task_updated      → status patch (queued/running/completed)
                    //   task_notification → per-notification summary / end-of-stream
                    if matches!(
                        subtype,
                        "task_started" | "task_updated" | "task_notification"
                    ) {
                        // task_started / task_notification carry tool_use_id directly;
                        // task_updated carries task_id only, so map via task_id.
                        let direct_tool_id = msg
                            .get("tool_use_id")
                            .and_then(|v| v.as_str())
                            .filter(|s| armed_monitors.contains_key(*s))
                            .map(|s| s.to_string());
                        let via_task_id =
                            msg.get("task_id").and_then(|v| v.as_str()).and_then(|tid| {
                                armed_monitors
                                    .iter()
                                    .find(|(_, a)| a.task_id.as_deref() == Some(tid))
                                    .map(|(id, _)| id.clone())
                            });
                        let target_tool_id = direct_tool_id.or(via_task_id);

                        if let Some(tool_id) = target_tool_id {
                            // Record task_id on the first task_started.
                            if subtype == "task_started" {
                                if let Some(tid) = msg.get("task_id").and_then(|v| v.as_str()) {
                                    if let Some(arm) = armed_monitors.get_mut(&tool_id) {
                                        arm.task_id = Some(tid.to_string());
                                    }
                                }
                            }

                            let now_ms = std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);

                            let status_val =
                                msg.get("status").and_then(|v| v.as_str()).or_else(|| {
                                    msg.get("patch")
                                        .and_then(|p| p.get("status"))
                                        .and_then(|v| v.as_str())
                                });
                            let is_final = subtype == "task_notification"
                                && matches!(
                                    status_val,
                                    Some("completed") | Some("error") | Some("timeout")
                                );

                            let kind = if is_final {
                                "monitor_done"
                            } else if subtype == "task_started" {
                                "monitor_status"
                            } else {
                                "monitor_event"
                            };

                            let evt = ToolEventEvent {
                                session_id: session_id.to_string(),
                                worktree_id: worktree_id.to_string(),
                                tool_use_id: tool_id.clone(),
                                kind: kind.to_string(),
                                payload: msg.clone(),
                                ts_ms: now_ms,
                            };
                            if let Err(e) = app.emit_all("chat:tool_event", &evt) {
                                log::error!("Failed to emit tool_event (system): {e}");
                            }

                            if is_final {
                                armed_monitors.remove(&tool_id);
                                if saw_final_result && armed_monitors.is_empty() {
                                    completed = true;
                                }
                            }
                        }
                        // Fall through to skip the compact_boundary branch.
                    } else if subtype == "compact_boundary" {
                        log::trace!("Detected compact_boundary system message");

                        // Signal UI that compaction is in progress
                        let compacting_event = CompactingEvent {
                            session_id: session_id.to_string(),
                            worktree_id: worktree_id.to_string(),
                        };
                        if let Err(e) = app.emit_all("chat:compacting", &compacting_event) {
                            log::error!("Failed to emit compacting: {e}");
                        }

                        // Emit compacted event with metadata if available
                        if let Some(metadata) = compact_metadata_from_system_message(&msg) {
                            let compacted_event = CompactedEvent {
                                session_id: session_id.to_string(),
                                worktree_id: worktree_id.to_string(),
                                metadata,
                            };
                            if let Err(e) = app.emit_all("chat:compacted", &compacted_event) {
                                log::error!("Failed to emit compacted: {e}");
                            }
                        }
                    }
                }
                _ => {
                    // Unknown msg_type. Only forward if it explicitly references an
                    // armed Monitor by tool_use_id — avoids flooding the UI with
                    // unrelated partial-message / stream_event deltas.
                    if !armed_monitors.is_empty() {
                        let referenced_id = msg
                            .get("tool_use_id")
                            .and_then(|v| v.as_str())
                            .or_else(|| {
                                msg.get("message")
                                    .and_then(|m| m.get("tool_use_id"))
                                    .and_then(|v| v.as_str())
                            })
                            .filter(|s| armed_monitors.contains_key(*s))
                            .map(|s| s.to_string());
                        if let Some(target) = referenced_id {
                            let now_ms = std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            let evt = ToolEventEvent {
                                session_id: session_id.to_string(),
                                worktree_id: worktree_id.to_string(),
                                tool_use_id: target,
                                kind: "monitor_event".to_string(),
                                payload: msg.clone(),
                                ts_ms: now_ms,
                            };
                            if let Err(e) = app.emit_all("chat:tool_event", &evt) {
                                log::error!("Failed to emit tool_event (unknown): {e}");
                            }
                        } else {
                            log::trace!(
                                "Unknown msg_type '{msg_type}' while Monitors armed (no id ref)"
                            );
                        }
                    }
                }
            }
        }

        // Batch drained — flush buffered text before the monitor sweep,
        // completion checks, and sleep so text is not held while idle.
        flush_pending_chunks(app, session_id, worktree_id, &run_id, &mut chunk_coalescer);

        // Disarm Monitors whose declared timeout (+5s grace) has elapsed.
        if !armed_monitors.is_empty() {
            let now = Instant::now();
            let expired: Vec<String> = armed_monitors
                .iter()
                .filter(|(_, arm)| {
                    now.saturating_duration_since(arm.armed_at)
                        > Duration::from_millis(arm.timeout_ms.saturating_add(5_000))
                })
                .map(|(id, _)| id.clone())
                .collect();
            for id in expired {
                armed_monitors.remove(&id);
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                let evt = ToolEventEvent {
                    session_id: session_id.to_string(),
                    worktree_id: worktree_id.to_string(),
                    tool_use_id: id,
                    kind: "monitor_done".to_string(),
                    payload: serde_json::json!({ "status": "timeout" }),
                    ts_ms: now_ms,
                };
                if let Err(e) = app.emit_all("chat:tool_event", &evt) {
                    log::error!("Failed to emit tool_event (timeout): {e}");
                }
            }
            if saw_final_result && armed_monitors.is_empty() {
                completed = true;
            }
        }

        // Check if completed
        if completed {
            break;
        }

        // Check if externally cancelled (process removed from registry by cancel_process)
        // This allows the tailer to exit quickly when user cancels, instead of waiting
        // for the dead_process_timeout
        if !super::registry::is_process_registered(session_id, pid) {
            log::trace!("Session {session_id} cancelled externally, stopping tail");
            user_cancelled = true;
            cancelled = true;
            break;
        }

        // Timeout logic depends on whether we've received Claude output yet
        let process_alive = is_process_alive(pid);

        if received_claude_output {
            // After receiving output, use shorter timeout for detecting dead process
            if !process_alive && last_output_time.elapsed() > dead_process_timeout {
                log::trace!(
                    "Process {pid} is no longer running and no new output after receiving content"
                );
                cancelled = true;
                break;
            }
        } else {
            // During startup, wait longer but check for complete failure
            let elapsed = started_at.elapsed();

            // Early exit if process died during startup (5s grace for slow spawning)
            if !process_alive && elapsed > Duration::from_secs(5) {
                log::warn!(
                    "Process {pid} died during startup after {:.1}s with no Claude output",
                    elapsed.as_secs_f64()
                );
                cancelled = true;
                startup_failed = true;
                break;
            }

            if elapsed > startup_timeout {
                log::warn!(
                    "Startup timeout ({:?}) exceeded waiting for Claude output, process_alive: {process_alive}",
                    startup_timeout
                );
                cancelled = true;
                startup_failed = true;
                break;
            }

            // Log progress every 10 seconds during startup (only log once per 10-second mark)
            // Use subsec_millis to only log in the first 100ms of each 10-second window
            let secs = elapsed.as_secs();
            if secs > 0 && secs % 10 == 0 && elapsed.subsec_millis() < 100 {
                log::trace!(
                    "Waiting for Claude output... {secs}s elapsed, process_alive: {process_alive}"
                );
            }
        }

        // Adaptive sleep: poll fast (5ms) while data flows to reduce
        // per-event latency, 50ms when briefly idle, and back off to 250ms
        // after a sustained quiet period (e.g. long thinking phases).
        std::thread::sleep(next_poll_interval(had_data, last_output_time.elapsed()));
    }

    // A held synthetic error the run never answered with a result (stream
    // cut off) stays visible as text.
    if let Some(text) = error_state.finish() {
        full_content.push_str(&text);
        content_blocks.push(ContentBlock::Text { text: text.clone() });
        if let Some(content) = chunk_coalescer.push(&text) {
            emit_chunk_batch(app, session_id, worktree_id, &run_id, content);
        }
    }

    // Flush any text still buffered when the loop exited before the
    // terminal events below (defensive: every break follows a batch flush).
    flush_pending_chunks(app, session_id, worktree_id, &run_id, &mut chunk_coalescer);

    // Drain any still-armed Monitors (process died / user cancel / completed)
    // so the UI flips their status pill away from "armed".
    if !armed_monitors.is_empty() {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let final_kind = if user_cancelled || cancelled {
            "error"
        } else {
            "done"
        };
        for (id, _) in armed_monitors.drain() {
            let evt = ToolEventEvent {
                session_id: session_id.to_string(),
                worktree_id: worktree_id.to_string(),
                tool_use_id: id,
                kind: "monitor_done".to_string(),
                payload: serde_json::json!({ "status": final_kind }),
                ts_ms: now_ms,
            };
            if let Err(e) = app.emit_all("chat:tool_event", &evt) {
                log::error!("Failed to emit tool_event (drain): {e}");
            }
        }
    }

    // Surface CLI errors when process failed with no meaningful output
    if cancelled || (full_content.is_empty() && !received_claude_output) {
        // Drain any remaining buffered content from the output file
        if let Ok(remaining) = tailer.poll() {
            for line in remaining {
                let trimmed = line.trim();
                if !trimmed.is_empty()
                    && !trimmed.contains("\"_run_meta\"")
                    && serde_json::from_str::<serde_json::Value>(trimmed).is_err()
                {
                    error_lines.push(trimmed.to_string());
                }
            }
        }
        let drained = tailer.drain_buffer();
        if !drained.trim().is_empty() {
            error_lines.push(drained.trim().to_string());
        }
    }

    if let Some(error) =
        startup_failure_message(startup_failed, user_cancelled, &full_content, &error_lines)
    {
        // A startup timeout can leave a live process behind. End the complete
        // process group before returning the terminal error to the caller.
        if is_process_alive(pid) {
            terminate_failed_startup(pid);
        }
        log::warn!("Claude CLI startup failed for session {session_id}: {error}");
        let _ = app.emit_all(
            "chat:error",
            &ErrorEvent {
                session_id: session_id.to_string(),
                worktree_id: worktree_id.to_string(),
                error: error.clone(),
            },
        );
        return Err(error);
    }

    let cli_error = cli_error_message(&full_content, &error_lines);
    if let Some(error) = &cli_error {
        log::warn!("CLI error output for session {session_id}: {error}");
        error_state.run_error = Some(RunError {
            kind: RunErrorKind::ApiError,
            message: error.clone(),
            retry_message: None,
        });
        let _ = app.emit_all(
            "chat:error",
            &ErrorEvent {
                session_id: session_id.to_string(),
                worktree_id: worktree_id.to_string(),
                error: error.clone(),
            },
        );
    }

    // Emit done event unless the user explicitly cancelled (cancel_process
    // already emitted chat:cancelled in that case, avoid double event).
    // When the process died naturally (not user cancel) but produced content,
    // we still emit chat:done so the frontend properly transitions from
    // streaming to persisted state (#209).
    // Skip it after chat:error: the error handler already ends the turn, and
    // chat:done would clear the error banner, so the send fails silently.
    if !user_cancelled && cli_error.is_none() {
        let done_event = DoneEvent {
            session_id: session_id.to_string(),
            worktree_id: worktree_id.to_string(),
            waiting_for_plan: false,
        };
        if let Err(e) = app.emit_all("chat:done", &done_event) {
            log::error!("Failed to emit done event: {e}");
        }
    }

    log::trace!(
        "Tailing complete: {} chars, {} tool calls, cancelled: {cancelled}",
        full_content.len(),
        tool_calls.len()
    );

    Ok(ClaudeResponse {
        content: full_content,
        session_id: claude_session_id,
        tool_calls,
        content_blocks,
        cancelled,
        usage,
        limit_hit,
        run_error: error_state.run_error,
    })
}

/// Detect Claude's "You've hit your session limit" stop on a top-level
/// stream-json line. Claude marks the synthetic assistant message with
/// `api_error: "usage_limit_reached"` (`error: "rate_limit"`) and the final
/// result with `is_error: true` + `api_error_status: 429`. Subagent lines
/// (`parent_tool_use_id` set) are ignored: the main turn decides.
pub fn limit_hit_from_line(msg: &serde_json::Value) -> Option<LimitHit> {
    if msg.get("parent_tool_use_id").is_some_and(|v| !v.is_null()) {
        return None;
    }
    let hit = match msg.get("type").and_then(|v| v.as_str()) {
        Some("assistant") => {
            msg.get("api_error").and_then(|v| v.as_str()) == Some("usage_limit_reached")
                || msg.get("error").and_then(|v| v.as_str()) == Some("rate_limit")
        }
        Some("result") => {
            msg.get("is_error").and_then(|v| v.as_bool()) == Some(true)
                && msg.get("api_error_status").and_then(|v| v.as_u64()) == Some(429)
        }
        _ => false,
    };
    if !hit {
        return None;
    }
    let resets_at = msg
        .get("api_error_params")
        .and_then(|p| p.get("rate_limit_info"))
        .and_then(|i| i.get("resetsAt"))
        .and_then(|v| v.as_u64());
    Some(LimitHit { resets_at })
}

/// Detect a Claude run that ended with an error: a `result` line with
/// `is_error: true` that is not the usage limit (429, see
/// `limit_hit_from_line`). Examples: "API Error: 500 …", "API Error: Can't
/// reach the API server", "Failed to authenticate: OAuth session expired".
pub fn run_error_from_line(msg: &serde_json::Value) -> Option<RunError> {
    if msg.get("type").and_then(|v| v.as_str()) != Some("result")
        || msg.get("is_error").and_then(|v| v.as_bool()) != Some(true)
        || msg.get("api_error_status").and_then(|v| v.as_u64()) == Some(429)
        // The turn ended at a question or plan (`DialogOutcome::EndTurn`).
        || msg.get("terminal_reason").and_then(|v| v.as_str()) == Some("aborted_tools")
    {
        return None;
    }
    let message = msg
        .get("result")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            msg.get("errors").and_then(|v| v.as_array()).map(|errors| {
                errors
                    .iter()
                    .filter_map(|e| e.as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
        })
        .unwrap_or_default();
    Some(RunError {
        kind: RunErrorKind::ApiError,
        message,
        retry_message: None,
    })
}

/// Claude's error code on a synthetic API-error message: a top-level
/// assistant line with `model: "<synthetic>"` and a top-level `error`
/// (`authentication_failed`, `billing_error`, `invalid_request`,
/// `server_error`, `unknown`, …). The usage limit (`rate_limit`) is left
/// out: its text stays in the reply next to the limit banner.
fn synthetic_api_error(msg: &serde_json::Value) -> Option<&str> {
    let model = msg
        .get("message")
        .and_then(|m| m.get("model"))
        .and_then(|v| v.as_str());
    if model != Some("<synthetic>") {
        return None;
    }
    msg.get("error")
        .and_then(|v| v.as_str())
        .filter(|code| *code != "rate_limit")
}

/// What a caller does with one stream-json line (see [`ClaudeRunErrorState`]).
#[derive(Debug, Default, PartialEq)]
pub struct Observed {
    /// The line is a synthetic error message: do not render it yet
    pub hold: bool,
    /// Held error text the run went on past: render it before this line
    pub release: Option<String>,
}

/// A Claude run's error state, folded line by line (#112).
///
/// Claude reports an API error as a synthetic assistant message, then (if
/// it gives up) an error `result`. The message is held back from the reply:
/// when the run goes on it was transient and its text is released in place;
/// when the result reports the error, the run ends with it and the text
/// shows in the error banner, not as a reply.
#[derive(Debug, Default)]
pub struct ClaudeRunErrorState {
    pub run_error: Option<RunError>,
    /// Code and text of the held synthetic error message
    held: Option<(String, String)>,
}

impl ClaudeRunErrorState {
    pub fn observe(&mut self, msg: &serde_json::Value) -> Observed {
        let mut observed = Observed::default();
        let top_level_assistant = msg.get("type").and_then(|v| v.as_str()) == Some("assistant")
            && !msg.get("parent_tool_use_id").is_some_and(|v| !v.is_null());
        if top_level_assistant {
            observed.release = self.held.take().map(|(_, text)| text);
            if let Some(code) = synthetic_api_error(msg) {
                let text = assistant_text(msg);
                self.held = Some((code.to_string(), text));
                observed.hold = true;
            }
        }
        if let Some(mut error) = run_error_from_line(msg) {
            if self.held.as_ref().map(|(code, _)| code.as_str()) == Some("authentication_failed") {
                error.kind = RunErrorKind::AuthFailed;
            }
            self.run_error = Some(error);
        }
        observed
    }

    /// Held text to render at the end: only when the run did not end with
    /// an error (a stream cut off before its result).
    pub fn finish(&mut self) -> Option<String> {
        let held = self.take_held();
        held.filter(|_| self.run_error.is_none())
    }

    /// Held text, whatever the outcome.
    pub fn take_held(&mut self) -> Option<String> {
        self.held.take().map(|(_, text)| text)
    }
}

fn assistant_text(msg: &serde_json::Value) -> String {
    msg.get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_array())
        .map(|blocks| {
            blocks
                .iter()
                .filter(|b| b.get("type").and_then(|v| v.as_str()) == Some("text"))
                .filter_map(|b| b.get("text").and_then(|v| v.as_str()))
                .collect::<String>()
        })
        .unwrap_or_default()
}

/// Merge a newly seen limit signal into the run's state, keeping a known
/// reset time when a later line (the result) has none.
pub fn merge_limit_hit(current: &mut Option<LimitHit>, msg: &serde_json::Value) {
    if let Some(hit) = limit_hit_from_line(msg) {
        let resets_at = hit
            .resets_at
            .or_else(|| current.as_ref().and_then(|c| c.resets_at));
        *current = Some(LimitHit { resets_at });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args_for_account(claude_config_dir: Option<&str>) -> (Vec<String>, Vec<(String, String)>) {
        let temp = tempfile::tempdir().unwrap();
        let app =
            crate::runtime::RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        build_claude_args(
            &app,
            "session-1",
            "worktree-1",
            None,
            Some("sid-new"),
            false,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            false,
            None,
            claude_config_dir,
            false,
        )
    }

    #[test]
    fn chat_env_sets_claude_config_dir_only_for_a_non_root_account() {
        let account = tempfile::tempdir().unwrap();
        fs_skills(account.path());
        let dir = account.path().to_string_lossy().to_string();

        let (args, env) = args_for_account(Some(&dir));
        let config_dirs: Vec<_> = env
            .iter()
            .filter(|(key, _)| key == "CLAUDE_CONFIG_DIR")
            .collect();
        assert_eq!(config_dirs.len(), 1);
        assert_eq!(config_dirs[0].1, dir);
        let skills = account.path().join("skills").to_string_lossy().to_string();
        assert!(
            args.windows(2)
                .any(|w| w[0] == "--add-dir" && w[1] == skills),
            "skills come from the account folder"
        );

        let (_, root_env) = args_for_account(None);
        assert!(
            root_env.iter().all(|(key, _)| key != "CLAUDE_CONFIG_DIR"),
            "the root install keeps Jean's env untouched"
        );
    }

    fn fs_skills(dir: &std::path::Path) {
        std::fs::create_dir_all(dir.join("skills")).unwrap();
    }

    fn write_transcript(config: &std::path::Path, sid: &str, body: &str) -> std::path::PathBuf {
        let project = config.join("projects").join("-tmp-project");
        std::fs::create_dir_all(&project).unwrap();
        let file = project.join(format!("{sid}.jsonl"));
        std::fs::write(&file, body).unwrap();
        file
    }

    fn set_mtime(path: &std::path::Path, secs_ago: u64) {
        let time = std::time::SystemTime::now() - std::time::Duration::from_secs(secs_ago);
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(time)
            .unwrap();
    }

    #[test]
    fn transcript_sync_copies_a_missing_transcript_with_its_subagents() {
        let root = tempfile::tempdir().unwrap();
        let active = tempfile::tempdir().unwrap();
        let source = write_transcript(root.path(), "sid-1", "root history\n");
        let subagents = source.parent().unwrap().join("sid-1").join("subagents");
        std::fs::create_dir_all(&subagents).unwrap();
        std::fs::write(subagents.join("agent-a.jsonl"), "sub\n").unwrap();

        let sync = sync_transcript_to_account(
            "sid-1",
            active.path(),
            &[root.path().to_path_buf(), active.path().to_path_buf()],
        );

        assert_eq!(sync, TranscriptSync::Copied);
        let copied = active.path().join("projects/-tmp-project/sid-1.jsonl");
        assert_eq!(std::fs::read_to_string(&copied).unwrap(), "root history\n");
        assert_eq!(
            std::fs::read_to_string(
                active
                    .path()
                    .join("projects/-tmp-project/sid-1/subagents/agent-a.jsonl")
            )
            .unwrap(),
            "sub\n"
        );
        // The source is never moved or deleted.
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "root history\n");
        assert!(claude_transcript_exists(
            "sid-1",
            None,
            Some(&active.path().to_string_lossy())
        ));
        // A second send finds the copy current.
        assert_eq!(
            sync_transcript_to_account("sid-1", active.path(), &[root.path().to_path_buf()]),
            TranscriptSync::Present
        );
    }

    #[test]
    fn transcript_sync_replaces_an_older_copy_and_keeps_a_newer_one() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let in_a = write_transcript(a.path(), "sid-2", "a: turns 1-3\n");
        let in_b = write_transcript(b.path(), "sid-2", "b: turn 1\n");
        set_mtime(&in_b, 600);
        set_mtime(&in_a, 60);

        assert_eq!(
            sync_transcript_to_account("sid-2", b.path(), &[a.path().to_path_buf()]),
            TranscriptSync::Copied
        );
        assert_eq!(std::fs::read_to_string(&in_b).unwrap(), "a: turns 1-3\n");

        // Now B is the newer one: switching back to B again copies nothing.
        std::fs::write(&in_b, "b: turns 1-4\n").unwrap();
        set_mtime(&in_a, 600);
        assert_eq!(
            sync_transcript_to_account("sid-2", b.path(), &[a.path().to_path_buf()]),
            TranscriptSync::Present
        );
        assert_eq!(std::fs::read_to_string(&in_b).unwrap(), "b: turns 1-4\n");
        assert_eq!(std::fs::read_to_string(&in_a).unwrap(), "a: turns 1-3\n");
    }

    #[test]
    fn transcript_sync_overwrites_the_target_copy_in_its_own_slug() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let in_a = write_transcript(a.path(), "sid-3", "new\n");
        let moved = b.path().join("projects/-tmp-moved");
        std::fs::create_dir_all(&moved).unwrap();
        std::fs::write(moved.join("sid-3.jsonl"), "old\n").unwrap();
        set_mtime(&moved.join("sid-3.jsonl"), 600);
        set_mtime(&in_a, 1);

        assert_eq!(
            sync_transcript_to_account("sid-3", b.path(), &[a.path().to_path_buf()]),
            TranscriptSync::Copied
        );
        assert_eq!(
            std::fs::read_to_string(moved.join("sid-3.jsonl")).unwrap(),
            "new\n"
        );
        // One copy only, or `--resume` reports "No conversation found".
        assert_eq!(
            claude_transcript_count("sid-3", None, Some(&b.path().to_string_lossy())),
            1
        );
    }

    #[cfg(unix)]
    #[test]
    fn transcript_sync_skips_shared_project_folders() {
        // A profile whose projects folder links to the default one:
        // ~/.claude-profiles/work/projects -> ~/.claude/projects.
        let root = tempfile::tempdir().unwrap();
        let profile = tempfile::tempdir().unwrap();
        let source = write_transcript(root.path(), "sid-4", "shared\n");
        std::os::unix::fs::symlink(
            root.path().join("projects"),
            profile.path().join("projects"),
        )
        .unwrap();
        set_mtime(&source, 1);

        assert_eq!(
            sync_transcript_to_account("sid-4", profile.path(), &[root.path().to_path_buf()]),
            TranscriptSync::Present
        );
        let entries: Vec<_> = std::fs::read_dir(root.path().join("projects/-tmp-project"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(entries, vec!["sid-4.jsonl".to_string()]);
    }

    #[test]
    fn send_copies_an_old_transcript_into_the_active_account() {
        // An old session wrote its transcript under account X; Y is active now.
        let x = tempfile::tempdir().unwrap();
        let y = tempfile::tempdir().unwrap();
        let sid = format!("sid-{}", uuid::Uuid::new_v4());
        write_transcript(x.path(), &sid, "history on X\n");
        let account = |id: &str, dir: &tempfile::TempDir| crate::claude_cli::ClaudeAccount {
            id: id.to_string(),
            label: id.to_string(),
            config_dir: dir.path().to_string_lossy().to_string(),
        };
        let prefs = crate::AppPreferences {
            claude_accounts: vec![account("acc-x", &x), account("acc-y", &y)],
            claude_active_account: Some("acc-y".to_string()),
            ..crate::AppPreferences::default()
        };

        assert_eq!(
            sync_transcript_to_active_account(&prefs, &sid, None),
            TranscriptSync::Copied
        );
        assert!(claude_transcript_exists(
            &sid,
            None,
            Some(&y.path().to_string_lossy())
        ));
    }

    #[test]
    fn transcript_sync_reports_a_transcript_no_account_has() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        assert_eq!(
            sync_transcript_to_account("sid-none", b.path(), &[a.path().to_path_buf()]),
            TranscriptSync::NotFound
        );
        // The send then replays Jean's history (HandoffKind::LostContext).
        assert!(!claude_transcript_exists(
            "sid-none",
            None,
            Some(&b.path().to_string_lossy())
        ));
        assert!(!b.path().join("projects").exists());
    }

    #[test]
    fn transcript_lookup_uses_only_the_account_folder() {
        let account = tempfile::tempdir().unwrap();
        let project = account.path().join("projects").join("-tmp-project");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(project.join("sid-acc.jsonl"), "{}\n").unwrap();
        let dir = account.path().to_string_lossy().to_string();

        assert!(claude_transcript_exists("sid-acc", None, Some(&dir)));
        assert_eq!(claude_transcript_count("sid-acc", None, Some(&dir)), 1);
        assert!(!claude_transcript_exists("sid-missing", None, Some(&dir)));

        let dirs = claude_config_dirs(None, Some(&dir));
        assert_eq!(dirs, vec![std::path::PathBuf::from(&dir)]);
        let root_dirs = claude_config_dirs(None, None);
        assert_eq!(
            root_dirs.last(),
            dirs::home_dir().map(|home| home.join(".claude")).as_ref()
        );
    }

    #[test]
    fn resume_args_fork_only_alongside_a_resume_id() {
        let mut args = Vec::new();
        push_resume_args(&mut args, Some("sid-1"), None, true);
        assert_eq!(args, vec!["--resume", "sid-1", "--fork-session"]);

        let mut args = Vec::new();
        push_resume_args(&mut args, Some("sid-1"), None, false);
        assert_eq!(args, vec!["--resume", "sid-1"]);
    }

    #[test]
    fn resume_args_start_a_new_session_under_the_given_id() {
        let mut args = Vec::new();
        push_resume_args(&mut args, None, Some("sid-new"), false);
        assert_eq!(args, vec!["--session-id", "sid-new"]);

        // A resume id wins: `--session-id` on an existing transcript is rejected.
        let mut args = Vec::new();
        push_resume_args(&mut args, Some("sid-1"), Some("sid-new"), false);
        assert_eq!(args, vec!["--resume", "sid-1"]);
    }

    #[test]
    fn transcript_is_found_in_any_project_dir() {
        let root = tempfile::tempdir().unwrap();
        let projects = root.path().join("projects");
        std::fs::create_dir_all(projects.join("-Users-me-repo")).unwrap();
        std::fs::write(projects.join("-Users-me-repo").join("sid-1.jsonl"), "{}").unwrap();

        assert!(transcript_in_projects_dir(&projects, "sid-1.jsonl"));
        assert!(!transcript_in_projects_dir(&projects, "sid-2.jsonl"));
        assert!(!transcript_in_projects_dir(
            &root.path().join("missing"),
            "sid-1.jsonl"
        ));
    }

    #[test]
    fn transcripts_are_counted_per_project_dir() {
        let root = tempfile::tempdir().unwrap();
        let projects = root.path().join("projects");
        for project in ["-Users-me-a", "-Users-me-b", "-Users-me-c"] {
            std::fs::create_dir_all(projects.join(project)).unwrap();
        }
        std::fs::write(projects.join("-Users-me-a").join("sid-1.jsonl"), "{}").unwrap();
        std::fs::write(projects.join("-Users-me-b").join("sid-1.jsonl"), "{}").unwrap();
        std::fs::write(projects.join("-Users-me-c").join("sid-2.jsonl"), "{}").unwrap();

        assert_eq!(
            count_transcripts_in_projects_dir(&projects, "sid-1.jsonl"),
            2
        );
        assert_eq!(
            count_transcripts_in_projects_dir(&projects, "sid-2.jsonl"),
            1
        );
        assert_eq!(
            count_transcripts_in_projects_dir(&projects, "sid-3.jsonl"),
            0
        );
        assert_eq!(
            count_transcripts_in_projects_dir(&root.path().join("missing"), "sid-1.jsonl"),
            0
        );
    }

    /// The CLI streams the finished `AskUserQuestion` to stdout before it
    /// writes it to its own transcript. Killing in between left the resumed
    /// model with "No response requested." instead of its question (#57).
    #[test]
    fn waits_until_the_transcript_holds_the_blocking_tool_call() {
        use std::time::Duration;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("projects").join("-Users-me-repo");
        std::fs::create_dir_all(&dir).unwrap();
        let transcript = dir.join("sid-1.jsonl");
        std::fs::write(&transcript, "{\"type\":\"user\"}\n").unwrap();

        let writer = {
            let transcript = transcript.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(150));
                let mut file = std::fs::OpenOptions::new()
                    .append(true)
                    .open(&transcript)
                    .unwrap();
                std::io::Write::write_all(
                    &mut file,
                    b"{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"id\":\"toolu_ask\",\"name\":\"AskUserQuestion\"}]}}\n",
                )
                .unwrap();
            })
        };

        let started = std::time::Instant::now();
        let config_dirs = vec![root.path().to_path_buf()];
        assert!(wait_for_transcript_entry(
            &config_dirs,
            "sid-1",
            "toolu_ask",
            Duration::from_secs(5)
        ));
        assert!(started.elapsed() >= Duration::from_millis(150));
        writer.join().unwrap();
    }

    #[test]
    fn transcript_wait_gives_up_after_the_timeout() {
        use std::time::Duration;
        let root = tempfile::tempdir().unwrap();
        let config_dirs = vec![root.path().to_path_buf()];
        assert!(!wait_for_transcript_entry(
            &config_dirs,
            "sid-missing",
            "toolu_ask",
            Duration::from_millis(100)
        ));
    }

    #[test]
    fn limit_hit_is_read_from_the_synthetic_assistant_message() {
        let line = serde_json::json!({
            "type": "assistant",
            "parent_tool_use_id": null,
            "error": "rate_limit",
            "is_api_error_message": true,
            "api_error": "usage_limit_reached",
            "api_error_params": {"rate_limit_info": {"status": "rejected", "resetsAt": 1791570600u64}},
            "message": {"content": [{"type": "text", "text": "You've hit your session limit · resets 8:30pm (Europe/Berlin)"}]}
        });
        assert_eq!(
            limit_hit_from_line(&line),
            Some(LimitHit {
                resets_at: Some(1791570600)
            })
        );
    }

    #[test]
    fn limit_hit_keeps_the_reset_time_when_the_result_follows() {
        let assistant = serde_json::json!({
            "type": "assistant",
            "api_error": "usage_limit_reached",
            "api_error_params": {"rate_limit_info": {"resetsAt": 1791570600u64}}
        });
        let result = serde_json::json!({
            "type": "result",
            "is_error": true,
            "api_error_status": 429,
            "result": "You've hit your session limit · resets 8:30pm (Europe/Berlin)"
        });
        let mut hit = None;
        merge_limit_hit(&mut hit, &assistant);
        merge_limit_hit(&mut hit, &result);
        assert_eq!(
            hit,
            Some(LimitHit {
                resets_at: Some(1791570600)
            })
        );

        // A result alone still marks the run, without a reset time.
        let mut hit = None;
        merge_limit_hit(&mut hit, &result);
        assert_eq!(hit, Some(LimitHit { resets_at: None }));
    }

    #[test]
    fn run_error_is_read_from_an_error_result() {
        let result = serde_json::json!({
            "type": "result",
            "subtype": "success",
            "is_error": true,
            "result": "API Error: 500 {\"type\":\"error\"}"
        });
        assert_eq!(
            run_error_from_line(&result),
            Some(RunError {
                kind: RunErrorKind::ApiError,
                message: "API Error: 500 {\"type\":\"error\"}".to_string(),
                retry_message: None,
            })
        );

        let errors_only = serde_json::json!({
            "type": "result",
            "subtype": "error_during_execution",
            "is_error": true,
            "errors": ["first", "second"]
        });
        assert_eq!(
            run_error_from_line(&errors_only).map(|e| e.message),
            Some("first\nsecond".to_string())
        );
    }

    /// Real-shaped stdout of a Claude run whose login failed (#112): the CLI
    /// writes a synthetic assistant message with a top-level `error`, then
    /// an error result. Captured from `claude --print --output-format
    /// stream-json --verbose` (irrelevant usage fields cut).
    const AUTH_FAILED_LINES: [&str; 2] = [
        r#"{"type":"assistant","message":{"id":"80a4620e","container":null,"model":"<synthetic>","role":"assistant","stop_reason":"stop_sequence","stop_sequence":"","type":"message","usage":{"input_tokens":0,"output_tokens":0},"content":[{"type":"text","text":"Failed to authenticate. API Error: 401 Invalid authentication credentials"}],"context_management":null},"parent_tool_use_id":null,"session_id":"bd5a982f","uuid":"1028f45f","timestamp":"2026-10-04T15:26:38.319Z","error":"authentication_failed","is_api_error_message":true}"#,
        r#"{"type":"result","subtype":"success","is_error":true,"api_error_status":401,"duration_ms":143,"num_turns":1,"result":"Failed to authenticate. API Error: 401 Invalid authentication credentials","stop_reason":"stop_sequence","session_id":"bd5a982f","terminal_reason":"api_error","total_cost_usd":0,"uuid":"3e99b54d"}"#,
    ];

    fn observe_all(lines: &[&str]) -> (ClaudeRunErrorState, Vec<Observed>) {
        let mut state = ClaudeRunErrorState::default();
        let observed = lines
            .iter()
            .map(|line| state.observe(&serde_json::from_str(line).unwrap()))
            .collect();
        (state, observed)
    }

    #[test]
    fn auth_failure_ends_the_run_with_an_auth_error_and_no_reply() {
        let (mut state, observed) = observe_all(&AUTH_FAILED_LINES);
        assert!(observed[0].hold, "the synthetic error text is held back");
        assert_eq!(observed[0].release, None);
        assert_eq!(
            state.run_error,
            Some(RunError {
                kind: RunErrorKind::AuthFailed,
                message:
                    "Failed to authenticate. API Error: 401 Invalid authentication credentials"
                        .to_string(),
                retry_message: None,
            })
        );
        assert_eq!(state.finish(), None, "the error text never becomes a reply");
    }

    #[test]
    fn auth_failure_is_not_stored_as_a_reply_in_history() {
        let lines: Vec<String> = AUTH_FAILED_LINES.iter().map(|l| l.to_string()).collect();
        let mut run = claude_run();
        run.run_error = observe_all(&AUTH_FAILED_LINES).0.run_error;
        assert_eq!(
            run.run_error.as_ref().map(|e| &e.kind),
            Some(&RunErrorKind::AuthFailed)
        );
        let message = super::super::run_log::parse_run_to_message(&lines, &run).unwrap();
        assert_eq!(message.content, "");
        assert!(message.content_blocks.is_empty());
    }

    #[test]
    fn transient_synthetic_error_text_stays_when_the_run_goes_on() {
        // "Connection lost mid-response": Claude retries and finishes.
        let lines = [
            r#"{"type":"assistant","message":{"model":"<synthetic>","role":"assistant","content":[{"type":"text","text":"API Error: Connection lost mid-response."}]},"parent_tool_use_id":null,"error":"server_error","is_api_error_message":true}"#,
            r#"{"type":"assistant","message":{"model":"claude-opus-5","role":"assistant","content":[{"type":"text","text":"Done."}]},"parent_tool_use_id":null}"#,
            r#"{"type":"result","subtype":"success","is_error":false,"result":"Done."}"#,
        ];
        let (state, observed) = observe_all(&lines);
        assert!(observed[0].hold);
        assert_eq!(
            observed[1].release.as_deref(),
            Some("API Error: Connection lost mid-response.")
        );
        assert_eq!(state.run_error, None);

        let owned: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
        let message = super::super::run_log::parse_run_to_message(&owned, &claude_run()).unwrap();
        assert_eq!(
            message.content,
            "API Error: Connection lost mid-response.Done."
        );
    }

    #[test]
    fn other_synthetic_errors_end_as_api_errors() {
        let lines = [
            r#"{"type":"assistant","message":{"model":"<synthetic>","role":"assistant","content":[{"type":"text","text":"Credit balance is too low"}]},"parent_tool_use_id":null,"error":"billing_error","is_api_error_message":true}"#,
            r#"{"type":"result","subtype":"success","is_error":true,"api_error_status":400,"result":"Credit balance is too low"}"#,
        ];
        let (state, _) = observe_all(&lines);
        assert_eq!(
            state.run_error.map(|e| e.kind),
            Some(RunErrorKind::ApiError)
        );
    }

    #[test]
    fn usage_limit_text_is_not_held_back() {
        let limit = serde_json::json!({
            "type": "assistant",
            "message": {"model": "<synthetic>", "content": [{"type": "text", "text": "You've hit your session limit"}]},
            "parent_tool_use_id": null,
            "error": "rate_limit"
        });
        let mut state = ClaudeRunErrorState::default();
        assert_eq!(state.observe(&limit), Observed::default());
    }

    #[test]
    fn run_error_skips_the_usage_limit_and_good_results() {
        let limit = serde_json::json!({
            "type": "result",
            "is_error": true,
            "api_error_status": 429,
            "result": "You've hit your session limit"
        });
        assert_eq!(run_error_from_line(&limit), None);

        let ok = serde_json::json!({"type": "result", "is_error": false, "result": "done"});
        assert_eq!(run_error_from_line(&ok), None);

        let assistant = serde_json::json!({"type": "assistant", "is_error": true});
        assert_eq!(run_error_from_line(&assistant), None);
    }

    #[test]
    fn limit_hit_ignores_subagents_and_normal_results() {
        let subagent = serde_json::json!({
            "type": "assistant",
            "parent_tool_use_id": "toolu_1",
            "api_error": "usage_limit_reached"
        });
        assert_eq!(limit_hit_from_line(&subagent), None);

        let ok = serde_json::json!({"type": "result", "is_error": false, "result": "done"});
        assert_eq!(limit_hit_from_line(&ok), None);

        let other_error =
            serde_json::json!({"type": "result", "is_error": true, "api_error_status": 500});
        assert_eq!(limit_hit_from_line(&other_error), None);
    }

    #[test]
    fn session_id_in_use_error_matches_cli_text() {
        assert!(is_session_id_in_use_error(
            "Claude CLI failed: Error: Session ID 3bcd772f-cb2d-45b5-9b4c-18c6d58bca7a is already in use."
        ));
        assert!(!is_session_id_in_use_error(
            "Claude CLI failed: rate limited"
        ));
    }

    #[test]
    fn resume_args_are_empty_without_a_resume_id() {
        let mut args = Vec::new();
        push_resume_args(&mut args, None, None, true);
        assert!(
            args.is_empty(),
            "--fork-session is invalid without --resume: {args:?}"
        );

        let mut args = Vec::new();
        push_resume_args(&mut args, None, None, false);
        assert!(args.is_empty());
    }

    #[test]
    fn startup_failure_uses_cli_output_when_available() {
        let lines = vec!["claude: command not found".to_string()];

        assert_eq!(
            startup_failure_message(true, false, "", &lines),
            Some("Claude CLI failed: claude: command not found".to_string())
        );
    }

    #[test]
    fn startup_failure_without_output_has_actionable_message() {
        let message = startup_failure_message(true, false, "", &[])
            .expect("startup failure should be terminal");

        assert!(message.contains("produced no output"));
        assert!(message.contains("WSL"));
    }

    #[test]
    fn startup_failure_message_ignores_user_cancel_and_completed_content() {
        assert_eq!(startup_failure_message(true, true, "", &[]), None);
        assert_eq!(startup_failure_message(true, false, "done", &[]), None);
        assert_eq!(startup_failure_message(false, false, "", &[]), None);
    }

    #[test]
    fn cli_error_message_only_without_content() {
        let lines = vec!["error: An unknown error occurred".to_string()];
        assert_eq!(
            cli_error_message("", &lines).as_deref(),
            Some("Claude CLI failed: error: An unknown error occurred")
        );
        assert_eq!(cli_error_message("partial answer", &lines), None);
        assert_eq!(cli_error_message("", &[]), None);
    }

    #[test]
    fn compact_metadata_accepts_snake_case_from_claude_cli() {
        let msg = serde_json::json!({
            "type": "system",
            "subtype": "compact_boundary",
            "compact_metadata": {
                "trigger": "auto",
                "pre_tokens": 170298
            }
        });

        let metadata = compact_metadata_from_system_message(&msg).unwrap();

        assert_eq!(metadata.trigger, "auto");
        assert_eq!(metadata.pre_tokens, 170298);
    }

    #[test]
    fn split_fast_model_strips_suffix() {
        assert_eq!(split_fast_model("opus-fast"), ("opus", true));
        assert_eq!(
            split_fast_model("claude-opus-4-6[1m]-fast"),
            ("claude-opus-4-6[1m]", true)
        );
    }

    #[test]
    fn split_fast_model_passes_through_normal_models() {
        assert_eq!(split_fast_model("opus"), ("opus", false));
        assert_eq!(
            split_fast_model("claude-opus-4-6[1m]"),
            ("claude-opus-4-6[1m]", false)
        );
        assert_eq!(split_fast_model("sonnet"), ("sonnet", false));
        assert_eq!(split_fast_model("haiku"), ("haiku", false));
        assert_eq!(
            split_fast_model("claude-fable-5"),
            ("claude-fable-5", false)
        );
    }

    #[test]
    fn yolo_uses_accept_edits_when_running_as_root() {
        assert_eq!(claude_permission_mode(Some("yolo"), true), "acceptEdits");
        assert!(claude_allows_all_bash(Some("yolo")));
    }

    #[test]
    fn yolo_uses_bypass_permissions_for_non_root_users() {
        assert_eq!(
            claude_permission_mode(Some("yolo"), false),
            "bypassPermissions"
        );
        assert!(claude_allows_all_bash(Some("yolo")));
        assert!(!claude_allows_all_bash(Some("build")));
    }

    #[test]
    fn custom_profile_env_vars_reads_string_env_entries() {
        let settings = r#"{
            "env": {
                "ANTHROPIC_BASE_URL": "https://api.minimax.io/anthropic",
                "ANTHROPIC_AUTH_TOKEN": "secret",
                "IGNORED_NON_STRING": 123
            }
        }"#;

        let env_vars = custom_profile_env_vars_from_settings(settings).unwrap();

        assert!(env_vars.contains(&(
            "ANTHROPIC_BASE_URL".to_string(),
            "https://api.minimax.io/anthropic".to_string()
        )));
        assert!(env_vars.contains(&("ANTHROPIC_AUTH_TOKEN".to_string(), "secret".to_string())));
        assert!(!env_vars.iter().any(|(key, _)| key == "IGNORED_NON_STRING"));
    }

    #[test]
    fn default_global_system_prompt_prefers_interactive_plan_questions() {
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT
            .contains("Always use ASD-STE100 Simplified Technical English when you talk to me."));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("backend-native interactive question UI"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("Claude AskUserQuestion"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("Codex request_user_input"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT
            .contains("when the current execution mode is plan: do not write plan files or code"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("<proposed_plan>"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("Every Codex response that contains or revises a plan while the current execution mode is plan"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("OpenCode question"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("Splitkick Worktree Policy"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("Do NOT create git worktrees manually"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("Splitkick MCP/tools"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("Splitkick Run Environment"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("get_run_environments"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT
            .contains("test against its `url`, port, and startup command"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("VERY IMPORTANT: Keep Code Simple"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT
            .contains("Always implement the simplest maintainable solution"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("Clickable References"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("include clickable links when available"));
    }

    #[test]
    fn default_global_system_prompt_requires_github_discovery_after_changes() {
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("GitHub Issue and Discussion Discovery"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT
            .contains("search the current repository's existing GitHub issues and discussions"));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains(
            "Include the results in the main response (and in the `## Recap` if you write one)"
        ));
        assert!(DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("or that the search found nothing."));
        assert!(!DEFAULT_GLOBAL_SYSTEM_PROMPT.contains("say so explicitly"));
    }

    fn mcp(json: &str) -> ClaudeMcpConfig<'_> {
        ClaudeMcpConfig {
            json,
            file: std::path::Path::new("/tmp/run-secrets/test.mcp.json"),
        }
    }

    /// #102: secrets in the MCP config (Splitkick token, env of user servers)
    /// must reach Claude through the private file, never through argv.
    #[test]
    fn mcp_secrets_never_appear_in_claude_args() {
        let secret = "SECRET-TOKEN-123";
        let config = serde_json::json!({
            "mcpServers": {
                "splitkick": {
                    "type": "stdio",
                    "command": "splitkick",
                    "env": { "JEAN_MCP_TOKEN": secret }
                },
                "splitkick-dialog": {
                    "type": "stdio",
                    "command": "splitkick",
                    "env": { "JEAN_MCP_TOKEN": secret }
                },
                "playwright": {
                    "type": "stdio",
                    "command": "npx",
                    "env": { "PLAYWRIGHT_MCP_EXTENSION_TOKEN": secret }
                }
            }
        })
        .to_string();
        let temp = tempfile::tempdir().unwrap();
        let app =
            crate::runtime::RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let file =
            crate::chat::run_secrets::write_run_mcp_config(temp.path(), "session-1", &config)
                .unwrap();

        let (args, env) = build_claude_args(
            &app,
            "session-1",
            "worktree-1",
            None,
            Some("sid-new"),
            false,
            Some("opus-fast"),
            Some("yolo"),
            None,
            None,
            None,
            None,
            None,
            Some(ClaudeMcpConfig {
                json: &config,
                file: file.path(),
            }),
            false,
            None,
            None,
            false,
        );

        assert!(
            args.iter().all(|arg| !arg.contains(secret)),
            "secret leaked into argv: {args:?}"
        );
        assert!(env.iter().all(|(_, value)| !value.contains(secret)));
        let at = args.iter().position(|a| a == "--mcp-config").unwrap();
        assert_eq!(args[at + 1], file.path().to_string_lossy());
        assert!(std::fs::read_to_string(file.path())
            .unwrap()
            .contains(secret));
        // Behaviour beyond the transport is unchanged.
        assert!(args.contains(&"--strict-mcp-config".to_string()));
        assert!(args.contains(&"mcp__playwright__*".to_string()));
        assert!(args.contains(&super::super::jean_mcp::dialog_permission_prompt_tool()));
    }

    #[test]
    fn mcp_config_auto_allows_server_and_wildcard_tools() {
        let config = r#"{
            "mcpServers": {
                "jean-dev": { "type": "stdio", "command": "jean" },
                "github": { "type": "stdio", "command": "github-mcp" }
            }
        }"#;
        let mut args = Vec::new();

        append_mcp_config_args(&mut args, Some(mcp(config)));

        assert!(args.contains(&"--mcp-config".to_string()));
        assert!(args.contains(&"--strict-mcp-config".to_string()));
        assert!(args.contains(&"mcp__jean-dev".to_string()));
        assert!(args.contains(&"mcp__jean-dev__*".to_string()));
        assert!(args.contains(&"mcp__github".to_string()));
        assert!(args.contains(&"mcp__github__*".to_string()));
    }

    /// A question as Claude Code 2.1.278 streams it (trimmed from a recorded
    /// run): the tool starts with an empty input, the input arrives as JSON
    /// chunks, and only then does the CLI write the finished `assistant` line.
    const ASK_USER_QUESTION_2_1_278: &str = r#"{"_run_meta":true}
{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_01Lv4dCPuqvZvaUGPuMtCBTo","name":"AskUserQuestion","input":{},"caller":{"type":"direct"}}}}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":""}}}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"questions\": [{\"question\":\""}}}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"ate.\"}]}]"}}}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"}"}}}
{"type":"assistant","message":{"id":"msg_011CfGfC9WdAo8YtWKyppmko","role":"assistant","content":[{"type":"tool_use","id":"toolu_01Lv4dCPuqvZvaUGPuMtCBTo","name":"AskUserQuestion","input":{"questions":[{"question":"Which branch should I commit to?","header":"Branch","multiSelect":false,"options":[{"label":"staging","description":"Commit to the staging branch."},{"label":"main","description":"Commit to the main branch."}]},{"question":"Should I squash the commits?","header":"Squash","multiSelect":false,"options":[{"label":"Squash","description":"Combine the changes into a single commit."},{"label":"Don't squash","description":"Keep the commits separate."}]}]},"caller":{"type":"direct"}}]}}
{"type":"stream_event","event":{"type":"content_block_stop","index":0}}"#;

    fn claude_run() -> crate::chat::types::RunEntry {
        use crate::chat::types::{Backend, RunEntry, RunStatus};

        RunEntry {
            sent_by: None,
            run_id: "run-issue-32".to_string(),
            user_message_id: "user-issue-32".to_string(),
            user_message: "commit this".to_string(),
            model: Some("claude-opus-5".to_string()),
            execution_mode: Some("build".to_string()),
            thinking_level: None,
            effort_level: None,
            backend: Some(Backend::Claude),
            custom_profile_name: None,
            started_at: 1,
            ended_at: Some(2),
            status: RunStatus::Completed,
            assistant_message_id: Some("assistant-issue-32".to_string()),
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

    fn rebuilt_questions(lines: &[String]) -> Vec<serde_json::Value> {
        let message = super::super::run_log::parse_run_to_message(lines, &claude_run()).unwrap();
        message
            .tool_calls
            .iter()
            .filter(|tool| tool.name == "AskUserQuestion")
            .flat_map(|tool| {
                tool.input["questions"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
            })
            .collect()
    }

    /// Why Jean must not kill on a stream event (azeitler/jean#32): chat
    /// history is rebuilt from the run log, which only reads finished
    /// `assistant` lines. A log that ends on the last streamed input chunk —
    /// where the removed stream-event kill fired — has no question at all.
    #[test]
    fn a_run_log_cut_at_the_last_input_chunk_loses_the_question() {
        let lines: Vec<String> = ASK_USER_QUESTION_2_1_278
            .lines()
            .map(String::from)
            .collect();
        let last_chunk = lines
            .iter()
            .rposition(|l| l.contains("input_json_delta"))
            .unwrap();
        assert!(rebuilt_questions(&lines[..=last_chunk]).is_empty());
    }

    /// Jean kills on the first finished `assistant` line that holds a
    /// blocking tool. Everything Jean has read by then is on disk, so the
    /// rebuilt history keeps the question and every option.
    #[test]
    fn the_kill_point_keeps_the_question_in_the_run_log() {
        let lines: Vec<String> = ASK_USER_QUESTION_2_1_278
            .lines()
            .map(String::from)
            .collect();
        let kill_at = lines
            .iter()
            .position(|l| {
                let msg: serde_json::Value = serde_json::from_str(l).unwrap();
                msg["type"] == "assistant"
                    && msg["message"]["content"].as_array().is_some_and(|blocks| {
                        blocks.iter().any(|b| {
                            b["type"] == "tool_use"
                                && is_blocking_tool(b["name"].as_str().unwrap_or_default())
                        })
                    })
            })
            .expect("the fixture holds a finished AskUserQuestion");

        let questions = rebuilt_questions(&lines[..=kill_at]);
        assert_eq!(questions.len(), 2);
        assert_eq!(questions[0]["question"], "Which branch should I commit to?");
        assert_eq!(questions[0]["options"].as_array().unwrap().len(), 2);
        assert_eq!(questions[1]["options"][1]["label"], "Don't squash");
    }

    /// A plain denial (the model goes on) keeps its result; only the result
    /// of a turn the permission answer ended is skipped.
    #[test]
    fn only_an_ended_turn_result_is_skipped() {
        let ended = serde_json::json!({
            "type": "user",
            "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "toolu_q", "is_error": true, "content": "x"}
            ]},
            "tool_result_meta": [{"id": "toolu_q", "non_execution_kind": "user-rejected"}],
        });
        assert!(is_dialog_end_turn_result(&ended));

        let denied = serde_json::json!({
            "type": "user",
            "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "toolu_q", "is_error": true, "content": "x"}
            ]},
            "tool_result_meta": [{"id": "toolu_q", "non_execution_kind": "permission-rule"}],
        });
        assert!(!is_dialog_end_turn_result(&denied));
        // A CLI without `interrupt`: the result is Splitkick's own denial text.
        let no_interrupt = serde_json::json!({
            "type": "user",
            "message": {"role": "user", "content": [{
                "type": "tool_result", "tool_use_id": "toolu_q", "is_error": true,
                "content": super::super::claude_dialog::END_TURN_MESSAGE,
            }]},
            "tool_result_meta": [{"id": "toolu_q", "non_execution_kind": "permission-rule"}],
        });
        assert!(is_dialog_end_turn_result(&no_interrupt));
        let plain = serde_json::json!({
            "type": "user",
            "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "toolu_cmd", "content": "ok"}
            ]},
        });
        assert!(!is_dialog_end_turn_result(&plain));
    }

    /// A resumed CLI reports the workflow its predecessor left behind with a
    /// `result` of zero turns. That line must not end the new run.
    #[test]
    fn a_zero_turn_result_does_not_end_the_run() {
        let stale = serde_json::json!({
            "type": "result", "subtype": "success", "is_error": false,
            "num_turns": 0, "duration_api_ms": 0, "stop_reason": null,
        });
        assert!(is_stale_task_result(&stale));

        let turn = serde_json::json!({
            "type": "result", "subtype": "success", "is_error": false,
            "num_turns": 4, "result": "launched",
        });
        assert!(!is_stale_task_result(&turn));

        let failed = serde_json::json!({
            "type": "result", "is_error": true, "num_turns": 0, "result": "API Error: 500",
        });
        assert!(!is_stale_task_result(&failed));

        // Older CLIs leave `num_turns` out.
        let legacy = serde_json::json!({"type": "result", "is_error": false, "result": "done"});
        assert!(!is_stale_task_result(&legacy));
    }

    /// The error result of an ended turn is no run error; a real one is.
    #[test]
    fn a_turn_ended_at_a_dialog_is_no_run_error() {
        let ended = serde_json::json!({
            "type": "result",
            "subtype": "error_during_execution",
            "is_error": true,
            "terminal_reason": "aborted_tools",
            "errors": ["[ede_diagnostic] result_type=user stop_reason=tool_use"],
        });
        assert_eq!(run_error_from_line(&ended), None);

        let failed = serde_json::json!({
            "type": "result",
            "subtype": "error_during_execution",
            "is_error": true,
            "errors": ["boom"],
        });
        assert_eq!(
            run_error_from_line(&failed).map(|e| e.message),
            Some("boom".to_string())
        );
    }

    #[test]
    fn only_question_and_plan_tools_end_the_turn() {
        assert!(is_blocking_tool("AskUserQuestion"));
        assert!(is_blocking_tool("ExitPlanMode"));
        for tool in ["EnterPlanMode", "Write", "Bash", "ToolSearch", "question"] {
            assert!(!is_blocking_tool(tool), "{tool} must not end the turn");
        }
    }

    /// Claude consumes the permission-prompt tool internally and keeps it out
    /// of the model's tool list. Allowlisting it would hand the model the
    /// ability to call `permission_prompt` and answer its own questions.
    #[test]
    fn dialog_server_is_never_allowlisted() {
        let config = r#"{
            "mcpServers": {
                "splitkick": { "type": "stdio", "command": "jean" },
                "splitkick-dialog": { "type": "stdio", "command": "jean" }
            }
        }"#;
        let mut args = Vec::new();

        append_mcp_config_args(&mut args, Some(mcp(config)));

        assert!(args.contains(&"mcp__splitkick__*".to_string()));
        assert!(!args.contains(&"mcp__splitkick-dialog".to_string()));
        assert!(!args.contains(&"mcp__splitkick-dialog__*".to_string()));
    }

    /// `--strict-mcp-config` makes the CLI ignore ~/.claude.json. The dialog
    /// server is injected on every turn, so going strict for it alone would
    /// silently delete MCP servers the user configured outside Jean.
    #[test]
    fn dialog_server_alone_does_not_go_strict() {
        let config =
            r#"{"mcpServers": {"splitkick-dialog": {"type": "stdio", "command": "jean"}}}"#;
        let mut args = Vec::new();

        append_mcp_config_args(&mut args, Some(mcp(config)));

        assert!(args.contains(&"--mcp-config".to_string()));
        assert!(!args.contains(&"--strict-mcp-config".to_string()));
    }

    #[test]
    fn any_real_server_still_goes_strict() {
        let config = r#"{
            "mcpServers": {
                "splitkick": { "type": "stdio", "command": "jean" },
                "splitkick-dialog": { "type": "stdio", "command": "jean" }
            }
        }"#;
        let mut args = Vec::new();

        append_mcp_config_args(&mut args, Some(mcp(config)));

        assert!(args.contains(&"--strict-mcp-config".to_string()));
    }

    #[test]
    fn permission_prompt_flag_is_passed_when_the_dialog_server_is_present() {
        let config =
            r#"{"mcpServers": {"splitkick-dialog": {"type": "stdio", "command": "jean"}}}"#;
        let mut args = Vec::new();

        append_permission_prompt_tool_arg(&mut args, Some(mcp(config)));

        assert_eq!(
            args,
            vec![
                "--permission-prompt-tool".to_string(),
                "mcp__splitkick-dialog__permission_prompt".to_string(),
            ]
        );
    }

    /// Naming a permission-prompt tool that cannot be resolved does not
    /// degrade — it kills the run with exit=1 at the first permission check.
    #[test]
    fn permission_prompt_flag_is_withheld_without_the_dialog_server() {
        let mut args = Vec::new();
        append_permission_prompt_tool_arg(&mut args, None);
        assert!(args.is_empty());

        let mut args = Vec::new();
        append_permission_prompt_tool_arg(&mut args, Some(mcp("")));
        assert!(args.is_empty());

        let mut args = Vec::new();
        append_permission_prompt_tool_arg(
            &mut args,
            Some(mcp(
                r#"{"mcpServers": {"jean": {"type": "stdio", "command": "jean"}}}"#,
            )),
        );
        assert!(args.is_empty(), "no dialog server means no flag");

        let mut args = Vec::new();
        append_permission_prompt_tool_arg(&mut args, Some(mcp("{not json")));
        assert!(
            args.is_empty(),
            "unparseable config must not enable the flag"
        );
    }

    /// A real run log of a turn the permission answer ended at its question.
    const END_TURN_RUN_LOG: &str = include_str!("testdata/dialog_end_turn_run_log.jsonl");

    /// The CLI ended its turn at the question and is gone when the tailer
    /// gets there: the turn ends on the open question, with no tool result
    /// and no error from the CLI's closing lines.
    #[cfg(unix)]
    #[test]
    fn a_turn_the_cli_ended_at_a_question_waits_on_it() {
        let temp = tempfile::tempdir().unwrap();
        let app =
            crate::runtime::RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let sink = events.clone();
        app.set_event_sink(move |event, _| {
            sink.lock().unwrap().push(event.to_string());
            Ok(())
        });
        let output = temp.path().join("run.jsonl");
        std::fs::write(&output, END_TURN_RUN_LOG).unwrap();
        let mut cli = std::process::Command::new("true").spawn().unwrap();
        let pid = cli.id();
        cli.wait().unwrap();

        let started = std::time::Instant::now();
        let response = tail_claude_output(
            &app,
            "session-end",
            "worktree-end",
            &output,
            pid,
            None,
            None,
            true,
        )
        .unwrap();

        assert!(started.elapsed() < std::time::Duration::from_secs(2));
        assert!(!response.cancelled);
        assert_eq!(response.run_error, None);
        assert_eq!(response.tool_calls.len(), 1);
        assert_eq!(response.tool_calls[0].name, "AskUserQuestion");
        assert_eq!(response.tool_calls[0].output, None);
        let events = events.lock().unwrap();
        assert_eq!(events.last().map(String::as_str), Some("chat:done"));
        assert!(!events.iter().any(|e| e == "chat:tool_result"));
    }

    /// The run log of an ended turn without its Claude session id, so the
    /// tailer does not wait for a transcript that no test writes.
    #[cfg(unix)]
    fn end_turn_run_log_without_session_id() -> String {
        END_TURN_RUN_LOG
            .lines()
            .map(|line| {
                let mut value: serde_json::Value = serde_json::from_str(line).unwrap();
                value.as_object_mut().unwrap().remove("session_id");
                format!("{value}\n")
            })
            .collect()
    }

    /// #136: the cause was the kill at the question. A CLI that ends its turn
    /// on its own (deny + interrupt) is left to do so: it exits normally.
    #[cfg(unix)]
    #[test]
    fn a_cli_that_ends_its_turn_at_a_question_is_not_killed() {
        let temp = tempfile::tempdir().unwrap();
        let app =
            crate::runtime::RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let output = temp.path().join("run.jsonl");
        std::fs::write(&output, end_turn_run_log_without_session_id()).unwrap();
        // Stands in for the CLI: it closes the call and exits a moment later.
        let mut cli = std::process::Command::new("sleep")
            .arg("0.05")
            .spawn()
            .unwrap();
        let pid = cli.id();
        let exit = std::thread::spawn(move || cli.wait().unwrap());

        let response = tail_claude_output(
            &app,
            "session-own-exit",
            "worktree-end",
            &output,
            pid,
            None,
            None,
            true,
        )
        .unwrap();

        let status = exit.join().unwrap();
        assert!(status.success(), "the CLI must exit on its own: {status:?}");
        assert_eq!(response.tool_calls[0].name, "AskUserQuestion");
        assert_eq!(response.tool_calls[0].output, None);
    }

    /// The fallback: a CLI that goes on after the question (no `interrupt`)
    /// is ended, so the turn still ends there.
    #[cfg(unix)]
    #[test]
    fn a_cli_that_goes_on_after_a_question_is_killed() {
        use std::os::unix::process::ExitStatusExt;

        let temp = tempfile::tempdir().unwrap();
        let app =
            crate::runtime::RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let output = temp.path().join("run.jsonl");
        std::fs::write(&output, end_turn_run_log_without_session_id()).unwrap();
        let mut cli = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .unwrap();

        let started = std::time::Instant::now();
        let response = tail_claude_output(
            &app,
            "session-goes-on",
            "worktree-end",
            &output,
            cli.id(),
            None,
            None,
            true,
        )
        .unwrap();

        let status = cli.wait().unwrap();
        assert_eq!(status.signal(), Some(libc::SIGKILL));
        assert!(
            started.elapsed() >= DIALOG_EXIT_TIMEOUT,
            "it gets time to exit first"
        );
        assert_eq!(response.tool_calls[0].output, None);
    }

    /// A recovered tail reads past the question: the CLI's closing lines
    /// give the question no output and the run no error.
    #[cfg(unix)]
    #[test]
    fn a_recovered_tail_of_an_ended_turn_keeps_the_question_open() {
        let temp = tempfile::tempdir().unwrap();
        let app =
            crate::runtime::RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let output = temp.path().join("run.jsonl");
        std::fs::write(&output, END_TURN_RUN_LOG).unwrap();
        let mut cli = std::process::Command::new("true").spawn().unwrap();
        let pid = cli.id();
        cli.wait().unwrap();

        let response = tail_claude_output(
            &app,
            "session-end-recovered",
            "worktree-end",
            &output,
            pid,
            None,
            None,
            false,
        )
        .unwrap();

        assert_eq!(response.run_error, None);
        assert_eq!(response.tool_calls.len(), 1);
        assert_eq!(response.tool_calls[0].output, None);
    }

    /// Issue #73: the run log of the affected turn, lines 418–675 (sanitized:
    /// every string except types, ids and tool names is a placeholder). It
    /// starts at the text block the UI stopped on and ends at the
    /// `AskUserQuestion` the user never saw.
    const ISSUE_73_RUN_LOG: &str = include_str!("testdata/issue_73_run_log.jsonl");

    /// The backend side of #73 was fine: the tailer turns the recorded lines
    /// into every live event, in order, and ends the turn on the question.
    #[cfg(unix)]
    #[test]
    fn issue_73_run_log_emits_every_event_in_order() {
        let temp = tempfile::tempdir().unwrap();
        let app =
            crate::runtime::RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::<(String, String)>::new()));
        let sink = events.clone();
        app.set_event_sink(move |event, payload| {
            sink.lock()
                .unwrap()
                .push((event.to_string(), payload.to_string()));
            Ok(())
        });
        let output = temp.path().join("run.jsonl");
        std::fs::write(&output, ISSUE_73_RUN_LOG).unwrap();
        // Stands in for the CLI: the tailer SIGKILLs it at the question.
        let mut cli = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .unwrap();

        let response = tail_claude_output(
            &app,
            "session-73",
            "worktree-73",
            &output,
            cli.id(),
            None,
            None,
            true,
        )
        .unwrap();
        let _ = cli.wait();

        let names: Vec<String> = response.tool_calls.iter().map(|t| t.name.clone()).collect();
        assert_eq!(
            names,
            [
                "mcp__playwright__browser_navigate",
                "mcp__playwright__browser_evaluate",
                "mcp__playwright__browser_navigate",
                "mcp__playwright__browser_evaluate",
                "Bash",
                "AskUserQuestion",
            ]
        );

        let events = events.lock().unwrap();
        let kinds: Vec<&str> = events
            .iter()
            .map(|(event, _)| event.as_str())
            .filter(|event| *event != "chat:thinking")
            .collect();
        assert_eq!(kinds.first(), Some(&"chat:chunk"), "the text comes first");
        assert_eq!(
            &kinds[kinds.len() - 3..],
            ["chat:tool_use", "chat:tool_block", "chat:done"],
            "the question is emitted, then the turn ends"
        );
        assert_eq!(kinds.iter().filter(|k| **k == "chat:tool_use").count(), 6);
        assert_eq!(
            kinds.iter().filter(|k| **k == "chat:tool_result").count(),
            5
        );
    }
}
