//! Automations (#175): saved, reusable prompt runs. An automation holds a
//! prompt with `{{param}}` slots, a run template (backend, model, mode, …)
//! and a target (the project's base checkout, a fixed worktree, or a new
//! worktree per run). Each run is a new session that gets the rendered
//! prompt through its message queue.
//!
//! Independent of scheduled prompts: own model, own file
//! (`automations.json`), own timer (`fire_due`). It reuses their helpers:
//! the private JSON store, `next_occurrence`, the missed-run preference,
//! `queued_prompt` + `apply_template`, `capped_mode`, `run_end` and the
//! run notifier.
//!
//! Runs start from the Automations tab ("Run now"), from MCP
//! (`run_automation`) and from a cron trigger. The queue drain reports a
//! run's end back through `run_finished` (`automationId` on the queued
//! message).

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use super::private_store;
use super::schedules::{self, Recurrence, RunEnd, RunOutcome, HISTORY_LIMIT};
use super::storage;
use crate::http_server::EmitExt;

/// How long a run waits for a new worktree (`git worktree add`).
const NEW_WORKTREE_WAIT: Duration = Duration::from_secs(90);

/// The template keys an automation keeps. Anything else (an MCP config with
/// tokens, a message) is dropped on save.
const TEMPLATE_KEYS: [&str; 6] = [
    "backend",
    "model",
    "provider",
    "effortLevel",
    "thinkingLevel",
    "executionMode",
];

/// One `{{name}}` slot of the prompt.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AutomationParam {
    pub name: String,
    /// Shown in the run dialog; the name when empty
    #[serde(default)]
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
}

/// Where a run's session goes.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WorktreeTarget {
    /// The project's base checkout (made when missing)
    #[default]
    Base,
    /// One existing worktree
    Worktree { worktree_id: String },
    /// A new worktree for every run
    NewWorktree,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct AutomationTarget {
    pub project_id: String,
    #[serde(default)]
    pub worktree: WorktreeTarget,
}

/// What starts runs besides "Run now" and MCP.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AutomationTrigger {
    #[default]
    Manual,
    /// A 5-field cron pattern in an IANA time zone
    Cron(Recurrence),
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AutomationOrigin {
    #[default]
    User,
    Agent,
}

/// What started one run.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RunTrigger {
    #[default]
    Manual,
    Cron,
    Mcp,
}

/// One run: where it went and how it ended.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct AutomationRun {
    pub run_id: String,
    pub started_at_unix: u64,
    #[serde(default)]
    pub trigger: RunTrigger,
    /// The param values the prompt was rendered with
    #[serde(default)]
    pub params: BTreeMap<String, String>,
    pub outcome: Option<RunOutcome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<RunEnd>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at_unix: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Automation {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub params: Vec<AutomationParam>,
    /// Queued-message fields overlaid on the new session's settings
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<Value>,
    #[serde(default)]
    pub target: AutomationTarget,
    #[serde(default)]
    pub trigger: AutomationTrigger,
    /// Only the cron trigger reads it; "Run now" and MCP work while paused
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub origin: AutomationOrigin,
    /// Next cron time; none for manual or paused automations
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_fire_unix: Option<u64>,
    #[serde(default)]
    pub created_at_unix: u64,
    #[serde(default)]
    pub updated_at_unix: u64,
    /// The last `HISTORY_LIMIT` runs, oldest first
    #[serde(default)]
    pub history: Vec<AutomationRun>,
}

fn default_true() -> bool {
    true
}

/// The fields a user or agent sets (create and edit).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct AutomationInput {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub params: Vec<AutomationParam>,
    #[serde(default)]
    pub template: Option<Value>,
    pub target: AutomationTarget,
    #[serde(default)]
    pub trigger: AutomationTrigger,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

/// Where a started run went.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct StartedRun {
    pub run_id: String,
    pub session_id: String,
    pub worktree_id: String,
    pub project_id: String,
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

static AUTOMATIONS: Lazy<Mutex<Vec<Automation>>> = Lazy::new(|| Mutex::new(Vec::new()));

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn automations_path(app: &AppHandle) -> Result<PathBuf, String> {
    private_store::data_file(app, "automations.json")
}

fn update<T>(
    app: &AppHandle,
    f: impl FnOnce(&mut Vec<Automation>) -> (bool, T),
) -> Result<T, String> {
    private_store::update_list(
        &AUTOMATIONS,
        |next| private_store::write_list(&automations_path(app)?, next),
        f,
    )
}

fn emit_changed(app: &AppHandle) {
    let _ = app.emit_all(
        "cache:invalidate",
        &serde_json::json!({ "keys": ["automations", "sessions"] }),
    );
}

/// Load `automations.json` into memory. Called once at startup.
pub fn load_all_from_disk(app: &AppHandle) -> Result<usize, String> {
    let list: Vec<Automation> = private_store::read_list(&automations_path(app)?)?;
    let count = list.len();
    *AUTOMATIONS.lock().unwrap() = list;
    log::info!("automations::load_all_from_disk: loaded {count} automation(s)");
    Ok(count)
}

/// Every automation, by name.
pub fn list() -> Vec<Automation> {
    let mut list = AUTOMATIONS.lock().unwrap().clone();
    list.sort_by_key(|a| a.name.to_lowercase());
    list
}

/// An enabled automation with a cron trigger exists: the app should stay
/// alive when the last window closes.
pub fn has_enabled_cron() -> bool {
    AUTOMATIONS
        .lock()
        .unwrap()
        .iter()
        .any(|a| a.enabled && matches!(a.trigger, AutomationTrigger::Cron(_)))
}

/// Find by id, else by name (case-insensitive).
pub fn find(id_or_name: &str) -> Option<Automation> {
    let list = AUTOMATIONS.lock().unwrap();
    list.iter()
        .find(|a| a.id == id_or_name)
        .or_else(|| {
            list.iter()
                .find(|a| a.name.eq_ignore_ascii_case(id_or_name.trim()))
        })
        .cloned()
}

// ---------------------------------------------------------------------------
// Params
// ---------------------------------------------------------------------------

fn is_param_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// The `{{name}}` slots of a prompt: byte range and name. `{{ name }}`
/// counts too. Braces around anything that is not a param name (code,
/// other template languages) are left alone.
fn slots(prompt: &str) -> Vec<(std::ops::Range<usize>, String)> {
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(open) = prompt[from..].find("{{").map(|i| from + i) {
        let Some(close) = prompt[open + 2..].find("}}").map(|i| open + 2 + i) else {
            break;
        };
        let name = prompt[open + 2..close].trim();
        if is_param_name(name) {
            found.push((open..close + 2, name.to_string()));
            from = close + 2;
        } else {
            from = open + 2;
        }
    }
    found
}

/// The slot names of a prompt, in order, once each.
pub fn slot_names(prompt: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for (_, name) in slots(prompt) {
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

/// Fill the slots in one pass: a given value (not blank), else the param's
/// default, else an error. A value is never expanded again. Returns the
/// prompt and the values used.
pub fn render_prompt(
    prompt: &str,
    params: &[AutomationParam],
    values: &BTreeMap<String, String>,
) -> Result<(String, BTreeMap<String, String>), String> {
    if let Some(unknown) = values
        .keys()
        .find(|key| !params.iter().any(|p| &p.name == *key))
    {
        let known = params
            .iter()
            .map(|p| p.name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "Unknown param \"{unknown}\". Params: {}",
            if known.is_empty() { "none" } else { &known }
        ));
    }
    let mut used = BTreeMap::new();
    for param in params {
        let value = values
            .get(&param.name)
            .filter(|v| !v.trim().is_empty())
            .or(param.default.as_ref())
            .ok_or_else(|| format!("Missing a value for \"{}\"", param.name))?;
        used.insert(param.name.clone(), value.clone());
    }
    let mut out = String::with_capacity(prompt.len());
    let mut last = 0;
    for (range, name) in slots(prompt) {
        out.push_str(&prompt[last..range.start]);
        match used.get(&name) {
            Some(value) => out.push_str(value),
            None => {
                return Err(format!(
                    "The prompt uses \"{{{{{name}}}}}\", which is not a param"
                ))
            }
        }
        last = range.end;
    }
    out.push_str(&prompt[last..]);
    Ok((out, used))
}

// ---------------------------------------------------------------------------
// Create, edit, delete
// ---------------------------------------------------------------------------

/// Keep only the run settings of a template.
fn clean_template(template: Option<Value>) -> Option<Value> {
    let Some(Value::Object(fields)) = template else {
        return None;
    };
    let kept: serde_json::Map<String, Value> = fields
        .into_iter()
        .filter(|(key, value)| TEMPLATE_KEYS.contains(&key.as_str()) && !value.is_null())
        .collect();
    (!kept.is_empty()).then_some(Value::Object(kept))
}

/// Check an input against the rules, and against the other automations
/// (`others` excludes the one being edited).
fn validate(input: &AutomationInput, others: &[Automation]) -> Result<(), String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("An automation needs a name".into());
    }
    if others.iter().any(|a| a.name.eq_ignore_ascii_case(name)) {
        return Err(format!("An automation named \"{name}\" exists already"));
    }
    if input.prompt.trim().is_empty() {
        return Err("An automation needs a prompt".into());
    }
    if input.target.project_id.trim().is_empty() {
        return Err("An automation needs a project".into());
    }
    if let WorktreeTarget::Worktree { worktree_id } = &input.target.worktree {
        if worktree_id.trim().is_empty() {
            return Err("Choose a worktree".into());
        }
    }
    let mut names: Vec<&str> = Vec::new();
    for param in &input.params {
        if !is_param_name(&param.name) {
            return Err(format!(
                "\"{}\" is not a valid param name: use letters, digits and _, not starting with a digit",
                param.name
            ));
        }
        if names.contains(&param.name.as_str()) {
            return Err(format!("The param \"{}\" is listed twice", param.name));
        }
        names.push(&param.name);
    }
    if let Some(missing) = slot_names(&input.prompt)
        .into_iter()
        .find(|slot| !names.contains(&slot.as_str()))
    {
        return Err(format!(
            "The prompt uses \"{{{{{missing}}}}}\": add it as a param"
        ));
    }
    if let AutomationTrigger::Cron(recurrence) = &input.trigger {
        schedules::next_occurrence(recurrence, now_unix())?;
        if let Some(param) = input.params.iter().find(|p| p.default.is_none()) {
            return Err(format!(
                "A repeating automation cannot ask for values: give \"{}\" a default",
                param.name
            ));
        }
    }
    Ok(())
}

fn ensure_project(app: &AppHandle, project_id: &str) -> Result<(), String> {
    let data = crate::projects::storage::load_projects_data(app)?;
    match data.find_project(project_id) {
        Some(project) if !project.is_folder => Ok(()),
        _ => Err(format!("Project not found: {project_id}")),
    }
}

fn next_fire(automation: &Automation, now: u64) -> Option<u64> {
    match &automation.trigger {
        AutomationTrigger::Cron(recurrence) if automation.enabled => {
            schedules::next_occurrence(recurrence, now).ok()
        }
        _ => None,
    }
}

fn apply_input(automation: &mut Automation, input: AutomationInput, now: u64) {
    automation.name = input.name.trim().to_string();
    automation.description = input
        .description
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty());
    automation.prompt = input.prompt;
    automation.params = input
        .params
        .into_iter()
        .map(|p| AutomationParam {
            label: p.label.trim().to_string(),
            ..p
        })
        .collect();
    automation.template = clean_template(input.template);
    automation.target = input.target;
    automation.trigger = input.trigger;
    automation.enabled = input.enabled;
    automation.updated_at_unix = now;
    automation.next_fire_unix = next_fire(automation, now);
}

pub fn create(
    app: &AppHandle,
    input: AutomationInput,
    origin: AutomationOrigin,
) -> Result<Automation, String> {
    ensure_project(app, &input.target.project_id)?;
    let now = now_unix();
    let created = update(app, |list| {
        if let Err(e) = validate(&input, list) {
            return (false, Err(e));
        }
        let mut automation = Automation {
            id: uuid::Uuid::new_v4().to_string(),
            origin,
            created_at_unix: now,
            ..Default::default()
        };
        apply_input(&mut automation, input, now);
        list.push(automation.clone());
        (true, Ok(automation))
    })??;
    emit_changed(app);
    Ok(created)
}

pub fn edit(app: &AppHandle, id: &str, input: AutomationInput) -> Result<Automation, String> {
    ensure_project(app, &input.target.project_id)?;
    let now = now_unix();
    let edited = update(app, |list| {
        let others: Vec<Automation> = list.iter().filter(|a| a.id != id).cloned().collect();
        if let Err(e) = validate(&input, &others) {
            return (false, Err(e));
        }
        let Some(automation) = list.iter_mut().find(|a| a.id == id) else {
            return (false, Err("The automation no longer exists".to_string()));
        };
        apply_input(automation, input, now);
        (true, Ok(automation.clone()))
    })??;
    emit_changed(app);
    Ok(edited)
}

/// Pause or resume the cron trigger. Resuming starts from now: no catch-up
/// for the paused time.
pub fn set_enabled(app: &AppHandle, id: &str, enabled: bool) -> Result<Automation, String> {
    let now = now_unix();
    let changed = update(app, |list| {
        let Some(automation) = list.iter_mut().find(|a| a.id == id) else {
            return (false, Err("The automation no longer exists".to_string()));
        };
        automation.enabled = enabled;
        automation.next_fire_unix = next_fire(automation, now);
        (true, Ok(automation.clone()))
    })??;
    emit_changed(app);
    Ok(changed)
}

/// Delete one automation. Its sessions stay. Returns whether it existed.
pub fn delete(app: &AppHandle, id: &str) -> Result<bool, String> {
    let removed = update(app, |list| {
        let before = list.len();
        list.retain(|a| a.id != id);
        let removed = list.len() != before;
        (removed, removed)
    })?;
    if removed {
        emit_changed(app);
    }
    Ok(removed)
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

fn record_run(automation: &mut Automation, run: AutomationRun) {
    automation.history.push(run);
    let excess = automation.history.len().saturating_sub(HISTORY_LIMIT);
    automation.history.drain(..excess);
}

fn push_run(app: &AppHandle, id: &str, run: AutomationRun, pause: bool) {
    let result = update(app, |list| {
        let Some(automation) = list.iter_mut().find(|a| a.id == id) else {
            return (false, ());
        };
        record_run(automation, run);
        if pause {
            automation.enabled = false;
            automation.next_fire_unix = None;
        }
        (true, ())
    });
    if let Err(e) = result {
        log::warn!("automations: could not record a run of {id}: {e}");
    }
}

/// A short session name: the automation's name and its param values.
fn session_name(automation: &Automation, params: &BTreeMap<String, String>) -> String {
    let values = automation
        .params
        .iter()
        .filter_map(|p| params.get(&p.name))
        .map(|v| v.trim())
        .filter(|v| !v.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    let name = if values.is_empty() {
        automation.name.clone()
    } else {
        format!("{}: {values}", automation.name)
    };
    if name.chars().count() > 60 {
        format!("{}…", name.chars().take(59).collect::<String>())
    } else {
        name
    }
}

/// A worktree name for a new-worktree run: the automation's name as a
/// slug plus part of the run id, so every run gets its own branch.
fn new_worktree_name(automation: &Automation, run_id: &str) -> String {
    let mut slug = String::new();
    for c in automation.name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let slug: String = slug.trim_end_matches('-').chars().take(30).collect();
    let slug = if slug.is_empty() {
        "automation".to_string()
    } else {
        slug
    };
    format!("{slug}-{}", &run_id[..run_id.len().min(6)])
}

/// The worktree a run goes into: `(worktree_id, worktree_path)`.
async fn resolve_target(
    app: &AppHandle,
    automation: &Automation,
    run_id: &str,
) -> Result<(String, String), String> {
    let project_id = automation.target.project_id.clone();
    match &automation.target.worktree {
        WorktreeTarget::Base => {
            let worktree = crate::projects::create_base_session(app.clone(), project_id).await?;
            Ok((worktree.id, worktree.path))
        }
        WorktreeTarget::Worktree { worktree_id } => {
            let data = crate::projects::storage::load_projects_data(app)?;
            let worktree = data
                .find_worktree(worktree_id)
                .filter(|w| w.project_id == project_id)
                .ok_or_else(|| "The worktree no longer exists".to_string())?;
            if worktree.archived_at.is_some() {
                return Err(format!("The worktree \"{}\" is archived", worktree.name));
            }
            Ok((worktree.id.clone(), worktree.path.clone()))
        }
        WorktreeTarget::NewWorktree => {
            let pending = crate::projects::create_worktree(
                app.clone(),
                project_id,
                None,
                None,
                None,
                None,
                None,
                None,
                None,
                Some(new_worktree_name(automation, run_id)),
                Some(false),
                None,
            )
            .await?;
            let saved =
                crate::jean_mcp_core::poll_saved_worktree(app, &pending.id, NEW_WORKTREE_WAIT)
                    .await
                    .map_err(|e| format!("The new worktree was not ready: {e}"))?;
            let path = saved
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or(&pending.path)
                .to_string();
            Ok((pending.id, path))
        }
    }
}

/// Create the run's session and queue the prompt. Returns
/// `(session_id, worktree_id)`.
async fn start_session(
    app: &AppHandle,
    automation: &Automation,
    run_id: &str,
    prompt: &str,
    params: &BTreeMap<String, String>,
    template: Option<&Value>,
) -> Result<(String, String), String> {
    let (worktree_id, worktree_path) = resolve_target(app, automation, run_id).await?;
    let backend = template
        .and_then(|t| t.get("backend"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let session = super::commands::create_session(
        app.clone(),
        worktree_id.clone(),
        worktree_path.clone(),
        Some(session_name(automation, params)),
        backend,
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .await?;
    let now = now_unix();
    let queue = storage::with_metadata_mut(
        app,
        &session.id,
        &worktree_id,
        &session.name,
        session.order,
        |m| {
            let mut message = schedules::queued_prompt(m, prompt, now);
            schedules::apply_template(&mut message, template);
            let fields = message.as_object_mut().expect("json object");
            fields.insert("automationId".into(), Value::from(automation.id.clone()));
            fields.insert("automationRunId".into(), Value::from(run_id.to_string()));
            m.queued_messages.push(message);
            Ok(m.queued_messages.clone())
        },
    )?;
    let _ = app.emit_all(
        "queue:updated",
        &serde_json::json!({ "sessionId": session.id, "queue": queue }),
    );
    super::commands::trigger_backend_queue_drain(
        app.clone(),
        worktree_id.clone(),
        worktree_path,
        session.id.clone(),
    );
    Ok((session.id, worktree_id))
}

/// The template a run uses: the automation's, with the mode lowered to
/// `mode_cap` when an agent starts it.
fn run_template(automation: &Automation, mode_cap: Option<&str>) -> Option<Value> {
    let mut template = automation.template.clone();
    if let Some(cap) = mode_cap {
        let own = template
            .as_ref()
            .and_then(|t| t.get("executionMode"))
            .and_then(Value::as_str)
            .map(str::to_string);
        let mode = schedules::capped_mode(Some(cap), own.as_deref());
        let fields = template
            .get_or_insert_with(|| Value::Object(Default::default()))
            .as_object_mut()
            .expect("json object");
        fields.insert("executionMode".into(), Value::from(mode));
    }
    template
}

/// Start one run of `id_or_name` with `values` for its params. An invalid
/// value is an error before anything runs. A run that cannot start (project
/// or worktree gone) is recorded as failed; a cron automation is then
/// paused. `mode_cap` is the calling agent's mode (MCP).
pub async fn run(
    app: &AppHandle,
    id_or_name: &str,
    values: BTreeMap<String, String>,
    trigger: RunTrigger,
    mode_cap: Option<&str>,
) -> Result<StartedRun, String> {
    let automation = find(id_or_name).ok_or_else(|| format!("No automation \"{id_or_name}\""))?;
    let (prompt, params) = render_prompt(&automation.prompt, &automation.params, &values)?;
    let run_id = uuid::Uuid::new_v4().to_string();
    let template = run_template(&automation, mode_cap);
    let started_at_unix = now_unix();
    log::info!(
        "automations: starting run {run_id} of {} ({trigger:?})",
        automation.id
    );
    let result = start_session(
        app,
        &automation,
        &run_id,
        &prompt,
        &params,
        template.as_ref(),
    )
    .await;

    let mut entry = AutomationRun {
        run_id: run_id.clone(),
        started_at_unix,
        trigger,
        params,
        ..Default::default()
    };
    let outcome = match result {
        Ok((session_id, worktree_id)) => {
            entry.outcome = Some(RunOutcome::Queued);
            entry.session_id = Some(session_id.clone());
            entry.worktree_id = Some(worktree_id.clone());
            push_run(app, &automation.id, entry, false);
            Ok(StartedRun {
                run_id,
                session_id,
                worktree_id,
                project_id: automation.target.project_id.clone(),
            })
        }
        Err(error) => {
            log::warn!(
                "automations: run {run_id} of {} failed: {error}",
                automation.id
            );
            entry.outcome = Some(RunOutcome::Failed);
            entry.error = Some(error.clone());
            push_run(app, &automation.id, entry, trigger == RunTrigger::Cron);
            Err(error)
        }
    };
    emit_changed(app);
    outcome
}

/// The queue drain finished a run's message (`automationId` on it).
pub fn run_finished(
    app: &AppHandle,
    automation_id: &str,
    session_id: &str,
    worktree_id: &str,
    error: Option<&str>,
    cancelled: bool,
) {
    let end = schedules::run_end(app, session_id, error, cancelled);
    let now = now_unix();
    let name = update(app, |list| {
        let Some(automation) = list.iter_mut().find(|a| a.id == automation_id) else {
            return (false, None);
        };
        let open = automation
            .history
            .iter_mut()
            .rev()
            .find(|r| r.end.is_none() && r.session_id.as_deref() == Some(session_id));
        let changed = open.is_some();
        if let Some(run) = open {
            run.end = Some(end);
            run.ended_at_unix = Some(now);
            if let Some(error) = error {
                run.error = Some(error.to_string());
            }
        }
        (changed, Some(automation.name.clone()))
    })
    .ok()
    .flatten();
    let Some(name) = name else {
        return;
    };
    emit_changed(app);
    schedules::notify_run_finished(app, "Automation run", &name, worktree_id, session_id, end);
}

// ---------------------------------------------------------------------------
// Cron trigger
// ---------------------------------------------------------------------------

/// What `take_due` decided for an automation that came due.
#[derive(Debug, Clone, PartialEq)]
enum Due {
    Run(Box<Automation>),
    /// Missed while Splitkick was not running; the preference says skip
    Skipped,
}

const MISSED_REASON: &str = "Missed while Splitkick was not running";
const BUSY_REASON: &str = "The previous run is still running";

/// Move every enabled cron automation with `next_fire_unix <= now` to its
/// next time after now, and return those that should run. A missed one
/// (more than `MISSED_AFTER_SECS` late) runs once, or is recorded as
/// skipped when `skip_missed`. A rule that no longer parses pauses it.
fn take_due(list: &mut [Automation], now: u64, skip_missed: bool) -> Vec<Due> {
    let mut due = Vec::new();
    for automation in list.iter_mut() {
        let AutomationTrigger::Cron(recurrence) = &automation.trigger else {
            continue;
        };
        let Some(fire_at) = automation
            .next_fire_unix
            .filter(|t| automation.enabled && *t <= now)
        else {
            continue;
        };
        match schedules::next_occurrence(recurrence, now) {
            Ok(next) => automation.next_fire_unix = Some(next),
            Err(e) => {
                automation.enabled = false;
                automation.next_fire_unix = None;
                record_run(
                    automation,
                    AutomationRun {
                        run_id: uuid::Uuid::new_v4().to_string(),
                        started_at_unix: now,
                        trigger: RunTrigger::Cron,
                        outcome: Some(RunOutcome::Failed),
                        error: Some(e),
                        ..Default::default()
                    },
                );
                continue;
            }
        }
        let missed = now.saturating_sub(fire_at) > schedules::MISSED_AFTER_SECS;
        if missed && skip_missed {
            record_run(automation, skipped_run(now, MISSED_REASON));
            due.push(Due::Skipped);
        } else {
            due.push(Due::Run(Box::new(automation.clone())));
        }
    }
    due
}

fn skipped_run(now: u64, reason: &str) -> AutomationRun {
    AutomationRun {
        run_id: uuid::Uuid::new_v4().to_string(),
        started_at_unix: now,
        trigger: RunTrigger::Cron,
        outcome: Some(RunOutcome::Skipped),
        error: Some(reason.to_string()),
        ..Default::default()
    }
}

/// The last cron run's session still has its prompt queued or a run going,
/// so a new cron run would pile up. Manual and MCP runs never wait.
fn previous_cron_run_busy(app: &AppHandle, automation: &Automation) -> bool {
    let Some(run) = automation
        .history
        .iter()
        .rev()
        .find(|r| r.trigger == RunTrigger::Cron && r.outcome == Some(RunOutcome::Queued))
    else {
        return false;
    };
    if run.end.is_some() {
        return false;
    }
    let Some(metadata) = run
        .session_id
        .as_deref()
        .and_then(|id| storage::load_metadata(app, id).ok().flatten())
    else {
        return false;
    };
    let queued = metadata
        .queued_messages
        .iter()
        .any(|m| m.get("automationRunId").and_then(Value::as_str) == Some(run.run_id.as_str()));
    let running = metadata.runs.last().is_some_and(|r| {
        matches!(
            r.status,
            super::types::RunStatus::Running | super::types::RunStatus::Resumable
        )
    });
    queued || running
}

/// Start every cron automation that is due. Called by
/// `BackgroundTaskManager` every ~10 s, next to `schedules::fire_due`.
pub async fn fire_due(app: &AppHandle) {
    let now = now_unix();
    let any_missed = AUTOMATIONS.lock().unwrap().iter().any(|a| {
        a.enabled
            && a.next_fire_unix
                .is_some_and(|t| now.saturating_sub(t) > schedules::MISSED_AFTER_SECS)
    });
    let skip_missed = any_missed && schedules::skip_missed_runs(app);
    let due = match update(app, |list| {
        let due = take_due(list, now, skip_missed);
        (!due.is_empty(), due)
    }) {
        Ok(due) => due,
        Err(e) => {
            log::warn!("automations::fire_due: failed to update automations: {e}");
            return;
        }
    };
    if due.is_empty() {
        return;
    }
    for item in due {
        let Due::Run(automation) = item else {
            continue;
        };
        if previous_cron_run_busy(app, &automation) {
            push_run(app, &automation.id, skipped_run(now, BUSY_REASON), false);
            continue;
        }
        // Errors are recorded on the automation.
        let _ = run(app, &automation.id, BTreeMap::new(), RunTrigger::Cron, None).await;
    }
    emit_changed(app);
}

// ---------------------------------------------------------------------------
// Commands (jean-core: only a `dispatch.rs` arm each)
// ---------------------------------------------------------------------------

pub async fn list_automations() -> Result<Vec<Automation>, String> {
    Ok(list())
}

pub async fn create_automation(
    app: AppHandle,
    input: AutomationInput,
) -> Result<Automation, String> {
    create(&app, input, AutomationOrigin::User)
}

pub async fn update_automation(
    app: AppHandle,
    automation_id: String,
    input: AutomationInput,
) -> Result<Automation, String> {
    edit(&app, &automation_id, input)
}

pub async fn set_automation_enabled(
    app: AppHandle,
    automation_id: String,
    enabled: bool,
) -> Result<Automation, String> {
    set_enabled(&app, &automation_id, enabled)
}

/// "Run now" from the Automations tab.
pub async fn run_automation(
    app: AppHandle,
    automation_id: String,
    params: BTreeMap<String, String>,
) -> Result<StartedRun, String> {
    run(&app, &automation_id, params, RunTrigger::Manual, None).await
}

pub async fn delete_automation(app: AppHandle, automation_id: String) -> Result<bool, String> {
    delete(&app, &automation_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::RuntimeContext;
    use serde_json::json;

    // The in-memory list is process-wide and tests run in parallel, so each
    // test uses its own automation names and only looks at those.

    fn app() -> (tempfile::TempDir, RuntimeContext) {
        let temp = tempfile::tempdir().unwrap();
        let app = RuntimeContext::new(temp.path().into(), temp.path().into()).unwrap();
        (temp, app)
    }

    fn with_project(app: &RuntimeContext, project_id: &str) {
        let mut data = crate::projects::storage::load_projects_data(app).unwrap();
        data.projects.push(
            serde_json::from_value(json!({
                "id": project_id,
                "name": "Acme",
                "path": "/tmp/acme-does-not-exist",
                "default_branch": "main",
                "added_at": 0,
            }))
            .unwrap(),
        );
        crate::projects::storage::save_projects_data(app, &data).unwrap();
    }

    fn param(name: &str, default: Option<&str>) -> AutomationParam {
        AutomationParam {
            name: name.into(),
            label: String::new(),
            default: default.map(str::to_string),
        }
    }

    fn input(name: &str, prompt: &str, params: Vec<AutomationParam>) -> AutomationInput {
        AutomationInput {
            name: name.into(),
            prompt: prompt.into(),
            params,
            target: AutomationTarget {
                project_id: "p1".into(),
                worktree: WorktreeTarget::Base,
            },
            enabled: true,
            ..Default::default()
        }
    }

    fn cron(rule: &str) -> AutomationTrigger {
        AutomationTrigger::Cron(Recurrence {
            cron: rule.into(),
            tz: "Europe/Berlin".into(),
        })
    }

    fn values(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn render_fills_given_values_then_defaults() {
        let params = [param("topic", None), param("tone", Some("short"))];
        let (out, used) = render_prompt(
            "Write about {{topic}} in a {{ tone }} way. {{topic}}!",
            &params,
            &values(&[("topic", "cats")]),
        )
        .unwrap();
        assert_eq!(out, "Write about cats in a short way. cats!");
        assert_eq!(used, values(&[("topic", "cats"), ("tone", "short")]));
    }

    #[test]
    fn render_rejects_missing_and_unknown_values() {
        let params = [param("topic", None)];
        let missing = render_prompt("{{topic}}", &params, &values(&[("topic", "  ")]));
        assert_eq!(missing.unwrap_err(), "Missing a value for \"topic\"");
        let unknown = render_prompt("{{topic}}", &params, &values(&[("topic", "a"), ("x", "b")]));
        assert!(unknown.unwrap_err().starts_with("Unknown param \"x\""));
    }

    #[test]
    fn render_never_expands_a_value_and_leaves_other_braces() {
        let params = [param("a", None), param("b", Some("B"))];
        let (out, _) = render_prompt(
            "{{a}} {{b}} {{ not a slot }} {{1x}} {{",
            &params,
            &values(&[("a", "{{b}}")]),
        )
        .unwrap();
        assert_eq!(out, "{{b}} B {{ not a slot }} {{1x}} {{");
    }

    #[test]
    fn validate_checks_names_slots_and_cron_defaults() {
        let ok = input("Valid", "Hi {{who}}", vec![param("who", None)]);
        assert!(validate(&ok, &[]).is_ok());

        let undeclared = input("U", "Hi {{who}}", vec![]);
        assert!(validate(&undeclared, &[])
            .unwrap_err()
            .contains("add it as a param"));

        let bad_name = input("B", "Hi", vec![param("9x", None)]);
        assert!(validate(&bad_name, &[])
            .unwrap_err()
            .contains("not a valid param name"));

        let twice = input("T", "Hi", vec![param("a", None), param("a", None)]);
        assert!(validate(&twice, &[]).unwrap_err().contains("listed twice"));

        let mut timer = ok.clone();
        timer.trigger = cron("0 9 * * *");
        assert!(validate(&timer, &[])
            .unwrap_err()
            .contains("give \"who\" a default"));
        timer.params = vec![param("who", Some("team"))];
        assert!(validate(&timer, &[]).is_ok());
        timer.trigger = cron("not cron");
        assert!(validate(&timer, &[]).is_err());

        let existing = Automation {
            name: "valid".into(),
            ..Default::default()
        };
        assert!(validate(&ok, &[existing])
            .unwrap_err()
            .contains("exists already"));
    }

    #[test]
    fn templates_keep_only_run_settings() {
        let cleaned = clean_template(Some(json!({
            "model": "m",
            "executionMode": "build",
            "mcpConfig": "{\"token\":\"secret\"}",
            "message": "x",
            "provider": null,
        })));
        assert_eq!(
            cleaned,
            Some(json!({"model": "m", "executionMode": "build"}))
        );
        assert_eq!(clean_template(Some(json!({"mcpConfig": "x"}))), None);
    }

    #[test]
    fn store_round_trip_is_private_and_reloads() {
        let (_temp, app) = app();
        with_project(&app, "p1");
        let created = create(
            &app,
            input("Store round trip", "Do {{x}}", vec![param("x", Some("it"))]),
            AutomationOrigin::User,
        )
        .unwrap();
        let path = automations_path(&app).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let on_disk: Vec<Automation> = private_store::read_list(&path).unwrap();
        assert!(on_disk.iter().any(|a| a == &created));

        let mut changed = input("Store round trip", "Do {{x}} now", vec![param("x", None)]);
        changed.description = Some("  about it ".into());
        let edited = edit(&app, &created.id, changed).unwrap();
        assert_eq!(edited.description.as_deref(), Some("about it"));
        assert_eq!(find("store ROUND trip").unwrap().prompt, "Do {{x}} now");

        assert!(delete(&app, &created.id).unwrap());
        assert!(find(&created.id).is_none());
    }

    #[test]
    fn create_needs_an_existing_project() {
        let (_temp, app) = app();
        let err = create(
            &app,
            input("No project", "Hi", vec![]),
            AutomationOrigin::User,
        );
        assert_eq!(err.unwrap_err(), "Project not found: p1");
    }

    #[test]
    fn cron_automations_get_a_next_time_and_keep_the_app_alive() {
        let (_temp, app) = app();
        with_project(&app, "p1");
        let mut timed = input("Keep alive cron", "Hi", vec![]);
        timed.trigger = cron("0 9 * * *");
        let created = create(&app, timed, AutomationOrigin::User).unwrap();
        assert!(created.next_fire_unix.is_some_and(|t| t > now_unix()));
        assert!(has_enabled_cron());

        let paused = set_enabled(&app, &created.id, false).unwrap();
        assert_eq!(paused.next_fire_unix, None);
        delete(&app, &created.id).unwrap();
    }

    fn due_automation(fire_at: u64) -> Automation {
        Automation {
            id: "a".into(),
            name: "Due".into(),
            prompt: "Hi".into(),
            trigger: cron("*/5 * * * *"),
            enabled: true,
            next_fire_unix: Some(fire_at),
            ..Default::default()
        }
    }

    #[test]
    fn take_due_runs_due_cron_automations_and_moves_their_time() {
        let now = 1_800_000_000;
        let mut list = vec![
            due_automation(now - 5),
            Automation {
                id: "later".into(),
                ..due_automation(now + 60)
            },
            Automation {
                id: "paused".into(),
                enabled: false,
                ..due_automation(now - 5)
            },
            Automation {
                id: "manual".into(),
                trigger: AutomationTrigger::Manual,
                ..due_automation(now - 5)
            },
        ];
        let due = take_due(&mut list, now, false);
        assert_eq!(due.len(), 1);
        assert!(matches!(&due[0], Due::Run(a) if a.id == "a"));
        assert!(list[0].next_fire_unix.unwrap() > now);
        assert_eq!(list[1].next_fire_unix, Some(now + 60));
        assert_eq!(list[2].next_fire_unix, Some(now - 5));
    }

    #[test]
    fn missed_runs_run_once_or_are_skipped_per_preference() {
        let now = 1_800_000_000;
        let late = now - schedules::MISSED_AFTER_SECS - 3600;

        let mut catch_up = vec![due_automation(late)];
        let due = take_due(&mut catch_up, now, false);
        assert!(matches!(due.as_slice(), [Due::Run(_)]));

        let mut skip = vec![due_automation(late)];
        let due = take_due(&mut skip, now, true);
        assert_eq!(due, vec![Due::Skipped]);
        let run = skip[0].history.last().unwrap();
        assert_eq!(run.outcome, Some(RunOutcome::Skipped));
        assert_eq!(run.error.as_deref(), Some(MISSED_REASON));
        assert!(skip[0].next_fire_unix.unwrap() > now);

        // Only a little late is not missed.
        let mut on_time = vec![due_automation(now - 30)];
        assert!(matches!(
            take_due(&mut on_time, now, true).as_slice(),
            [Due::Run(_)]
        ));
    }

    #[test]
    fn history_keeps_the_last_runs_only() {
        let mut automation = due_automation(0);
        for i in 0..(HISTORY_LIMIT + 5) {
            record_run(
                &mut automation,
                AutomationRun {
                    run_id: i.to_string(),
                    ..Default::default()
                },
            );
        }
        assert_eq!(automation.history.len(), HISTORY_LIMIT);
        assert_eq!(automation.history[0].run_id, "5");
    }

    #[test]
    fn agent_runs_never_get_more_rights_than_the_agent() {
        let automation = Automation {
            template: Some(json!({"executionMode": "yolo", "model": "m"})),
            ..Default::default()
        };
        let capped = run_template(&automation, Some("build")).unwrap();
        assert_eq!(capped["executionMode"], "build");
        assert_eq!(capped["model"], "m");
        assert_eq!(
            run_template(&automation, None).unwrap()["executionMode"],
            "yolo"
        );
        let plain = Automation::default();
        assert_eq!(
            run_template(&plain, Some("plan")).unwrap()["executionMode"],
            "plan"
        );
    }

    #[tokio::test]
    async fn a_run_that_cannot_start_is_recorded_and_pauses_a_cron_automation() {
        let (_temp, app) = app();
        with_project(&app, "p1");
        let mut timed = input("Broken target cron", "Hi", vec![]);
        timed.trigger = cron("0 9 * * *");
        timed.target.worktree = WorktreeTarget::Worktree {
            worktree_id: "gone".into(),
        };
        let created = create(&app, timed, AutomationOrigin::User).unwrap();

        let err = run(&app, &created.id, BTreeMap::new(), RunTrigger::Cron, None).await;
        assert_eq!(err.unwrap_err(), "The worktree no longer exists");
        let after = find(&created.id).unwrap();
        assert!(!after.enabled);
        let last = after.history.last().unwrap();
        assert_eq!(last.outcome, Some(RunOutcome::Failed));
        assert_eq!(last.trigger, RunTrigger::Cron);

        // A bad value fails before anything runs or is recorded.
        let err = run(
            &app,
            &created.id,
            values(&[("x", "1")]),
            RunTrigger::Manual,
            None,
        )
        .await;
        assert!(err.unwrap_err().starts_with("Unknown param"));
        assert_eq!(find(&created.id).unwrap().history.len(), 1);
        delete(&app, &created.id).unwrap();
    }

    #[test]
    fn run_finished_ends_the_open_run_of_that_session() {
        let (_temp, app) = app();
        with_project(&app, "p1");
        let created = create(
            &app,
            input("Run end report", "Hi", vec![]),
            AutomationOrigin::User,
        )
        .unwrap();
        push_run(
            &app,
            &created.id,
            AutomationRun {
                run_id: "r1".into(),
                outcome: Some(RunOutcome::Queued),
                session_id: Some("s-run-end".into()),
                ..Default::default()
            },
            false,
        );
        run_finished(
            &app,
            &created.id,
            "s-run-end",
            "w1",
            Some("login expired"),
            false,
        );
        let run = find(&created.id).unwrap().history.pop().unwrap();
        assert_eq!(run.end, Some(RunEnd::Failed));
        assert_eq!(run.error.as_deref(), Some("login expired"));
        assert!(run.ended_at_unix.is_some());
        delete(&app, &created.id).unwrap();
    }

    #[test]
    fn a_cron_run_waits_while_the_last_cron_run_is_still_queued() {
        let (_temp, app) = app();
        let mut automation = due_automation(0);
        assert!(!previous_cron_run_busy(&app, &automation));
        record_run(
            &mut automation,
            AutomationRun {
                run_id: "r-busy".into(),
                trigger: RunTrigger::Cron,
                outcome: Some(RunOutcome::Queued),
                session_id: Some("s-busy".into()),
                ..Default::default()
            },
        );
        storage::with_metadata_mut(&app, "s-busy", "w1", "Session", 0, |m| {
            m.queued_messages
                .push(json!({"id": "q", "automationRunId": "r-busy"}));
            Ok(())
        })
        .unwrap();
        assert!(previous_cron_run_busy(&app, &automation));

        // Once it ended, the next cron run starts.
        automation.history[0].end = Some(RunEnd::Completed);
        assert!(!previous_cron_run_busy(&app, &automation));
    }

    #[test]
    fn a_new_worktree_name_is_a_slug_with_the_run_id() {
        let automation = Automation {
            name: "Weekly: Release notes!".into(),
            ..Default::default()
        };
        assert_eq!(
            new_worktree_name(&automation, "abcdef123"),
            "weekly-release-notes-abcdef"
        );
    }

    #[test]
    fn session_names_show_the_param_values() {
        let automation = Automation {
            name: "Triage".into(),
            params: vec![param("issue", None), param("tone", None)],
            ..Default::default()
        };
        assert_eq!(
            session_name(&automation, &values(&[("issue", "#12"), ("tone", "short")])),
            "Triage: #12, short"
        );
    }
}
