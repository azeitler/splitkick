# Automations (#175)

An automation is a saved, reusable prompt run: a prompt with `{{param}}`
slots, a run template (backend, model, effort, mode) and a target. Each run
creates a **new session** (visible, resumable, searchable, with tools and
MCP) and puts the rendered prompt into its queue.

Automations are independent of scheduled prompts (`scheduled-prompts.md`):
own model, own file, own timer. They reuse the schedule helpers by calling
them, not by copying them.

Do not name it "Workflow" in the UI or in MCP tools: Claude Code has its own
`Workflow` tool, which runs inside Splitkick sessions.

## Files

| File | What |
| --- | --- |
| `jean-core/src/chat/automations.rs` | Model, store, param rendering, validation, run start, cron trigger (`fire_due`), run end (`run_finished`), commands |
| `jean-core/src/chat/private_store.rs` | Private JSON list files (0600, temp + rename, one mutex); used by schedules and automations |
| `jean-core/src/chat/schedules.rs` | Reused helpers: `next_occurrence`, `MISSED_AFTER_SECS`, `skip_missed_runs`, `queued_prompt`, `apply_template`, `capped_mode`, `run_end`, `notify_run_finished` |
| `jean-core/src/chat/commands.rs` | The queue drain reads `automationId` on a queued message and calls `run_finished` |
| `jean-core/src/background_tasks/mod.rs` | Calls `automations::fire_due` every 10 s, next to `schedules::fire_due` |
| `jean-core/src/jean_mcp_core.rs` | MCP `list_automations`, `run_automation`, `create_automation` (`tool_registry_automations`) |
| `jean-core/src/http_server/dispatch.rs` | Command arms |
| `src/services/automations.ts`, `src/types/automations.ts` | Frontend data |
| `src/components/projects/SidebarAutomationsSection.tsx` | The Automations tab list |
| `src/components/automations/` | Detail view, editor, run dialog, run list |
| `src/lib/automations-view.ts` | `openAutomationView`, `NEW_AUTOMATION_ID` (`useUIStore.activeAutomationId`, not persisted) |

## Model (`Automation`, snake_case, Pattern A)

| Field | Meaning |
| --- | --- |
| `prompt` | Text with `{{name}}` or `{{ name }}` slots. Braces around anything that is not a param name stay text |
| `params` | `{name, label, default?}`. Names: letters, digits, `_`, not starting with a digit |
| `template` | Queued-message fields overlaid on the new session: `backend`, `model`, `provider`, `effortLevel`, `thinkingLevel`, `executionMode`. Other keys are dropped on save (no MCP config, no tokens) |
| `target` | `{project_id, worktree}`; `worktree.kind` is `base` (the project's base checkout, made when missing), `worktree` (`worktree_id`) or `new_worktree` (a new worktree per run, named `<slug>-<run id>`; never deleted by the automation) |
| `trigger` | `{kind: "manual"}` or `{kind: "cron", cron, tz}` |
| `enabled` | Only the cron trigger reads it. Run now and MCP work while paused |
| `next_fire_unix` | Next cron time. Resume starts from now (no catch-up for the paused time) |
| `history` | Last 50 runs: `run_id`, `started_at_unix`, `trigger` (`manual`, `cron`, `mcp`), `params`, `outcome` (`queued`, `skipped`, `failed`), `session_id`, `worktree_id`, `error`, `end`, `ended_at_unix` |

Stored in `<app data>/automations.json`, loaded at startup.

## Rules

- **Render:** one pass. A given value (not blank), else the default, else an
  error. A value is never expanded again. An unknown param name is an error.
- **Save:** unique name (any case), a prompt and a project; every slot is a
  param; no param twice; a cron automation needs a default for every param
  and a valid rule.
- **Start:** resolve the target, `create_session` (name: automation name and
  param values), queue the prompt with `automationId` + `automationRunId`,
  start the backend queue drain. A start error is recorded as a `failed` run;
  a cron automation is then paused.
- **Modes:** the UI asks before saving Yolo. An agent (MCP `create_automation`
  and `run_automation`) gets `capped_mode(caller, automation)`: never more
  than its own session's mode. `anon` and `remote:…` callers count as plan.
- **Cron:** due → next time after now. More than 600 s late = missed: one run,
  or `skipped` when `schedule_missed_runs` is `skip`. A cron run is `skipped`
  ("The previous run is still running") while the last cron run's session
  still has its prompt queued or a run going. Manual and MCP runs always start.
- **Run end:** the backend drain reports it (`run_finished` → `end`, native
  notification when no window is open). When the frontend queue processor
  sends first, no end is reported: the UI then takes the state from the
  session (`automationRunState`).
- **Keep alive:** `has_enabled_schedules()` also counts an enabled cron
  automation, so closing the last window keeps the app running for it.

## Commands

`list_automations`, `create_automation {input}`, `update_automation
{automationId, input}`, `set_automation_enabled`, `run_automation
{automationId, params}`, `delete_automation`. jean-core commands, so only a
`dispatch.rs` arm each. Every change emits `cache:invalidate` with
`automations` and `sessions`. `run_automation` is boxed in the dispatcher: a
new-worktree run polls `get_worktree` through it.

## Not built yet

- **A `splitkick` CLI** to start runs from a shell. It must be a remote
  control of the running instance (its MCP socket or HTTP API), never a second
  process that writes the data folder: the folder has no lock, and two writers
  fire twice and overwrite each other (see `background-running.md`).
- **Event triggers** (a new issue, a push, a finished session).
- **Reports:** a run can write a report through MCP once Reports exist; the
  run list does not link to it yet.
