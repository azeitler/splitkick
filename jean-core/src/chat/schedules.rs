//! Scheduled prompts: Claude's `ScheduleWakeup` and prompts the user
//! schedules for later. One list for both, persisted in `schedules.json`.
//!
//! Flow:
//! 1. A schedule comes from the Claude stream handler
//!    (`schedule_from_tool_input`, origin `agent`) or from the
//!    `create_schedule` command (origin `user`).
//! 2. It is saved to `schedules.json` and kept in an in-memory copy, which
//!    `to_session()` reads to fill `Session.scheduled_wakeup`.
//! 3. `BackgroundTaskManager` calls `fire_due()` every 10 s. A due schedule's
//!    prompt goes into the session's message queue; the Rust queue drain
//!    sends it. No window has to be open. `chat:wakeup_fired` only tells
//!    clients to update the UI. A one-off schedule is then removed; a
//!    repeating one moves to its next time after now.
//! 4. A schedule more than `MISSED_AFTER_SECS` late came due while the app
//!    or computer was off (or asleep). It runs once or is skipped, per the
//!    `schedule_missed_runs` preference — never once per missed time.
//!
//! Agent schedules keep the `ScheduleWakeup` contract: one per session, the
//! last one wins, delay clamped to 60–3600 s. User schedules have no limit.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use super::mcp_resolve::MCP_SERVERS_KEY;
use super::private_store;
use super::storage;
use super::types::{RunStatus, ScheduledWakeup, Session, SessionMetadata};
use crate::http_server::EmitExt;

const MIN_DELAY_SECS: u64 = 60;
const MAX_DELAY_SECS: u64 = 3600;
/// A schedule this late was missed, not just caught by the 10 s poll.
pub(crate) const MISSED_AFTER_SECS: u64 = 600;

/// Repeat rule: a 5-field cron pattern read in an IANA time zone, so
/// "daily at 09:00" stays 09:00 across DST changes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Recurrence {
    pub cron: String,
    pub tz: String,
}

/// What happened the last time a repeating schedule came due.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RunOutcome {
    /// The prompt went into the session's queue
    Queued,
    /// Missed while the app was off, skipped per preference
    Skipped,
    /// Could not be queued (session or worktree gone)
    Failed,
    /// Not queued: the previous prompt of this repeat still waits in the
    /// session's queue (#144)
    StillQueued,
}

/// How many fires a schedule remembers in `history`.
pub const HISTORY_LIMIT: usize = 50;

/// How a queued run ended (reported by the queue drain).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RunEnd {
    Completed,
    /// Ended at a question or plan that waits for the user
    Waiting,
    Cancelled,
    Failed,
}

/// One time a schedule came due: what happened and where it ran.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ScheduleRun {
    pub fired_at_unix: u64,
    pub outcome: RunOutcome,
    /// The session the prompt went into (none when skipped or failed)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Set when the queued run ended
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at_unix: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<RunEnd>,
}

impl ScheduleRun {
    fn new(fired_at_unix: u64, outcome: RunOutcome, session_id: Option<String>) -> Self {
        Self {
            fired_at_unix,
            outcome,
            session_id,
            error: None,
            ended_at_unix: None,
            end: None,
        }
    }
}

/// Why a repeat did not queue a new copy (#144).
pub const STILL_QUEUED_REASON: &str = "The previous run is still queued";

/// How a fire went when it did not fail.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Fired {
    /// The prompt went into this session's queue
    Queued(String),
    /// A repeat's earlier prompt still waits in this session's queue
    StillQueued(String),
}

/// A hint for a `*/N` step that does not divide its field's cycle (60
/// minutes, 24 hours). `*/45` fires at minutes 0 and 45, not every 45
/// minutes (#144). `None` for every other pattern.
pub fn cron_step_hint(cron: &str) -> Option<String> {
    let fields: Vec<&str> = cron.split_whitespace().collect();
    [(0, "minute", 60, "hour"), (1, "hour", 24, "day")]
        .into_iter()
        .find_map(|(index, unit, cycle, per)| {
            let step: u32 = fields.get(index)?.strip_prefix("*/")?.parse().ok()?;
            if step <= 1 || step >= cycle || cycle % step == 0 {
                return None;
            }
            let values: Vec<u32> = (0..cycle).step_by(step as usize).collect();
            let last = *values.last()?;
            let list = values
                .iter()
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join(", ");
            let divisors = (2..cycle)
                .filter(|d| cycle % d == 0)
                .map(|d| format!("*/{d}"))
                .collect::<Vec<_>>()
                .join(", ");
            Some(format!(
                "`*/{step}` in the {unit} field fires at {unit}s {list} of every {per} \
                 ({step} {unit}s apart, then {gap} to the next {per}), not every {step} {unit}s. \
                 Cron cannot step by {step} {unit}s across the {per}: use a step that divides \
                 {cycle} ({divisors}), or list the {unit}s you want.",
                gap = cycle - last,
            ))
        })
}

/// The first time after `after_unix` that matches the rule.
pub fn next_occurrence(recurrence: &Recurrence, after_unix: u64) -> Result<u64, String> {
    use std::str::FromStr as _;
    let cron = croner::Cron::from_str(&recurrence.cron)
        .map_err(|e| format!("Invalid repeat pattern \"{}\": {e}", recurrence.cron))?;
    let tz: chrono_tz::Tz = recurrence
        .tz
        .parse()
        .map_err(|_| format!("Unknown time zone \"{}\"", recurrence.tz))?;
    let after = chrono::DateTime::from_timestamp(after_unix as i64, 0)
        .ok_or_else(|| format!("Invalid time {after_unix}"))?
        .with_timezone(&tz);
    let next = cron
        .find_next_occurrence(&after, false)
        .map_err(|e| format!("No next time for \"{}\": {e}", recurrence.cron))?;
    Ok(next.timestamp().max(0) as u64)
}

/// Where a schedule's prompt goes when it fires.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleTarget {
    /// Into `session_id`, the session the schedule was made in
    #[default]
    Session,
    /// Into a new session in `worktree_id`, one per run (clean context)
    NewSession,
    /// Into the current session of the agent `agent_id`, resolved when the
    /// schedule fires, so it follows the agent through a restart
    Agent,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ScheduleOrigin {
    /// Claude's `ScheduleWakeup` tool
    Agent,
    /// Scheduled by the user
    User,
}

/// A prompt that fires into a session at `fire_at_unix`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Schedule {
    pub id: String,
    pub origin: ScheduleOrigin,
    /// Shown in the Scheduled view; empty = the prompt is the name
    #[serde(default)]
    pub name: String,
    /// `false` = paused: it stays in the list but does not fire
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub target: ScheduleTarget,
    /// The session the schedule was made in (for `NewSession`: where it
    /// shows in the chat, not where it runs)
    pub session_id: String,
    pub worktree_id: String,
    /// `ScheduleTarget::Agent` only: the agent (`crate::agents`) it runs for.
    /// `session_id` and `worktree_id` then hold where the agent was when the
    /// schedule was made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub reason: String,
    pub fire_at_unix: u64,
    pub created_at_unix: u64,
    /// The `ScheduleWakeup` tool call (agent schedules only)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    /// Repeat rule; `None` = one-off, removed after it fires
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recurrence: Option<Recurrence>,
    /// When a repeating schedule last came due
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run_unix: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_outcome: Option<RunOutcome>,
    /// Why the last run failed
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    /// The session the last run went into
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_session_id: Option<String>,
    /// Settings captured from the composer toolbar when the user made the
    /// schedule, or changed with Edit: the frontend `QueuedMessage` shape
    /// (backend, model, provider, effort, mode, attachments), with the MCP
    /// servers by name only (`mcp_names_only`). `None` = use the session's
    /// saved settings at fire time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<Value>,
    /// The last `HISTORY_LIMIT` fires, oldest first
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<ScheduleRun>,
    /// `NewSession` only: how many of its run sessions stay. After each run
    /// the older ones are archived (`prune_run_sessions`). `None` = all (#174).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keep_run_sessions: Option<u32>,
}

/// Optional parts of a new user schedule.
#[derive(Debug, Clone, Default)]
pub struct ScheduleOptions {
    pub name: Option<String>,
    pub target: ScheduleTarget,
    pub template: Option<Value>,
    pub keep_run_sessions: Option<u32>,
}

impl Schedule {
    fn new(
        origin: ScheduleOrigin,
        session_id: &str,
        worktree_id: &str,
        prompt: String,
        fire_at_unix: u64,
        created_at_unix: u64,
    ) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            origin,
            name: String::new(),
            enabled: true,
            target: ScheduleTarget::Session,
            session_id: session_id.to_string(),
            worktree_id: worktree_id.to_string(),
            agent_id: None,
            prompt,
            reason: String::new(),
            fire_at_unix,
            created_at_unix,
            tool_call_id: None,
            recurrence: None,
            last_run_unix: None,
            last_outcome: None,
            last_error: None,
            last_session_id: None,
            template: None,
            history: Vec::new(),
            keep_run_sessions: None,
        }
    }

    /// Remember one fire; the oldest ones go past `HISTORY_LIMIT`.
    fn record_run(&mut self, run: ScheduleRun) {
        self.history.push(run);
        let excess = self.history.len().saturating_sub(HISTORY_LIMIT);
        self.history.drain(..excess);
    }

    /// The shape the frontend already renders for a pending wakeup.
    pub fn to_wakeup(&self) -> ScheduledWakeup {
        ScheduledWakeup {
            fire_at_unix: self.fire_at_unix,
            scheduled_at_unix: self.created_at_unix,
            delay_seconds: self.fire_at_unix.saturating_sub(self.created_at_unix),
            prompt: self.prompt.clone(),
            reason: self.reason.clone(),
            tool_call_id: self.tool_call_id.clone().unwrap_or_else(|| self.id.clone()),
        }
    }
}

/// Replace a template's `mcpConfig` (server configs with their `env`, so
/// tokens) by the names of its servers in `enabledMcpServers`. The servers are
/// looked up again for every run (`mcp_resolve::queued_mcp_config`), so a
/// token is never in `schedules.json` and never goes stale (#122). Returns
/// whether there was a config.
fn mcp_names_only(template: &mut Option<Value>) -> bool {
    let Some(Value::Object(fields)) = template else {
        return false;
    };
    let Some(config) = fields.remove("mcpConfig") else {
        return false;
    };
    let config = config
        .as_str()
        .and_then(|json| serde_json::from_str::<Value>(json).ok());
    if let Some(servers) = config
        .as_ref()
        .and_then(|c| c.get("mcpServers"))
        .and_then(Value::as_object)
    {
        fields
            .entry(MCP_SERVERS_KEY)
            .or_insert_with(|| servers.keys().cloned().collect());
    }
    true
}

/// In-memory copy of `schedules.json`. The mutex also serializes writes to
/// the file.
static SCHEDULES: Lazy<Mutex<Vec<Schedule>>> = Lazy::new(|| Mutex::new(Vec::new()));

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn schedules_path(app: &AppHandle) -> Result<PathBuf, String> {
    private_store::data_file(app, "schedules.json")
}

/// Read `schedules.json`. A file from before 1.8.1 holds the MCP config of
/// each schedule, tokens included: keep the server names and write the file
/// again (#122).
fn read_file(app: &AppHandle) -> Result<Vec<Schedule>, String> {
    let path = schedules_path(app)?;
    // Only a write that was cut off leaves a temp file; it can hold tokens too.
    let _ = std::fs::remove_file(path.with_extension("tmp"));
    let mut list: Vec<Schedule> = private_store::read_list(&path)?;
    let mut cleaned = 0;
    for schedule in &mut list {
        cleaned += usize::from(mcp_names_only(&mut schedule.template));
    }
    if cleaned > 0 {
        private_store::write_list(&path, &list)?;
        log::info!("schedules: removed the stored MCP config of {cleaned} schedule(s)");
    }
    Ok(list)
}

/// Change the list and save it, under one lock. The file is written only
/// when `f` reports a change. The file is private (#122): prompts can hold
/// anything.
fn update<T>(
    app: &AppHandle,
    f: impl FnOnce(&mut Vec<Schedule>) -> (bool, T),
) -> Result<T, String> {
    private_store::update_list(
        &SCHEDULES,
        |next| private_store::write_list(&schedules_path(app)?, next),
        f,
    )
}

/// Payload broadcast to the frontend when a schedule fires.
#[derive(Debug, Clone, Serialize)]
pub struct WakeupFiredEvent {
    pub session_id: String,
    pub worktree_id: String,
    pub worktree_path: String,
    pub prompt: String,
    pub tool_call_id: String,
    pub schedule_id: String,
}

/// Payload broadcast when a schedule is added (for UI countdown).
#[derive(Debug, Clone, Serialize)]
pub struct WakeupScheduledEvent {
    pub session_id: String,
    pub worktree_id: String,
    pub wakeup: ScheduledWakeup,
    pub schedule_id: String,
}

/// Payload broadcast when a schedule is cancelled.
#[derive(Debug, Clone, Serialize)]
pub struct WakeupCancelledEvent {
    pub session_id: String,
    pub worktree_id: String,
    pub tool_call_id: Option<String>,
    pub schedule_id: String,
}

fn emit_changed(app: &AppHandle) {
    let _ = app.emit_all(
        "cache:invalidate",
        &serde_json::json!({ "keys": ["sessions", "schedules"] }),
    );
}

fn emit_cancelled(app: &AppHandle, schedule: &Schedule) {
    let _ = app.emit_all(
        "chat:wakeup_cancelled",
        &WakeupCancelledEvent {
            session_id: schedule.session_id.clone(),
            worktree_id: schedule.worktree_id.clone(),
            tool_call_id: Some(schedule.to_wakeup().tool_call_id),
            schedule_id: schedule.id.clone(),
        },
    );
}

/// Extract scheduling parameters from a `ScheduleWakeup` tool_use input and
/// persist them as the session's agent schedule.
pub fn schedule_from_tool_input(
    app: &AppHandle,
    session_id: &str,
    worktree_id: &str,
    tool_call_id: &str,
    input: &Value,
) -> Result<ScheduledWakeup, String> {
    let delay_raw = input
        .get("delaySeconds")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "ScheduleWakeup: missing delaySeconds".to_string())?;
    let delay_seconds = delay_raw.clamp(MIN_DELAY_SECS, MAX_DELAY_SECS);
    if delay_raw != delay_seconds {
        log::warn!(
            "ScheduleWakeup: delaySeconds {delay_raw} clamped to {delay_seconds} (session={session_id})"
        );
    }

    let prompt = input
        .get("prompt")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "ScheduleWakeup: missing prompt".to_string())?
        .to_string();
    if prompt.trim().is_empty() {
        return Err("ScheduleWakeup: prompt is empty".to_string());
    }

    let reason = input
        .get("reason")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();

    let now = now_unix();
    let mut schedule = Schedule::new(
        ScheduleOrigin::Agent,
        session_id,
        worktree_id,
        prompt,
        now.saturating_add(delay_seconds),
        now,
    );
    schedule.reason = reason;
    schedule.tool_call_id = Some(tool_call_id.to_string());
    let wakeup = schedule.to_wakeup();
    add(app, schedule)?;
    Ok(wakeup)
}

/// The first fire time: the next match of a repeat rule, else `fire_at_unix`.
fn first_fire_time(
    fire_at_unix: Option<u64>,
    recurrence: Option<&Recurrence>,
    now: u64,
) -> Result<u64, String> {
    match (recurrence, fire_at_unix) {
        (Some(rule), _) => next_occurrence(rule, now),
        (None, Some(at)) => Ok(at),
        (None, None) => Err("Schedule: give a time or a repeat rule".to_string()),
    }
}

/// Where a session lives, for scheduling into it.
pub(crate) struct SessionRef {
    pub(crate) worktree_id: String,
    pub(crate) name: String,
    pub(crate) order: u32,
    pub(crate) archived_at: Option<u64>,
}

/// Look up a session: from its metadata, or, for a session that never sent a
/// message (its metadata file does not exist yet), from the worktree indexes.
pub(crate) fn find_session(app: &AppHandle, session_id: &str) -> Result<SessionRef, String> {
    if let Some(m) = storage::load_metadata(app, session_id)? {
        return Ok(SessionRef {
            worktree_id: m.worktree_id,
            name: m.name,
            order: m.order,
            archived_at: m.archived_at,
        });
    }
    let dir = storage::get_index_dir(app)?;
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Some(worktree_id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(index) = storage::load_index(app, worktree_id) else {
            continue;
        };
        if let Some(found) = index.sessions.iter().find(|s| s.id == session_id) {
            return Ok(SessionRef {
                worktree_id: worktree_id.to_string(),
                name: found.name.clone(),
                order: found.order,
                archived_at: found.archived_at,
            });
        }
    }
    Err(format!("Session not found: {session_id}"))
}

/// Schedule a user prompt into a session: once at `fire_at_unix`, or
/// repeating by `recurrence` (then the first time is the next match).
pub fn create(
    app: &AppHandle,
    session_id: &str,
    prompt: &str,
    fire_at_unix: Option<u64>,
    recurrence: Option<Recurrence>,
    options: ScheduleOptions,
) -> Result<Schedule, String> {
    if prompt.trim().is_empty() {
        return Err("Schedule: prompt is empty".to_string());
    }
    let now = now_unix();
    let fire_at_unix = first_fire_time(fire_at_unix, recurrence.as_ref(), now)?;
    let session = find_session(app, session_id)?;
    let mut schedule = Schedule::new(
        ScheduleOrigin::User,
        session_id,
        &session.worktree_id,
        prompt.to_string(),
        fire_at_unix,
        now,
    );
    schedule.recurrence = recurrence;
    schedule.name = options.name.unwrap_or_default().trim().to_string();
    // A schedule into the session of an agent is the agent's: it follows the
    // agent through a restart. A new session per run is a different wish.
    let agent_id = match options.target {
        ScheduleTarget::NewSession => None,
        ScheduleTarget::Session | ScheduleTarget::Agent => {
            crate::agents::store::load(app).ok().and_then(|agents| {
                crate::agents::store::for_session(&agents, session_id).map(|a| a.id.clone())
            })
        }
    };
    if options.target == ScheduleTarget::Agent && agent_id.is_none() {
        return Err("Schedule: this session is not an agent".to_string());
    }
    schedule.target = if agent_id.is_some() {
        ScheduleTarget::Agent
    } else {
        options.target
    };
    schedule.agent_id = agent_id;
    schedule.template = options.template.filter(Value::is_object);
    mcp_names_only(&mut schedule.template);
    schedule.keep_run_sessions = keep_count(options.keep_run_sessions);
    add(app, schedule.clone())?;
    Ok(schedule)
}

/// Save a schedule. A new `ScheduleWakeup` schedule replaces the session's
/// previous one (last wins, as `/loop` expects); see `take_agent_schedule`.
fn add(app: &AppHandle, schedule: Schedule) -> Result<(), String> {
    let replaced = update(app, |list| {
        let replaced = take_agent_schedule(list, &schedule);
        list.push(schedule.clone());
        (true, replaced)
    })?;

    if let Some(old) = &replaced {
        emit_cancelled(app, old);
    }
    let _ = app.emit_all(
        "chat:wakeup_scheduled",
        &WakeupScheduledEvent {
            session_id: schedule.session_id.clone(),
            worktree_id: schedule.worktree_id.clone(),
            wakeup: schedule.to_wakeup(),
            schedule_id: schedule.id.clone(),
        },
    );
    emit_changed(app);
    Ok(())
}

/// Remove the session's `ScheduleWakeup` schedule when `new` is one too
/// (last wins, as `/loop` expects). MCP `create_schedule` schedules have no
/// `tool_call_id`: they never replace and are never replaced, and nothing
/// is replaced for a caller without a session (#118).
fn take_agent_schedule(list: &mut Vec<Schedule>, new: &Schedule) -> Option<Schedule> {
    let is_wakeup = |s: &Schedule| s.origin == ScheduleOrigin::Agent && s.tool_call_id.is_some();
    if !is_wakeup(new) || new.session_id.is_empty() {
        return None;
    }
    let index = list
        .iter()
        .position(|s| is_wakeup(s) && s.session_id == new.session_id)?;
    Some(list.remove(index))
}

/// Delete one schedule. Returns whether it existed.
pub fn delete(app: &AppHandle, schedule_id: &str) -> Result<bool, String> {
    let removed = update(app, |list| {
        let removed = list
            .iter()
            .position(|s| s.id == schedule_id)
            .map(|i| list.remove(i));
        (removed.is_some(), removed)
    })?;
    if let Some(schedule) = &removed {
        emit_cancelled(app, schedule);
        emit_changed(app);
    }
    Ok(removed.is_some())
}

/// New values for an existing schedule (Edit in the Scheduled view). A
/// one-off stays a one-off: `recurrence` is used only when the schedule
/// already repeats, `fire_at_unix` only when it does not.
#[derive(Debug, Clone, Default)]
pub struct ScheduleEdit {
    pub prompt: String,
    pub name: String,
    pub target: ScheduleTarget,
    pub fire_at_unix: Option<u64>,
    pub recurrence: Option<Recurrence>,
    /// `None` = keep all run sessions
    pub keep_run_sessions: Option<u32>,
    /// Changed run settings (`SETTING_KEYS`), laid over the template. What is
    /// not in it stays as it is.
    pub settings: Option<serde_json::Map<String, Value>>,
}

/// An action on a schedule that is not in the list any more.
const GONE: &str = "The schedule no longer exists";

/// The template fields Edit can change (#121).
const SETTING_KEYS: [&str; 7] = [
    "backend",
    "model",
    "provider",
    "effortLevel",
    "thinkingLevel",
    "executionMode",
    MCP_SERVERS_KEY,
];

/// Lay the changed `settings` over a template.
fn apply_settings(template: &mut Option<Value>, settings: serde_json::Map<String, Value>) {
    let changed = settings
        .into_iter()
        .filter(|(key, _)| SETTING_KEYS.contains(&key.as_str()));
    let fields = template.get_or_insert_with(|| Value::Object(Default::default()));
    if let Value::Object(fields) = fields {
        fields.extend(changed);
    }
}

/// `Some(0)` means nothing to keep, which no one wants: treat it as all.
fn keep_count(keep: Option<u32>) -> Option<u32> {
    keep.filter(|n| *n > 0)
}

/// Change a schedule's prompt, name, target, time and run settings. Returns
/// the new schedule.
pub fn edit(app: &AppHandle, schedule_id: &str, changes: ScheduleEdit) -> Result<Schedule, String> {
    if changes.prompt.trim().is_empty() {
        return Err("Schedule: prompt is empty".to_string());
    }
    let now = now_unix();
    let edited = update(app, |list| {
        let Some(schedule) = list.iter_mut().find(|s| s.id == schedule_id) else {
            return (false, Err(GONE.to_string()));
        };
        let recurrence = schedule.recurrence.as_ref().and(changes.recurrence.clone());
        let fire_at = match first_fire_time(changes.fire_at_unix, recurrence.as_ref(), now) {
            Ok(at) => at,
            Err(e) => return (false, Err(e)),
        };
        schedule.prompt = changes.prompt.trim().to_string();
        schedule.name = changes.name.trim().to_string();
        schedule.target = changes.target;
        schedule.keep_run_sessions = keep_count(changes.keep_run_sessions);
        if recurrence.is_some() {
            schedule.recurrence = recurrence;
        }
        schedule.fire_at_unix = fire_at;
        if let Some(settings) = changes.settings {
            apply_settings(&mut schedule.template, settings);
        }
        (true, Ok(schedule.clone()))
    })??;
    emit_changed(app);
    Ok(edited)
}

/// Pause (`false`) or resume (`true`) a schedule. On resume a repeating
/// schedule moves to its next time after now, and a one-off whose time
/// passed while paused runs at the next tick.
pub fn set_enabled(app: &AppHandle, schedule_id: &str, enabled: bool) -> Result<Schedule, String> {
    let now = now_unix();
    let schedule = update(app, |list| {
        let Some(schedule) = list.iter_mut().find(|s| s.id == schedule_id) else {
            return (false, Err(GONE.to_string()));
        };
        apply_enabled(schedule, enabled, now);
        (true, Ok(schedule.clone()))
    })??;
    emit_changed(app);
    Ok(schedule)
}

fn apply_enabled(schedule: &mut Schedule, enabled: bool, now: u64) {
    schedule.enabled = enabled;
    if !enabled {
        return;
    }
    schedule.last_error = None;
    match &schedule.recurrence {
        Some(rule) => {
            if let Ok(next) = next_occurrence(rule, now) {
                schedule.fire_at_unix = next;
            }
        }
        None => schedule.fire_at_unix = schedule.fire_at_unix.max(now),
    }
}

/// Run a schedule now, also a paused one. A repeating schedule keeps its
/// next time; a one-off that ran is done and leaves the list. Returns the
/// session the prompt went into.
pub async fn run_now(app: &AppHandle, schedule_id: &str) -> Result<String, String> {
    let schedule = update(app, |list| {
        let taken = take_for_run_now(list, schedule_id);
        let changed = taken.as_ref().is_some_and(|s| s.recurrence.is_none());
        (changed, taken)
    })?
    .ok_or_else(|| GONE.to_string())?;
    let result = fire(app, &schedule).await;
    let now = now_unix();
    update(app, |list| {
        apply_fire_result(list, &schedule, &result, now);
        if let Some(stored) = list.iter_mut().find(|s| s.id == schedule.id) {
            stored.last_run_unix = Some(now);
            if let Ok(Fired::Queued(_)) = result {
                stored.last_outcome = Some(RunOutcome::Queued);
                stored.last_error = None;
            }
        }
        (true, ())
    })?;
    prune_run_sessions(app, &schedule, &result).await;
    emit_changed(app);
    match result? {
        Fired::Queued(session_id) => Ok(session_id),
        Fired::StillQueued(_) => Err(format!("{STILL_QUEUED_REASON} in its session")),
    }
}

/// The schedule to run now. A one-off leaves the list here, under the lock,
/// so the scheduler tick cannot fire it a second time while it runs (#123).
/// A failed run brings it back paused (`apply_fire_result`).
fn take_for_run_now(list: &mut Vec<Schedule>, schedule_id: &str) -> Option<Schedule> {
    let index = list.iter().position(|s| s.id == schedule_id)?;
    if list[index].recurrence.is_none() {
        Some(list.remove(index))
    } else {
        Some(list[index].clone())
    }
}

/// A schedule an agent makes through the Splitkick MCP `create_schedule`.
#[derive(Debug, Clone, Default)]
pub struct AgentScheduleRequest {
    /// The session whose agent asks; `None` for a client outside a session
    pub caller_session_id: Option<String>,
    /// Run into this session (default: the caller)
    pub session_id: Option<String>,
    /// Run into a new session in this worktree each time instead
    pub worktree_id: Option<String>,
    /// Run into the current session of this agent, whichever it is then
    pub agent_id: Option<String>,
    pub prompt: String,
    pub name: Option<String>,
    pub fire_at_unix: Option<u64>,
    pub recurrence: Option<Recurrence>,
    /// `worktree_id` only: how many run sessions stay (`None` = all)
    pub keep_run_sessions: Option<u32>,
}

fn mode_rank(mode: &str) -> u8 {
    match mode {
        "yolo" => 2,
        "build" => 1,
        _ => 0,
    }
}

/// The mode an agent schedule runs in: the lower of the caller's and the
/// target session's mode, so an agent never schedules a run with more
/// rights than it has (plan Q3). A session that never saved a mode counts as
/// plan for the caller; an unknown target takes the caller's mode.
pub(crate) fn capped_mode(caller: Option<&str>, target: Option<&str>) -> String {
    let caller = caller.or(target).unwrap_or("plan");
    let target = target.unwrap_or(caller);
    if mode_rank(target) < mode_rank(caller) {
        target.to_string()
    } else {
        caller.to_string()
    }
}

/// Save an agent schedule (origin `agent`). Unlike `ScheduleWakeup`, it
/// never replaces another schedule: a session can hold many (#118).
pub fn create_for_agent(
    app: &AppHandle,
    request: AgentScheduleRequest,
) -> Result<Schedule, String> {
    if request.prompt.trim().is_empty() {
        return Err("Schedule: prompt is empty".to_string());
    }
    let now = now_unix();
    let fire_at_unix = first_fire_time(request.fire_at_unix, request.recurrence.as_ref(), now)?;
    if request.recurrence.is_none() && fire_at_unix <= now {
        return Err("Schedule: the time is in the past".to_string());
    }
    let load = |session_id: &str| {
        storage::load_metadata(app, session_id)?
            .ok_or_else(|| format!("Unknown sessionId: {session_id}"))
    };
    let caller = match &request.caller_session_id {
        Some(id) => load(id).ok(),
        None => None,
    };
    let caller_mode = caller.as_ref().map(|m| {
        m.selected_execution_mode
            .clone()
            .unwrap_or_else(|| "plan".into())
    });

    if request.agent_id.is_some() && (request.session_id.is_some() || request.worktree_id.is_some())
    {
        return Err("Give agent, sessionId or worktreeId, not more than one".to_string());
    }
    // An agent schedule starts as a schedule into the agent's session of now.
    let agent_session = match &request.agent_id {
        Some(agent_id) => Some(
            crate::agents::current_session(app, agent_id)?
                .ok_or_else(|| NO_AGENT_SESSION.to_string())?,
        ),
        None => None,
    };

    let (target, session_id, worktree_id, target_mode) = match &request.worktree_id {
        Some(worktree_id) => {
            resolve_worktree_path(app, worktree_id)
                .ok_or_else(|| format!("Unknown worktreeId: {worktree_id}"))?;
            super::ensure_worktree_not_archived(
                worktree_id,
                super::worktree_archived_at(app, worktree_id),
            )?;
            let session_id = request.caller_session_id.clone().unwrap_or_default();
            (
                ScheduleTarget::NewSession,
                session_id,
                worktree_id.clone(),
                None,
            )
        }
        None => {
            let session_id = agent_session
                .clone()
                .or_else(|| request.session_id.clone())
                .or_else(|| request.caller_session_id.clone())
                .ok_or_else(|| "Give sessionId or worktreeId".to_string())?;
            let target = find_session(app, &session_id)?;
            super::ensure_session_can_run(
                &session_id,
                target.archived_at,
                &target.worktree_id,
                super::worktree_archived_at(app, &target.worktree_id),
            )?;
            let mode = load(&session_id)
                .ok()
                .and_then(|m| m.selected_execution_mode);
            let kind = if agent_session.is_some() {
                ScheduleTarget::Agent
            } else {
                ScheduleTarget::Session
            };
            (kind, session_id, target.worktree_id, mode)
        }
    };

    let mut schedule = Schedule::new(
        ScheduleOrigin::Agent,
        &session_id,
        &worktree_id,
        request.prompt.trim().to_string(),
        fire_at_unix,
        now,
    );
    schedule.name = request.name.unwrap_or_default().trim().to_string();
    schedule.target = target;
    schedule.agent_id = request.agent_id;
    schedule.recurrence = request.recurrence;
    if target == ScheduleTarget::NewSession {
        schedule.keep_run_sessions = keep_count(request.keep_run_sessions);
    }
    schedule.template = Some(serde_json::json!({
        "executionMode": capped_mode(caller_mode.as_deref(), target_mode.as_deref()),
    }));
    add(app, schedule.clone())?;
    Ok(schedule)
}

/// What the desktop shows when a scheduled run ends with no window open.
#[derive(Debug, Clone)]
pub struct ScheduledRunNotice {
    pub title: String,
    pub body: String,
    pub project_id: String,
    pub worktree_id: String,
    pub session_id: String,
}

type RunNotifier = Box<dyn Fn(ScheduledRunNotice) + Send + Sync>;

/// Set by the desktop shell; it decides whether a window is open. The
/// headless server sets none: there a connected client notifies.
static RUN_NOTIFIER: std::sync::OnceLock<RunNotifier> = std::sync::OnceLock::new();

/// Install the native notification for scheduled runs. First call wins.
pub fn set_run_notifier(notifier: impl Fn(ScheduledRunNotice) + Send + Sync + 'static) {
    let _ = RUN_NOTIFIER.set(Box::new(notifier));
}

/// A queued message from a schedule finished its run (called by the queue
/// drain). A failed send is recorded on the schedule, which stays enabled
/// (the user may fix the model or MCP server with Edit). Then the native
/// notification, if the preference allows it.
pub fn scheduled_run_finished(
    app: &AppHandle,
    schedule_id: &str,
    session_id: &str,
    worktree_id: &str,
    error: Option<&str>,
    cancelled: bool,
) {
    let schedule = SCHEDULES
        .lock()
        .unwrap()
        .iter()
        .find(|s| s.id == schedule_id)
        .cloned();
    let end = run_end(app, session_id, error, cancelled);
    let _ = update(app, |list| {
        let found = list.iter_mut().find(|s| s.id == schedule_id);
        let changed = found.is_some();
        if let Some(s) = found {
            if let Some(error) = error {
                s.last_outcome = Some(RunOutcome::Failed);
                s.last_error = Some(error.to_string());
            }
            end_run(s, session_id, end, error, now_unix());
        }
        (changed, ())
    });
    emit_changed(app);

    let body = schedule
        .map(|s| if s.name.is_empty() { s.prompt } else { s.name })
        .unwrap_or_default();
    notify_run_finished(app, "Scheduled run", &body, worktree_id, session_id, end);
}

/// How a queued background run ended, from the drain's send result and
/// the session's saved waiting state.
pub(crate) fn run_end(
    app: &AppHandle,
    session_id: &str,
    error: Option<&str>,
    cancelled: bool,
) -> RunEnd {
    let waiting = storage::load_metadata(app, session_id)
        .ok()
        .flatten()
        .is_some_and(|m| m.waiting_for_input);
    if error.is_some() {
        RunEnd::Failed
    } else if cancelled {
        RunEnd::Cancelled
    } else if waiting {
        RunEnd::Waiting
    } else {
        RunEnd::Completed
    }
}

/// The native notification for a finished background run (a schedule or an
/// automation), if a notifier is installed and the preference allows it.
/// `kind` starts the title ("Scheduled run", "Automation run").
pub(crate) fn notify_run_finished(
    app: &AppHandle,
    kind: &str,
    body: &str,
    worktree_id: &str,
    session_id: &str,
    end: RunEnd,
) {
    let Some(notifier) = RUN_NOTIFIER.get() else {
        return;
    };
    if !desktop_notifications_enabled(app) {
        return;
    }
    let Some(project_id) = crate::projects::storage::load_projects_data(app)
        .ok()
        .and_then(|data| {
            data.find_worktree(worktree_id)
                .map(|w| w.project_id.clone())
        })
    else {
        return;
    };
    let title = match end {
        RunEnd::Failed => format!("{kind} failed"),
        RunEnd::Waiting => format!("{kind} needs your input"),
        RunEnd::Completed | RunEnd::Cancelled => format!("{kind} finished"),
    };
    notifier(ScheduledRunNotice {
        title,
        body: body.chars().take(160).collect(),
        project_id,
        worktree_id: worktree_id.to_string(),
        session_id: session_id.to_string(),
    });
}

/// Mark the newest open run of `session_id` as ended.
fn end_run(schedule: &mut Schedule, session_id: &str, end: RunEnd, error: Option<&str>, now: u64) {
    let open = schedule.history.iter_mut().rev().find(|r| {
        r.outcome == RunOutcome::Queued
            && r.end.is_none()
            && r.session_id.as_deref() == Some(session_id)
    });
    if let Some(run) = open {
        run.end = Some(end);
        run.ended_at_unix = Some(now);
        run.error = error.map(str::to_string);
    }
}

/// One preference, read straight from the file. Not `load_preferences_sync`:
/// that also probes installed CLIs (spawns processes), far too heavy for the
/// scheduler tick.
fn raw_preference(app: &AppHandle, key: &str) -> Option<Value> {
    let contents = std::fs::read_to_string(crate::get_preferences_path(app).ok()?).ok()?;
    let mut prefs = serde_json::from_str::<Value>(&contents).ok()?;
    prefs.get_mut(key).map(Value::take)
}

/// The `desktop_notifications_enabled` preference (default on).
fn desktop_notifications_enabled(app: &AppHandle) -> bool {
    raw_preference(app, "desktop_notifications_enabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

/// Cancel every schedule of a session. Returns whether any existed.
pub fn cancel_session(app: &AppHandle, session_id: &str) -> Result<bool, String> {
    let removed = update(app, |list| {
        let (removed, kept): (Vec<_>, Vec<_>) =
            // An agent schedule belongs to the agent, not to the session the
            // agent had when it was made: it outlives that session.
            list.drain(..)
                .partition(|s| s.session_id == session_id && s.target != ScheduleTarget::Agent);
        *list = kept;
        (!removed.is_empty(), removed)
    })?;
    for schedule in &removed {
        emit_cancelled(app, schedule);
    }
    if !removed.is_empty() {
        emit_changed(app);
    }
    Ok(!removed.is_empty())
}

/// All schedules, soonest first.
pub fn list() -> Vec<Schedule> {
    let mut list = SCHEDULES.lock().unwrap().clone();
    list.sort_by_key(|s| s.fire_at_unix);
    list
}

/// The session's next schedule as a wakeup, for `Session.scheduled_wakeup`.
pub fn next_wakeup_for_session(session_id: &str) -> Option<ScheduledWakeup> {
    SCHEDULES
        .lock()
        .unwrap()
        .iter()
        .filter(|s| s.enabled && s.session_id == session_id)
        .min_by_key(|s| s.fire_at_unix)
        .map(Schedule::to_wakeup)
}

/// Fire every enabled schedule whose `fire_at_unix <= now`: put its prompt
/// into the target session's queue, start the backend queue drain and emit
/// `chat:wakeup_fired` for the UI. One-off schedules are removed, repeating
/// ones move to their next time after now. A missed schedule is skipped when
/// the `schedule_missed_runs` preference says so.
///
/// Called by BackgroundTaskManager every ~10 s.
pub async fn fire_due(app: &AppHandle) {
    let now = now_unix();
    // This runs every 10 s: read the preference only when a run was missed.
    let any_missed = SCHEDULES
        .lock()
        .unwrap()
        .iter()
        .any(|s| s.enabled && is_missed(s, now));
    let skip_missed = any_missed && skip_missed_runs(app);

    let due = match update(app, |list| {
        let due = take_due(list, now, skip_missed);
        (!due.is_empty(), due)
    }) {
        Ok(due) => due,
        Err(e) => {
            log::warn!("schedules::fire_due: failed to update schedules: {e}");
            return;
        }
    };

    if due.is_empty() {
        return;
    }

    log::info!("schedules::fire_due: {} schedule(s) due", due.len());

    for (schedule, run) in due {
        if run {
            let result = fire(app, &schedule).await;
            prune_run_sessions(app, &schedule, &result).await;
            record_fire(app, &schedule, result);
        }
    }
    emit_changed(app);
}

fn is_missed(schedule: &Schedule, now: u64) -> bool {
    now.saturating_sub(schedule.fire_at_unix) > MISSED_AFTER_SECS
}

/// Whether the `schedule_missed_runs` preference says to skip missed runs.
pub(crate) fn skip_missed_runs(app: &AppHandle) -> bool {
    raw_preference(app, "schedule_missed_runs").is_some_and(|v| v == "skip")
}

/// Take the due schedules out of `list`, with whether each should run.
/// Paused schedules are left alone. Repeating schedules stay, moved to their
/// next time after `now` and with the outcome recorded; a rule that no
/// longer parses is dropped.
fn take_due(list: &mut Vec<Schedule>, now: u64, skip_missed: bool) -> Vec<(Schedule, bool)> {
    let mut due = Vec::new();
    let mut kept = Vec::with_capacity(list.len());
    for mut schedule in list.drain(..) {
        if !schedule.enabled || schedule.fire_at_unix > now {
            kept.push(schedule);
            continue;
        }
        let run = !(is_missed(&schedule, now) && skip_missed);
        if let Some(rule) = schedule.recurrence.clone() {
            match next_occurrence(&rule, now) {
                Ok(next) => {
                    let mut next_schedule = schedule.clone();
                    next_schedule.fire_at_unix = next;
                    next_schedule.last_run_unix = Some(now);
                    next_schedule.last_outcome = Some(if run {
                        RunOutcome::Queued
                    } else {
                        RunOutcome::Skipped
                    });
                    next_schedule.last_error = None;
                    if !run {
                        next_schedule.record_run(ScheduleRun::new(now, RunOutcome::Skipped, None));
                    }
                    kept.push(next_schedule);
                }
                Err(e) => log::warn!("schedules: dropping schedule {}: {e}", schedule.id),
            }
        } else if !run {
            // A skipped one-off stays, paused, so the user sees it did not run.
            let mut skipped = schedule.clone();
            skipped.enabled = false;
            skipped.last_run_unix = Some(now);
            skipped.last_outcome = Some(RunOutcome::Skipped);
            skipped.last_error = None;
            skipped.record_run(ScheduleRun::new(now, RunOutcome::Skipped, None));
            kept.push(skipped);
        }
        schedule.last_run_unix = Some(now);
        due.push((schedule, run));
    }
    *list = kept;
    due
}

/// Queue one schedule's prompt into its target and start the drain. A
/// `NewSession` target gets a new session in the worktree first. A repeat
/// whose earlier prompt is still queued adds no copy (#144). Returns the
/// session the prompt went (or would go) into.
const NO_AGENT_SESSION: &str =
    "The agent has no session: it was archived or deleted. Restart the agent in the Agents tab.";

/// An agent schedule as it must run now: with the agent's current session
/// and that session's worktree. Errors when the agent or its session is gone.
pub(crate) fn resolve_agent_target(
    app: &AppHandle,
    schedule: &Schedule,
) -> Result<Schedule, String> {
    let agent_id = schedule
        .agent_id
        .as_deref()
        .ok_or_else(|| "The schedule names no agent".to_string())?;
    if !crate::agents::store::load(app)?
        .iter()
        .any(|a| a.id == agent_id)
    {
        return Err("The agent no longer exists".to_string());
    }
    let session_id = crate::agents::current_session(app, agent_id)?
        .ok_or_else(|| NO_AGENT_SESSION.to_string())?;
    let session = find_session(app, &session_id)?;
    Ok(Schedule {
        session_id,
        worktree_id: session.worktree_id,
        ..schedule.clone()
    })
}

async fn fire(app: &AppHandle, schedule: &Schedule) -> Result<Fired, String> {
    // An agent schedule follows the agent: where it runs is decided now.
    let resolved;
    let schedule = if schedule.target == ScheduleTarget::Agent {
        resolved = resolve_agent_target(app, schedule)?;
        &resolved
    } else {
        schedule
    };
    let worktree_path = resolve_worktree_path(app, &schedule.worktree_id)
        .filter(|path| !path.is_empty())
        .ok_or_else(|| "The worktree no longer exists".to_string())?;
    ensure_not_archived(app, None, &schedule.worktree_id)?;

    let session_id = match schedule.target {
        ScheduleTarget::Session | ScheduleTarget::Agent => schedule.session_id.clone(),
        ScheduleTarget::NewSession => {
            let backend = schedule
                .template
                .as_ref()
                .and_then(|t| t.get("backend"))
                .and_then(Value::as_str)
                .map(str::to_string);
            super::commands::create_session(
                app.clone(),
                schedule.worktree_id.clone(),
                worktree_path.clone(),
                Some(new_session_name(schedule)),
                backend,
                None,
                None,
                None,
                None,
                None,
                None,
            )
            .await?
            .id
        }
    };

    let missing = match &schedule.template {
        Some(template) => {
            super::mcp_resolve::missing_mcp_servers(app, template, &session_id, &worktree_path)
                .await
        }
        None => Vec::new(),
    };
    let queued = enqueue(app, schedule, &session_id, &missing).inspect_err(|e| {
        log::warn!("schedules::fire: failed to enqueue schedule for session={session_id}: {e}");
    })?;
    let Some(queue) = queued else {
        log::info!(
            "schedules::fire: schedule {} still queued in session={session_id}, skipped",
            schedule.id
        );
        // Nudge the drain: the waiting copy runs as soon as the session can.
        super::commands::trigger_backend_queue_drain(
            app.clone(),
            schedule.worktree_id.clone(),
            worktree_path,
            session_id.clone(),
        );
        return Ok(Fired::StillQueued(session_id));
    };

    let _ = app.emit_all(
        "queue:updated",
        &serde_json::json!({ "sessionId": session_id, "queue": queue }),
    );
    super::commands::trigger_backend_queue_drain(
        app.clone(),
        schedule.worktree_id.clone(),
        worktree_path.clone(),
        session_id.clone(),
    );

    let _ = app.emit_all(
        "chat:wakeup_fired",
        &WakeupFiredEvent {
            session_id: session_id.clone(),
            worktree_id: schedule.worktree_id.clone(),
            worktree_path,
            prompt: schedule.prompt.clone(),
            tool_call_id: schedule.to_wakeup().tool_call_id,
            schedule_id: schedule.id.clone(),
        },
    );
    Ok(Fired::Queued(session_id))
}

/// The schedule's name as a run session records it (#174): its name, or the
/// start of its prompt.
fn run_group_name(schedule: &Schedule) -> String {
    if !schedule.name.is_empty() {
        return schedule.name.clone();
    }
    schedule.prompt.trim().chars().take(40).collect()
}

/// After a `NewSession` run: archive the schedule's run sessions beyond the
/// newest `keep_run_sessions` through the normal session archive (which
/// also tells `agents::session_gone`). "Archive retention" deletes them
/// later. Protected runs stay (`run_is_protected`) (#174).
async fn prune_run_sessions(app: &AppHandle, schedule: &Schedule, result: &Result<Fired, String>) {
    let Some(keep) = schedule.keep_run_sessions else {
        return;
    };
    if schedule.target != ScheduleTarget::NewSession || !matches!(result, Ok(Fired::Queued(_))) {
        return;
    }
    let Some(worktree_path) = resolve_worktree_path(app, &schedule.worktree_id) else {
        return;
    };
    let sessions = match storage::load_sessions(app, &worktree_path, &schedule.worktree_id) {
        Ok(loaded) => loaded.sessions,
        Err(e) => {
            log::warn!(
                "schedules: cannot list run sessions of {}: {e}",
                schedule.id
            );
            return;
        }
    };
    let pinned_or_starred = pinned_or_starred_sessions(app);
    let running = super::registry::get_actively_managed_sessions();
    for session in prune_candidates(&sessions, &schedule.id, keep as usize) {
        let metadata = storage::load_metadata(app, &session.id).ok().flatten();
        if run_is_protected(session, metadata.as_ref(), &pinned_or_starred, &running) {
            continue;
        }
        match super::commands::archive_session(
            app.clone(),
            schedule.worktree_id.clone(),
            worktree_path.clone(),
            session.id.clone(),
        )
        .await
        {
            Ok(_) => log::info!(
                "schedules: archived old run session {} of schedule {}",
                session.id,
                schedule.id
            ),
            Err(e) => log::warn!("schedules: cannot archive run session {}: {e}", session.id),
        }
    }
}

/// The schedule's open run sessions past the newest `keep`, newest first.
fn prune_candidates<'a>(
    sessions: &'a [Session],
    schedule_id: &str,
    keep: usize,
) -> Vec<&'a Session> {
    let mut runs: Vec<&Session> = sessions
        .iter()
        .filter(|s| s.archived_at.is_none() && s.schedule_id.as_deref() == Some(schedule_id))
        .collect();
    runs.sort_by_key(|s| std::cmp::Reverse(s.created_at));
    runs.into_iter().skip(keep).collect()
}

/// A run session retention must not archive: it runs, waits for input or
/// has queued prompts, it is pinned or starred, or someone sent a message
/// after the scheduled prompt (more than one run).
fn run_is_protected(
    session: &Session,
    metadata: Option<&SessionMetadata>,
    pinned_or_starred: &HashSet<String>,
    running: &HashSet<String>,
) -> bool {
    let Some(metadata) = metadata else {
        return true;
    };
    running.contains(&session.id)
        || pinned_or_starred.contains(&session.id)
        || metadata.waiting_for_input
        || !metadata.queued_messages.is_empty()
        || metadata.runs.len() > 1
        || metadata
            .runs
            .iter()
            .any(|r| matches!(r.status, RunStatus::Running | RunStatus::Resumable))
}

/// Sessions the user pinned to a project or starred, from `ui-state.json`.
fn pinned_or_starred_sessions(app: &AppHandle) -> HashSet<String> {
    let Some(state) = crate::read_ui_state_file(app) else {
        return HashSet::new();
    };
    let starred = state.starred_sessions.into_iter().map(|s| s.session_id);
    let pinned = state
        .project_canvas_settings
        .into_values()
        .flat_map(|settings| settings.pinned_sessions)
        .map(|s| s.session_id);
    starred.chain(pinned).collect()
}

/// Mark the run sessions of `NewSession` schedules made before #174, from
/// `history`. The schedule's own session (where it was made) is never one
/// of its runs. Sessions already marked are left alone.
fn backfill_run_sessions(app: &AppHandle, schedules: &[Schedule]) -> usize {
    let mut marked = 0;
    for schedule in schedules {
        if schedule.target != ScheduleTarget::NewSession {
            continue;
        }
        let Ok(index) = storage::load_index(app, &schedule.worktree_id) else {
            continue;
        };
        for session_id in backfill_session_ids(schedule) {
            if !index.sessions.iter().any(|s| s.id == session_id) {
                continue;
            }
            let changed = storage::update_metadata_if_exists(app, &session_id, |m| {
                if m.schedule_id.is_some() {
                    return false;
                }
                m.schedule_id = Some(schedule.id.clone());
                m.schedule_name = Some(run_group_name(schedule));
                true
            });
            if changed.unwrap_or(false) {
                marked += 1;
            }
        }
    }
    marked
}

/// The sessions a `NewSession` schedule's history says it created.
fn backfill_session_ids(schedule: &Schedule) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for run in &schedule.history {
        let Some(id) = run.session_id.as_deref() else {
            continue;
        };
        if run.outcome == RunOutcome::Queued
            && id != schedule.session_id
            && !ids.iter().any(|known| known == id)
        {
            ids.push(id.to_string());
        }
    }
    ids
}

/// Name of the session a `NewSession` run creates.
fn new_session_name(schedule: &Schedule) -> String {
    if !schedule.name.is_empty() {
        return schedule.name.clone();
    }
    let prompt: String = schedule.prompt.trim().chars().take(40).collect();
    format!("Scheduled: {prompt}")
}

/// Record how a fire went. A failed fire (session or worktree gone) pauses
/// the schedule and keeps it in the list, also a one-off, so the user sees
/// why it did not run and can fix or delete it.
fn record_fire(app: &AppHandle, schedule: &Schedule, result: Result<Fired, String>) {
    let now = schedule.last_run_unix.unwrap_or_else(now_unix);
    let _ = update(app, |list| {
        apply_fire_result(list, schedule, &result, now);
        (true, ())
    });
}

fn apply_fire_result(
    list: &mut Vec<Schedule>,
    fired: &Schedule,
    result: &Result<Fired, String>,
    now: u64,
) {
    let index = match list.iter().position(|s| s.id == fired.id) {
        Some(index) => index,
        // A one-off that ran is done; one that failed comes back paused. A
        // repeat stays in the list while it fires, so a missing repeat was
        // deleted by the user meanwhile and stays deleted (#123).
        None if result.is_err() && fired.recurrence.is_none() => {
            list.push(fired.clone());
            list.len() - 1
        }
        None => return,
    };
    let schedule = &mut list[index];
    match result {
        Ok(Fired::Queued(session_id)) => {
            schedule.last_session_id = Some(session_id.clone());
            schedule.record_run(ScheduleRun::new(
                now,
                RunOutcome::Queued,
                Some(session_id.clone()),
            ));
        }
        Ok(Fired::StillQueued(session_id)) => {
            schedule.last_outcome = Some(RunOutcome::StillQueued);
            schedule.last_error = None;
            schedule.record_run(ScheduleRun::new(
                now,
                RunOutcome::StillQueued,
                Some(session_id.clone()),
            ));
        }
        Err(e) => {
            log::warn!("schedules: schedule {} failed: {e}", schedule.id);
            schedule.last_outcome = Some(RunOutcome::Failed);
            schedule.last_error = Some(e.clone());
            schedule.enabled = false;
            let mut run = ScheduleRun::new(now, RunOutcome::Failed, None);
            run.error = Some(e.clone());
            schedule.record_run(run);
        }
    }
}

/// Append the schedule's prompt to the session's message queue and return
/// the queue, or `None` when a repeat's earlier prompt is still in it.
/// A session that never sent a message gets its metadata here, as
/// `send_chat_message` would create it. `missing_servers`: MCP servers of the
/// schedule that no longer exist; the prompt says so (#122).
fn enqueue(
    app: &AppHandle,
    schedule: &Schedule,
    session_id: &str,
    missing_servers: &[String],
) -> Result<Option<Vec<Value>>, String> {
    let session = find_session(app, session_id)
        .ok()
        .filter(|s| !deleted_from_index(app, &s.worktree_id, session_id))
        .ok_or_else(|| "The session no longer exists".to_string())?;
    ensure_not_archived(app, session.archived_at, &session.worktree_id)?;
    let default_mode = raw_preference(app, "default_execution_mode")
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "plan".to_string());
    storage::with_metadata_mut(
        app,
        session_id,
        &session.worktree_id,
        &session.name,
        session.order,
        |m| {
            if still_queued(&m.queued_messages, schedule) {
                return Ok(None);
            }
            if schedule.target == ScheduleTarget::NewSession {
                m.schedule_id = Some(schedule.id.clone());
                m.schedule_name = Some(run_group_name(schedule));
            }
            let mut message = queued_message(m, schedule, now_unix());
            cap_to_session_mode(&mut message, m, schedule, &default_mode);
            if !missing_servers.is_empty() {
                message["message"] = Value::from(format!(
                    "{}\n\n{}",
                    schedule.prompt,
                    missing_servers_note(missing_servers)
                ));
            }
            m.queued_messages.push(message);
            Ok(Some(m.queued_messages.clone()))
        },
    )
}

/// `ensure_session_can_run` in words for the Scheduled view, without ids.
fn ensure_not_archived(
    app: &AppHandle,
    session_archived_at: Option<u64>,
    worktree_id: &str,
) -> Result<(), String> {
    if session_archived_at.is_some() {
        return Err("The session is archived. Unarchive it first.".to_string());
    }
    if super::worktree_archived_at(app, worktree_id).is_some() {
        return Err("The worktree is archived. Unarchive it first.".to_string());
    }
    Ok(())
}

/// The run goes on without a server that is gone, and its prompt says so:
/// the user sees it in the chat and the model knows why a tool is missing.
fn missing_servers_note(names: &[String]) -> String {
    format!(
        "(Note from the schedule: MCP server not found: {}. This run goes on without it.)",
        names.join(", ")
    )
}

/// An agent schedule never runs in a higher mode than the session it runs in
/// has now (`default_mode` when the session saved none): the user may have
/// switched it down since the schedule was made (#123). A `NewSession` run has
/// no such session and keeps the mode that was capped when it was made.
fn cap_to_session_mode(
    message: &mut Value,
    metadata: &SessionMetadata,
    schedule: &Schedule,
    default_mode: &str,
) {
    if schedule.origin != ScheduleOrigin::Agent || schedule.target == ScheduleTarget::NewSession {
        return;
    }
    let current = metadata
        .selected_execution_mode
        .as_deref()
        .unwrap_or(default_mode);
    if let Some(mode) = message.get("executionMode").and_then(Value::as_str) {
        message["executionMode"] = Value::from(capped_mode(Some(mode), Some(current)));
    }
}

/// A repeating schedule's earlier prompt still waits in `queue`, so a new
/// copy would stack up while the session cannot run (#144). One-offs
/// always queue.
fn still_queued(queue: &[Value], schedule: &Schedule) -> bool {
    schedule.recurrence.is_some()
        && queue
            .iter()
            .any(|m| m.get("scheduleId").and_then(Value::as_str) == Some(schedule.id.as_str()))
}

/// The worktree's session index lists every session, archived ones too.
/// A session missing from an existing index was deleted (archiving a
/// session that never sent deletes it), even when its metadata is left.
fn deleted_from_index(app: &AppHandle, worktree_id: &str, session_id: &str) -> bool {
    storage::get_index_path(app, worktree_id).is_ok_and(|path| path.exists())
        && storage::load_index(app, worktree_id)
            .is_ok_and(|index| !index.sessions.iter().any(|s| s.id == session_id))
}

/// Build a queued message (frontend `QueuedMessage` shape) for a fired
/// schedule: the session's saved selections, overlaid by the schedule's
/// `template` (the composer's toolbar settings, or the capped mode of an
/// agent schedule). Without a template, settings come only from the
/// session's saved selections; a setting the session never saved stays out, so
/// `send_chat_message` resolves it from the session and preferences instead
/// of a hard-coded default. `scheduleId` lets the drain report the run's end.
fn queued_message(metadata: &SessionMetadata, schedule: &Schedule, now: u64) -> Value {
    let mut message = queued_prompt(metadata, &schedule.prompt, now);
    apply_template(&mut message, schedule.template.as_ref());
    let fields = message.as_object_mut().expect("json object");
    fields.insert("scheduleId".into(), Value::from(schedule.id.clone()));
    message
}

/// Overlay a run template (queued-message fields: backend, model, provider,
/// effortLevel, thinkingLevel, executionMode, …) on a queued message. The
/// template sets the run's settings, never what is sent.
pub(crate) fn apply_template(message: &mut Value, template: Option<&Value>) {
    let (Some(fields), Some(Value::Object(template))) = (message.as_object_mut(), template) else {
        return;
    };
    for (key, value) in template {
        if !matches!(key.as_str(), "id" | "message" | "queuedAt") {
            fields.insert(key.clone(), value.clone());
        }
    }
}

/// A queued message (frontend `QueuedMessage` shape) that sends `prompt`
/// with the session's saved selections. Also what `send_to_agent` queues.
pub(crate) fn queued_prompt(metadata: &SessionMetadata, prompt: &str, now: u64) -> Value {
    let mut message = session_settings(metadata);
    let fields = message.as_object_mut().expect("json object");
    fields.insert("id".into(), Value::from(uuid::Uuid::new_v4().to_string()));
    fields.insert("message".into(), Value::from(prompt));
    fields.insert("queuedAt".into(), Value::from(now.saturating_mul(1000)));
    for key in [
        "pendingImages",
        "pendingFiles",
        "pendingSkills",
        "pendingTextFiles",
    ] {
        fields
            .entry(key)
            .or_insert_with(|| Value::Array(Vec::new()));
    }
    message
}

/// The session's saved toolbar selections as queued-message fields.
fn session_settings(metadata: &SessionMetadata) -> Value {
    let mut message = serde_json::json!({
        "provider": metadata.selected_provider,
        "backend": metadata.backend,
    });
    let fields = message.as_object_mut().expect("json object");
    if let Some(model) = &metadata.selected_model {
        fields.insert("model".into(), Value::from(model.clone()));
    }
    if let Some(mode) = &metadata.selected_execution_mode {
        fields.insert("executionMode".into(), Value::from(mode.clone()));
    }
    if let Some(level) = &metadata.selected_thinking_level {
        fields.insert(
            "thinkingLevel".into(),
            serde_json::to_value(level).unwrap_or_default(),
        );
    }
    if let Some(level) = &metadata.selected_effort_level {
        fields.insert(
            "effortLevel".into(),
            serde_json::to_value(level).unwrap_or_default(),
        );
    }
    message
}

/// Resolve a worktree's filesystem path from its ID via the projects registry.
fn resolve_worktree_path(app: &AppHandle, worktree_id: &str) -> Option<String> {
    let data = crate::projects::storage::load_projects_data(app).ok()?;
    data.find_worktree(worktree_id).map(|w| w.path.clone())
}

/// Load `schedules.json` into memory and move wakeups still stored on
/// session metadata (before `schedules.json` existed) into it. Called once
/// at app startup. Due schedules fire on the next `fire_due()` tick.
pub fn load_all_from_disk(app: &AppHandle) -> Result<usize, String> {
    let from_file = read_file(app)?;
    *SCHEDULES.lock().unwrap() = from_file;

    let migrated = migrate_session_wakeups(app)?;
    let schedules = SCHEDULES.lock().unwrap().clone();
    let marked = backfill_run_sessions(app, &schedules);
    if marked > 0 {
        log::info!("schedules::load_all_from_disk: marked {marked} old run session(s)");
    }
    let loaded = schedules.len();
    log::info!("schedules::load_all_from_disk: loaded {loaded} schedule(s), migrated {migrated}");
    Ok(loaded)
}

/// Move each `SessionMetadata.scheduled_wakeup` into the schedule list as an
/// agent schedule, then clear the field. Safe to run again: a wakeup whose
/// tool call is already in the list is only cleared.
fn migrate_session_wakeups(app: &AppHandle) -> Result<usize, String> {
    let data_dir = storage::get_data_dir(app)?;
    let Ok(read_dir) = std::fs::read_dir(&data_dir) else {
        return Ok(0);
    };

    let mut migrated = 0usize;
    for entry in read_dir.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let Some(session_id) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let Ok(Some(metadata)) = storage::load_metadata(app, &session_id) else {
            continue;
        };
        let Some(wakeup) = metadata.scheduled_wakeup.clone() else {
            continue;
        };

        update(app, |list| {
            let known = list
                .iter()
                .any(|s| s.tool_call_id.as_deref() == Some(wakeup.tool_call_id.as_str()));
            if !known {
                let mut schedule = Schedule::new(
                    ScheduleOrigin::Agent,
                    &metadata.id,
                    &metadata.worktree_id,
                    wakeup.prompt.clone(),
                    wakeup.fire_at_unix,
                    wakeup.scheduled_at_unix,
                );
                schedule.reason = wakeup.reason.clone();
                schedule.tool_call_id = Some(wakeup.tool_call_id.clone());
                list.push(schedule);
            }
            (!known, ())
        })?;
        storage::with_existing_metadata_mut(app, &session_id, |m| m.scheduled_wakeup = None)?;
        migrated += 1;
    }
    Ok(migrated)
}

/// Entry returned by `list_pending`: session context + wakeup payload.
#[derive(Debug, Clone, Serialize)]
pub struct PendingWakeupEntry {
    pub session_id: String,
    pub worktree_id: String,
    pub wakeup: ScheduledWakeup,
}

/// All pending schedules as wakeups. Used by the frontend on mount to hydrate
/// the store, so reloads do not leave historical ScheduleWakeup tool_use
/// blocks stuck in the "pending" state.
pub fn list_pending() -> Vec<PendingWakeupEntry> {
    list()
        .iter()
        .map(|s| PendingWakeupEntry {
            session_id: s.session_id.clone(),
            worktree_id: s.worktree_id.clone(),
            wakeup: s.to_wakeup(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::runtime::RuntimeContext;

    // The in-memory list is process-wide and tests run in parallel, so each
    // test uses its own session ids and only looks at those.

    fn app() -> (tempfile::TempDir, RuntimeContext) {
        let temp = tempfile::tempdir().unwrap();
        let app = RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        (temp, app)
    }

    fn session(app: &RuntimeContext, session_id: &str) {
        storage::with_metadata_mut(app, session_id, "w1", "Session", 0, |_| Ok(())).unwrap();
    }

    fn of_session(session_id: &str) -> Vec<Schedule> {
        list()
            .into_iter()
            .filter(|s| s.session_id == session_id)
            .collect()
    }

    fn on_disk(app: &RuntimeContext, session_id: &str) -> Vec<Schedule> {
        read_file(app)
            .unwrap()
            .into_iter()
            .filter(|s| s.session_id == session_id)
            .collect()
    }

    fn create_simple(
        app: &RuntimeContext,
        session_id: &str,
        prompt: &str,
        fire_at_unix: Option<u64>,
        recurrence: Option<Recurrence>,
    ) -> Result<Schedule, String> {
        create(
            app,
            session_id,
            prompt,
            fire_at_unix,
            recurrence,
            ScheduleOptions::default(),
        )
    }

    fn tool_input(delay: u64) -> Value {
        serde_json::json!({ "delaySeconds": delay, "prompt": "check the build" })
    }

    #[test]
    fn the_delay_is_clamped() {
        let (_temp, app) = app();
        let short = schedule_from_tool_input(&app, "clamp-1", "w1", "t1", &tool_input(10));
        assert_eq!(short.unwrap().delay_seconds, MIN_DELAY_SECS);
        let long = schedule_from_tool_input(&app, "clamp-2", "w1", "t2", &tool_input(100_000));
        assert_eq!(long.unwrap().delay_seconds, MAX_DELAY_SECS);
    }

    /// An MCP config as the composer sends it, with a fake token.
    fn mcp_config(server: &str) -> String {
        serde_json::json!({
            "mcpServers": { server: { "command": "x", "env": { "TOKEN": "SECRET-TOKEN-123" } } }
        })
        .to_string()
    }

    // #122: a file of an older version loses its tokens on load and keeps
    // everything else.
    #[test]
    fn an_old_file_loses_its_mcp_tokens_on_load() {
        let (_temp, app) = app();
        let path = schedules_path(&app).unwrap();
        let mut old = repeating("old-mcp", 100);
        old.template = Some(serde_json::json!({
            "model": "m",
            "mcpConfig": mcp_config("acme-tools"),
        }));
        let plain = repeating("plain", 100);
        private_store::write_list(&path, &[old.clone(), plain.clone()]).unwrap();
        // A write that was cut off left a copy behind.
        std::fs::copy(&path, path.with_extension("tmp")).unwrap();
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .contains("SECRET-TOKEN-123"));

        let loaded = read_file(&app).unwrap();

        old.template = Some(serde_json::json!({
            "model": "m",
            "enabledMcpServers": ["acme-tools"],
        }));
        assert_eq!(loaded, vec![old, plain]);
        for entry in std::fs::read_dir(path.parent().unwrap()).unwrap().flatten() {
            if entry.path().is_file() {
                let text = std::fs::read_to_string(entry.path()).unwrap();
                assert!(!text.contains("SECRET-TOKEN-123"), "{:?}", entry.path());
            }
        }
        assert_eq!(read_file(&app).unwrap(), loaded);
    }

    #[test]
    fn a_new_schedule_stores_server_names_only() {
        let (_temp, app) = app();
        session(&app, "mcp-new");
        let schedule = create(
            &app,
            "mcp-new",
            "p",
            Some(4_000_000_000),
            None,
            ScheduleOptions {
                template: Some(serde_json::json!({ "mcpConfig": mcp_config("acme-tools") })),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(
            schedule.template,
            Some(serde_json::json!({ "enabledMcpServers": ["acme-tools"] }))
        );
        let file = std::fs::read_to_string(schedules_path(&app).unwrap()).unwrap();
        assert!(!file.contains("SECRET-TOKEN-123"));
    }

    // #122: the run gets the token of now, and says when a server is gone.
    #[tokio::test]
    async fn a_run_resolves_its_mcp_servers_when_it_is_sent() {
        use super::super::mcp_resolve::{missing_mcp_servers, queued_mcp_config};
        let (_temp, app) = app();
        session(&app, "mcp-run");
        let worktree = tempfile::tempdir().unwrap();
        let dir = worktree.path().to_str().unwrap();
        let write_token = |token: &str| {
            let config = serde_json::json!({ "mcpServers": { "acme-tools-122": {
                "command": "x", "env": { "TOKEN": token }
            } } });
            std::fs::write(worktree.path().join(".mcp.json"), config.to_string()).unwrap();
        };
        write_token("OLD-TOKEN");
        let mut schedule = repeating("mcp-run", 100);
        schedule.template = Some(serde_json::json!({
            "backend": "claude",
            "enabledMcpServers": ["acme-tools-122", "acme-gone-122"],
        }));
        let template = schedule.template.clone().unwrap();
        let missing = missing_mcp_servers(&app, &template, "mcp-run", dir).await;
        assert_eq!(missing, ["acme-gone-122"]);

        let queue = enqueue(&app, &schedule, "mcp-run", &missing)
            .unwrap()
            .unwrap();
        let text = queue[0]["message"].as_str().unwrap();
        assert!(text.starts_with("p\n\n"));
        assert!(text.contains("MCP server not found: acme-gone-122"));
        assert!(!serde_json::to_string(&queue).unwrap().contains("OLD-TOKEN"));

        // The token rotates while the prompt waits in the queue.
        write_token("NEW-TOKEN");
        let config = queued_mcp_config(&app, &queue[0], "mcp-run", dir)
            .await
            .unwrap();
        assert!(config.contains("NEW-TOKEN"));
        assert!(!config.contains("acme-gone-122"));

        // No server left: an empty config, not the session's servers.
        std::fs::remove_file(worktree.path().join(".mcp.json")).unwrap();
        let config = queued_mcp_config(&app, &queue[0], "mcp-run", dir).await;
        assert_eq!(config.as_deref(), Some(r#"{"mcpServers":{}}"#));
        // A message that names no servers keeps the saved choice.
        let none = queued_mcp_config(&app, &serde_json::json!({}), "mcp-run", dir).await;
        assert_eq!(none, None);
    }

    #[test]
    fn edit_changes_only_the_given_settings() {
        let (_temp, app) = app();
        session(&app, "edit-settings");
        let created = create(
            &app,
            "edit-settings",
            "p",
            None,
            Some(daily_9_berlin()),
            ScheduleOptions {
                template: Some(serde_json::json!({
                    "model": "retired",
                    "executionMode": "build",
                    "pendingFiles": [{ "id": "f" }],
                })),
                ..Default::default()
            },
        )
        .unwrap();
        let change = |settings: Value| {
            let changes = ScheduleEdit {
                prompt: "p".into(),
                target: created.target,
                recurrence: created.recurrence.clone(),
                settings: settings.as_object().cloned(),
                ..Default::default()
            };
            edit(&app, &created.id, changes).unwrap().template
        };

        let edited = change(serde_json::json!({
            "model": "current",
            "enabledMcpServers": ["acme-tools"],
            "message": "never from a client",
            "mcpConfig": mcp_config("acme-tools"),
        }));

        let expected = Some(serde_json::json!({
            "model": "current",
            "executionMode": "build",
            "enabledMcpServers": ["acme-tools"],
            "pendingFiles": [{ "id": "f" }],
        }));
        assert_eq!(edited, expected);
        // An edit without settings keeps them.
        assert_eq!(change(Value::Null), expected);
    }

    // #123: the user switched the session down after the schedule was made.
    #[test]
    fn an_agent_schedule_is_capped_at_the_mode_of_now() {
        let (_temp, app) = app();
        let set_mode = |mode: Option<&str>| {
            storage::with_metadata_mut(&app, "cap-now", "w1", "S", 0, |m| {
                m.selected_execution_mode = mode.map(str::to_string);
                m.queued_messages.clear();
                Ok(())
            })
            .unwrap();
        };
        let mut schedule = repeating("cap-now", 100);
        schedule.origin = ScheduleOrigin::Agent;
        schedule.template = Some(serde_json::json!({ "executionMode": "yolo" }));
        let mode_of_run = |schedule: &Schedule| {
            let queue = enqueue(&app, schedule, "cap-now", &[]).unwrap().unwrap();
            queue[0]["executionMode"].as_str().unwrap().to_string()
        };

        for (now, expected) in [
            (Some("yolo"), "yolo"),
            (Some("build"), "build"),
            (Some("plan"), "plan"),
            // Never saved: the default mode, which the composer shows.
            (None, "plan"),
        ] {
            set_mode(now);
            assert_eq!(mode_of_run(&schedule), expected, "session mode {now:?}");
        }

        // The cap never raises a mode, and a user schedule keeps its own.
        set_mode(Some("yolo"));
        schedule.template = Some(serde_json::json!({ "executionMode": "plan" }));
        assert_eq!(mode_of_run(&schedule), "plan");
        set_mode(Some("plan"));
        schedule.origin = ScheduleOrigin::User;
        schedule.template = Some(serde_json::json!({ "executionMode": "yolo" }));
        assert_eq!(mode_of_run(&schedule), "yolo");
    }

    #[test]
    fn schedules_are_saved_to_disk() {
        let (_temp, app) = app();
        session(&app, "disk-1");
        let schedule = create_simple(&app, "disk-1", "later", Some(4_000_000_000), None).unwrap();

        assert_eq!(on_disk(&app, "disk-1"), vec![schedule.clone()]);
        assert_eq!(of_session("disk-1"), vec![schedule]);
    }

    fn mcp_schedule(app: &RuntimeContext, session_id: &str, prompt: &str) -> Schedule {
        create_for_agent(
            app,
            AgentScheduleRequest {
                caller_session_id: Some(session_id.into()),
                prompt: prompt.into(),
                fire_at_unix: Some(4_000_000_000),
                ..Default::default()
            },
        )
        .unwrap()
    }

    #[test]
    fn a_new_agent_wakeup_replaces_only_the_old_agent_wakeup() {
        let (_temp, app) = app();
        session(&app, "agent-1");
        let user =
            create_simple(&app, "agent-1", "user prompt", Some(4_000_000_000), None).unwrap();
        let mcp = mcp_schedule(&app, "agent-1", "mcp prompt");
        schedule_from_tool_input(&app, "agent-1", "w1", "t1", &tool_input(60)).unwrap();
        schedule_from_tool_input(&app, "agent-1", "w1", "t2", &tool_input(60)).unwrap();

        let schedules = of_session("agent-1");
        assert_eq!(schedules.len(), 3);
        assert!(schedules.contains(&user));
        assert!(schedules.contains(&mcp));
        let wakeups: Vec<_> = schedules
            .iter()
            .filter(|s| s.tool_call_id.is_some())
            .collect();
        assert_eq!(wakeups.len(), 1);
        assert_eq!(wakeups[0].tool_call_id.as_deref(), Some("t2"));
    }

    #[test]
    fn mcp_schedules_never_replace_each_other() {
        let (_temp, app) = app();
        session(&app, "mcp-two");
        let digest = mcp_schedule(&app, "mcp-two", "PR digest");
        let deps = mcp_schedule(&app, "mcp-two", "dependency check");

        let schedules = of_session("mcp-two");
        assert_eq!(schedules.len(), 2);
        assert!(schedules.contains(&digest));
        assert!(schedules.contains(&deps));
    }

    #[test]
    fn a_wakeup_without_a_session_replaces_nothing() {
        let mut first = Schedule::new(ScheduleOrigin::Agent, "", "w1", "a".into(), 1, 0);
        first.tool_call_id = Some("t1".into());
        let mut second = first.clone();
        second.id = "other".into();
        second.tool_call_id = Some("t2".into());
        let mut list = vec![first];

        assert_eq!(take_agent_schedule(&mut list, &second), None);
        assert_eq!(list.len(), 1);
    }

    #[test]
    fn a_session_holds_many_user_schedules() {
        let (_temp, app) = app();
        session(&app, "many-1");
        let later = create_simple(&app, "many-1", "second", Some(4_000_000_200), None).unwrap();
        let sooner = create_simple(&app, "many-1", "first", Some(4_000_000_100), None).unwrap();

        assert_eq!(of_session("many-1"), vec![sooner.clone(), later]);
        assert_eq!(
            next_wakeup_for_session("many-1").unwrap().prompt,
            sooner.prompt
        );
    }

    #[test]
    fn delete_removes_one_schedule() {
        let (_temp, app) = app();
        session(&app, "delete-1");
        let keep = create_simple(&app, "delete-1", "keep", Some(4_000_000_000), None).unwrap();
        let drop = create_simple(&app, "delete-1", "drop", Some(4_000_000_000), None).unwrap();

        assert!(delete(&app, &drop.id).unwrap());
        assert!(!delete(&app, &drop.id).unwrap());
        assert_eq!(of_session("delete-1"), vec![keep.clone()]);
        assert_eq!(on_disk(&app, "delete-1"), vec![keep]);
    }

    #[test]
    fn cancel_session_removes_all_its_schedules() {
        let (_temp, app) = app();
        session(&app, "cancel-1");
        create_simple(&app, "cancel-1", "a", Some(4_000_000_000), None).unwrap();
        create_simple(&app, "cancel-1", "b", Some(4_000_000_000), None).unwrap();

        assert!(cancel_session(&app, "cancel-1").unwrap());
        assert!(of_session("cancel-1").is_empty());
    }

    // A fired schedule must land in the backend queue, so it runs with no
    // window open.
    #[test]
    fn a_fired_schedule_moves_into_the_message_queue() {
        let (_temp, app) = app();
        session(&app, "fire-1");
        let schedule = create_simple(&app, "fire-1", "check the build", Some(0), None).unwrap();

        let queue = enqueue(&app, &schedule, "fire-1", &[]).unwrap().unwrap();

        assert_eq!(queue.len(), 1);
        assert_eq!(queue[0]["message"], "check the build");
        let metadata = storage::load_metadata(&app, "fire-1").unwrap().unwrap();
        assert_eq!(metadata.queued_messages, queue);
    }

    // #144: a session that waits (e.g. for an answer) does not drain its
    // queue; a repeat must not stack one copy per fire meanwhile.
    #[test]
    fn a_repeat_queues_one_copy_until_the_drain_takes_it() {
        let (_temp, app) = app();
        session(&app, "stack-1");
        let repeat = create_simple(
            &app,
            "stack-1",
            "scheduled check",
            None,
            Some(daily_9_berlin()),
        )
        .unwrap();

        assert_eq!(
            enqueue(&app, &repeat, "stack-1", &[])
                .unwrap()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(enqueue(&app, &repeat, "stack-1", &[]).unwrap(), None);
        assert_eq!(enqueue(&app, &repeat, "stack-1", &[]).unwrap(), None);
        let metadata = storage::load_metadata(&app, "stack-1").unwrap().unwrap();
        assert_eq!(metadata.queued_messages.len(), 1);

        // The drain took the copy: the next fire queues again.
        storage::with_metadata_mut(&app, "stack-1", "w1", "Session", 0, |m| {
            m.queued_messages.clear();
            Ok(())
        })
        .unwrap();
        assert_eq!(
            enqueue(&app, &repeat, "stack-1", &[])
                .unwrap()
                .unwrap()
                .len(),
            1
        );
    }

    fn run_session(id: &str, schedule_id: Option<&str>, created_at: u64) -> Session {
        let mut session = Session::new(id.to_string(), 0, Default::default());
        session.id = id.to_string();
        session.created_at = created_at;
        session.schedule_id = schedule_id.map(str::to_string);
        session
    }

    fn finished_run_metadata(id: &str) -> SessionMetadata {
        let mut metadata = SessionMetadata::new(id.to_string(), "w1".into(), id.into(), 0);
        metadata.runs.push(
            serde_json::from_value(serde_json::json!({
                "run_id": "run-1",
                "user_message_id": "user-1",
                "user_message": "prompt",
                "started_at": 1,
                "status": "completed",
            }))
            .unwrap(),
        );
        metadata
    }

    // #174: a run session records its schedule, so the lists can group it.
    #[test]
    fn a_new_session_run_records_its_schedule_but_a_session_target_does_not() {
        let (_temp, app) = app();
        session(&app, "mark-own");
        session(&app, "mark-run");
        let mut daily = create(
            &app,
            "mark-own",
            "write the report",
            None,
            Some(daily_9_berlin()),
            ScheduleOptions {
                name: Some("Daily report".into()),
                target: ScheduleTarget::NewSession,
                ..Default::default()
            },
        )
        .unwrap();

        enqueue(&app, &daily, "mark-run", &[]).unwrap().unwrap();
        let run = storage::load_metadata(&app, "mark-run").unwrap().unwrap();
        assert_eq!(run.schedule_id.as_deref(), Some(daily.id.as_str()));
        assert_eq!(run.schedule_name.as_deref(), Some("Daily report"));
        assert_eq!(run.to_session().schedule_id, run.schedule_id);

        daily.target = ScheduleTarget::Session;
        enqueue(&app, &daily, "mark-own", &[]).unwrap().unwrap();
        let own = storage::load_metadata(&app, "mark-own").unwrap().unwrap();
        assert_eq!(own.schedule_id, None);
    }

    #[test]
    fn keep_run_sessions_is_stored_and_zero_means_all() {
        let (_temp, app) = app();
        session(&app, "keep-1");
        let options = |keep| ScheduleOptions {
            target: ScheduleTarget::NewSession,
            keep_run_sessions: keep,
            ..Default::default()
        };
        let kept = create(
            &app,
            "keep-1",
            "p",
            Some(4_000_000_000),
            None,
            options(Some(5)),
        );
        assert_eq!(kept.unwrap().keep_run_sessions, Some(5));
        let zero = create(
            &app,
            "keep-1",
            "p",
            Some(4_000_000_000),
            None,
            options(Some(0)),
        );
        assert_eq!(zero.unwrap().keep_run_sessions, None);

        let edited = edit(
            &app,
            &of_session("keep-1")[0].id,
            ScheduleEdit {
                prompt: "p".into(),
                target: ScheduleTarget::NewSession,
                fire_at_unix: Some(4_000_000_000),
                keep_run_sessions: Some(20),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(edited.keep_run_sessions, Some(20));
        assert_eq!(on_disk(&app, "keep-1")[0].keep_run_sessions, Some(20));
    }

    #[test]
    fn prune_keeps_the_newest_runs_of_this_schedule_only() {
        let mut archived = run_session("old-archived", Some("daily"), 1);
        archived.archived_at = Some(5);
        let sessions = vec![
            run_session("run-1", Some("daily"), 10),
            run_session("run-3", Some("daily"), 30),
            run_session("regular", None, 5),
            run_session("other", Some("weekly"), 2),
            run_session("run-2", Some("daily"), 20),
            archived,
        ];

        let ids = |keep| {
            prune_candidates(&sessions, "daily", keep)
                .iter()
                .map(|s| s.id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(1), ["run-2", "run-1"]);
        assert_eq!(ids(2), ["run-1"]);
        assert!(ids(3).is_empty());
    }

    #[test]
    fn prune_skips_runs_someone_works_in() {
        let none = HashSet::new();
        let session = run_session("r", Some("daily"), 1);
        let done = finished_run_metadata("r");
        assert!(!run_is_protected(&session, Some(&done), &none, &none));

        let only = HashSet::from(["r".to_string()]);
        assert!(
            run_is_protected(&session, Some(&done), &only, &none),
            "pinned or starred"
        );
        assert!(
            run_is_protected(&session, Some(&done), &none, &only),
            "running"
        );
        assert!(run_is_protected(&session, None, &none, &none), "unknown");

        let mut waiting = done.clone();
        waiting.waiting_for_input = true;
        assert!(run_is_protected(&session, Some(&waiting), &none, &none));

        let mut replied = done.clone();
        replied.runs.push(replied.runs[0].clone());
        assert!(run_is_protected(&session, Some(&replied), &none, &none));

        let mut queued = done.clone();
        queued
            .queued_messages
            .push(serde_json::json!({ "message": "more" }));
        assert!(run_is_protected(&session, Some(&queued), &none, &none));

        let mut live = done;
        live.runs[0].status = RunStatus::Running;
        assert!(run_is_protected(&session, Some(&live), &none, &none));
    }

    #[test]
    fn backfill_marks_history_runs_but_not_the_schedule_session() {
        let (_temp, app) = app();
        let mut daily = Schedule::new(ScheduleOrigin::User, "bf-own", "bf-wt", "p".into(), 0, 0);
        daily.name = "Daily report".into();
        daily.target = ScheduleTarget::NewSession;
        for (at, id) in [
            (1, "bf-run-1"),
            (2, "bf-own"),
            (3, "bf-run-2"),
            (4, "bf-gone"),
        ] {
            daily.record_run(ScheduleRun::new(at, RunOutcome::Queued, Some(id.into())));
        }
        daily.record_run(ScheduleRun::new(
            5,
            RunOutcome::StillQueued,
            Some("bf-run-1".into()),
        ));
        assert_eq!(
            backfill_session_ids(&daily),
            ["bf-run-1", "bf-run-2", "bf-gone"]
        );

        for id in ["bf-own", "bf-run-1", "bf-run-2"] {
            storage::with_metadata_mut(&app, id, "bf-wt", id, 0, |_| Ok(())).unwrap();
            storage::with_index_mut(&app, "bf-wt", |index| {
                index.sessions.push(super::super::types::SessionIndexEntry {
                    id: id.into(),
                    name: id.into(),
                    order: 0,
                    message_count: 1,
                    archived_at: None,
                });
                Ok(())
            })
            .unwrap();
        }
        // Already marked by another schedule: left alone.
        storage::update_metadata_if_exists(&app, "bf-run-2", |m| {
            m.schedule_id = Some("other".into());
            true
        })
        .unwrap();

        assert_eq!(backfill_run_sessions(&app, &[daily.clone()]), 1);
        assert_eq!(
            backfill_run_sessions(&app, &[daily.clone()]),
            0,
            "idempotent"
        );
        let mark = |id| {
            storage::load_metadata(&app, id)
                .unwrap()
                .unwrap()
                .schedule_id
        };
        assert_eq!(mark("bf-run-1").as_deref(), Some(daily.id.as_str()));
        assert_eq!(mark("bf-run-2").as_deref(), Some("other"));
        assert_eq!(mark("bf-own"), None);
    }

    #[test]
    fn a_one_off_queues_next_to_a_waiting_copy() {
        let (_temp, app) = app();
        session(&app, "stack-2");
        let once = create_simple(&app, "stack-2", "a", Some(4_000_000_000), None).unwrap();
        enqueue(&app, &once, "stack-2", &[]).unwrap().unwrap();
        assert_eq!(
            enqueue(&app, &once, "stack-2", &[]).unwrap().unwrap().len(),
            2
        );
    }

    #[test]
    fn a_session_wakeup_moves_into_the_list_once() {
        let (_temp, app) = app();
        let wakeup = ScheduledWakeup {
            fire_at_unix: 4_000_000_000,
            scheduled_at_unix: 3_999_999_000,
            delay_seconds: 1000,
            prompt: "old wakeup".into(),
            reason: String::new(),
            tool_call_id: "migrate-tool-1".into(),
        };
        storage::with_metadata_mut(&app, "migrate-1", "w1", "Session", 0, |m| {
            m.scheduled_wakeup = Some(wakeup.clone());
            Ok(())
        })
        .unwrap();

        migrate_session_wakeups(&app).unwrap();
        // A second start must not add it twice.
        storage::with_existing_metadata_mut(&app, "migrate-1", |m| {
            m.scheduled_wakeup = Some(wakeup.clone())
        })
        .unwrap();
        migrate_session_wakeups(&app).unwrap();

        let schedules = of_session("migrate-1");
        assert_eq!(schedules.len(), 1);
        assert_eq!(schedules[0].to_wakeup(), wakeup);
        assert_eq!(on_disk(&app, "migrate-1"), schedules);
        let metadata = storage::load_metadata(&app, "migrate-1").unwrap().unwrap();
        assert!(metadata.scheduled_wakeup.is_none());
    }

    // No hard-coded model or mode: an unset setting stays out so the send
    // resolves it from the session, never as 'sonnet' / 'yolo'.
    #[test]
    fn the_queued_message_only_carries_saved_session_settings() {
        let mut metadata = SessionMetadata::new("s1".into(), "w1".into(), "Session".into(), 0);
        let schedule = repeating("q", 0);
        let bare = queued_message(&metadata, &schedule, 7);
        assert!(bare.get("model").is_none());
        assert!(bare.get("executionMode").is_none());
        assert!(bare.get("thinkingLevel").is_none());
        assert_eq!(bare["queuedAt"], 7000);

        metadata.selected_model = Some("claude-opus-4-8".into());
        metadata.selected_execution_mode = Some("plan".into());
        let saved = queued_message(&metadata, &schedule, 7);
        assert_eq!(saved["model"], "claude-opus-4-8");
        assert_eq!(saved["executionMode"], "plan");
    }

    fn daily_9_berlin() -> Recurrence {
        Recurrence {
            cron: "0 9 * * *".into(),
            tz: "Europe/Berlin".into(),
        }
    }

    fn unix(rfc3339: &str) -> u64 {
        chrono::DateTime::parse_from_rfc3339(rfc3339)
            .unwrap()
            .timestamp() as u64
    }

    fn repeating(id: &str, fire_at_unix: u64) -> Schedule {
        let mut schedule =
            Schedule::new(ScheduleOrigin::User, "s", "w", "p".into(), fire_at_unix, 0);
        schedule.id = id.into();
        schedule.recurrence = Some(daily_9_berlin());
        schedule
    }

    #[test]
    fn daily_at_nine_stays_at_nine_across_dst() {
        // Berlin leaves summer time on 2026-10-25: 09:00 is 07:00 UTC
        // before, 08:00 UTC after.
        let before = next_occurrence(&daily_9_berlin(), unix("2026-10-24T10:00:00Z")).unwrap();
        assert_eq!(before, unix("2026-10-25T08:00:00Z"));
        let summer = next_occurrence(&daily_9_berlin(), unix("2026-10-23T10:00:00Z")).unwrap();
        assert_eq!(summer, unix("2026-10-24T07:00:00Z"));
        // Spring forward, 2026-03-29.
        let spring = next_occurrence(&daily_9_berlin(), unix("2026-03-28T10:00:00Z")).unwrap();
        assert_eq!(spring, unix("2026-03-29T07:00:00Z"));
    }

    #[test]
    fn weekdays_skip_the_weekend() {
        let rule = Recurrence {
            cron: "30 8 * * 1-5".into(),
            tz: "UTC".into(),
        };
        // Friday 2026-10-23 after 08:30 -> Monday 2026-10-26.
        let next = next_occurrence(&rule, unix("2026-10-23T09:00:00Z")).unwrap();
        assert_eq!(next, unix("2026-10-26T08:30:00Z"));
    }

    #[test]
    fn a_bad_pattern_or_zone_is_an_error() {
        let bad_cron = Recurrence {
            cron: "not cron".into(),
            tz: "UTC".into(),
        };
        assert!(next_occurrence(&bad_cron, 0).is_err());
        let bad_tz = Recurrence {
            cron: "0 9 * * *".into(),
            tz: "Mars/Olympus".into(),
        };
        assert!(next_occurrence(&bad_tz, 0).is_err());
    }

    #[test]
    fn a_due_one_off_leaves_the_list() {
        let mut one_off = repeating("one", 100);
        one_off.recurrence = None;
        let mut list = vec![one_off, repeating("later", 10_000)];

        let due = take_due(&mut list, 150, false);

        assert_eq!(due.len(), 1);
        assert_eq!(due[0].0.id, "one");
        assert!(due[0].1);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "later");
    }

    #[test]
    fn a_due_repeating_schedule_moves_to_its_next_time() {
        let now = unix("2026-10-26T07:00:30Z"); // 08:00:30 Berlin
        let mut list = vec![repeating("daily", unix("2026-10-26T08:00:00Z") - 3600)];

        let due = take_due(&mut list, now, false);

        assert_eq!(due.len(), 1);
        assert!(due[0].1);
        assert_eq!(list[0].fire_at_unix, unix("2026-10-26T08:00:00Z"));
        assert_eq!(list[0].last_run_unix, Some(now));
        assert_eq!(list[0].last_outcome, Some(RunOutcome::Queued));
    }

    // Off for three days: the daily schedule runs once (or not), never three
    // times, and its next time is after now.
    #[test]
    fn a_missed_schedule_runs_once_or_is_skipped() {
        let now = unix("2026-10-26T12:00:00Z");
        let three_days_ago = unix("2026-10-23T07:00:00Z");

        let mut list = vec![repeating("daily", three_days_ago)];
        let due = take_due(&mut list, now, false);
        assert_eq!(due.len(), 1);
        assert!(due[0].1);
        assert!(list[0].fire_at_unix > now);

        let mut list = vec![repeating("daily", three_days_ago)];
        let due = take_due(&mut list, now, true);
        assert_eq!(due.len(), 1);
        assert!(!due[0].1);
        assert_eq!(list[0].last_outcome, Some(RunOutcome::Skipped));
        assert!(list[0].fire_at_unix > now);
    }

    #[test]
    fn a_skipped_one_off_stays_paused() {
        let now = unix("2026-10-26T12:00:00Z");
        let mut one_off = repeating("once", unix("2026-10-26T09:00:00Z"));
        one_off.recurrence = None;

        let mut list = vec![one_off.clone()];
        let due = take_due(&mut list, now, true);
        assert!(!due[0].1);
        assert_eq!(list.len(), 1);
        assert!(!list[0].enabled);
        assert_eq!(list[0].last_outcome, Some(RunOutcome::Skipped));
        assert_eq!(list[0].last_run_unix, Some(now));

        let mut list = vec![one_off];
        take_due(&mut list, now, false);
        assert!(list.is_empty());
    }

    #[test]
    fn a_schedule_caught_by_the_poll_is_not_missed() {
        let mut list = vec![repeating("daily", 1_000)];
        let due = take_due(&mut list, 1_000 + 30, true);
        assert!(due[0].1);
    }

    #[test]
    fn create_with_a_repeat_rule_starts_at_the_next_match() {
        let (_temp, app) = app();
        session(&app, "repeat-1");
        let schedule =
            create_simple(&app, "repeat-1", "daily", None, Some(daily_9_berlin())).unwrap();
        assert!(schedule.fire_at_unix > now_unix());
        assert_eq!(
            schedule.fire_at_unix,
            next_occurrence(&daily_9_berlin(), schedule.created_at_unix).unwrap()
        );
    }

    // The composer's toolbar snapshot wins over the session's saved
    // settings; the prompt and a fresh id always come from the schedule.
    #[test]
    fn a_template_carries_the_composer_settings() {
        let mut metadata = SessionMetadata::new("s1".into(), "w1".into(), "Session".into(), 0);
        metadata.selected_model = Some("saved-model".into());
        let mut schedule = repeating("tpl", 0);
        schedule.prompt = "run the checks".into();
        schedule.template = Some(serde_json::json!({
            "id": "old",
            "message": "stale",
            "model": "claude-fable-5",
            "backend": "claude",
            "executionMode": "yolo",
            "enabledMcpServers": ["acme-tools"],
            "pendingFiles": [{ "id": "f", "relativePath": "a.rs" }],
        }));

        let message = queued_message(&metadata, &schedule, 7);

        assert_eq!(message["model"], "claude-fable-5");
        assert_eq!(message["executionMode"], "yolo");
        assert_eq!(
            message["enabledMcpServers"],
            serde_json::json!(["acme-tools"])
        );
        assert_eq!(message["message"], "run the checks");
        assert_eq!(message["scheduleId"], "tpl");
        assert_ne!(message["id"], "old");
        assert_eq!(message["pendingFiles"].as_array().unwrap().len(), 1);
        assert_eq!(message["pendingImages"], serde_json::json!([]));
    }

    #[test]
    fn a_paused_schedule_does_not_fire() {
        let mut paused = repeating("paused", 100);
        paused.enabled = false;
        let mut list = vec![paused];

        assert!(take_due(&mut list, 10_000, false).is_empty());
        assert_eq!(list[0].fire_at_unix, 100);
    }

    // A one-off whose session is gone must not vanish: it comes back
    // paused with the reason, so the Scheduled view can show it.
    #[test]
    fn a_failed_one_off_comes_back_paused() {
        let mut one_off = repeating("gone", 100);
        one_off.recurrence = None;
        let mut list = Vec::new();

        apply_fire_result(
            &mut list,
            &one_off,
            &Err("The session no longer exists".into()),
            50,
        );

        assert_eq!(list.len(), 1);
        assert!(!list[0].enabled);
        assert_eq!(list[0].last_outcome, Some(RunOutcome::Failed));
        assert_eq!(
            list[0].last_error.as_deref(),
            Some("The session no longer exists")
        );
    }

    #[test]
    fn a_deleted_repeat_that_fails_stays_deleted() {
        let fired = repeating("deleted", 100);
        let mut list = Vec::new();

        apply_fire_result(
            &mut list,
            &fired,
            &Err("The session no longer exists".into()),
            50,
        );

        assert!(list.is_empty());
    }

    #[test]
    fn a_failed_repeat_that_still_exists_is_paused() {
        let mut list = vec![repeating("still-there", 10_000)];
        let fired = list[0].clone();

        apply_fire_result(
            &mut list,
            &fired,
            &Err("The worktree no longer exists".into()),
            50,
        );

        assert_eq!(list.len(), 1);
        assert!(!list[0].enabled);
        assert_eq!(list[0].last_outcome, Some(RunOutcome::Failed));
    }

    // Run now takes a one-off out of the list before it fires, so the
    // scheduler tick cannot take it too.
    #[test]
    fn run_now_takes_a_one_off_out_once() {
        let mut one_off = repeating("once", 100);
        one_off.recurrence = None;
        let mut list = vec![one_off.clone()];

        assert_eq!(take_for_run_now(&mut list, "once"), Some(one_off));
        assert!(list.is_empty());
        assert!(take_due(&mut list, 10_000, false).is_empty());
        assert_eq!(take_for_run_now(&mut list, "once"), None);
    }

    #[test]
    fn run_now_keeps_a_repeat_in_the_list() {
        let repeat = repeating("rep-now", 10_000);
        let mut list = vec![repeat.clone()];

        assert_eq!(take_for_run_now(&mut list, "rep-now"), Some(repeat.clone()));
        assert_eq!(list, vec![repeat]);
    }

    #[test]
    fn a_repeating_run_records_its_session() {
        let mut list = vec![repeating("rep", 10_000)];
        let fired = list[0].clone();
        apply_fire_result(
            &mut list,
            &fired,
            &Ok(Fired::Queued("new-session".into())),
            50,
        );
        assert_eq!(list[0].last_session_id.as_deref(), Some("new-session"));
        assert!(list[0].enabled);
    }

    // #144: a repeat whose prompt still waits in the queue adds no copy;
    // once the drain took it, the next fire queues again.
    #[test]
    fn a_repeat_does_not_stack_while_its_copy_is_queued() {
        let metadata = SessionMetadata::new("s".into(), "w".into(), "Session".into(), 0);
        let schedule = repeating("rep", 0);
        let mut queue = vec![serde_json::json!({ "id": "other", "message": "hi" })];
        assert!(!still_queued(&queue, &schedule));

        queue.push(queued_message(&metadata, &schedule, 1));
        assert!(still_queued(&queue, &schedule));

        queue.retain(|m| m["scheduleId"] != "rep");
        assert!(!still_queued(&queue, &schedule));
    }

    #[test]
    fn a_one_off_always_queues() {
        let metadata = SessionMetadata::new("s".into(), "w".into(), "Session".into(), 0);
        let mut one_off = repeating("once", 0);
        one_off.recurrence = None;
        let queue = vec![queued_message(&metadata, &one_off, 1)];
        assert!(!still_queued(&queue, &one_off));
    }

    #[test]
    fn a_still_queued_repeat_is_recorded_as_skipped_and_keeps_running() {
        let mut list = vec![repeating("rep", 10_000)];
        list[0].last_session_id = Some("s".into());
        let fired = list[0].clone();
        apply_fire_result(&mut list, &fired, &Ok(Fired::StillQueued("s".into())), 50);
        assert_eq!(list[0].last_outcome, Some(RunOutcome::StillQueued));
        assert_eq!(list[0].last_error, None);
        assert!(list[0].enabled);
        assert_eq!(list[0].fire_at_unix, 10_000);
        assert_eq!(
            serde_json::to_value(RunOutcome::StillQueued).unwrap(),
            "still_queued"
        );
    }

    #[test]
    fn a_step_that_does_not_divide_the_hour_gets_a_hint() {
        let hint = cron_step_hint("*/45 * * * *").unwrap();
        assert!(hint.contains("minutes 0, 45 of every hour"), "{hint}");
        assert!(hint.contains("45 minutes apart, then 15"), "{hint}");
        let hours = cron_step_hint("0 */5 * * *").unwrap();
        assert!(
            hours.contains("hours 0, 5, 10, 15, 20 of every day"),
            "{hours}"
        );
        assert!(hours.contains("then 4 to the next day"), "{hours}");
    }

    #[test]
    fn a_step_that_divides_gets_no_hint() {
        for cron in ["*/15 * * * *", "0 */6 * * *", "0 9 * * 1-5", "5,50 * * * *"] {
            assert_eq!(cron_step_hint(cron), None, "{cron}");
        }
    }

    // Older schedules.json files have none of the new fields.
    #[test]
    fn an_old_schedule_file_still_loads() {
        let old = serde_json::json!({
            "id": "x", "origin": "user", "session_id": "s", "worktree_id": "w",
            "prompt": "p", "fire_at_unix": 1, "created_at_unix": 0
        });
        let schedule: Schedule = serde_json::from_value(old).unwrap();
        assert!(schedule.enabled);
        assert_eq!(schedule.target, ScheduleTarget::Session);
        assert!(schedule.template.is_none());
    }

    #[test]
    fn create_keeps_the_target_template_and_name() {
        let (_temp, app) = app();
        session(&app, "opts-1");
        let schedule = create(
            &app,
            "opts-1",
            "nightly",
            None,
            Some(daily_9_berlin()),
            ScheduleOptions {
                name: Some("  Nightly check ".into()),
                target: ScheduleTarget::NewSession,
                template: Some(serde_json::json!({ "model": "m" })),
                keep_run_sessions: None,
            },
        )
        .unwrap();
        assert_eq!(schedule.name, "Nightly check");
        assert_eq!(schedule.target, ScheduleTarget::NewSession);
        assert_eq!(schedule.template, Some(serde_json::json!({ "model": "m" })));
        assert_eq!(on_disk(&app, "opts-1"), vec![schedule]);
    }

    #[test]
    fn resume_moves_a_repeating_schedule_past_now() {
        let now = unix("2026-10-26T12:00:00Z");
        let mut schedule = repeating("resume", unix("2026-10-20T07:00:00Z"));
        apply_enabled(&mut schedule, false, now);
        assert!(!schedule.enabled);

        schedule.last_error = Some("old".into());
        apply_enabled(&mut schedule, true, now);
        assert!(schedule.enabled);
        assert!(schedule.last_error.is_none());
        assert_eq!(schedule.fire_at_unix, unix("2026-10-27T08:00:00Z"));

        let mut one_off = repeating("resume-once", 100);
        one_off.recurrence = None;
        apply_enabled(&mut one_off, true, now);
        assert_eq!(one_off.fire_at_unix, now);
    }

    #[test]
    fn edit_changes_prompt_target_and_time() {
        let (_temp, app) = app();
        session(&app, "edit-1");
        let once = create_simple(&app, "edit-1", "old", Some(4_000_000_000), None).unwrap();
        let edited = edit(
            &app,
            &once.id,
            ScheduleEdit {
                prompt: " new prompt ".into(),
                name: "Renamed".into(),
                target: ScheduleTarget::NewSession,
                fire_at_unix: Some(4_000_000_500),
                // Ignored: a one-off stays a one-off.
                recurrence: Some(daily_9_berlin()),
                keep_run_sessions: None,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(edited.prompt, "new prompt");
        assert_eq!(edited.name, "Renamed");
        assert_eq!(edited.target, ScheduleTarget::NewSession);
        assert_eq!(edited.fire_at_unix, 4_000_000_500);
        assert!(edited.recurrence.is_none());
        assert_eq!(on_disk(&app, "edit-1"), vec![edited]);

        assert!(edit(
            &app,
            "missing",
            ScheduleEdit {
                prompt: "p".into(),
                ..Default::default()
            }
        )
        .is_err());
    }

    #[test]
    fn edit_changes_a_repeat_rule() {
        let (_temp, app) = app();
        session(&app, "edit-2");
        let daily = create_simple(&app, "edit-2", "d", None, Some(daily_9_berlin())).unwrap();
        let weekly = Recurrence {
            cron: "0 9 * * 1".into(),
            tz: "Europe/Berlin".into(),
        };
        let edited = edit(
            &app,
            &daily.id,
            ScheduleEdit {
                prompt: "d".into(),
                recurrence: Some(weekly.clone()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(edited.recurrence, Some(weekly));
    }

    #[test]
    fn an_agent_never_raises_the_mode() {
        assert_eq!(capped_mode(Some("plan"), Some("yolo")), "plan");
        assert_eq!(capped_mode(Some("yolo"), Some("build")), "build");
        assert_eq!(capped_mode(Some("yolo"), Some("yolo")), "yolo");
        assert_eq!(capped_mode(Some("build"), None), "build");
        assert_eq!(capped_mode(None, Some("yolo")), "yolo");
        assert_eq!(capped_mode(None, None), "plan");
    }

    #[test]
    fn an_agent_schedule_runs_in_the_lower_mode() {
        let (_temp, app) = app();
        storage::with_metadata_mut(&app, "agent-caller", "w1", "Caller", 0, |m| {
            m.selected_execution_mode = Some("build".into());
            Ok(())
        })
        .unwrap();
        storage::with_metadata_mut(&app, "agent-target", "w1", "Target", 0, |m| {
            m.selected_execution_mode = Some("yolo".into());
            m.selected_model = Some("saved-model".into());
            Ok(())
        })
        .unwrap();

        let schedule = create_for_agent(
            &app,
            AgentScheduleRequest {
                caller_session_id: Some("agent-caller".into()),
                session_id: Some("agent-target".into()),
                prompt: "check later".into(),
                fire_at_unix: Some(4_000_000_000),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(schedule.origin, ScheduleOrigin::Agent);
        assert_eq!(schedule.target, ScheduleTarget::Session);
        assert_eq!(schedule.session_id, "agent-target");
        let metadata = storage::load_metadata(&app, "agent-target")
            .unwrap()
            .unwrap();
        let message = queued_message(&metadata, &schedule, 1);
        // Capped to the caller's build; the target's model is kept.
        assert_eq!(message["executionMode"], "build");
        assert_eq!(message["model"], "saved-model");
    }

    #[test]
    fn an_agent_schedule_needs_a_future_time_and_a_target() {
        let (_temp, app) = app();
        let past = create_for_agent(
            &app,
            AgentScheduleRequest {
                session_id: Some("nobody".into()),
                prompt: "p".into(),
                fire_at_unix: Some(1),
                ..Default::default()
            },
        );
        assert!(past.unwrap_err().contains("past"));
        let no_target = create_for_agent(
            &app,
            AgentScheduleRequest {
                prompt: "p".into(),
                fire_at_unix: Some(4_000_000_000),
                ..Default::default()
            },
        );
        assert!(no_target.is_err());
    }

    #[test]
    fn a_failed_send_is_recorded_and_keeps_the_schedule_on() {
        let (_temp, app) = app();
        session(&app, "send-fail");
        let daily = create_simple(&app, "send-fail", "d", None, Some(daily_9_berlin())).unwrap();

        scheduled_run_finished(
            &app,
            &daily.id,
            "send-fail",
            "w1",
            Some("model retired"),
            false,
        );

        let stored = of_session("send-fail").pop().unwrap();
        assert!(stored.enabled);
        assert_eq!(stored.last_outcome, Some(RunOutcome::Failed));
        assert_eq!(stored.last_error.as_deref(), Some("model retired"));
    }

    // A session that never sent a message exists only in its worktree
    // index; scheduling into it must work and the fire creates its metadata.
    #[test]
    fn a_never_sent_session_can_be_scheduled_and_fired() {
        let (_temp, app) = app();
        let index = storage::load_index(&app, "fresh-wt").unwrap();
        let session_id = index.sessions[0].id.clone();
        assert!(storage::load_metadata(&app, &session_id).unwrap().is_none());

        let schedule =
            create_simple(&app, &session_id, "first prompt", Some(4_000_000_000), None).unwrap();
        assert_eq!(schedule.worktree_id, "fresh-wt");

        let queue = enqueue(&app, &schedule, &session_id, &[]).unwrap().unwrap();
        assert_eq!(queue[0]["message"], "first prompt");
        let metadata = storage::load_metadata(&app, &session_id).unwrap().unwrap();
        assert_eq!(metadata.worktree_id, "fresh-wt");
        assert_eq!(metadata.name, "Session 1");
    }

    #[test]
    fn a_deleted_session_is_not_brought_back() {
        // Archiving a session that never sent deletes it from the index, but
        // its metadata stays on disk.
        let (_temp, app) = app();
        session(&app, "deleted-1");
        let schedule =
            create_simple(&app, "deleted-1", "later", Some(4_000_000_000), None).unwrap();
        storage::load_index(&app, "w1").unwrap();

        assert_eq!(
            enqueue(&app, &schedule, "deleted-1", &[]).unwrap_err(),
            "The session no longer exists"
        );
        let metadata = storage::load_metadata(&app, "deleted-1").unwrap().unwrap();
        assert!(metadata.queued_messages.is_empty());
    }

    #[test]
    fn a_paused_schedule_does_not_mark_the_session_scheduled() {
        let (_temp, app) = app();
        session(&app, "paused-mark-1");
        let schedule =
            create_simple(&app, "paused-mark-1", "later", Some(4_000_000_000), None).unwrap();
        assert!(next_wakeup_for_session("paused-mark-1").is_some());

        set_enabled(&app, &schedule.id, false).unwrap();
        assert!(next_wakeup_for_session("paused-mark-1").is_none());
    }

    #[test]
    fn each_fire_is_recorded_in_the_history() {
        let mut list = vec![repeating("hist", 10_000)];
        let fired = list[0].clone();
        apply_fire_result(&mut list, &fired, &Ok(Fired::Queued("s1".into())), 100);
        apply_fire_result(&mut list, &fired, &Ok(Fired::StillQueued("s1".into())), 200);
        apply_fire_result(&mut list, &fired, &Err("gone".into()), 300);

        let history = &list[0].history;
        assert_eq!(history.len(), 3);
        assert_eq!(
            history[0],
            ScheduleRun::new(100, RunOutcome::Queued, Some("s1".into()))
        );
        assert_eq!(history[1].outcome, RunOutcome::StillQueued);
        assert_eq!(history[2].outcome, RunOutcome::Failed);
        assert_eq!(history[2].error.as_deref(), Some("gone"));
        assert_eq!(history[2].session_id, None);
    }

    #[test]
    fn a_skipped_fire_is_recorded_in_the_history() {
        let now = unix("2026-10-26T12:00:00Z");
        let mut list = vec![repeating("daily", unix("2026-10-23T07:00:00Z"))];
        take_due(&mut list, now, true);
        assert_eq!(
            list[0].history,
            vec![ScheduleRun::new(now, RunOutcome::Skipped, None)]
        );
    }

    #[test]
    fn the_history_is_bounded() {
        let mut schedule = repeating("bounded", 10_000);
        for at in 0..(HISTORY_LIMIT as u64 + 7) {
            schedule.record_run(ScheduleRun::new(at, RunOutcome::Queued, None));
        }
        assert_eq!(schedule.history.len(), HISTORY_LIMIT);
        assert_eq!(schedule.history[0].fired_at_unix, 7);
        assert_eq!(
            schedule.history.last().unwrap().fired_at_unix,
            HISTORY_LIMIT as u64 + 6
        );
    }

    #[test]
    fn a_file_without_history_loads() {
        let json = serde_json::json!([{
            "id": "old",
            "origin": "user",
            "session_id": "s",
            "worktree_id": "w",
            "prompt": "p",
            "fire_at_unix": 1,
            "created_at_unix": 1,
            "last_outcome": "queued"
        }]);
        let list: Vec<Schedule> = serde_json::from_value(json).unwrap();
        assert!(list[0].history.is_empty());
        // An empty history is not written, so the file stays as it was.
        assert!(serde_json::to_value(&list[0])
            .unwrap()
            .get("history")
            .is_none());
    }

    #[test]
    fn the_end_of_a_run_is_recorded_on_its_fire() {
        let (_temp, app) = app();
        session(&app, "end-1");
        let daily = create_simple(&app, "end-1", "d", None, Some(daily_9_berlin())).unwrap();
        update(&app, |list| {
            let s = list.iter_mut().find(|s| s.id == daily.id).unwrap();
            s.record_run(ScheduleRun::new(
                10,
                RunOutcome::Queued,
                Some("end-1".into()),
            ));
            s.record_run(ScheduleRun::new(
                20,
                RunOutcome::Queued,
                Some("end-1".into()),
            ));
            (true, ())
        })
        .unwrap();

        scheduled_run_finished(&app, &daily.id, "end-1", "w1", None, false);
        let stored = of_session("end-1").pop().unwrap();
        assert_eq!(stored.history[0].end, None);
        assert_eq!(stored.history[1].end, Some(RunEnd::Completed));
        assert!(stored.history[1].ended_at_unix.is_some());

        scheduled_run_finished(&app, &daily.id, "end-1", "w1", None, true);
        let stored = on_disk(&app, "end-1").pop().unwrap();
        assert_eq!(stored.history[0].end, Some(RunEnd::Cancelled));

        // A failed send of an older run marks nothing more.
        scheduled_run_finished(&app, &daily.id, "end-1", "w1", Some("boom"), false);
        let stored = of_session("end-1").pop().unwrap();
        assert_eq!(stored.history[1].end, Some(RunEnd::Completed));
        assert_eq!(stored.last_outcome, Some(RunOutcome::Failed));
    }
}
