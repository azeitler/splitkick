# Scheduled prompts (#38)

Saved prompts that a user, an agent or a repeat time starts again and again
are *automations*, a separate model: see [automations.md](automations.md).

One mechanism for every prompt that runs later: Claude's `ScheduleWakeup`,
the composer's *Send later…* / *Repeat…*, and the Splitkick MCP
`create_schedule`. All live in `schedules.json` (app data) and fire from Rust,
so no window has to be open.

## Files

- `jean-core/src/chat/schedules.rs`: model, store, fire path, agent schedules,
  end-of-run hook. In-memory copy behind one mutex; writes are temp + rename.
- `jean-core/src/background_tasks/mod.rs`: calls `fire_due()` every 10 s.
- `jean-core/src/chat/commands.rs`: Tauri-style commands; the queue drain
  calls `scheduled_run_finished()` after a queued message with `scheduleId`.
- `jean-core/src/jean_mcp_core.rs`: MCP `create_schedule`, `list_schedules`,
  `cancel_schedule`.
- `src-tauri/src/desktop_commands.rs`: `install_schedule_notifier()`.
- Frontend: `src/services/schedules.ts`, `src/lib/schedule-compose.ts`,
  `src/components/chat/ScheduleDialog.tsx`, `useComposerSchedule.tsx`,
  `ScheduledBanner.tsx`. The Scheduled sidebar tab
  (`src/components/projects/SidebarScheduledSection.tsx`) lists the
  schedules; a row opens `src/components/schedules/ScheduleDetailView.tsx`
  in the main area (`openScheduleView`, `useUIStore.activeScheduleId`, not
  persisted), with the run list from `ScheduleRuns.tsx`.

## Model (`Schedule`, snake_case, Pattern A)

| Field | Meaning |
| --- | --- |
| `origin` | `agent` (ScheduleWakeup, MCP) or `user` |
| `target` | `session` (into `session_id`), `new_session` (a new session in `worktree_id` per run) or `agent` (into the current session of the agent `agent_id`, resolved when it fires; see `agents.md`) |
| `agent_id` | `target: agent` only. `session_id` and `worktree_id` then hold where the agent was when the schedule was made. `cancel_session` does not cancel such a schedule |
| `session_id` | Where the schedule was made; for `new_session` only where the chat banner shows it |
| `template` | Queued-message fields overlaid on the session's saved settings at fire time. MCP servers by name only (`enabledMcpServers`), never their config. See "MCP servers" |
| `enabled` | `false` = paused |
| `recurrence` | `{cron, tz}`; absent = one-off, removed after it ran |
| `last_*` | Last run time, outcome (`queued`, `skipped`, `failed`), error, session |
| `history` | The last 50 fires, oldest first: `fired_at_unix`, `outcome`, `session_id`, `error`, and `end` / `ended_at_unix` once the queue drain reports the run's end (`completed`, `waiting`, `cancelled`, `failed`). Written in `apply_fire_result` / `take_due` and `scheduled_run_finished`. A run with no `end` takes its state from its session in the UI (`scheduleRunState`), because the frontend queue processor can send a scheduled prompt without the end report |

| `keep_run_sessions` | `new_session` only: how many run sessions stay (`None` = all). See "Run sessions" |

Every new field has `#[serde(default)]`: older files still load.

## Run sessions (#174)

A `new_session` schedule creates one session per run. Those sessions are
listed apart from the regular ones.

- **Mark:** `enqueue` writes `SessionMetadata.schedule_id` and
  `schedule_name` (the schedule's name, or the start of its prompt) on the
  run's new session; `to_session` shows them read-only on `Session`. Only
  `new_session` marks: a schedule that sends into an existing session never
  does. A fork (`fork.rs`) and a move (`prepare_moved_metadata`) clear both.
- **Backfill:** `load_all_from_disk` marks older run sessions from each
  `new_session` schedule's `history` (`backfill_run_sessions`): queued runs
  in the schedule's worktree, never the schedule's own `session_id`, never a
  session already marked.
- **Lists:** `src/lib/scheduled-run-sessions.ts` splits and groups the cards;
  `src/components/projects/ScheduledRunsGroup.tsx` is the collapsed
  "Scheduled runs" group, sub-grouped by schedule, newest first. Used by the
  sidebar tree (`WorktreeItem.tsx`) and the phone project view
  (`MobileWorktreeView.tsx`). The header keeps a dot for a run that waits,
  failed or is unread. Open state: `useProjectsStore.expandedScheduledRunIds`
  per worktree, not persisted (closed at start).
- **Retention:** after each successful fire (`fire_due`, `run_now`),
  `prune_run_sessions` archives the schedule's open run sessions past the
  newest `keep_run_sessions` through `commands::archive_session` (which calls
  `agents::session_gone`). Skipped (`run_is_protected`): a running session,
  one that waits for input or has queued prompts, a pinned or starred one
  (`ui-state.json`), and one with more than one run (someone replied).
  "Archive retention" then deletes them as usual.

## Fire path

1. `take_due()` takes enabled schedules with `fire_at_unix <= now`. A repeating
   one moves to its next time after now; a missed one (> 10 min late) runs
   once or is skipped (`schedule_missed_runs`).
2. `fire()`: for `new_session`, `create_session` first. Then the prompt goes
   into the session's `queued_messages` and `trigger_backend_queue_drain`
   sends it. The queue handles busy sessions and send races.
3. A fire error (session or worktree gone, archived) pauses the schedule and
   keeps it, also a one-off, with `last_error`.
4. After the run, the drain calls `scheduled_run_finished()`: a send error is
   recorded (the schedule stays on, Edit can fix it), then the notifier.

## MCP servers (#122)

A server config can hold tokens in its `env`, so `schedules.json` stores only
the server names.

- `mcp_names_only` turns the `mcpConfig` of a composer template into
  `enabledMcpServers`: in `create()`, and in `read_file()` for a file from
  before 1.8.1. That file is written again at once, and a left-over
  `schedules.tmp` is deleted.
- The queued message carries the names too. `mcp_resolve::queued_mcp_config`
  looks up the servers when the message leaves the queue (the backend drain and
  `dequeue_message`), so a rotated token is always the current one.
- A server that no longer exists does not stop the run. `fire()` finds it
  (`missing_mcp_servers`) and the prompt says so: "(Note from the schedule: MCP
  server not found: …)". Edit shows it as "not found".
- No `enabledMcpServers` (or `null`) = the servers of the session, as for a
  normal message.

## Edit (#121)

`EditScheduleDialog.tsx` adds the run settings to `ScheduleDialog`, with the
composer's pickers. It shows the template's value, else the session's (not for
`new_session`), else the default, and sends only what the user changed as
`update_schedule`'s `settings`. `apply_settings` lays the keys in `SETTING_KEYS`
over the template. A new backend also gets its own model, provider, mode and
MCP servers. A change to Yolo needs the same confirm as a new schedule.

The phone layout has no Scheduled view, so Edit is on desktop and wide web only.

## Modes

- Composer: the template carries the toolbar mode. Yolo needs the confirm in
  `ScheduleDialog`.
- MCP: `capped_mode()` = the lower of the calling session's and the target's
  mode (plan < build < yolo). An agent never schedules a run with more rights
  than it has. MCP schedules never replace another schedule; only a new
  `ScheduleWakeup` replaces the session's previous `ScheduleWakeup` (last
  wins, keyed by `tool_call_id`, never for an empty session id) (#118).
- At each fire, `cap_to_session_mode()` caps an agent schedule again: at the
  mode its target session has now, or the `default_execution_mode` preference
  when the session saved none (#123). A `new_session` run has no target session
  and keeps the mode from its creation.

## In the chat

- `ScheduledBanner.tsx` sits above the composer, outside the message list, so
  it stays in view while the chat scrolls (#124).
- `ScheduleGlyph.tsx` is the mark on session rows and tabs (#124). A row has one
  status, and "Scheduled" has a low priority, so the mark sits next to the
  status in every state. It reads `Session.scheduled_wakeup` (the next enabled
  schedule; none when all are paused) and shows nothing when the status is
  already "Scheduled". A new session row component renders it too.
- The `ScheduleWakeup` tool card (`useWakeupState` in `ToolCallInline.tsx`)
  reads its state from the schedules list by `tool_call_id`: pending, paused,
  skipped or failed. Only when the schedule left the list does it use the
  `chat:wakeup_*` events (fired, cancelled). A pause or an edit sends no such
  event (#123).

## Notifications

With a window, also a hidden one, the frontend's usual notification path
covers the run (closing the last window quits the app, or hides the windows
while sessions run). Only when no webview window exists while the app runs
does the desktop notifier show a native notification; a click opens the
session. That keeps it from notifying twice. The
headless server installs no notifier: a connected client notifies.

## Commands

`list_schedules`, `create_schedule`, `update_schedule`, `set_schedule_enabled`,
`run_schedule_now`, `delete_schedule` — jean-core commands, so only a
`dispatch.rs` arm. `create_schedule` and `update_schedule` take
`keepRunSessions` (absent = all), `update_schedule` also `settings` (see "Edit"); so does the MCP `create_schedule`, and
`list_schedules` returns it. Each mutation emits `cache:invalidate` with `schedules`.

## Closing the window

While an enabled schedule exists, closing the last window keeps the desktop app
running (tray icon on macOS and Windows). See `background-running.md`.
