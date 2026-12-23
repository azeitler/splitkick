//! Shared Jean MCP tool registry/dispatch plus local stdio proxy helpers.
//!
//! Transport-specific frontends (HTTP and stdio) should keep protocol framing
//! only. Business logic lives here and routes to existing Jean commands.

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use serde_json::{json, Value};
use tauri::AppHandle;

use crate::chat::overview::SessionOverviewOptions;
use crate::chat::types::LabelData;
use crate::graphs::{
    GraphActor, GraphAttachment, GraphChange, GraphNode, GraphPermission, GraphRelation,
    GraphRequest, GraphRequestKind, GraphRequestStatus, NewGraphNode, NodeDerived, NodeState,
    RelationKind, ServesChange, ServesEdit,
};
use crate::http_server::dispatch::dispatch_command;
use crate::http_server::EmitExt;

pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
pub const JEAN_MCP_STDIO_ARG: &str = "--jean-mcp-stdio";
pub const JEAN_MCP_SOCKET_ENV: &str = "JEAN_MCP_SOCKET";
pub const JEAN_MCP_TOKEN_ENV: &str = "JEAN_MCP_TOKEN";
pub const JEAN_MCP_SESSION_ENV: &str = "JEAN_MCP_SESSION";
pub const JEAN_MCP_DEPTH_ENV: &str = "JEAN_MCP_DEPTH";

/// Marks the stdio child as the dialog-only server (see [`McpRole::Dialog`]).
pub const JEAN_MCP_DIALOG_ARG: &str = "--dialog";
/// Tool name Claude is pointed at via `--permission-prompt-tool`.
pub const PERMISSION_PROMPT_TOOL: &str = "permission_prompt";

/// Which surface a Jean MCP endpoint exposes.
///
/// The two roles share one socket, one token and one stdio binary; they differ
/// only in the tool registry they advertise and in who may call them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpRole {
    /// The user-facing Jean server: worktrees, sessions, git, GitHub. Gated on
    /// the `jean_mcp_enabled` preference.
    Full,
    /// Internal-only. Exposes exactly one tool, [`PERMISSION_PROMPT_TOOL`],
    /// which Claude Code calls to resolve permission requests and the dialog
    /// tools (`AskUserQuestion`, `EnterPlanMode`, `ExitPlanMode`).
    ///
    /// Deliberately independent of `jean_mcp_enabled`: pointing
    /// `--permission-prompt-tool` at a tool that does not resolve kills the
    /// run with `exit=1` at the first permission check, so a user toggling the
    /// Jean MCP server off must not take Claude's chat down with it.
    ///
    /// Never exposed to the model — Claude consumes the permission-prompt tool
    /// internally and keeps it out of the model's tool list.
    Dialog,
}

impl McpRole {
    pub fn from_args<I: IntoIterator<Item = S>, S: AsRef<str>>(args: I) -> Self {
        if args.into_iter().any(|a| a.as_ref() == JEAN_MCP_DIALOG_ARG) {
            Self::Dialog
        } else {
            Self::Full
        }
    }
}

const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);
const RATE_LIMITED_TOOLS: &[&str] = &[
    "add_artifact",
    "create_report",
    "update_report",
    "add_follow_up",
    "add_project",
    "archive_session",
    "archive_worktree",
    "cancel_schedule",
    "cancel_session_run",
    "clone_project",
    "create_commit",
    "create_pull_request",
    "create_automation",
    "create_schedule",
    "create_session",
    "create_worktree",
    "create_worktree_from_existing_branch",
    "delete_worktree",
    "edit_follow_up",
    "import_worktree",
    "init_project",
    "merge_pull_request",
    "move_session",
    "open_in_browser",
    "permanently_delete_worktree",
    "push_worktree",
    "run_automation",
    "run_review",
    "send_chat_message",
    "send_to_agent",
    "set_session_model",
    "rename_session",
    "set_session_label",
    "set_session_status",
    "set_session_todo",
    "start_run_environment",
    "unarchive_session",
    "unarchive_worktree",
    // Forwards to another instance, which applies its own limits too (#94).
    "remote_tool",
    // Graph layer writes
    "create_node",
    "update_node",
    "set_node_state",
    "send_request",
    "set_serves",
    "create_graph",
    // Sidebar folders
    "create_folder",
    "move_project",
    "rename_folder",
    "delete_folder",
];
const DEFAULT_MCP_DIFF_MAX_BYTES: usize = 60_000;
const MAX_MCP_DIFF_BYTES: usize = 200_000;
const DEFAULT_LABEL_COLOR: &str = "#eab308";

static RATE_BUCKETS: Lazy<std::sync::Mutex<HashMap<String, VecDeque<Instant>>>> =
    Lazy::new(|| std::sync::Mutex::new(HashMap::new()));

#[derive(Debug)]
pub struct ToolError {
    pub code: i32,
    pub message: String,
}

impl ToolError {
    pub fn invalid_params(msg: impl Into<String>) -> Self {
        Self {
            code: -32602,
            message: msg.into(),
        }
    }
    pub fn internal(msg: impl Into<String>) -> Self {
        Self {
            code: -32000,
            message: msg.into(),
        }
    }
}

pub fn current_depth() -> u32 {
    std::env::var(JEAN_MCP_DEPTH_ENV)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
}

pub fn next_depth() -> u32 {
    current_depth().saturating_add(1)
}

/// Sent to the client on `initialize`, which usually puts it in the model's
/// system prompt. It is in the context of every session that enables this
/// server, so keep it short: each line has to prevent a fan-out of calls or a
/// wrong-id error to earn its place.
const JEAN_MCP_INSTRUCTIONS: &str = concat!(
    "Splitkick manages git worktrees and AI chat sessions across your projects.\n\n",
    "- get_current_context tells you which session, worktree and project you are in, and which session started yours (parentSession).\n",
    "- To change your own session, omit sessionId: rename_session renames it, set_session_label ",
    "labels it, set_session_status and set_session_todo mark it.\n",
    "- list_all_sessions gives a cross-project overview (status, idle days, labels, linked PR) ",
    "and search_sessions finds a session by topic or name. Both answer in one call. ",
    "Do not loop list_sessions over every worktree.\n",
    "- read_session_messages reads one session. Pass role \"user\" or excludeTools true to keep the output small.\n",
    "- An agent is one named, unique session in a role. To give work to one (\"tell the Release manager to ...\"), ",
    "call list_agents, then send_to_agent with its name.\n",
    "- sessionId, worktreeId and projectId are Splitkick ids, not git branch or directory names. ",
    "Take them from the list and search tools.\n",
    "- Sessions come with a link (splitkick://session/<id>). To point the user to a session, ",
    "write a markdown link with its name: [Session name](link).\n",
    "- A splitkick:// link in a message names an object. Resolve it by kind:\n",
    "  - splitkick://session/<id>: read_session_messages with sessionId <id>.\n",
    "  - splitkick://worktree/<id>: get_worktree with worktreeId <id>.\n",
    "  - splitkick://project/<id>: get_project_context with projectId <id>.\n",
    "  - splitkick://agent/<id>: send_to_agent with agent <id>; list_agents shows its session.\n",
    "  - splitkick://connection/<id>: remote_tool with instance <id>.\n",
    "- add_artifact registers a working file of this session. create_report saves a result the user keeps: it outlives the session and gets a new version with update_report.\n",
    "- Archiving and deleting cannot be undone from here. Show the user what you propose and wait for a yes.\n",
    "- An automation is a saved prompt with params. list_automations shows them; run_automation starts one in a new session.\n",
    "- For another machine (\"on my other Mac\"), call list_instances, then remote_tool with that instance."
);

pub fn initialize_result(role: McpRole) -> Value {
    match role {
        // No instructions: the dialog server is invisible to the model, so any
        // text here would be context the model pays for and can never use.
        McpRole::Dialog => json!({
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": { "tools": {} },
            "serverInfo": { "name": crate::brand::MCP_DIALOG_SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
        }),
        McpRole::Full => json!({
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": { "tools": {}, "prompts": {} },
            "serverInfo": { "name": crate::brand::MCP_SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
            "instructions": JEAN_MCP_INSTRUCTIONS,
        }),
    }
}

pub fn tools_list_result(role: McpRole) -> Value {
    match role {
        McpRole::Dialog => json!({ "tools": dialog_tool_registry() }),
        McpRole::Full => json!({ "tools": tool_registry() }),
    }
}

/// The dialog server's entire surface.
///
/// Claude passes `{tool_name, input, tool_use_id}` and expects one text block
/// containing `{"behavior":"allow","updatedInput":{…}}` or
/// `{"behavior":"deny","message":"…"}`.
pub fn dialog_tool_registry() -> Value {
    json!([
        {
            "name": PERMISSION_PROMPT_TOOL,
            "description": "Internal Splitkick tool. Resolves Claude Code permission requests and interactive dialogs against the Splitkick UI.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tool_name": {"type": "string", "description": "Name of the tool requesting permission."},
                    "input": {"type": "object", "description": "The requesting tool's input."},
                    "tool_use_id": {"type": "string", "description": "Tool call id, used to match the UI response."}
                },
                "required": ["tool_name", "input"],
                "additionalProperties": true
            }
        }
    ])
}

/// The workflows an agent should follow for the two questions the session
/// tools exist for.
///
/// These are MCP prompts rather than a Claude Code skill on purpose: Jean runs
/// many backends, a prompt is backend-neutral and user-invocable, and its text
/// only enters the context when someone asks for it. The content is static, so
/// the stdio child answers `prompts/list` and `prompts/get` by itself and never
/// has to reach the app.
pub fn prompts_list_result() -> Value {
    json!({
        "prompts": [
            {
                "name": "review_sessions_for_archiving",
                "description": "Review Splitkick sessions across projects and recommend which ones can be archived.",
                "arguments": [
                    {"name": "projectId", "description": "Only review this project.", "required": false},
                    {"name": "idleForDays", "description": "Ignore sessions that were active in the last N days. Default 14.", "required": false}
                ],
            },
            {
                "name": "find_session",
                "description": "Find the Splitkick session(s) about a topic.",
                "arguments": [
                    {"name": "topic", "description": "What the session was about.", "required": true},
                    {"name": "projectId", "description": "Only search this project.", "required": false}
                ],
            }
        ]
    })
}

fn prompt_argument(params: &Value, key: &str) -> Option<String> {
    params
        .get("arguments")
        .and_then(|arguments| arguments.get(key))
        .and_then(|value| match value {
            Value::String(text) => Some(text.trim().to_string()),
            Value::Number(number) => Some(number.to_string()),
            _ => None,
        })
        .filter(|text| !text.is_empty())
}

pub fn prompts_get_result(params: &Value) -> Result<Value, ToolError> {
    let name = params
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| ToolError::invalid_params("missing 'name'"))?;
    let project_id = prompt_argument(params, "projectId");

    let (description, text) = match name {
        "review_sessions_for_archiving" => {
            let idle_for_days = prompt_argument(params, "idleForDays")
                .and_then(|value| value.parse::<u64>().ok())
                .unwrap_or(14);
            let scope = project_id
                .as_ref()
                .map(|id| format!(" in project {id}"))
                .unwrap_or_default();
            let project_filter = project_id
                .as_ref()
                .map(|id| format!(", projectId: \"{id}\""))
                .unwrap_or_default();
            (
                "Review Splitkick sessions and recommend which ones can be archived.",
                format!(
                    "Help me decide which Splitkick sessions I can archive{scope}.\n\n\
1. Call list_all_sessions with {{ idleForDays: {idle_for_days}, sort: \"stale\", includeRecap: true{project_filter} }}.\n\
2. Sort the result into three groups:\n\
\u{20}  - Safe to archive: the work is finished or merged, manualStatus is \"completed\", there is no open PR, and nothing is uncommitted or unpushed.\n\
\u{20}  - Needs a look: an open PR, uncommitted or unpushed work, waitingForInput, or a recap that does not say whether the work is done.\n\
\u{20}  - Keep: pinned, starred, or status \"running\" or \"resumable\".\n\
\u{20}  Call list_all_sessions again with includeOpenWork true for the candidates when you need the git counts.\n\
3. When a recap does not say enough, call read_session_messages with role \"user\" and limit 10 before you judge.\n\
4. Show me one table: session, workspace, idle days, status, a one-line recap, and your recommendation.\n\
5. Archive nothing yet. Wait for my confirmation, then call archive_session for the sessions I approve."
                ),
            )
        }
        "find_session" => {
            let topic = prompt_argument(params, "topic")
                .ok_or_else(|| ToolError::invalid_params("missing required argument 'topic'"))?;
            let scope = project_id
                .as_ref()
                .map(|id| format!(" in project {id}"))
                .unwrap_or_default();
            let project_filter = project_id
                .as_ref()
                .map(|id| format!(", projectId: \"{id}\""))
                .unwrap_or_default();
            (
                "Find the Splitkick session(s) about a topic.",
                format!(
                    "Find the Splitkick session(s) about \"{topic}\"{scope}.\n\n\
1. Call search_sessions with {{ query: \"{topic}\"{project_filter}, includeArchived: true }}.\n\
2. If nothing comes back, try again with a shorter or more distinctive query, such as a file name, an error string or an issue number, before you decide the session does not exist.\n\
3. For the best matches, call read_session_messages with role \"user\" and limit 10 to see what was actually asked.\n\
4. Report each match as: session name, workspace, project, when it was last active, and one line about what it covered. If there is no such session, say so plainly instead of guessing."
                ),
            )
        }
        other => {
            return Err(ToolError::invalid_params(format!(
                "Unknown prompt: {other}"
            )))
        }
    };

    Ok(json!({
        "description": description,
        "messages": [{
            "role": "user",
            "content": { "type": "text", "text": text },
        }],
    }))
}

#[derive(Debug)]
pub struct ToolCallRequest {
    pub name: String,
    pub arguments: Value,
}

pub fn extract_tool_call(params: Value) -> Result<ToolCallRequest, ToolError> {
    let name = params
        .get("name")
        .and_then(|v| v.as_str())
        .map(ToOwned::to_owned)
        .ok_or_else(|| ToolError::invalid_params("missing 'name'"))?;
    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    Ok(ToolCallRequest { name, arguments })
}

pub fn handle_protocol_message(
    body: Value,
    role: McpRole,
    call_tool: impl FnMut(ToolCallRequest) -> Result<Value, String>,
) -> Option<Value> {
    let id = body.get("id").cloned();
    let method = body.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = body.get("params").cloned().unwrap_or(Value::Null);

    // The dialog server advertises no prompts capability, so answer prompt
    // methods as unsupported rather than leaking the full server's list.
    if role == McpRole::Dialog && matches!(method, "prompts/list" | "prompts/get") {
        return Some(jsonrpc_error(
            id,
            -32601,
            &format!("Method not found: {method}"),
        ));
    }

    match method {
        "initialize" => Some(jsonrpc_ok(id, initialize_result(role))),
        "notifications/initialized" => None,
        "tools/list" => Some(jsonrpc_ok(id, tools_list_result(role))),
        "prompts/list" => Some(jsonrpc_ok(id, prompts_list_result())),
        "prompts/get" => Some(match prompts_get_result(&params) {
            Ok(result) => jsonrpc_ok(id, result),
            Err(e) => jsonrpc_error(id, e.code, &e.message),
        }),
        "tools/call" => Some(
            match extract_tool_call(params)
                .map_err(|e| e.message)
                .and_then(call_tool)
            {
                Ok(result) => jsonrpc_ok(id, result),
                Err(e) => jsonrpc_error(id, -32000, &e),
            },
        ),
        "ping" => Some(jsonrpc_ok(id, json!({}))),
        _ => Some(jsonrpc_error(
            id,
            -32601,
            &format!("Method not found: {method}"),
        )),
    }
}

pub fn tool_registry() -> Value {
    // Split into multiple json! arrays so the macro does not hit recursion_limit.
    let mut tools = tool_registry_core().as_array().cloned().unwrap_or_default();
    if let Some(session) = tool_registry_session().as_array() {
        tools.extend(session.iter().cloned());
    }
    if let Some(ship) = tool_registry_ship_loop().as_array() {
        tools.extend(ship.iter().cloned());
    }
    if let Some(graphs) = tool_registry_graphs().as_array() {
        tools.extend(graphs.iter().cloned());
    }
    if let Some(remote) = tool_registry_remote().as_array() {
        tools.extend(remote.iter().cloned());
    }
    if let Some(folders) = tool_registry_folders().as_array() {
        tools.extend(folders.iter().cloned());
    }
    if let Some(automations) = tool_registry_automations().as_array() {
        tools.extend(automations.iter().cloned());
    }
    if let Some(reports) = tool_registry_reports().as_array() {
        tools.extend(reports.iter().cloned());
    }
    Value::Array(tools)
}

/// Reports (#176): global, versioned outputs outside sessions.
/// Contract: `docs/developer/reports.md`.
fn tool_registry_reports() -> Value {
    json!([
        {"name":"create_report","description":"Save a Splitkick report: a versioned output that outlives this session and its worktree (shown in the Reports tab). Use it for results the user keeps (an audit, a summary, a dashboard); use add_artifact for working files of this session. Give exactly one of: content (inline markdown), files (paths; relative paths resolve in this session's worktree; one folder = a folder report), url. Files are copied. Limits: 20 MB per file, 100 MB per version, 1000 files, no symlinks. A limit makes the call fail: make the input smaller, or ask the user and then pass force: true (lifts the byte limits for a single file only). Returns the report with its id; tell the user its title.","inputSchema":{"type":"object","properties":{"title":{"type":"string","minLength":1},"kind":{"type":"string","enum":["markdown","html","pdf","image","video","folder","url"],"description":"Default: from the input (content = markdown, url = url, a folder or several files = folder, else the file extension)."},"content":{"type":"string","description":"Inline markdown. Stored as report.md."},"files":{"type":"array","items":{"type":"string"},"minItems":1,"description":"File or folder paths."},"url":{"type":"string","description":"http(s) link for a url report."},"projectId":{"type":"string","description":"Default: the calling session's project."},"tags":{"type":"array","items":{"type":"string"}},"note":{"type":"string","description":"Short description of the report."},"change":{"type":"string","description":"What version 1 holds."},"force":{"type":"boolean","description":"Lift the byte limits for a single file. Only after the user agreed."},"sessionId":{"type":"string","description":"Default: the calling session."}},"required":["title"],"additionalProperties":false}},
        {"name":"update_report","description":"Add a new version to a Splitkick report. Give exactly one of content, files or url, the same way as create_report, and say what changed. Older versions stay readable. When the content equals the newest version, no version is added and the result has unchanged: true (title, note and tags still update). Same limits and force rule as create_report.","inputSchema":{"type":"object","properties":{"reportId":{"type":"string"},"change":{"type":"string","minLength":1,"description":"What changed against the previous version."},"content":{"type":"string"},"files":{"type":"array","items":{"type":"string"},"minItems":1},"url":{"type":"string"},"title":{"type":"string"},"note":{"type":"string"},"tags":{"type":"array","items":{"type":"string"}},"force":{"type":"boolean"},"sessionId":{"type":"string","description":"Default: the calling session."}},"required":["reportId","change"],"additionalProperties":false}},
        {"name":"list_reports","description":"List Splitkick reports, newest change first: id, title, kind, project, tags, latest version, updatedAt, unread. Filter by projectId, tag or sessionId (a session that wrote a version).","inputSchema":{"type":"object","properties":{"projectId":{"type":"string"},"tag":{"type":"string"},"sessionId":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":200,"description":"Default 20."}},"additionalProperties":false}},
        {"name":"read_report","description":"Read one Splitkick report: its metadata, all versions (number, change, session, time, files) and, for the chosen version (default: newest), the absolute paths of its files and the text of report.md (up to 200 KB).","inputSchema":{"type":"object","properties":{"reportId":{"type":"string"},"version":{"type":"integer","minimum":1}},"required":["reportId"],"additionalProperties":false}}
    ])
}

/// Automations (#175): saved prompt runs.
fn tool_registry_automations() -> Value {
    json!([
        {"name":"list_automations","description":"List Splitkick automations: saved prompts with {{param}} slots that run in a new session each time. Returns id, name, description, params (name, label, default), project, target (base, worktree or new_worktree), trigger (manual or cron + tz), enabled, next run and the last run with its session link.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"run_automation","description":"Start one run of a Splitkick automation in a new session. Give the automation's name or id (from list_automations) and a value for every param without a default. Returns at once with the session id and link; it does not wait for the answer. The run never gets a higher execution mode than the calling session (plan < build < yolo).","inputSchema":{"type":"object","properties":{"automation":{"type":"string","description":"Automation name (any case) or id."},"params":{"type":"object","additionalProperties":{"type":"string"},"description":"Values for the params, by name."}},"required":["automation"],"additionalProperties":false}},
        {"name":"create_automation","description":"Save a Splitkick automation: a prompt with {{param}} slots that runs in a new session each time (Run now in the Automations tab, run_automation, or a repeat time). Every {{name}} in the prompt must be a param. A repeating automation needs a default for every param. The execution mode is capped at the calling session's mode.","inputSchema":{"type":"object","properties":{"name":{"type":"string","minLength":1,"description":"Unique name."},"prompt":{"type":"string","minLength":1,"description":"The message each run sends, with {{param}} slots."},"description":{"type":"string"},"params":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"label":{"type":"string"},"default":{"type":"string"}},"required":["name"],"additionalProperties":false}},"projectId":{"type":"string","description":"Defaults to the calling session's project."},"worktree":{"type":"string","description":"\"base\" (default: the project's base checkout), \"new\" (a new worktree per run) or a worktree id."},"cron":{"type":"string","description":"Repeat rule, 5-field cron. Omit for an automation that runs only on demand."},"tz":{"type":"string","description":"IANA time zone for cron. Default: the host's time zone."},"backend":{"type":"string"},"model":{"type":"string"},"executionMode":{"type":"string","enum":["plan","build","yolo"]}},"required":["name","prompt"],"additionalProperties":false}}
    ])
}

/// Sidebar folders: the same commands the sidebar uses (`create_folder`,
/// `move_item`, `rename_folder`, `delete_folder` in `projects::commands`).
fn tool_registry_folders() -> Value {
    json!([
        {"name":"create_folder","description":"Create a sidebar folder to group projects. Folders nest at most 3 levels deep. When the name is taken at that level, Splitkick adds \" (2)\", \" (3)\" and so on; the result has the name used. Returns folderId. Sort projects into it with move_project.","inputSchema":{"type":"object","properties":{"name":{"type":"string","description":"Folder name."},"parentId":{"type":"string","description":"Optional id of the folder to create it in (kind \"folder\" in list_projects). Omit for the top level."}},"required":["name"],"additionalProperties":false}},
        {"name":"move_project","description":"Move a project or a folder into a sidebar folder, or back to the top level. A folder cannot go into itself or its own subfolder, and nesting stays within 3 levels. Returns the moved item with its new parentId.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string","description":"Id of the project or folder to move (from list_projects)."},"folderId":{"type":["string","null"],"description":"Id of the target folder. Omit or null for the top level."},"position":{"type":"integer","minimum":0,"description":"Index at the target level, 0 = first. Omit to put it at the end. The sidebar lists folders before projects."}},"required":["projectId"],"additionalProperties":false}},
        {"name":"rename_folder","description":"Rename a sidebar folder. Fails when another folder at the same level has that name. Does not rename projects.","inputSchema":{"type":"object","properties":{"folderId":{"type":"string"},"name":{"type":"string","description":"New folder name."}},"required":["folderId","name"],"additionalProperties":false}},
        {"name":"delete_folder","description":"Delete an empty sidebar folder. Fails when the folder still holds projects or folders and names them; move them out first with move_project. Never deletes projects.","inputSchema":{"type":"object","properties":{"folderId":{"type":"string"}},"required":["folderId"],"additionalProperties":false}},
    ])
}

/// Tools that reach other Splitkick instances (#94). Contract:
/// `docs/developer/remote-mcp.md`.
fn tool_registry_remote() -> Value {
    json!([
        {"name":"list_instances","description":"List the other Splitkick instances the user connected (Remote Connections): id, name, url, reachable, version, and error when unreachable. errors.claude is set when the instance's last Claude run failed to log in (kind auth_failed, message, seenAt), or, before any run failed, when the usage fetch of its active Claude account found the login expired or refused (kind auth_failed, message, source: \"usage\"): do not send Claude work there until someone logs in again. Use the name or id with remote_tool.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"remote_tool","description":"Run one Splitkick MCP tool on another connected Splitkick instance and return its result unchanged, tagged with the instance. Example: instance \"Mac 2\", tool \"list_projects\", then \"send_chat_message\" with a sessionId from that instance. Ids and links in the result belong to that instance: pass them back through remote_tool, never to local tools. One hop only: the remote cannot forward further. Graph writes (create_node, update_node, set_node_state, send_request, set_serves, create_graph) are refused remotely; read and session tools work. Tools that act on the calling session (get_current_context, set_session_status without sessionId) have no session on the remote side.","inputSchema":{"type":"object","properties":{"instance":{"type":"string","description":"Instance name or id from list_instances."},"tool":{"type":"string","description":"MCP tool name on the remote instance, e.g. list_projects, list_all_sessions, read_session_messages, send_chat_message."},"arguments":{"type":"object","description":"Arguments for that tool, as its own schema describes.","additionalProperties":true}},"required":["instance","tool"],"additionalProperties":false}},
    ])
}

/// Graph layer tools. Contract: `docs/developer/graph-layer.md` ("MCP tools").
fn tool_registry_graphs() -> Value {
    let relations = json!({"type":"array","items":{"type":"object","properties":{"kind":{"type":"string","enum":["depends-on","blocked-by","part-of","relates-to"]},"target":{"type":"string","description":"Node id in this graph, <graphId>#<nodeId> for another graph, or free text (blocked-by only)."}},"required":["kind","target"],"additionalProperties":false}});
    let attachments = json!({"type":"array","items":{"type":"object","properties":{"kind":{"type":"string","description":"For example issue, pr, doc, note."},"value":{"type":"string"}},"required":["kind","value"],"additionalProperties":false}});
    let properties = json!({"type":"object","additionalProperties":{"type":"string"},"description":"String key/value pairs, for example {\"quarter\":\"2027-Q1\"}."});
    let why =
        json!({"type":"string","description":"One sentence: why you make this change. Required."});
    let state = json!({"type":"string","enum":["proposed","committed","done","dropped"]});
    json!([
        {"name":"list_graphs","description":"List the Splitkick graphs (roadmaps): id, title, type, file, node count, open requests. Needs graph permission read.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"read_graph","description":"Read one graph: its nodes with derived blocked/blockers/progress/active and serving sessions, plus open requests. Node refs are <graphId>#<nodeId>. Needs read.","inputSchema":{"type":"object","properties":{"graphId":{"type":"string"}},"required":["graphId"],"additionalProperties":false}},
        {"name":"create_node","description":"Add a node to a graph. Needs write; a state other than proposed needs manage. Give a why. Returns the node and its ref <graphId>#<nodeId>.","inputSchema":{"type":"object","properties":{"graphId":{"type":"string"},"title":{"type":"string"},"description":{"type":"string"},"state":state,"partOf":{"type":"string","description":"Parent node id (adds a part-of relation)."},"relations":relations,"attachments":attachments,"properties":properties,"why":why},"required":["graphId","title","why"],"additionalProperties":false}},
        {"name":"update_node","description":"Change a node: title, description, properties, relations, attachments. Use set_node_state for the state. Needs write. Give a why.","inputSchema":{"type":"object","properties":{"graphId":{"type":"string"},"nodeId":{"type":"string"},"title":{"type":"string"},"description":{"type":"string"},"setProperties":properties,"removeProperties":{"type":"array","items":{"type":"string"}},"addRelations":relations,"removeRelations":relations,"addAttachments":attachments,"removeAttachments":attachments,"why":why},"required":["graphId","nodeId","why"],"additionalProperties":false}},
        {"name":"set_node_state","description":"Set a node's state. proposed needs write; committed, done and dropped need manage (without it, ask with send_request kind accept-done). Give a why.","inputSchema":{"type":"object","properties":{"graphId":{"type":"string"},"nodeId":{"type":"string"},"state":state,"why":why},"required":["graphId","nodeId","state","why"],"additionalProperties":false}},
        {"name":"send_request","description":"Ask the user about a node: accept-done (mark it done; list evidence) or decision (pick an option; blocker = the blocked-by text it resolves). Needs write.","inputSchema":{"type":"object","properties":{"graphId":{"type":"string"},"nodeId":{"type":"string"},"kind":{"type":"string","enum":["accept-done","decision"]},"title":{"type":"string"},"body":{"type":"string"},"evidence":{"type":"array","items":{"type":"string"}},"options":{"type":"array","items":{"type":"string"}},"blocker":{"type":"string"}},"required":["graphId","nodeId","kind","title"],"additionalProperties":false}},
        {"name":"set_serves","description":"Change which graph nodes a session serves. Each ref is <graphId>#<nodeId> or <graphId> for the whole graph. Give either 'serves' (replaces the whole list) or 'add' and/or 'remove' (removing a ref that is not there is a no-op). Returns the resulting list with graph and node titles. Without sessionId it changes the calling session (any permission). With another session's sessionId it needs graph permission manage and a 'reason'; the change goes into the graph change log, where the user can review and revert it. get_current_context shows the current list.","inputSchema":{"type":"object","properties":{"serves":{"type":"array","items":{"type":"string"},"description":"Replace the whole list with these refs ([] clears it). Do not combine with add/remove."},"add":{"type":"array","items":{"type":"string"},"description":"Refs to add; the others stay."},"remove":{"type":"array","items":{"type":"string"},"description":"Refs to remove; the others stay."},"sessionId":{"type":"string","description":"Session to change. Omit for the calling session. Another session needs graph permission manage and a reason."},"reason":{"type":"string","description":"Required for another session: one sentence why. Goes into the graph change log."}},"additionalProperties":false}},
        {"name":"list_requests","description":"List the requests of a graph, newest first, with the user's answer once given. Use it to follow up on your send_request calls (mine: true). Node refs are <graphId>#<nodeId>. Needs read.","inputSchema":{"type":"object","properties":{"graphId":{"type":"string"},"status":{"type":"string","enum":["open","answered","all"],"default":"all","description":"answered = accepted, sent-back or answered."},"mine":{"type":"boolean","default":false,"description":"Only requests sent by this session."},"nodeId":{"type":"string"}},"required":["graphId"],"additionalProperties":false}},
        {"name":"list_changes","description":"Read a graph's change log, newest first: who changed what and why, and which changes were reverted (revertedByUser = the user undid it). Does not mark anything as seen. Node refs are <graphId>#<nodeId>. Needs read.","inputSchema":{"type":"object","properties":{"graphId":{"type":"string"},"nodeId":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":200,"default":30},"since":{"type":"integer","minimum":0,"description":"Only changes at or after this time (ms since epoch)."},"withSnapshots":{"type":"boolean","default":false,"description":"Add the node before and after each change (large)."}},"required":["graphId"],"additionalProperties":false}},
        {"name":"create_graph","description":"Create a new graph file and register it. Give either path (absolute .yml/.yaml, ~/ allowed) or projectId (file inside that project's repo, default .splitkick/graphs/<slug>.yml). Needs manage. Give a why. Returns the graph id; node refs are <graphId>#<nodeId>.","inputSchema":{"type":"object","properties":{"title":{"type":"string"},"graphType":{"type":"string","description":"One free word, for example roadmap, plan, release."},"path":{"type":"string","description":"Absolute path of the new .yml file. Not with projectId."},"projectId":{"type":"string","description":"Put the file inside this project's repo. Not with path."},"relativePath":{"type":"string","description":"With projectId: path inside the repo. Default .splitkick/graphs/<slug of title>.yml."},"why":why},"required":["title","graphType","why"],"additionalProperties":false}}
    ])
}

fn tool_registry_core() -> Value {
    json!([
        {"name":"list_projects","description":"List all Splitkick projects (id, name, path, default_branch, kind). kind is \"git\", \"plain\" (a folder without git: base session only, no worktrees, diffs, commits, PRs or GitHub tools) or \"folder\" (a sidebar group).","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"add_project","description":"Add an existing local git repository as a Splitkick project. Path must already be a git repo (use init_project for a new folder, or clone_project for a remote URL), unless plain is true: then any folder becomes a plain project without git (base session only). Returns the created project (id, name, path, default_branch).","inputSchema":{"type":"object","properties":{"path":{"type":"string","description":"Absolute path to an existing local git repository, or any folder when plain is true."},"plain":{"type":"boolean","description":"Add the folder as a plain project without git. Default false."},"parentId":{"type":"string","description":"Optional Splitkick folder/project parent id for nesting in the project list."}},"required":["path"],"additionalProperties":false}},
        {"name":"clone_project","description":"Clone a remote git repository to a local path and add it as a Splitkick project. Returns the created project.","inputSchema":{"type":"object","properties":{"url":{"type":"string","description":"Git remote URL to clone (https or ssh)."},"path":{"type":"string","description":"Absolute local path where the repo should be cloned."},"parentId":{"type":"string","description":"Optional Splitkick folder/project parent id for nesting in the project list."}},"required":["url","path"],"additionalProperties":false}},
        {"name":"init_project","description":"Create a new git repository at path (creating the directory if needed) and add it as a Splitkick project. Use add_project instead when the path is already a git repo. Returns the created project.","inputSchema":{"type":"object","properties":{"path":{"type":"string","description":"Absolute path for the new project directory."},"parentId":{"type":"string","description":"Optional Splitkick folder/project parent id for nesting in the project list."}},"required":["path"],"additionalProperties":false}},
        {"name":"list_worktrees","description":"List all worktrees for a project.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string"}},"required":["projectId"],"additionalProperties":false}},
        {"name":"get_worktree","description":"Get a single worktree by id (path, branch, status, etc.).","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"get_project_context","description":"Get project-level context needed by orchestration agents: project settings, linked projects, default branch/backend, and worktree counts. Does not read arbitrary repo files.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string"}},"required":["projectId"],"additionalProperties":false}},
        {"name":"list_github_issues","description":"List GitHub issues for a project. Pass projectId; the server resolves the repo path.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string"},"state":{"type":"string","enum":["open","closed","all"],"default":"open"}},"required":["projectId"],"additionalProperties":false}},
        {"name":"list_github_prs","description":"List GitHub pull requests for a project. Pass projectId; the server resolves the repo path.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string"},"state":{"type":"string","enum":["open","closed","merged","all"],"default":"open"}},"required":["projectId"],"additionalProperties":false}},
        {"name":"list_security_issues","description":"List Dependabot security alerts for a project using the same backend command as the UI. Pass projectId; the server resolves the repo path.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string"},"state":{"type":"string","enum":["open","dismissed","fixed","auto_dismissed","all"],"default":"open"}},"required":["projectId"],"additionalProperties":false}},
        {"name":"list_security_advisories","description":"List repository security advisories for a project using the same backend command as the UI. Pass projectId; the server resolves the repo path.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string"},"state":{"type":"string","enum":["draft","published","triage","closed","all"],"default":"all"}},"required":["projectId"],"additionalProperties":false}},
        {"name":"list_linear_issues","description":"List Linear issues for a project using the same backend command as the UI. Pass projectId; Linear API config is resolved from project/global settings.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string"}},"required":["projectId"],"additionalProperties":false}},
        {"name":"create_worktree","description":"Create a new worktree for a project. Provide issueNumber or prNumber for a GitHub issue/PR, linearIssueIdentifier (e.g. \"PLA-215\") for a Linear issue, or ghsaId (e.g. \"GHSA-xxxx-xxxx-xxxx\") for a repository security advisory; these are mutually exclusive. Splitkick fetches the chosen context and attaches it to the worktree, reusing the same branch naming and context-loading as the Splitkick UI. Pass action=\"start_autoinvestigating\" to create a session and start investigating (and magic-fix when the Magic Prompts execution mode is yolo) the issue/PR/Linear issue/security advisory with the Magic Prompts settings default backend/model. This never switches/opens Splitkick's UI unless the user opens the worktree separately. Returns once the worktree is saved, so its id works for create_session at once; if git takes longer, the result has ready: false — then poll get_worktree with that id.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string"},"baseBranch":{"type":"string"},"customName":{"type":"string"},"issueNumber":{"type":"integer","minimum":1},"prNumber":{"type":"integer","minimum":1},"linearIssueIdentifier":{"type":"string","description":"Linear issue identifier like \"PLA-215\". Mutually exclusive with issueNumber/prNumber/ghsaId."},"ghsaId":{"type":"string","description":"Repository security advisory GHSA id like \"GHSA-xxxx-xxxx-xxxx\". Mutually exclusive with issueNumber/prNumber/linearIssueIdentifier."},"action":{"type":"string","enum":["start_autoinvestigating"]}},"required":["projectId"],"additionalProperties":false}},
        {"name":"create_worktree_from_existing_branch","description":"Create a Splitkick worktree from an existing local or remote-tracking branch (branch name is used as the worktree name). Does not open Splitkick's UI. Prefer create_worktree for new branches; use this when the branch already exists.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string"},"branchName":{"type":"string","description":"Existing branch name to check out into a new worktree path."}},"required":["projectId","branchName"],"additionalProperties":false}},
        {"name":"import_worktree","description":"Import an existing git worktree/directory on disk into a Splitkick project. Path must already exist and be a git worktree or repo. Does not create a new git worktree. Does not open Splitkick's UI.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string"},"path":{"type":"string","description":"Absolute path to an existing git worktree directory."}},"required":["projectId","path"],"additionalProperties":false}},
        {"name":"rename_worktree","description":"Rename a worktree's display name in Splitkick (does not rename the git branch or folder).","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"},"newName":{"type":"string","description":"New display name. Must be unique within the project."}},"required":["worktreeId","newName"],"additionalProperties":false}},
        {"name":"archive_worktree","description":"Archive a worktree (hide from the active project canvas). Cancels running sessions for the worktree. Base sessions cannot be archived. Prefer this over delete when work may still be needed.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"unarchive_worktree","description":"Restore an archived worktree to the active project canvas. Fails if the worktree directory no longer exists on disk.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"list_archived_worktrees","description":"List archived worktrees. Optionally filter by projectId. Active worktrees are not included (use list_worktrees for those).","inputSchema":{"type":"object","properties":{"projectId":{"type":"string","description":"Optional project id to filter archived worktrees."}},"additionalProperties":false}},
        {"name":"delete_worktree","description":"Start permanently deleting an active (non-archived) worktree in the background: removes Splitkick tracking, git worktree, and branch. Returns started=true when cleanup is accepted, not completion. Destructive and irreversible when cleanup succeeds. Cannot delete base sessions. Prefer archive_worktree when unsure.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"permanently_delete_worktree","description":"Start permanently deleting an already-archived worktree in the background (storage + git worktree/branch cleanup). Returns started=true when cleanup is accepted, not completion. Fails immediately if the worktree is not archived — archive it first, or use delete_worktree for active worktrees.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"update_worktree_labels","description":"Update native Splitkick worktree labels. Use action=add/remove/set/clear. Returns the updated worktree.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"},"action":{"type":"string","enum":["add","remove","set","clear"]},"label":{"type":"object","properties":{"name":{"type":"string"},"color":{"type":"string","description":"Hex color like #eab308. Optional for add; ignored by remove."},"pinned":{"type":"boolean","description":"Show this label as a project-view filter tab for the current project."}},"required":["name"],"additionalProperties":false},"labels":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"color":{"type":"string"},"pinned":{"type":"boolean","description":"Show this label as a project-view filter tab for the current project."}},"required":["name","color"],"additionalProperties":false}}},"required":["worktreeId","action"],"additionalProperties":false}}
    ])
}

fn tool_registry_session() -> Value {
    json!([
        {"name":"list_sessions","description":"List chat sessions in a worktree without loading full message history. Use before creating a session to avoid duplicates.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"},"includeArchived":{"type":"boolean","default":false}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"list_agents","description":"List the named agents. An agent is one unique, long-lived session that acts in a role (for example \"Release manager\" or \"Assistant\"); its scope is global or one project, and it has one current session. To give work to an agent (\"tell the Release manager to ...\"), call send_to_agent with its name. session is null when the agent's session was archived or deleted: the user must restart the agent in the Agents tab.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string","description":"Only the agents of this project, plus the global agents."}},"additionalProperties":false}},
        {"name":"send_to_agent","description":"Send a message to a named agent. The message goes into the queue of the agent's current session and runs as its next turn, after the turn that runs now, if any. Returns at once with the session id and link; it does not wait for the answer. Read the result later with get_session_status and read_session_messages. A name is looked up in your own project first, then among the global agents.","inputSchema":{"type":"object","properties":{"agent":{"type":"string","description":"Agent name (any case) or id from list_agents."},"message":{"type":"string","description":"What the agent must do. Give the full context: the agent does not see your conversation."},"projectId":{"type":"string","description":"Look the name up in this project instead of your own."}},"required":["agent","message"],"additionalProperties":false}},
        {"name":"list_all_sessions","description":"One call that lists every Splitkick session in every project, with effective status, idle days, manual status, labels, pins/stars, the To-Do mark (todoAt) and the linked issue/PR, plus a link to put in a markdown link. Prefer this over list_projects -> list_worktrees -> list_sessions when the question is about more than one worktree, such as \"which sessions can I archive?\" or \"what is still open?\". includeRecap and includeOpenWork read run logs and run git, so they are slower; turn them on only when you need them. Never archive or delete anything without asking the user first.","inputSchema":{"type":"object","properties":{"projectId":{"type":"string","description":"Only sessions in this project."},"includeArchived":{"type":"boolean","default":false,"description":"Also include archived sessions and sessions inside an archived worktree."},"idleForDays":{"type":"integer","minimum":0,"description":"Only sessions with no activity for at least this many days."},"status":{"type":["array","string"],"items":{"type":"string","enum":["idle","running","resumable","cancelled","error"]},"description":"Keep only these effective statuses. This is the live run state; the user's own status (completed, paused, review) is reported as manualStatus."},"sort":{"type":"string","enum":["recent","stale"],"default":"recent","description":"stale puts the oldest sessions first, which is what an archiving review wants."},"limit":{"type":"integer","minimum":1,"maximum":100,"default":100},"offset":{"type":"integer","minimum":0,"default":0,"description":"Pass back the nextOffset of the previous page."},"includeRecap":{"type":"boolean","default":false,"description":"Add the last \"## Recap\" block of each returned session. Usually enough to decide whether the work is finished."},"includeOpenWork":{"type":"boolean","default":false,"description":"Add uncommitted file and unpushed commit counts per worktree. Caps the page at 50."},"verbose":{"type":"boolean","default":false,"description":"Also return backend, model, provider, execution mode and timestamps."}},"additionalProperties":false}},
        {"name":"search_sessions","description":"Find a Splitkick session by topic. Searches message text and session names across every project in one call, newest first. Each result has a link for a markdown link to the session. Use this instead of reading sessions one by one to answer \"do we have a session about X?\". The query must be at least 3 characters.","inputSchema":{"type":"object","properties":{"query":{"type":"string","minLength":3,"description":"Text to look for in message content and session names."},"projectId":{"type":"string","description":"Only search this project."},"includeArchived":{"type":"boolean","default":false},"limit":{"type":"integer","minimum":1,"maximum":50,"default":20}},"required":["query"],"additionalProperties":false}},
        {"name":"create_session","description":"Create a new chat session in an existing non-archived worktree. Returns the session id needed for send_chat_message. Fails if the worktree is archived — call unarchive_worktree first.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"},"name":{"type":"string"},"backend":{"type":"string","enum":["claude","codex","cursor","opencode"]},"serves":{"type":"array","items":{"type":"string"},"description":"Graph refs the new session serves: <graphId>#<nodeId> or <graphId>."},"roleId":{"type":"string","description":"Start the session with this saved role, a session preset (its persona and graph permission apply). Needs graph permission manage."},"agentId":{"type":"string","description":"Deprecated name of roleId."},"graphPermission":{"type":"string","enum":["read","write","manage"],"description":"Graph permission of the new session, any level (also above the caller's). Default: the role's level; without a role, write, or read when the calling session is read-only. A read-only session passes read-only on to the sessions it starts."}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"send_chat_message","description":"Send a message to an existing non-archived session. Fire-and-forget: returns immediately. An idle session begins processing it and the result has status \"started\". A busy session (a run is in progress) gets it in its queue (the app's Queued prompts list): it runs as a new turn when the current run ends, and the result has status \"queued\" and position (1 = next). Fails immediately if the session or its worktree is archived — call unarchive_session / unarchive_worktree first. Use this to kick off investigations. If the session waits for the user's answer to a question, the new turn skips that question and the result has skippedPendingQuestion: true. When model/executionMode are omitted, Splitkick uses the session's selected model and execution mode (set via set_session_model or the Splitkick UI). Pass model for a one-shot override of this turn only. Pass executionMode to run this turn in that mode and make it the session's execution mode, so the UI and later turns use it too.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string"},"message":{"type":"string"},"model":{"type":"string","description":"Optional one-shot model override. When omitted, uses the session selected model (set_session_model / UI)."},"executionMode":{"type":"string","enum":["plan","build","yolo"],"description":"Optional execution mode. Runs this turn in it and saves it as the session execution mode (UI and later turns use it). When omitted, uses the session selected execution mode."}},"required":["sessionId","message"],"additionalProperties":false}},
        {"name":"archive_session","description":"Archive a chat session (hide it from the active session list). Prefer this over delete when history may still be useful. Cannot run send_chat_message on an archived session until unarchive_session is called.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string"}},"required":["sessionId"],"additionalProperties":false}},
        {"name":"unarchive_session","description":"Restore an archived chat session so it can run again. Also unarchives the parent worktree when it is archived. Call this before send_chat_message if a previous attempt failed because the session was archived.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string"}},"required":["sessionId"],"additionalProperties":false}},
        {"name":"move_session","description":"Move a Splitkick session to another active worktree, in the same or another project, while preserving its session id, complete message/run history, attachments and settings. Claude resumes its own conversation in the new folder; other backends get the Splitkick history replayed on the next turn. A session with queued messages is refused. An idle session moves immediately. A running session is scheduled to move automatically after its current turn finishes; do not cancel the run or retry the move.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string"},"targetWorktreeId":{"type":"string"}},"required":["sessionId","targetWorktreeId"],"additionalProperties":false}},
        {"name":"get_session_status","description":"Get whether a Splitkick session is idle/running/resumable/cancelled/error plus latest run metadata. Use after send_chat_message to poll fire-and-forget work. A run that ended with a backend error (for example an expired Claude login) has status error and latestRun.error {kind, message}; kind auth_failed means the instance must log in again.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string"}},"required":["sessionId"],"additionalProperties":false}},
        {"name":"cancel_session_run","description":"Cancel the currently running request for a session. Returns whether Splitkick found an active process/turn/flag to cancel.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string"}},"required":["sessionId"],"additionalProperties":false}},
        {"name":"read_session_messages","description":"Read the most recent messages of one session, in chronological order. Keep the output small: role \"user\" returns only the user prompts (the cheapest way to see what a session was for), excludeTools drops tool calls, and maxCharsPerMessage cuts long messages. Use list_all_sessions or search_sessions first to pick the session.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":200,"default":50,"description":"Maximum number of messages returned, counted from the end of the session."},"role":{"type":"string","enum":["user","assistant","error","all"],"default":"all","description":"user reads the prompts from session metadata and never touches a run log. error returns only the errors runs ended with (an expired login, an API error). all includes them: a run that ended with an error without a reply has a message with role error in the reply's place; when the run did reply, the assistant message carries error."},"excludeTools":{"type":"boolean","default":false,"description":"Drop tool calls. Tool payloads are most of the bytes in a normal session."},"maxCharsPerMessage":{"type":"integer","minimum":100,"maximum":20000,"description":"Cut each message to this many characters."}},"required":["sessionId"],"additionalProperties":false}},
        {"name":"set_session_model","description":"Persist the selected model (and optionally backend) on a Splitkick session without sending a message. Prefer this when switching models for later turns; pass model on send_chat_message for a one-shot override only. When backend is omitted, Splitkick infers it from the model id when possible (e.g. grok/*, gpt-*, cursor/*). Returns sessionId, model, backend.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string"},"model":{"type":"string","description":"Model id as used in Splitkick (e.g. claude-sonnet-4-6[1m], gpt-5.6-sol, grok/grok-4.6)."},"backend":{"type":"string","enum":["claude","codex","cursor","opencode","pi","commandcode","grok","kimi","antigravity"],"description":"Optional backend override. Inferred from model when omitted."}},"required":["sessionId","model"],"additionalProperties":false}},
        {"name":"rename_session","description":"Rename a Splitkick session. Omit sessionId to rename the calling session. A renamed session is never auto-named afterwards, so this also undoes a wrong auto-name. Returns sessionId and name.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string","description":"Session to rename. Defaults to the calling session."},"name":{"type":"string","description":"The new name."}},"required":["name"],"additionalProperties":false}},
        {"name":"set_session_status","description":"Set or clear the manual status on a Splitkick session. Use \"completed\" after you finish the work in the current session so it leaves Splitkick's unread/attention list. Omit sessionId to target the calling session. Live automatic states (running, waiting for input, plan approval, crashed) still take priority while the session is active; the manual status shows once the session goes idle. Sending a new message clears \"paused\" and \"review\" automatically. Pass status null to clear. Returns sessionId and status.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string","description":"Session to update. Defaults to the calling session."},"status":{"type":["string","null"],"enum":["idle","review","paused","completed","cancelled",null],"description":"Manual status to pin, or null to clear it."}},"required":["status"],"additionalProperties":false}},
        {"name":"add_follow_up","description":"Add a note to the user's follow-up list of a Splitkick session: a short item the user may want to ask or do in a later turn (e.g. \"also check the tests\"). It is NOT sent to you and nothing runs; the user sees it next to the send button and decides later. Use it when you notice work that is out of scope for the current turn. The user's follow-up popover opens to show the new note. Omit sessionId to target the calling session. Returns sessionId and the new followUp (its id is for edit_follow_up).","inputSchema":{"type":"object","properties":{"text":{"type":"string","minLength":1,"description":"The note, one short line."},"sessionId":{"type":"string","description":"Session whose list gets the note. Defaults to the calling session."}},"required":["text"],"additionalProperties":false}},
        {"name":"list_follow_ups","description":"List the follow-up notes of a Splitkick session in the user's order: id, text, done, created_at (unix ms). Omit sessionId to read the calling session. Use the ids with edit_follow_up.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string","description":"Session to read. Defaults to the calling session."}},"additionalProperties":false}},
        {"name":"edit_follow_up","description":"Change one follow-up note of a Splitkick session: new text, mark it done or not done, or remove it. Get the id from add_follow_up or list_follow_ups. Give at least one of text, done or remove. Omit sessionId to target the calling session. Returns sessionId and the changed followUp, or removed: true.","inputSchema":{"type":"object","properties":{"followUpId":{"type":"string","description":"Id of the note."},"sessionId":{"type":"string","description":"Session that holds the note. Defaults to the calling session."},"text":{"type":"string","minLength":1,"description":"New text, one short line."},"done":{"type":"boolean","description":"true marks the note done, false marks it open."},"remove":{"type":"boolean","description":"true deletes the note."}},"required":["followUpId"],"additionalProperties":false}},
        {"name":"set_session_label","description":"Set or clear the label of a Splitkick session. A session has one label; the sidebar row, the session tab, Home and the label filters show it. Omit sessionId to label the calling session. Without color, a label name that is already in use keeps its colour and a new name gets the default yellow. Pass clear true (or label null) to remove the label. Returns sessionId and label (null when cleared). For worktree labels use update_worktree_labels.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string","description":"Session to label. Defaults to the calling session."},"label":{"type":"object","properties":{"name":{"type":"string"},"color":{"type":"string","description":"Hex color like #3b82f6. Optional."}},"required":["name"],"additionalProperties":false},"clear":{"type":"boolean","description":"true removes the session's label."}},"additionalProperties":false}},
        {"name":"set_session_todo","description":"Mark a Splitkick session as To-Do for the user, or clear the mark. The To-Do list in the sidebar and on Home shows every marked session, newest mark first, until the user clears it. Use it when the user must come back to a session, e.g. to review your work (\"I marked this for you to review\"). Omit sessionId to target the calling session. Marking a marked session keeps its first time. Returns sessionId and todoAt (unix seconds, null when cleared).","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string","description":"Session to update. Defaults to the calling session."},"todo":{"type":"boolean","description":"true marks the session as To-Do, false clears the mark."}},"required":["todo"],"additionalProperties":false}},
        {"name":"create_schedule","description":"Schedule a prompt to run later or repeatedly in a Splitkick session, also when no window is open. Give `at` (ISO 8601 with offset, e.g. 2026-11-09T09:00:00+01:00) for one run, or `cron` (5 fields: minute hour day month weekday) for a repeating run. By default it runs in the calling session; pass sessionId for another session, or worktreeId to start a new session in that worktree for every run. The run uses the target session's settings and never a higher execution mode than the calling session (plan < build < yolo). A new schedule never replaces an existing one. A repeat adds no new prompt while its previous one is still queued. Returns the schedule, plus a `hint` when a `*/N` cron step does not divide the hour or day.","inputSchema":{"type":"object","properties":{"prompt":{"type":"string","minLength":1,"description":"The message the run sends."},"at":{"type":"string","description":"One-off time, ISO 8601 with offset. In the future."},"cron":{"type":"string","description":"Repeat rule, 5-field cron, e.g. \"0 9 * * 1-5\" for weekdays at 09:00."},"tz":{"type":"string","description":"IANA time zone for cron, e.g. Europe/Berlin. Default: the host's time zone."},"sessionId":{"type":"string","description":"Run in this session. Defaults to the calling session."},"worktreeId":{"type":"string","description":"Run in a new session in this worktree each time (instead of sessionId)."},"agent":{"type":"string","description":"Run in the current session of this named agent (name or id from list_agents), instead of sessionId or worktreeId. The schedule follows the agent when it is restarted in a fresh session."},"name":{"type":"string","description":"Optional short name shown in the Scheduled view."},"keepRunSessions":{"type":"integer","minimum":1,"description":"With worktreeId only: keep this many of the newest run sessions and archive the older ones after each run (e.g. 5, 10, 20, 50). Runs that wait for input, are pinned or starred, or where someone replied are never archived. Default: keep all."}},"required":["prompt"],"additionalProperties":false}},
        {"name":"list_schedules","description":"List Splitkick schedules (agent and user ones), soonest first: id, origin, name, target (session or new_session), sessionId, worktreeId, prompt, next run (fireAtUnix), repeat rule, enabled, last run and outcome. Filter with sessionId or worktreeId.","inputSchema":{"type":"object","properties":{"sessionId":{"type":"string"},"worktreeId":{"type":"string"}},"additionalProperties":false}},
        {"name":"cancel_schedule","description":"Delete one Splitkick schedule by id (from list_schedules or create_schedule). Returns whether it existed.","inputSchema":{"type":"object","properties":{"scheduleId":{"type":"string"}},"required":["scheduleId"],"additionalProperties":false}},
        {"name":"add_artifact","description":"Register a file or URL you produced that the user should look at (report, screenshot, generated doc, HTML page, preview URL) in the Artifacts tab of a Splitkick session. Not for every edited source file: only outputs worth opening. Register it again with the same target after you change the file: Splitkick keeps a copy of the file per version, so the user can open and compare versions; pass change to say what changed. Unchanged content adds no version. The Artifacts tab does not replace your reply: also show every artifact in the chat (embed an image as ![title](path), put short text or its key part in the reply, link files and URLs). Omit sessionId to target the calling session. Returns sessionId and the artifact with its versions.","inputSchema":{"type":"object","properties":{"title":{"type":"string","minLength":1,"description":"Short name shown in the list."},"target":{"type":"string","minLength":1,"description":"Absolute path, path relative to the worktree, or http(s)/file URL."},"note":{"type":"string","description":"What the artifact is, one line. Omit it for a new version: the current note stays (a different note on a new version is stored as its change)."},"change":{"type":"string","description":"What changed since the last version, one short line (e.g. \"Added the Q3 table\"). Pass it every time you register a changed file. Also adds a version for a URL."},"sessionId":{"type":"string","description":"Session whose list gets the artifact. Defaults to the calling session."}},"required":["title","target"],"additionalProperties":false}},
        {"name":"get_usage","description":"Fetch subscription/usage snapshots for Claude, Codex, and/or Grok (same data as Splitkick Settings → Usage). claude is the active Claude account (the one every Claude run uses); claude_accounts lists every configured Claude account (label, active flag, usage and/or error, loginEndsAt: unix seconds before which the user must sign in again, null when unknown, and loginExpired). Use to decide whether to switch models when a plan is near limits. Optional backend filters to one provider; omit or pass \"all\" for every available snapshot. Per-backend failures are reported in errors without failing the whole call. When the last Claude run on this instance failed to log in, errors.claude is {kind: \"auth_failed\", message, seenAt, sessionId}: Claude runs will fail until someone logs in again on this instance. A usage snapshot that holds stored figures because the login failed (token expired and not being renewed, or the usage API answered 401/403) has authError {kind: \"auth_failed\", message}, and its claude_accounts entry has error \"auth_failed: <message>\"; for the active account errors.claude is then {kind: \"auth_failed\", message, source: \"usage\"}, unless a failed run already set it. A clean usage fetch or a clean run clears it. A snapshot older than 15 minutes has stale: true and ageSeconds.","inputSchema":{"type":"object","properties":{"backend":{"type":"string","enum":["claude","codex","grok","all"],"default":"all","description":"Which provider usage to fetch. Default all."}},"additionalProperties":false}},
        {"name":"get_worktree_changes","description":"Get a bounded summary of a worktree's git changes: porcelain status, ahead/behind counts, diff stats, and changed files. Does not return full diffs.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"},"maxFiles":{"type":"integer","minimum":1,"maximum":500,"default":100}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"get_worktree_diff","description":"Get a bounded unified git diff for a worktree. diffType is uncommitted (HEAD vs working tree) or branch (origin/base...HEAD). Optional path limits to one pathspec; maxBytes is capped.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"},"diffType":{"type":"string","enum":["uncommitted","branch"],"default":"uncommitted"},"path":{"type":"string"},"maxBytes":{"type":"integer","minimum":1,"maximum":200000,"default":60000}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"get_current_context","description":"Return the calling session's context: sessionId, worktreeId, projectId, projectPath, projectName, sessionLink/worktreeLink/projectLink for markdown links in chat, and its graph context: serves (refs with graphTitle and nodeTitle), roleId and graphPermission (effective: own level, else role's level, else read-only inherited from the starting session, else write); agent ({ id, name, scope }) when the session is a named agent (read, write or manage); parentSession ({ id, name, link, archived }) when another session started this one: report to it with send_chat_message. Use this so the agent knows what 'this project' refers to without guessing.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"get_run_environments","description":"List Splitkick Run-command / panel-command dev environments. Returns whether each is running, worktree/base-session identity, startup command, listening/configured ports, and http URL when a port is known. Optional worktreeId or projectId filters. Does not include full-screen CLI session terminals.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string","description":"Optional worktree id to filter to one worktree or base session."},"projectId":{"type":"string","description":"Optional project id to filter to that project's worktrees."}},"additionalProperties":false}}
        ,{"name":"start_run_environment","description":"Start or reuse a Splitkick-managed Run environment for a worktree using a run command configured in splitkick.json (or jean.json). When command is omitted, uses the first configured run command. Returns the environment identity, command, running state, ports, and URL when detected.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string","description":"Worktree whose configured Run environment should start."},"command":{"type":"string","description":"Optional exact splitkick.json (or jean.json) run command to start. Must be one of the configured run commands."}},"required":["worktreeId"],"additionalProperties":false}}
        ,{"name":"open_in_browser","description":"Show a web page or local file (HTML report, image, PDF) to the user in Splitkick's embedded browser, in the worktree's browser pane. Use it after you write an HTML file or start a dev server the user should look at. url accepts an http(s) URL, a file:// URL, an absolute path, or a path relative to the worktree. worktreeId defaults to the calling session's worktree. When that worktree is not on screen, the tab waits in its browser pane. Needs the Splitkick desktop app; web access clients have no embedded browser.","inputSchema":{"type":"object","properties":{"url":{"type":"string","description":"http(s) URL, file:// URL, absolute path, or path relative to the worktree."},"worktreeId":{"type":"string","description":"Optional worktree whose browser pane shows the page. Defaults to the calling session's worktree."}},"required":["url"],"additionalProperties":false}}
    ])
}

fn tool_registry_ship_loop() -> Value {
    json!([
        {"name":"create_commit","description":"Stage changes and create a git commit with an AI-generated message (same path as Splitkick UI Commit). Optional push after commit. Use specificFiles to stage only some paths; omit to stage all. Returns commitHash, message, pushed flags.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"},"push":{"type":"boolean","default":false,"description":"Push after a successful commit (or push existing unpushed commits when there is nothing new to commit)."},"remote":{"type":"string","description":"Optional git remote name for push."},"prNumber":{"type":"integer","minimum":1,"description":"Optional linked PR number for PR-aware push (fork remotes / force-with-lease)."},"specificFiles":{"type":"array","items":{"type":"string"},"description":"Optional list of paths to stage instead of staging everything."},"customPrompt":{"type":"string","description":"Optional override for the commit-message magic prompt."},"model":{"type":"string"},"reasoningEffort":{"type":"string"}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"push_worktree","description":"Push the current branch for a worktree (same path as Splitkick UI push). Optionally pass prNumber for PR-aware push.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"},"remote":{"type":"string","description":"Optional git remote name."},"prNumber":{"type":"integer","minimum":1,"description":"Optional PR number for PR-aware push."}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"detect_open_pr","description":"Detect whether the worktree's current branch already has an open GitHub PR. Returns the PR (number, url, title) or null when none exists. Call before create_pull_request to avoid duplicates.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"create_pull_request","description":"Create a GitHub PR for the worktree with AI-generated title/body (same path as Splitkick UI Open PR). Stages and commits uncommitted changes when needed, pushes the branch, and opens the PR against the project default branch. Returns prNumber, prUrl, title, existing. Prefer detect_open_pr first when unsure.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"},"sessionId":{"type":"string","description":"Optional Splitkick session id for context when generating PR content."},"customPrompt":{"type":"string","description":"Optional override for the PR-content magic prompt."},"model":{"type":"string"},"reasoningEffort":{"type":"string"}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"merge_pull_request","description":"Merge the open GitHub PR for the worktree's current branch using gh (same path as Splitkick UI merge). Uses the repo-allowed merge method (prefers squash). Fails if there is no open mergeable PR.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"}},"required":["worktreeId"],"additionalProperties":false}},
        {"name":"run_review","description":"Run Splitkick's AI code review on the worktree branch (same path as Splitkick UI Review). Returns summary, findings, and approvalStatus. Does not commit or open a PR.","inputSchema":{"type":"object","properties":{"worktreeId":{"type":"string"},"customPrompt":{"type":"string","description":"Optional override for the review magic prompt."},"model":{"type":"string"},"backend":{"type":"string","description":"Optional magic-prompt backend override (e.g. claude, codex)."},"reasoningEffort":{"type":"string"}},"required":["worktreeId"],"additionalProperties":false}}
    ])
}

pub async fn call_tool(
    app: &AppHandle,
    name: &str,
    arguments: Value,
    source: &str,
    depth: u32,
    role: McpRole,
) -> Result<Value, ToolError> {
    // The dialog server is answered before preferences are consulted on
    // purpose. `--permission-prompt-tool` naming a tool that does not resolve
    // kills the Claude run at the first permission check, so this path must
    // not depend on `jean_mcp_enabled`.
    if role == McpRole::Dialog {
        if name != PERMISSION_PROMPT_TOOL {
            return Err(ToolError::invalid_params(format!(
                "Unknown dialog tool: {name}"
            )));
        }
        return crate::chat::claude_dialog_tool::handle_permission_prompt(app, arguments, source)
            .await;
    }
    if name == PERMISSION_PROMPT_TOOL {
        return Err(ToolError::invalid_params(
            "permission_prompt is only available on the Splitkick dialog server",
        ));
    }

    let prefs = crate::load_preferences(app.clone())
        .await
        .map_err(ToolError::internal)?;
    if !prefs.jean_mcp_enabled {
        return Err(ToolError::internal(
            "Splitkick MCP is disabled. Enable it in Preferences > MCP Servers.",
        ));
    }

    if RATE_LIMITED_TOOLS.contains(&name) {
        if depth > prefs.jean_mcp_max_depth {
            return Err(ToolError::internal(format!(
                "Splitkick MCP recursion depth {depth} exceeds limit {}",
                prefs.jean_mcp_max_depth
            )));
        }
        if !rate_check(source, name, prefs.jean_mcp_rate_limit_per_minute) {
            return Err(ToolError::internal(format!(
                "Splitkick MCP rate limit exceeded ({} calls/min for source {source}, tool {name})",
                prefs.jean_mcp_rate_limit_per_minute
            )));
        }
    }

    // The remote's MCP result passes through as it is, not wrapped again.
    if name == "remote_tool" {
        return crate::remote_instances::remote_tool(app, arguments, source, depth).await;
    }

    let result_json = run_tool(app, name, arguments, source).await?;
    Ok(json!({
        "content": [{
            "type": "text",
            "text": serde_json::to_string_pretty(&result_json).unwrap_or_else(|_| "null".to_string()),
        }],
        "isError": false,
    }))
}

async fn run_tool(
    app: &AppHandle,
    name: &str,
    args: Value,
    source: &str,
) -> Result<Value, ToolError> {
    ensure_mcp_git_tool(app, name, &args)?;
    if matches!(
        name,
        "delete_worktree" | "archive_worktree" | "permanently_delete_worktree"
    ) {
        // Says who removed a worktree; the removal itself logs what it was.
        let worktree_id = args.get("worktreeId").and_then(Value::as_str);
        log::info!("[MCP] {name} worktree={worktree_id:?} called by {source}");
    }
    match name {
        "list_projects" => {
            let mut projects = dispatch_command(app, "list_projects", json!({}))
                .await
                .map_err(ToolError::internal)?;
            // A hidden project is the home of a global agent, not a project
            // the user manages; `list_agents` shows it.
            if let Value::Array(items) = &mut projects {
                items.retain(|p| p.get("hidden").and_then(Value::as_bool) != Some(true));
            }
            add_project_kinds(&mut projects);
            Ok(projects)
        }
        "add_project" => {
            let path = require_nonempty_str(&args, "path")?;
            let parent_id =
                optional_str(&args, "parentId").or_else(|| optional_str(&args, "parent_id"));
            let mut payload = serde_json::Map::new();
            payload.insert("path".to_string(), Value::String(path));
            if let Some(parent_id) = parent_id {
                payload.insert("parentId".to_string(), Value::String(parent_id));
            }
            if let Some(plain) = args.get("plain").and_then(Value::as_bool) {
                payload.insert("plain".to_string(), Value::Bool(plain));
            }
            dispatch_command(app, "add_project", Value::Object(payload))
                .await
                .map_err(ToolError::internal)
        }
        "clone_project" => {
            let url = require_nonempty_str(&args, "url")?;
            let path = require_nonempty_str(&args, "path")?;
            let parent_id =
                optional_str(&args, "parentId").or_else(|| optional_str(&args, "parent_id"));
            let mut payload = serde_json::Map::new();
            payload.insert("url".to_string(), Value::String(url));
            payload.insert("path".to_string(), Value::String(path));
            if let Some(parent_id) = parent_id {
                payload.insert("parentId".to_string(), Value::String(parent_id));
            }
            dispatch_command(app, "clone_project", Value::Object(payload))
                .await
                .map_err(ToolError::internal)
        }
        "init_project" => {
            let path = require_nonempty_str(&args, "path")?;
            let parent_id =
                optional_str(&args, "parentId").or_else(|| optional_str(&args, "parent_id"));
            let mut payload = serde_json::Map::new();
            payload.insert("path".to_string(), Value::String(path));
            if let Some(parent_id) = parent_id {
                payload.insert("parentId".to_string(), Value::String(parent_id));
            }
            dispatch_command(app, "init_project", Value::Object(payload))
                .await
                .map_err(ToolError::internal)
        }
        "create_folder" => {
            let name = require_nonempty_str(&args, "name")?;
            let parent_id = optional_str(&args, "parentId");
            if let Some(parent_id) = &parent_id {
                require_sidebar_item(app, parent_id, "parentId", true)?;
            }
            let mut folder = dispatch_command(
                app,
                "create_folder",
                json!({ "name": name, "parentId": parent_id }),
            )
            .await
            .map_err(ToolError::invalid_params)?;
            let folder_id = folder.get("id").cloned().unwrap_or(Value::Null);
            if let Some(object) = folder.as_object_mut() {
                object.insert("folderId".to_string(), folder_id);
                object.insert("kind".to_string(), json!("folder"));
            }
            Ok(folder)
        }
        "move_project" => {
            let item_id = require_str(&args, "projectId")?;
            require_sidebar_item(app, &item_id, "projectId", false)?;
            let folder_id = match args.get("folderId") {
                None | Some(Value::Null) => None,
                Some(Value::String(id)) if !id.trim().is_empty() => Some(id.clone()),
                Some(_) => {
                    return Err(ToolError::invalid_params(
                        "'folderId' must be a folder id, or null for the top level",
                    ))
                }
            };
            if let Some(folder_id) = &folder_id {
                require_sidebar_item(app, folder_id, "folderId", true)?;
            }
            let position = match args.get("position") {
                None | Some(Value::Null) => None,
                Some(value) => Some(
                    value
                        .as_u64()
                        .and_then(|p| u32::try_from(p).ok())
                        .ok_or_else(|| {
                            ToolError::invalid_params("'position' must be an integer of 0 or more")
                        })?,
                ),
            };
            let mut moved = dispatch_command(
                app,
                "move_item",
                json!({ "itemId": item_id, "newParentId": folder_id, "targetIndex": position }),
            )
            .await
            .map_err(ToolError::invalid_params)?;
            add_project_kinds(&mut moved);
            Ok(moved)
        }
        "rename_folder" => {
            let folder_id = require_str(&args, "folderId")?;
            let name = require_nonempty_str(&args, "name")?;
            require_sidebar_item(app, &folder_id, "folderId", true)?;
            let mut folder = dispatch_command(
                app,
                "rename_folder",
                json!({ "folderId": folder_id, "name": name }),
            )
            .await
            .map_err(ToolError::invalid_params)?;
            add_project_kinds(&mut folder);
            Ok(folder)
        }
        "delete_folder" => {
            let folder_id = require_str(&args, "folderId")?;
            require_sidebar_item(app, &folder_id, "folderId", true)?;
            dispatch_command(app, "delete_folder", json!({ "folderId": folder_id }))
                .await
                .map_err(ToolError::invalid_params)?;
            Ok(json!({ "deleted": true, "folderId": folder_id }))
        }
        "list_worktrees" => {
            let project_id = require_str(&args, "projectId")?;
            dispatch_command(app, "list_worktrees", json!({ "projectId": project_id }))
                .await
                .map_err(ToolError::internal)
        }
        "list_instances" => crate::remote_instances::list_instances(app, source).await,
        "get_worktree" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            dispatch_command(app, "get_worktree", json!({ "worktreeId": worktree_id }))
                .await
                .map_err(ToolError::internal)
        }
        "get_project_context" => {
            let project_id = require_str(&args, "projectId")?;
            get_project_context(app, &project_id)
        }
        "list_github_issues" => {
            let project_id = require_str(&args, "projectId")?;
            let state = args.get("state").and_then(|v| v.as_str()).unwrap_or("open");
            let project_path = resolve_project_path(app, &project_id)?;
            dispatch_command(
                app,
                "list_github_issues",
                json!({ "projectPath": project_path, "state": state }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "list_github_prs" => {
            let project_id = require_str(&args, "projectId")?;
            let state = args.get("state").and_then(|v| v.as_str()).unwrap_or("open");
            let project_path = resolve_project_path(app, &project_id)?;
            dispatch_command(
                app,
                "list_github_prs",
                json!({ "projectPath": project_path, "state": state }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "list_security_issues" => {
            let project_id = require_str(&args, "projectId")?;
            let state = args.get("state").and_then(|v| v.as_str()).unwrap_or("open");
            let state = if state == "all" {
                "open,dismissed,fixed,auto_dismissed"
            } else {
                state
            };
            let project_path = resolve_project_path(app, &project_id)?;
            dispatch_command(
                app,
                "list_dependabot_alerts",
                json!({ "projectPath": project_path, "state": state }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "list_security_advisories" => {
            let project_id = require_str(&args, "projectId")?;
            let state = args.get("state").and_then(|v| v.as_str()).unwrap_or("all");
            let state = if state == "all" {
                Value::Null
            } else {
                Value::String(state.to_string())
            };
            let project_path = resolve_project_path(app, &project_id)?;
            dispatch_command(
                app,
                "list_repository_advisories",
                json!({ "projectPath": project_path, "state": state }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "list_linear_issues" => {
            let project_id = require_str(&args, "projectId")?;
            dispatch_command(
                app,
                "list_linear_issues",
                json!({ "projectId": project_id }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "create_worktree_from_existing_branch" => {
            let project_id = require_str(&args, "projectId")?;
            let branch_name = require_nonempty_str(&args, "branchName")
                .or_else(|_| require_nonempty_str(&args, "branch_name"))?;
            let worktree = dispatch_command(
                app,
                "create_worktree_from_existing_branch",
                json!({
                    "projectId": project_id,
                    "branchName": branch_name,
                    "autoOpenInJean": false,
                }),
            )
            .await
            .map_err(ToolError::internal)?;
            finish_mcp_create_worktree(app, worktree).await
        }
        "import_worktree" => {
            let project_id = require_str(&args, "projectId")?;
            let path = require_nonempty_str(&args, "path")?;
            // Background only: the UI must not open the imported worktree (#137).
            dispatch_command(
                app,
                "import_worktree",
                json!({ "projectId": project_id, "path": path, "autoOpenInJean": false }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "rename_worktree" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            let new_name = require_nonempty_str(&args, "newName")
                .or_else(|_| require_nonempty_str(&args, "new_name"))?;
            dispatch_command(
                app,
                "rename_worktree",
                json!({ "worktreeId": worktree_id, "newName": new_name }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "archive_worktree" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            dispatch_command(
                app,
                "archive_worktree",
                json!({ "worktreeId": worktree_id }),
            )
            .await
            .map_err(ToolError::internal)?;
            Ok(json!({
                "worktreeId": worktree_id,
                "action": "archive",
                "ok": true,
            }))
        }
        "unarchive_worktree" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            dispatch_command(
                app,
                "unarchive_worktree",
                json!({ "worktreeId": worktree_id }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "list_archived_worktrees" => {
            let project_id =
                optional_str(&args, "projectId").or_else(|| optional_str(&args, "project_id"));
            let result = dispatch_command(app, "list_archived_worktrees", json!({}))
                .await
                .map_err(ToolError::internal)?;
            if let Some(project_id) = project_id {
                let filtered = result
                    .as_array()
                    .map(|items| {
                        items
                            .iter()
                            .filter(|item| {
                                item.get("project_id")
                                    .or_else(|| item.get("projectId"))
                                    .and_then(|v| v.as_str())
                                    == Some(project_id.as_str())
                            })
                            .cloned()
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                Ok(Value::Array(filtered))
            } else {
                Ok(result)
            }
        }
        "delete_worktree" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            dispatch_command(app, "delete_worktree", json!({ "worktreeId": worktree_id }))
                .await
                .map_err(ToolError::internal)?;
            Ok(deletion_started_result(&worktree_id, "delete"))
        }
        "permanently_delete_worktree" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            dispatch_command(
                app,
                "permanently_delete_worktree",
                json!({ "worktreeId": worktree_id }),
            )
            .await
            .map_err(ToolError::internal)?;
            Ok(deletion_started_result(&worktree_id, "permanently_delete"))
        }
        "create_worktree" => {
            let project_id = require_str(&args, "projectId")?;
            let action = args.get("action").and_then(|v| v.as_str());
            if let Some(action) = action {
                if action != "start_autoinvestigating" {
                    return Err(ToolError::invalid_params(format!(
                        "Unsupported create_worktree action: {action}"
                    )));
                }
            }

            let issue_number = args.get("issueNumber").and_then(|v| v.as_u64());
            let pr_number = args.get("prNumber").and_then(|v| v.as_u64());
            let linear_identifier = args
                .get("linearIssueIdentifier")
                .or_else(|| args.get("linear_issue_identifier"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let ghsa_id = args
                .get("ghsaId")
                .or_else(|| args.get("ghsa_id"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            validate_create_worktree_inputs(
                issue_number.is_some(),
                pr_number.is_some(),
                linear_identifier.is_some(),
                ghsa_id.is_some(),
                action,
            )?;

            let mut payload = serde_json::Map::new();
            payload.insert("projectId".to_string(), Value::String(project_id.clone()));
            if let Some(base) = args.get("baseBranch").and_then(|v| v.as_str()) {
                payload.insert("baseBranch".to_string(), Value::String(base.to_string()));
            }
            let has_custom_name = args.get("customName").and_then(|v| v.as_str()).is_some();
            if let Some(name) = args.get("customName").and_then(|v| v.as_str()) {
                let resolved = resolve_non_conflicting_worktree_name(app, &project_id, name)?;
                payload.insert("customName".to_string(), Value::String(resolved.clone()));
            }
            // Jean MCP must never auto-open/switch the Jean UI. Opening the worktree
            // causes the normal UI path to create its default session in addition to
            // the autoinvestigation session, so keep MCP-created worktrees background-only.
            payload.insert("autoOpenInJean".to_string(), Value::Bool(false));
            let project_path = if issue_number.is_some() || pr_number.is_some() || ghsa_id.is_some()
            {
                Some(resolve_project_path(app, &project_id)?)
            } else {
                None
            };
            if let Some(issue_number) = issue_number {
                let project_path = project_path
                    .clone()
                    .ok_or_else(|| ToolError::internal("missing project_path for issue fetch"))?;
                let detail = dispatch_command(
                    app,
                    "get_github_issue",
                    json!({ "projectPath": project_path, "issueNumber": issue_number }),
                )
                .await
                .map_err(ToolError::internal)?;
                if !has_custom_name {
                    let title = detail.get("title").and_then(|v| v.as_str()).unwrap_or("");
                    let issue_branch = crate::projects::generate_branch_name_from_issue(
                        issue_number as u32,
                        title,
                    );
                    let resolved =
                        resolve_non_conflicting_worktree_name(app, &project_id, &issue_branch)?;
                    if resolved != issue_branch {
                        payload.insert("customName".to_string(), Value::String(resolved.clone()));
                    }
                }
                payload.insert(
                    "issueContext".to_string(),
                    json!({
                        "number": detail.get("number").cloned().unwrap_or(json!(issue_number)),
                        "title": detail.get("title").cloned().unwrap_or(Value::Null),
                        "body": detail.get("body").cloned().unwrap_or(Value::Null),
                        "comments": detail.get("comments").cloned().unwrap_or(json!([])),
                    }),
                );
            }
            if let Some(pr_number) = pr_number {
                let project_path = project_path
                    .clone()
                    .ok_or_else(|| ToolError::internal("missing project_path for PR fetch"))?;
                let detail = dispatch_command(
                    app,
                    "get_github_pr",
                    json!({ "projectPath": project_path, "prNumber": pr_number }),
                )
                .await
                .map_err(ToolError::internal)?;
                payload.insert(
                    "prContext".to_string(),
                    json!({
                        "number": detail.get("number").cloned().unwrap_or(json!(pr_number)),
                        "title": detail.get("title").cloned().unwrap_or(Value::Null),
                        "body": detail.get("body").cloned().unwrap_or(Value::Null),
                        "headRefName": detail.get("headRefName").cloned().unwrap_or(Value::Null),
                        "baseRefName": detail.get("baseRefName").cloned().unwrap_or(Value::Null),
                        "comments": detail.get("comments").cloned().unwrap_or(json!([])),
                        "reviews": detail.get("reviews").cloned().unwrap_or(json!([])),
                        "diff": Value::Null,
                    }),
                );
            }
            if let Some(ref identifier) = linear_identifier {
                let number = parse_linear_issue_number(identifier).ok_or_else(|| {
                    ToolError::invalid_params(format!(
                        "Invalid Linear issue identifier: {identifier}"
                    ))
                })?;
                let resolved = dispatch_command(
                    app,
                    "get_linear_issue_by_number",
                    json!({ "projectId": project_id.as_str(), "issueNumber": number }),
                )
                .await
                .map_err(ToolError::internal)?;
                // get_linear_issue_by_number returns Option<LinearIssue> → null when missing.
                if resolved.is_null() {
                    return Err(ToolError::internal(format!(
                        "Linear issue {identifier} not found"
                    )));
                }
                // A bare number lookup can resolve to a different team's issue (e.g. input
                // ABC-215 resolving to PLA-215). Verify the resolved identifier matches.
                let resolved_identifier = resolved
                    .get("identifier")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                if !resolved_identifier.eq_ignore_ascii_case(identifier) {
                    return Err(ToolError::invalid_params(format!(
                        "Linear issue {identifier} not found (resolved to {resolved_identifier})"
                    )));
                }
                let issue_id = resolved
                    .get("id")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| ToolError::internal("Linear issue missing id"))?
                    .to_string();
                let detail = dispatch_command(
                    app,
                    "get_linear_issue",
                    json!({ "projectId": project_id.as_str(), "issueId": issue_id.as_str() }),
                )
                .await
                .map_err(ToolError::internal)?;
                if !has_custom_name {
                    let title = detail.get("title").and_then(|v| v.as_str()).unwrap_or("");
                    let linear_branch = crate::projects::generate_branch_name_from_linear_issue(
                        resolved_identifier,
                        title,
                    );
                    let resolved_name =
                        resolve_non_conflicting_worktree_name(app, &project_id, &linear_branch)?;
                    if resolved_name != linear_branch {
                        payload.insert(
                            "customName".to_string(),
                            Value::String(resolved_name.clone()),
                        );
                    }
                }
                payload.insert(
                    "linearContext".to_string(),
                    json!({
                        "id": detail.get("id").cloned().unwrap_or(Value::Null),
                        "identifier": detail
                            .get("identifier")
                            .cloned()
                            .unwrap_or(json!(resolved_identifier)),
                        "title": detail.get("title").cloned().unwrap_or(Value::Null),
                        "description": detail.get("description").cloned().unwrap_or(Value::Null),
                        "comments": detail.get("comments").cloned().unwrap_or(json!([])),
                    }),
                );
            }
            if let Some(ref ghsa_id) = ghsa_id {
                let project_path = project_path.clone().ok_or_else(|| {
                    ToolError::internal("missing project_path for advisory fetch")
                })?;
                let detail = dispatch_command(
                    app,
                    "get_repository_advisory",
                    json!({ "projectPath": project_path, "ghsaId": ghsa_id }),
                )
                .await
                .map_err(ToolError::internal)?;
                if !has_custom_name {
                    let summary = detail.get("summary").and_then(|v| v.as_str()).unwrap_or("");
                    let advisory_branch =
                        crate::projects::generate_branch_name_from_advisory(ghsa_id, summary);
                    let resolved =
                        resolve_non_conflicting_worktree_name(app, &project_id, &advisory_branch)?;
                    if resolved != advisory_branch {
                        payload.insert("customName".to_string(), Value::String(resolved.clone()));
                    }
                }
                // Map vulnerabilities into the AdvisoryContext shape expected by create_worktree.
                let vulnerabilities = detail
                    .get("vulnerabilities")
                    .cloned()
                    .unwrap_or_else(|| json!([]));
                payload.insert(
                    "advisoryContext".to_string(),
                    json!({
                        "ghsaId": detail
                            .get("ghsaId")
                            .cloned()
                            .unwrap_or_else(|| json!(ghsa_id)),
                        "severity": detail.get("severity").cloned().unwrap_or(json!("unknown")),
                        "summary": detail.get("summary").cloned().unwrap_or(Value::Null),
                        "description": detail.get("description").cloned().unwrap_or(json!("")),
                        "cveId": detail.get("cveId").cloned().unwrap_or(Value::Null),
                        "vulnerabilities": vulnerabilities,
                        "htmlUrl": detail.get("htmlUrl").cloned().unwrap_or(Value::Null),
                    }),
                );
            }
            let worktree = dispatch_command(app, "create_worktree", Value::Object(payload))
                .await
                .map_err(ToolError::internal)?;
            if action == Some("start_autoinvestigating") {
                let kind = if issue_number.is_some() {
                    InvestigationKind::Issue
                } else if linear_identifier.is_some() {
                    InvestigationKind::Linear
                } else if ghsa_id.is_some() {
                    InvestigationKind::Advisory
                } else {
                    InvestigationKind::Pr
                };
                start_autoinvestigating(app, &worktree, kind, source).await
            } else {
                finish_mcp_create_worktree(app, worktree).await
            }
        }
        "update_worktree_labels" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            let action = require_str(&args, "action")?;
            let worktree =
                dispatch_command(app, "get_worktree", json!({ "worktreeId": worktree_id }))
                    .await
                    .map_err(ToolError::internal)?;
            let current_labels: Vec<LabelData> =
                serde_json::from_value(worktree.get("labels").cloned().unwrap_or(json!([])))
                    .map_err(|e| {
                        ToolError::internal(format!("parse current worktree labels: {e}"))
                    })?;

            let next_labels = match action.as_str() {
                "add" => add_or_update_label(current_labels, parse_label_arg(&args)?),
                "remove" => {
                    let label = parse_label_arg(&args)?;
                    remove_label_by_name(current_labels, &label.name)
                }
                "set" => parse_labels_arg(&args)?,
                "clear" => Vec::new(),
                other => {
                    return Err(ToolError::invalid_params(format!(
                        "Unsupported update_worktree_labels action: {other}"
                    )))
                }
            };

            dispatch_command(
                app,
                "update_worktree_labels",
                json!({ "worktreeId": worktree_id, "labels": next_labels }),
            )
            .await
            .map_err(ToolError::internal)?;
            dispatch_command(app, "get_worktree", json!({ "worktreeId": worktree_id }))
                .await
                .map_err(ToolError::internal)
        }
        "list_sessions" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            let worktree_path = resolve_worktree_path(app, &worktree_id)?;
            let include_archived = args
                .get("includeArchived")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            dispatch_command(
                app,
                "list_sessions_summary",
                json!({
                    "worktreeId": worktree_id,
                    "worktreePath": worktree_path,
                    "includeArchived": include_archived
                }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "create_session" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            // Graph fields are validated before the session exists.
            let serves = optional_string_list(&args, "serves")?;
            if let Some(serves) = &serves {
                validate_serves(app, serves)?;
            }
            // `agentId` is the name from before profiles became roles.
            let agent =
                match optional_str(&args, "roleId").or_else(|| optional_str(&args, "agentId")) {
                    Some(role_id) => {
                        require_graph_permission(
                            app,
                            source,
                            GraphPermission::Manage,
                            "create_session with roleId",
                        )?;
                        let agent = crate::graphs::permissions::find_role(app, &role_id)
                            .ok_or_else(|| {
                                ToolError::invalid_params(format!("Unknown roleId: {role_id}"))
                            })?;
                        let level = crate::graphs::permissions::parse_permission(&agent.permission)
                            .map_err(ToolError::internal)?;
                        Some((role_id, level))
                    }
                    None => None,
                };
            // Any level, also above the caller's or the role's (#178).
            let graph_permission = optional_str(&args, "graphPermission")
                .map(|p| crate::graphs::permissions::parse_permission(&p))
                .transpose()
                .map_err(ToolError::invalid_params)?;
            // Fail fast when the worktree is archived (also enforced in create_session).
            ensure_mcp_worktree_not_archived(app, &worktree_id)?;
            let worktree_path = resolve_worktree_path(app, &worktree_id)?;
            let name = args.get("name").and_then(|v| v.as_str());
            let backend = args.get("backend").and_then(|v| v.as_str());
            let reused = reuse_untouched_default_session(
                app,
                &worktree_id,
                &worktree_path,
                name,
                backend,
                source,
            )
            .await
            .map_err(ToolError::internal)?;
            let session = match reused {
                Some(session) => {
                    serde_json::to_value(session).map_err(|e| ToolError::internal(e.to_string()))?
                }
                None => {
                    let mut payload = serde_json::Map::new();
                    payload.insert("worktreeId".to_string(), Value::String(worktree_id));
                    payload.insert("worktreePath".to_string(), Value::String(worktree_path));
                    if let Some(n) = name {
                        payload.insert("name".to_string(), Value::String(n.to_string()));
                    }
                    if let Some(b) = backend {
                        payload.insert("backend".to_string(), Value::String(b.to_string()));
                    }
                    dispatch_command(app, "create_session", Value::Object(payload))
                        .await
                        .map_err(ToolError::internal)?
                }
            };
            if let Some(id) = session.get("id").and_then(|v| v.as_str()) {
                crate::chat::session_links::record_started_by(app, id, source, false);
                if let Some(serves) = serves {
                    crate::graphs::set_session_serves(app.clone(), id.to_string(), serves)
                        .await
                        .map_err(ToolError::internal)?;
                }
                if let Some((role_id, level)) = agent {
                    crate::graphs::set_session_role(
                        app.clone(),
                        id.to_string(),
                        Some(role_id),
                        Some(graph_permission.unwrap_or(level)),
                    )
                    .await
                    .map_err(ToolError::internal)?;
                } else if let Some(level) = graph_permission {
                    crate::graphs::set_session_graph_permission(app.clone(), id.to_string(), level)
                        .await
                        .map_err(ToolError::internal)?;
                }
            }
            Ok(session)
        }
        "send_chat_message" => {
            let session_id = require_str(&args, "sessionId")?;
            let message = require_str(&args, "message")?;
            let (worktree_id, worktree_path) = resolve_session_worktree(app, &session_id)?;
            // Validate archive status before fire-and-forget so agents get an
            // immediate error instead of a silent log-only failure after "started".
            ensure_mcp_session_can_run(app, &session_id, &worktree_id)?;
            let model = optional_str(&args, "model");
            let execution_mode = optional_str(&args, "executionMode");
            // A busy session rejects a direct send, so the message goes into
            // its queue and runs as its next turn (#156).
            if crate::chat::session_busy_for_new_message(app, &session_id) {
                let position = queue_chat_message(
                    app,
                    &session_id,
                    worktree_id,
                    worktree_path,
                    &message,
                    model,
                    execution_mode,
                )
                .await
                .map_err(ToolError::internal)?;
                crate::chat::session_links::record_started_by(app, &session_id, source, true);
                return Ok(json!({
                    "sessionId": session_id,
                    "status": "queued",
                    "position": position,
                    "note": "The session is busy. The message is in its queue and runs as a new turn when the current run ends.",
                }));
            }
            // A new turn skips a question the session still waits on. Tell the
            // calling agent, so it does not assume the user answered it.
            let skipped_pending_question = dispatch_command(
                app,
                "get_session_status",
                json!({ "sessionId": session_id.clone() }),
            )
            .await
            .ok()
            .and_then(|status| {
                status
                    .get("waitingForInputType")
                    .and_then(|v| v.as_str())
                    .map(|t| t == "question")
            })
            .unwrap_or(false);
            crate::chat::session_links::record_started_by(app, &session_id, source, true);
            let mut payload = serde_json::Map::new();
            let session_id_clone = session_id.clone();
            let worktree_id_clone = worktree_id.clone();
            let worktree_path_clone = worktree_path.clone();
            payload.insert("sessionId".to_string(), Value::String(session_id.clone()));
            payload.insert("worktreeId".to_string(), Value::String(worktree_id));
            payload.insert("worktreePath".to_string(), Value::String(worktree_path));
            payload.insert("message".to_string(), Value::String(message.clone()));
            if let Some(m) = &model {
                payload.insert("model".to_string(), Value::String(m.clone()));
            }
            if let Some(em) = &execution_mode {
                payload.insert("executionMode".to_string(), Value::String(em.clone()));
            }
            let app_clone = app.clone();
            let payload_clone = Value::Object(payload);
            let source_clone = source.to_string();
            tauri::async_runtime::spawn(async move {
                let Err(e) = dispatch_command(&app_clone, "send_chat_message", payload_clone).await
                else {
                    return;
                };
                // A run started between the busy check and this send: queue
                // the message instead of dropping it (#156).
                if e.contains("already has an active request") {
                    let queued = queue_chat_message(
                        &app_clone,
                        &session_id_clone,
                        worktree_id_clone,
                        worktree_path_clone,
                        &message,
                        model,
                        execution_mode,
                    )
                    .await;
                    match queued {
                        Ok(position) => log::info!(
                            "Splitkick MCP send_chat_message (source={source_clone}) lost the send race; queued session={session_id_clone} position={position}"
                        ),
                        Err(qe) => log::error!(
                            "Splitkick MCP send_chat_message (source={source_clone}) lost the send race and could not queue: {qe}"
                        ),
                    }
                    return;
                }
                log::warn!("Splitkick MCP send_chat_message (source={source_clone}) failed: {e}");
            });
            let mut result = json!({ "sessionId": session_id, "status": "started" });
            if skipped_pending_question {
                result["skippedPendingQuestion"] = json!(true);
                result["note"] = json!(
                    "The session was waiting for the user's answer to a question. This message started a new turn, so that question is now skipped and unanswered."
                );
            }
            Ok(result)
        }
        "archive_session" => {
            let session_id = require_str(&args, "sessionId")?;
            let (worktree_id, worktree_path) = resolve_session_worktree(app, &session_id)?;
            dispatch_command(
                app,
                "archive_session",
                json!({
                    "sessionId": session_id.clone(),
                    "worktreeId": worktree_id,
                    "worktreePath": worktree_path,
                }),
            )
            .await
            .map_err(ToolError::internal)?;
            Ok(json!({
                "sessionId": session_id,
                "action": "archive",
                "ok": true,
            }))
        }
        "unarchive_session" => {
            let session_id = require_str(&args, "sessionId")?;
            let (worktree_id, worktree_path) = resolve_session_worktree(app, &session_id)?;
            let mut unarchived_worktree = false;
            let mut unarchived_session = false;

            // If the parent worktree is archived, restore it first so the
            // session becomes runnable (not just un-flagged inside a hidden wt).
            if crate::chat::worktree_archived_at(app, &worktree_id).is_some() {
                dispatch_command(
                    app,
                    "unarchive_worktree",
                    json!({ "worktreeId": worktree_id.clone() }),
                )
                .await
                .map_err(ToolError::internal)?;
                unarchived_worktree = true;
            }

            let session_is_archived = crate::chat::storage::load_metadata(app, &session_id)
                .map_err(|e| ToolError::internal(format!("load_metadata: {e}")))?
                .map(|m| m.archived_at.is_some())
                .unwrap_or(false);

            let session = if session_is_archived {
                let restored = dispatch_command(
                    app,
                    "unarchive_session",
                    json!({
                        "sessionId": session_id.clone(),
                        "worktreeId": worktree_id.clone(),
                        "worktreePath": worktree_path.clone(),
                    }),
                )
                .await
                .map_err(ToolError::internal)?;
                unarchived_session = true;
                restored
            } else if !unarchived_worktree {
                return Err(ToolError::invalid_params(
                    "Session is not archived (and parent worktree is not archived either)",
                ));
            } else {
                // Worktree was archived but the session itself was not — return
                // current session payload so callers get a consistent shape.
                dispatch_command(
                    app,
                    "get_session",
                    json!({
                        "sessionId": session_id.clone(),
                        "worktreeId": worktree_id.clone(),
                        "worktreePath": worktree_path,
                    }),
                )
                .await
                .map_err(ToolError::internal)?
            };

            Ok(json!({
                "sessionId": session_id,
                "worktreeId": worktree_id,
                "action": "unarchive",
                "ok": true,
                "unarchivedWorktree": unarchived_worktree,
                "unarchivedSession": unarchived_session,
                "session": session,
            }))
        }
        "move_session" => {
            let session_id = require_str(&args, "sessionId")?;
            let target_worktree_id = require_str(&args, "targetWorktreeId")?;
            let result = crate::chat::session_move::move_session_to_worktree(
                app,
                &session_id,
                &target_worktree_id,
                crate::chat::session_move::MoveWhenRunning::AfterTurn,
            )
            .map_err(ToolError::invalid_params)?;

            Ok(json!({
                "sessionId": result.session_id,
                "sourceWorktreeId": result.source_worktree_id,
                "targetWorktreeId": result.target_worktree_id,
                "status": result.status,
                "ok": true,
            }))
        }
        "get_session_status" => {
            let session_id = require_str(&args, "sessionId")?;
            dispatch_command(
                app,
                "get_session_status",
                json!({ "sessionId": session_id }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "cancel_session_run" => {
            let session_id = require_str(&args, "sessionId")?;
            let (worktree_id, _) = resolve_session_worktree(app, &session_id)?;
            let cancelled = crate::chat::cancel_chat_message(
                app.clone(),
                session_id.clone(),
                worktree_id.clone(),
            )
            .await
            .map_err(ToolError::internal)?;
            Ok(json!({
                "sessionId": session_id,
                "worktreeId": worktree_id,
                "cancelled": cancelled,
            }))
        }
        "read_session_messages" => {
            let session_id = require_str(&args, "sessionId")?;
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(50)
                .min(200) as usize;
            let role = parse_message_role_arg(&args)?;
            let exclude_tools = args
                .get("excludeTools")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let max_chars = args
                .get("maxCharsPerMessage")
                .and_then(|v| v.as_u64())
                .map(|v| v.clamp(100, 20_000) as usize);
            read_session_messages(app, &session_id, limit, role, exclude_tools, max_chars)
        }
        "list_all_sessions" => {
            let options = parse_session_overview_args(&args)?;
            let result = crate::chat::overview::session_overview(app, options)
                .await
                .map_err(ToolError::internal)?;
            serde_json::to_value(result)
                .map_err(|e| ToolError::internal(format!("serialize sessions: {e}")))
        }
        "search_sessions" => {
            let query = require_nonempty_str(&args, "query")?;
            if query.chars().count() < crate::chat::search::MIN_QUERY_LEN {
                // Returning zero hits here would read as "no such session".
                return Err(ToolError::invalid_params(format!(
                    "'query' must be at least {} characters",
                    crate::chat::search::MIN_QUERY_LEN
                )));
            }
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(20)
                .clamp(1, 50) as usize;
            let options = crate::chat::search::SessionSearchOptions {
                project_id: optional_str(&args, "projectId"),
                include_archived: args
                    .get("includeArchived")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                // Unlike the command palette, an agent looking for a session by
                // topic wants a title hit too.
                match_names: true,
                limit: Some(limit),
            };
            let mut response = crate::chat::search::search_session_messages(
                app.clone(),
                query.clone(),
                options.clone(),
            )
            .await
            .map_err(ToolError::internal)?;
            // Sessions from other devices' backups, merged by recency.
            let remote =
                crate::session_backup::search::search_remote_sessions(app.clone(), query, options)
                    .await
                    .map_err(ToolError::internal)?;
            if !remote.hits.is_empty() {
                response.truncated |= remote.truncated;
                response.hits.extend(remote.hits);
                response
                    .hits
                    .sort_by_key(|hit| std::cmp::Reverse(hit.updated_at));
                if response.hits.len() > limit {
                    response.hits.truncate(limit);
                    response.truncated = true;
                }
            }
            Ok(search_sessions_result(&response))
        }
        "set_session_model" => {
            let session_id = require_str(&args, "sessionId")?;
            let model = require_nonempty_str(&args, "model")?;
            let backend = optional_str(&args, "backend")
                .map(|b| normalize_backend_name(&b))
                .transpose()?
                .or_else(|| Some(infer_backend_from_model(&model).to_string()));
            let (worktree_id, worktree_path) = resolve_session_worktree(app, &session_id)?;

            dispatch_command(
                app,
                "set_session_model",
                json!({
                    "sessionId": session_id.clone(),
                    "worktreeId": worktree_id.clone(),
                    "worktreePath": worktree_path.clone(),
                    "model": model.clone(),
                }),
            )
            .await
            .map_err(ToolError::internal)?;

            if let Some(ref backend) = backend {
                dispatch_command(
                    app,
                    "set_session_backend",
                    json!({
                        "sessionId": session_id.clone(),
                        "worktreeId": worktree_id,
                        "worktreePath": worktree_path,
                        "backend": backend,
                    }),
                )
                .await
                .map_err(ToolError::internal)?;
            }

            Ok(json!({
                "sessionId": session_id,
                "model": model,
                "backend": backend,
            }))
        }
        "rename_session" => {
            let name = require_str(&args, "name")?;
            if !crate::chat::is_given_session_name(Some(&name)) {
                return Err(ToolError::invalid_params("'name' must not be empty"));
            }
            let name = name.trim().to_string();
            let session_id = match optional_str(&args, "sessionId") {
                Some(id) => id,
                None => {
                    if source == "anon" {
                        return Err(no_current_context_error(source));
                    }
                    source.to_string()
                }
            };
            let (worktree_id, worktree_path) = resolve_session_worktree(app, &session_id)?;

            dispatch_command(
                app,
                "rename_session",
                json!({
                    "sessionId": session_id.clone(),
                    "worktreeId": worktree_id,
                    "worktreePath": worktree_path,
                    "newName": name.clone(),
                }),
            )
            .await
            .map_err(ToolError::internal)?;

            Ok(json!({
                "sessionId": session_id,
                "name": name,
            }))
        }
        "set_session_status" => {
            let session_id = match optional_str(&args, "sessionId") {
                Some(id) => id,
                None => {
                    if source == "anon" {
                        return Err(no_current_context_error(source));
                    }
                    source.to_string()
                }
            };
            let status = parse_status_override_arg(&args)?;
            let (worktree_id, worktree_path) = resolve_session_worktree(app, &session_id)?;

            dispatch_command(
                app,
                "update_session_state",
                json!({
                    "sessionId": session_id.clone(),
                    "worktreeId": worktree_id,
                    "worktreePath": worktree_path,
                    "statusOverride": status,
                }),
            )
            .await
            .map_err(ToolError::internal)?;

            Ok(json!({
                "sessionId": session_id,
                "status": status,
            }))
        }
        "set_session_label" => {
            let clear = args.get("clear").and_then(|v| v.as_bool()).unwrap_or(false)
                || args.get("label").is_some_and(Value::is_null);
            let label = if clear {
                None
            } else if args.get("label").is_some() {
                Some(parse_session_label_arg(app, &args)?)
            } else {
                return Err(ToolError::invalid_params(
                    "pass 'label' ({name, color?}) or 'clear': true",
                ));
            };
            let session_id = match optional_str(&args, "sessionId") {
                Some(id) => id,
                None => {
                    if source == "anon" {
                        return Err(no_current_context_error(source));
                    }
                    source.to_string()
                }
            };
            let (worktree_id, worktree_path) = resolve_session_worktree(app, &session_id)?;

            // update_session_state emits the worktree-scoped `sessions`
            // invalidation (emit_all), so native and web clients refetch.
            let mut update = json!({
                "sessionId": session_id.clone(),
                "worktreeId": worktree_id,
                "worktreePath": worktree_path,
            });
            match &label {
                Some(label) => update["label"] = json!(label),
                None => update["clearLabel"] = json!(true),
            }
            dispatch_command(app, "update_session_state", update)
                .await
                .map_err(ToolError::internal)?;

            Ok(json!({
                "sessionId": session_id,
                "label": label,
            }))
        }
        "set_session_todo" => {
            let todo = args
                .get("todo")
                .and_then(|v| v.as_bool())
                .ok_or_else(|| ToolError::invalid_params("'todo' must be true or false"))?;
            let session_id = match optional_str(&args, "sessionId") {
                Some(id) => id,
                None => {
                    if source == "anon" {
                        return Err(no_current_context_error(source));
                    }
                    source.to_string()
                }
            };
            let (worktree_id, _) = resolve_session_worktree(app, &session_id)?;
            let todo_at = dispatch_command(
                app,
                "set_session_todo",
                json!({
                    "sessionId": session_id.clone(),
                    "worktreeId": worktree_id,
                    "todo": todo,
                }),
            )
            .await
            .map_err(ToolError::internal)?;

            Ok(json!({
                "sessionId": session_id,
                "todoAt": todo_at,
            }))
        }
        "add_follow_up" => {
            let text = require_nonempty_str(&args, "text")?;
            let session_id = session_or_caller(&args, source)?;
            let (worktree_id, worktree_path) = resolve_session_worktree(app, &session_id)?;
            let list = dispatch_command(
                app,
                "edit_session_follow_ups",
                json!({
                    "sessionId": session_id.clone(),
                    "worktreeId": worktree_id,
                    "worktreePath": worktree_path,
                    "op": { "kind": "add", "text": text },
                }),
            )
            .await
            .map_err(ToolError::internal)?;
            // The new item is the last one; Add always appends.
            let follow_up = list
                .as_array()
                .and_then(|items| items.last())
                .cloned()
                .unwrap_or(Value::Null);
            Ok(json!({
                "sessionId": session_id,
                "followUp": follow_up,
            }))
        }
        "list_follow_ups" => {
            let session_id = session_or_caller(&args, source)?;
            let metadata = load_session_metadata(app, &session_id)?;
            Ok(json!({
                "sessionId": session_id,
                "followUps": metadata.follow_ups,
            }))
        }
        "edit_follow_up" => {
            let follow_up_id = require_nonempty_str(&args, "followUpId")?;
            let session_id = session_or_caller(&args, source)?;
            let text = optional_str(&args, "text");
            let done = args.get("done").and_then(Value::as_bool);
            let remove = args.get("remove").and_then(Value::as_bool) == Some(true);
            if !remove && text.is_none() && done.is_none() {
                return Err(ToolError::invalid_params("give text, done or remove: true"));
            }
            let metadata = load_session_metadata(app, &session_id)?;
            if !metadata.follow_ups.iter().any(|f| f.id == follow_up_id) {
                return Err(ToolError::invalid_params(format!(
                    "no follow-up {follow_up_id} in session {session_id}; call list_follow_ups for the ids"
                )));
            }
            let worktree_path = resolve_worktree_path(app, &metadata.worktree_id)?;
            let op = if remove {
                json!({ "kind": "remove", "id": follow_up_id })
            } else {
                json!({ "kind": "update", "id": follow_up_id, "text": text, "done": done })
            };
            let list = dispatch_command(
                app,
                "edit_session_follow_ups",
                json!({
                    "sessionId": session_id.clone(),
                    "worktreeId": metadata.worktree_id,
                    "worktreePath": worktree_path,
                    "op": op,
                }),
            )
            .await
            .map_err(ToolError::internal)?;
            if remove {
                return Ok(json!({ "sessionId": session_id, "removed": true }));
            }
            let follow_up = list
                .as_array()
                .and_then(|items| {
                    items
                        .iter()
                        .find(|f| f.get("id").and_then(Value::as_str) == Some(&follow_up_id))
                })
                .cloned()
                .unwrap_or(Value::Null);
            Ok(json!({
                "sessionId": session_id,
                "followUp": follow_up,
            }))
        }
        "create_schedule" => {
            let prompt = require_nonempty_str(&args, "prompt")?;
            let fire_at_unix = match optional_str(&args, "at") {
                Some(at) => Some(
                    chrono::DateTime::parse_from_rfc3339(&at)
                        .map_err(|e| {
                            ToolError::invalid_params(format!(
                                "at must be ISO 8601 with an offset (e.g. 2026-11-09T09:00:00+01:00): {e}"
                            ))
                        })?
                        .timestamp()
                        .max(0) as u64,
                ),
                None => None,
            };
            let recurrence =
                optional_str(&args, "cron").map(|cron| crate::chat::schedules::Recurrence {
                    cron,
                    tz: optional_str(&args, "tz").unwrap_or_else(host_time_zone),
                });
            if fire_at_unix.is_none() && recurrence.is_none() {
                return Err(ToolError::invalid_params("Give at or cron"));
            }
            // `agent`: the schedule follows that agent, whatever its session.
            let agent_id = match optional_str(&args, "agent") {
                Some(key) => {
                    let project_id = resolve_session_worktree(app, source)
                        .ok()
                        .and_then(|(worktree_id, _)| {
                            resolve_worktree_project(app, &worktree_id).ok()
                        })
                        .map(|(id, _, _)| id);
                    Some(resolve_agent(app, &key, project_id.as_deref())?.id)
                }
                None => None,
            };
            let schedule = crate::chat::schedules::create_for_agent(
                app,
                crate::chat::schedules::AgentScheduleRequest {
                    // Only a real session counts as the caller; `anon` and
                    // `remote:…` sources have no mode to cap against.
                    caller_session_id: crate::chat::storage::load_metadata(app, source)
                        .ok()
                        .flatten()
                        .map(|_| source.to_string()),
                    session_id: optional_str(&args, "sessionId"),
                    worktree_id: optional_str(&args, "worktreeId"),
                    agent_id,
                    prompt,
                    name: optional_str(&args, "name"),
                    fire_at_unix,
                    recurrence,
                    keep_run_sessions: args
                        .get("keepRunSessions")
                        .and_then(Value::as_u64)
                        .map(|n| n.min(u64::from(u32::MAX)) as u32),
                },
            )
            .map_err(ToolError::invalid_params)?;
            let mut result = json!({ "schedule": describe_schedule(app, &schedule) });
            if let Some(hint) = schedule
                .recurrence
                .as_ref()
                .and_then(|r| crate::chat::schedules::cron_step_hint(&r.cron))
            {
                result["hint"] = Value::from(hint);
            }
            Ok(result)
        }
        "list_schedules" => {
            let session_id = optional_str(&args, "sessionId");
            let worktree_id = optional_str(&args, "worktreeId");
            let schedules: Vec<Value> = crate::chat::schedules::list()
                .iter()
                .filter(|s| session_id.as_ref().is_none_or(|id| &s.session_id == id))
                .filter(|s| worktree_id.as_ref().is_none_or(|id| &s.worktree_id == id))
                .map(|schedule| describe_schedule(app, schedule))
                .collect();
            Ok(json!({ "schedules": schedules }))
        }
        "cancel_schedule" => {
            let schedule_id = require_nonempty_str(&args, "scheduleId")?;
            let cancelled =
                crate::chat::schedules::delete(app, &schedule_id).map_err(ToolError::internal)?;
            Ok(json!({ "scheduleId": schedule_id, "cancelled": cancelled }))
        }
        "list_automations" => {
            let automations: Vec<Value> = crate::chat::automations::list()
                .iter()
                .map(describe_automation)
                .collect();
            Ok(json!({ "automations": automations }))
        }
        "run_automation" => {
            let key = require_nonempty_str(&args, "automation")?;
            let params: std::collections::BTreeMap<String, String> = args
                .get("params")
                .and_then(Value::as_object)
                .map(|fields| {
                    fields
                        .iter()
                        .map(|(k, v)| {
                            let value = v
                                .as_str()
                                .map(str::to_string)
                                .unwrap_or_else(|| v.to_string());
                            (k.clone(), value)
                        })
                        .collect()
                })
                .unwrap_or_default();
            let cap = caller_mode(app, source);
            let started = crate::chat::automations::run(
                app,
                &key,
                params,
                crate::chat::automations::RunTrigger::Mcp,
                Some(&cap),
            )
            .await
            .map_err(ToolError::invalid_params)?;
            crate::chat::session_links::record_started_by(app, &started.session_id, source, true);
            Ok(json!({
                "runId": started.run_id,
                "sessionId": started.session_id,
                "worktreeId": started.worktree_id,
                "projectId": started.project_id,
                "link": crate::links::splitkick_link("session", &started.session_id),
            }))
        }
        "create_automation" => {
            use crate::chat::automations::{
                AutomationInput, AutomationOrigin, AutomationParam, AutomationTarget,
                AutomationTrigger, WorktreeTarget,
            };
            let name = require_nonempty_str(&args, "name")?;
            let prompt = require_nonempty_str(&args, "prompt")?;
            let params: Vec<AutomationParam> = match args.get("params") {
                Some(value) => serde_json::from_value(value.clone())
                    .map_err(|e| ToolError::invalid_params(format!("Invalid params: {e}")))?,
                None => Vec::new(),
            };
            let project_id = optional_str(&args, "projectId")
                .or_else(|| {
                    resolve_session_worktree(app, source)
                        .ok()
                        .and_then(|(worktree_id, _)| {
                            resolve_worktree_project(app, &worktree_id).ok()
                        })
                        .map(|(id, _, _)| id)
                })
                .ok_or_else(|| ToolError::invalid_params("Give projectId"))?;
            let worktree = match optional_str(&args, "worktree").as_deref() {
                None | Some("base") => WorktreeTarget::Base,
                Some("new") => WorktreeTarget::NewWorktree,
                Some(id) => WorktreeTarget::Worktree {
                    worktree_id: id.to_string(),
                },
            };
            let trigger = match optional_str(&args, "cron") {
                Some(cron) => AutomationTrigger::Cron(crate::chat::schedules::Recurrence {
                    cron,
                    tz: optional_str(&args, "tz").unwrap_or_else(host_time_zone),
                }),
                None => AutomationTrigger::Manual,
            };
            let cap = caller_mode(app, source);
            let mode = crate::chat::schedules::capped_mode(
                Some(&cap),
                optional_str(&args, "executionMode").as_deref(),
            );
            let mut template = serde_json::Map::new();
            template.insert("executionMode".into(), Value::from(mode));
            for key in ["backend", "model"] {
                if let Some(value) = optional_str(&args, key) {
                    template.insert(key.into(), Value::from(value));
                }
            }
            let automation = crate::chat::automations::create(
                app,
                AutomationInput {
                    name,
                    description: optional_str(&args, "description"),
                    prompt,
                    params,
                    template: Some(Value::Object(template)),
                    target: AutomationTarget {
                        project_id,
                        worktree,
                    },
                    trigger,
                    enabled: true,
                },
                AutomationOrigin::Agent,
            )
            .map_err(ToolError::invalid_params)?;
            Ok(json!({ "automation": describe_automation(&automation) }))
        }
        "create_report" | "update_report" | "list_reports" | "read_report" => {
            report_tool(app, name, &args, source).await
        }
        "add_artifact" => {
            /// Models tend to answer with the artifact alone; the user does not
            /// see the Artifacts tab unless they open it.
            const ADD_ARTIFACT_REMINDER: &str = "Also show this artifact in your reply: embed an image as ![title](path), quote the key content, or link it. The user does not see the Artifacts tab automatically.";
            let title = require_nonempty_str(&args, "title")?;
            let target = require_nonempty_str(&args, "target")?;
            let note = optional_str(&args, "note");
            let change = optional_str(&args, "change");
            let session_id = match optional_str(&args, "sessionId") {
                Some(id) => id,
                None => {
                    if source == "anon" {
                        return Err(no_current_context_error(source));
                    }
                    source.to_string()
                }
            };
            let (worktree_id, worktree_path) = resolve_session_worktree(app, &session_id)?;
            let list = dispatch_command(
                app,
                "edit_session_artifacts",
                json!({
                    "sessionId": session_id.clone(),
                    "worktreeId": worktree_id,
                    "worktreePath": worktree_path,
                    "op": {
                        "kind": "add",
                        "title": title,
                        "target": target,
                        "note": note,
                        "change": change,
                    },
                }),
            )
            .await
            .map_err(ToolError::internal)?;
            // Add always leaves the new or updated item last (with its versions).
            let artifact = list
                .as_array()
                .and_then(|items| items.last())
                .cloned()
                .unwrap_or(Value::Null);
            Ok(json!({
                "sessionId": session_id,
                "artifact": artifact,
                "reminder": ADD_ARTIFACT_REMINDER,
            }))
        }
        "get_usage" => {
            let backend_filter = args
                .get("backend")
                .and_then(|v| v.as_str())
                .unwrap_or("all")
                .trim()
                .to_ascii_lowercase();
            match backend_filter.as_str() {
                "all" | "claude" | "codex" | "grok" => {}
                other => {
                    return Err(ToolError::invalid_params(format!(
                        "backend must be one of claude, codex, grok, all (got '{other}')"
                    )));
                }
            }
            get_usage_snapshots(app, &backend_filter).await
        }
        "get_worktree_changes" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            let max_files = args
                .get("maxFiles")
                .and_then(|v| v.as_u64())
                .unwrap_or(100)
                .clamp(1, 500) as usize;
            dispatch_command(
                app,
                "get_worktree_changes",
                json!({ "worktreeId": worktree_id, "maxFiles": max_files }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "get_worktree_diff" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            let diff_type = args
                .get("diffType")
                .and_then(|v| v.as_str())
                .unwrap_or("uncommitted");
            let path = args.get("path").and_then(|v| v.as_str());
            let max_bytes = args
                .get("maxBytes")
                .and_then(|v| v.as_u64())
                .unwrap_or(DEFAULT_MCP_DIFF_MAX_BYTES as u64)
                .clamp(1, MAX_MCP_DIFF_BYTES as u64) as usize;
            dispatch_command(
                app,
                "get_worktree_diff",
                json!({
                    "worktreeId": worktree_id,
                    "diffType": diff_type,
                    "path": path,
                    "maxBytes": max_bytes
                }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "create_commit" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            ensure_mcp_worktree_not_archived(app, &worktree_id)?;
            let worktree_path = resolve_worktree_path(app, &worktree_id)?;
            let push = args.get("push").and_then(|v| v.as_bool()).unwrap_or(false);
            let remote = optional_str(&args, "remote");
            let pr_number = args
                .get("prNumber")
                .or_else(|| args.get("pr_number"))
                .and_then(|v| v.as_u64())
                .map(|n| n as u32);
            let specific_files = args
                .get("specificFiles")
                .or_else(|| args.get("specific_files"))
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_string))
                        .collect::<Vec<_>>()
                })
                .filter(|files| !files.is_empty());
            let custom_prompt = optional_str(&args, "customPrompt")
                .or_else(|| optional_str(&args, "custom_prompt"));
            let model = optional_str(&args, "model");
            let reasoning_effort = optional_str(&args, "reasoningEffort")
                .or_else(|| optional_str(&args, "reasoning_effort"));
            let mut payload = serde_json::Map::new();
            payload.insert("worktreePath".to_string(), Value::String(worktree_path));
            payload.insert("push".to_string(), Value::Bool(push));
            if let Some(remote) = remote {
                payload.insert("remote".to_string(), Value::String(remote));
            }
            if let Some(pr_number) = pr_number {
                payload.insert("prNumber".to_string(), json!(pr_number));
            }
            if let Some(files) = specific_files {
                payload.insert("specificFiles".to_string(), json!(files));
            }
            if let Some(prompt) = custom_prompt {
                payload.insert("customPrompt".to_string(), Value::String(prompt));
            }
            if let Some(model) = model {
                payload.insert("model".to_string(), Value::String(model));
            }
            if let Some(effort) = reasoning_effort {
                payload.insert("reasoningEffort".to_string(), Value::String(effort));
            }
            dispatch_command(app, "create_commit_with_ai", Value::Object(payload))
                .await
                .map_err(ToolError::internal)
        }
        "push_worktree" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            ensure_mcp_worktree_not_archived(app, &worktree_id)?;
            let worktree_path = resolve_worktree_path(app, &worktree_id)?;
            let remote = optional_str(&args, "remote");
            let pr_number = args
                .get("prNumber")
                .or_else(|| args.get("pr_number"))
                .and_then(|v| v.as_u64())
                .map(|n| n as u32);
            let mut payload = serde_json::Map::new();
            payload.insert("worktreePath".to_string(), Value::String(worktree_path));
            if let Some(remote) = remote {
                payload.insert("remote".to_string(), Value::String(remote));
            }
            if let Some(pr_number) = pr_number {
                payload.insert("prNumber".to_string(), json!(pr_number));
            }
            dispatch_command(app, "git_push", Value::Object(payload))
                .await
                .map_err(ToolError::internal)
        }
        "detect_open_pr" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            let worktree_path = resolve_worktree_path(app, &worktree_id)?;
            dispatch_command(
                app,
                "detect_open_pr_for_branch",
                json!({ "worktreePath": worktree_path }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "create_pull_request" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            ensure_mcp_worktree_not_archived(app, &worktree_id)?;
            let worktree_path = resolve_worktree_path(app, &worktree_id)?;
            let session_id =
                optional_str(&args, "sessionId").or_else(|| optional_str(&args, "session_id"));
            let custom_prompt = optional_str(&args, "customPrompt")
                .or_else(|| optional_str(&args, "custom_prompt"));
            let model = optional_str(&args, "model");
            let reasoning_effort = optional_str(&args, "reasoningEffort")
                .or_else(|| optional_str(&args, "reasoning_effort"));
            let mut payload = serde_json::Map::new();
            payload.insert("worktreePath".to_string(), Value::String(worktree_path));
            if let Some(session_id) = session_id {
                payload.insert("sessionId".to_string(), Value::String(session_id));
            }
            if let Some(prompt) = custom_prompt {
                payload.insert("customPrompt".to_string(), Value::String(prompt));
            }
            if let Some(model) = model {
                payload.insert("model".to_string(), Value::String(model));
            }
            if let Some(effort) = reasoning_effort {
                payload.insert("reasoningEffort".to_string(), Value::String(effort));
            }
            dispatch_command(app, "create_pr_with_ai_content", Value::Object(payload))
                .await
                .map_err(ToolError::internal)
        }
        "merge_pull_request" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            ensure_mcp_worktree_not_archived(app, &worktree_id)?;
            let worktree_path = resolve_worktree_path(app, &worktree_id)?;
            dispatch_command(
                app,
                "merge_github_pr",
                json!({ "worktreePath": worktree_path }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "run_review" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            ensure_mcp_worktree_not_archived(app, &worktree_id)?;
            let worktree_path = resolve_worktree_path(app, &worktree_id)?;
            let custom_prompt = optional_str(&args, "customPrompt")
                .or_else(|| optional_str(&args, "custom_prompt"));
            let model = optional_str(&args, "model");
            let backend = optional_str(&args, "backend");
            let reasoning_effort = optional_str(&args, "reasoningEffort")
                .or_else(|| optional_str(&args, "reasoning_effort"));
            let mut payload = serde_json::Map::new();
            payload.insert("worktreePath".to_string(), Value::String(worktree_path));
            if let Some(prompt) = custom_prompt {
                payload.insert("customPrompt".to_string(), Value::String(prompt));
            }
            if let Some(model) = model {
                payload.insert("model".to_string(), Value::String(model));
            }
            if let Some(backend) = backend {
                payload.insert("backend".to_string(), Value::String(backend));
            }
            if let Some(effort) = reasoning_effort {
                payload.insert("reasoningEffort".to_string(), Value::String(effort));
            }
            dispatch_command(app, "run_review_with_ai", Value::Object(payload))
                .await
                .map_err(ToolError::internal)
        }
        "get_run_environments" => {
            let worktree_id =
                optional_str(&args, "worktreeId").or_else(|| optional_str(&args, "worktree_id"));
            let project_id =
                optional_str(&args, "projectId").or_else(|| optional_str(&args, "project_id"));
            dispatch_command(
                app,
                "get_run_environments",
                json!({
                    "worktreeId": worktree_id,
                    "projectId": project_id
                }),
            )
            .await
            .map_err(ToolError::internal)
        }
        "start_run_environment" => {
            let worktree_id = require_str(&args, "worktreeId")?;
            ensure_mcp_worktree_not_archived(app, &worktree_id)?;
            let worktree_path = resolve_worktree_path(app, &worktree_id)?;
            let requested_command = optional_str(&args, "command");

            let existing = dispatch_command(
                app,
                "get_run_environments",
                json!({ "worktreeId": worktree_id }),
            )
            .await
            .map_err(ToolError::internal)?;
            if let Some(environment) = existing["environments"].as_array().and_then(|items| {
                items.iter().find(|environment| {
                    environment["running"].as_bool() == Some(true)
                        && requested_command
                            .as_deref()
                            .is_none_or(|command| environment["command"].as_str() == Some(command))
                })
            }) {
                return Ok(json!({
                    "started": false,
                    "reused": true,
                    "environment": environment,
                }));
            }

            let scripts = dispatch_command(
                app,
                "get_run_scripts",
                json!({ "worktreePath": worktree_path }),
            )
            .await
            .map_err(ToolError::internal)?;
            let scripts = scripts
                .as_array()
                .ok_or_else(|| ToolError::internal("Invalid run-script response"))?;
            let command = match requested_command {
                Some(command)
                    if scripts
                        .iter()
                        .any(|script| script.as_str() == Some(&command)) =>
                {
                    command
                }
                Some(command) => {
                    return Err(ToolError::invalid_params(format!(
                        "Run command is not configured in splitkick.json (or jean.json): {command}"
                    )));
                }
                None => scripts
                    .first()
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
                    .ok_or_else(|| {
                        ToolError::invalid_params(
                            "No run command configured in splitkick.json (or jean.json) for this worktree",
                        )
                    })?,
            };

            let terminal_id = format!("run-{}", uuid::Uuid::new_v4());
            dispatch_command(
                app,
                "start_terminal",
                json!({
                    "terminalId": terminal_id,
                    "worktreePath": worktree_path,
                    "cols": 80,
                    "rows": 24,
                    "command": command,
                    "commandArgs": null,
                    "sessionId": null,
                }),
            )
            .await
            .map_err(ToolError::internal)?;

            let environments = dispatch_command(
                app,
                "get_run_environments",
                json!({ "worktreeId": worktree_id }),
            )
            .await
            .map_err(ToolError::internal)?;
            let environment = environments["environments"]
                .as_array()
                .and_then(|items| {
                    items
                        .iter()
                        .find(|environment| environment["terminalId"] == terminal_id)
                })
                .cloned()
                .ok_or_else(|| ToolError::internal("Started Run environment was not found"))?;

            let mut ui_state = crate::load_ui_state(app.clone()).await.unwrap_or_default();
            register_run_in_ui_state(&mut ui_state, &worktree_id, &terminal_id, &command);
            if let Err(error) = crate::save_ui_state(app.clone(), ui_state).await {
                log::warn!("Failed to persist MCP-started Run environment UI state: {error}");
            }

            app.emit_all(
                "run-environment:started",
                &json!({
                    "worktreeId": worktree_id,
                    "terminalId": terminal_id,
                    "command": command,
                }),
            )
            .map_err(ToolError::internal)?;

            Ok(json!({
                "started": true,
                "reused": false,
                "environment": environment,
            }))
        }
        "open_in_browser" => {
            let raw = require_nonempty_str(&args, "url")?;
            let worktree_id = match optional_str(&args, "worktreeId") {
                Some(worktree_id) => worktree_id,
                None if source == "anon" => {
                    return Err(ToolError::invalid_params(
                        "worktreeId is required outside a Splitkick chat session",
                    ));
                }
                None => resolve_session_worktree(app, source)?.0,
            };
            ensure_mcp_worktree_not_archived(app, &worktree_id)?;
            let worktree_path = resolve_worktree_path(app, &worktree_id)?;

            let (key, value) = match resolve_browser_target(&raw, &worktree_path)? {
                BrowserTarget::Url(url) => ("url", url),
                BrowserTarget::File(path) => ("path", path.to_string_lossy().into_owned()),
            };
            app.emit_all(
                "browser:open-url",
                &json!({ "worktreeId": worktree_id, key: value }),
            )
            .map_err(ToolError::internal)?;

            Ok(json!({ "requested": true, "worktreeId": worktree_id, key: value }))
        }
        "get_current_context" => {
            if source == "anon" {
                return Err(no_current_context_error(source));
            }
            let (worktree_id, worktree_path) = resolve_session_worktree(app, source)
                .map_err(|_| no_current_context_error(source))?;
            let (project_id, project_name, project_path) =
                resolve_worktree_project(app, &worktree_id)?;
            let metadata = crate::chat::storage::load_metadata(app, source)
                .ok()
                .flatten();
            Ok(json!({
                "sessionId": source,
                "worktreeId": worktree_id,
                "worktreePath": worktree_path,
                "projectId": project_id,
                "projectName": project_name,
                "projectPath": project_path,
                "sessionLink": crate::links::splitkick_link("session", source),
                "worktreeLink": crate::links::splitkick_link("worktree", &worktree_id),
                "projectLink": crate::links::splitkick_link("project", &project_id),
                "serves": describe_serves(app, &metadata.as_ref().map(|m| m.serves.clone()).unwrap_or_default()),
                "roleId": metadata.and_then(|m| m.role_id),
                "agent": current_agent_json(app, source),
                "parentSession": crate::chat::session_links::parent_session(app, source).map(|p| json!({
                    "id": p.id,
                    "name": p.name,
                    "link": crate::links::splitkick_link("session", &p.id),
                    "archived": p.archived_at.is_some(),
                })),
                "graphPermission": crate::graphs::effective_permission(app, source).as_str(),
            }))
        }
        "list_agents" => {
            let project_id = optional_str(&args, "projectId");
            let agents = crate::agents::list_agents(app.clone())
                .await
                .map_err(ToolError::internal)?;
            let agents: Vec<Value> = agents
                .into_iter()
                .filter(|a| {
                    a.scope == "global" || project_id.is_none() || a.project_id == project_id
                })
                .map(|a| {
                    let session = match &a.session_id {
                        Some(id) => json!({
                            "id": id,
                            "name": a.session_name,
                            "link": crate::links::splitkick_link("session", id),
                        }),
                        None => Value::Null,
                    };
                    // A global agent's project is only its home folder.
                    let project = (a.scope == "project").then_some((a.project_id, a.project_name));
                    json!({
                        "id": a.id,
                        "name": a.name,
                        "scope": a.scope,
                        "projectId": project.as_ref().map(|p| p.0.clone()),
                        "projectName": project.as_ref().map(|p| p.1.clone()),
                        "roleId": a.role_id,
                        "folder": a.worktree_path,
                        "session": session,
                    })
                })
                .collect();
            Ok(json!({ "agents": agents }))
        }
        "send_to_agent" => {
            let key = require_nonempty_str(&args, "agent")?;
            let message = require_nonempty_str(&args, "message")?;
            // The caller's project, unless projectId names another one.
            let project_id = optional_str(&args, "projectId").or_else(|| {
                resolve_session_worktree(app, source)
                    .ok()
                    .and_then(|(worktree_id, _)| resolve_worktree_project(app, &worktree_id).ok())
                    .map(|(id, _, _)| id)
            });
            let agent = resolve_agent(app, &key, project_id.as_deref())?;
            let session_id = crate::agents::current_session(app, &agent.id)
                .map_err(ToolError::internal)?
                .ok_or_else(|| {
                    ToolError::invalid_params(format!(
                        "The agent \"{}\" has no session: it was archived or deleted. Ask the user to restart the agent in the Agents tab.",
                        agent.name
                    ))
                })?;
            let (worktree_id, worktree_path) = resolve_session_worktree(app, &session_id)?;
            ensure_mcp_session_can_run(app, &session_id, &worktree_id)?;
            let metadata = crate::chat::storage::load_metadata(app, &session_id)
                .map_err(ToolError::internal)?
                .ok_or_else(|| ToolError::internal("The agent's session has no metadata"))?;
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            let queued = crate::chat::schedules::queued_prompt(&metadata, &message, now);
            crate::chat::session_links::record_started_by(app, &session_id, source, true);
            // The queue, not a direct send: a busy agent takes it as its next turn.
            crate::chat::enqueue_message(
                app.clone(),
                worktree_id.clone(),
                worktree_path.clone(),
                session_id.clone(),
                queued,
                // Agent-built: no remote sender.
                None,
            )
            .await
            .map_err(ToolError::internal)?;
            crate::chat::trigger_backend_queue_drain(
                app.clone(),
                worktree_id,
                worktree_path,
                session_id.clone(),
            );
            Ok(json!({
                "agentId": agent.id,
                "agentName": agent.name,
                "sessionId": session_id,
                "link": crate::links::splitkick_link("session", &session_id),
                "queued": true,
            }))
        }
        "list_graphs" | "read_graph" | "create_node" | "update_node" | "set_node_state"
        | "send_request" | "set_serves" | "list_requests" | "list_changes" | "create_graph" => {
            run_graph_tool(app, name, &args, source).await
        }
        other => Err(ToolError::invalid_params(format!("Unknown tool: {other}"))),
    }
}

/// Put a `send_chat_message` prompt into the session's queue, the one the
/// app shows as "Queued prompts" and the backend drain runs when the
/// current run ends (#156). `model` / `executionMode` override the
/// session's saved selections for this turn. Returns the message's 1-based
/// position in the queue.
async fn queue_chat_message(
    app: &AppHandle,
    session_id: &str,
    worktree_id: String,
    worktree_path: String,
    message: &str,
    model: Option<String>,
    execution_mode: Option<String>,
) -> Result<usize, String> {
    let metadata = crate::chat::storage::load_metadata(app, session_id)?
        .ok_or_else(|| format!("Session {session_id} has no metadata"))?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let mut queued = crate::chat::schedules::queued_prompt(&metadata, message, now);
    if let Some(model) = model {
        queued["model"] = Value::String(model);
    }
    if let Some(mode) = execution_mode {
        queued["executionMode"] = Value::String(mode);
    }
    let queue = crate::chat::enqueue_message(
        app.clone(),
        worktree_id,
        worktree_path,
        session_id.to_string(),
        queued,
        // Agent-built: no remote sender.
        None,
    )
    .await?;
    Ok(queue.len())
}

/// The agent `key` names: an id, or a name looked up in `project_id` first and
/// then among the global agents.
fn resolve_agent(
    app: &AppHandle,
    key: &str,
    project_id: Option<&str>,
) -> Result<crate::agents::Agent, ToolError> {
    use crate::agents::store::Resolved;
    let agents = crate::agents::store::load(app).map_err(ToolError::internal)?;
    match crate::agents::store::resolve(&agents, key, project_id) {
        Resolved::One(agent) => Ok(agent.clone()),
        Resolved::None => Err(ToolError::invalid_params(format!(
            "No agent named \"{key}\". Call list_agents to see the agents."
        ))),
        Resolved::Many(candidates) => Err(ToolError::invalid_params(format!(
            "More than one agent is named \"{key}\". Pass one of these ids: {}",
            candidates
                .iter()
                .map(|a| a.id.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ))),
    }
}

/// `{ id, name, scope }` when the calling session is an agent, else null.
fn current_agent_json(app: &AppHandle, session_id: &str) -> Value {
    let Ok(agents) = crate::agents::store::load(app) else {
        return Value::Null;
    };
    match crate::agents::store::for_session(&agents, session_id) {
        Some(agent) => json!({
            "id": agent.id,
            "name": agent.name,
            "scope": match agent.scope {
                crate::agents::AgentScope::Global => "global",
                crate::agents::AgentScope::Project { .. } => "project",
            },
        }),
        None => Value::Null,
    }
}

fn deletion_started_result(worktree_id: &str, action: &str) -> Value {
    json!({
        "worktreeId": worktree_id,
        "action": action,
        "started": true,
    })
}

fn get_project_context(app: &AppHandle, project_id: &str) -> Result<Value, ToolError> {
    let data = crate::projects::storage::load_projects_data(app)
        .map_err(|e| ToolError::internal(format!("load_projects_data: {e}")))?;
    let project = data
        .find_project(project_id)
        .ok_or_else(|| ToolError::invalid_params(format!("Unknown projectId: {project_id}")))?;
    let worktrees = data.worktrees_for_project(project_id);
    let linked_projects: Vec<Value> = project
        .linked_project_ids
        .iter()
        .filter_map(|id| data.find_project(id))
        .map(|p| {
            json!({
                "id": p.id,
                "name": p.name,
                "path": p.path,
                "defaultBranch": p.default_branch,
                "defaultBackend": p.default_backend,
            })
        })
        .collect();

    Ok(json!({
        "id": project.id,
        "name": project.name,
        "path": project.path,
        "kind": project.kind(),
        "defaultBranch": project.default_branch,
        "defaultBackend": project.default_backend,
        "defaultProvider": project.default_provider,
        "enabledMcpServers": project.enabled_mcp_servers,
        "customSystemPromptPresent": project.custom_system_prompt.as_ref().is_some_and(|p| !p.trim().is_empty()),
        "worktreesDir": project.worktrees_dir,
        "linkedProjects": linked_projects,
        "counts": {
            "worktrees": worktrees.len(),
            "activeWorktrees": worktrees.iter().filter(|w| w.archived_at.is_none()).count(),
            "archivedWorktrees": worktrees.iter().filter(|w| w.archived_at.is_some()).count(),
        },
    }))
}

/// Which messages `read_session_messages` returns.
#[derive(Debug, Clone, Copy, PartialEq)]
enum MessageRoleFilter {
    User,
    Assistant,
    /// Only the errors runs ended with (#165).
    Error,
    All,
}

fn parse_message_role_arg(args: &Value) -> Result<MessageRoleFilter, ToolError> {
    match optional_str(args, "role").as_deref() {
        None | Some("all") => Ok(MessageRoleFilter::All),
        Some("user") => Ok(MessageRoleFilter::User),
        Some("assistant") => Ok(MessageRoleFilter::Assistant),
        Some("error") => Ok(MessageRoleFilter::Error),
        Some(other) => Err(ToolError::invalid_params(format!(
            "'role' must be user, assistant, error or all, got {other:?}"
        ))),
    }
}

/// One message, small enough to read a whole session without filling a context
/// window.
///
/// Tool payloads are most of the bytes in a normal session, so they are never
/// returned: a message reports how many tool calls it made, and the caller uses
/// `get_worktree_diff` or `get_worktree_changes` when it needs the detail.
/// Thinking blocks are dropped for the same reason.
fn shape_message(
    message: &crate::chat::types::ChatMessage,
    exclude_tools: bool,
    max_chars: Option<usize>,
) -> Value {
    use crate::chat::types::{ContentBlock, MessageRole};

    let texts: Vec<&str> = message
        .content_blocks
        .iter()
        .filter_map(|block| match block {
            ContentBlock::Text { text } if !text.trim().is_empty() => Some(text.as_str()),
            _ => None,
        })
        .collect();
    let text = if texts.is_empty() {
        message.content.clone()
    } else {
        texts.join("\n\n")
    };

    let cut = max_chars.map(|max| crate::chat::recap::truncate_chars(&text, max));
    let truncated = cut
        .as_ref()
        .is_some_and(|cut| cut.chars().count() < text.chars().count());
    let text = cut.unwrap_or(text);

    let mut shaped = json!({
        "id": message.id,
        "role": match message.role {
            MessageRole::User => "user",
            MessageRole::Assistant => "assistant",
        },
        "timestamp": message.timestamp,
        "text": text,
    });
    let map = shaped.as_object_mut().expect("shaped message is an object");
    if truncated {
        map.insert("truncated".to_string(), Value::Bool(true));
    }
    if !exclude_tools && !message.tool_calls.is_empty() {
        map.insert("toolCalls".to_string(), json!(message.tool_calls.len()));
    }
    if message.cancelled {
        map.insert("cancelled".to_string(), Value::Bool(true));
    }
    shaped
}

/// Shape loaded messages and add the errors runs ended with (#165).
///
/// The history loader drops the reply of a run that answered only with an
/// error (the UI shows the error in a banner instead). Here the error takes
/// that reply's place as a message with role `error`, so a remote caller sees
/// it and the count still matches `messageCount`. When the run did reply, the
/// error goes on that assistant message as `error`.
fn shape_messages_with_errors(
    runs: &[crate::chat::types::RunEntry],
    messages: &[crate::chat::types::ChatMessage],
    role: MessageRoleFilter,
    exclude_tools: bool,
    max_chars: Option<usize>,
) -> Vec<Value> {
    use crate::chat::types::{MessageRole, RunEntry, RunError};

    let errors: std::collections::HashMap<&str, (&RunEntry, RunError)> = runs
        .iter()
        .filter_map(|run| {
            run.effective_error()
                .map(|error| (run.user_message_id.as_str(), (run, error)))
        })
        .collect();
    let mut shaped = Vec::new();
    let mut current: Option<&(&RunEntry, RunError)> = None;
    for (index, message) in messages.iter().enumerate() {
        let keep = match role {
            MessageRoleFilter::Assistant => message.role == MessageRole::Assistant,
            MessageRoleFilter::Error => false,
            _ => true,
        };
        if keep {
            shaped.push(shape_message(message, exclude_tools, max_chars));
        }
        if message.role == MessageRole::User {
            current = errors.get(message.id.as_str());
        }
        let run_ends = messages
            .get(index + 1)
            .is_none_or(|next| next.role == MessageRole::User);
        let Some((run, error)) = current.filter(|_| run_ends) else {
            continue;
        };
        current = None;
        let replied = message.role == MessageRole::Assistant;
        if replied && keep {
            if let Some(last) = shaped.last_mut() {
                last["error"] = crate::chat::run_error_json(error);
            }
        } else if role != MessageRoleFilter::Assistant {
            shaped.push(error_message(run, error, max_chars));
        }
    }
    shaped
}

/// A run's error as a message of its own (role `error`).
fn error_message(
    run: &crate::chat::types::RunEntry,
    error: &crate::chat::types::RunError,
    max_chars: Option<usize>,
) -> Value {
    let text = if error.message.trim().is_empty() {
        "The run ended with an error.".to_string()
    } else {
        error.message.clone()
    };
    let cut = max_chars.map(|max| crate::chat::recap::truncate_chars(&text, max));
    let truncated = cut
        .as_ref()
        .is_some_and(|cut| cut.chars().count() < text.chars().count());
    let mut shaped = json!({
        "id": format!("error-{}", run.run_id),
        "role": "error",
        "timestamp": run.ended_at.unwrap_or(run.started_at),
        "text": cut.unwrap_or(text),
        "errorKind": error.kind,
    });
    if truncated {
        shaped["truncated"] = Value::Bool(true);
    }
    shaped
}

/// Read the tail of one session.
///
/// Goes straight to the session's own metadata and run logs instead of through
/// `get_session`, which loads every session in the worktree just to find one.
///
/// `role: "user"` costs a single metadata read: Jean stores the user prompt on
/// the run entry, so no run log is opened at all. That is the path a
/// drill-down should take.
fn read_session_messages(
    app: &AppHandle,
    session_id: &str,
    limit: usize,
    role: MessageRoleFilter,
    exclude_tools: bool,
    max_chars: Option<usize>,
) -> Result<Value, ToolError> {
    let metadata = crate::chat::storage::load_metadata(app, session_id)
        .map_err(ToolError::internal)?
        .ok_or_else(|| ToolError::invalid_params(format!("Unknown sessionId: {session_id}")))?;
    let total_runs = metadata.runs.len();

    let messages: Vec<Value> = if role == MessageRoleFilter::User {
        let prompts: Vec<&crate::chat::types::RunEntry> = metadata
            .runs
            .iter()
            .filter(|run| run.is_renderable_in_chat_history())
            .collect();
        let start = prompts.len().saturating_sub(limit);
        prompts[start..]
            .iter()
            .map(|run| {
                let text = max_chars
                    .map(|max| crate::chat::recap::truncate_chars(&run.user_message, max))
                    .unwrap_or_else(|| run.user_message.clone());
                let truncated = text.chars().count() < run.user_message.chars().count();
                let mut shaped = json!({
                    "id": run.user_message_id,
                    "role": "user",
                    "timestamp": run.started_at,
                    "text": text,
                });
                if truncated {
                    shaped["truncated"] = Value::Bool(true);
                }
                shaped
            })
            .collect()
    } else {
        // The window is counted in runs, and a run renders up to two messages,
        // so ask for `limit` runs and then keep the last `limit` messages.
        let loaded =
            crate::chat::run_log::load_session_messages_window(app, session_id, Some(limit), None)
                .map_err(ToolError::internal)?;
        let shaped = shape_messages_with_errors(
            &metadata.runs,
            &loaded.messages,
            role,
            exclude_tools,
            max_chars,
        );
        let start = shaped.len().saturating_sub(limit);
        shaped[start..].to_vec()
    };

    Ok(json!({
        "sessionId": session_id,
        "worktreeId": metadata.worktree_id,
        "totalRuns": total_runs,
        "returned": messages.len(),
        "messages": messages,
    }))
}

fn parse_session_overview_args(args: &Value) -> Result<SessionOverviewOptions, ToolError> {
    let sort = match optional_str(args, "sort") {
        None => crate::chat::overview::OverviewSort::default(),
        Some(value) => crate::chat::overview::OverviewSort::parse(&value).ok_or_else(|| {
            ToolError::invalid_params(format!("'sort' must be recent or stale, got {value:?}"))
        })?,
    };

    // Agents pass `status: "idle"` as often as they pass an array.
    let statuses: Vec<String> = match args.get("status") {
        None | Some(Value::Null) => vec![],
        Some(Value::String(one)) => vec![one.clone()],
        Some(Value::Array(many)) => {
            many.iter()
                .map(|value| {
                    value.as_str().map(str::to_string).ok_or_else(|| {
                        ToolError::invalid_params("'status' entries must be strings")
                    })
                })
                .collect::<Result<_, _>>()?
        }
        Some(_) => {
            return Err(ToolError::invalid_params(
                "'status' must be a string or an array of strings",
            ))
        }
    };
    for status in &statuses {
        if !crate::chat::overview::OVERVIEW_STATUSES.contains(&status.as_str()) {
            return Err(ToolError::invalid_params(format!(
                "unknown status {status:?}; expected one of {}",
                crate::chat::overview::OVERVIEW_STATUSES.join(", ")
            )));
        }
    }

    Ok(SessionOverviewOptions {
        project_id: optional_str(args, "projectId"),
        include_archived: args
            .get("includeArchived")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        idle_for_days: args.get("idleForDays").and_then(|v| v.as_u64()),
        statuses,
        sort,
        limit: args
            .get("limit")
            .and_then(|v| v.as_u64())
            .unwrap_or(crate::chat::overview::DEFAULT_OVERVIEW_LIMIT as u64)
            .clamp(1, crate::chat::overview::DEFAULT_OVERVIEW_LIMIT as u64) as usize,
        offset: args.get("offset").and_then(|v| v.as_u64()).unwrap_or(0) as usize,
        include_recap: args
            .get("includeRecap")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        include_open_work: args
            .get("includeOpenWork")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        verbose: args
            .get("verbose")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
    })
}

/// Reshape search hits for a model.
///
/// `SessionSearchHit` serialises in snake_case for the frontend, while every
/// Jean MCP tool speaks camelCase. The worktree path is dropped because the
/// worktree id is what the other tools take.
fn search_sessions_result(response: &crate::chat::search::SessionSearchResponse) -> Value {
    let results: Vec<Value> = response
        .hits
        .iter()
        .map(|hit| {
            let mut result = json!({
                "sessionId": hit.session_id,
                "sessionName": hit.session_name,
                "link": crate::links::splitkick_link("session", &hit.session_id),
                "projectId": hit.project_id,
                "projectName": hit.project_name,
                "worktreeId": hit.worktree_id,
                "worktreeName": hit.worktree_name,
                "updatedAt": hit.updated_at,
                "matchCount": hit.match_count,
            });
            let map = result.as_object_mut().expect("hit is an object");
            if !hit.snippet.is_empty() {
                map.insert("snippet".to_string(), json!(hit.snippet));
            }
            if let Some(message_id) = &hit.message_id {
                map.insert("messageId".to_string(), json!(message_id));
            }
            if hit.name_match {
                map.insert("nameMatch".to_string(), Value::Bool(true));
            }
            if let Some(device) = &hit.device_name {
                // A session from another device's backup does not exist here,
                // so a link to it would lead nowhere.
                map.remove("link");
                map.insert("device".to_string(), json!(device));
                map.insert(
                    "note".to_string(),
                    json!(format!("This session is on {device}. Open it there.")),
                );
            }
            result
        })
        .collect();

    json!({ "results": results, "truncated": response.truncated })
}

/// A schedule as MCP tools return it (camelCase, like the other tools).
fn describe_schedule(app: &AppHandle, schedule: &crate::chat::schedules::Schedule) -> Value {
    let mut described = describe_schedule_base(schedule);
    // An agent schedule runs in the agent's session of the moment;
    // `sessionId` is only where the agent was when the schedule was made.
    if let Some(agent_id) = &schedule.agent_id {
        described["agentId"] = json!(agent_id);
        described["agentName"] = crate::agents::store::load(app)
            .ok()
            .and_then(|agents| agents.into_iter().find(|a| &a.id == agent_id))
            .map(|a| json!(a.name))
            .unwrap_or(Value::Null);
    }
    described
}

fn describe_schedule_base(schedule: &crate::chat::schedules::Schedule) -> Value {
    json!({
        "id": schedule.id,
        "origin": schedule.origin,
        "name": schedule.name,
        "enabled": schedule.enabled,
        "target": schedule.target,
        "sessionId": schedule.session_id,
        "worktreeId": schedule.worktree_id,
        "prompt": schedule.prompt,
        "fireAtUnix": schedule.fire_at_unix,
        "recurrence": schedule.recurrence,
        "lastRunUnix": schedule.last_run_unix,
        "lastOutcome": schedule.last_outcome,
        "lastError": schedule.last_error,
        "lastSessionId": schedule.last_session_id,
        "keepRunSessions": schedule.keep_run_sessions,
    })
}

/// The host's IANA time zone, for a cron rule given without `tz`.
/// The calling session's execution mode, the cap for what it starts. A
/// session that never saved a mode, and `anon` / `remote:…` callers, count
/// as plan.
fn caller_mode(app: &AppHandle, source: &str) -> String {
    crate::chat::storage::load_metadata(app, source)
        .ok()
        .flatten()
        .and_then(|m| m.selected_execution_mode)
        .unwrap_or_else(|| "plan".to_string())
}

/// An automation as MCP shows it (camelCase, with the last run's link).
fn describe_automation(automation: &crate::chat::automations::Automation) -> Value {
    use crate::chat::automations::{AutomationTrigger, WorktreeTarget};
    let target = match &automation.target.worktree {
        WorktreeTarget::Base => json!("base"),
        WorktreeTarget::NewWorktree => json!("new_worktree"),
        WorktreeTarget::Worktree { worktree_id } => json!({ "worktreeId": worktree_id }),
    };
    let trigger = match &automation.trigger {
        AutomationTrigger::Manual => json!("manual"),
        AutomationTrigger::Cron(r) => json!({ "cron": r.cron, "tz": r.tz }),
    };
    let last_run = automation.history.last().map(|run| {
        json!({
            "startedAtUnix": run.started_at_unix,
            "trigger": run.trigger,
            "outcome": run.outcome,
            "end": run.end,
            "error": run.error,
            "sessionId": run.session_id,
            "link": run
                .session_id
                .as_deref()
                .map(|id| crate::links::splitkick_link("session", id)),
        })
    });
    json!({
        "id": automation.id,
        "name": automation.name,
        "description": automation.description,
        "params": automation.params,
        "projectId": automation.target.project_id,
        "target": target,
        "trigger": trigger,
        "enabled": automation.enabled,
        "nextFireUnix": automation.next_fire_unix,
        "lastRun": last_run,
    })
}

fn host_time_zone() -> String {
    iana_time_zone::get_timezone().unwrap_or_else(|_| "UTC".to_string())
}

fn require_str(args: &Value, key: &str) -> Result<String, ToolError> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| ToolError::invalid_params(format!("missing or non-string '{key}'")))
}

fn require_nonempty_str(args: &Value, key: &str) -> Result<String, ToolError> {
    let value = require_str(args, key)?;
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ToolError::invalid_params(format!(
            "'{key}' must be a non-empty string"
        )));
    }
    Ok(trimmed.to_string())
}

/// The `sessionId` argument, or the calling session when it is omitted.
fn session_or_caller(args: &Value, source: &str) -> Result<String, ToolError> {
    match optional_str(args, "sessionId") {
        Some(id) => Ok(id),
        None if source == "anon" => Err(no_current_context_error(source)),
        None => Ok(source.to_string()),
    }
}

fn optional_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

// ============================================================================
// Graph layer tools (contract: docs/developer/graph-layer.md, "MCP tools")
// ============================================================================

/// Refuse unless the calling session has at least `need`. The graph core
/// functions do not check permissions; every graph tool calls this first.
fn require_graph_permission(
    app: &AppHandle,
    source: &str,
    need: GraphPermission,
    action: &str,
) -> Result<GraphPermission, ToolError> {
    let have = crate::graphs::effective_permission(app, source);
    if crate::graphs::permission_allows(have, need) {
        return Ok(have);
    }
    Err(ToolError::invalid_params(format!(
        "{action} needs graph permission '{}', but this session has '{}'. \
         Ask the user to raise this session's graph permission (session graph panel), \
         or use send_request to ask for the change.",
        need.as_str(),
        have.as_str()
    )))
}

fn require_why(args: &Value) -> Result<String, ToolError> {
    optional_str(args, "why").ok_or_else(|| {
        ToolError::invalid_params(
            "'why' is required: say in one sentence why you make this change. It goes into the graph change log.",
        )
    })
}

fn optional_string_list(args: &Value, key: &str) -> Result<Option<Vec<String>>, ToolError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(items)) => items
            .iter()
            .map(|v| {
                v.as_str()
                    .map(|s| s.trim().to_string())
                    .ok_or_else(|| ToolError::invalid_params(format!("'{key}' must be strings")))
            })
            .collect::<Result<Vec<_>, _>>()
            .map(|list| Some(list.into_iter().filter(|s| !s.is_empty()).collect())),
        Some(_) => Err(ToolError::invalid_params(format!(
            "'{key}' must be an array of strings"
        ))),
    }
}

fn parse_node_state(value: &str) -> Result<NodeState, ToolError> {
    serde_json::from_value(json!(value)).map_err(|_| {
        ToolError::invalid_params(format!(
            "Unknown state '{value}': use proposed, committed, done or dropped"
        ))
    })
}

fn graph_relations(args: &Value, key: &str) -> Result<Vec<GraphRelation>, ToolError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(v) => serde_json::from_value(v.clone()).map_err(|e| {
            ToolError::invalid_params(format!(
                "'{key}' must be [{{kind, target}}] with kind depends-on, blocked-by, part-of or relates-to: {e}"
            ))
        }),
    }
}

fn graph_attachments(args: &Value, key: &str) -> Result<Vec<GraphAttachment>, ToolError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(v) => serde_json::from_value(v.clone()).map_err(|e| {
            ToolError::invalid_params(format!("'{key}' must be [{{kind, value}}]: {e}"))
        }),
    }
}

/// `{k: v}` in the order given; non-string scalars are written as text.
fn graph_properties(args: &Value, key: &str) -> Result<Vec<(String, String)>, ToolError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Object(map)) => Ok(map
            .iter()
            .map(|(k, v)| {
                let v = match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                (k.clone(), v)
            })
            .collect()),
        Some(_) => Err(ToolError::invalid_params(format!(
            "'{key}' must be an object of string values"
        ))),
    }
}

/// Every ref must name a registered graph and, with `#`, an existing node.
fn validate_serves(app: &AppHandle, serves: &[String]) -> Result<(), ToolError> {
    for r in serves {
        let (graph_id, node_id) = match r.split_once('#') {
            Some((g, n)) => (g, Some(n)),
            None => (r.as_str(), None),
        };
        let graph = crate::graphs::store::load_graph(app, graph_id).map_err(|e| {
            ToolError::invalid_params(format!(
                "Invalid serves ref '{r}': {e}. Use <graphId>#<nodeId> or <graphId> from list_graphs."
            ))
        })?;
        if let Some(node_id) = node_id {
            if !graph.nodes.iter().any(|n| n.id == node_id) {
                return Err(ToolError::invalid_params(format!(
                    "Invalid serves ref '{r}': graph \"{}\" has no node {node_id}. Take node ids from read_graph.",
                    graph.title
                )));
            }
        }
    }
    Ok(())
}

/// `set_serves` arguments: `serves` (replace) or `add`/`remove`, not both.
fn serves_edit(args: &Value) -> Result<ServesEdit, ToolError> {
    let replace = optional_string_list(args, "serves")?;
    let add = optional_string_list(args, "add")?;
    let remove = optional_string_list(args, "remove")?;
    match (replace, add, remove) {
        (Some(_), Some(_), _) | (Some(_), _, Some(_)) => Err(ToolError::invalid_params(
            "Use either 'serves' (replaces the list) or 'add'/'remove', not both",
        )),
        (Some(list), None, None) => Ok(ServesEdit::Replace(list)),
        (None, None, None) => Err(ToolError::invalid_params(
            "Give 'serves' (replaces the list) or 'add'/'remove' (arrays of refs)",
        )),
        (None, add, remove) => Ok(ServesEdit::Change {
            add: add.unwrap_or_default(),
            remove: remove.unwrap_or_default(),
        }),
    }
}

/// Split a ref into graph id and optional node id.
fn split_ref(r: &str) -> (&str, Option<&str>) {
    match r.split_once('#') {
        Some((g, n)) => (g, Some(n)),
        None => (r, None),
    }
}

/// Serves refs with graph and node titles (null when the graph or node is gone).
fn describe_serves(app: &AppHandle, serves: &[String]) -> Vec<Value> {
    let mut graphs: HashMap<String, Option<crate::graphs::GraphFile>> = HashMap::new();
    serves
        .iter()
        .map(|r| {
            let (graph_id, node_id) = split_ref(r);
            let graph = graphs
                .entry(graph_id.to_string())
                .or_insert_with(|| crate::graphs::store::load_graph(app, graph_id).ok());
            let node_title = node_id.and_then(|id| {
                graph
                    .as_ref()
                    .and_then(|g| g.nodes.iter().find(|n| n.id == id))
                    .map(|n| n.title.clone())
            });
            json!({
                "ref": r,
                "graphId": graph_id,
                "graphTitle": graph.as_ref().map(|g| g.title.clone()),
                "nodeId": node_id,
                "nodeTitle": node_title,
            })
        })
        .collect()
}

/// Log a manager's change of another session's serves: one `session.serves`
/// entry per graph whose refs changed, so each graph's review shows it.
fn record_serves_change(
    app: &AppHandle,
    actor: &GraphActor,
    session_id: &str,
    before: &[String],
    after: &[String],
    reason: &str,
) -> Result<(), ToolError> {
    let added: Vec<&String> = after.iter().filter(|r| !before.contains(r)).collect();
    let removed: Vec<&String> = before.iter().filter(|r| !after.contains(r)).collect();
    let session_name = crate::chat::storage::load_metadata(app, session_id)
        .ok()
        .flatten()
        .map(|m| m.name)
        .unwrap_or_else(|| session_id.to_string());
    let mut graph_ids: Vec<&str> = Vec::new();
    for r in added.iter().chain(removed.iter()) {
        let (graph_id, _) = split_ref(r);
        if !graph_ids.contains(&graph_id) {
            graph_ids.push(graph_id);
        }
    }
    for graph_id in graph_ids {
        let in_graph = |list: &[&String]| -> Vec<String> {
            list.iter()
                .filter(|r| split_ref(r).0 == graph_id)
                .map(|r| r.to_string())
                .collect()
        };
        let (added, removed) = (in_graph(&added), in_graph(&removed));
        let titles = node_titles(app, graph_id);
        let label = |r: &String| match split_ref(r).1 {
            Some(node_id) => titles
                .get(node_id)
                .cloned()
                .unwrap_or_else(|| node_id.to_string()),
            None => "the whole graph".to_string(),
        };
        let mut parts = Vec::new();
        if !added.is_empty() {
            let list: Vec<String> = added.iter().map(label).collect();
            parts.push(format!("linked to {}", list.join(", ")));
        }
        if !removed.is_empty() {
            let list: Vec<String> = removed.iter().map(label).collect();
            parts.push(format!("unlinked from {}", list.join(", ")));
        }
        let mut change = crate::graphs::changes::new_change(
            graph_id,
            None,
            actor,
            "session.serves",
            format!("Session \"{session_name}\" {}", parts.join("; ")),
            Some(reason.to_string()),
            None,
            None,
        );
        change.serves = Some(ServesChange {
            session_id: session_id.to_string(),
            session_name: session_name.clone(),
            added,
            removed,
        });
        crate::graphs::changes::append_change(app, &change).map_err(ToolError::internal)?;
    }
    Ok(())
}

fn node_result(graph_id: &str, node: &GraphNode) -> Value {
    let mut out = serde_json::to_value(node).unwrap_or(Value::Null);
    if let Some(obj) = out.as_object_mut() {
        obj.insert("ref".into(), json!(format!("{graph_id}#{}", node.id)));
    }
    out
}

/// A compact node for `read_graph`: empty fields and default derived values are left out.
fn compact_node(graph_id: &str, node: &GraphNode, derived: Option<&NodeDerived>) -> Value {
    let mut o = serde_json::Map::new();
    o.insert("id".into(), json!(node.id));
    o.insert("ref".into(), json!(format!("{graph_id}#{}", node.id)));
    o.insert("title".into(), json!(node.title));
    o.insert("state".into(), json!(node.state.as_str()));
    if !node.description.is_empty() {
        o.insert("description".into(), json!(node.description));
    }
    if !node.properties.is_empty() {
        let props: serde_json::Map<String, Value> = node
            .properties
            .iter()
            .map(|(k, v)| (k.clone(), json!(v)))
            .collect();
        o.insert("properties".into(), Value::Object(props));
    }
    if !node.relations.is_empty() {
        o.insert("relations".into(), json!(node.relations));
    }
    if !node.attachments.is_empty() {
        o.insert("attachments".into(), json!(node.attachments));
    }
    if let Some(d) = derived {
        if d.blocked {
            o.insert("blocked".into(), json!(true));
            o.insert("blockers".into(), json!(d.blockers));
        }
        if d.progress_total > 0 {
            o.insert(
                "progress".into(),
                json!(format!("{}/{}", d.progress_done, d.progress_total)),
            );
        }
        if d.active {
            o.insert("active".into(), json!(true));
        }
        if !d.serving.is_empty() {
            let names: Vec<&str> = d.serving.iter().map(|s| s.session_name.as_str()).collect();
            o.insert("serving".into(), json!(names));
        }
    }
    Value::Object(o)
}

async fn run_graph_tool(
    app: &AppHandle,
    name: &str,
    args: &Value,
    source: &str,
) -> Result<Value, ToolError> {
    let actor = || crate::graphs::session_actor(app, source);
    match name {
        "list_graphs" => {
            require_graph_permission(app, source, GraphPermission::Read, name)?;
            let graphs = crate::graphs::list_graphs(app.clone())
                .await
                .map_err(ToolError::internal)?;
            let out: Vec<Value> = graphs
                .iter()
                .map(|g| {
                    json!({
                        "id": g.id,
                        "title": g.title,
                        "type": g.graph_type,
                        "path": g.path,
                        "projectName": g.project_name,
                        "nodeCount": g.node_count,
                        "openRequests": g.open_requests,
                        "missing": g.missing,
                        "error": g.error,
                    })
                })
                .collect();
            Ok(json!({ "graphs": out }))
        }
        "read_graph" => {
            require_graph_permission(app, source, GraphPermission::Read, name)?;
            let graph_id = require_nonempty_str(args, "graphId")?;
            let detail = crate::graphs::get_graph(app.clone(), graph_id.clone())
                .await
                .map_err(ToolError::invalid_params)?;
            let nodes: Vec<Value> = detail
                .nodes
                .iter()
                .map(|n| compact_node(&graph_id, n, detail.derived.get(&n.id)))
                .collect();
            let requests: Vec<Value> =
                crate::graphs::list_graph_requests(app.clone(), Some(graph_id.clone()))
                    .await
                    .map_err(ToolError::internal)?
                    .into_iter()
                    .filter(|r| r.status == crate::graphs::GraphRequestStatus::Open)
                    .map(|r| {
                        json!({
                            "id": r.id,
                            "nodeId": r.node_id,
                            "kind": r.kind,
                            "title": r.title,
                            "from": r.from_session_name,
                        })
                    })
                    .collect();
            let serving: Vec<&str> = detail
                .graph_serving
                .iter()
                .map(|s| s.session_name.as_str())
                .collect();
            Ok(json!({
                "id": detail.summary.id,
                "title": detail.summary.title,
                "type": detail.summary.graph_type,
                "path": detail.summary.path,
                "graphServing": serving,
                "nodes": nodes,
                "openRequests": requests,
            }))
        }
        "create_node" => {
            let state = optional_str(args, "state")
                .map(|s| parse_node_state(&s))
                .transpose()?
                .unwrap_or_default();
            let need = if state == NodeState::Proposed {
                GraphPermission::Write
            } else {
                GraphPermission::Manage
            };
            let action = format!("create_node with state {}", state.as_str());
            require_graph_permission(app, source, need, &action)?;
            let why = require_why(args)?;
            let graph_id = require_nonempty_str(args, "graphId")?;
            let title = require_nonempty_str(args, "title")?;
            let mut relations = graph_relations(args, "relations")?;
            if let Some(parent) = optional_str(args, "partOf") {
                if !relations
                    .iter()
                    .any(|r| r.kind == RelationKind::PartOf && r.target == parent)
                {
                    relations.push(GraphRelation {
                        kind: RelationKind::PartOf,
                        target: parent,
                    });
                }
            }
            let input = NewGraphNode {
                title,
                description: optional_str(args, "description"),
                state: Some(state),
                properties: Some(graph_properties(args, "properties")?),
                relations: Some(relations),
                attachments: Some(graph_attachments(args, "attachments")?),
            };
            let node = crate::graphs::create_node(app, &graph_id, input, &actor(), Some(why))
                .map_err(ToolError::invalid_params)?;
            Ok(node_result(&graph_id, &node))
        }
        "update_node" => {
            require_graph_permission(app, source, GraphPermission::Write, name)?;
            let why = require_why(args)?;
            let graph_id = require_nonempty_str(args, "graphId")?;
            let node_id = require_nonempty_str(args, "nodeId")?;
            let title = optional_str(args, "title");
            let description = args
                .get("description")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let set_props = graph_properties(args, "setProperties")?;
            let remove_props = optional_string_list(args, "removeProperties")?.unwrap_or_default();
            let add_rel = graph_relations(args, "addRelations")?;
            let remove_rel = graph_relations(args, "removeRelations")?;
            let add_att = graph_attachments(args, "addAttachments")?;
            let remove_att = graph_attachments(args, "removeAttachments")?;
            let node = crate::graphs::mutate_node(
                app,
                &graph_id,
                &node_id,
                &actor(),
                Some(why),
                None,
                |n| {
                    if let Some(title) = title {
                        n.title = title;
                    }
                    if let Some(description) = description {
                        n.description = description;
                    }
                    n.properties.retain(|(k, _)| !remove_props.contains(k));
                    for (k, v) in set_props {
                        match n.properties.iter_mut().find(|(key, _)| *key == k) {
                            Some(entry) => entry.1 = v,
                            None => n.properties.push((k, v)),
                        }
                    }
                    n.relations.retain(|r| !remove_rel.contains(r));
                    for r in add_rel {
                        if !n.relations.contains(&r) {
                            n.relations.push(r);
                        }
                    }
                    n.attachments.retain(|a| !remove_att.contains(a));
                    for a in add_att {
                        if !n.attachments.contains(&a) {
                            n.attachments.push(a);
                        }
                    }
                },
            )
            .map_err(ToolError::invalid_params)?;
            Ok(node_result(&graph_id, &node))
        }
        "set_node_state" => {
            let state = parse_node_state(&require_nonempty_str(args, "state")?)?;
            let need = if state == NodeState::Proposed {
                GraphPermission::Write
            } else {
                GraphPermission::Manage
            };
            let action = format!("set_node_state to {}", state.as_str());
            require_graph_permission(app, source, need, &action)?;
            let why = require_why(args)?;
            let graph_id = require_nonempty_str(args, "graphId")?;
            let node_id = require_nonempty_str(args, "nodeId")?;
            let node =
                crate::graphs::set_node_state(app, &graph_id, &node_id, state, &actor(), Some(why))
                    .map_err(ToolError::invalid_params)?;
            Ok(node_result(&graph_id, &node))
        }
        "send_request" => {
            require_graph_permission(app, source, GraphPermission::Write, name)?;
            let graph_id = require_nonempty_str(args, "graphId")?;
            let node_id = require_nonempty_str(args, "nodeId")?;
            let kind_str = require_nonempty_str(args, "kind")?;
            let kind: GraphRequestKind = serde_json::from_value(json!(kind_str)).map_err(|_| {
                ToolError::invalid_params(format!(
                    "Unknown kind '{kind_str}': use accept-done or decision"
                ))
            })?;
            let title = require_nonempty_str(args, "title")?;
            let request = crate::graphs::create_request(
                app,
                &graph_id,
                &node_id,
                kind,
                title,
                optional_str(args, "body"),
                optional_string_list(args, "evidence")?.unwrap_or_default(),
                optional_string_list(args, "options")?.unwrap_or_default(),
                optional_str(args, "blocker"),
                &actor(),
            )
            .map_err(ToolError::invalid_params)?;
            serde_json::to_value(request).map_err(|e| ToolError::internal(e.to_string()))
        }
        "set_serves" => {
            if source == crate::graphs::permissions::ANON_SOURCE {
                return Err(ToolError::invalid_params(
                    "set_serves only works from a Splitkick session",
                ));
            }
            let edit = serves_edit(args)?;
            // Another session: only a manager, and the change goes into the
            // graph change log with its reason (#88).
            let other = optional_str(args, "sessionId").filter(|id| id != source);
            let reason = match &other {
                Some(_) => {
                    require_graph_permission(
                        app,
                        source,
                        GraphPermission::Manage,
                        "set_serves for another session",
                    )?;
                    Some(optional_str(args, "reason").ok_or_else(|| {
                        ToolError::invalid_params(
                            "'reason' is required when you change another session's serves: say in one sentence why. It goes into the graph change log.",
                        )
                    })?)
                }
                None => None,
            };
            // Removing needs no valid ref: a stale ref must stay removable.
            match &edit {
                ServesEdit::Replace(list) => validate_serves(app, list)?,
                ServesEdit::Change { add, .. } => validate_serves(app, add)?,
            }
            let session_id = other.unwrap_or_else(|| source.to_string());
            let (before, after) = crate::graphs::edit_session_serves(app, &session_id, &edit)
                .map_err(ToolError::invalid_params)?;
            if let Some(reason) = reason {
                record_serves_change(app, &actor(), &session_id, &before, &after, &reason)?;
            }
            Ok(json!({
                "sessionId": session_id,
                "serves": after,
                "refs": describe_serves(app, &after),
            }))
        }
        "list_requests" => {
            require_graph_permission(app, source, GraphPermission::Read, name)?;
            let graph_id = require_nonempty_str(args, "graphId")?;
            crate::graphs::store::graph_path(app, &graph_id).map_err(ToolError::invalid_params)?;
            let status = optional_str(args, "status").unwrap_or_else(|| "all".to_string());
            let keep_status: fn(GraphRequestStatus) -> bool = match status.as_str() {
                "all" => |_| true,
                "open" => |s| s == GraphRequestStatus::Open,
                "answered" => |s| s != GraphRequestStatus::Open,
                other => {
                    return Err(ToolError::invalid_params(format!(
                        "Unknown status '{other}': use open, answered or all"
                    )))
                }
            };
            let mine = args.get("mine").and_then(|v| v.as_bool()).unwrap_or(false);
            let node_id = optional_str(args, "nodeId");
            let titles = node_titles(app, &graph_id);
            let requests: Vec<Value> =
                crate::graphs::list_graph_requests(app.clone(), Some(graph_id.clone()))
                    .await
                    .map_err(ToolError::internal)?
                    .into_iter()
                    .filter(|r| keep_status(r.status))
                    .filter(|r| !mine || r.from_session_id.as_deref() == Some(source))
                    .filter(|r| node_id.as_ref().is_none_or(|n| *n == r.node_id))
                    .map(|r| compact_request(&r, &titles))
                    .collect();
            Ok(json!({ "requests": requests }))
        }
        "list_changes" => {
            require_graph_permission(app, source, GraphPermission::Read, name)?;
            let graph_id = require_nonempty_str(args, "graphId")?;
            crate::graphs::store::graph_path(app, &graph_id).map_err(ToolError::invalid_params)?;
            let node_id = optional_str(args, "nodeId");
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(30)
                .clamp(1, 200) as usize;
            let since = args.get("since").and_then(|v| v.as_u64()).unwrap_or(0);
            let with_snapshots = args
                .get("withSnapshots")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            // Read-only: list_changes computes `seen` but never writes it.
            let all = crate::graphs::changes::list_changes(app, &graph_id)
                .map_err(ToolError::internal)?;
            let reverts_by_user: std::collections::HashSet<&str> = all
                .iter()
                .filter(|c| c.actor.is_user())
                .map(|c| c.id.as_str())
                .collect();
            let mut matching = all
                .iter()
                .filter(|c| c.at >= since)
                .filter(|c| node_id.is_none() || c.node_id == node_id);
            let out: Vec<Value> = matching
                .by_ref()
                .take(limit)
                .map(|c| compact_change(c, &reverts_by_user, with_snapshots))
                .collect();
            let truncated = matching.next().is_some();
            Ok(json!({ "changes": out, "truncated": truncated }))
        }
        "create_graph" => {
            require_graph_permission(app, source, GraphPermission::Manage, name)?;
            let why = require_why(args)?;
            let title = require_nonempty_str(args, "title")?;
            let graph_type = require_nonempty_str(args, "graphType")?;
            let path = new_graph_path(app, args, &title)?;
            let summary = crate::graphs::create_graph(
                app.clone(),
                title.clone(),
                graph_type.clone(),
                path.to_string_lossy().to_string(),
            )
            .await
            .map_err(ToolError::invalid_params)?;
            crate::graphs::changes::append_change(
                app,
                &crate::graphs::changes::new_change(
                    &summary.id,
                    None,
                    &actor(),
                    "graph.create",
                    format!(
                        "Created graph \"{}\" ({})",
                        summary.title, summary.graph_type
                    ),
                    Some(why),
                    None,
                    None,
                ),
            )
            .map_err(ToolError::internal)?;
            // create_graph emitted before the change existed: refresh unseen counts.
            crate::graphs::emit_graphs_changed(app, false);
            Ok(json!({
                "id": summary.id,
                "title": summary.title,
                "type": summary.graph_type,
                "path": summary.path,
                "locationKind": summary.location_kind,
                "projectName": summary.project_name,
                "hint": format!(
                    "Add nodes with create_node (graphId {}). Node refs are {}#<nodeId>.",
                    summary.id, summary.id
                ),
            }))
        }
        other => Err(ToolError::invalid_params(format!("Unknown tool: {other}"))),
    }
}

/// Node id → title of a graph; empty when the file cannot be read.
fn node_titles(app: &AppHandle, graph_id: &str) -> HashMap<String, String> {
    crate::graphs::store::load_graph(app, graph_id)
        .map(|g| {
            g.nodes
                .iter()
                .map(|n| (n.id.clone(), n.title.clone()))
                .collect()
        })
        .unwrap_or_default()
}

/// A request for `list_requests`: empty body/options/blocker are left out.
fn compact_request(r: &GraphRequest, titles: &HashMap<String, String>) -> Value {
    let mut o = serde_json::Map::new();
    o.insert("id".into(), json!(r.id));
    o.insert(
        "nodeRef".into(),
        json!(format!("{}#{}", r.graph_id, r.node_id)),
    );
    o.insert("nodeTitle".into(), json!(titles.get(&r.node_id)));
    o.insert("kind".into(), json!(r.kind));
    o.insert("title".into(), json!(r.title));
    o.insert("status".into(), json!(r.status));
    o.insert("answer".into(), json!(r.answer));
    o.insert("answeredAt".into(), json!(r.answered_at));
    o.insert("createdAt".into(), json!(r.created_at));
    o.insert("from".into(), json!(r.from_session_name));
    if !r.body.is_empty() {
        o.insert("body".into(), json!(r.body));
    }
    if !r.options.is_empty() {
        o.insert("options".into(), json!(r.options));
    }
    if let Some(blocker) = &r.blocker {
        o.insert("blocker".into(), json!(blocker));
    }
    Value::Object(o)
}

/// A change for `list_changes`, without the node snapshots unless asked.
fn compact_change(
    c: &GraphChange,
    reverts_by_user: &std::collections::HashSet<&str>,
    with_snapshots: bool,
) -> Value {
    let mut o = serde_json::Map::new();
    o.insert("id".into(), json!(c.id));
    if let Some(node_id) = &c.node_id {
        o.insert("nodeRef".into(), json!(format!("{}#{node_id}", c.graph_id)));
    }
    o.insert("at".into(), json!(c.at));
    match &c.actor {
        GraphActor::User => {
            o.insert("actor".into(), json!("you"));
        }
        GraphActor::Session {
            session_name,
            role_id,
            ..
        } => {
            o.insert("actor".into(), json!(session_name));
            if let Some(role_id) = role_id {
                o.insert("roleId".into(), json!(role_id));
            }
        }
    }
    o.insert("action".into(), json!(c.action));
    o.insert("summary".into(), json!(c.summary));
    if let Some(why) = &c.why {
        o.insert("why".into(), json!(why));
    }
    if let Some(serves) = &c.serves {
        o.insert("serves".into(), json!(serves));
    }
    if let Some(reverted_by) = &c.reverted_by {
        o.insert("revertedBy".into(), json!(reverted_by));
        if reverts_by_user.contains(reverted_by.as_str()) {
            o.insert("revertedByUser".into(), json!(true));
        }
    }
    if with_snapshots {
        o.insert("before".into(), json!(c.before));
        o.insert("after".into(), json!(c.after));
    }
    Value::Object(o)
}

/// `Release 1.2` → `release-1-2`; same rule as the UI's `slugify` (graph-utils.ts).
fn graph_slug(title: &str) -> String {
    let mut slug = String::new();
    for c in title.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            slug.push(c);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_matches('-');
    if slug.is_empty() {
        "graph".to_string()
    } else {
        slug.to_string()
    }
}

/// Where `create_graph` writes: `path` (absolute, `~/` expanded) or a path
/// inside the project's repo. Exactly one of `path` and `projectId`.
fn new_graph_path(
    app: &AppHandle,
    args: &Value,
    title: &str,
) -> Result<std::path::PathBuf, ToolError> {
    let path = optional_str(args, "path");
    let project_id = optional_str(args, "projectId");
    let relative = optional_str(args, "relativePath");
    match (path, project_id) {
        (Some(_), Some(_)) | (None, None) => Err(ToolError::invalid_params(
            "Give either 'path' (absolute .yml file) or 'projectId' (file inside that project's repo), not both and not neither",
        )),
        (Some(path), None) => {
            if relative.is_some() {
                return Err(ToolError::invalid_params(
                    "'relativePath' only works with 'projectId'",
                ));
            }
            Ok(crate::projects::expand_home(&path))
        }
        (None, Some(project_id)) => {
            let data = crate::projects::storage::load_projects_data(app)
                .map_err(|e| ToolError::internal(format!("load_projects_data: {e}")))?;
            let project = data.find_project(&project_id).ok_or_else(|| {
                ToolError::invalid_params(format!("Unknown projectId: {project_id}"))
            })?;
            if project.is_folder || project.path.trim().is_empty() {
                return Err(ToolError::invalid_params(format!(
                    "Project \"{}\" is a folder, not a repo: pass an absolute 'path' instead",
                    project.name
                )));
            }
            let relative =
                relative.unwrap_or_else(|| format!(".splitkick/graphs/{}.yml", graph_slug(title)));
            let rel = std::path::Path::new(&relative);
            if rel.is_absolute()
                || rel.has_root()
                || rel
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                return Err(ToolError::invalid_params(format!(
                    "'relativePath' must stay inside the repo (no leading /, no ..): {relative}"
                )));
            }
            // Rebuilt from components: native separators, no `a\b/c` mix on Windows.
            let rel: std::path::PathBuf = rel.components().collect();
            Ok(std::path::Path::new(&project.path).join(rel))
        }
    }
}

/// What `open_in_browser` shows: a web URL, or an existing local file. The
/// frontend turns a file path into a `file://` URL.
#[derive(Debug, PartialEq)]
enum BrowserTarget {
    Url(String),
    File(std::path::PathBuf),
}

/// Resolve the `url` argument of `open_in_browser`. http(s) URLs pass as
/// they are. `file://` URLs, absolute paths and worktree-relative paths must
/// name an existing file. Other schemes (`javascript:`, `data:`) are refused.
fn resolve_browser_target(raw: &str, worktree_path: &str) -> Result<BrowserTarget, ToolError> {
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Ok(BrowserTarget::Url(raw.to_string()));
    }

    let path = if lower.starts_with("file://") {
        let rest = &raw["file://".len()..];
        let rest = rest.strip_prefix("localhost").unwrap_or(rest);
        let rest = rest.split(['?', '#']).next().unwrap_or(rest);
        let decoded = percent_decode_path(rest)
            .ok_or_else(|| ToolError::invalid_params(format!("Invalid file URL: {raw}")))?;
        // file:///C:/site/index.html names the Windows path C:/site/index.html.
        let is_drive = decoded.len() > 2
            && decoded.starts_with('/')
            && decoded.as_bytes()[1].is_ascii_alphabetic()
            && decoded.as_bytes()[2] == b':';
        if is_drive {
            decoded[1..].to_string()
        } else {
            decoded
        }
    } else if has_url_scheme(raw) {
        return Err(ToolError::invalid_params(format!(
            "Only http(s) URLs, file:// URLs and file paths can open in the browser: {raw}"
        )));
    } else {
        raw.to_string()
    };

    let path = std::path::PathBuf::from(path);
    let path = if path.is_absolute() {
        path
    } else {
        std::path::Path::new(worktree_path).join(path)
    };
    // On Windows `canonicalize` returns a verbatim `\\?\C:\...` path, which the
    // frontend's file URL builder would read as a share on host `?`.
    let path = path
        .canonicalize()
        .map(crate::projects::git::strip_windows_verbatim_prefix)
        .map_err(|_| ToolError::invalid_params(format!("File not found: {}", path.display())))?;
    if !path.is_file() {
        return Err(ToolError::invalid_params(format!(
            "Not a file: {}",
            path.display()
        )));
    }
    Ok(BrowserTarget::File(path))
}

/// A URL scheme has two or more characters, so `C:\site` is a path, not one.
fn has_url_scheme(value: &str) -> bool {
    value.split_once(':').is_some_and(|(scheme, _)| {
        scheme.len() > 1
            && scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            && scheme
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    })
}

/// Decode `%XX` escapes in a `file://` URL path. None for malformed escapes
/// or bytes that are not UTF-8.
fn percent_decode_path(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = value.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Parse the `status` argument of `set_session_status` as a tri-state:
/// a valid manual status, or `None` to clear the override.
///
/// The accepted values come from `chat::MANUAL_SESSION_STATUSES`, so this stays in
/// step with the core validator instead of repeating the list.
fn parse_status_override_arg(args: &Value) -> Result<Option<String>, ToolError> {
    let expected = crate::chat::MANUAL_SESSION_STATUSES.join(", ");
    match args.get("status") {
        None => Err(ToolError::invalid_params(format!(
            "missing 'status'. Expected one of: {expected}, or null to clear."
        ))),
        Some(Value::Null) => Ok(None),
        Some(value) => {
            let status = value
                .as_str()
                .ok_or_else(|| {
                    ToolError::invalid_params("'status' must be a string or null".to_string())
                })?
                .trim()
                .to_string();
            if !crate::chat::MANUAL_SESSION_STATUSES.contains(&status.as_str()) {
                return Err(ToolError::invalid_params(format!(
                    "Invalid status '{status}'. Expected one of: {expected}, or null to clear."
                )));
            }
            Ok(Some(status))
        }
    }
}

fn parse_label_arg(args: &Value) -> Result<LabelData, ToolError> {
    let label = args
        .get("label")
        .ok_or_else(|| ToolError::invalid_params("missing 'label'"))?;
    let name = label
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .trim()
        .to_string();
    if name.is_empty() {
        return Err(ToolError::invalid_params(
            "label.name must be a non-empty string",
        ));
    }
    let color = label
        .get("color")
        .and_then(|v| v.as_str())
        .unwrap_or(DEFAULT_LABEL_COLOR)
        .trim()
        .to_string();
    validate_label_color(&color, "label.color")?;
    let pinned = label
        .get("pinned")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    Ok(LabelData {
        name,
        color,
        pinned,
    })
}

/// The `label` argument of `set_session_label`. Without a colour, a label
/// name already in use (case-insensitive, on any session or worktree) keeps
/// its spelling and colour, as the label picker does (`resolveLabelData`);
/// a new name gets the default colour.
fn parse_session_label_arg(app: &AppHandle, args: &Value) -> Result<LabelData, ToolError> {
    let label = args
        .get("label")
        .filter(|v| v.is_object())
        .ok_or_else(|| ToolError::invalid_params("'label' must be an object {name, color?}"))?;
    let name = label
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .trim()
        .to_string();
    if name.is_empty() {
        return Err(ToolError::invalid_params(
            "label.name must be a non-empty string",
        ));
    }
    if let Some(color) = label.get("color").and_then(|v| v.as_str()) {
        let color = color.trim().to_string();
        validate_label_color(&color, "label.color")?;
        return Ok(LabelData {
            name,
            color,
            pinned: false,
        });
    }
    Ok(known_label(app, &name).unwrap_or(LabelData {
        name,
        color: DEFAULT_LABEL_COLOR.to_string(),
        pinned: false,
    }))
}

/// An existing label with this name: session labels first, then worktree labels.
fn known_label(app: &AppHandle, name: &str) -> Option<LabelData> {
    let session_ids = crate::chat::storage::list_all_session_ids(app).unwrap_or_default();
    let from_sessions = session_ids.iter().find_map(|id| {
        let (session, _) = crate::chat::storage::load_session_summary(app, id).ok()??;
        session
            .label
            .filter(|label| labels_match(&label.name, name))
    });
    let label = from_sessions.or_else(|| {
        let data = crate::projects::storage::load_projects_data(app).ok()?;
        data.worktrees
            .into_iter()
            .flat_map(|worktree| worktree.labels)
            .find(|label| labels_match(&label.name, name))
    })?;
    Some(LabelData {
        pinned: false,
        ..label
    })
}

fn parse_labels_arg(args: &Value) -> Result<Vec<LabelData>, ToolError> {
    let labels = args
        .get("labels")
        .ok_or_else(|| ToolError::invalid_params("missing 'labels'"))?
        .as_array()
        .ok_or_else(|| ToolError::invalid_params("'labels' must be an array"))?;

    let mut parsed = Vec::with_capacity(labels.len());
    for (index, label) in labels.iter().enumerate() {
        let name = label
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .trim()
            .to_string();
        if name.is_empty() {
            return Err(ToolError::invalid_params(format!(
                "labels[{index}].name must be a non-empty string"
            )));
        }
        let color = label
            .get("color")
            .and_then(|v| v.as_str())
            .ok_or_else(|| ToolError::invalid_params(format!("missing labels[{index}].color")))?
            .trim()
            .to_string();
        validate_label_color(&color, &format!("labels[{index}].color"))?;
        let pinned = label
            .get("pinned")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        parsed.push(LabelData {
            name,
            color,
            pinned,
        });
    }
    normalize_mcp_labels(parsed)
}

fn normalize_mcp_labels(mut labels: Vec<LabelData>) -> Result<Vec<LabelData>, ToolError> {
    for label in labels.iter_mut() {
        label.name = label.name.trim().to_string();
        label.color = label.color.trim().to_string();
        if label.name.is_empty() {
            return Err(ToolError::invalid_params(
                "label.name must be a non-empty string",
            ));
        }
        validate_label_color(&label.color, "label.color")?;
    }
    crate::projects::types::dedupe_labels_by_name(&mut labels);
    Ok(labels)
}

fn add_or_update_label(mut labels: Vec<LabelData>, label: LabelData) -> Vec<LabelData> {
    if let Some(existing) = labels
        .iter_mut()
        .find(|existing| labels_match(&existing.name, &label.name))
    {
        existing.color = label.color;
        return labels;
    }
    labels.push(label);
    labels
}

fn remove_label_by_name(labels: Vec<LabelData>, label_name: &str) -> Vec<LabelData> {
    labels
        .into_iter()
        .filter(|label| !labels_match(&label.name, label_name))
        .collect()
}

fn labels_match(left: &str, right: &str) -> bool {
    left.eq_ignore_ascii_case(right)
}

fn validate_label_color(color: &str, field: &str) -> Result<(), ToolError> {
    let hex = color.strip_prefix('#').ok_or_else(|| {
        ToolError::invalid_params(format!("{field} must be a hex color like #eab308"))
    })?;
    if matches!(hex.len(), 3 | 6) && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err(ToolError::invalid_params(format!(
            "{field} must be a hex color like #eab308"
        )))
    }
}

fn no_current_context_error(source: &str) -> ToolError {
    ToolError::internal(format!(
        "No Splitkick session context present for source '{source}'. \
get_current_context only works for MCP calls made from Splitkick-spawned chat sessions, where \
JEAN_MCP_SESSION is a real Splitkick session id. For manual/global MCP clients, use explicit-id tools \
instead: list_projects -> list_worktrees(projectId) -> list_sessions(worktreeId), then \
get_session_status(sessionId), get_worktree_changes(worktreeId), or get_worktree_diff(worktreeId)."
    ))
}

fn resolve_non_conflicting_worktree_name(
    app: &AppHandle,
    project_id: &str,
    requested_name: &str,
) -> Result<String, ToolError> {
    let data = crate::projects::storage::load_projects_data(app)
        .map_err(|e| ToolError::internal(format!("load_projects_data: {e}")))?;
    let project = data
        .find_project(project_id)
        .ok_or_else(|| ToolError::invalid_params(format!("Unknown projectId: {project_id}")))?;
    let worktrees_dir = crate::projects::storage::get_project_worktrees_dir(
        &project.name,
        project.worktrees_dir.as_deref(),
    )
    .map_err(ToolError::internal)?;
    let folder_name = crate::projects::sanitize_folder_name(requested_name);
    let path_exists = worktrees_dir.join(folder_name).exists();
    let name_exists = data.worktree_name_exists(project_id, requested_name);
    let branch_exists = crate::projects::git::branch_exists(&project.path, requested_name);

    if path_exists || name_exists || branch_exists {
        let resolved = crate::projects::generate_unique_suffix_name(
            requested_name,
            &project.path,
            project_id,
            Some(&data),
        );
        log::info!(
            "Splitkick MCP resolved worktree name conflict: requested={requested_name}, resolved={resolved}, path_exists={path_exists}, name_exists={name_exists}, branch_exists={branch_exists}"
        );
        Ok(resolved)
    } else {
        Ok(requested_name.to_string())
    }
}

/// Validate the mutually-exclusive context inputs for create_worktree.
/// GitHub `issueNumber`/`prNumber`, Linear `linearIssueIdentifier`, and advisory
/// `ghsaId` are mutually exclusive, and `action=start_autoinvestigating` needs one of them.
fn validate_create_worktree_inputs(
    has_issue: bool,
    has_pr: bool,
    has_linear: bool,
    has_advisory: bool,
    action: Option<&str>,
) -> Result<(), ToolError> {
    if has_issue && has_pr {
        return Err(ToolError::invalid_params(
            "Pass either issueNumber or prNumber, not both",
        ));
    }
    if has_linear && (has_issue || has_pr) {
        return Err(ToolError::invalid_params(
            "Pass a GitHub issueNumber/prNumber or a linearIssueIdentifier, not both",
        ));
    }
    if has_advisory && (has_issue || has_pr || has_linear) {
        return Err(ToolError::invalid_params(
            "Pass a GitHub issueNumber/prNumber, linearIssueIdentifier, or ghsaId, not both",
        ));
    }
    if action == Some("start_autoinvestigating")
        && !has_issue
        && !has_pr
        && !has_linear
        && !has_advisory
    {
        return Err(ToolError::invalid_params(
            "action=start_autoinvestigating requires issueNumber, prNumber, linearIssueIdentifier, or ghsaId",
        ));
    }
    Ok(())
}

/// Parse the numeric part of a Linear issue identifier (e.g. "PLA-215" → 215).
/// Linear's `issueByNumber`-style lookup keys off the number; the caller verifies
/// the resolved issue's identifier matches the requested one.
fn parse_linear_issue_number(identifier: &str) -> Option<i64> {
    let digits = identifier.trim().rsplit('-').next()?.trim();
    if digits.is_empty() {
        return None;
    }
    digits.parse::<i64>().ok().filter(|n| *n > 0)
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum InvestigationKind {
    Issue,
    Pr,
    Linear,
    Advisory,
}

#[derive(Debug)]
struct InvestigationSelection {
    backend: String,
    model: String,
    provider: Option<String>,
    effort: Option<String>,
    execution_mode: String,
}

async fn start_autoinvestigating(
    app: &AppHandle,
    pending_worktree: &Value,
    kind: InvestigationKind,
    source: &str,
) -> Result<Value, ToolError> {
    let worktree_id = require_value_str(pending_worktree, "id")?;
    let ready_worktree = wait_for_worktree_ready(app, &worktree_id).await?;
    let worktree_path = require_value_str(&ready_worktree, "path")?;

    let prefs = crate::load_preferences(app.clone())
        .await
        .map_err(ToolError::internal)?;
    let selection = resolve_investigation_selection(app, &prefs, &ready_worktree, kind);
    let prompt = build_investigation_prompt(&prefs, &ready_worktree, kind);
    let parallel_execution_prompt = if prefs.parallel_execution_prompt_enabled {
        Some(
            prefs
                .magic_prompts
                .parallel_execution
                .clone()
                .filter(|p| !p.trim().is_empty())
                .unwrap_or_else(crate::default_parallel_execution_prompt),
        )
    } else {
        None
    };
    let custom_profile_name = selection
        .provider
        .clone()
        .filter(|p| p != "__anthropic__" && selection.backend == "claude");

    let result = start_background_investigation_impl(
        app,
        worktree_id.clone(),
        worktree_path.clone(),
        prompt,
        selection.model.clone(),
        selection.backend.clone(),
        selection.provider.clone(),
        selection.effort.clone(),
        custom_profile_name,
        Some(prefs.chrome_enabled),
        Some(prefs.ai_language.clone()),
        parallel_execution_prompt,
        Some(selection.execution_mode.clone()),
        Some(source.to_string()),
    )
    .await
    .map_err(ToolError::internal)?;
    let session_id = result.session_id;
    crate::chat::session_links::record_started_by(app, &session_id, source, false);

    Ok(json!({
        "worktree": ready_worktree,
        "sessionId": session_id,
        "backend": selection.backend,
        "model": selection.model,
        "status": "investigation_started",
    }))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundInvestigationResult {
    pub session_id: String,
    pub worktree_id: String,
    pub status: String,
}

/// Marker so YOLO fix-after-investigate transforms stay idempotent when both
/// the frontend and this backend path process the same message.
const YOLO_INVESTIGATION_FIX_MARKER: &str = "<yolo_investigation_fix>";

const YOLO_INVESTIGATION_FIX_APPEND: &str = r#"<yolo_investigation_fix>

This investigation is running in YOLO mode. After investigation, fix the issue: implement the necessary code changes in the codebase. Do not stop at proposing a plan. Any earlier instruction to only investigate, only propose, not implement, or not edit code is overridden for this turn.

</yolo_investigation_fix>"#;

/// When execution mode is yolo, strip weak/anti-fix investigation wording and
/// append an unconditional fix-after-investigation directive.
pub(crate) fn apply_yolo_investigation_fix_directive(
    message: &str,
    execution_mode: &str,
) -> String {
    if execution_mode != "yolo" {
        return message.to_string();
    }
    if message.contains(YOLO_INVESTIGATION_FIX_MARKER) {
        return message.to_string();
    }

    let cleaned = strip_investigation_anti_fix_lines(message);
    format!(
        "{}\n\n{}\n",
        cleaned.trim_end(),
        YOLO_INVESTIGATION_FIX_APPEND
    )
}

fn strip_investigation_anti_fix_lines(prompt: &str) -> String {
    let mut out = String::with_capacity(prompt.len());
    let mut prev_blank = false;
    for line in prompt.lines() {
        if should_strip_line_for_yolo_fix(line) {
            continue;
        }
        let is_blank = line.trim().is_empty();
        if is_blank && prev_blank {
            continue;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(line);
        prev_blank = is_blank;
    }
    out
}

fn should_strip_line_for_yolo_fix(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }

    let body = trimmed
        .trim_start_matches(|c: char| c.is_ascii_digit())
        .trim_start_matches('.')
        .trim_start()
        .trim_start_matches(['-', '*'])
        .trim_start();

    let lower = body.to_ascii_lowercase();

    if lower.starts_with("if you are in yolo mode") {
        return true;
    }
    if lower.contains("do not implement") || lower.contains("don't implement") {
        return true;
    }
    if lower.contains("do not apply the fix")
        || lower.contains("do not apply fixes")
        || lower.contains("don't apply the fix")
        || lower.contains("don't apply fixes")
    {
        return true;
    }
    if lower.contains("do not make any changes") || lower.contains("do not make changes") {
        return true;
    }
    if (lower.contains("do not edit") || lower.contains("do not write"))
        && (lower.contains("code") || lower.contains("file"))
    {
        return true;
    }
    if lower.contains("only investigate") && !lower.contains("fix") {
        return true;
    }
    if lower.contains("only propose")
        || lower.contains("propose only")
        || lower.contains("research only")
        || lower.contains("investigation only")
    {
        return true;
    }
    if lower.contains("do not stop at proposing") && lower.contains("yolo") {
        return true;
    }

    false
}

#[allow(clippy::too_many_arguments)]
fn build_background_investigation_queue_message(
    message: String,
    model: String,
    backend: String,
    provider: Option<String>,
    effort_level: Option<String>,
    execution_mode: String,
    custom_profile_name: Option<String>,
    chrome_enabled: Option<bool>,
    ai_language: Option<String>,
    parallel_execution_prompt: Option<String>,
) -> Value {
    json!({
        "id": uuid::Uuid::new_v4().to_string(),
        "message": message,
        "pendingImages": [],
        "pendingFiles": [],
        "pendingSkills": [],
        "pendingTextFiles": [],
        "model": model,
        "provider": provider,
        "executionMode": execution_mode,
        "thinkingLevel": "think",
        "effortLevel": effort_level,
        "backend": backend,
        "allowAllTools": true,
        "customProfileName": custom_profile_name,
        "chromeEnabled": chrome_enabled,
        "aiLanguage": ai_language,
        "parallelExecutionPrompt": parallel_execution_prompt,
        "queuedAt": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn start_background_investigation_impl(
    app: &AppHandle,
    worktree_id: String,
    worktree_path: String,
    message: String,
    model: String,
    backend: String,
    provider: Option<String>,
    effort_level: Option<String>,
    custom_profile_name: Option<String>,
    chrome_enabled: Option<bool>,
    ai_language: Option<String>,
    parallel_execution_prompt: Option<String>,
    execution_mode: Option<String>,
    source: Option<String>,
) -> Result<BackgroundInvestigationResult, String> {
    let sessions = crate::chat::get_sessions(
        app.clone(),
        worktree_id.clone(),
        worktree_path.clone(),
        None,
        Some(false),
    )
    .await?;
    // Prefer the active/first session; create one if the worktree has none yet
    // (e.g. programmatically empty index before the UI opens a tab).
    let session_id = match sessions
        .active_session_id
        .clone()
        .or_else(|| sessions.sessions.first().map(|session| session.id.clone()))
    {
        Some(id) => id,
        None => {
            let created = crate::chat::create_session(
                app.clone(),
                worktree_id.clone(),
                worktree_path.clone(),
                None,
                Some(backend.clone()),
                None,
                None,
                None,
                None,
                None,
                None,
            )
            .await
            .map_err(|err| {
                format!(
                    "Background investigation: failed to create session for worktree {worktree_id}: {err}"
                )
            })?;
            created.id
        }
    };

    crate::chat::set_session_model(
        app.clone(),
        worktree_id.clone(),
        worktree_path.clone(),
        session_id.clone(),
        model.clone(),
    )
    .await?;
    crate::chat::set_session_backend(
        app.clone(),
        worktree_id.clone(),
        worktree_path.clone(),
        session_id.clone(),
        backend.clone(),
    )
    .await?;
    crate::chat::set_session_provider(
        app.clone(),
        worktree_id.clone(),
        worktree_path.clone(),
        session_id.clone(),
        provider.clone(),
    )
    .await?;

    let source = source.unwrap_or_else(|| "ui".to_string());
    let execution_mode = execution_mode
        .filter(|mode| matches!(mode.as_str(), "plan" | "yolo"))
        .unwrap_or_else(|| "plan".to_string());
    // Detect yolo and append an unconditional fix-after-investigation directive
    // (also strips weak "if yolo" / anti-fix lines). Idempotent if the UI
    // already applied the same transform.
    let message = apply_yolo_investigation_fix_directive(&message, &execution_mode);
    let queued_message = build_background_investigation_queue_message(
        message,
        model,
        backend,
        provider,
        effort_level,
        execution_mode,
        custom_profile_name,
        chrome_enabled,
        ai_language,
        parallel_execution_prompt,
    );

    // Persist before returning so a transient send race or app reload cannot
    // leave the newly-created session without its investigation prompt. The
    // backend queue drain starts immediately and requeues lost send races.
    // set_session_* above goes through with_sessions_mut, which materializes
    // session metadata so enqueue_message's with_existing_metadata_mut succeeds
    // even for brand-new default "Session 1" index entries.
    crate::chat::enqueue_message(
        app.clone(),
        worktree_id.clone(),
        worktree_path,
        session_id.clone(),
        queued_message,
        // Agent-built: no remote sender.
        None,
    )
    .await?;
    log::info!("Background investigation prompt queued (source={source}) session={session_id}");

    Ok(BackgroundInvestigationResult {
        session_id,
        worktree_id,
        status: "investigation_started".to_string(),
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn start_background_investigation(
    app: AppHandle,
    worktree_id: String,
    worktree_path: String,
    message: String,
    model: String,
    backend: String,
    provider: Option<String>,
    effort_level: Option<String>,
    custom_profile_name: Option<String>,
    chrome_enabled: Option<bool>,
    ai_language: Option<String>,
    parallel_execution_prompt: Option<String>,
    execution_mode: Option<String>,
) -> Result<BackgroundInvestigationResult, String> {
    start_background_investigation_impl(
        &app,
        worktree_id,
        worktree_path,
        message,
        model,
        backend,
        provider,
        effort_level,
        custom_profile_name,
        chrome_enabled,
        ai_language,
        parallel_execution_prompt,
        execution_mode,
        Some("ui".to_string()),
    )
    .await
}

async fn wait_for_worktree_ready(app: &AppHandle, worktree_id: &str) -> Result<Value, ToolError> {
    poll_saved_worktree(app, worktree_id, Duration::from_secs(15))
        .await
        .map_err(|err| {
            ToolError::internal(format!(
                "Timed out waiting for worktree {worktree_id} to be ready after 15s. Creation likely failed before persistence; check worktree:path_exists/worktree:branch_exists events or use a different customName. Last error: {err}"
            ))
        })
}

/// `create_worktree` returns a pending record and saves it from a background
/// thread after `git worktree add`. Polls until the saved record exists;
/// returns the last lookup error after `timeout`.
pub(crate) async fn poll_saved_worktree(
    app: &AppHandle,
    worktree_id: &str,
    timeout: Duration,
) -> Result<Value, String> {
    let started = Instant::now();
    loop {
        match dispatch_command(app, "get_worktree", json!({ "worktreeId": worktree_id })).await {
            Ok(worktree) => return Ok(worktree),
            Err(err) if started.elapsed() < timeout => {
                if started.elapsed().as_millis() % 1000 < 500 {
                    log::debug!("Splitkick MCP waiting for worktree {worktree_id}: {err}");
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
            Err(err) => return Err(err),
        }
    }
}

/// Plain MCP `create_worktree`: hand back the saved worktree, so the id
/// works for `create_session` at once (#137). A slow creation (large
/// checkout) returns the pending record with `ready: false` instead of
/// failing — the worktree still appears when git is done.
async fn finish_mcp_create_worktree(
    app: &AppHandle,
    mut pending: Value,
) -> Result<Value, ToolError> {
    let Some(id) = pending
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_string)
    else {
        return Ok(pending);
    };
    match poll_saved_worktree(app, &id, MCP_CREATE_WORKTREE_WAIT).await {
        Ok(saved) => Ok(saved),
        Err(err) => {
            log::warn!("Splitkick MCP create_worktree: worktree {id} not saved yet: {err}");
            pending["ready"] = json!(false);
            pending["note"] = json!(format!(
                "The worktree is still being created (or creation failed). Call get_worktree with id {id} until it succeeds before create_session. Do not import_worktree its path."
            ));
            Ok(pending)
        }
    }
}

const MCP_CREATE_WORKTREE_WAIT: Duration = Duration::from_secs(90);

fn resolve_investigation_selection(
    app: &AppHandle,
    prefs: &crate::AppPreferences,
    worktree: &Value,
    kind: InvestigationKind,
) -> InvestigationSelection {
    let model = match kind {
        InvestigationKind::Issue => prefs.magic_prompt_models.investigate_issue_model.clone(),
        InvestigationKind::Pr => prefs.magic_prompt_models.investigate_pr_model.clone(),
        InvestigationKind::Linear => prefs
            .magic_prompt_models
            .investigate_linear_issue_model
            .clone(),
        InvestigationKind::Advisory => prefs.magic_prompt_models.investigate_advisory_model.clone(),
    };
    let magic_backend = match kind {
        InvestigationKind::Issue => prefs
            .magic_prompt_backends
            .investigate_issue_backend
            .as_deref(),
        InvestigationKind::Pr => prefs
            .magic_prompt_backends
            .investigate_pr_backend
            .as_deref(),
        InvestigationKind::Linear => prefs
            .magic_prompt_backends
            .investigate_linear_issue_backend
            .as_deref(),
        InvestigationKind::Advisory => prefs
            .magic_prompt_backends
            .investigate_advisory_backend
            .as_deref(),
    };
    let provider = match kind {
        InvestigationKind::Issue => prefs
            .magic_prompt_providers
            .investigate_issue_provider
            .clone()
            .or_else(|| prefs.default_provider.clone()),
        InvestigationKind::Pr => prefs
            .magic_prompt_providers
            .investigate_pr_provider
            .clone()
            .or_else(|| prefs.default_provider.clone()),
        InvestigationKind::Linear => prefs
            .magic_prompt_providers
            .investigate_linear_issue_provider
            .clone()
            .or_else(|| prefs.default_provider.clone()),
        InvestigationKind::Advisory => prefs
            .magic_prompt_providers
            .investigate_advisory_provider
            .clone()
            .or_else(|| prefs.default_provider.clone()),
    };
    let effort = match kind {
        InvestigationKind::Issue => prefs.magic_prompt_efforts.investigate_issue_effort.clone(),
        InvestigationKind::Pr => prefs.magic_prompt_efforts.investigate_pr_effort.clone(),
        InvestigationKind::Linear => prefs
            .magic_prompt_efforts
            .investigate_linear_issue_effort
            .clone(),
        InvestigationKind::Advisory => prefs
            .magic_prompt_efforts
            .investigate_advisory_effort
            .clone(),
    }
    .or_else(|| Some(prefs.default_codex_reasoning_effort.clone()));
    let execution_mode = match kind {
        InvestigationKind::Issue => prefs.magic_prompt_modes.investigate_issue_mode.clone(),
        InvestigationKind::Pr => prefs.magic_prompt_modes.investigate_pr_mode.clone(),
        InvestigationKind::Linear => prefs
            .magic_prompt_modes
            .investigate_linear_issue_mode
            .clone(),
        InvestigationKind::Advisory => prefs.magic_prompt_modes.investigate_advisory_mode.clone(),
    };

    let worktree_id = worktree.get("id").and_then(|v| v.as_str());
    let default_backend = project_default_backend(app, worktree_id).unwrap_or_else(|| {
        if !prefs.default_backend.trim().is_empty() {
            prefs.default_backend.clone()
        } else {
            infer_backend_from_model(&model).to_string()
        }
    });
    let backend = magic_backend
        .filter(|b| !b.trim().is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or(default_backend);

    InvestigationSelection {
        backend,
        model,
        provider,
        effort,
        execution_mode,
    }
}

pub(crate) fn build_investigation_prompt(
    prefs: &crate::AppPreferences,
    worktree: &Value,
    kind: InvestigationKind,
) -> String {
    match kind {
        InvestigationKind::Issue => {
            let number = worktree
                .get("issue_number")
                .or_else(|| worktree.get("issueNumber"))
                .and_then(|v| v.as_u64())
                .map(|n| format!("#{n}"))
                .unwrap_or_else(|| "the loaded issue".to_string());
            let template = prefs
                .magic_prompts
                .investigate_issue
                .clone()
                .filter(|p| !p.trim().is_empty())
                .unwrap_or_else(crate::default_investigate_issue_prompt);
            template
                .replace("{issueWord}", "issue")
                .replace("{issueRefs}", &number)
        }
        InvestigationKind::Pr => {
            let number = worktree
                .get("pr_number")
                .or_else(|| worktree.get("prNumber"))
                .and_then(|v| v.as_u64())
                .map(|n| format!("#{n}"))
                .unwrap_or_else(|| "the loaded PR".to_string());
            let template = prefs
                .magic_prompts
                .investigate_pr
                .clone()
                .filter(|p| !p.trim().is_empty())
                .unwrap_or_else(crate::default_investigate_pr_prompt);
            template
                .replace("{prWord}", "PR")
                .replace("{prRefs}", &number)
        }
        InvestigationKind::Linear => {
            let identifier = worktree
                .get("linear_issue_identifier")
                .or_else(|| worktree.get("linearIssueIdentifier"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| "the loaded Linear issue".to_string());
            let template = prefs
                .magic_prompts
                .investigate_linear_issue
                .clone()
                .filter(|p| !p.trim().is_empty())
                .unwrap_or_else(crate::default_investigate_linear_issue_prompt);
            // The full Linear issue context is loaded into the session via the
            // context file written during worktree creation, so {linearContext}
            // is cleared here to avoid a dangling placeholder (mirrors how the
            // GitHub MCP path references only the issue/PR number).
            template
                .replace("{linearWord}", "issue")
                .replace("{linearRefs}", &identifier)
                .replace("{linearContext}", "")
        }
        InvestigationKind::Advisory => {
            let ghsa_id = worktree
                .get("advisory_ghsa_id")
                .or_else(|| worktree.get("advisoryGhsaId"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| "the loaded security advisory".to_string());
            let template = prefs
                .magic_prompts
                .investigate_advisory
                .clone()
                .filter(|p| !p.trim().is_empty())
                .unwrap_or_else(crate::default_investigate_advisory_prompt);
            // Full advisory context is written to a session context file during
            // worktree creation, so the prompt only needs the GHSA id reference.
            template
                .replace("{advisoryWord}", "advisory")
                .replace("{advisoryRefs}", &ghsa_id)
        }
    }
}

fn project_default_backend(app: &AppHandle, worktree_id: Option<&str>) -> Option<String> {
    let worktree_id = worktree_id?;
    let data = crate::projects::storage::load_projects_data(app).ok()?;
    let worktree = data.find_worktree(worktree_id)?;
    let project = data.find_project(&worktree.project_id)?;
    project.default_backend.clone()
}

fn infer_backend_from_model(model: &str) -> &'static str {
    if crate::is_cursor_model(model) {
        "cursor"
    } else if crate::is_pi_model(model) {
        "pi"
    } else if crate::is_opencode_model(model) {
        "opencode"
    } else if model.starts_with("commandcode/") {
        "commandcode"
    } else if crate::is_grok_model(model) {
        "grok"
    } else if crate::is_kimi_model(model) {
        "kimi"
    } else if crate::is_antigravity_model(model) {
        "antigravity"
    } else if crate::is_codex_model(model) {
        "codex"
    } else {
        "claude"
    }
}

fn normalize_backend_name(backend: &str) -> Result<String, ToolError> {
    let normalized = backend.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "claude" | "codex" | "cursor" | "opencode" | "pi" | "commandcode" | "grok" | "kimi"
        | "antigravity" => Ok(normalized),
        other => Err(ToolError::invalid_params(format!(
            "backend must be one of claude, codex, cursor, opencode, pi, commandcode, grok, kimi, antigravity (got '{other}')"
        ))),
    }
}

async fn get_usage_snapshots(app: &AppHandle, backend_filter: &str) -> Result<Value, ToolError> {
    let want_all = backend_filter == "all";
    let mut result = serde_json::Map::new();
    let mut errors = serde_json::Map::new();

    if want_all || backend_filter == "claude" {
        let prefs = crate::load_preferences_sync(app).unwrap_or_default();
        match dispatch_command(app, "get_claude_usage", active_claude_usage_args(&prefs)).await {
            Ok(usage) => {
                result.insert("claude".to_string(), usage);
            }
            Err(err) => {
                result.insert("claude".to_string(), Value::Null);
                errors.insert("claude".to_string(), Value::String(err));
            }
        }
        // Every Claude account with its label, root first (#90). `claude` above
        // is the active account, the one every Claude run uses (#131).
        match dispatch_command(app, "get_claude_accounts_usage", json!({})).await {
            Ok(accounts) => {
                result.insert("claude_accounts".to_string(), accounts);
            }
            Err(err) => {
                errors.insert("claude_accounts".to_string(), Value::String(err));
            }
        }
    }

    if want_all || backend_filter == "codex" {
        match dispatch_command(app, "get_codex_usage", json!({})).await {
            Ok(usage) => {
                result.insert("codex".to_string(), usage);
            }
            Err(err) => {
                result.insert("codex".to_string(), Value::Null);
                errors.insert("codex".to_string(), Value::String(err));
            }
        }
    }

    if want_all || backend_filter == "grok" {
        match dispatch_command(app, "get_grok_usage", json!({})).await {
            Ok(usage) => {
                result.insert("grok".to_string(), usage);
            }
            Err(err) => {
                result.insert("grok".to_string(), Value::Null);
                errors.insert("grok".to_string(), Value::String(err));
            }
        }
    }

    if want_all || backend_filter == "claude" {
        add_login_issue(app, &mut errors);
        add_usage_login_issue(&result, &mut errors);
    }
    mark_stale_usage(&mut result, now_unix_secs());
    if !errors.is_empty() {
        result.insert("errors".to_string(), Value::Object(errors));
    }

    Ok(Value::Object(result))
}

/// Usage older than this is reported as stale. The usage caches refresh
/// every 5 minutes, but serve old figures while the API refuses (429, an
/// expired login), so 15 minutes means "this is not current" (#165).
const USAGE_STALE_AFTER_SECS: u64 = 15 * 60;

fn now_unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Mark one usage snapshot stale (`stale: true`, `ageSeconds`) when its
/// `fetchedAt` is old.
fn mark_stale_snapshot(snapshot: &mut Value, now: u64) {
    let Some(fetched_at) = snapshot.get("fetchedAt").and_then(Value::as_u64) else {
        return;
    };
    let age = now.saturating_sub(fetched_at);
    if age > USAGE_STALE_AFTER_SECS {
        snapshot["stale"] = Value::Bool(true);
        snapshot["ageSeconds"] = json!(age);
    }
}

fn mark_stale_usage(result: &mut serde_json::Map<String, Value>, now: u64) {
    for key in ["claude", "codex", "grok"] {
        if let Some(snapshot) = result.get_mut(key) {
            mark_stale_snapshot(snapshot, now);
        }
    }
    if let Some(Value::Array(accounts)) = result.get_mut("claude_accounts") {
        for account in accounts {
            if let Some(usage) = account.get_mut("usage") {
                mark_stale_snapshot(usage, now);
            }
        }
    }
}

/// The last Claude login failure this instance saw (#165), as `errors.claude`:
/// `{ kind, message, seenAt, sessionId }`, plus `usageError` when the usage
/// fetch failed as well. Read from a file, no model call.
fn add_login_issue(app: &AppHandle, errors: &mut serde_json::Map<String, Value>) {
    let Some(issue) = crate::chat::backend_health::issue(app, &crate::chat::types::Backend::Claude)
    else {
        return;
    };
    let mut value = serde_json::to_value(issue).unwrap_or(Value::Null);
    if let Some(usage_error) = errors.remove("claude") {
        value["usageError"] = usage_error;
    }
    errors.insert("claude".to_string(), value);
}

/// The active account's usage fetch found a failed login (`authError`, #171):
/// `errors.claude` is `{ kind, message, source: "usage" }`, also before any
/// run failed. A run record from `add_login_issue` wins.
fn add_usage_login_issue(
    result: &serde_json::Map<String, Value>,
    errors: &mut serde_json::Map<String, Value>,
) {
    let usage_error = result
        .get("claude")
        .and_then(|usage| usage.get("authError"))
        .and_then(|error| serde_json::from_value(error.clone()).ok());
    crate::chat::backend_health::add_usage_issue(errors, usage_error.as_ref());
}

/// `get_claude_usage` args for the active Claude account (#131).
fn active_claude_usage_args(prefs: &crate::AppPreferences) -> Value {
    json!({ "accountId": crate::claude_cli::accounts::active_account(prefs).id })
}

fn require_value_str(value: &Value, key: &str) -> Result<String, ToolError> {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| ToolError::internal(format!("missing string field '{key}' in result")))
}

/// MCP tools that need a git project, keyed by `projectId`.
const GIT_PROJECT_TOOLS: &[&str] = &[
    "list_github_issues",
    "list_github_prs",
    "list_security_issues",
    "list_security_advisories",
    "create_worktree",
    "create_worktree_from_existing_branch",
    "import_worktree",
];

/// MCP tools that need a git project, keyed by `worktreeId`.
const GIT_WORKTREE_TOOLS: &[&str] = &[
    "get_worktree_changes",
    "get_worktree_diff",
    "create_commit",
    "push_worktree",
    "detect_open_pr",
    "create_pull_request",
    "merge_pull_request",
    "run_review",
];

/// Reject git tools for a plain project with a clear error (#93), before
/// the tool runs git in a folder without a repository. Unknown ids pass, so
/// each tool keeps its own "Unknown projectId" error.
fn ensure_mcp_git_tool(app: &AppHandle, name: &str, args: &Value) -> Result<(), ToolError> {
    let by_project = GIT_PROJECT_TOOLS.contains(&name);
    if !by_project && !GIT_WORKTREE_TOOLS.contains(&name) {
        return Ok(());
    }
    let key = if by_project {
        "projectId"
    } else {
        "worktreeId"
    };
    let Some(id) = args.get(key).and_then(Value::as_str) else {
        return Ok(());
    };
    let data = crate::projects::storage::load_projects_data(app)
        .map_err(|e| ToolError::internal(format!("load_projects_data: {e}")))?;
    let checked = if by_project {
        data.ensure_git_project(id)
    } else {
        data.ensure_git_worktree(id)
    };
    checked.map_err(ToolError::invalid_params)
}

/// Add `kind` ("git", "plain" or "folder") to each `list_projects` entry.
/// Refuse an unknown id, and a project where a folder is needed. The folder
/// commands check this too; this gives the agent the argument name and a
/// pointer to `list_projects`.
fn require_sidebar_item(
    app: &AppHandle,
    id: &str,
    key: &str,
    must_be_folder: bool,
) -> Result<(), ToolError> {
    let data = crate::projects::storage::load_projects_data(app).map_err(ToolError::internal)?;
    let item = data.find_project(id).ok_or_else(|| {
        ToolError::invalid_params(format!("Unknown {key}: {id}. Take ids from list_projects."))
    })?;
    if must_be_folder && !item.is_folder {
        return Err(ToolError::invalid_params(format!(
            "{key} {id} is the project '{}', not a folder. Folders have kind \"folder\" in list_projects.",
            item.name
        )));
    }
    Ok(())
}

/// Adds `kind` to one project object or to each object in an array.
fn add_project_kinds(projects: &mut Value) {
    let items: Vec<&mut Value> = match projects {
        Value::Array(items) => items.iter_mut().collect(),
        Value::Object(_) => vec![projects],
        _ => return,
    };
    for item in items {
        let Some(object) = item.as_object_mut() else {
            continue;
        };
        let kind = if object.get("is_folder").and_then(Value::as_bool) == Some(true) {
            "folder"
        } else if object.get("is_git").and_then(Value::as_bool) == Some(false) {
            "plain"
        } else {
            "git"
        };
        object.insert("kind".to_string(), Value::String(kind.to_string()));
    }
}

fn resolve_project_path(app: &AppHandle, project_id: &str) -> Result<String, ToolError> {
    let data = crate::projects::storage::load_projects_data(app)
        .map_err(|e| ToolError::internal(format!("load_projects_data: {e}")))?;
    data.find_project(project_id)
        .map(|p| p.path.clone())
        .ok_or_else(|| ToolError::invalid_params(format!("Unknown projectId: {project_id}")))
}

fn resolve_worktree_path(app: &AppHandle, worktree_id: &str) -> Result<String, ToolError> {
    let data = crate::projects::storage::load_projects_data(app)
        .map_err(|e| ToolError::internal(format!("load_projects_data: {e}")))?;
    data.find_worktree(worktree_id)
        .map(|w| w.path.clone())
        .ok_or_else(|| ToolError::invalid_params(format!("Unknown worktreeId: {worktree_id}")))
}

fn resolve_worktree_project(
    app: &AppHandle,
    worktree_id: &str,
) -> Result<(String, String, String), ToolError> {
    let data = crate::projects::storage::load_projects_data(app)
        .map_err(|e| ToolError::internal(format!("load_projects_data: {e}")))?;
    let wt = data
        .find_worktree(worktree_id)
        .ok_or_else(|| ToolError::invalid_params(format!("Unknown worktreeId: {worktree_id}")))?;
    let project = data.find_project(&wt.project_id).ok_or_else(|| {
        ToolError::internal(format!("Worktree {worktree_id} has no parent project"))
    })?;
    Ok((
        project.id.clone(),
        project.name.clone(),
        project.path.clone(),
    ))
}

/// The report MCP tools (#176). Store and limits: `crate::reports::store`.
async fn report_tool(
    app: &AppHandle,
    name: &str,
    args: &Value,
    source: &str,
) -> Result<Value, ToolError> {
    use crate::reports::store::{MetaPatch, NewReport, VersionInput, VersionMeta};

    // The calling session, if any: it gives the worktree for relative paths
    // and the default project. A manual client ("anon") has none.
    let session_id =
        optional_str(args, "sessionId").or_else(|| (source != "anon").then(|| source.to_string()));
    let (worktree_id, base_dir) = match &session_id {
        Some(id) => {
            let (wt, path) = resolve_session_worktree(app, id)?;
            (Some(wt), path)
        }
        None => (None, String::new()),
    };
    let input = || -> Result<VersionInput, ToolError> {
        Ok(VersionInput {
            content: args
                .get("content")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string),
            files: optional_string_list(args, "files")?.unwrap_or_default(),
            url: optional_str(args, "url"),
            base_dir: base_dir.clone(),
            force: args.get("force").and_then(|v| v.as_bool()).unwrap_or(false),
        })
    };
    let report_json = |view: &crate::reports::ReportView| -> Value {
        let r = &view.report;
        json!({
            "id": r.id,
            "title": r.title,
            "kind": r.kind,
            "projectId": r.project_id,
            "tags": r.tags,
            "note": r.note,
            "unread": r.unread,
            "latestVersion": r.latest().map(|v| v.version),
            "updatedAt": r.updated_at,
        })
    };
    match name {
        "create_report" => {
            let kind = optional_str(args, "kind")
                .map(|k| crate::reports::ReportKind::parse(&k))
                .transpose()
                .map_err(ToolError::invalid_params)?;
            let project_id = optional_str(args, "projectId").or_else(|| {
                worktree_id
                    .as_deref()
                    .and_then(|wt| crate::reports::project_of_worktree(app, wt))
            });
            let new = NewReport {
                title: require_nonempty_str(args, "title")?,
                kind,
                project_id,
                tags: optional_string_list(args, "tags")?.unwrap_or_default(),
                note: optional_str(args, "note"),
                change: optional_str(args, "change"),
                session_id: session_id.clone(),
                unread: true,
            };
            let view = crate::reports::create_report(app, new, input()?)
                .await
                .map_err(ToolError::invalid_params)?;
            let mut out = report_json(&view);
            out["version"] = json!(1);
            out["reminder"] = json!("Tell the user the report's title. It is in the Reports tab.");
            Ok(out)
        }
        "update_report" => {
            let report_id = require_nonempty_str(args, "reportId")?;
            let meta = VersionMeta {
                change: Some(require_nonempty_str(args, "change")?),
                session_id: session_id.clone(),
                unread: true,
                meta: MetaPatch {
                    title: optional_str(args, "title"),
                    note: optional_str(args, "note"),
                    tags: optional_string_list(args, "tags")?,
                },
            };
            let (view, unchanged) =
                crate::reports::add_report_version(app, report_id, input()?, meta)
                    .await
                    .map_err(ToolError::invalid_params)?;
            let mut out = report_json(&view);
            out["version"] = json!(view.report.latest().map(|v| v.version));
            out["unchanged"] = json!(unchanged);
            Ok(out)
        }
        "list_reports" => {
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(20)
                .clamp(1, 200) as usize;
            let views = crate::reports::list_reports(
                app.clone(),
                optional_str(args, "projectId"),
                optional_str(args, "tag"),
                optional_str(args, "sessionId"),
            )
            .await
            .map_err(ToolError::internal)?;
            let total = views.len();
            let reports: Vec<Value> = views.iter().take(limit).map(report_json).collect();
            Ok(json!({ "reports": reports, "total": total }))
        }
        "read_report" => {
            const MAX_INLINE_TEXT: u64 = 200 * 1024;
            let report_id = require_nonempty_str(args, "reportId")?;
            let view = crate::reports::get_report(app.clone(), report_id)
                .await
                .map_err(ToolError::invalid_params)?;
            let r = &view.report;
            let wanted = args.get("version").and_then(|v| v.as_u64());
            let version = match wanted {
                Some(n) => r.versions.iter().find(|v| u64::from(v.version) == n),
                None => r.latest(),
            }
            .ok_or_else(|| ToolError::invalid_params("No such version"))?;
            let dir = std::path::Path::new(&view.versions_dir).join(version.version.to_string());
            let files: Vec<Value> = version
                .files
                .iter()
                .map(|f| {
                    let path = f.name.split('/').fold(dir.clone(), |p, s| p.join(s));
                    json!({ "name": f.name, "size": f.size, "path": path.to_string_lossy() })
                })
                .collect();
            let text = version
                .files
                .iter()
                .find(|f| {
                    f.name == crate::reports::store::INLINE_FILE_NAME && f.size <= MAX_INLINE_TEXT
                })
                .and_then(|f| std::fs::read_to_string(dir.join(&f.name)).ok());
            let versions: Vec<Value> = r
                .versions
                .iter()
                .map(|v| {
                    json!({
                        "version": v.version,
                        "change": v.change,
                        "sessionId": v.session_id,
                        "createdAt": v.created_at,
                        "files": v.files.len(),
                        "url": v.url,
                    })
                })
                .collect();
            let mut out = report_json(&view);
            out["versions"] = json!(versions);
            out["version"] = json!(version.version);
            out["url"] = json!(version.url);
            out["files"] = json!(files);
            out["text"] = json!(text);
            Ok(out)
        }
        _ => Err(ToolError::invalid_params(format!("Unknown tool: {name}"))),
    }
}

fn resolve_session_worktree(
    app: &AppHandle,
    session_id: &str,
) -> Result<(String, String), ToolError> {
    let metadata = load_session_metadata(app, session_id)?;
    let worktree_path = resolve_worktree_path(app, &metadata.worktree_id)?;
    Ok((metadata.worktree_id, worktree_path))
}

fn load_session_metadata(
    app: &AppHandle,
    session_id: &str,
) -> Result<crate::chat::types::SessionMetadata, ToolError> {
    crate::chat::storage::load_metadata(app, session_id)
        .map_err(|e| ToolError::internal(format!("load_metadata: {e}")))?
        .ok_or_else(|| ToolError::invalid_params(format!("Unknown sessionId: {session_id}")))
}

/// The worktree's default "Session 1" when it can stand in for a new MCP
/// session (#83): it is the only non-archived session, was never sent or
/// started, and has nothing pending. Never the calling session itself, and
/// never one an earlier create_session already claimed (started_by, agent,
/// serves) but has not sent to yet.
fn untouched_default_session<'a>(
    sessions: &'a [crate::chat::types::Session],
    source: &str,
) -> Option<&'a crate::chat::types::Session> {
    let mut live = sessions.iter().filter(|s| s.archived_at.is_none());
    let s = live.next()?;
    if live.next().is_some() {
        return None;
    }
    let untouched = s.id != source
        && s.started_by_session_id.is_none()
        && s.role_id.is_none()
        && s.serves.is_empty()
        && s.primary_surface.is_none()
        && s.total_runs == 0
        && s.message_count.unwrap_or(0) == 0
        && s.last_run_status.is_none()
        && s.queued_messages.is_empty()
        && !s.waiting_for_input
        && s.waiting_for_input_type.is_none()
        && s.pending_plan_message_id.is_none()
        && s.pending_permission_denials.is_empty()
        && s.pending_codex_permission_requests.is_empty()
        && s.pending_opencode_permission_requests.is_empty()
        && s.pending_codex_command_approval_requests.is_empty()
        && s.pending_codex_user_input_requests.is_empty()
        && s.pending_codex_mcp_elicitation_requests.is_empty()
        && s.pending_codex_dynamic_tool_call_requests.is_empty();
    untouched.then_some(s)
}

/// MCP `create_session` takes over an untouched default session instead of
/// adding a second one next to it. The session gets what `create_session`
/// gives a new one (name, backend, default model, active tab, issue/PR refs);
/// it keeps its id and tab position, and an unnamed one keeps its name.
/// Returns `None` when a new session must be created.
async fn reuse_untouched_default_session(
    app: &AppHandle,
    worktree_id: &str,
    worktree_path: &str,
    name: Option<&str>,
    backend: Option<&str>,
    source: &str,
) -> Result<Option<crate::chat::types::Session>, String> {
    // Read-only check first: with_sessions_mut rewrites every session's metadata.
    let current = crate::chat::storage::load_sessions(app, worktree_path, worktree_id)?;
    if untouched_default_session(&current.sessions, source).is_none() {
        return Ok(None);
    }
    let preferences = crate::load_preferences(app.clone()).await.ok();
    let backend = crate::chat::resolve_session_backend(app, worktree_id, backend);
    let model = preferences
        .as_ref()
        .and_then(|prefs| crate::chat::default_model_for_backend(&backend, prefs));

    let reused = crate::chat::with_sessions_mut(app, worktree_path, worktree_id, |sessions| {
        // Check again under the index lock.
        let Some(old) = untouched_default_session(&sessions.sessions, source) else {
            return Ok(None);
        };
        let (id, order) = (old.id.clone(), old.order);
        let name_given = crate::chat::is_given_session_name(name);
        let name = name
            .filter(|_| name_given)
            .map_or_else(|| old.name.clone(), str::to_string);
        let mut session = crate::chat::types::Session::new(name, order, backend);
        session.id = id.clone();
        // A name given at create time is final (#132).
        session.session_naming_completed = name_given;
        session.selected_model = model;
        if let Some(slot) = sessions.find_session_mut(&id) {
            *slot = session.clone();
        }
        sessions.active_session_id = Some(id);
        Ok(Some(session))
    })?;

    if let Some(session) = &reused {
        crate::chat::copy_worktree_context_refs(app, worktree_id, &session.id);
        crate::chat::emit_sessions_cache_invalidation(app);
    }
    Ok(reused)
}

/// Reject MCP mutations/runs when the worktree is archived.
fn ensure_mcp_worktree_not_archived(app: &AppHandle, worktree_id: &str) -> Result<(), ToolError> {
    crate::chat::ensure_worktree_not_archived(
        worktree_id,
        crate::chat::worktree_archived_at(app, worktree_id),
    )
    .map_err(ToolError::invalid_params)
}

/// Reject MCP send_chat_message when the session or its worktree is archived.
fn ensure_mcp_session_can_run(
    app: &AppHandle,
    session_id: &str,
    worktree_id: &str,
) -> Result<(), ToolError> {
    let metadata = crate::chat::storage::load_metadata(app, session_id)
        .map_err(|e| ToolError::internal(format!("load_metadata: {e}")))?
        .ok_or_else(|| ToolError::invalid_params(format!("Unknown sessionId: {session_id}")))?;
    crate::chat::ensure_session_can_run(
        session_id,
        metadata.archived_at,
        worktree_id,
        crate::chat::worktree_archived_at(app, worktree_id),
    )
    .map_err(ToolError::invalid_params)
}

fn register_run_in_ui_state(
    state: &mut crate::UIState,
    worktree_id: &str,
    terminal_id: &str,
    command: &str,
) {
    let terminals = state
        .terminal_instances
        .entry(worktree_id.to_string())
        .or_default();
    if !terminals.iter().any(|terminal| terminal.id == terminal_id) {
        let label = command
            .split_whitespace()
            .next()
            .and_then(|part| std::path::Path::new(part).file_name())
            .and_then(|name| name.to_str())
            .unwrap_or(command)
            .chars()
            .take(20)
            .collect();
        terminals.push(crate::TerminalInstancePersisted {
            id: terminal_id.to_string(),
            command: Some(command.to_string()),
            command_args: None,
            label,
            kind: Some("panel".to_string()),
            session_id: None,
        });
    }
    state
        .terminal_active_ids
        .insert(worktree_id.to_string(), terminal_id.to_string());
    state
        .terminal_panel_open
        .insert(worktree_id.to_string(), true);
    state.terminal_visible = Some(true);
}

fn rate_check(source: &str, tool: &str, limit_per_minute: u32) -> bool {
    if limit_per_minute == 0 {
        return true;
    }
    let now = Instant::now();
    let mut buckets = match RATE_BUCKETS.lock() {
        Ok(b) => b,
        Err(p) => p.into_inner(),
    };
    let bucket = buckets.entry(format!("{source}::{tool}")).or_default();
    while let Some(t) = bucket.front() {
        if now.duration_since(*t) > RATE_LIMIT_WINDOW {
            bucket.pop_front();
        } else {
            break;
        }
    }
    if bucket.len() as u32 >= limit_per_minute {
        return false;
    }
    bucket.push_back(now);
    true
}

pub fn jsonrpc_ok(id: Option<Value>, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id.unwrap_or(Value::Null), "result": result })
}

pub fn jsonrpc_error(id: Option<Value>, code: i32, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id.unwrap_or(Value::Null), "error": { "code": code, "message": message } })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_run_is_added_to_persisted_worktree_ui_state() {
        let mut state = crate::UIState::default();

        register_run_in_ui_state(&mut state, "worktree-1", "run-from-mcp", "bun run dev");

        let terminals = &state.terminal_instances["worktree-1"];
        assert_eq!(terminals.len(), 1);
        assert_eq!(terminals[0].id, "run-from-mcp");
        assert_eq!(terminals[0].command.as_deref(), Some("bun run dev"));
        assert_eq!(state.terminal_active_ids["worktree-1"], "run-from-mcp");
        assert_eq!(state.terminal_panel_open["worktree-1"], true);
        assert_eq!(state.terminal_visible, Some(true));
    }

    fn find_tool(tools: &Value, name: &str) -> Value {
        tools
            .as_array()
            .and_then(|items| {
                items.iter().find(|item| {
                    item.get("name").and_then(|tool_name| tool_name.as_str()) == Some(name)
                })
            })
            .cloned()
            .unwrap_or_else(|| panic!("{name} tool exists"))
    }

    #[test]
    fn create_worktree_schema_documents_no_open_default() {
        let tools = tool_registry();
        let create_worktree = find_tool(&tools, "create_worktree");

        assert!(
            create_worktree["inputSchema"]["properties"]
                .get("openInJean")
                .is_none(),
            "Jean MCP create_worktree must not expose an auto-open option"
        );
        assert!(
            !create_worktree["description"]
                .as_str()
                .unwrap_or_default()
                .contains("openInJean"),
            "Jean MCP create_worktree docs must not mention openInJean"
        );
        assert_eq!(
            create_worktree["inputSchema"]["properties"]["action"]["enum"][0],
            "start_autoinvestigating"
        );
        assert_eq!(
            create_worktree["inputSchema"]["properties"]["prNumber"]["type"],
            "integer"
        );
    }

    #[test]
    fn create_worktree_schema_exposes_linear_identifier() {
        let tools = tool_registry();
        let create_worktree = find_tool(&tools, "create_worktree");
        assert_eq!(
            create_worktree["inputSchema"]["properties"]["linearIssueIdentifier"]["type"], "string",
            "create_worktree must expose a linearIssueIdentifier input"
        );
    }

    #[test]
    fn create_worktree_schema_exposes_ghsa_id() {
        let tools = tool_registry();
        let create_worktree = find_tool(&tools, "create_worktree");
        assert_eq!(
            create_worktree["inputSchema"]["properties"]["ghsaId"]["type"], "string",
            "create_worktree must expose a ghsaId input for security advisories"
        );
        let description = create_worktree["description"].as_str().unwrap_or_default();
        assert!(
            description.contains("ghsaId"),
            "create_worktree description must document ghsaId"
        );
        assert!(
            description.contains("security advisory")
                || description.contains("security advisories"),
            "create_worktree description must mention security advisories"
        );
    }

    #[test]
    fn parse_linear_issue_number_extracts_trailing_number() {
        assert_eq!(parse_linear_issue_number("PLA-215"), Some(215));
        assert_eq!(parse_linear_issue_number("eng-12"), Some(12));
        assert_eq!(parse_linear_issue_number("  ABC-7  "), Some(7));
        assert_eq!(parse_linear_issue_number("215"), Some(215));
    }

    #[test]
    fn parse_linear_issue_number_rejects_invalid() {
        assert_eq!(parse_linear_issue_number("PLA-"), None);
        assert_eq!(parse_linear_issue_number("PLA-abc"), None);
        assert_eq!(parse_linear_issue_number(""), None);
        assert_eq!(parse_linear_issue_number("PLA-0"), None);
    }

    #[test]
    fn validate_inputs_rejects_github_and_linear_together() {
        // issueNumber + linearIssueIdentifier
        let err = validate_create_worktree_inputs(true, false, true, false, None).unwrap_err();
        assert_eq!(err.code, -32602);
        assert!(err.message.contains("linearIssueIdentifier"));
        // prNumber + linearIssueIdentifier
        let err = validate_create_worktree_inputs(false, true, true, false, None).unwrap_err();
        assert_eq!(err.code, -32602);
    }

    #[test]
    fn validate_inputs_rejects_issue_and_pr_together() {
        let err = validate_create_worktree_inputs(true, true, false, false, None).unwrap_err();
        assert_eq!(err.code, -32602);
    }

    #[test]
    fn validate_inputs_rejects_advisory_with_other_context() {
        let err = validate_create_worktree_inputs(true, false, false, true, None).unwrap_err();
        assert_eq!(err.code, -32602);
        assert!(err.message.contains("ghsaId"));
        let err = validate_create_worktree_inputs(false, true, false, true, None).unwrap_err();
        assert_eq!(err.code, -32602);
        let err = validate_create_worktree_inputs(false, false, true, true, None).unwrap_err();
        assert_eq!(err.code, -32602);
    }

    #[test]
    fn validate_inputs_allows_linear_only_autoinvestigate() {
        // Linear identifier alone satisfies the autoinvestigate guard.
        assert!(validate_create_worktree_inputs(
            false,
            false,
            true,
            false,
            Some("start_autoinvestigating")
        )
        .is_ok());
        // No context at all fails the autoinvestigate guard.
        assert!(validate_create_worktree_inputs(
            false,
            false,
            false,
            false,
            Some("start_autoinvestigating")
        )
        .is_err());
    }

    #[test]
    fn validate_inputs_allows_advisory_only_autoinvestigate() {
        assert!(validate_create_worktree_inputs(
            false,
            false,
            false,
            true,
            Some("start_autoinvestigating")
        )
        .is_ok());
    }

    #[test]
    fn validate_inputs_allows_single_context() {
        assert!(validate_create_worktree_inputs(true, false, false, false, None).is_ok());
        assert!(validate_create_worktree_inputs(false, true, false, false, None).is_ok());
        assert!(validate_create_worktree_inputs(false, false, true, false, None).is_ok());
        assert!(validate_create_worktree_inputs(false, false, false, true, None).is_ok());
        assert!(validate_create_worktree_inputs(false, false, false, false, None).is_ok());
    }

    #[test]
    fn build_investigation_prompt_for_advisory_uses_ghsa_id() {
        let prefs = crate::AppPreferences::default();
        let worktree = json!({
            "advisory_ghsa_id": "GHSA-xxxx-yyyy-zzzz",
        });
        let prompt = build_investigation_prompt(&prefs, &worktree, InvestigationKind::Advisory);
        assert!(
            prompt.contains("GHSA-xxxx-yyyy-zzzz"),
            "advisory investigation prompt should include the GHSA id"
        );
        assert!(
            prompt.contains("advisory"),
            "advisory investigation prompt should use advisory wording"
        );
    }

    #[test]
    fn tool_registry_includes_pr_listing() {
        let tools = tool_registry();
        let has_pr_list = tools.as_array().is_some_and(|items| {
            items.iter().any(|item| {
                item.get("name").and_then(|name| name.as_str()) == Some("list_github_prs")
            })
        });

        assert!(has_pr_list);
    }

    #[test]
    fn tool_registry_includes_project_lifecycle_tools() {
        let tools = tool_registry();
        let add_project = find_tool(&tools, "add_project");
        let clone_project = find_tool(&tools, "clone_project");
        let init_project = find_tool(&tools, "init_project");

        assert_eq!(
            add_project["inputSchema"]["required"],
            json!(["path"]),
            "add_project requires a local path"
        );
        assert!(
            add_project["inputSchema"]["properties"]
                .get("parentId")
                .is_some(),
            "add_project should accept optional parentId"
        );
        assert_eq!(
            clone_project["inputSchema"]["required"],
            json!(["url", "path"]),
            "clone_project requires remote url and local path"
        );
        assert_eq!(
            init_project["inputSchema"]["required"],
            json!(["path"]),
            "init_project requires a path for the new repo"
        );
        assert!(
            RATE_LIMITED_TOOLS.contains(&"add_project")
                && RATE_LIMITED_TOOLS.contains(&"clone_project")
                && RATE_LIMITED_TOOLS.contains(&"init_project"),
            "project lifecycle tools must be rate-limited"
        );
    }

    #[test]
    fn tool_registry_includes_worktree_lifecycle_tools() {
        let tools = tool_registry();
        let names: std::collections::HashSet<&str> = tools
            .as_array()
            .expect("tools array")
            .iter()
            .filter_map(|item| item.get("name").and_then(|name| name.as_str()))
            .collect();

        for expected in [
            "create_worktree_from_existing_branch",
            "import_worktree",
            "rename_worktree",
            "archive_worktree",
            "unarchive_worktree",
            "list_archived_worktrees",
            "delete_worktree",
            "permanently_delete_worktree",
        ] {
            assert!(names.contains(expected), "missing MCP tool {expected}");
        }

        let create_from_branch = find_tool(&tools, "create_worktree_from_existing_branch");
        assert_eq!(
            create_from_branch["inputSchema"]["required"],
            json!(["projectId", "branchName"])
        );
        assert!(
            create_from_branch["inputSchema"]["properties"]
                .get("autoOpenInJean")
                .is_none(),
            "MCP must not expose auto-open for create_worktree_from_existing_branch"
        );

        let list_archived = find_tool(&tools, "list_archived_worktrees");
        assert!(
            list_archived["inputSchema"]["properties"]
                .get("projectId")
                .is_some(),
            "list_archived_worktrees should allow optional projectId filter"
        );

        let rename = find_tool(&tools, "rename_worktree");
        assert_eq!(
            rename["inputSchema"]["required"],
            json!(["worktreeId", "newName"])
        );

        for limited in [
            "archive_worktree",
            "unarchive_worktree",
            "delete_worktree",
            "permanently_delete_worktree",
            "import_worktree",
            "create_worktree_from_existing_branch",
        ] {
            assert!(
                RATE_LIMITED_TOOLS.contains(&limited),
                "worktree mutation tool {limited} must be rate-limited"
            );
        }
    }

    #[test]
    fn require_nonempty_str_rejects_blank_values() {
        let err = require_nonempty_str(&json!({ "path": "   " }), "path").unwrap_err();
        assert_eq!(err.code, -32602);
        assert!(err.message.contains("path"));

        let value = require_nonempty_str(&json!({ "path": " /tmp/repo " }), "path").unwrap();
        assert_eq!(value, "/tmp/repo");
    }

    #[test]
    fn tool_registry_includes_first_release_observability_tools() {
        let tools = tool_registry();
        let names: std::collections::HashSet<&str> = tools
            .as_array()
            .expect("tools array")
            .iter()
            .filter_map(|item| item.get("name").and_then(|name| name.as_str()))
            .collect();

        for expected in [
            "get_project_context",
            "list_sessions",
            "get_session_status",
            "cancel_session_run",
            "get_worktree_changes",
            "get_worktree_diff",
            "get_usage",
            "set_session_model",
            "archive_session",
            "unarchive_session",
            "move_session",
            "get_run_environments",
            "start_run_environment",
            "open_in_browser",
        ] {
            assert!(names.contains(expected), "missing MCP tool {expected}");
        }

        let open_in_browser = find_tool(&tools, "open_in_browser");
        assert_eq!(open_in_browser["inputSchema"]["required"], json!(["url"]));
        assert!(
            RATE_LIMITED_TOOLS.contains(&"open_in_browser"),
            "open_in_browser changes the UI and must be rate-limited"
        );

        for limited in ["archive_session", "unarchive_session", "move_session"] {
            assert!(
                RATE_LIMITED_TOOLS.contains(&limited),
                "session archive tool {limited} must be rate-limited"
            );
        }

        let archive = find_tool(&tools, "archive_session");
        assert_eq!(archive["inputSchema"]["required"], json!(["sessionId"]));
        let unarchive = find_tool(&tools, "unarchive_session");
        assert_eq!(unarchive["inputSchema"]["required"], json!(["sessionId"]));
        let move_session = find_tool(&tools, "move_session");
        assert_eq!(
            move_session["inputSchema"]["required"],
            json!(["sessionId", "targetWorktreeId"])
        );
        let send = find_tool(&tools, "send_chat_message");
        let send_desc = send["description"].as_str().unwrap_or("");
        assert!(
            send_desc.contains("archived"),
            "send_chat_message description should mention archive rejection"
        );
        assert!(
            send_desc.contains("selected model"),
            "send_chat_message description should mention session model fallback"
        );

        let run_envs = find_tool(&tools, "get_run_environments");
        assert!(
            run_envs["inputSchema"]
                .get("required")
                .map(|required| required.as_array().is_some_and(|items| items.is_empty()))
                .unwrap_or(true),
            "get_run_environments should not require filters"
        );
        assert!(run_envs["inputSchema"]["properties"]
            .get("worktreeId")
            .is_some());
        assert!(run_envs["inputSchema"]["properties"]
            .get("projectId")
            .is_some());
        assert!(
            !RATE_LIMITED_TOOLS.contains(&"get_run_environments"),
            "get_run_environments is read-only and should not be rate-limited"
        );
        let run_desc = run_envs["description"].as_str().unwrap_or("");
        assert!(
            run_desc.contains("running"),
            "get_run_environments description should mention running state"
        );
        let start_run = find_tool(&tools, "start_run_environment");
        assert_eq!(start_run["inputSchema"]["required"], json!(["worktreeId"]));
        assert!(start_run["inputSchema"]["properties"]
            .get("command")
            .is_some());
        assert!(
            RATE_LIMITED_TOOLS.contains(&"start_run_environment"),
            "starting a process must be rate-limited"
        );
    }

    #[test]
    fn get_usage_claude_is_the_active_account() {
        let prefs = crate::AppPreferences {
            claude_accounts: vec![crate::claude_cli::ClaudeAccount {
                id: "acc-b".to_string(),
                label: "Account B".to_string(),
                config_dir: "/x/account-b".to_string(),
            }],
            claude_active_account: Some("acc-b".to_string()),
            ..crate::AppPreferences::default()
        };
        assert_eq!(
            active_claude_usage_args(&prefs),
            json!({ "accountId": "acc-b" })
        );
        assert_eq!(
            active_claude_usage_args(&crate::AppPreferences::default()),
            json!({ "accountId": "root" })
        );
    }

    #[test]
    fn tool_registry_get_usage_and_set_session_model_schemas() {
        let tools = tool_registry();

        let get_usage = find_tool(&tools, "get_usage");
        assert_eq!(
            get_usage["inputSchema"]["properties"]["backend"]["enum"],
            json!(["claude", "codex", "grok", "all"])
        );
        assert!(
            !RATE_LIMITED_TOOLS.contains(&"get_usage"),
            "get_usage is read-only and should not be rate-limited"
        );

        let set_model = find_tool(&tools, "set_session_model");
        assert_eq!(
            set_model["inputSchema"]["required"],
            json!(["sessionId", "model"])
        );
        assert_eq!(
            set_model["inputSchema"]["properties"]["backend"]["enum"],
            json!([
                "claude",
                "codex",
                "cursor",
                "opencode",
                "pi",
                "commandcode",
                "grok",
                "kimi",
                "antigravity"
            ])
        );
        assert!(
            RATE_LIMITED_TOOLS.contains(&"set_session_model"),
            "set_session_model mutates session state and should be rate-limited"
        );
    }

    #[test]
    fn tool_registry_add_follow_up_defaults_to_the_calling_session() {
        let tools = tool_registry();
        let add = find_tool(&tools, "add_follow_up");
        // sessionId is optional: the tool defaults to the calling session.
        assert_eq!(add["inputSchema"]["required"], json!(["text"]));
        assert!(add["inputSchema"]["properties"]["sessionId"].is_object());
        assert!(
            RATE_LIMITED_TOOLS.contains(&"add_follow_up"),
            "add_follow_up mutates session state and should be rate-limited"
        );
    }

    #[test]
    fn tool_registry_has_the_schedule_tools() {
        let tools = tool_registry();
        let create = find_tool(&tools, "create_schedule");
        assert_eq!(create["inputSchema"]["required"], json!(["prompt"]));
        for key in ["at", "cron", "tz", "sessionId", "worktreeId", "name"] {
            assert!(
                create["inputSchema"]["properties"][key].is_object(),
                "{key}"
            );
        }
        find_tool(&tools, "list_schedules");
        let cancel = find_tool(&tools, "cancel_schedule");
        assert_eq!(cancel["inputSchema"]["required"], json!(["scheduleId"]));
        assert!(RATE_LIMITED_TOOLS.contains(&"create_schedule"));
        assert!(RATE_LIMITED_TOOLS.contains(&"cancel_schedule"));
        assert!(!RATE_LIMITED_TOOLS.contains(&"list_schedules"));
    }

    #[test]
    fn tool_registry_add_artifact_defaults_to_the_calling_session() {
        let tools = tool_registry();
        let add = find_tool(&tools, "add_artifact");
        assert_eq!(add["inputSchema"]["required"], json!(["title", "target"]));
        assert!(
            add["description"]
                .as_str()
                .unwrap()
                .contains("does not replace your reply"),
            "add_artifact must tell the model to also show the artifact in chat"
        );
        assert!(add["inputSchema"]["properties"]["sessionId"].is_object());
        assert!(
            RATE_LIMITED_TOOLS.contains(&"add_artifact"),
            "add_artifact mutates session state and should be rate-limited"
        );
    }

    #[test]
    fn tool_registry_set_session_status_schema_matches_core_statuses() {
        let tools = tool_registry();
        let set_status = find_tool(&tools, "set_session_status");

        // sessionId is optional: the tool defaults to the calling session.
        assert_eq!(set_status["inputSchema"]["required"], json!(["status"]));

        // The schema enum must stay in step with the core validator, otherwise the
        // agent can send a value that update_session_state then rejects.
        let mut expected: Vec<Value> = crate::chat::MANUAL_SESSION_STATUSES
            .iter()
            .map(|status| json!(status))
            .collect();
        expected.push(Value::Null);
        assert_eq!(
            set_status["inputSchema"]["properties"]["status"]["enum"],
            Value::Array(expected)
        );
        assert_eq!(
            set_status["inputSchema"]["properties"]["status"]["type"],
            json!(["string", "null"])
        );

        assert!(
            RATE_LIMITED_TOOLS.contains(&"set_session_status"),
            "set_session_status mutates session state and should be rate-limited"
        );
    }

    #[test]
    fn parse_status_override_arg_handles_set_clear_and_bad_values() {
        // A valid status is trimmed and passed through.
        assert_eq!(
            parse_status_override_arg(&json!({ "status": " completed " })).unwrap(),
            Some("completed".to_string())
        );
        // Explicit null clears the override.
        assert_eq!(
            parse_status_override_arg(&json!({ "status": null })).unwrap(),
            None
        );
        // Every core status is accepted.
        for status in crate::chat::MANUAL_SESSION_STATUSES {
            assert_eq!(
                parse_status_override_arg(&json!({ "status": status })).unwrap(),
                Some(status.to_string())
            );
        }
        // A missing key is an error, because clearing must be explicit.
        let missing = parse_status_override_arg(&json!({})).unwrap_err();
        assert!(missing.message.contains("missing 'status'"), "{missing:?}");
        // An unknown value fails in the MCP layer, before it reaches the core.
        let bad = parse_status_override_arg(&json!({ "status": "done" })).unwrap_err();
        assert!(bad.message.contains("Invalid status 'done'"), "{bad:?}");
        // A non-string, non-null value is rejected.
        let wrong_type = parse_status_override_arg(&json!({ "status": 3 })).unwrap_err();
        assert!(
            wrong_type.message.contains("must be a string or null"),
            "{wrong_type:?}"
        );
    }

    #[test]
    fn infer_backend_from_model_covers_catalog_prefixes() {
        assert_eq!(infer_backend_from_model("claude-sonnet-4-6[1m]"), "claude");
        assert_eq!(infer_backend_from_model("gpt-5.6-sol"), "codex");
        assert_eq!(infer_backend_from_model("grok/grok-4.5"), "grok");
        assert_eq!(infer_backend_from_model("cursor/auto"), "cursor");
        assert_eq!(infer_backend_from_model("opencode/gpt-5.2"), "opencode");
        assert_eq!(infer_backend_from_model("pi/sonnet"), "pi");
        assert_eq!(infer_backend_from_model("kimi/k2"), "kimi");
        assert_eq!(infer_backend_from_model("antigravity/auto"), "antigravity");
        assert_eq!(
            infer_backend_from_model("commandcode/default"),
            "commandcode"
        );
    }

    #[test]
    fn normalize_backend_name_accepts_known_backends() {
        assert_eq!(normalize_backend_name("Claude").unwrap(), "claude");
        assert_eq!(normalize_backend_name("GROK").unwrap(), "grok");
        assert_eq!(
            normalize_backend_name("Antigravity").unwrap(),
            "antigravity"
        );
        assert!(normalize_backend_name("openai").is_err());
    }

    #[test]
    fn tool_registry_includes_ship_loop_tools() {
        let tools = tool_registry();
        let names: std::collections::HashSet<&str> = tools
            .as_array()
            .expect("tools array")
            .iter()
            .filter_map(|item| item.get("name").and_then(|name| name.as_str()))
            .collect();

        for expected in [
            "create_commit",
            "push_worktree",
            "detect_open_pr",
            "create_pull_request",
            "merge_pull_request",
            "run_review",
        ] {
            assert!(names.contains(expected), "missing MCP tool {expected}");
        }

        let create_commit = find_tool(&tools, "create_commit");
        assert_eq!(
            create_commit["inputSchema"]["required"],
            json!(["worktreeId"])
        );
        assert_eq!(
            create_commit["inputSchema"]["properties"]["push"]["type"],
            "boolean"
        );

        let create_pr = find_tool(&tools, "create_pull_request");
        assert_eq!(create_pr["inputSchema"]["required"], json!(["worktreeId"]));
        assert!(create_pr["inputSchema"]["properties"]
            .get("sessionId")
            .is_some());

        for limited in [
            "create_commit",
            "create_pull_request",
            "merge_pull_request",
            "push_worktree",
            "run_review",
        ] {
            assert!(
                RATE_LIMITED_TOOLS.contains(&limited),
                "ship-loop mutation tool {limited} must be rate-limited"
            );
        }
        assert!(
            !RATE_LIMITED_TOOLS.contains(&"detect_open_pr"),
            "detect_open_pr is read-only and should not be rate-limited"
        );
    }

    #[test]
    fn tool_registry_includes_worktree_label_mutation_tool() {
        let tools = tool_registry();
        let update_worktree_labels = find_tool(&tools, "update_worktree_labels");

        assert_eq!(
            update_worktree_labels["inputSchema"]["properties"]["action"]["enum"],
            json!(["add", "remove", "set", "clear"])
        );
        assert_eq!(
            update_worktree_labels["inputSchema"]["required"],
            json!(["worktreeId", "action"])
        );
    }

    #[test]
    fn deletion_tools_report_background_work_as_started() {
        for action in ["delete", "permanently_delete"] {
            let result = deletion_started_result("worktree-1", action);

            assert_eq!(result["worktreeId"], "worktree-1");
            assert_eq!(result["action"], action);
            assert_eq!(result["started"], true);
            assert!(result.get("ok").is_none());
        }
    }

    #[test]
    fn deletion_tool_descriptions_explain_background_completion() {
        let tools = tool_registry();

        for name in ["delete_worktree", "permanently_delete_worktree"] {
            let tool = find_tool(&tools, name);
            let description = tool["description"].as_str().expect("tool description");

            assert!(description.contains("background"));
            assert!(description.contains("started"));
            assert!(description.contains("not completion"));
        }
    }

    #[test]
    fn add_worktree_label_upserts_case_insensitively() {
        let current = vec![crate::chat::types::LabelData {
            name: "Feature".to_string(),
            color: "#22c55e".to_string(),
            pinned: false,
        }];
        let label = crate::chat::types::LabelData {
            name: "feature".to_string(),
            color: "#ef4444".to_string(),
            pinned: false,
        };

        let next = add_or_update_label(current, label);

        assert_eq!(next.len(), 1);
        assert_eq!(next[0].name, "Feature");
        assert_eq!(next[0].color, "#ef4444");
    }

    #[test]
    fn remove_worktree_label_matches_case_insensitively() {
        let current = vec![
            crate::chat::types::LabelData {
                name: "Feature".to_string(),
                color: "#22c55e".to_string(),
                pinned: false,
            },
            crate::chat::types::LabelData {
                name: "Blocked".to_string(),
                color: "#ef4444".to_string(),
                pinned: false,
            },
        ];

        let next = remove_label_by_name(current, "feature");

        assert_eq!(next.len(), 1);
        assert_eq!(next[0].name, "Blocked");
    }

    #[test]
    fn set_worktree_labels_dedupes_by_name() {
        let labels = vec![
            crate::chat::types::LabelData {
                name: "Feature".to_string(),
                color: "#22c55e".to_string(),
                pinned: false,
            },
            crate::chat::types::LabelData {
                name: "feature".to_string(),
                color: "#ef4444".to_string(),
                pinned: false,
            },
        ];

        let next = normalize_mcp_labels(labels).expect("labels normalize");

        assert_eq!(next.len(), 1);
        assert_eq!(next[0].name, "Feature");
        assert_eq!(next[0].color, "#22c55e");
    }

    #[test]
    fn parse_worktree_label_rejects_empty_name() {
        let err = parse_label_arg(&json!({
            "label": { "name": "   ", "color": "#ef4444" }
        }))
        .expect_err("empty label name should fail");

        assert!(err.message.contains("label.name"));
    }

    #[test]
    fn parse_worktree_label_rejects_invalid_color() {
        let err = parse_label_arg(&json!({
            "label": { "name": "Blocked", "color": "red" }
        }))
        .expect_err("invalid label color should fail");

        assert!(err.message.contains("label.color"));
    }

    #[test]
    fn worktree_diff_schema_is_bounded() {
        let tools = tool_registry();
        let get_worktree_diff = find_tool(&tools, "get_worktree_diff");

        assert_eq!(
            get_worktree_diff["inputSchema"]["properties"]["maxBytes"]["maximum"],
            MAX_MCP_DIFF_BYTES
        );
        assert_eq!(
            get_worktree_diff["inputSchema"]["properties"]["diffType"]["enum"][0],
            "uncommitted"
        );
    }

    #[test]
    fn no_current_context_error_explains_manual_sources() {
        let error = no_current_context_error("manual-dev");

        assert!(error.message.contains("manual-dev"));
        assert!(error.message.contains("Splitkick-spawned chat sessions"));
        assert!(error.message.contains("list_projects -> list_worktrees"));
        assert!(error.message.contains("get_session_status(sessionId)"));
    }

    #[test]
    fn open_in_browser_passes_web_urls_through() {
        for url in ["https://example.com/a?b=1#c", "HTTP://localhost:5173/"] {
            assert_eq!(
                resolve_browser_target(url, "/nowhere").unwrap(),
                BrowserTarget::Url(url.to_string())
            );
        }
    }

    #[test]
    fn open_in_browser_resolves_local_files() {
        let dir = tempfile::tempdir().unwrap();
        // Without the `\\?\` prefix Windows adds, as the resolver reports it.
        let root =
            crate::projects::git::strip_windows_verbatim_prefix(dir.path().canonicalize().unwrap());
        std::fs::create_dir_all(root.join("my site")).unwrap();
        let page = root.join("my site").join("index.html");
        std::fs::write(&page, "<p>hi</p>").unwrap();
        let root_str = root.to_string_lossy().into_owned();
        let expected = BrowserTarget::File(page.clone());

        // Relative to the worktree, absolute, and as an encoded file:// URL
        // with a fragment.
        assert_eq!(
            resolve_browser_target("my site/index.html", &root_str).unwrap(),
            expected
        );
        assert_eq!(
            resolve_browser_target(&page.to_string_lossy(), "/nowhere").unwrap(),
            expected
        );
        let file_url = format!("file://{}#top", page.to_string_lossy().replace(' ', "%20"));
        assert_eq!(
            resolve_browser_target(&file_url, "/nowhere").unwrap(),
            expected
        );
    }

    #[test]
    fn open_in_browser_rejects_missing_files_and_other_schemes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().into_owned();

        let missing = resolve_browser_target("missing.html", &root).unwrap_err();
        assert!(
            missing.message.contains("File not found"),
            "{}",
            missing.message
        );
        let folder = resolve_browser_target(".", &root).unwrap_err();
        assert!(folder.message.contains("Not a file"), "{}", folder.message);

        for raw in [
            "javascript:alert(1)",
            "data:text/html,<p>x</p>",
            "file:///%zz",
        ] {
            assert!(
                resolve_browser_target(raw, &root).is_err(),
                "{raw} accepted"
            );
        }
    }

    #[test]
    fn url_scheme_detection_treats_drive_letters_as_paths() {
        assert!(has_url_scheme("javascript:alert(1)"));
        assert!(has_url_scheme("chrome-extension://x"));
        assert!(!has_url_scheme("C:\\site\\index.html"));
        assert!(!has_url_scheme("out/report.html"));
        assert_eq!(
            percent_decode_path("/a%20b/%C3%A4.html").unwrap(),
            "/a b/ä.html"
        );
        assert!(percent_decode_path("/a%2").is_none());
    }

    #[test]
    fn tool_registry_includes_security_and_linear_issue_tools() {
        let tools = tool_registry();
        let names: std::collections::HashSet<&str> = tools
            .as_array()
            .expect("tools array")
            .iter()
            .filter_map(|item| item.get("name").and_then(|name| name.as_str()))
            .collect();

        for expected in [
            "list_security_issues",
            "list_security_advisories",
            "list_linear_issues",
        ] {
            assert!(names.contains(expected), "missing MCP tool {expected}");
        }
    }

    #[test]
    fn security_issue_schema_matches_ui_backed_dependabot_states() {
        let tools = tool_registry();
        let list_security_issues = find_tool(&tools, "list_security_issues");
        let state = &list_security_issues["inputSchema"]["properties"]["state"];

        assert_eq!(state["default"], "open");
        assert_eq!(
            state["enum"],
            json!(["open", "dismissed", "fixed", "auto_dismissed", "all"])
        );
        assert_eq!(
            list_security_issues["inputSchema"]["required"],
            json!(["projectId"])
        );
    }

    #[test]
    fn security_advisory_and_linear_schemas_require_project_id() {
        let tools = tool_registry();
        let list_security_advisories = find_tool(&tools, "list_security_advisories");
        let list_linear_issues = find_tool(&tools, "list_linear_issues");

        assert_eq!(
            list_security_advisories["inputSchema"]["properties"]["state"]["default"],
            "all"
        );
        assert_eq!(
            list_security_advisories["inputSchema"]["required"],
            json!(["projectId"])
        );
        assert_eq!(
            list_linear_issues["inputSchema"]["required"],
            json!(["projectId"])
        );
        assert!(list_linear_issues["inputSchema"]["properties"]
            .get("projectId")
            .is_some());
    }

    #[test]
    fn background_investigation_prompt_is_queued_with_send_settings() {
        let queued = build_background_investigation_queue_message(
            "Investigate issue #42".to_string(),
            "gpt-5.6-sol".to_string(),
            "codex".to_string(),
            Some("profile-a".to_string()),
            Some("high".to_string()),
            "yolo".to_string(),
            None,
            None,
            None,
            None,
        );

        assert_eq!(queued["message"], "Investigate issue #42");
        assert_eq!(queued["model"], "gpt-5.6-sol");
        assert_eq!(queued["backend"], "codex");
        assert_eq!(queued["provider"], "profile-a");
        assert_eq!(queued["effortLevel"], "high");
        assert_eq!(queued["executionMode"], "yolo");
        assert_eq!(queued["thinkingLevel"], "think");
        assert_eq!(queued["allowAllTools"], true);
        assert!(queued["id"].as_str().is_some_and(|id| !id.is_empty()));
        assert!(queued["queuedAt"].as_u64().is_some());
    }

    #[test]
    fn yolo_investigation_appends_unconditional_fix_directive() {
        let prompt = "Investigate issue #42\n6. Propose solution\n7. If you are in yolo mode, also apply the fix(es)\nDo not implement fixes.";
        let result = apply_yolo_investigation_fix_directive(prompt, "yolo");
        assert!(result.contains(YOLO_INVESTIGATION_FIX_MARKER));
        assert!(result.contains("After investigation, fix the issue"));
        assert!(!result
            .to_ascii_lowercase()
            .contains("if you are in yolo mode"));
        assert!(!result
            .to_ascii_lowercase()
            .contains("do not implement fixes"));
        assert!(result.contains("Propose solution"));
    }

    #[test]
    fn non_yolo_investigation_prompt_is_unchanged() {
        let prompt = "Investigate issue #42\nDo not implement fixes.";
        assert_eq!(
            apply_yolo_investigation_fix_directive(prompt, "plan"),
            prompt
        );
        assert_eq!(
            apply_yolo_investigation_fix_directive(prompt, "build"),
            prompt
        );
    }

    #[test]
    fn yolo_investigation_fix_directive_is_idempotent() {
        let once = apply_yolo_investigation_fix_directive("Investigate #1", "yolo");
        let twice = apply_yolo_investigation_fix_directive(&once, "yolo");
        assert_eq!(once, twice);
        assert_eq!(once.matches(YOLO_INVESTIGATION_FIX_MARKER).count(), 1);
    }
    #[test]
    fn tool_registry_includes_the_cross_project_session_tools() {
        let tools = tool_registry();
        let names: std::collections::HashSet<&str> = tools
            .as_array()
            .expect("tools array")
            .iter()
            .filter_map(|item| item.get("name").and_then(|name| name.as_str()))
            .collect();

        for expected in ["list_all_sessions", "search_sessions"] {
            assert!(names.contains(expected), "missing MCP tool {expected}");
        }

        let search = find_tool(&tools, "search_sessions");
        assert_eq!(search["inputSchema"]["required"], json!(["query"]));
        assert_eq!(search["inputSchema"]["additionalProperties"], json!(false));
        assert_eq!(search["inputSchema"]["properties"]["query"]["minLength"], 3);
        assert_eq!(search["inputSchema"]["properties"]["limit"]["maximum"], 50);

        let overview = find_tool(&tools, "list_all_sessions");
        assert_eq!(
            overview["inputSchema"]["additionalProperties"],
            json!(false)
        );
        assert_eq!(
            overview["inputSchema"]["properties"]["limit"]["maximum"],
            100
        );
        assert_eq!(
            overview["inputSchema"]["properties"]["sort"]["enum"],
            json!(["recent", "stale"])
        );
        // The description has to steer the model away from the fan-out.
        assert!(overview["description"]
            .as_str()
            .expect("description")
            .contains("Prefer this over"));
    }

    #[test]
    fn the_new_session_tools_are_read_only() {
        for name in [
            "list_all_sessions",
            "search_sessions",
            "read_session_messages",
        ] {
            assert!(
                !RATE_LIMITED_TOOLS.contains(&name),
                "{name} reads only and must not be rate limited"
            );
        }
    }

    #[test]
    fn read_session_messages_schema_exposes_the_cheap_output_modes() {
        let tool = find_tool(&tool_registry(), "read_session_messages");

        assert_eq!(
            tool["inputSchema"]["properties"]["role"]["enum"],
            json!(["user", "assistant", "error", "all"])
        );
        assert_eq!(
            tool["inputSchema"]["properties"]["excludeTools"]["type"],
            json!("boolean")
        );
        assert_eq!(
            tool["inputSchema"]["properties"]["maxCharsPerMessage"]["maximum"],
            json!(20000)
        );
        // The loader returns chronological order; the old text said otherwise.
        let description = tool["description"].as_str().expect("description");
        assert!(!description.contains("most recent first"));
        assert!(description.contains("chronological"));
    }

    /// The dialog server must expose exactly one tool. Anything else would be
    /// surface the model could reach, and the whole point of splitting it from
    /// the `jean` server is that it adds none.
    #[test]
    fn the_dialog_server_exposes_only_permission_prompt() {
        let listed = tools_list_result(McpRole::Dialog);
        let tools = listed["tools"].as_array().expect("tools");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["name"], PERMISSION_PROMPT_TOOL);

        let full = tools_list_result(McpRole::Full);
        let names: Vec<&str> = full["tools"]
            .as_array()
            .expect("tools")
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(names.len() > 1);
        assert!(
            !names.contains(&PERMISSION_PROMPT_TOOL),
            "the user-facing server must not advertise the dialog tool"
        );
    }

    /// Instructions land in the model's system prompt. The dialog server is
    /// invisible to the model, so any text there is context nobody can use.
    #[test]
    fn the_dialog_server_sends_no_instructions_or_prompts() {
        let result = initialize_result(McpRole::Dialog);
        assert_eq!(result["serverInfo"]["name"], "splitkick-dialog");
        assert!(result.get("instructions").is_none());
        assert!(result["capabilities"].get("prompts").is_none());
    }

    #[test]
    fn the_dialog_server_refuses_prompt_methods() {
        let never_called =
            |_: ToolCallRequest| -> Result<Value, String> { panic!("no tool call expected") };
        let response = handle_protocol_message(
            json!({ "jsonrpc": "2.0", "id": 1, "method": "prompts/list" }),
            McpRole::Dialog,
            never_called,
        )
        .expect("a response");
        assert_eq!(response["error"]["code"], -32601);
    }

    #[test]
    fn dialog_role_is_read_from_the_stdio_args() {
        assert_eq!(
            McpRole::from_args([JEAN_MCP_STDIO_ARG, JEAN_MCP_DIALOG_ARG]),
            McpRole::Dialog
        );
        assert_eq!(McpRole::from_args([JEAN_MCP_STDIO_ARG]), McpRole::Full);
        assert_eq!(McpRole::from_args(Vec::<String>::new()), McpRole::Full);
    }

    #[test]
    fn initialize_advertises_instructions_and_prompts() {
        let result = initialize_result(McpRole::Full);

        assert_eq!(result["capabilities"]["prompts"], json!({}));
        let instructions = result["instructions"].as_str().expect("instructions");
        assert!(instructions.contains("list_all_sessions"));
        assert!(instructions.contains("search_sessions"));
        assert!(instructions.contains("wait for a yes"));
        assert!(instructions.contains("[Session name](link)"));
        for line in [
            "splitkick://session/<id>: read_session_messages",
            "splitkick://worktree/<id>: get_worktree",
            "splitkick://project/<id>: get_project_context",
            "splitkick://agent/<id>: send_to_agent",
            "splitkick://connection/<id>: remote_tool",
        ] {
            assert!(
                instructions.contains(line),
                "missing link kind line: {line}"
            );
        }
        assert!(instructions.contains("rename_session"));
        assert!(instructions.contains("set_session_label"));
    }

    #[test]
    fn prompts_list_names_both_workflows_with_their_arguments() {
        let prompts = prompts_list_result();
        let names: Vec<&str> = prompts["prompts"]
            .as_array()
            .expect("prompts array")
            .iter()
            .filter_map(|prompt| prompt.get("name").and_then(|name| name.as_str()))
            .collect();

        assert_eq!(names, vec!["review_sessions_for_archiving", "find_session"]);

        let find = &prompts["prompts"][1];
        assert_eq!(find["arguments"][0]["name"], "topic");
        assert_eq!(find["arguments"][0]["required"], json!(true));
        assert_eq!(find["arguments"][1]["required"], json!(false));
    }

    fn prompt_text(params: Value) -> String {
        prompts_get_result(&params).expect("prompt")["messages"][0]["content"]["text"]
            .as_str()
            .expect("text")
            .to_string()
    }

    #[test]
    fn archiving_prompt_defaults_the_idle_window_and_never_archives_by_itself() {
        let text = prompt_text(json!({ "name": "review_sessions_for_archiving" }));

        assert!(text.contains("idleForDays: 14"));
        assert!(!text.contains("projectId:"));
        assert!(text.contains("Archive nothing yet"));
    }

    #[test]
    fn archiving_prompt_substitutes_the_project_and_the_idle_window() {
        let text = prompt_text(json!({
            "name": "review_sessions_for_archiving",
            "arguments": { "projectId": "p1", "idleForDays": 30 },
        }));

        assert!(text.contains("in project p1"));
        assert!(text.contains("idleForDays: 30"));
        assert!(text.contains("projectId: \"p1\""));
    }

    #[test]
    fn find_session_prompt_needs_a_topic() {
        let text = prompt_text(json!({
            "name": "find_session",
            "arguments": { "topic": "login redirect" },
        }));
        assert!(text.contains("query: \"login redirect\""));

        let error = prompts_get_result(&json!({ "name": "find_session" })).unwrap_err();
        assert_eq!(error.code, -32602);
        assert!(error.message.contains("topic"));
    }

    #[test]
    fn an_unknown_prompt_is_an_invalid_params_error() {
        let error = prompts_get_result(&json!({ "name": "nope" })).unwrap_err();

        assert_eq!(error.code, -32602);
        assert!(error.message.contains("Unknown prompt"));
    }

    #[test]
    fn role_argument_parses_and_rejects() {
        assert_eq!(
            parse_message_role_arg(&json!({})).unwrap(),
            MessageRoleFilter::All
        );
        assert_eq!(
            parse_message_role_arg(&json!({ "role": "user" })).unwrap(),
            MessageRoleFilter::User
        );
        assert_eq!(
            parse_message_role_arg(&json!({ "role": "assistant" })).unwrap(),
            MessageRoleFilter::Assistant
        );
        assert_eq!(
            parse_message_role_arg(&json!({ "role": "tool" }))
                .unwrap_err()
                .code,
            -32602
        );
    }

    fn assistant_message(text: &str) -> crate::chat::types::ChatMessage {
        crate::chat::types::ChatMessage {
            id: "m1".to_string(),
            role: crate::chat::types::MessageRole::Assistant,
            content: text.to_string(),
            timestamp: 42,
            ..Default::default()
        }
    }

    #[test]
    fn shaped_messages_report_tool_call_counts_not_payloads() {
        let mut message = assistant_message("Edited the router.");
        message.tool_calls = vec![crate::chat::types::ToolCall {
            id: "t1".to_string(),
            name: "Edit".to_string(),
            input: json!({ "file_path": "/secret/very/long/path.rs" }),
            output: Some("a".repeat(50_000)),
            parent_tool_use_id: None,
        }];

        let shaped = shape_message(&message, false, None);
        assert_eq!(shaped["toolCalls"], json!(1));
        assert!(!shaped.to_string().contains("path.rs"));

        let without = shape_message(&message, true, None);
        assert!(without.get("toolCalls").is_none());
    }

    #[test]
    fn shaped_messages_prefer_text_blocks_and_drop_thinking() {
        let mut message = assistant_message("stale content");
        message.content_blocks = vec![
            crate::chat::types::ContentBlock::Thinking {
                thinking: "private reasoning".to_string(),
            },
            crate::chat::types::ContentBlock::Text {
                text: "the answer".to_string(),
            },
        ];

        let shaped = shape_message(&message, false, None);

        assert_eq!(shaped["text"], "the answer");
        assert!(!shaped.to_string().contains("private reasoning"));
    }

    #[test]
    fn max_chars_per_message_cuts_on_a_char_boundary_and_says_so() {
        let message = assistant_message("日本語テキストです");

        let shaped = shape_message(&message, false, Some(100));
        assert!(shaped.get("truncated").is_none());

        let shaped = shape_message(&message, false, Some(3));
        assert_eq!(shaped["text"], "日本語…");
        assert_eq!(shaped["truncated"], json!(true));
    }

    #[test]
    fn overview_args_default_to_a_cheap_recent_listing() {
        let options = parse_session_overview_args(&json!({})).unwrap();

        assert_eq!(options.sort, crate::chat::overview::OverviewSort::Recent);
        assert_eq!(options.limit, 100);
        assert_eq!(options.offset, 0);
        assert!(!options.include_recap);
        assert!(!options.include_open_work);
        assert!(!options.include_archived);
        assert!(options.statuses.is_empty());
    }

    #[test]
    fn overview_args_accept_a_bare_status_string() {
        let options = parse_session_overview_args(&json!({ "status": "idle" })).unwrap();
        assert_eq!(options.statuses, vec!["idle".to_string()]);

        let options = parse_session_overview_args(&json!({ "status": ["idle", "error"] })).unwrap();
        assert_eq!(
            options.statuses,
            vec!["idle".to_string(), "error".to_string()]
        );
    }

    #[test]
    fn overview_args_reject_an_unknown_status_or_sort() {
        let error = parse_session_overview_args(&json!({ "status": "completed" })).unwrap_err();
        assert_eq!(error.code, -32602);
        // "completed" is a manual status, not a run state; say what is allowed.
        assert!(error.message.contains("idle"));

        let error = parse_session_overview_args(&json!({ "sort": "oldest" })).unwrap_err();
        assert_eq!(error.code, -32602);
    }

    #[test]
    fn overview_args_clamp_the_limit() {
        assert_eq!(
            parse_session_overview_args(&json!({ "limit": 5000 }))
                .unwrap()
                .limit,
            100
        );
        assert_eq!(
            parse_session_overview_args(&json!({ "limit": 0 }))
                .unwrap()
                .limit,
            1
        );
    }

    #[test]
    fn search_results_are_camel_case_and_omit_empty_fields() {
        let response = crate::chat::search::SessionSearchResponse {
            hits: vec![
                crate::chat::search::SessionSearchHit {
                    session_id: "s1".to_string(),
                    session_name: "Fix login redirect".to_string(),
                    project_id: "p1".to_string(),
                    project_name: "jean".to_string(),
                    worktree_id: "w1".to_string(),
                    worktree_name: "fuzzy-tiger".to_string(),
                    worktree_path: "/tmp/w1".to_string(),
                    snippet: "…the redirect loop…".to_string(),
                    message_id: Some("m1".to_string()),
                    match_count: 3,
                    updated_at: 100,
                    name_match: false,
                    device_name: None,
                    instance_id: None,
                },
                crate::chat::search::SessionSearchHit {
                    session_id: "s2".to_string(),
                    session_name: "redirect notes".to_string(),
                    project_id: "p1".to_string(),
                    project_name: "jean".to_string(),
                    worktree_id: "w1".to_string(),
                    worktree_name: "fuzzy-tiger".to_string(),
                    worktree_path: "/tmp/w1".to_string(),
                    snippet: String::new(),
                    message_id: None,
                    match_count: 0,
                    updated_at: 90,
                    name_match: true,
                    device_name: None,
                    instance_id: None,
                },
            ],
            truncated: true,
        };

        let result = search_sessions_result(&response);

        assert_eq!(result["truncated"], json!(true));
        assert_eq!(result["results"][0]["sessionId"], "s1");
        assert_eq!(result["results"][0]["matchCount"], 3);
        assert!(result["results"][0].get("nameMatch").is_none());
        // The worktree path is noise; the other tools take the id.
        assert!(result["results"][0].get("worktreePath").is_none());

        assert_eq!(result["results"][1]["nameMatch"], json!(true));
        assert!(result["results"][1].get("snippet").is_none());
        assert!(result["results"][1].get("messageId").is_none());
        assert!(result["results"][0].get("device").is_none());
    }

    #[test]
    fn remote_search_results_name_the_device_and_drop_the_link() {
        let response = crate::chat::search::SessionSearchResponse {
            hits: vec![crate::chat::search::SessionSearchHit {
                session_id: "s9".to_string(),
                session_name: "Backup design".to_string(),
                project_id: "p1".to_string(),
                project_name: "jean".to_string(),
                worktree_id: "w9".to_string(),
                worktree_name: "elsewhere".to_string(),
                worktree_path: String::new(),
                snippet: "…sync folder…".to_string(),
                message_id: Some("m9".to_string()),
                match_count: 1,
                updated_at: 100,
                name_match: false,
                device_name: Some("Mac 2".to_string()),
                instance_id: Some("other".to_string()),
            }],
            truncated: false,
        };

        let result = search_sessions_result(&response);

        assert_eq!(result["results"][0]["device"], "Mac 2");
        assert!(result["results"][0].get("link").is_none());
        assert!(result["results"][0]["note"]
            .as_str()
            .unwrap()
            .contains("Mac 2"));
    }

    /// A data directory with one session whose three user prompts live in
    /// metadata and whose run logs were never written.
    fn session_with_prompts_but_no_run_logs() -> (tempfile::TempDir, AppHandle) {
        let temp = tempfile::tempdir().unwrap();
        let app = AppHandle::new(temp.path().into(), temp.path().into()).unwrap();

        crate::chat::storage::with_sessions_mut(&app, "", "mcp-read-wt", |stored| {
            stored.sessions.clear();
            let mut session = crate::chat::types::Session::new(
                "reader".to_string(),
                0,
                crate::chat::types::Backend::Claude,
            );
            session.id = "mcp-read-s1".to_string();
            stored.sessions.push(session);
            Ok(())
        })
        .unwrap();

        crate::chat::storage::with_existing_metadata_mut(&app, "mcp-read-s1", |metadata| {
            for index in 0..3 {
                metadata.runs.push(
                    serde_json::from_value(json!({
                        "run_id": format!("run-{index}"),
                        "user_message_id": format!("u{index}"),
                        "user_message": format!("prompt {index}"),
                        "started_at": index,
                        "status": "completed",
                        "assistant_message_id": format!("a{index}"),
                    }))
                    .unwrap(),
                );
            }
        })
        .unwrap();

        (temp, app)
    }

    /// The same session, plus a run log for the last run so the assistant side
    /// has something to parse.
    fn session_with_one_assistant_reply() -> (tempfile::TempDir, AppHandle) {
        let (temp, app) = session_with_prompts_but_no_run_logs();
        let path = crate::chat::run_log::get_run_log_path(&app, "mcp-read-s1", "run-2").unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let line = json!({
            "type": "assistant",
            "message": { "content": [{ "type": "text", "text": "The answer." }] },
        });
        std::fs::write(&path, format!("{line}\n")).unwrap();
        (temp, app)
    }

    #[test]
    fn reading_every_role_returns_the_parsed_conversation() {
        let (_temp, app) = session_with_one_assistant_reply();

        let result =
            read_session_messages(&app, "mcp-read-s1", 50, MessageRoleFilter::All, false, None)
                .unwrap();

        let messages = result["messages"].as_array().unwrap();
        let roles: Vec<&str> = messages
            .iter()
            .map(|m| m["role"].as_str().unwrap())
            .collect();
        // Chronological, as the description now says.
        assert_eq!(roles.last(), Some(&"assistant"));
        assert_eq!(messages.last().unwrap()["text"], "The answer.");
        assert!(roles.contains(&"user"));
    }

    #[test]
    fn the_assistant_filter_drops_the_prompts() {
        let (_temp, app) = session_with_one_assistant_reply();

        let result = read_session_messages(
            &app,
            "mcp-read-s1",
            50,
            MessageRoleFilter::Assistant,
            false,
            None,
        )
        .unwrap();

        let messages = result["messages"].as_array().unwrap();
        assert!(messages
            .iter()
            .all(|message| message["role"] == "assistant"));
        // Three runs, so three assistant turns. The two whose run log is gone
        // come back as the same explicit note the chat window shows: an agent
        // has to see that a turn happened and its output was lost, not
        // silently miss the turn.
        assert_eq!(messages.len(), 3);
        assert!(messages[0]["text"]
            .as_str()
            .expect("text")
            .contains("not captured"));
        assert_eq!(messages[2]["text"], "The answer.");
    }

    #[test]
    fn reading_user_prompts_never_opens_a_run_log() {
        // The run logs do not exist on disk at all, so a path that parsed them
        // would come back empty. The prompts live on the run entries.
        let (_temp, app) = session_with_prompts_but_no_run_logs();

        let result = read_session_messages(
            &app,
            "mcp-read-s1",
            50,
            MessageRoleFilter::User,
            false,
            None,
        )
        .unwrap();

        assert_eq!(result["worktreeId"], "mcp-read-wt");
        assert_eq!(result["totalRuns"], 3);
        assert_eq!(result["returned"], 3);
        assert_eq!(result["messages"][0]["text"], "prompt 0");
        assert_eq!(result["messages"][0]["role"], "user");
        assert_eq!(result["messages"][2]["text"], "prompt 2");
    }

    #[test]
    fn the_limit_counts_messages_from_the_end_of_the_session() {
        let (_temp, app) = session_with_prompts_but_no_run_logs();

        let result =
            read_session_messages(&app, "mcp-read-s1", 2, MessageRoleFilter::User, false, None)
                .unwrap();

        assert_eq!(result["returned"], 2);
        assert_eq!(result["messages"][0]["text"], "prompt 1");
        assert_eq!(result["messages"][1]["text"], "prompt 2");
    }

    #[test]
    fn user_prompts_honour_max_chars_per_message() {
        let (_temp, app) = session_with_prompts_but_no_run_logs();

        let result = read_session_messages(
            &app,
            "mcp-read-s1",
            1,
            MessageRoleFilter::User,
            false,
            Some(100),
        )
        .unwrap();
        assert!(result["messages"][0].get("truncated").is_none());

        let result = read_session_messages(
            &app,
            "mcp-read-s1",
            1,
            MessageRoleFilter::User,
            false,
            Some(3),
        )
        .unwrap();
        assert_eq!(result["messages"][0]["text"], "pro…");
        assert_eq!(result["messages"][0]["truncated"], json!(true));
    }

    #[test]
    fn an_unknown_session_id_is_an_invalid_params_error() {
        let (_temp, app) = session_with_prompts_but_no_run_logs();

        let error = read_session_messages(&app, "nope", 50, MessageRoleFilter::All, false, None)
            .unwrap_err();

        assert_eq!(error.code, -32602);
        assert!(error.message.contains("Unknown sessionId"));
    }
    #[test]
    fn the_protocol_router_answers_prompts_without_touching_the_app() {
        // The stdio child proxies tools/call to the app over a socket, but the
        // prompts are static, so it must answer them by itself.
        let never_called =
            |_: ToolCallRequest| -> Result<Value, String> { panic!("no tool call expected") };

        let listed = handle_protocol_message(
            json!({ "jsonrpc": "2.0", "id": 1, "method": "prompts/list" }),
            McpRole::Full,
            never_called,
        )
        .expect("a response");
        assert_eq!(
            listed["result"]["prompts"][0]["name"],
            "review_sessions_for_archiving"
        );

        let fetched = handle_protocol_message(
            json!({
                "jsonrpc": "2.0", "id": 2, "method": "prompts/get",
                "params": { "name": "find_session", "arguments": { "topic": "redirect" } },
            }),
            McpRole::Full,
            never_called,
        )
        .expect("a response");
        assert!(fetched["result"]["messages"][0]["content"]["text"]
            .as_str()
            .expect("text")
            .contains("redirect"));

        let failed = handle_protocol_message(
            json!({
                "jsonrpc": "2.0", "id": 3, "method": "prompts/get",
                "params": { "name": "nope" },
            }),
            McpRole::Full,
            never_called,
        )
        .expect("a response");
        assert_eq!(failed["error"]["code"], -32602);
    }

    /// Run a tool on a thread with room for `dispatch_command`'s future.
    fn call_big_stack(app: &AppHandle, name: &str, args: Value) -> Result<Value, ToolError> {
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(32 * 1024 * 1024)
                .spawn_scoped(scope, || call(app, name, args))
                .unwrap()
                .join()
                .unwrap()
        })
    }

    /// Finish one Claude run on `tool-s1` the way `send_chat_message` does:
    /// the CLI lines go to the run log, the error state folds them, then the
    /// error is recorded and the run completed.
    fn finish_claude_run(
        app: &AppHandle,
        prompt: &str,
        lines: &[&str],
        cancel: bool,
    ) -> crate::chat::types::RunEntry {
        use crate::chat::claude::{merge_limit_hit, ClaudeRunErrorState};
        // The run entry `start_run` writes, without its argument list.
        let run_id = format!("run-{prompt}");
        crate::chat::storage::with_existing_metadata_mut(app, "tool-s1", |metadata| {
            metadata.runs.push(
                serde_json::from_value(json!({
                    "run_id": run_id,
                    "user_message_id": format!("user-{prompt}"),
                    "user_message": prompt,
                    "model": "claude-opus-4-8",
                    "backend": "claude",
                    "started_at": 1,
                    "status": "running",
                }))
                .unwrap(),
            );
        })
        .unwrap();
        let path = crate::chat::run_log::get_run_log_path(app, "tool-s1", &run_id).unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut log = String::new();
        let mut state = ClaudeRunErrorState::default();
        let mut limit_hit = None;
        for line in lines {
            let value: Value = serde_json::from_str(line).unwrap();
            state.observe(&value);
            merge_limit_hit(&mut limit_hit, &value);
            log.push_str(line);
            log.push('\n');
        }
        std::fs::write(&path, log).unwrap();
        let mut writer =
            crate::chat::run_log::RunLogWriter::resume(app, "tool-s1", &run_id).unwrap();
        if cancel {
            writer.cancel(None, None).unwrap();
        } else {
            crate::chat::backend_health::record_run_end(
                app,
                &crate::chat::types::Backend::Claude,
                "tool-s1",
                state.run_error.as_ref(),
            );
            if let Some(error) = state.run_error.clone() {
                writer.set_run_error(error).unwrap();
            }
            writer
                .complete(&format!("assistant-{prompt}"), None, None, limit_hit)
                .unwrap();
        }
        crate::chat::storage::load_metadata(app, "tool-s1")
            .unwrap()
            .unwrap()
            .runs
            .last()
            .unwrap()
            .clone()
    }

    /// Real-shaped stdout of a Claude run whose login expired (#165).
    const AUTH_FAILED_LINES: [&str; 2] = [
        r#"{"type":"assistant","message":{"id":"m1","model":"<synthetic>","role":"assistant","type":"message","content":[{"type":"text","text":"Failed to authenticate: this login reached its time limit and cannot be renewed."}]},"parent_tool_use_id":null,"session_id":"c1","error":"authentication_failed","is_api_error_message":true}"#,
        r#"{"type":"result","subtype":"success","is_error":true,"api_error_status":401,"num_turns":1,"result":"Failed to authenticate: this login reached its time limit and cannot be renewed.","session_id":"c1","terminal_reason":"api_error"}"#,
    ];

    #[test]
    fn an_auth_failure_is_visible_to_every_mcp_reader() {
        let (_temp, app) = tool_fixture();
        let run = finish_claude_run(&app, "go", &AUTH_FAILED_LINES, false);
        assert_eq!(
            run.run_error.as_ref().map(|e| &e.kind),
            Some(&crate::chat::types::RunErrorKind::AuthFailed)
        );

        let status = call_big_stack(
            &app,
            "get_session_status",
            json!({ "sessionId": "tool-s1" }),
        )
        .unwrap();
        assert_eq!(status["status"], "error");
        assert_eq!(status["latestRun"]["status"], "error");
        assert_eq!(status["latestRun"]["error"]["kind"], "auth_failed");
        assert!(status["latestRun"]["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Failed to authenticate"));

        // The error takes the dropped reply's place, so the count matches.
        let read =
            read_session_messages(&app, "tool-s1", 50, MessageRoleFilter::All, true, None).unwrap();
        let roles: Vec<&str> = read["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["role"].as_str().unwrap())
            .collect();
        assert_eq!(roles, ["user", "error"]);
        assert_eq!(read["messages"][1]["errorKind"], "auth_failed");
        assert!(read["messages"][1]["text"]
            .as_str()
            .unwrap()
            .contains("cannot be renewed"));
        let listed = call_big_stack(&app, "list_all_sessions", json!({})).unwrap();
        assert_eq!(listed["sessions"][0]["messageCount"], read["returned"]);
        assert_eq!(listed["sessions"][0]["status"], "error");
        assert!(listed["sessions"][0]["error"]
            .as_str()
            .unwrap()
            .contains("Failed to authenticate"));

        // The role filter still filters.
        let users =
            read_session_messages(&app, "tool-s1", 50, MessageRoleFilter::User, false, None)
                .unwrap();
        assert_eq!(users["returned"], 1);
        assert_eq!(users["messages"][0]["role"], "user");
        let replies = read_session_messages(
            &app,
            "tool-s1",
            50,
            MessageRoleFilter::Assistant,
            false,
            None,
        )
        .unwrap();
        assert_eq!(replies["returned"], 0);
        let errors =
            read_session_messages(&app, "tool-s1", 50, MessageRoleFilter::Error, false, None)
                .unwrap();
        assert_eq!(errors["returned"], 1);
        assert_eq!(errors["messages"][0]["role"], "error");

        // A scheduled run that ended like this is reported as failed.
        assert!(
            crate::chat::finished_run_error(&app, "tool-s1", "assistant-go")
                .unwrap()
                .contains("cannot be renewed")
        );

        // get_usage names the login problem without a model call.
        let mut errors = serde_json::Map::new();
        add_login_issue(&app, &mut errors);
        assert_eq!(errors["claude"]["kind"], "auth_failed");
        assert_eq!(errors["claude"]["sessionId"], "tool-s1");

        // A later clean run clears it and the session is idle again.
        let ok = [
            r#"{"type":"assistant","message":{"id":"m2","model":"claude-opus-4-8","role":"assistant","content":[{"type":"text","text":"Done."}]},"parent_tool_use_id":null,"session_id":"c1"}"#,
            r#"{"type":"result","subtype":"success","is_error":false,"result":"Done.","session_id":"c1"}"#,
        ];
        finish_claude_run(&app, "again", &ok, false);
        let mut errors = serde_json::Map::new();
        add_login_issue(&app, &mut errors);
        assert!(errors.is_empty());
        let status = call_big_stack(
            &app,
            "get_session_status",
            json!({ "sessionId": "tool-s1" }),
        )
        .unwrap();
        assert_eq!(status["status"], "idle");
        assert!(status["latestRun"].get("error").is_none());
    }

    #[test]
    fn a_usage_limit_and_a_cancel_keep_their_own_states() {
        let (_temp, app) = tool_fixture();
        let limit = [
            r#"{"type":"assistant","message":{"id":"m1","model":"<synthetic>","role":"assistant","content":[{"type":"text","text":"You've hit your session limit"}]},"parent_tool_use_id":null,"session_id":"c1","error":"rate_limit","api_error":"usage_limit_reached"}"#,
            r#"{"type":"result","subtype":"success","is_error":true,"api_error_status":429,"result":"You've hit your session limit","session_id":"c1"}"#,
        ];
        let run = finish_claude_run(&app, "limit", &limit, false);
        assert!(run.limit_hit.is_some());
        assert!(run.run_error.is_none());
        let status = call_big_stack(
            &app,
            "get_session_status",
            json!({ "sessionId": "tool-s1" }),
        )
        .unwrap();
        assert_eq!(status["status"], "idle");
        assert_eq!(status["latestRun"]["status"], "completed");
        assert!(status["latestRun"]["limitHit"].is_object());

        finish_claude_run(&app, "stop", &[], true);
        let status = call_big_stack(
            &app,
            "get_session_status",
            json!({ "sessionId": "tool-s1" }),
        )
        .unwrap();
        assert_eq!(status["status"], "cancelled");
        assert_eq!(status["latestRun"]["status"], "cancelled");
    }

    #[test]
    fn old_usage_says_it_is_stale() {
        let mut result = serde_json::Map::new();
        result.insert("claude".into(), json!({ "fetchedAt": 1_000 }));
        result.insert("codex".into(), json!({ "fetchedAt": 10_000 }));
        result.insert(
            "claude_accounts".into(),
            json!([{ "usage": { "fetchedAt": 1_000 } }, { "usage": null }]),
        );
        mark_stale_usage(&mut result, 10_000);
        assert_eq!(result["claude"]["stale"], true);
        assert_eq!(result["claude"]["ageSeconds"], 9_000);
        assert!(result["codex"].get("stale").is_none());
        assert_eq!(result["claude_accounts"][0]["usage"]["stale"], true);
    }

    /// The active account's usage found a failed login: `errors.claude` is
    /// set before any run failed; a run record wins (#171).
    #[test]
    fn get_usage_reports_a_usage_auth_error_unless_a_run_failed() {
        let temp = tempfile::tempdir().unwrap();
        let app = AppHandle::new(temp.path().into(), temp.path().into()).unwrap();
        let mut result = serde_json::Map::new();
        result.insert(
            "claude".into(),
            json!({
                "fetchedAt": 1_000,
                "authError": { "kind": "auth_failed", "message": "Claude token expired." }
            }),
        );

        let mut errors = serde_json::Map::new();
        add_login_issue(&app, &mut errors);
        add_usage_login_issue(&result, &mut errors);
        assert_eq!(errors["claude"]["kind"], "auth_failed");
        assert_eq!(errors["claude"]["message"], "Claude token expired.");
        assert_eq!(errors["claude"]["source"], "usage");

        // Clean usage: no error.
        let clean = serde_json::Map::from_iter([("claude".to_string(), json!({ "fetchedAt": 1 }))]);
        let mut errors = serde_json::Map::new();
        add_login_issue(&app, &mut errors);
        add_usage_login_issue(&clean, &mut errors);
        assert!(errors.is_empty());

        // A failed run was recorded: its record wins.
        crate::chat::backend_health::record_run_end(
            &app,
            &crate::chat::types::Backend::Claude,
            "s1",
            Some(&crate::chat::types::RunError {
                kind: crate::chat::types::RunErrorKind::AuthFailed,
                message: "Failed to authenticate".to_string(),
                retry_message: None,
            }),
        );
        let mut errors = serde_json::Map::new();
        add_login_issue(&app, &mut errors);
        add_usage_login_issue(&result, &mut errors);
        assert_eq!(errors["claude"]["sessionId"], "s1");
        assert!(errors["claude"].get("source").is_none());
    }

    /// A data directory with one project, one worktree and one session named
    /// "redirect notes".
    fn tool_fixture() -> (tempfile::TempDir, AppHandle) {
        let temp = tempfile::tempdir().unwrap();
        let app = AppHandle::new(temp.path().into(), temp.path().into()).unwrap();
        let worktree_path = temp.path().join("tool-wt");
        std::fs::create_dir_all(&worktree_path).unwrap();

        let data: crate::projects::types::ProjectsData = serde_json::from_value(json!({
            "projects": [{
                "id": "tool-p1",
                "name": "jean",
                "path": temp.path().join("repo"),
                "default_branch": "main",
                "added_at": 0,
                "order": 0,
            }],
            "worktrees": [{
                "id": "tool-wt",
                "project_id": "tool-p1",
                "name": "fuzzy-tiger",
                "path": worktree_path,
                "branch": "feature",
                "created_at": 0,
            }],
        }))
        .unwrap();
        crate::projects::storage::save_projects_data(&app, &data).unwrap();

        crate::chat::storage::with_sessions_mut(&app, "", "tool-wt", |stored| {
            stored.sessions.clear();
            let mut session = crate::chat::types::Session::new(
                "redirect notes".to_string(),
                0,
                crate::chat::types::Backend::Claude,
            );
            session.id = "tool-s1".to_string();
            stored.sessions.push(session);
            Ok(())
        })
        .unwrap();

        (temp, app)
    }

    fn call(app: &AppHandle, name: &str, args: Value) -> Result<Value, ToolError> {
        call_as(app, name, args, "anon")
    }

    #[test]
    fn list_all_sessions_returns_one_camel_case_page() {
        let (_temp, app) = tool_fixture();

        let result = call(&app, "list_all_sessions", json!({})).unwrap();

        assert_eq!(result["total"], 1);
        assert_eq!(result["truncated"], json!(false));
        assert!(result.get("nextOffset").is_none());
        let session = &result["sessions"][0];
        assert_eq!(session["id"], "tool-s1");
        assert_eq!(session["projectName"], "jean");
        assert_eq!(session["worktreeName"], "fuzzy-tiger");
        assert_eq!(session["status"], "idle");
        assert_eq!(session["link"], "splitkick://session/tool-s1");
        // Nothing opted in, so nothing expensive was read.
        assert!(session.get("lastRecap").is_none());
        assert!(session.get("openWork").is_none());
    }

    #[test]
    fn search_sessions_matches_the_session_name() {
        let (_temp, app) = tool_fixture();

        let result = call(&app, "search_sessions", json!({ "query": "redirect" })).unwrap();

        assert_eq!(result["truncated"], json!(false));
        assert_eq!(result["results"][0]["sessionId"], "tool-s1");
        assert_eq!(result["results"][0]["nameMatch"], json!(true));
        assert_eq!(result["results"][0]["link"], "splitkick://session/tool-s1");
    }

    #[test]
    fn follow_up_tools_add_list_edit_and_remove() {
        let (_temp, app) = tool_fixture();
        crate::chat::storage::save_metadata(
            &app,
            &crate::chat::types::SessionMetadata::new(
                "tool-s1".to_string(),
                "tool-wt".to_string(),
                "redirect notes".to_string(),
                0,
            ),
        )
        .unwrap();
        let run = |name: &str, args: Value| {
            // dispatch_command's future is larger than a debug test thread's 2 MB stack.
            std::thread::scope(|scope| {
                std::thread::Builder::new()
                    .stack_size(32 * 1024 * 1024)
                    .spawn_scoped(scope, || {
                        tokio::runtime::Builder::new_current_thread()
                            .enable_all()
                            .build()
                            .unwrap()
                            .block_on(run_tool(&app, name, args, "tool-s1"))
                    })
                    .unwrap()
                    .join()
                    .unwrap()
            })
        };

        let added = run("add_follow_up", json!({ "text": "check the tests" })).unwrap();
        let id = added["followUp"]["id"].as_str().unwrap().to_string();

        let listed = run("list_follow_ups", json!({})).unwrap();
        assert_eq!(listed["followUps"][0]["id"], json!(id));
        assert_eq!(listed["followUps"][0]["text"], "check the tests");

        let edited = run(
            "edit_follow_up",
            json!({ "followUpId": id, "text": "check the e2e tests", "done": true }),
        )
        .unwrap();
        assert_eq!(edited["followUp"]["text"], "check the e2e tests");
        assert_eq!(edited["followUp"]["done"], true);

        // Nothing to change, and an unknown id, are errors, not silent no-ops.
        let empty = run("edit_follow_up", json!({ "followUpId": id })).unwrap_err();
        assert_eq!(empty.code, -32602);
        let unknown = run(
            "edit_follow_up",
            json!({ "followUpId": "nope", "done": true }),
        )
        .unwrap_err();
        assert_eq!(unknown.code, -32602);

        let removed = run(
            "edit_follow_up",
            json!({ "followUpId": id, "remove": true }),
        )
        .unwrap();
        assert_eq!(removed["removed"], true);
        let stored = crate::chat::storage::load_metadata(&app, "tool-s1")
            .unwrap()
            .unwrap();
        assert!(stored.follow_ups.is_empty());

        let tools = tool_registry();
        let edit = find_tool(&tools, "edit_follow_up");
        assert_eq!(edit["inputSchema"]["required"], json!(["followUpId"]));
        assert!(RATE_LIMITED_TOOLS.contains(&"edit_follow_up"));
        find_tool(&tools, "list_follow_ups");
        assert!(!RATE_LIMITED_TOOLS.contains(&"list_follow_ups"));
    }

    #[test]
    fn set_session_todo_marks_and_clears_and_list_all_sessions_shows_it() {
        let (_temp, app) = tool_fixture();
        crate::chat::storage::save_metadata(
            &app,
            &crate::chat::types::SessionMetadata::new(
                "tool-s1".to_string(),
                "tool-wt".to_string(),
                "redirect notes".to_string(),
                0,
            ),
        )
        .unwrap();
        let run = |args: Value, source: &str| {
            // dispatch_command's future is larger than a debug test thread's 2 MB stack.
            std::thread::scope(|scope| {
                std::thread::Builder::new()
                    .stack_size(32 * 1024 * 1024)
                    .spawn_scoped(scope, || {
                        tokio::runtime::Builder::new_current_thread()
                            .enable_all()
                            .build()
                            .unwrap()
                            .block_on(run_tool(&app, "set_session_todo", args, source))
                    })
                    .unwrap()
                    .join()
                    .unwrap()
            })
        };

        // No sessionId: the calling session is marked.
        let marked = run(json!({ "todo": true }), "tool-s1").unwrap();
        assert_eq!(marked["sessionId"], "tool-s1");
        let todo_at = marked["todoAt"].as_u64().expect("todoAt is set");
        let stored = crate::chat::storage::load_metadata(&app, "tool-s1")
            .unwrap()
            .unwrap();
        assert_eq!(stored.todo_at, Some(todo_at));

        let listed = call(&app, "list_all_sessions", json!({})).unwrap();
        assert_eq!(listed["sessions"][0]["todoAt"], json!(todo_at));

        let cleared = run(json!({ "sessionId": "tool-s1", "todo": false }), "anon").unwrap();
        assert_eq!(cleared["todoAt"], Value::Null);
        let listed = call(&app, "list_all_sessions", json!({})).unwrap();
        assert!(listed["sessions"][0].get("todoAt").is_none());
    }

    fn run_label_tool(app: &AppHandle, args: Value, source: &str) -> Result<Value, ToolError> {
        // dispatch_command's future is larger than a debug test thread's 2 MB stack.
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(32 * 1024 * 1024)
                .spawn_scoped(scope, || {
                    tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .unwrap()
                        .block_on(run_tool(app, "set_session_label", args, source))
                })
                .unwrap()
                .join()
                .unwrap()
        })
    }

    fn stored_session_label(app: &AppHandle) -> Option<LabelData> {
        crate::chat::storage::load_sessions(app, "", "tool-wt")
            .unwrap()
            .sessions
            .into_iter()
            .find(|session| session.id == "tool-s1")
            .and_then(|session| session.label)
    }

    #[test]
    fn set_session_label_sets_changes_and_clears_the_calling_session() {
        let (_temp, app) = tool_fixture();
        crate::chat::storage::save_metadata(
            &app,
            &crate::chat::types::SessionMetadata::new(
                "tool-s1".to_string(),
                "tool-wt".to_string(),
                "redirect notes".to_string(),
                0,
            ),
        )
        .unwrap();

        // No sessionId, no colour: the calling session gets the default colour.
        let set =
            run_label_tool(&app, json!({ "label": { "name": " Social " } }), "tool-s1").unwrap();
        assert_eq!(set["sessionId"], "tool-s1");
        assert_eq!(
            set["label"],
            json!({ "name": "Social", "color": DEFAULT_LABEL_COLOR })
        );
        let stored = stored_session_label(&app).expect("label stored");
        assert_eq!(stored.name, "Social");
        assert_eq!(stored.color, DEFAULT_LABEL_COLOR);
        let listed = call(&app, "list_all_sessions", json!({})).unwrap();
        assert_eq!(listed["sessions"][0]["label"], "Social");

        // An explicit colour changes it.
        let changed = run_label_tool(
            &app,
            json!({ "sessionId": "tool-s1", "label": { "name": "Social", "color": "#ec4899" } }),
            "anon",
        )
        .unwrap();
        assert_eq!(changed["label"]["color"], "#ec4899");
        assert_eq!(stored_session_label(&app).unwrap().color, "#ec4899");

        // A known name without a colour keeps that label's spelling and colour.
        let reused =
            run_label_tool(&app, json!({ "label": { "name": "social" } }), "tool-s1").unwrap();
        assert_eq!(
            reused["label"],
            json!({ "name": "Social", "color": "#ec4899" })
        );

        let cleared = run_label_tool(&app, json!({ "clear": true }), "tool-s1").unwrap();
        assert_eq!(cleared["label"], Value::Null);
        assert!(stored_session_label(&app).is_none());

        run_label_tool(&app, json!({ "label": { "name": "Social" } }), "tool-s1").unwrap();
        let cleared = run_label_tool(&app, json!({ "label": null }), "tool-s1").unwrap();
        assert_eq!(cleared["label"], Value::Null);
        assert!(stored_session_label(&app).is_none());
    }

    #[test]
    fn set_session_label_reuses_a_worktree_label_colour() {
        let (_temp, app) = tool_fixture();
        crate::chat::storage::save_metadata(
            &app,
            &crate::chat::types::SessionMetadata::new(
                "tool-s1".to_string(),
                "tool-wt".to_string(),
                "redirect notes".to_string(),
                0,
            ),
        )
        .unwrap();
        let mut data = crate::projects::storage::load_projects_data(&app).unwrap();
        data.worktrees[0].labels = vec![LabelData {
            name: "Marketing".to_string(),
            color: "#22c55e".to_string(),
            pinned: true,
        }];
        crate::projects::storage::save_projects_data(&app, &data).unwrap();

        let set =
            run_label_tool(&app, json!({ "label": { "name": "marketing" } }), "tool-s1").unwrap();
        assert_eq!(
            set["label"],
            json!({ "name": "Marketing", "color": "#22c55e" })
        );
    }

    #[test]
    fn set_session_label_refuses_bad_input_and_is_rate_limited() {
        let (_temp, app) = tool_fixture();
        let unknown = run_label_tool(
            &app,
            json!({ "sessionId": "nope", "label": { "name": "Social" } }),
            "anon",
        )
        .unwrap_err();
        assert!(
            unknown.message.contains("Unknown sessionId"),
            "{}",
            unknown.message
        );

        let no_context = run_label_tool(&app, json!({ "clear": true }), "anon").unwrap_err();
        assert!(no_context.message.contains("No Splitkick session context"));

        for args in [
            json!({}),
            json!({ "label": { "name": "  " } }),
            json!({ "label": { "name": "Social", "color": "pink" } }),
            json!({ "label": "Social" }),
        ] {
            let error = run_label_tool(&app, args.clone(), "tool-s1").unwrap_err();
            assert_eq!(error.code, -32602, "{args}");
        }

        let tools = tool_registry();
        let tool = find_tool(&tools, "set_session_label");
        assert!(tool["inputSchema"].get("required").is_none());
        assert!(RATE_LIMITED_TOOLS.contains(&"set_session_label"));
    }

    #[test]
    fn set_session_todo_needs_a_boolean_and_is_rate_limited() {
        let (_temp, app) = tool_fixture();
        let error = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(run_tool(
                &app,
                "set_session_todo",
                json!({ "todo": "yes" }),
                "tool-s1",
            ))
            .unwrap_err();
        assert_eq!(error.code, -32602);

        let tools = tool_registry();
        let tool = find_tool(&tools, "set_session_todo");
        assert_eq!(tool["inputSchema"]["required"], json!(["todo"]));
        assert!(RATE_LIMITED_TOOLS.contains(&"set_session_todo"));
    }

    #[test]
    fn get_current_context_links_the_session_worktree_and_project() {
        let (_temp, app) = tool_fixture();
        crate::chat::storage::save_metadata(
            &app,
            &crate::chat::types::SessionMetadata::new(
                "tool-s1".to_string(),
                "tool-wt".to_string(),
                "redirect notes".to_string(),
                0,
            ),
        )
        .unwrap();

        let result = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(run_tool(&app, "get_current_context", json!({}), "tool-s1"))
            .unwrap();

        assert_eq!(result["sessionLink"], "splitkick://session/tool-s1");
        assert_eq!(result["worktreeLink"], "splitkick://worktree/tool-wt");
        assert_eq!(result["projectLink"], "splitkick://project/tool-p1");
    }

    #[test]
    fn search_sessions_refuses_a_query_that_is_too_short() {
        let (_temp, app) = tool_fixture();

        // Silently returning nothing would read as "there is no such session".
        let error = call(&app, "search_sessions", json!({ "query": "re" })).unwrap_err();

        assert_eq!(error.code, -32602);
        assert!(error.message.contains("at least 3"));
    }

    #[test]
    fn call_tool_wraps_the_new_tools_as_mcp_text_content() {
        // run_tool returns bare JSON; call_tool is what an MCP client sees. It
        // also gates on the preference and on the rate limiter, so the whole
        // in-process chain is exercised here. A 32 MB stack, like the other
        // tests that reach dispatch_command: debug builds overflow the default.
        let (_temp, app) = tool_fixture();
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(32 * 1024 * 1024)
                .spawn_scoped(scope, || {
                    let runtime = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .unwrap();

                    for (name, args) in [
                        ("list_all_sessions", json!({})),
                        ("search_sessions", json!({ "query": "redirect" })),
                    ] {
                        let wrapped = runtime
                            .block_on(call_tool(&app, name, args, "anon", 0, McpRole::Full))
                            .unwrap_or_else(|e| panic!("{name}: {}", e.message));

                        assert_eq!(wrapped["isError"], json!(false));
                        assert_eq!(wrapped["content"][0]["type"], "text");
                        let text = wrapped["content"][0]["text"].as_str().expect("text");
                        let parsed: Value = serde_json::from_str(text).expect("valid JSON payload");
                        assert!(parsed.is_object(), "{name} returned {text}");
                    }
                })
                .unwrap()
                .join()
                .unwrap()
        });
    }

    #[test]
    fn schedule_tools_create_list_and_cancel() {
        let (_temp, app) = tool_fixture();

        let created = call_as(
            &app,
            "create_schedule",
            json!({ "prompt": "check the deploy", "at": "2096-01-01T09:00:00+01:00" }),
            "tool-s1",
        )
        .unwrap();
        let schedule = &created["schedule"];
        assert_eq!(schedule["origin"], "agent");
        assert_eq!(schedule["sessionId"], "tool-s1");
        assert_eq!(schedule["target"], "session");
        assert_eq!(
            schedule["fireAtUnix"],
            json!(
                chrono::DateTime::parse_from_rfc3339("2096-01-01T09:00:00+01:00")
                    .unwrap()
                    .timestamp()
            )
        );
        let id = schedule["id"].as_str().unwrap().to_string();

        let listed = call_as(
            &app,
            "list_schedules",
            json!({ "sessionId": "tool-s1" }),
            "tool-s1",
        )
        .unwrap();
        assert_eq!(listed["schedules"].as_array().unwrap().len(), 1);

        let repeat = call_as(
            &app,
            "create_schedule",
            json!({ "prompt": "nightly", "cron": "0 2 * * *", "tz": "Europe/Berlin", "worktreeId": "tool-wt" }),
            "tool-s1",
        )
        .unwrap();
        // MCP schedules never replace each other: the one-off is still there.
        assert_eq!(repeat["schedule"]["target"], "new_session");
        assert!(repeat.get("hint").is_none());
        assert_eq!(repeat["schedule"]["recurrence"]["tz"], "Europe/Berlin");
        let cancelled = call_as(
            &app,
            "cancel_schedule",
            json!({ "scheduleId": id }),
            "tool-s1",
        )
        .unwrap();
        assert_eq!(cancelled["cancelled"], json!(true));

        let repeat_id = repeat["schedule"]["id"].as_str().unwrap();
        let cancelled = call_as(
            &app,
            "cancel_schedule",
            json!({ "scheduleId": repeat_id }),
            "tool-s1",
        )
        .unwrap();
        assert_eq!(cancelled["cancelled"], json!(true));
    }

    // #144: `*/45` is created, but the result says it fires at :00 and :45.
    #[test]
    fn create_schedule_hints_at_an_uneven_minute_step() {
        let (_temp, app) = tool_fixture();
        let created = call_as(
            &app,
            "create_schedule",
            json!({ "prompt": "check", "cron": "*/45 * * * *", "tz": "UTC", "worktreeId": "tool-wt" }),
            // Not `tool-s1`: other tests count that session's schedules.
            "anon",
        )
        .unwrap();
        assert!(created["schedule"]["id"].is_string());
        let hint = created["hint"].as_str().expect("hint");
        assert!(hint.contains("minutes 0, 45 of every hour"), "{hint}");
        let id = created["schedule"]["id"].as_str().unwrap();
        crate::chat::schedules::delete(&app, id).unwrap();
    }

    #[test]
    fn create_schedule_from_outside_a_session_names_no_caller() {
        let (_temp, app) = tool_fixture();
        let created = call_as(
            &app,
            "create_schedule",
            json!({ "prompt": "p", "cron": "0 7 * * *", "tz": "UTC", "worktreeId": "tool-wt" }),
            "remote:unknown",
        )
        .unwrap();
        assert_eq!(created["schedule"]["sessionId"], "");
        assert_eq!(created["schedule"]["target"], "new_session");
    }

    #[test]
    fn create_schedule_rejects_bad_times() {
        let (_temp, app) = tool_fixture();
        for args in [
            json!({ "prompt": "p" }),
            json!({ "prompt": "p", "at": "tomorrow" }),
            json!({ "prompt": "p", "at": "2001-01-01T00:00:00Z" }),
            json!({ "prompt": "p", "cron": "not cron", "tz": "UTC" }),
        ] {
            assert!(
                call_as(&app, "create_schedule", args.clone(), "tool-s1").is_err(),
                "{args}"
            );
        }
    }

    // ------------------------------------------------------------------
    // Graph layer tools
    // ------------------------------------------------------------------

    fn block_on<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    fn call_as(app: &AppHandle, name: &str, args: Value, source: &str) -> Result<Value, ToolError> {
        // dispatch_command overflows the default test stack in debug builds.
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(32 * 1024 * 1024)
                .spawn_scoped(scope, || block_on(run_tool(app, name, args, source)))
                .unwrap()
                .join()
                .unwrap()
        })
    }

    fn save_role_profiles(app: &AppHandle, profiles: Vec<crate::RoleProfile>) {
        let prefs = crate::AppPreferences {
            role_profiles: profiles,
            ..Default::default()
        };
        let path = crate::get_preferences_path(app).unwrap();
        std::fs::write(path, serde_json::to_string(&prefs).unwrap()).unwrap();
    }

    fn role_profile(id: &str, permission: &str, persona: &str) -> crate::RoleProfile {
        crate::RoleProfile {
            id: id.into(),
            name: format!("Agent {id}"),
            color: String::new(),
            persona: persona.into(),
            permission: permission.into(),
            backend: None,
            model: None,
            default_serves: None,
        }
    }

    /// `tool_fixture` plus metadata for `tool-s1` with `permission`, and a
    /// graph with one node. Returns (temp, app, graph id, node id).
    fn graph_fixture(permission: Option<&str>) -> (tempfile::TempDir, AppHandle, String, String) {
        let (temp, app) = tool_fixture();
        let mut metadata = crate::chat::types::SessionMetadata::new(
            "tool-s1".to_string(),
            "tool-wt".to_string(),
            "redirect notes".to_string(),
            0,
        );
        metadata.graph_permission = permission.map(str::to_string);
        crate::chat::storage::save_metadata(&app, &metadata).unwrap();
        let path = temp
            .path()
            .join("roadmap.yml")
            .to_string_lossy()
            .to_string();
        let graph = block_on(crate::graphs::create_graph(
            app.clone(),
            "Roadmap".into(),
            "roadmap".into(),
            path,
        ))
        .unwrap();
        let node = crate::graphs::create_node(
            &app,
            &graph.id,
            NewGraphNode {
                title: "Graph support".into(),
                ..Default::default()
            },
            &crate::graphs::GraphActor::User,
            None,
        )
        .unwrap();
        (temp, app, graph.id, node.id)
    }

    #[test]
    fn graph_tool_schemas_are_registered_and_writes_rate_limited() {
        let tools = tool_registry();
        for name in [
            "list_graphs",
            "read_graph",
            "create_node",
            "update_node",
            "set_node_state",
            "send_request",
            "set_serves",
        ] {
            let tool = find_tool(&tools, name);
            assert!(tool["inputSchema"].is_object(), "{name}");
        }
        for name in ["create_node", "update_node", "set_node_state"] {
            let tool = find_tool(&tools, name);
            let required = tool["inputSchema"]["required"].as_array().unwrap();
            assert!(required.contains(&json!("why")), "{name} requires why");
            assert!(RATE_LIMITED_TOOLS.contains(&name));
        }
        assert!(RATE_LIMITED_TOOLS.contains(&"send_request"));
        assert!(RATE_LIMITED_TOOLS.contains(&"set_serves"));
        assert!(!RATE_LIMITED_TOOLS.contains(&"read_graph"));
        let create_session = find_tool(&tools, "create_session");
        assert!(create_session["inputSchema"]["properties"]["serves"].is_object());
        assert!(create_session["inputSchema"]["properties"]["roleId"].is_object());
    }

    #[test]
    fn graph_reads_work_for_anon() {
        let (_temp, app, graph_id, node_id) = graph_fixture(None);

        let list = call(&app, "list_graphs", json!({})).unwrap();
        assert_eq!(list["graphs"][0]["id"], json!(graph_id));

        let graph = call(&app, "read_graph", json!({ "graphId": graph_id })).unwrap();
        assert_eq!(graph["nodes"][0]["id"], json!(node_id));
        assert_eq!(
            graph["nodes"][0]["ref"],
            json!(format!("{graph_id}#{node_id}"))
        );
        assert_eq!(graph["nodes"][0]["state"], "proposed");
        assert!(graph["openRequests"].as_array().unwrap().is_empty());
    }

    #[test]
    fn graph_writes_are_refused_for_read_sessions() {
        let (_temp, app, graph_id, node_id) = graph_fixture(Some("read"));

        let error = call_as(
            &app,
            "update_node",
            json!({ "graphId": graph_id, "nodeId": node_id, "title": "X", "why": "test" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("'write'"), "{}", error.message);
        assert!(error
            .message
            .contains("raise this session's graph permission"));

        // anon is read too.
        let error = call(
            &app,
            "create_node",
            json!({ "graphId": graph_id, "title": "New", "why": "test" }),
        )
        .unwrap_err();
        assert!(error.message.contains("'write'"));
    }

    #[test]
    fn graph_writes_without_why_are_refused() {
        let (_temp, app, graph_id, node_id) = graph_fixture(Some("manage"));

        for (name, args) in [
            (
                "create_node",
                json!({ "graphId": graph_id, "title": "New" }),
            ),
            (
                "update_node",
                json!({ "graphId": graph_id, "nodeId": node_id, "title": "X", "why": "  " }),
            ),
            (
                "set_node_state",
                json!({ "graphId": graph_id, "nodeId": node_id, "state": "done" }),
            ),
        ] {
            let error = call_as(&app, name, args, "tool-s1").unwrap_err();
            assert!(error.message.contains("'why' is required"), "{name}");
        }
    }

    #[test]
    fn manage_only_states_are_refused_for_write_sessions() {
        let (_temp, app, graph_id, node_id) = graph_fixture(Some("write"));

        let error = call_as(
            &app,
            "set_node_state",
            json!({ "graphId": graph_id, "nodeId": node_id, "state": "done", "why": "shipped" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("'manage'"), "{}", error.message);

        let error = call_as(
            &app,
            "create_node",
            json!({ "graphId": graph_id, "title": "New", "state": "committed", "why": "x" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("'manage'"));

        // proposed is fine with write, and update_node works.
        call_as(
            &app,
            "set_node_state",
            json!({ "graphId": graph_id, "nodeId": node_id, "state": "proposed", "why": "x" }),
            "tool-s1",
        )
        .unwrap();
        let node = call_as(
            &app,
            "update_node",
            json!({
                "graphId": graph_id, "nodeId": node_id, "why": "track the quarter",
                "setProperties": { "quarter": "2027-Q1" },
                "addAttachments": [{ "kind": "issue", "value": "azeitler/splitkick#78" }],
            }),
            "tool-s1",
        )
        .unwrap();
        assert_eq!(node["properties"], json!([["quarter", "2027-Q1"]]));
        assert_eq!(node["attachments"][0]["kind"], "issue");
    }

    #[test]
    fn manage_session_creates_and_sets_state_as_itself() {
        let (_temp, app, graph_id, parent_id) = graph_fixture(Some("manage"));

        let node = call_as(
            &app,
            "create_node",
            json!({
                "graphId": graph_id, "title": "Child", "partOf": parent_id,
                "state": "committed", "why": "split the work",
            }),
            "tool-s1",
        )
        .unwrap();
        let child_id = node["id"].as_str().unwrap().to_string();
        assert_eq!(node["state"], "committed");
        assert_eq!(node["relations"][0]["kind"], "part-of");
        assert_eq!(node["ref"], json!(format!("{graph_id}#{child_id}")));

        call_as(
            &app,
            "set_node_state",
            json!({ "graphId": graph_id, "nodeId": child_id, "state": "done", "why": "merged" }),
            "tool-s1",
        )
        .unwrap();

        let changes = crate::graphs::changes::list_changes(&app, &graph_id).unwrap();
        let latest = &changes[0];
        assert_eq!(latest.action, "node.state");
        assert_eq!(latest.why.as_deref(), Some("merged"));
        assert_eq!(latest.actor.session_id(), Some("tool-s1"));
        assert_eq!(latest.actor.session_name(), Some("redirect notes"));

        let graph = call(&app, "read_graph", json!({ "graphId": graph_id })).unwrap();
        let parent = graph["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == json!(parent_id))
            .unwrap()
            .clone();
        assert_eq!(parent["progress"], "1/1");
    }

    #[test]
    fn send_request_creates_an_open_request() {
        let (_temp, app, graph_id, node_id) = graph_fixture(Some("write"));

        let request = call_as(
            &app,
            "send_request",
            json!({
                "graphId": graph_id, "nodeId": node_id, "kind": "accept-done",
                "title": "Done?", "evidence": ["PR #12 merged"],
            }),
            "tool-s1",
        )
        .unwrap();
        assert_eq!(request["status"], "open");
        assert_eq!(request["fromSessionId"], "tool-s1");
        assert_eq!(request["evidence"], json!(["PR #12 merged"]));

        let graph = call(&app, "read_graph", json!({ "graphId": graph_id })).unwrap();
        assert_eq!(graph["openRequests"][0]["kind"], "accept-done");

        let error = call_as(
            &app,
            "send_request",
            json!({ "graphId": graph_id, "nodeId": node_id, "kind": "nag", "title": "x" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("accept-done or decision"));
    }

    #[test]
    fn set_serves_validates_refs_and_writes_metadata() {
        let (_temp, app, graph_id, node_id) = graph_fixture(None);

        let error = call_as(
            &app,
            "set_serves",
            json!({ "serves": [format!("{graph_id}#nope00")] }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("has no node nope00"));
        let error = call_as(
            &app,
            "set_serves",
            json!({ "serves": ["unknown-graph"] }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("Invalid serves ref"));
        assert!(call(&app, "set_serves", json!({ "serves": [] })).is_err());

        let r = format!("{graph_id}#{node_id}");
        call_as(
            &app,
            "set_serves",
            json!({ "serves": [r.clone(), graph_id.clone()] }),
            "tool-s1",
        )
        .unwrap();
        let m = crate::chat::storage::load_metadata(&app, "tool-s1")
            .unwrap()
            .unwrap();
        assert_eq!(m.serves, vec![r, graph_id]);
    }

    /// A second session (`tool-s2`, "worker") in the fixture worktree.
    fn add_worker_session(app: &AppHandle, serves: &[String]) {
        let mut metadata = crate::chat::types::SessionMetadata::new(
            "tool-s2".to_string(),
            "tool-wt".to_string(),
            "worker".to_string(),
            1,
        );
        metadata.serves = serves.to_vec();
        crate::chat::storage::save_metadata(app, &metadata).unwrap();
    }

    fn serves_of(app: &AppHandle, session_id: &str) -> Vec<String> {
        crate::chat::storage::load_metadata(app, session_id)
            .unwrap()
            .unwrap()
            .serves
    }

    #[test]
    fn get_current_context_returns_serves_agent_and_permission() {
        let (_temp, app, graph_id, node_id) = graph_fixture(Some("write"));
        let r = format!("{graph_id}#{node_id}");
        call_as(
            &app,
            "set_serves",
            json!({ "serves": [r.clone()] }),
            "tool-s1",
        )
        .unwrap();

        let ctx = call_as(&app, "get_current_context", json!({}), "tool-s1").unwrap();

        assert_eq!(ctx["graphPermission"], "write");
        assert_eq!(ctx["roleId"], Value::Null);
        assert_eq!(
            ctx["serves"],
            json!([{
                "ref": r,
                "graphId": graph_id,
                "graphTitle": "Roadmap",
                "nodeId": node_id,
                "nodeTitle": "Graph support",
            }])
        );
    }

    #[test]
    fn set_serves_adds_removes_and_replaces() {
        let (_temp, app, graph_id, node_id) = graph_fixture(None);
        let r = format!("{graph_id}#{node_id}");

        let out = call_as(&app, "set_serves", json!({ "add": [r.clone()] }), "tool-s1").unwrap();
        assert_eq!(out["serves"], json!([r.clone()]));
        assert_eq!(out["refs"][0]["nodeTitle"], "Graph support");
        // Adding keeps the others; adding twice keeps one.
        let out = call_as(
            &app,
            "set_serves",
            json!({ "add": [graph_id.clone(), r.clone()] }),
            "tool-s1",
        )
        .unwrap();
        assert_eq!(out["serves"], json!([r.clone(), graph_id.clone()]));
        // Removing a ref that is not there is a no-op, and needs no valid ref.
        let out = call_as(
            &app,
            "set_serves",
            json!({ "remove": [r.clone(), "gone#abc123"] }),
            "tool-s1",
        )
        .unwrap();
        assert_eq!(out["serves"], json!([graph_id.clone()]));
        // An invalid added ref still fails and changes nothing.
        assert!(call_as(&app, "set_serves", json!({ "add": ["nope"] }), "tool-s1").is_err());
        assert_eq!(serves_of(&app, "tool-s1"), vec![graph_id.clone()]);
        // One mode per call.
        let error = call_as(
            &app,
            "set_serves",
            json!({ "serves": [r.clone()], "add": [r.clone()] }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("not both"));
        assert!(call_as(&app, "set_serves", json!({}), "tool-s1").is_err());
        // Replace, and [] clears.
        let out = call_as(
            &app,
            "set_serves",
            json!({ "serves": [r.clone()] }),
            "tool-s1",
        )
        .unwrap();
        assert_eq!(out["serves"], json!([r]));
        call_as(&app, "set_serves", json!({ "serves": [] }), "tool-s1").unwrap();
        assert!(serves_of(&app, "tool-s1").is_empty());
        // Own changes do not go into the change log.
        assert!(crate::graphs::changes::list_changes(&app, &graph_id)
            .unwrap()
            .iter()
            .all(|c| c.action != "session.serves"));
    }

    #[test]
    fn set_serves_for_another_session_needs_manage_and_reason() {
        let (_temp, app, graph_id, node_id) = graph_fixture(Some("write"));
        let r = format!("{graph_id}#{node_id}");
        add_worker_session(&app, &[graph_id.clone()]);

        let error = call_as(
            &app,
            "set_serves",
            json!({ "sessionId": "tool-s2", "add": [r.clone()], "reason": "x" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("needs graph permission 'manage'"));

        let mut m = crate::chat::storage::load_metadata(&app, "tool-s1")
            .unwrap()
            .unwrap();
        m.graph_permission = Some("manage".into());
        crate::chat::storage::save_metadata(&app, &m).unwrap();

        let error = call_as(
            &app,
            "set_serves",
            json!({ "sessionId": "tool-s2", "add": [r.clone()] }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("'reason' is required"));
        assert_eq!(serves_of(&app, "tool-s2"), vec![graph_id.clone()]);

        let out = call_as(
            &app,
            "set_serves",
            json!({
                "sessionId": "tool-s2",
                "add": [r.clone()],
                "remove": [graph_id.clone()],
                "reason": "Release work moves to the node",
            }),
            "tool-s1",
        )
        .unwrap();
        assert_eq!(out["sessionId"], "tool-s2");
        assert_eq!(out["serves"], json!([r.clone()]));
        assert_eq!(serves_of(&app, "tool-s2"), vec![r.clone()]);
        // The caller's own serves are untouched.
        assert!(serves_of(&app, "tool-s1").is_empty());

        let changes = crate::graphs::changes::list_changes(&app, &graph_id).unwrap();
        let change = changes
            .iter()
            .find(|c| c.action == "session.serves")
            .expect("serves change logged");
        assert_eq!(change.actor.session_id(), Some("tool-s1"));
        assert_eq!(
            change.why.as_deref(),
            Some("Release work moves to the node")
        );
        assert!(!change.seen, "shows in changes since you last looked");
        assert_eq!(
            change.serves,
            Some(ServesChange {
                session_id: "tool-s2".into(),
                session_name: "worker".into(),
                added: vec![r.clone()],
                removed: vec![graph_id.clone()],
            })
        );
        assert!(change
            .summary
            .contains("\"worker\" linked to Graph support"));
        assert!(change.summary.contains("unlinked from the whole graph"));

        crate::graphs::changes::revert_change(&app, &graph_id, &change.id).unwrap();
        assert_eq!(serves_of(&app, "tool-s2"), vec![graph_id.clone()]);
        let changes = crate::graphs::changes::list_changes(&app, &graph_id).unwrap();
        assert!(changes
            .iter()
            .any(|c| c.id == change.id && c.reverted_by.is_some()));
        assert!(changes.iter().any(|c| c.action == "revert"));
    }

    fn created_session_id(result: &Value) -> String {
        result["id"].as_str().expect("session id").to_string()
    }

    #[test]
    fn create_session_with_agent_sets_agent_and_permission() {
        let (_temp, app, graph_id, node_id) = graph_fixture(Some("manage"));
        save_role_profiles(&app, vec![role_profile("planner", "write", "Plan well.")]);
        let r = format!("{graph_id}#{node_id}");

        // dispatch_command's future is larger than a debug test thread's 2 MB stack.
        let session = std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(32 * 1024 * 1024)
                .spawn_scoped(scope, || {
                    call_as(
                        &app,
                        "create_session",
                        json!({ "worktreeId": "tool-wt", "roleId": "planner", "serves": [r.clone()] }),
                        "tool-s1",
                    )
                })
                .unwrap()
                .join()
                .unwrap()
        })
        .unwrap();
        let id = created_session_id(&session);
        let m = crate::chat::storage::load_metadata(&app, &id)
            .unwrap()
            .unwrap();
        assert_eq!(m.role_id.as_deref(), Some("planner"));
        assert_eq!(m.graph_permission.as_deref(), Some("write"));
        assert_eq!(m.serves, vec![r]);
        assert_eq!(
            crate::graphs::effective_permission(&app, &id),
            GraphPermission::Write
        );

        let error = call_as(
            &app,
            "create_session",
            json!({ "worktreeId": "tool-wt", "roleId": "ghost" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("Unknown roleId"));
    }

    // ---- Agents ----------------------------------------------------------

    /// Like `call_as`, on a big stack: these tools reach dispatch_command,
    /// whose future overflows a debug test thread's 2 MB stack.
    fn agent_call(
        app: &AppHandle,
        name: &str,
        args: Value,
        source: &str,
    ) -> Result<Value, ToolError> {
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(32 * 1024 * 1024)
                .spawn_scoped(scope, || block_on(run_tool(app, name, args, source)))
                .unwrap()
                .join()
                .unwrap()
        })
    }

    fn make_agent(app: &AppHandle, session_id: &str, name: &str, global: bool) -> String {
        block_on(crate::agents::make_session_agent(
            app.clone(),
            session_id.to_string(),
            name.to_string(),
            global,
        ))
        .unwrap()
        .id
    }

    #[test]
    fn send_to_agent_queues_into_the_agents_session() {
        let (_temp, app, _graph_id, _node_id) = graph_fixture(None);
        let agent_id = make_agent(&app, "tool-s1", "Release manager", false);

        let listed = agent_call(&app, "list_agents", json!({}), "anon").unwrap();
        assert_eq!(listed["agents"][0]["name"], "Release manager");
        assert_eq!(listed["agents"][0]["scope"], "project");
        assert_eq!(listed["agents"][0]["projectName"], "jean");
        assert_eq!(listed["agents"][0]["session"]["id"], "tool-s1");
        assert!(listed["agents"][0]["session"]["link"]
            .as_str()
            .unwrap()
            .contains("tool-s1"));

        // By name, any case, from outside a session.
        let sent = agent_call(
            &app,
            "send_to_agent",
            json!({ "agent": "release MANAGER", "message": "cut 1.5.23" }),
            "anon",
        )
        .unwrap();
        assert_eq!(sent["agentId"], agent_id);
        assert_eq!(sent["sessionId"], "tool-s1");
        assert_eq!(sent["queued"], true);
        let meta = crate::chat::storage::load_metadata(&app, "tool-s1")
            .unwrap()
            .unwrap();
        let queued = meta.queued_messages.last().expect("a queued message");
        assert_eq!(queued["message"], "cut 1.5.23");
        assert!(queued["id"].is_string());
        assert!(queued["pendingImages"].is_array());
    }

    /// #156: a message to a busy session is queued (and says so), stays in
    /// the persisted queue while the run goes on, and the backend drain takes
    /// it once the run ends — also with no window open on the session.
    #[cfg(unix)]
    #[test]
    fn send_chat_message_to_a_busy_session_queues_and_drains_after_the_run() {
        use std::os::unix::fs::PermissionsExt;
        let (temp, app) = tool_fixture();
        // Own session id: the process registry is global across tests.
        let sid = "busy-s156";
        crate::chat::storage::with_sessions_mut(&app, "", "tool-wt", |stored| {
            let mut session = crate::chat::types::Session::new(
                "busy worker".to_string(),
                1,
                crate::chat::types::Backend::Claude,
            );
            session.id = sid.to_string();
            stored.sessions.push(session);
            Ok(())
        })
        .unwrap();
        let mut metadata = crate::chat::types::SessionMetadata::new(
            sid.to_string(),
            "tool-wt".to_string(),
            "busy worker".to_string(),
            1,
        );
        metadata.selected_model = Some("claude-sonnet-4-6".to_string());
        crate::chat::storage::save_metadata(&app, &metadata).unwrap();
        let queue = || {
            crate::chat::storage::load_metadata(&app, sid)
                .unwrap()
                .unwrap()
                .queued_messages
        };

        // The queue drain is spawned on the current runtime: it must outlive
        // each call, with a big stack (send_chat_message's future, debug build).
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .thread_stack_size(32 * 1024 * 1024)
            .enable_all()
            .build()
            .unwrap();
        let send = |args: Value| {
            std::thread::scope(|scope| {
                std::thread::Builder::new()
                    .stack_size(32 * 1024 * 1024)
                    .spawn_scoped(scope, || {
                        rt.block_on(run_tool(&app, "send_chat_message", args, "tool-s1"))
                    })
                    .unwrap()
                    .join()
                    .unwrap()
            })
            .unwrap()
        };

        // A run is in progress (pid that does not exist; nothing is killed).
        assert!(crate::chat::registry::register_process(
            sid.to_string(),
            999_999
        ));
        let first = send(json!({ "sessionId": sid, "message": "also check the docs" }));
        let second = send(json!({
            "sessionId": sid,
            "message": "then commit",
            "model": "claude-opus-4-8",
            "executionMode": "yolo",
        }));
        assert_eq!(first["status"], "queued");
        assert_eq!(first["position"], 1);
        assert_eq!(second["status"], "queued");
        assert_eq!(second["position"], 2);

        // Persisted in the queue the app shows, with the turn's overrides.
        let queued = queue();
        assert_eq!(queued.len(), 2);
        assert_eq!(queued[0]["message"], "also check the docs");
        assert_eq!(queued[0]["model"], "claude-sonnet-4-6");
        assert!(queued[0]["id"].is_string());
        assert_eq!(queued[1]["model"], "claude-opus-4-8");
        assert_eq!(queued[1]["executionMode"], "yolo");

        // While the run goes on, the drain leaves the queue alone.
        let _runtime = rt.enter();
        let drain = || {
            crate::chat::trigger_backend_queue_drain(
                app.clone(),
                "tool-wt".to_string(),
                temp.path().join("tool-wt").to_string_lossy().to_string(),
                sid.to_string(),
            )
        };
        drain();
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert_eq!(queue().len(), 2);

        // The run ends. The drain takes the queued messages. The worktree
        // is made unreadable so each send stops before a CLI is started.
        crate::chat::registry::unregister_process(sid, 999_999);
        let wt = temp.path().join("tool-wt");
        std::fs::set_permissions(&wt, std::fs::Permissions::from_mode(0o000)).unwrap();
        drain();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !queue().is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        std::fs::set_permissions(&wt, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(
            queue().is_empty(),
            "the drain takes the queue after the run"
        );
    }

    #[test]
    fn send_to_agent_explains_unknown_and_sessionless_agents() {
        let (_temp, app, _graph_id, _node_id) = graph_fixture(None);
        let unknown = agent_call(
            &app,
            "send_to_agent",
            json!({ "agent": "Nobody", "message": "x" }),
            "anon",
        )
        .unwrap_err();
        assert!(
            unknown.message.contains("No agent named \"Nobody\""),
            "{}",
            unknown.message
        );

        make_agent(&app, "tool-s1", "A", true);
        crate::agents::session_gone(&app, "tool-s1");
        let gone = agent_call(
            &app,
            "send_to_agent",
            json!({ "agent": "A", "message": "x" }),
            "anon",
        )
        .unwrap_err();
        assert!(gone.message.contains("has no session"), "{}", gone.message);
        let empty = agent_call(
            &app,
            "send_to_agent",
            json!({ "agent": "A", "message": " " }),
            "anon",
        );
        assert!(empty.is_err());
    }

    #[test]
    fn an_agent_session_knows_its_name() {
        let (_temp, app, _graph_id, _node_id) = graph_fixture(None);
        let before = agent_call(&app, "get_current_context", json!({}), "tool-s1").unwrap();
        assert_eq!(before["agent"], Value::Null);

        let agent_id = make_agent(&app, "tool-s1", "Release manager", false);
        let ctx = agent_call(&app, "get_current_context", json!({}), "tool-s1").unwrap();
        assert_eq!(ctx["agent"]["id"], agent_id);
        assert_eq!(ctx["agent"]["name"], "Release manager");
        assert_eq!(ctx["agent"]["scope"], "project");

        // In the system prompt too, also with no role and no graph link.
        let parts = crate::graphs::session_prompt_parts(&app, "tool-s1");
        assert!(
            parts.iter().any(|p| p.contains(
                "You are the Splitkick agent \"Release manager\" of the project \"jean\""
            )),
            "{parts:?}"
        );
        assert!(
            !parts.iter().any(|p| p.contains("## Splitkick graph")),
            "{parts:?}"
        );
    }

    fn stored_schedule(id: &str) -> crate::chat::schedules::Schedule {
        crate::chat::schedules::list()
            .into_iter()
            .find(|s| s.id == id)
            .expect("the schedule")
    }

    #[test]
    fn a_schedule_for_an_agent_follows_a_restart() {
        let (_temp, app, _graph_id, _node_id) = graph_fixture(None);
        let agent_id = make_agent(&app, "tool-s1", "Assistant", true);
        let created = agent_call(
            &app,
            "create_schedule",
            json!({ "prompt": "daily summary", "cron": "0 7 * * *", "tz": "UTC", "agent": "assistant" }),
            "anon",
        )
        .unwrap();
        assert_eq!(created["schedule"]["target"], "agent");
        assert_eq!(created["schedule"]["agentId"], agent_id);
        assert_eq!(created["schedule"]["agentName"], "Assistant");
        assert_eq!(created["schedule"]["sessionId"], "tool-s1");
        let id = created["schedule"]["id"].as_str().unwrap().to_string();
        // It belongs to the agent: archiving that session does not cancel it.
        assert!(!crate::chat::schedules::cancel_session(&app, "tool-s1").unwrap());

        let restarted =
            block_on(crate::agents::restart_agent(app.clone(), agent_id.clone())).unwrap();
        let new_session = restarted.session_id.expect("a new session");
        assert_ne!(new_session, "tool-s1");
        let resolved =
            crate::chat::schedules::resolve_agent_target(&app, &stored_schedule(&id)).unwrap();
        assert_eq!(resolved.session_id, new_session);
        assert_eq!(resolved.worktree_id, "tool-wt");
        crate::chat::schedules::delete(&app, &id).unwrap();
    }

    #[test]
    fn a_schedule_for_a_missing_agent_fails_with_a_clear_error() {
        let (_temp, app, _graph_id, _node_id) = graph_fixture(None);
        let unknown = agent_call(
            &app,
            "create_schedule",
            json!({ "prompt": "p", "cron": "0 7 * * *", "tz": "UTC", "agent": "Nobody" }),
            "anon",
        )
        .unwrap_err();
        assert!(
            unknown.message.contains("No agent named"),
            "{}",
            unknown.message
        );

        let agent_id = make_agent(&app, "tool-s1", "Assistant", true);
        let both = agent_call(
            &app,
            "create_schedule",
            json!({ "prompt": "p", "cron": "0 7 * * *", "tz": "UTC", "agent": "Assistant", "sessionId": "tool-s1" }),
            "anon",
        )
        .unwrap_err();
        assert!(both.message.contains("agent"), "{}", both.message);

        let created = agent_call(
            &app,
            "create_schedule",
            json!({ "prompt": "p", "cron": "0 7 * * *", "tz": "UTC", "agent": "Assistant" }),
            "anon",
        )
        .unwrap();
        let id = created["schedule"]["id"].as_str().unwrap().to_string();
        // The session is gone: the schedule says so when it comes due.
        crate::agents::session_gone(&app, "tool-s1");
        let gone =
            crate::chat::schedules::resolve_agent_target(&app, &stored_schedule(&id)).unwrap_err();
        assert!(gone.contains("has no session"), "{gone}");
        // The agent is gone.
        block_on(crate::agents::remove_agent(app.clone(), agent_id)).unwrap();
        let removed =
            crate::chat::schedules::resolve_agent_target(&app, &stored_schedule(&id)).unwrap_err();
        assert!(removed.contains("agent no longer exists"), "{removed}");
        crate::chat::schedules::delete(&app, &id).unwrap();
    }

    #[test]
    fn the_agent_tools_are_listed_and_rate_limited() {
        let tools = tool_registry();
        for name in ["list_agents", "send_to_agent"] {
            assert!(find_tool(&tools, name).is_object(), "{name}");
        }
        assert!(RATE_LIMITED_TOOLS.contains(&"send_to_agent"));
        assert!(JEAN_MCP_INSTRUCTIONS.contains("send_to_agent"));
    }

    #[test]
    fn the_automation_tools_are_listed_and_rate_limited() {
        let tools = tool_registry();
        for name in ["list_automations", "run_automation", "create_automation"] {
            assert!(find_tool(&tools, name).is_object(), "{name}");
        }
        assert!(RATE_LIMITED_TOOLS.contains(&"run_automation"));
        assert!(RATE_LIMITED_TOOLS.contains(&"create_automation"));
        assert!(!RATE_LIMITED_TOOLS.contains(&"list_automations"));
        assert!(JEAN_MCP_INSTRUCTIONS.contains("run_automation"));
    }

    // An agent's automation never gets a higher mode than the agent: a
    // plan-mode caller asking for yolo gets plan.
    #[test]
    fn create_automation_caps_the_mode_and_lists_it() {
        // dispatch_command needs a 32 MB stack in debug builds.
        std::thread::Builder::new()
            .stack_size(32 * 1024 * 1024)
            .spawn(|| {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap()
                    .block_on(create_automation_caps_the_mode_and_lists_it_body())
            })
            .unwrap()
            .join()
            .unwrap();
    }

    async fn create_automation_caps_the_mode_and_lists_it_body() {
        let (_temp, app) = tool_fixture();
        let project_id = crate::projects::storage::load_projects_data(&app)
            .unwrap()
            .projects[0]
            .id
            .clone();
        let created = run_tool(
            &app,
            "create_automation",
            json!({
                "name": "MCP capped automation",
                "prompt": "Summarise {{topic}}",
                "params": [{"name": "topic"}],
                "projectId": project_id,
                "executionMode": "yolo",
            }),
            "anon",
        )
        .await
        .unwrap();
        let id = created["automation"]["id"].as_str().unwrap().to_string();
        let saved = crate::chat::automations::find(&id).unwrap();
        assert_eq!(saved.template.unwrap()["executionMode"], "plan");
        assert_eq!(
            saved.origin,
            crate::chat::automations::AutomationOrigin::Agent
        );

        let listed = run_tool(&app, "list_automations", json!({}), "anon")
            .await
            .unwrap();
        assert!(listed["automations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["name"] == "MCP capped automation" && a["params"][0]["name"] == "topic"));

        let missing = run_tool(
            &app,
            "run_automation",
            json!({"automation": "mcp CAPPED automation"}),
            "anon",
        )
        .await;
        assert!(format!("{missing:?}").contains("Missing a value for"));
        crate::chat::automations::delete(&app, &id).unwrap();
    }

    // The home of a global agent is a hidden plain project: not a project
    // the user manages, so list_projects leaves it out.
    #[test]
    fn list_projects_leaves_out_hidden_projects() {
        let (_temp, app) = tool_fixture();
        let mut data = crate::projects::storage::load_projects_data(&app).unwrap();
        let mut hidden = data.projects[0].clone();
        hidden.id = "hidden-p".into();
        hidden.name = "assistant".into();
        hidden.path = format!("{}-agent", hidden.path);
        hidden.is_git = false;
        hidden.hidden = true;
        data.projects.push(hidden);
        crate::projects::storage::save_projects_data(&app, &data).unwrap();

        // dispatch_command needs the big stack in debug builds.
        let listed = folder_call(&app, "list_projects", json!({})).unwrap();
        let text = listed.to_string();
        assert!(text.contains("tool-p1"), "{text}");
        assert!(!text.contains("hidden-p"), "{text}");
        // Stored, so the agent's own session still resolves its project.
        let data = crate::projects::storage::load_projects_data(&app).unwrap();
        assert!(data.find_project("hidden-p").is_some_and(|p| p.hidden));
    }

    // Callers written before profiles became roles still pass `agentId`.
    #[test]
    fn create_session_still_reads_the_old_agent_id_argument() {
        let (_temp, app, _graph_id, _node_id) = graph_fixture(Some("manage"));
        let error = call_as(
            &app,
            "create_session",
            json!({ "worktreeId": "tool-wt", "agentId": "ghost" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("Unknown roleId: ghost"));

        let dispatched = block_on(dispatch_command(
            &app,
            "create_session",
            json!({ "worktreeId": "tool-wt", "worktreePath": "/nowhere", "agentId": "ghost" }),
        ))
        .unwrap_err();
        assert!(dispatched.contains("Unknown role: ghost"), "{dispatched}");
    }

    /// The UI `create_session` command (New Session dialog, agent dialog)
    /// takes the agent's backend, model, permission and default serves (#109).
    #[test]
    fn ui_create_session_with_agent_applies_profile_defaults() {
        let (temp, app, graph_id, node_id) = graph_fixture(Some("manage"));
        let r = format!("{graph_id}#{node_id}");
        let mut agent = role_profile("reviewer", "write", "Review well.");
        agent.backend = Some("codex".into());
        agent.model = Some("gpt-5.5".into());
        agent.default_serves = Some(r.clone());
        save_role_profiles(&app, vec![agent]);
        let worktree_path = temp.path().join("tool-wt").to_string_lossy().to_string();

        let dispatch = |args: Value| {
            std::thread::scope(|scope| {
                std::thread::Builder::new()
                    .stack_size(32 * 1024 * 1024)
                    .spawn_scoped(scope, || {
                        block_on(dispatch_command(&app, "create_session", args))
                    })
                    .unwrap()
                    .join()
                    .unwrap()
            })
        };

        let session = dispatch(json!({
            "worktreeId": "tool-wt",
            "worktreePath": worktree_path,
            "roleId": "reviewer",
        }))
        .unwrap();
        assert_eq!(session["name"], "Agent reviewer");
        assert_eq!(session["backend"], "codex");
        assert_eq!(session["selected_model"], "gpt-5.5");
        assert_eq!(session["role_id"], "reviewer");
        let id = created_session_id(&session);
        let m = crate::chat::storage::load_metadata(&app, &id)
            .unwrap()
            .unwrap();
        assert_eq!(m.role_id.as_deref(), Some("reviewer"));
        assert_eq!(m.graph_permission.as_deref(), Some("write"));
        assert_eq!(m.serves, vec![r]);
        assert_eq!(m.selected_model.as_deref(), Some("gpt-5.5"));

        // Lowered permission and no serves.
        let session = dispatch(json!({
            "worktreeId": "tool-wt",
            "worktreePath": worktree_path,
            "roleId": "reviewer",
            "graphPermission": "read",
            "serves": [],
        }))
        .unwrap();
        let m = crate::chat::storage::load_metadata(&app, &created_session_id(&session))
            .unwrap()
            .unwrap();
        assert_eq!(m.graph_permission.as_deref(), Some("read"));
        assert!(m.serves.is_empty());

        // Above the profile's level is allowed (#178); never on a terminal session.
        let session = dispatch(json!({
            "worktreeId": "tool-wt",
            "worktreePath": worktree_path,
            "roleId": "reviewer",
            "graphPermission": "manage",
        }))
        .unwrap();
        let m = crate::chat::storage::load_metadata(&app, &created_session_id(&session))
            .unwrap()
            .unwrap();
        assert_eq!(m.graph_permission.as_deref(), Some("manage"));
        let error = dispatch(json!({
            "worktreeId": "tool-wt",
            "worktreePath": worktree_path,
            "roleId": "reviewer",
            "primarySurface": "terminal",
        }))
        .unwrap_err();
        assert!(error.contains("chat sessions"), "{error}");
        let error = dispatch(json!({
            "worktreeId": "tool-wt",
            "worktreePath": worktree_path,
            "roleId": "ghost",
        }))
        .unwrap_err();
        assert!(error.contains("Unknown role"), "{error}");
    }

    // ------------------------------------------------------------------
    // create_session reuses the untouched default session (#83)
    // ------------------------------------------------------------------

    /// `graph_fixture` (caller `tool-s1` may manage) plus a second worktree
    /// `fresh-wt` whose lazily created default session exists. Returns
    /// (temp, app, default session id, serves ref).
    fn fresh_worktree_fixture() -> (tempfile::TempDir, AppHandle, String, String) {
        let (temp, app, graph_id, node_id) = graph_fixture(Some("manage"));
        let worktree_path = temp.path().join("fresh-wt");
        std::fs::create_dir_all(&worktree_path).unwrap();
        let mut data = crate::projects::storage::load_projects_data(&app).unwrap();
        let mut worktree = data.worktrees[0].clone();
        worktree.id = "fresh-wt".to_string();
        worktree.name = "calm-otter".to_string();
        worktree.path = worktree_path.to_string_lossy().to_string();
        data.worktrees.push(worktree);
        crate::projects::storage::save_projects_data(&app, &data).unwrap();

        let sessions = crate::chat::storage::load_sessions(&app, "", "fresh-wt").unwrap();
        assert_eq!(sessions.sessions.len(), 1, "lazy default session");
        let default_id = sessions.sessions[0].id.clone();
        (temp, app, default_id, format!("{graph_id}#{node_id}"))
    }

    /// Change the default session's metadata as JSON (created if missing).
    fn edit_metadata(app: &AppHandle, session_id: &str, edit: impl FnOnce(&mut Value)) {
        let metadata = crate::chat::storage::load_metadata(app, session_id)
            .unwrap()
            .unwrap_or_else(|| {
                crate::chat::types::SessionMetadata::new(
                    session_id.to_string(),
                    "fresh-wt".to_string(),
                    "Session 1".to_string(),
                    0,
                )
            });
        let mut value = serde_json::to_value(metadata).unwrap();
        edit(&mut value);
        let metadata = serde_json::from_value(value).unwrap();
        crate::chat::storage::save_metadata(app, &metadata).unwrap();
    }

    fn create_in_fresh_worktree(app: &AppHandle, mut args: Value) -> Value {
        args["worktreeId"] = json!("fresh-wt");
        // dispatch_command's future is larger than a debug test thread's 2 MB stack.
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(32 * 1024 * 1024)
                .spawn_scoped(scope, || call_as(app, "create_session", args, "tool-s1"))
                .unwrap()
                .join()
                .unwrap()
        })
        .unwrap()
    }

    fn fresh_session_ids(app: &AppHandle) -> Vec<String> {
        crate::chat::storage::load_sessions(app, "", "fresh-wt")
            .unwrap()
            .sessions
            .into_iter()
            .map(|s| s.id)
            .collect()
    }

    #[test]
    fn create_session_reuses_the_untouched_default_session() {
        let (_temp, app, default_id, serves) = fresh_worktree_fixture();
        save_role_profiles(&app, vec![role_profile("planner", "write", "")]);

        let session = create_in_fresh_worktree(
            &app,
            json!({ "name": "Worker", "backend": "codex", "roleId": "planner", "serves": [serves.clone()] }),
        );

        assert_eq!(created_session_id(&session), default_id);
        assert_eq!(session["name"], "Worker");
        assert_eq!(session["backend"], "codex");
        assert_eq!(fresh_session_ids(&app), vec![default_id.clone()]);
        let sessions = crate::chat::storage::load_sessions(&app, "", "fresh-wt").unwrap();
        assert_eq!(
            sessions.active_session_id.as_deref(),
            Some(default_id.as_str())
        );
        assert_eq!(sessions.sessions[0].name, "Worker");
        let m = crate::chat::storage::load_metadata(&app, &default_id)
            .unwrap()
            .unwrap();
        assert_eq!(m.backend, crate::chat::types::Backend::Codex);
        assert_eq!(m.started_by_session_id.as_deref(), Some("tool-s1"));
        assert_eq!(m.serves, vec![serves]);
        assert_eq!(m.role_id.as_deref(), Some("planner"));
        assert_eq!(m.graph_permission.as_deref(), Some("write"));
    }

    #[test]
    fn a_child_session_knows_its_parent() {
        let (_temp, app, _default_id, _serves) = fresh_worktree_fixture();
        let top = agent_call(&app, "get_current_context", json!({}), "tool-s1").unwrap();
        assert_eq!(top["parentSession"], Value::Null);

        let child = created_session_id(&create_in_fresh_worktree(&app, json!({ "name": "Child" })));
        // The current name, not the one at the start.
        edit_metadata(&app, "tool-s1", |m| m["name"] = json!("Release plan"));

        let ctx = agent_call(&app, "get_current_context", json!({}), &child).unwrap();
        assert_eq!(
            ctx["parentSession"],
            json!({
                "id": "tool-s1",
                "name": "Release plan",
                "link": "splitkick://session/tool-s1",
                "archived": false,
            })
        );
        let parts = crate::graphs::session_prompt_parts(&app, &child);
        assert!(
            parts.iter().any(|p| p.contains(
                "The Splitkick session \"Release plan\" (sessionId tool-s1) started this session"
            ) && !p.contains("archived")),
            "{parts:?}"
        );

        edit_metadata(&app, "tool-s1", |m| m["archived_at"] = json!(1));
        let ctx = agent_call(&app, "get_current_context", json!({}), &child).unwrap();
        assert_eq!(ctx["parentSession"]["archived"], true);
        let parts = crate::graphs::session_prompt_parts(&app, &child);
        assert!(
            parts.iter().any(|p| p.contains("It is archived now")),
            "{parts:?}"
        );
    }

    #[test]
    fn create_session_child_inherits_read_only_unless_given_a_level() {
        let (_temp, app, _default_id, _serves) = fresh_worktree_fixture();
        // The caller `tool-s1` is read-only.
        edit_metadata(&app, "tool-s1", |m| {
            m["graph_permission"] = json!("read");
        });
        use crate::graphs::{effective_permission, GraphPermission};

        let child = created_session_id(&create_in_fresh_worktree(&app, json!({ "name": "Child" })));
        let m = crate::chat::storage::load_metadata(&app, &child)
            .unwrap()
            .unwrap();
        // Nothing copied: the level is resolved through started_by_session_id.
        assert_eq!(m.graph_permission, None);
        assert_eq!(effective_permission(&app, &child), GraphPermission::Read);

        // An explicit level beats the inherited restriction, also above the caller's.
        let boss = created_session_id(&create_in_fresh_worktree(
            &app,
            json!({ "name": "Boss", "graphPermission": "manage" }),
        ));
        assert_eq!(effective_permission(&app, &boss), GraphPermission::Manage);

        // A plain caller: the child gets the default write. `anon` stays read.
        edit_metadata(&app, "tool-s1", |m| {
            m["graph_permission"] = Value::Null;
        });
        assert_eq!(effective_permission(&app, &child), GraphPermission::Write);
        assert_eq!(effective_permission(&app, "anon"), GraphPermission::Read);
    }

    #[test]
    fn create_session_reuse_keeps_the_default_name_when_unnamed() {
        let (_temp, app, default_id, _serves) = fresh_worktree_fixture();

        let session = create_in_fresh_worktree(&app, json!({}));

        assert_eq!(created_session_id(&session), default_id);
        assert_eq!(session["name"], "Session 1");
        assert_eq!(fresh_session_ids(&app).len(), 1);
    }

    fn naming_completed(app: &AppHandle, session_id: &str) -> bool {
        crate::chat::storage::load_sessions(app, "", "fresh-wt")
            .unwrap()
            .sessions
            .iter()
            .find(|s| s.id == session_id)
            .expect("session")
            .session_naming_completed
    }

    fn call_with_stack(app: &AppHandle, name: &str, args: Value) -> Value {
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(32 * 1024 * 1024)
                .spawn_scoped(scope, || call_as(app, name, args, "tool-s1"))
                .unwrap()
                .join()
                .unwrap()
        })
        .unwrap()
    }

    #[test]
    fn a_name_given_at_create_time_is_never_auto_named() {
        // #132: the reused default session …
        let (_temp, app, default_id, _serves) = fresh_worktree_fixture();
        let session = create_in_fresh_worktree(&app, json!({ "name": "Customer Coordinator" }));
        assert_eq!(created_session_id(&session), default_id);
        assert!(naming_completed(&app, &default_id));

        // … and a new session next to a used default.
        let (_temp2, app2, default2, _serves2) = fresh_worktree_fixture();
        edit_metadata(&app2, &default2, |m| {
            m["queued_messages"] = json!([{ "id": "q1" }]);
        });
        let session = create_in_fresh_worktree(&app2, json!({ "name": "INDEX Coordinator" }));
        let new_id = created_session_id(&session);
        assert_ne!(new_id, default2);
        assert_eq!(session["name"], "INDEX Coordinator");
        assert!(naming_completed(&app2, &new_id));
    }

    #[test]
    fn an_unnamed_or_blank_session_is_still_auto_named() {
        let (_temp, app, default_id, _serves) = fresh_worktree_fixture();
        let session = create_in_fresh_worktree(&app, json!({ "name": "   " }));
        assert_eq!(created_session_id(&session), default_id);
        assert_eq!(session["name"], "Session 1");
        assert!(!naming_completed(&app, &default_id));
    }

    #[test]
    fn rename_session_tool_renames_and_stops_auto_naming() {
        let (_temp, app, default_id, _serves) = fresh_worktree_fixture();
        // A real session always has its metadata file; the fixture's default has none yet.
        edit_metadata(&app, &default_id, |_| {});
        assert!(!naming_completed(&app, &default_id));

        let result = call_with_stack(
            &app,
            "rename_session",
            json!({ "sessionId": default_id, "name": "  Acme Coordinator  " }),
        );

        assert_eq!(result["name"], "Acme Coordinator");
        let sessions = crate::chat::storage::load_sessions(&app, "", "fresh-wt").unwrap();
        assert_eq!(sessions.sessions[0].name, "Acme Coordinator");
        assert!(naming_completed(&app, &default_id));
        assert!(RATE_LIMITED_TOOLS.contains(&"rename_session"));
    }

    #[test]
    fn rename_session_tool_refuses_an_empty_name() {
        let (_temp, app, default_id, _serves) = fresh_worktree_fixture();
        // A real session always has its metadata file; the fixture's default has none yet.
        edit_metadata(&app, &default_id, |_| {});
        let result = std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(32 * 1024 * 1024)
                .spawn_scoped(scope, || {
                    call_as(
                        &app,
                        "rename_session",
                        json!({ "sessionId": default_id, "name": " " }),
                        "tool-s1",
                    )
                })
                .unwrap()
                .join()
                .unwrap()
        });
        assert!(result.is_err());
    }

    #[test]
    fn create_session_adds_a_session_when_the_default_was_used() {
        let run = json!({
            "run_id": "r1", "user_message_id": "m1", "user_message": "hi",
            "started_at": 1, "ended_at": 2, "status": "completed",
        });
        let denial = json!({ "tool_name": "Bash", "tool_use_id": "t1", "tool_input": {} });
        let cases: Vec<(&str, Box<dyn FnOnce(&mut Value)>)> = vec![
            (
                "a message and run",
                Box::new(move |m| m["runs"] = json!([run])),
            ),
            (
                "a queued message",
                Box::new(|m| m["queued_messages"] = json!([{ "id": "q1" }])),
            ),
            (
                "a pending permission request",
                Box::new(move |m| m["pending_permission_denials"] = json!([denial])),
            ),
            (
                "a pending question",
                Box::new(|m| {
                    m["waiting_for_input"] = json!(true);
                    m["waiting_for_input_type"] = json!("question");
                }),
            ),
            (
                "a pending plan",
                Box::new(|m| m["pending_plan_message_id"] = json!("plan-1")),
            ),
            (
                "an archived default",
                Box::new(|m| m["archived_at"] = json!(1)),
            ),
        ];
        for (case, edit) in cases {
            let (_temp, app, default_id, _serves) = fresh_worktree_fixture();
            edit_metadata(&app, &default_id, edit);
            if case == "an archived default" {
                crate::chat::storage::with_index_mut(&app, "fresh-wt", |index| {
                    index.sessions[0].archived_at = Some(1);
                    Ok(())
                })
                .unwrap();
            }

            let session = create_in_fresh_worktree(&app, json!({ "name": "Worker" }));

            assert_ne!(created_session_id(&session), default_id, "{case}");
            assert_eq!(fresh_session_ids(&app).len(), 2, "{case}");
            let m = crate::chat::storage::load_metadata(&app, &default_id)
                .unwrap()
                .unwrap();
            assert_eq!(m.name, "Session 1", "{case}: default untouched");
        }
    }

    #[test]
    fn create_session_adds_a_session_when_the_worktree_has_two() {
        let (_temp, app, default_id, _serves) = fresh_worktree_fixture();
        crate::chat::storage::with_sessions_mut(&app, "", "fresh-wt", |stored| {
            stored.sessions.push(crate::chat::types::Session::new(
                "Other".to_string(),
                1,
                crate::chat::types::Backend::Claude,
            ));
            Ok(())
        })
        .unwrap();

        let session = create_in_fresh_worktree(&app, json!({ "name": "Worker" }));

        assert_ne!(created_session_id(&session), default_id);
        assert_eq!(fresh_session_ids(&app).len(), 3);
    }

    #[test]
    fn create_session_does_not_take_over_a_session_it_already_reused() {
        let (_temp, app, default_id, _serves) = fresh_worktree_fixture();
        let first = create_in_fresh_worktree(&app, json!({ "name": "First" }));
        assert_eq!(created_session_id(&first), default_id);

        // Not sent to yet, but claimed by tool-s1: a second call adds a session.
        let second = create_in_fresh_worktree(&app, json!({ "name": "Second" }));

        assert_ne!(created_session_id(&second), default_id);
        assert_eq!(fresh_session_ids(&app).len(), 2);
        let m = crate::chat::storage::load_metadata(&app, &default_id)
            .unwrap()
            .unwrap();
        assert_eq!(m.name, "First");
    }

    #[test]
    fn create_session_with_agent_is_refused_without_manage() {
        let (_temp, app, _graph_id, _node_id) = graph_fixture(Some("write"));
        save_role_profiles(&app, vec![role_profile("planner", "write", "")]);

        let before = crate::chat::storage::load_sessions(&app, "", "tool-wt")
            .unwrap()
            .sessions
            .len();
        let error = call_as(
            &app,
            "create_session",
            json!({ "worktreeId": "tool-wt", "roleId": "planner" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("'manage'"), "{}", error.message);
        let after = crate::chat::storage::load_sessions(&app, "", "tool-wt")
            .unwrap()
            .sessions
            .len();
        assert_eq!(before, after, "no session is created when refused");
    }

    #[test]
    fn session_prompt_parts_only_for_agent_or_serving_sessions() {
        let (_temp, app, graph_id, node_id) = graph_fixture(None);
        assert!(crate::graphs::session_prompt_parts(&app, "tool-s1").is_empty());
        assert!(crate::graphs::session_prompt_parts(&app, "anon").is_empty());

        save_role_profiles(&app, vec![role_profile("planner", "write", "Plan well.")]);
        crate::chat::storage::with_existing_metadata_mut(&app, "tool-s1", |m| {
            m.role_id = Some("planner".into());
            m.serves = vec![format!("{graph_id}#{node_id}")];
        })
        .unwrap();

        let parts = crate::graphs::session_prompt_parts(&app, "tool-s1");
        let text = parts.join("\n\n");
        assert!(text.contains("Agent planner"), "{text}");
        assert!(text.contains("Plan well."));
        assert!(text.contains(&format!("{graph_id}#{node_id}")));
        assert!(text.contains("Graph support"));
        assert!(text.contains("roadmap.yml"));
        assert!(text.contains("permission is write"));
        assert!(text.contains("read_graph") && text.contains("send_request"));
    }

    // ------------------------------------------------------------------
    // Follow-up graph tools: list_requests, list_changes, create_graph
    // ------------------------------------------------------------------

    /// Distinct millisecond timestamps for ordering and `since`.
    fn tick() {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }

    #[test]
    fn follow_up_graph_tool_schemas_are_registered() {
        let tools = tool_registry();
        for name in ["list_requests", "list_changes", "create_graph"] {
            assert!(find_tool(&tools, name)["inputSchema"].is_object(), "{name}");
        }
        let create = find_tool(&tools, "create_graph");
        let required = create["inputSchema"]["required"].as_array().unwrap();
        for key in ["title", "graphType", "why"] {
            assert!(
                required.contains(&json!(key)),
                "create_graph requires {key}"
            );
        }
        assert!(RATE_LIMITED_TOOLS.contains(&"create_graph"));
        assert!(!RATE_LIMITED_TOOLS.contains(&"list_requests"));
        assert!(!RATE_LIMITED_TOOLS.contains(&"list_changes"));
        let requests = find_tool(&tools, "list_requests");
        assert_eq!(
            requests["inputSchema"]["properties"]["status"]["enum"],
            json!(["open", "answered", "all"])
        );
    }

    #[test]
    fn list_requests_filters_and_shows_the_answer() {
        let (_temp, app, graph_id, node_id) = graph_fixture(Some("write"));
        let other = crate::graphs::create_node(
            &app,
            &graph_id,
            NewGraphNode {
                title: "Storage".into(),
                ..Default::default()
            },
            &GraphActor::User,
            None,
        )
        .unwrap()
        .id;
        call_as(
            &app,
            "send_request",
            json!({ "graphId": graph_id, "nodeId": node_id, "kind": "accept-done", "title": "Done?" }),
            "tool-s1",
        )
        .unwrap();
        tick();
        let decision = call_as(
            &app,
            "send_request",
            json!({
                "graphId": graph_id, "nodeId": other, "kind": "decision", "title": "Which db?",
                "body": "Pick one.", "options": ["Postgres", "SQLite"], "blocker": "decision: db",
            }),
            "tool-s1",
        )
        .unwrap();
        tick();
        // Someone else's request.
        crate::graphs::create_request(
            &app,
            &graph_id,
            &node_id,
            GraphRequestKind::AcceptDone,
            "Other asks".into(),
            None,
            vec![],
            vec![],
            None,
            &GraphActor::Session {
                session_id: "tool-s2".into(),
                session_name: "other".into(),
                role_id: None,
            },
        )
        .unwrap();

        let list = |args: Value| {
            let mut args = args;
            args["graphId"] = json!(graph_id);
            call_as(&app, "list_requests", args, "tool-s1").unwrap()["requests"]
                .as_array()
                .unwrap()
                .clone()
        };
        let titles = |items: &[Value]| -> Vec<String> {
            items
                .iter()
                .map(|r| r["title"].as_str().unwrap().to_string())
                .collect()
        };

        let all = list(json!({}));
        assert_eq!(titles(&all), ["Other asks", "Which db?", "Done?"]);
        let d = &all[1];
        assert_eq!(d["nodeRef"], json!(format!("{graph_id}#{other}")));
        assert_eq!(d["nodeTitle"], "Storage");
        assert_eq!(d["kind"], "decision");
        assert_eq!(d["status"], "open");
        assert_eq!(d["from"], "redirect notes");
        assert_eq!(d["body"], "Pick one.");
        assert_eq!(d["options"], json!(["Postgres", "SQLite"]));
        assert_eq!(d["blocker"], "decision: db");
        assert!(d["answer"].is_null() && d["answeredAt"].is_null());
        assert!(d["createdAt"].as_u64().unwrap() > 0);
        // Empty body/options/blocker are left out.
        assert!(all[2].get("body").is_none());
        assert!(all[2].get("options").is_none());
        assert!(all[2].get("blocker").is_none());

        assert_eq!(
            titles(&list(json!({ "mine": true }))),
            ["Which db?", "Done?"]
        );
        assert_eq!(
            titles(&list(json!({ "nodeId": node_id }))),
            ["Other asks", "Done?"]
        );
        assert_eq!(titles(&list(json!({ "status": "answered" }))).len(), 0);

        // The user answers the decision.
        block_on(crate::graphs::answer_graph_request(
            app.clone(),
            graph_id.clone(),
            decision["id"].as_str().unwrap().to_string(),
            crate::graphs::GraphRequestAction::Answer,
            Some("SQLite".into()),
        ))
        .unwrap();

        let answered = list(json!({ "status": "answered", "mine": true }));
        assert_eq!(titles(&answered), ["Which db?"]);
        assert_eq!(answered[0]["status"], "answered");
        assert_eq!(answered[0]["answer"], "SQLite");
        assert!(answered[0]["answeredAt"].as_u64().unwrap() > 0);
        assert_eq!(
            titles(&list(json!({ "status": "open" }))),
            ["Other asks", "Done?"]
        );
        assert_eq!(list(json!({ "status": "all" })).len(), 3);

        let error = call_as(
            &app,
            "list_requests",
            json!({ "graphId": graph_id, "status": "closed" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("Unknown status 'closed'"));
        let error = call_as(
            &app,
            "list_requests",
            json!({ "graphId": "nope" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("Unknown graph"), "{}", error.message);
    }

    #[test]
    fn list_changes_limits_filters_and_shows_user_reverts_without_touching_seen() {
        let (_temp, app, graph_id, node_id) = graph_fixture(Some("write"));
        let update = |why: &str, title: &str| {
            tick();
            call_as(
                &app,
                "update_node",
                json!({ "graphId": graph_id, "nodeId": node_id, "title": title, "why": why }),
                "tool-s1",
            )
            .unwrap();
        };
        update("first", "One");
        update("second", "Two");
        tick();
        let made = call_as(
            &app,
            "create_node",
            json!({ "graphId": graph_id, "title": "Agent node", "why": "split" }),
            "tool-s1",
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        update("third", "Three");
        let log = crate::graphs::changes::list_changes(&app, &graph_id).unwrap();
        let third = log
            .iter()
            .find(|c| c.why.as_deref() == Some("third"))
            .unwrap();
        let second_at = log
            .iter()
            .find(|c| c.why.as_deref() == Some("second"))
            .unwrap()
            .at;
        tick();
        block_on(crate::graphs::revert_graph_change(
            app.clone(),
            graph_id.clone(),
            third.id.clone(),
        ))
        .unwrap();

        let seen_before: Vec<(String, bool)> =
            crate::graphs::changes::list_changes(&app, &graph_id)
                .unwrap()
                .into_iter()
                .map(|c| (c.id, c.seen))
                .collect();
        let unseen_before = crate::graphs::changes::unseen_count(&app, &graph_id);
        assert!(unseen_before > 0);

        let list = |args: Value| {
            let mut args = args;
            args["graphId"] = json!(graph_id);
            call_as(&app, "list_changes", args, "tool-s1").unwrap()
        };
        let whys = |out: &Value| -> Vec<Value> {
            out["changes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| c["why"].clone())
                .collect()
        };

        // Newest first: the revert, third, the agent's node, second, first, the user's create.
        let all = list(json!({}));
        assert_eq!(
            whys(&all),
            [
                Value::Null,
                json!("third"),
                json!("split"),
                json!("second"),
                json!("first"),
                Value::Null
            ]
        );
        assert_eq!(all["truncated"], json!(false));
        let changes = all["changes"].as_array().unwrap();
        let revert = &changes[0];
        assert_eq!(revert["actor"], "you");
        assert_eq!(revert["action"], "revert");
        let reverted = &changes[1];
        assert_eq!(reverted["actor"], "redirect notes");
        assert_eq!(reverted["action"], "node.update");
        assert_eq!(reverted["nodeRef"], json!(format!("{graph_id}#{node_id}")));
        assert_eq!(reverted["revertedBy"], revert["id"]);
        assert_eq!(reverted["revertedByUser"], json!(true));
        assert!(changes[2].get("revertedBy").is_none());
        assert!(changes[2].get("revertedByUser").is_none());
        for c in changes {
            assert!(c.get("before").is_none() && c.get("after").is_none());
            assert!(c.get("seen").is_none());
        }

        let limited = list(json!({ "limit": 2 }));
        assert_eq!(whys(&limited), [Value::Null, json!("third")]);
        assert_eq!(limited["truncated"], json!(true));

        let since = list(json!({ "since": second_at }));
        assert_eq!(
            whys(&since),
            [Value::Null, json!("third"), json!("split"), json!("second")]
        );

        let other_node = list(json!({ "nodeId": made }));
        assert_eq!(whys(&other_node), [json!("split")]);
        let node_only = list(json!({ "nodeId": node_id, "limit": 200 }));
        assert_eq!(node_only["changes"].as_array().unwrap().len(), 5);

        let snapshots = list(json!({ "withSnapshots": true, "limit": 2 }));
        assert_eq!(snapshots["changes"][1]["before"]["title"], "Two");
        assert_eq!(snapshots["changes"][1]["after"]["title"], "Three");

        // Seen belongs to the user: reading the log changes nothing.
        let seen_after: Vec<(String, bool)> = crate::graphs::changes::list_changes(&app, &graph_id)
            .unwrap()
            .into_iter()
            .map(|c| (c.id, c.seen))
            .collect();
        assert_eq!(seen_before, seen_after);
        assert_eq!(
            crate::graphs::changes::unseen_count(&app, &graph_id),
            unseen_before
        );
    }

    #[test]
    fn create_graph_by_path_and_by_project() {
        let (temp, app, _graph_id, _node_id) = graph_fixture(Some("manage"));

        let path = temp.path().join("plans/q1.yml");
        let out = call_as(
            &app,
            "create_graph",
            json!({
                "title": "Q1 plan", "graphType": "plan",
                "path": path.to_string_lossy(), "why": "plan the quarter",
            }),
            "tool-s1",
        )
        .unwrap();
        let id = out["id"].as_str().unwrap().to_string();
        assert_eq!(out["title"], "Q1 plan");
        assert_eq!(out["type"], "plan");
        assert_eq!(out["path"], json!(path.to_string_lossy()));
        assert_eq!(out["locationKind"], "folder");
        assert!(out["hint"]
            .as_str()
            .unwrap()
            .contains(&format!("{id}#<nodeId>")));
        assert!(path.is_file());
        let graphs = call(&app, "list_graphs", json!({})).unwrap();
        assert!(graphs["graphs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["id"] == json!(id)));
        let log = crate::graphs::changes::list_changes(&app, &id).unwrap();
        assert_eq!(log.len(), 1, "one change for the creation");
        assert_eq!(log[0].action, "graph.create");
        assert_eq!(log[0].why.as_deref(), Some("plan the quarter"));
        assert_eq!(log[0].actor.session_id(), Some("tool-s1"));
        assert_eq!(log[0].actor.session_name(), Some("redirect notes"));
        assert!(!log[0].seen, "an agent's creation waits for the user");

        // projectId, default path from the title's slug.
        let out = call_as(
            &app,
            "create_graph",
            json!({ "title": "Release 1.2!", "graphType": "release", "projectId": "tool-p1", "why": "track it" }),
            "tool-s1",
        )
        .unwrap();
        // Native separators: `repo\.splitkick\graphs\…` on Windows.
        let in_temp = |rel: &str| {
            temp.path()
                .join(rel.split('/').collect::<std::path::PathBuf>())
        };
        let expected = in_temp("repo/.splitkick/graphs/release-1-2.yml");
        assert_eq!(out["path"], json!(expected.to_string_lossy()));
        assert!(expected.is_file());
        let content = std::fs::read_to_string(&expected).unwrap();
        assert!(content.contains("title: Release 1.2!"), "{content}");
        assert!(content.contains("type: release"));

        // projectId with relativePath.
        let out = call_as(
            &app,
            "create_graph",
            json!({
                "title": "Docs", "graphType": "plan", "projectId": "tool-p1",
                "relativePath": "docs/graph.yaml", "why": "docs",
            }),
            "tool-s1",
        )
        .unwrap();
        assert_eq!(
            out["path"],
            json!(in_temp("repo/docs/graph.yaml").to_string_lossy())
        );

        // The same file again is refused.
        let error = call_as(
            &app,
            "create_graph",
            json!({ "title": "Release 1.2!", "graphType": "release", "projectId": "tool-p1", "why": "again" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(
            error.message.contains("already exists"),
            "{}",
            error.message
        );
    }

    #[test]
    fn create_graph_refusals() {
        let (temp, app, _graph_id, _node_id) = graph_fixture(Some("manage"));
        let file = |name: &str| temp.path().join(name).to_string_lossy().to_string();
        let refused = |args: Value, text: &str| {
            let error = call_as(&app, "create_graph", args, "tool-s1").unwrap_err();
            assert!(error.message.contains(text), "{text}: {}", error.message);
        };

        refused(
            json!({ "title": "T", "graphType": "plan", "path": file("a.yml") }),
            "'why' is required",
        );
        refused(
            json!({ "title": "T", "graphType": "plan", "path": file("b.yml"), "projectId": "tool-p1", "why": "x" }),
            "not both and not neither",
        );
        refused(
            json!({ "title": "T", "graphType": "plan", "why": "x" }),
            "not both and not neither",
        );
        refused(
            json!({ "title": "T", "graphType": "plan", "projectId": "ghost", "why": "x" }),
            "Unknown projectId: ghost",
        );
        refused(
            json!({ "title": "T", "graphType": "plan", "path": file("c.json"), "why": "x" }),
            "must end in .yml",
        );
        refused(
            json!({ "title": "T", "graphType": "plan", "path": "relative.yml", "why": "x" }),
            "must be absolute",
        );
        refused(
            json!({ "title": "T", "graphType": "plan", "projectId": "tool-p1", "relativePath": "../out.yml", "why": "x" }),
            "must stay inside the repo",
        );
        refused(
            json!({ "title": "T", "graphType": "plan", "path": file("d.yml"), "relativePath": "x.yml", "why": "x" }),
            "only works with 'projectId'",
        );
        refused(
            json!({ "title": "T", "path": file("e.yml"), "why": "x" }),
            "graphType",
        );
        std::fs::write(file("exists.yml"), "id: x\n").unwrap();
        refused(
            json!({ "title": "T", "graphType": "plan", "path": file("exists.yml"), "why": "x" }),
            "already exists",
        );
        for name in ["a.yml", "b.yml", "c.json", "d.yml", "e.yml"] {
            assert!(!temp.path().join(name).exists(), "{name} was not written");
        }

        // `~/` is expanded to the home directory (resolved only, nothing written).
        let home = dirs::home_dir().unwrap();
        assert_eq!(
            new_graph_path(&app, &json!({ "path": "~/g.yml" }), "T").unwrap(),
            home.join("g.yml")
        );
    }

    #[test]
    fn create_graph_needs_manage() {
        let (temp, app, _graph_id, _node_id) = graph_fixture(Some("write"));
        let path = temp.path().join("w.yml");
        let error = call_as(
            &app,
            "create_graph",
            json!({ "title": "T", "graphType": "plan", "path": path.to_string_lossy(), "why": "x" }),
            "tool-s1",
        )
        .unwrap_err();
        assert!(error.message.contains("'manage'"), "{}", error.message);
        assert!(error.message.contains("'write'"));
        assert!(!path.exists());
        // anon is read.
        let error = call(
            &app,
            "create_graph",
            json!({ "title": "T", "graphType": "plan", "path": path.to_string_lossy(), "why": "x" }),
        )
        .unwrap_err();
        assert!(error.message.contains("'manage'"));
    }

    #[test]
    fn graph_slug_matches_the_ui_slugify() {
        assert_eq!(graph_slug("Release 1.2"), "release-1-2");
        assert_eq!(graph_slug("  Q1 -- Plan!! "), "q1-plan");
        assert_eq!(graph_slug("Ünïcode Plan"), "n-code-plan");
        assert_eq!(graph_slug("!!!"), "graph");
        assert_eq!(graph_slug(""), "graph");
    }

    #[test]
    fn list_all_sessions_rejects_a_manual_status_in_the_run_state_filter() {
        let (_temp, app) = tool_fixture();

        let error = call(&app, "list_all_sessions", json!({ "status": "completed" })).unwrap_err();

        assert_eq!(error.code, -32602);
    }

    /// A plain project and a git project side by side (#93).
    fn plain_project_fixture() -> (tempfile::TempDir, AppHandle) {
        let temp = tempfile::tempdir().unwrap();
        let app = AppHandle::new(temp.path().into(), temp.path().into()).unwrap();
        let plain_path = temp.path().join("paperwork");
        std::fs::create_dir_all(&plain_path).unwrap();
        let data: crate::projects::types::ProjectsData = serde_json::from_value(json!({
            "projects": [
                {
                    "id": "plain-p",
                    "name": "paperwork",
                    "path": plain_path,
                    "default_branch": "",
                    "added_at": 0,
                    "order": 0,
                    "is_git": false,
                },
                {
                    "id": "git-p",
                    "name": "app",
                    "path": temp.path().join("app"),
                    "default_branch": "main",
                    "added_at": 0,
                    "order": 1,
                },
                {
                    "id": "group",
                    "name": "Clients",
                    "path": "",
                    "default_branch": "",
                    "added_at": 0,
                    "order": 2,
                    "is_folder": true,
                },
            ],
            "worktrees": [{
                "id": "plain-base",
                "project_id": "plain-p",
                "name": "paperwork",
                "path": plain_path,
                "branch": "",
                "created_at": 0,
                "session_type": "base",
            }],
        }))
        .unwrap();
        crate::projects::storage::save_projects_data(&app, &data).unwrap();
        (temp, app)
    }

    #[test]
    fn git_tools_return_a_clear_error_for_a_plain_project() {
        let (_temp, app) = plain_project_fixture();

        for tool in GIT_PROJECT_TOOLS {
            let error =
                call(&app, tool, json!({ "projectId": "plain-p", "name": "x" })).expect_err(tool);
            assert_eq!(error.code, -32602, "{tool}");
            assert!(
                error.message.contains("plain project"),
                "{tool}: {}",
                error.message
            );
        }
        for tool in GIT_WORKTREE_TOOLS {
            let error = call(&app, tool, json!({ "worktreeId": "plain-base" })).expect_err(tool);
            assert_eq!(error.code, -32602, "{tool}");
            assert!(
                error.message.contains("plain project"),
                "{tool}: {}",
                error.message
            );
        }
    }

    #[test]
    fn list_projects_and_project_context_show_the_kind() {
        let (_temp, app) = plain_project_fixture();
        // run_tool("list_projects") goes through dispatch_command, whose future
        // overflows the test thread's stack in debug builds; use its parts.
        let data = crate::projects::storage::load_projects_data(&app).unwrap();
        let mut projects = serde_json::to_value(&data.projects).unwrap();
        add_project_kinds(&mut projects);
        let kind = |id: &str| {
            projects
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == id)
                .map(|p| p["kind"].clone())
                .unwrap()
        };
        assert_eq!(kind("plain-p"), "plain");
        assert_eq!(kind("git-p"), "git");
        assert_eq!(kind("group"), "folder");

        let context = get_project_context(&app, "plain-p").unwrap();
        assert_eq!(context["kind"], "plain");
    }

    // ---- Sidebar folder tools ----------------------------------------------

    /// Runs a folder tool on a big stack: dispatch_command's future is larger
    /// than a debug test thread's 2 MB stack.
    fn folder_call(app: &AppHandle, name: &str, args: Value) -> Result<Value, ToolError> {
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(32 * 1024 * 1024)
                .spawn_scoped(scope, || {
                    tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .unwrap()
                        .block_on(run_tool(app, name, args, "folder-test"))
                })
                .unwrap()
                .join()
                .unwrap()
        })
    }

    fn stored_item(app: &AppHandle, id: &str) -> crate::projects::types::Project {
        crate::projects::storage::load_projects_data(app)
            .unwrap()
            .find_project(id)
            .cloned()
            .unwrap_or_else(|| panic!("{id} is stored"))
    }

    fn new_folder(app: &AppHandle, name: &str, parent: Option<&str>) -> String {
        let mut args = json!({ "name": name });
        if let Some(parent) = parent {
            args["parentId"] = json!(parent);
        }
        let folder = folder_call(app, "create_folder", args).unwrap();
        folder["folderId"].as_str().unwrap().to_string()
    }

    #[test]
    fn folder_tools_are_listed_rate_limited_and_not_on_the_dialog_server() {
        let tools = tool_registry();
        let dialog = dialog_tool_registry();
        for name in [
            "create_folder",
            "move_project",
            "rename_folder",
            "delete_folder",
        ] {
            let tool = find_tool(&tools, name);
            assert!(!tool["description"].as_str().unwrap().is_empty());
            assert!(RATE_LIMITED_TOOLS.contains(&name), "{name} writes");
            assert!(
                !dialog.as_array().unwrap().iter().any(|t| t["name"] == name),
                "{name} must not be on the dialog server"
            );
        }
        assert_eq!(
            find_tool(&tools, "move_project")["inputSchema"]["required"],
            json!(["projectId"])
        );
    }

    #[test]
    fn dialog_role_cannot_call_folder_tools() {
        let (_temp, app) = tool_fixture();
        let error = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(call_tool(
                &app,
                "create_folder",
                json!({ "name": "x" }),
                "anon",
                0,
                McpRole::Dialog,
            ))
            .unwrap_err();
        assert!(error.message.contains("Unknown dialog tool"));
    }

    #[test]
    fn create_folder_returns_the_id_nests_and_emits_invalidation() {
        let (_temp, app) = tool_fixture();
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let sink = events.clone();
        app.listen("cache:invalidate", move |event| {
            sink.lock().unwrap().push(event.payload().to_string());
        });

        let top = folder_call(&app, "create_folder", json!({ "name": "Clients" })).unwrap();
        let top_id = top["folderId"].as_str().unwrap().to_string();
        assert_eq!(top["id"], json!(top_id));
        assert_eq!(top["kind"], "folder");
        assert_eq!(top["name"], "Clients");
        assert!(stored_item(&app, &top_id).is_folder);
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.contains("projects")));

        let sub = new_folder(&app, "Acme", Some(&top_id));
        assert_eq!(
            stored_item(&app, &sub).parent_id.as_deref(),
            Some(top_id.as_str())
        );

        // A taken name gets a suffix, and the result says which name was used.
        let again = folder_call(&app, "create_folder", json!({ "name": "Clients" })).unwrap();
        assert_eq!(again["name"], "Clients (2)");

        // list_projects shows the new folder.
        let listed = folder_call(&app, "list_projects", json!({})).unwrap();
        assert!(listed
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["id"] == json!(sub) && p["kind"] == "folder"));
    }

    #[test]
    fn create_folder_refuses_bad_input() {
        let (_temp, app) = tool_fixture();
        let empty = folder_call(&app, "create_folder", json!({ "name": "  " })).unwrap_err();
        assert_eq!(empty.code, -32602);

        let unknown = folder_call(
            &app,
            "create_folder",
            json!({ "name": "x", "parentId": "nope" }),
        )
        .unwrap_err();
        assert_eq!(unknown.code, -32602);
        assert!(unknown.message.contains("Unknown parentId: nope"));

        let project = folder_call(
            &app,
            "create_folder",
            json!({ "name": "x", "parentId": "tool-p1" }),
        )
        .unwrap_err();
        assert!(
            project.message.contains("not a folder"),
            "{}",
            project.message
        );
    }

    #[test]
    fn move_project_into_a_folder_and_back_to_the_top_level() {
        let (_temp, app) = tool_fixture();
        let folder = new_folder(&app, "Clients", None);

        let moved = folder_call(
            &app,
            "move_project",
            json!({ "projectId": "tool-p1", "folderId": folder }),
        )
        .unwrap();
        assert_eq!(moved["parent_id"], json!(folder));
        assert_eq!(moved["kind"], "git");
        assert_eq!(stored_item(&app, "tool-p1").parent_id, Some(folder.clone()));

        // null and an omitted folderId both mean the top level.
        folder_call(
            &app,
            "move_project",
            json!({ "projectId": "tool-p1", "folderId": null }),
        )
        .unwrap();
        assert_eq!(stored_item(&app, "tool-p1").parent_id, None);

        folder_call(
            &app,
            "move_project",
            json!({ "projectId": "tool-p1", "folderId": folder }),
        )
        .unwrap();
        folder_call(&app, "move_project", json!({ "projectId": "tool-p1" })).unwrap();
        assert_eq!(stored_item(&app, "tool-p1").parent_id, None);
    }

    #[test]
    fn move_project_honours_the_position() {
        let (_temp, app) = tool_fixture();
        let a = new_folder(&app, "A", None);
        let b = new_folder(&app, "B", None);
        let c = new_folder(&app, "C", None);

        // Order at the top level is now A, B, C (folders first, then tool-p1).
        folder_call(
            &app,
            "move_project",
            json!({ "projectId": c, "folderId": null, "position": 0 }),
        )
        .unwrap();
        let order = |id: &str| stored_item(&app, id).order;
        assert!(order(&c) < order(&a));
        assert!(order(&a) < order(&b));

        let bad = folder_call(
            &app,
            "move_project",
            json!({ "projectId": c, "position": -1 }),
        )
        .unwrap_err();
        assert_eq!(bad.code, -32602);
    }

    #[test]
    fn move_project_refuses_a_folder_into_itself_or_its_subfolder() {
        let (_temp, app) = tool_fixture();
        let top = new_folder(&app, "Top", None);
        let sub = new_folder(&app, "Sub", Some(&top));
        let subsub = new_folder(&app, "SubSub", Some(&sub));

        let itself = folder_call(
            &app,
            "move_project",
            json!({ "projectId": top, "folderId": top }),
        )
        .unwrap_err();
        assert!(itself.message.contains("into itself"), "{}", itself.message);

        // Deep enough to also trip the depth limit: the descendant reason wins.
        let into_sub = folder_call(
            &app,
            "move_project",
            json!({ "projectId": top, "folderId": subsub }),
        )
        .unwrap_err();
        assert!(
            into_sub.message.contains("own descendant"),
            "{}",
            into_sub.message
        );
        assert_eq!(stored_item(&app, &top).parent_id, None);
    }

    #[test]
    fn move_project_refuses_wrong_ids() {
        let (_temp, app) = tool_fixture();
        let folder = new_folder(&app, "Clients", None);

        let unknown_item = folder_call(
            &app,
            "move_project",
            json!({ "projectId": "nope", "folderId": folder }),
        )
        .unwrap_err();
        assert!(unknown_item.message.contains("Unknown projectId: nope"));

        let unknown_folder = folder_call(
            &app,
            "move_project",
            json!({ "projectId": "tool-p1", "folderId": "nope" }),
        )
        .unwrap_err();
        assert!(unknown_folder.message.contains("Unknown folderId: nope"));

        let project_as_folder = folder_call(
            &app,
            "move_project",
            json!({ "projectId": folder, "folderId": "tool-p1" }),
        )
        .unwrap_err();
        assert_eq!(project_as_folder.code, -32602);
        assert!(project_as_folder.message.contains("not a folder"));
    }

    #[test]
    fn rename_folder_renames_and_refuses_projects() {
        let (_temp, app) = tool_fixture();
        let folder = new_folder(&app, "Clients", None);

        let renamed = folder_call(
            &app,
            "rename_folder",
            json!({ "folderId": folder, "name": "Customers" }),
        )
        .unwrap();
        assert_eq!(renamed["name"], "Customers");
        assert_eq!(stored_item(&app, &folder).name, "Customers");

        let project = folder_call(
            &app,
            "rename_folder",
            json!({ "folderId": "tool-p1", "name": "x" }),
        )
        .unwrap_err();
        assert!(project.message.contains("not a folder"));
        assert_eq!(stored_item(&app, "tool-p1").name, "jean");

        let unknown = folder_call(
            &app,
            "rename_folder",
            json!({ "folderId": "nope", "name": "x" }),
        )
        .unwrap_err();
        assert!(unknown.message.contains("Unknown folderId"));
    }

    #[test]
    fn delete_folder_only_deletes_an_empty_folder() {
        let (_temp, app) = tool_fixture();
        let full = new_folder(&app, "Clients", None);
        let empty = new_folder(&app, "Old", None);
        folder_call(
            &app,
            "move_project",
            json!({ "projectId": "tool-p1", "folderId": full }),
        )
        .unwrap();

        let refused = folder_call(&app, "delete_folder", json!({ "folderId": full })).unwrap_err();
        assert_eq!(refused.code, -32602);
        assert!(
            refused.message.contains("project 'jean' (tool-p1)"),
            "{}",
            refused.message
        );
        assert!(stored_item(&app, &full).is_folder);

        let deleted = folder_call(&app, "delete_folder", json!({ "folderId": empty })).unwrap();
        assert_eq!(deleted, json!({ "deleted": true, "folderId": empty }));
        assert!(crate::projects::storage::load_projects_data(&app)
            .unwrap()
            .find_project(&empty)
            .is_none());

        let project =
            folder_call(&app, "delete_folder", json!({ "folderId": "tool-p1" })).unwrap_err();
        assert!(project.message.contains("not a folder"));
        stored_item(&app, "tool-p1");
    }

    #[test]
    fn folder_tools_obey_the_rate_limit() {
        let (_temp, app) = tool_fixture();
        let prefs = crate::AppPreferences {
            jean_mcp_rate_limit_per_minute: 2,
            ..Default::default()
        };
        let path = crate::get_preferences_path(&app).unwrap();
        std::fs::write(path, serde_json::to_string(&prefs).unwrap()).unwrap();

        let source = format!("folder-rate-{}", uuid::Uuid::new_v4());
        let call = |n: u32| {
            std::thread::scope(|scope| {
                std::thread::Builder::new()
                    .stack_size(32 * 1024 * 1024)
                    .spawn_scoped(scope, || {
                        tokio::runtime::Builder::new_current_thread()
                            .enable_all()
                            .build()
                            .unwrap()
                            .block_on(call_tool(
                                &app,
                                "create_folder",
                                json!({ "name": format!("F{n}") }),
                                &source,
                                0,
                                McpRole::Full,
                            ))
                    })
                    .unwrap()
                    .join()
                    .unwrap()
            })
        };
        assert!(call(1).is_ok());
        assert!(call(2).is_ok());
        let limited = call(3).unwrap_err();
        assert!(
            limited.message.contains("rate limit"),
            "{}",
            limited.message
        );
    }

    #[test]
    fn report_tools_are_registered_and_rate_limited() {
        let tools = tool_registry();
        for name in [
            "create_report",
            "update_report",
            "list_reports",
            "read_report",
        ] {
            assert!(!find_tool(&tools, name).is_null(), "{name} missing");
        }
        assert!(RATE_LIMITED_TOOLS.contains(&"create_report"));
        assert!(RATE_LIMITED_TOOLS.contains(&"update_report"));
        assert!(!RATE_LIMITED_TOOLS.contains(&"read_report"));
        let update = find_tool(&tools, "update_report");
        assert_eq!(
            update["inputSchema"]["required"],
            json!(["reportId", "change"])
        );
    }

    #[test]
    fn report_tools_create_update_read_and_list() {
        let (temp, app) = tool_fixture();
        crate::chat::storage::save_metadata(
            &app,
            &crate::chat::types::SessionMetadata::new(
                "tool-s1".to_string(),
                "tool-wt".to_string(),
                "redirect notes".to_string(),
                0,
            ),
        )
        .unwrap();
        let wt = temp.path().join("tool-wt");
        std::fs::write(wt.join("audit.html"), "<h1>v1</h1>").unwrap();

        // Relative path resolves in the session's worktree; project defaults.
        let created = call_big_stack(
            &app,
            "create_report",
            json!({"title": "Audit", "files": ["audit.html"], "sessionId": "tool-s1", "tags": ["weekly"]}),
        )
        .unwrap();
        assert_eq!(created["kind"], "html");
        assert_eq!(created["projectId"], "tool-p1");
        assert_eq!(created["version"], 1);
        let id = created["id"].as_str().unwrap().to_string();

        let same = call_big_stack(
            &app,
            "update_report",
            json!({"reportId": id, "files": ["audit.html"], "change": "nothing", "sessionId": "tool-s1"}),
        )
        .unwrap();
        assert_eq!(same["unchanged"], true);
        assert_eq!(same["version"], 1);

        std::fs::write(wt.join("audit.html"), "<h1>v2</h1>").unwrap();
        let updated = call_big_stack(
            &app,
            "update_report",
            json!({"reportId": id, "files": ["audit.html"], "change": "new heading", "sessionId": "tool-s1"}),
        )
        .unwrap();
        assert_eq!(updated["unchanged"], false);
        assert_eq!(updated["version"], 2);

        let read =
            call_big_stack(&app, "read_report", json!({"reportId": id, "version": 1})).unwrap();
        assert_eq!(read["version"], 1);
        assert_eq!(read["versions"].as_array().unwrap().len(), 2);
        let path = read["files"][0]["path"].as_str().unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "<h1>v1</h1>");

        let listed = call_big_stack(&app, "list_reports", json!({"tag": "WEEKLY"})).unwrap();
        assert_eq!(listed["total"], 1);
        assert_eq!(listed["reports"][0]["latestVersion"], 2);

        // The report outlives the session.
        crate::chat::storage::delete_session_data(&app, "tool-s1").unwrap();
        let after = call_big_stack(&app, "read_report", json!({"reportId": id})).unwrap();
        assert_eq!(after["version"], 2);
        let view = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(crate::reports::get_report(app.clone(), id.clone()))
            .unwrap();
        assert!(!view.sources[0].alive);
    }

    #[test]
    fn report_tools_fail_on_limits_and_inline_markdown_reads_back() {
        let (temp, app) = tool_fixture();
        let big = temp.path().join("big.pdf");
        let file = std::fs::File::create(&big).unwrap();
        file.set_len(crate::reports::store::MAX_FILE_BYTES + 1)
            .unwrap();
        let path = big.to_string_lossy().to_string();

        let err = call_big_stack(
            &app,
            "create_report",
            json!({"title": "Big", "files": [path]}),
        )
        .unwrap_err();
        assert!(err.message.contains("force"), "{}", err.message);
        let forced = call_big_stack(
            &app,
            "create_report",
            json!({"title": "Big", "files": [path], "force": true}),
        )
        .unwrap();
        assert_eq!(forced["kind"], "pdf");
        assert_eq!(forced["projectId"], Value::Null);

        let md = call_big_stack(
            &app,
            "create_report",
            json!({"title": "Notes", "content": "# Hi"}),
        )
        .unwrap();
        let read = call_big_stack(&app, "read_report", json!({"reportId": md["id"]})).unwrap();
        assert_eq!(read["text"], "# Hi");
        assert!(call_big_stack(&app, "read_report", json!({"reportId": "../x"})).is_err());
    }
}
