# Architecture Guide

High-level architectural overview and mental models for the Jean desktop application (Tauri + React).

## Philosophy

1. **Clarity over Cleverness** - Predictable patterns over magic
2. **AI-Friendly Architecture** - Clear patterns that AI agents can follow
3. **Performance by Design** - Patterns that prevent common performance pitfalls
4. **Security First** - Built-in security patterns for file system operations
5. **Extensible Foundation** - Easy to add new features without refactoring

## Mental Models

### The "Onion" State Architecture

State management follows a clear three-layer hierarchy:

```
┌─────────────────────────────────────┐
│           useState                  │  ← Component UI State
│  ┌─────────────────────────────────┐│
│  │          Zustand                ││  ← Global UI State
│  │  ┌─────────────────────────────┐││
│  │  │      TanStack Query         │││  ← Persistent Data
│  │  └─────────────────────────────┘││
│  └─────────────────────────────────┘│
└─────────────────────────────────────┘
```

**Decision Tree:**

```
Is this data needed across multiple components?
├─ No → useState
└─ Yes → Does this data persist between app sessions?
    ├─ No → Zustand
    └─ Yes → TanStack Query
```

See [state-management.md](./state-management.md) for detailed patterns.

### Event-Driven Bridge Architecture

Rust and React communicate through three patterns:

```
1. User Actions:
   Menu Click / Keyboard Shortcut / Command Palette → Command Execution → State Update

2. Frontend → Backend:
   React → invoke("command_name", args) → Rust handler → Response

3. Backend → Frontend:
   Rust background task → app.emit("event-name", data) → React listen() handler → State Update
   (Used by git status polling, PR status updates, worktree events)
```

### Backend-Owned Long-Running Jobs

Long-running operations that must survive web/mobile WebSocket disconnects
should be owned by Rust, not by a pending frontend `invoke()` response. The
frontend should start the job and receive an immediate job id; Rust
should run the process, persist the final state, and emit best-effort progress
events. After a disconnect-triggered reload, the frontend recovers from
persisted session/project data or job query commands instead of relying on the
original WebSocket response.

Current example: review magic uses `start_review_job`, which creates a Code
Review session with a running indicator and starts the AI/CodeRabbit review in a
Rust background task. AI review supports up to five distinct backend/model pairs
per worktree; each pair has its own model-compatible reasoning level. A batch of
AI reviews shares one Code Review session, and `review_results` stores the
backend/model results together so the review panel can switch between them;
entries are created with a running status so the dropdown can show loading
state before each result arrives.

### Client and Server Preference Ownership

Preferences use a strict ownership boundary. Display, input, notification, and
native-application choices are client-local and persist in the versioned
`jean-client-preferences-v1` browser storage record. Workflow and operational
configuration—including favorites, AI defaults, Magic Prompts, Git behavior,
providers, MCP, CLI sources, integrations, and Web Access—is instance-wide on
the selected Jean service.

`usePreferences()` temporarily overlays client values onto the legacy server
response so existing consumers remain compatible. `usePatchPreferences()`
partitions updates: client keys never cross the backend transport, while server
keys continue to use backend persistence. New code can use
`useClientPreferences()` directly.

Servers expose `get_server_preferences`, `update_server_preferences`, and
`get_server_capabilities`. Server preference responses omit client fields and
redact secrets to configured flags. Updates use an opaque revision string to
detect concurrent edits. Capabilities provide the server-owned Magic Prompt
catalog/defaults; the React UI retains bundled fallbacks for older servers.
Duplicate pairs are rejected while running. Job progress emits
`review-job:updated`.

### Command-Centric Design

All user actions flow through a centralized command system:

- **Commands** are pure objects with `execute()` functions
- **Context** provides all state and actions commands need
- **Registration** merges commands from different domains at runtime

This decouples UI triggers from implementations and enables consistent behavior.

## System Architecture

### Core Systems

Each major system has focused documentation:

- **[Command System](./command-system.md)** - Unified action dispatch
- **[Keyboard Shortcuts](./keyboard-shortcuts.md)** - Native event handling
- **[Native Menus](./menus.md)** - Cross-platform menu integration
- **[Data Persistence](./data-persistence.md)** - Disk storage patterns
- **[Session Forking](./session-forking.md)** - Copying a session's history into a continuable fork
- **[State Management](./state-management.md)** - Zustand + TanStack Query patterns
- **[Notifications](./notifications.md)** - Toast and native notifications
- **[Logging](./logging.md)** - Rust and TypeScript logging
- **[Webview Recovery](./webview-recovery.md)** - Empty-window recovery and the memory log
- **[Performance](./performance-patterns.md)** - Render optimization patterns
- **[Testing](./testing.md)** - Quality gates and test patterns
- **[Releases](./releases.md)** - Automated release process
- **[Auto-Updates](./auto-updates.md)** - Update system integration
- **[Bundle Optimization](./bundle-optimization.md)** - Build size optimization
- **[Code-block renderers](./code-block-renderers.md)** - Lazy rich renderers for fenced blocks (Mermaid)

Additional systems (no dedicated docs yet):

- **Terminal** - Built-in PTY terminal emulator (`src-tauri/src/terminal/`).
  On Unix, terminals launched with a command run it through the user's
  interactive login shell so package scripts and native CLI sessions inherit
  the same PATH as a normally opened terminal. Structured command arguments
  are shell-escaped before launch; Windows continues to invoke binaries or
  `.cmd`/`.bat` shims directly to avoid PowerShell argument rewriting.
  Sessions can use chat or terminal as their primary surface via
  `useUIStore.sessionPrimarySurface`. Full-screen terminal sessions own exactly
  one terminal instance via `sessionTerminalIds` and must render through
  `SingleTerminalView`/`terminal-instances.ts` so the selected experimental
  terminal renderer is respected; terminal tab bars remain only for side/drawer
  terminals. Full-screen pure CLI sessions persist their intent on `Session`
  (`primary_surface`, `terminal_command`, `terminal_label`) and lazily recreate
  a PTY only when the user reopens that session, so hidden historical CLI
  sessions do not start background processes. Native Claude terminal sessions
  receive a generated `--session-id` when created. Codex and OpenCode terminal
  sessions snapshot their backend history before launch and bind the single new
  native session/thread ID back to Jean metadata; ambiguous concurrent matches
  are never guessed. Cold restoration uses `claude --resume <id>`,
  `codex resume <id>`, or `opencode --session <id>` while preserving global
  permission/yolo flags. Legacy native terminal sessions without either a typed
  ID or persisted resume arguments show the native-history picker instead of
  silently launching an unrelated conversation. The native CLI picker also merges
  backend-owned history from local stores where stable (`~/.codex/sessions/**`
  and `~/.claude/projects/<escaped-cwd>/**`) and imports a chosen history row as
  a Jean terminal session running the backend's native resume command. Resumable
  Jean chat sessions can likewise be duplicated into a separate native-client
  terminal session from the session-tab context menu; the original chat session
  remains unchanged.

  **Codex terminal attention.** Full-screen Codex terminals receive a
  session-scoped `notify` override for the official `agent-turn-complete`
  event. Jean tails that notification file, persists the Codex thread id and
  terminal activity timestamp, marks the session waiting, invalidates session
  caches, and emits `terminal:attention`. Submitting terminal input clears the
  waiting state. The backing Jean `sessionId` must therefore be carried through
  terminal creation, native-session reconnect, frontend terminal persistence,
  `start_terminal`, and both native/WebSocket transports.

  **Web-mode persistence.** In web access (Axum HTTP server + WebSocket),
  panel/side/drawer and modal terminals survive a full browser refresh. Three
  pieces cooperate:

  **Native remote UI.** When the desktop app selects a remote Jean, it opens a
  window of its own for that connection and keeps the main window on the local
  backend (see `docs/developer/connection-windows.md`). The new window runs the
  same bundled React UI and routes shared backend commands and events to that
  server over authenticated HTTP/WebSocket transport. Local shell
  operations such as clipboard access, external URL opening, native menus, and
  notifications continue to use the local Tauri runtime. When the preferred
  editor is Zed, "Open in Editor" also stays local: Jean rewrites the remote
  filesystem path to `ssh://[user@]host[:port]/path` and launches the local
  `zed` CLI (SSH fields live on the remote connection profile).

  When an established WebSocket disconnects, **browser web access recovers in
  place** — it does not reload the page. A mobile browser drops the socket every
  time it suspends a background tab, and reloading there would discard the
  composer draft, the scroll position and every open modal whenever the user
  switches app. Instead `WsTransport` reconnects with backoff (the
  `allowReconnect` guard in `src/lib/transport.ts`, gated on `!isNativeApp()`),
  and on the second and later connects `App.tsx` calls
  `refetchBootstrapData()` plus `queryClient.invalidateQueries()`. That replays
  the events missed while the socket was down — dedup is by sequence number in
  `handleMessage`, so nothing is applied twice — and refetches every query,
  which is the in-memory equivalent of the old reload. A server that shipped new
  frontend code still prompts for a real reload through
  `checkWebClientVersion`.

  **Native remote clients keep the reload-free recovery UI they had**
  (`RemoteConnectionRecovery`) and never open a second socket. The current
  Every Web Access browser keeps its own view (project, session modal, active
  session, phone tab, zen mode) in `localStorage` (`src/lib/web-device-view.ts`,
  saved by `useWebDeviceViewPersistence`). A full reload — an iOS process end,
  the Reload toast — opens that view, not the host's, and the browser writes the
  host's view fields back into the shared UI state unchanged (#72).
  1. **Backend PTY registry** (`src-tauri/src/terminal/registry.rs`) keeps the
     real `portable_pty` process alive in `TERMINAL_SESSIONS` keyed by
     `terminal_id`. The frontend is a viewer; refresh never kills the PTY.

  2. **Event replay buffer** (`src-tauri/src/http_server/mod.rs`,
     `TERMINAL_BUFFER_MAX_EVENTS = 12000` events/terminal and
     `TERMINAL_BUFFER_MAX_BYTES = 3MB` per terminal) holds the most
     recent `terminal:output` and `terminal:started` envelopes with monotonic
     sequence numbers. After a full-page refresh, `requestTerminalReplay` asks
     for events after a given `last_seq` and the backend streams the buffered
     slice.

  3. **UI state hydration** (`src/hooks/useUIStatePersistence.ts`,
     `restoreTerminalRuntimeState`) is web-only. On load it reads
     `terminal_instances` / `terminal_active_ids` / `terminal_panel_open` /
     `terminal_visible` from `ui_state.json`, then asks the backend for
     `get_active_terminals`. Only persisted terminals whose IDs are still live
     survive the filter; dead-PTY entries are cleared along with their
     `sessionTerminalIds` mappings.

  The frontend module-level Map in `src/lib/terminal-instances.ts` is the
  xterm.js cache; it survives React mount/unmount but not page refresh. After a
  refresh, `attachToContainer` checks `has_active_terminal` and, if true, calls
  `requestTerminalReplay(terminalId, 0)` so the buffered output is painted back
  into a fresh xterm.

  **Ordering pitfall.** `TerminalView`'s auto-create-default-shell effect is
  gated by `useUIStore.uiStateInitialized`. That flag flips to `true` only
  after `useUIStatePersistence` finishes its async hydrate — otherwise the
  effect would race `restoreTerminalRuntimeState`, spawn a phantom shell that
  gets overwritten when restore completes, and leave an orphan PTY in
  `TERMINAL_SESSIONS`. Don't remove the `uiStateInitialized` guard without
  re-checking the race.

- **Background Tasks** - Git/PR polling with focus-aware intervals (`src-tauri/src/background_tasks/`); Auto Fix issue polling/planning/yolo handoff and scheduler active-hours window via `chrono` local time with midnight-crossing support (`src-tauri/src/auto_fix/`)
- **HTTP Server** - Tauri-free Axum server + WebSocket from `jean-core`; `src-server` provides the standalone Tokio adapter. See [server-architecture.md](./server-architecture.md).
- **Diagnostics** - CPU/memory monitoring panel (`src-tauri/src/diagnostics/`)
- **MCP** - Model Context Protocol server integration with per-project overrides (`src/services/mcp.ts`). First-party **Jean MCP** (`jean-core/src/jean_mcp_core.rs`) exposes project/worktree/session tools, usage + session model/status controls (`get_usage`, `set_session_model`, `set_session_status` — pins the manual `status_override` so an agent can mark its own session `completed`; `add_follow_up` — adds a note to the session's follow-up list, never sent automatically; every add (MCP or graph request) emits `follow-ups:added` with `emit_all`, and each client opens that session's follow-up popover; `list_follow_ups` / `edit_follow_up` — read the notes with their ids, change text or done, or remove one (an unknown id is an error); `set_session_todo` — sets or clears the session's To-Do mark (`SessionMetadata.todo_at`, written only by `jean-core/src/chat/todo.rs`, never synced back from `Session`; a fork clears it, a move keeps it; shown by the sidebar and Home To-Do sections, #125); `rename_session` and `set_session_label` — rename the session or set/clear its one label (`{name, color?}` or `clear: true`; both default to the calling session; without `color` a name already used on a session or worktree keeps its spelling and colour, else `#eab308`); the label goes through `update_session_state`, whose worktree-scoped `cache:invalidate` refetch runs `syncSessionLabels` (`src/services/chat.ts`), so `useChatStore.sessionLabels` follows outside writes, clears included, on native and web clients; `add_artifact` — registers a file or URL the agent produced, stored as `SessionMetadata.artifacts` and changed through `edit_session_artifacts` (`jean-core/src/chat/artifacts.rs`, one atomic op under the metadata lock, deduped by target), shown in the Artifacts tab of the left panel (#107); its description and its result (`reminder`) tell the model to also show the artifact in the chat reply, because models otherwise answer with the artifact alone; re-registering a target adds an `ArtifactVersion` with a copy of the file in `sessions/data/<id>/artifacts/` (taken before the metadata lock, recorded under it, orphaned copies deleted after; equal SHA-256 adds no version), and fork/transfer carry the copies (#108)), Run-command / panel-command dev environments (`get_run_environments`: running state, worktree/base session, startup command, ports, URL), plus the ship loop: `create_commit`, `push_worktree`, `detect_open_pr`, `create_pull_request`, `merge_pull_request`, `run_review` (thin wrappers over existing project commands), and sidebar folders: `create_folder` (`name`, optional `parentId`; returns `folderId`), `move_project` (`projectId` = project or folder, `folderId` = target folder or null/omitted for the top level, optional `position`), `rename_folder` (`folderId`, `name`) and `delete_folder` (`folderId`, empty folders only; the error names what is inside). They call the sidebar's own `create_folder` / `move_item` / `rename_folder` / `delete_folder` commands through `dispatch_command`, which emit `cache:invalidate` `projects` with `emit_all` so the native and web sidebars refresh at once. Cross-project session questions are answered in one call by `list_all_sessions` (`jean-core/src/chat/overview.rs`) and `search_sessions` (`jean-core/src/chat/search.rs`), so an agent never fans out over `list_projects → list_worktrees → list_sessions`; both filter server-side and enrich (`includeRecap`, `includeOpenWork`) only the page they return, and neither touches the network. `list_automations` / `run_automation` / `create_automation` — saved prompt runs with `{{param}}` slots; each run is a new session, the mode is capped at the caller's (see `automations.md`). The server also sends MCP `instructions` on `initialize` and serves two backend-neutral prompts (`review_sessions_for_archiving`, `find_session`) from `prompts/list` + `prompts/get`, answered locally by the stdio child.
- **Model Catalog** - CDN-driven model lists and reasoning capabilities with bundled offline fallback ([model-catalog.md](./model-catalog.md))
- **CLI Management** - Claude CLI, Codex CLI, Cursor CLI, OpenCode, PI, Command Code, Grok, Kimi Code, and gh CLI installation/versioning (backend-specific modules under `src-tauri/src/`)
  - **GitHub CLI is optional.** Setup is complete with one ready AI backend (`src/lib/startup-onboarding.ts`); onboarding offers "Skip, I don't use GitHub". GitHub features catch a missing or logged-out `gh` with `isGhAuthError` and show "GitHub CLI is not set up": inline via `GhAuthError` / `GhCliNotSetUp` (`src/components/shared/GhAuthError.tsx`), in toasts via `toastGitHubError` (`src/lib/gh-cli-setup.ts`). Both open the gh setup step (`openGhCliSetup`). Background PR polling logs these failures at trace level only (`is_gh_unavailable_error`).

Cursor-specific notes:

- Cursor auth/status checks must use short timeouts; `cursor-agent status/about` can hang indefinitely
- Cursor chat integration should use `cursor-agent --print --output-format stream-json` and parse structured NDJSON, not terminal text scraping
- Cursor only supports `--mode plan` and `--mode ask`; build/yolo omit `--mode` (defaults to full agent) and use `--sandbox disabled --force`
- Cursor `plan` runs synthesize an `EnterPlanMode` timeline item from Jean so the native plan banner/instructions survive streaming + JSONL reload
- Cursor history repair should prefer complete message snapshots / repeated-prefix cleanup; avoid destructive suffix trimming during reload

Grok-specific notes:

- Grok chat uses ACP over stdio (`grok --no-auto-update agent --no-leader stdio`) instead of `grok -p`, because headless `-p` streaming JSON does not expose reliable tool-call events.
- Grok ACP processes are kept warm per Jean session and reused for follow-up prompts, then idle-stopped after five minutes. If the process is gone (app restart, crash, cancellation, model/mode flag change), Jean spawns a new ACP process and reloads via persisted `grok_session_id`.
- ACP `session/update` chunks are mapped to Jean's common chat stream events (`chat:chunk`, `chat:tool_use`, `chat:tool_result`, `chat:done`), and ACP session ids are persisted as `grok_session_id` for later `session/load`.
- Jean implements the minimal ACP client surface Grok needs for headless tool execution: `session/request_permission`, `terminal/*`, and text-file read/write requests. Plan mode auto-approves research tools (`read`/`search`/`think`/`fetch`/`execute`, including `run_terminal_command` / `terminal/*`) so investigations can use `gh`/`git`/`rg`/etc., and denies mutating file tools (`edit`/`delete`/`move`/`write`) plus hard-blocks `fs/write`; build/yolo auto-approve via ACP/CLI flags. Synthetic ExitPlanMode is only injected for plan-like content (not short research preambles).
- **All modes** launch Grok ACP with `--no-plan`. Grok's native `exit_plan_mode` requires the TUI approval surface ACP cannot show; leaving native plan enabled caused Jean plan-mode turns to hang after research. Jean plan mode is enforced with a plan-mode system instruction, mutation-blocking tool permissions, and synthetic ExitPlanMode. Build/yolo also pass `--always-approve`.
- Grok CLI currently advertises `promptCapabilities.image: false`. Jean rejects raster image attachments before saving or sending them, preserves already-pending images so the user can switch backends, and also validates Grok messages in Rust to prevent binary files from reaching ACP text-file reads. SVG attachments remain supported as text files.
- **MCP:** Jean discovers Grok-visible servers from `~/.grok/config.toml` / project `.grok/config.toml`, plus Claude/Cursor/`.mcp.json` compat sources (same merge set as grok-build). Health uses `grok mcp doctor --json`. On each turn Jean (1) temporarily syncs `disabled_mcp_servers` so only session-enabled servers auto-load, (2) passes enabled configs as ACP `mcpServers` on `session/new`/`session/load`, then (3) restores the previous disabled list when the turn ends. Unix detached hosts receive MCP via `--mcp-servers-file`.

Kimi Code-specific notes:

- Jean manages the official `@moonshot-ai/kimi-code` npm package or uses a `kimi` binary from `PATH`.
- Interactive chat uses the official `kimi acp` stdio protocol. Jean maps ACP text, thinking, tool, image, session-resume, cancellation, and permission-mode behavior into the shared chat event model.
- Jean maps execution modes to Kimi's native modes: `plan` → `plan`, `build` → `auto`, and `yolo` → `yolo`. Final plan text is exposed through Jean's standard plan-approval tool shape.
- Kimi session IDs are persisted as `kimi_session_id`; each follow-up starts a fresh ACP process and uses `session/resume` for conversation continuity. On Unix, interactive turns run through a detached Jean ACP host (`--jean-kimi-acp-host`) that owns Kimi's stdio, appends ACP updates to the run JSONL, accepts cancellation over a short local socket, and can be reattached through `resume_session` after Jean restarts. Windows retains the attached, non-survivable fallback.
- Configured models are discovered with `kimi provider list --json`. Magic-prompt operations use `kimi -p` with strict JSON instructions and validation because Kimi Code does not expose a native JSON Schema output flag.
- MCP entries are discovered from `~/.kimi-code/mcp.json` and project-local `.kimi-code/mcp.json`; Kimi Code loads those servers when the ACP session starts.

### Component Hierarchy

```
MainWindow (Top-level orchestrator)
├── DevModeBanner (dev-only overlay)
├── TitleBar (Window controls + toolbar)
├── VerticalNavLayout (desktop: nav + collapsible, pixel-resizable panel)
│   ├── VerticalNav (Home, tabs, Scheduled, Archived)
│   └── ProjectsSidebar (panel of the selected tab)
│       └── ProjectTree → WorktreeList per project
├── MainWindowContent (Primary content area)
│   ├── ChatWindow (when worktree selected — always shows chat view)
│   │   ├── Chat view (VirtualizedMessageList + ChatInput + ChatToolbar)
│   │   ├── Full-screen terminal surface (optional primary worktree surface)
│   │   ├── TerminalPanel (integrated PTY terminal)
│   │   └── ReviewResultsPanel (AI code review findings)
│   ├── ProjectCanvasView (when project selected, no active worktree)
│   └── Welcome screen (when nothing selected)
└── Global Overlays
    ├── CommandPalette
    ├── PreferencesDialog
    ├── ProjectSettingsDialog
    ├── CommitModal
    ├── OnboardingDialog / FeatureTourDialog / JeanConfigWizard
    ├── CliUpdateModal / UpdateAvailableModal / CliLoginModal
    ├── OpenInModal
    ├── WorkflowRunsModal
    ├── MagicModal / ReleaseNotesDialog / UpdatePrDialog
    ├── NewWorktreeModal / BranchConflictDialog
    ├── AddProjectDialog / GitInitModal
    ├── ArchivedModal / CloseWorktreeDialog / QuitConfirmationDialog
    └── Toaster (Notifications)
```

### Sidebar Sticky Stack

The sidebar is the vertical navigation (`VerticalNav.tsx`: Home, Projects, Recent, Starred, To-Do, Agents, Graphs, Servers, Scheduled, Archived) and a panel (`ProjectsSidebar.tsx`) with the list of the selected tab, in the app and in web access alike. The tab is `sidebarTab` in the UI store, persisted as `sidebar_tab` (an unknown stored value falls back to Projects, `isSidebarTab`). The Projects panel stays mounted (only `invisible`) under the other tabs, so its scroll position survives and a jump from another tab can reveal its row there. A Starred click keeps the Starred tab and only reveals the row behind it; the command palette switches to Projects (`showProjectsTab`). `useSidebarReveal` scrolls only once the target row has stopped moving, because groups above it (a project's Starred group, a session list) can still be loading.

The Projects tab scrolls one folder and project tree with a sticky stack (#45). The tree root has no header rows: it lists the folders, then the root projects (folders first in every level, the order `move_item` keeps). New project, New folder and Expand / Collapse all sit in `ProjectsPanelToolbar` above the scroller. The parts that bite:

- **Pure CSS for the sticking.** Top-level folder rows, project rows and worktree rows are `position: sticky`. Their `top` values come from CSS variables in `src/App.css`: `--sb-row-h` and `--sb-row-gap` on `.sidebar-sticky-scroll`, root slots on `.sidebar-sticky-tree`, and the slots inside a top-level folder on `.sidebar-sticky-folder-children` (`--sb-folder-top`, `--sb-project-top`, `--sb-worktree-top`). Change the stack there, not in components.
- **Containing blocks decide the hand-over.** A row sticks only inside its parent, so each sticky row stays a direct child of the wrapper that holds its children (project → worktree list, worktree → session list). The `ProjectTree` root is `display: contents`.
- **Fixed heights.** Rows are `h-8` and headers `--sb-sec-h`. A row that grows makes the next level overlap. Filter inputs sit outside the sticky blocks for this reason. The 2 px between a row and its children (`--sb-row-gap`) belongs to the row's sticky block (`pb-0.5` while children show; the child list drops its top padding), and every slot steps by row + gap. Spacing that lives in a scrolling list vanishes from the stack, which a selection pill makes visible (#59).
- **Stuck state needs script.** WebKit has no scroll-state container queries. `useSidebarStickyStack` marks stuck elements (`data-sidebar-stuck`) and the lowest one (`data-sidebar-stack-bottom`, draws the hairline). Collapsing a stuck row calls `keepStuckRowInSlot` (`sidebar-sticky.ts`).
- **Reveal and focus** land below the stack through `scroll-margin-top` on session rows (App.css).
- **A folder is a drop target on its row only** (`ProjectTree`, `project-tree-drop.ts`). Its wrapper also holds the child rows; as a target it made a drag of the first child read as "before / into the folder" and moved the child (to the end of the folder or out of it). Below an open folder's row, "after the folder" is not offered: the lower part of the row means "into the folder".
- **The sort is display-only** (#186). `ProjectsSortMenu` sets `projectsSort` / `projectsSortDirection` in the UI store (persisted as `projects_sort`, `projects_sort_direction`; manual writes no key). `useProjectsSiblingOrder` (`project-tree-sort.ts`) orders each level for the tree and the phone's Home project list; folders stay first, a folder's last activity is its newest child's. The saved `order` never changes, so a drag in a sorted tree can only move an item into a folder or to the root (`canReorder` in `project-tree-drop.ts`).
- **Folder icon and color** are `Project.icon` / `Project.color` (folders only), set with `set_folder_style` from the folder context menu (`FolderStyleDialog`, reusing `InstanceColorSwatches` and `InstanceIconPicker`). `FolderGlyph` draws them and lazy-loads the Lucide icon module.

### Canvas View

**ProjectCanvasView** (`src/components/dashboard/ProjectCanvasView.tsx`) shows sessions across all worktrees in a project, grouped by worktree with section headers. Sessions are opened via `SessionChatModal` overlay.

Shared infrastructure in `src/components/chat/`:

- `SessionListRow.tsx` - Compact row component for list view
- `session-card-utils.tsx` - `computeSessionCardData()` and `SessionCardData` type
- `hooks/useCanvasKeyboardNav.ts` - Arrow key navigation with visual-position neighbor finding
- `hooks/useCanvasShortcutEvents.ts` - Event handlers for plan/recap/approve shortcuts
- `hooks/useCanvasStoreState.ts` - Store state subscriptions for card data

### File Organization

```
src/
├── components/
│   ├── actions/           # ActionsSidebar
│   ├── archive/           # ArchivedView (main area) and ArchivedModal (phone)
│   ├── chat/              # ChatWindow + 50 files, 12 extracted hooks in chat/hooks/
│   ├── command-palette/   # CommandPalette (cmdk-based)
│   ├── commit/            # CommitModal
│   ├── dashboard/         # ProjectCanvasView
│   ├── layout/            # MainWindow, MainWindowContent, sidebars, update modals
│   ├── magic/             # MagicModal, LoadContextModal, ReleaseNotesDialog, UpdatePrDialog
│   ├── onboarding/        # OnboardingDialog, FeatureTourDialog, JeanConfigWizard
│   ├── open-in/           # OpenInButton, OpenInModal
│   ├── preferences/       # PreferencesDialog, DiagnosticsPanel, 8 settings panes
│   ├── projects/          # ProjectTree, WorktreeList, AddProjectDialog, ProjectSettingsDialog
│   ├── shared/            # FailedRunsBadge, GhAuthError, OpenPRsBadge, WorkflowRunsModal
│   ├── titlebar/          # TitleBar, platform-specific window controls
│   ├── ui/                # 45+ shadcn/ui primitives
│   └── worktree/          # NewWorktreeModal, BranchConflictDialog
├── hooks/                 # 20+ global hooks
│   ├── useUIStatePersistence.ts      # Persist UI state to disk
│   ├── useSessionStatePersistence.ts # Persist session state to disk
│   ├── useMainWindowEventListeners.ts # Global keyboard/event handlers
│   ├── useArchiveCleanup.ts          # Auto-cleanup old archived items
│   ├── useAutoArchiveOnMerge.ts      # Archive worktrees when PRs merge
│   ├── usePrWorktreeSweep.ts         # Sync PR worktrees for polling
│   ├── useCliVersionCheck.ts         # CLI version monitoring
│   ├── useTerminal.ts                # PTY terminal lifecycle
│   └── ...                           # useGhLogin, useSessionPrefetch, etc.
├── lib/
│   ├── commands/          # Command system (registry + 6 domain command files)
│   ├── query-client.ts    # TanStack Query client configuration
│   ├── logger.ts          # Frontend logging
│   ├── sounds.ts          # Audio feedback
│   └── ...                # utils, platform detection, theme, recovery
├── services/              # TanStack Query hooks + Tauri invoke wrappers
│   ├── chat.ts            # Session/message queries and mutations
│   ├── claude-cli.ts      # Claude CLI queries
│   ├── projects.ts        # Project/worktree queries
│   ├── github.ts          # GitHub issue/PR queries
│   ├── git-status.ts      # Git status polling + events
│   ├── mcp.ts             # MCP server configuration
│   ├── preferences.ts     # App preferences queries
│   ├── ui-state.ts        # UI state persistence queries
│   └── ...                # files, gh-cli, pr-status, skills
├── store/                 # Zustand stores
│   ├── chat-store.ts      # Active sessions, streaming state, canvas tabs
│   ├── projects-store.ts  # Selected project/worktree, sidebar state
│   ├── terminal-store.ts  # Terminal instances and state
│   └── ui-store.ts        # Sidebar visibility, modal state, preferences cache
└── types/                 # Shared TypeScript types
    ├── chat.ts, preferences.ts, projects.ts, ui-state.ts
    ├── github.ts, gh-cli.ts, claude-cli.ts, pr-status.ts
    └── diagnostics.ts, keybindings.ts, terminal.ts, commands.ts
```

## Rust Backend Modules

```
src-tauri/src/
├── lib.rs                 # App setup, AppState, AppPreferences, UIState structs, command registration
├── main.rs                # Entry point
├── chat/                  # Session lifecycle management
│   ├── commands.rs        # Tauri commands (send message, create session, image processing)
│   ├── claude.rs          # Claude CLI process spawning and management
│   ├── pi.rs              # PI RPC host/stream parsing/steering integration
│   ├── detached.rs        # Detached process recovery (survives app quit via nohup)
│   ├── registry.rs        # Active session registry
│   ├── storage.rs         # Session data on disk
│   ├── tail.rs            # JSONL output file tailing for real-time streaming
│   ├── naming.rs          # AI-powered session naming
│   ├── run_log.rs         # Run history logging
│   └── types.rs           # Chat domain types
├── projects/              # Project and worktree management
│   ├── commands.rs        # Tauri commands (CRUD, git ops, PR creation)
│   ├── git.rs             # Git operations (commit, branch, worktree management)
│   ├── git_status.rs      # Git status parsing
│   ├── github_issues.rs   # GitHub Issues API
│   ├── github_actions.rs  # GitHub Actions API
│   ├── pr_status.rs       # PR status tracking
│   ├── saved_contexts.rs  # Context saving with AI summarization
│   ├── storage.rs         # Project data on disk
│   └── types.rs           # Project domain types
├── background_tasks/      # Background polling manager
│   └── commands.rs        # Focus-aware git/PR polling with tiered intervals
├── http_server/           # Embedded web server for headless mode
│   ├── server.rs          # Axum HTTP server setup
│   ├── websocket.rs       # WebSocket for real-time events
│   ├── dispatch.rs        # Request routing to Tauri commands
│   └── auth.rs            # Bearer token authentication
├── terminal/              # Built-in terminal emulator
│   ├── commands.rs        # Tauri commands (create, write, resize)
│   ├── pty.rs             # Platform PTY implementation
│   ├── registry.rs        # Terminal instance registry
│   └── types.rs           # Terminal types
├── diagnostics/           # System monitoring
│   └── commands.rs        # CPU/memory sampling via sysinfo crate
├── claude_cli/            # Claude CLI binary management
│   ├── commands.rs        # Install, version check, path resolution
│   └── config.rs          # CLI configuration
├── gh_cli/                # GitHub CLI binary management
│   ├── commands.rs        # Install, version check, auth status
│   └── config.rs          # GH CLI configuration
└── platform/              # Platform abstractions
    ├── process.rs         # silent_command() - prevents Windows console flash
    └── shell.rs           # Default shell detection
```

## Performance Patterns

### The `getState()` Pattern (Critical)

**Problem**: Store subscriptions in callbacks cause render cascades.

**Solution**: Use `getState()` for callbacks that need current state:

```typescript
// ✅ Good: Stable callback, no cascades
const handleAction = useCallback(() => {
  const { currentData, updateData } = useStore.getState()
  updateData(currentData.modified)
}, []) // Empty deps - stable reference

// ❌ Bad: Re-creates on every state change
const { currentData, updateData } = useStore()
const handleAction = useCallback(() => {
  updateData(currentData.modified)
}, [currentData, updateData]) // Cascades on every change
```

See [performance-patterns.md](./performance-patterns.md) for complete patterns.

## Security Architecture

### Rust-First Security

All file operations happen in Rust with built-in validation:

```rust
// Path validation prevents traversal attacks
fn is_blocked_directory(path: &Path) -> bool {
    let blocked_patterns = ["/System/", "/usr/", "/etc/", "/.ssh/"];
    blocked_patterns.iter().any(|pattern| path.starts_with(pattern))
}
```

### Input Sanitization

```rust
// Filename sanitization
pub fn sanitize_filename(filename: &str) -> String {
    filename.chars()
        .filter(|c| !['/', '\\', ':', '*', '?', '"', '<', '>', '|'].contains(c))
        .collect()
}
```

## Integration Patterns

### Multi-Source Event Coordination

The same action can be triggered from multiple sources:

```typescript
// All trigger the same command
handleKeyboard('cmd+comma') → commandContext.openPreferences()
handleMenu('menu-preferences') → commandContext.openPreferences()
handleCommand('open-preferences') → commandContext.openPreferences()
```

### Atomic File Operations

All disk writes use atomic operations to prevent corruption:

```rust
// Write to temp file, then rename (atomic)
std::fs::write(&temp_path, content)?;
std::fs::rename(&temp_path, &final_path)?;
```

### Image Processing

Images pasted, dropped, or selected from the native file picker into chat are processed in Rust before saving:

- **Resize**: Max 1568px on longest side (Claude's internal limit)
- **Compress**: Opaque PNGs → JPEG at 85% quality (typically 5-10x smaller)
- **Skip**: GIFs (may be animated), images < 50KB, already-compressed formats
- Token cost: `(width × height) / 750` tokens per image

### Headless Mode

The embedded Axum HTTP server enables running Jean without the native window:

- Serves the bundled frontend via `ServeDir`
- WebSocket provides real-time event streaming (mirrors Tauri's `emit`/`listen` pattern)
- Bearer token authentication; configurable port; localhost-only by default

## Development Workflow

### Quality Gates

Before any changes are committed:

```bash
bun run check:all  # Runs all checks
```

This includes:

- TypeScript type checking
- ESLint linting
- Prettier formatting
- Vitest tests
- Rust formatting (cargo fmt)
- Rust linting (clippy)
- Rust tests

### Documentation-Driven Development

1. **Understand patterns** - Read relevant docs in `docs/developer/`
2. **Follow established patterns** - Don't invent new approaches
3. **Update docs** - Document new patterns as they emerge
4. **Test comprehensively** - Use the established testing patterns

## Extension Points

### Adding New Features

1. **Commands** - Add to appropriate command group file
2. **State** - Choose appropriate layer (useState/Zustand/TanStack Query)
3. **UI** - Follow component architecture guidelines
4. **Persistence** - Use established data persistence patterns
5. **Testing** - Add tests following established patterns
6. **Documentation** - Update relevant docs

### Adding New Systems

When adding entirely new systems:

1. **Create focused docs** - Add new file to `docs/developer/`
2. **Follow architectural patterns** - Use established bridge patterns
3. **Integrate with command system** - Make actions discoverable
4. **Add keyboard shortcuts** - Follow shortcut conventions
5. **Update this guide** - Add system to architecture overview

## Best Practices Summary

1. **Follow the onion** - Use the three-layer state architecture
2. **Commands everywhere** - Route all actions through the command system
3. **Performance first** - Use `getState()` pattern to avoid cascades
4. **Security by default** - Validate all inputs, especially file paths
5. **Event-driven bridges** - Keep Rust and React loosely coupled
6. **Test everything** - Use quality gates to maintain code health
7. **Document patterns** - Keep docs current as patterns evolve

### Cross-platform CLI resolution and launch

When resolving external CLIs from PATH, use `crate::platform::detect_cli_in_path()` or
`crate::platform::find_cli_in_host_path()` instead of parsing `where`/`which` output manually.
On Windows, npm installs can return an extensionless Unix shim before the runnable `.cmd`/`.exe`
shim; the shared selector ranks `.exe`, `.cmd`, `.bat`, extensionless, then `.ps1`.

When launching a resolved CLI path, use `crate::platform::cli_command()` instead of
`silent_command()` directly. It keeps `CREATE_NO_WINDOW`, redirects an extensionless Windows shim to
its `.exe`/`.cmd`/`.bat` sibling, and routes commands through WSL when WSL mode is enabled. Pass the
working directory as the `cwd` argument so WSL launches receive `wsl.exe --cd ...` rather than a
host-only cwd. Use `host_cli_command()` instead when the arguments are host paths that a Linux CLI
inside the WSL distro could not act on, such as `npm install --prefix <app data dir>`.

A `.cmd`/`.bat` shim cannot be launched by `CreateProcessW` directly, and the two ways to launch one
are not interchangeable. `cli_command()` wraps it in `cmd.exe /C`, which tolerates arguments
containing newlines — agent backends pass whole chat prompts and pretty-printed JSON schemas as
arguments, so they need this. `host_cli_command()` instead leaves the shim as the program so
`std::process` builds the `cmd.exe` line, escaping each argument for batch parsing, quoting the line
so a spaced shim path such as `C:\Program Files\nodejs\npm.cmd` still parses, and passing `/d` so
AutoRun cannot run. `std` rejects CR/LF in batch arguments, so only use `host_cli_command()` where
arguments are simple values such as package names and paths. Do not hand-roll either wrap at a call
site.

To launch a tool by bare name from PATH (`npm`, `npx`, `node`), use
`crate::platform::path_tool_command()`. Windows `PATH` search only appends `.exe`, so spawning bare
`npm` cannot find the `npm.cmd` a stock Node.js install ships (coollabsio/jean#675). A test in
`platform/cli_detect.rs` fails the build if `npm`/`npx` are ever spawned by bare name again.

When opening a URL in the system browser, use `crate::platform::open_url_in_browser()` (also
re-exported as `jean_core::open_url_in_browser`). On Windows it runs `cmd /c start` through
`silent_command()` so the intermediary console never flashes. Do not call raw
`Command::new("cmd")` with `/c start`.

## Claude usage-limit stops

When the account hits its usage limit, Claude CLI ends the turn with a
synthetic assistant message ("You've hit your session limit · resets 8:30pm")
marked `api_error: "usage_limit_reached"` / `error: "rate_limit"` with
`api_error_params.rate_limit_info.resetsAt`, then a `result` with
`is_error: true` and `api_error_status: 429`. The run still completes normally.

- `limit_hit_from_line` / `merge_limit_hit` in `jean-core/src/chat/claude.rs`
  detect it (top-level lines only; subagent failures are ignored).
- It is stored as `RunEntry.limit_hit` (`{ resets_at }`) by
  `RunLogWriter::complete`, also on the resume-tail and crash-recovery paths
  (`jsonl_limit_hit` in `run_log.rs`), and surfaced as
  `Session.last_run_limit_hit`. A new run is the new last run, so the state
  clears on the next send.
- UI: `SessionCardData.limitHit` drives the Zap `LimitGlyph` in sidebar rows
  (`src/components/chat/limit-hit.tsx`); `LimitHitBanner` in `ChatWindow` offers
  **Resume** (sends "continue") and **Resume with message** (focuses the composer).

## One run per session

A session never has two runs at once, also after a restart (#197). The backend
is the guard, because the app, Web Access, schedules and MCP can all send.

- **`SendClaim`** (`ACTIVE_SENDS` in `chat/commands.rs`) is the session's slot.
  A send takes it only when the registry has no run and no saved run
  `still_works()`; check and claim are one step. A refused send returns
  "already has an active request", and the caller queues the message.
- **`RunEntry::still_works()`**: `Running` or `Resumable`, with a live process
  or an open Codex turn. `pid_start` tells the run's process from a later one
  with the same pid. After a restart this is the only sign of a detached run.
- **`resume_session`** takes the same slot until the recovered run is finalized
  (`RecoveredRunOwner`), then starts the queue. The desktop app calls it at the
  start; the queue drain calls it too (`follow_leftover_run`), so a server with
  no client also picks up the run.
- A `Running` run whose process died is settled (`settle_dead_runs`) before the
  next send, because `start_run` refuses a session that has one.
- `useQueueProcessor` waits for `runRecoveryDone`, set when the sessions that
  still run are marked as sending.
- The registry holds one pid per session. A run's cleanup passes its own pid to
  `unregister_process`. A tailer that no longer finds its own pid was cancelled.

## No message is lost at a restart

Between "accepted" and "the CLI runs" a message has no process that the next
start could follow. A restart in that window lost it (#183). Two parts cover it.

**Before the app ends** (`chat/restart_hold.rs`): `finish_pending_sends` stops new
sends, then waits until every session in `ACTIVE_SENDS` has a saved process or
has ended, at most 15 s. With no send in the window it returns at once.

- A send that comes meanwhile is refused with `REFUSED` and its caller queues it
  (`is_send_refused`, `isDuplicateSendError`). Queues hand nothing out; their
  messages get `afterRestart`.
- Every way to end the app must reach it. `shutdown_runtime` calls it: a quit, the
  relaunch helper, Sparkle, a logout (`RunEvent::Exit`, `ExitRequested`). Paths
  with no exit event call it themselves: `restart_now` (`AppHandle::restart` on
  the main thread), `prepare_restart` (before the Tauri updater's `install()`,
  which ends the app on Windows; `cancel_restart` undoes it), the server's
  shutdown signal and its self-update. Do not call `app.restart()` directly.
- On the desktop the wait blocks the main thread. Code between the send's claim
  and its CLI start must therefore not wait for the main thread.

**After a crash or the time limit:** `start_run` saves the prompt in
`SessionMetadata.unsent` together with the run, and `mark_prompt_sent` removes it
just before the CLI starts. A `Running` run of an earlier app process that still
has it never reached the model: the recovery removes the run and puts the prompt
at the front of the queue (`requeue_never_started`). This happens once per prompt
(`resent`); the second time the run stays, as a crashed one. A crash after
`mark_prompt_sent` is never sent again, because the CLI may have seen the prompt.

`start_interrupted_queues` runs at the start and sends both kinds, also with no
client. It leaves other queues alone.

## Errored runs

Same pattern as the usage limit: `RunEntry.run_error` (`RunError { kind,
message, retry_message }`) is surfaced as `Session.last_run_error` and clears
on the next run. `RunEntry::effective_error` also reports a crashed run that
has no stored error.

- `api_error`: Claude `result` with `is_error: true` that is not a 429
  (`run_error_from_line` in `claude.rs`), or non-JSON CLI error output.
- `auth_failed`: the same, after a synthetic `error: "authentication_failed"`
  message (the text can be "Invalid API key", which does not say "log in").
- Claude reports an API error as a synthetic assistant message
  (`model: "<synthetic>"`, top-level `error`), then an error `result` if it
  gives up. `ClaudeRunErrorState` (live stream, `parse_run_to_message`,
  `jsonl_claude_outcome`) holds that text back: released into the reply when
  the run goes on (transient, e.g. "Connection lost mid-response"), dropped
  when the run ends with the error, so it is not stored as a reply (#112).
  `rate_limit` is not held: the limit text stays next to the limit banner.
  A run left with no reply renders no assistant message.
- `aborted`: the backend refused the send and the run was undone
  (`error_emitted`, today Codex; `CodexResponse.error_message` keeps the text).
  `set_run_error` copies the user message into `retry_message`.
- `crashed`: the run thread returned an error (its text is stored) or the
  process died (no text).
- Set through `RunLogWriter::set_run_error` on the live, resume-tail, thread
  error and crash-recovery (`jsonl_claude_outcome`) paths. Other backends'
  `chat:error` events that do not set `error_emitted` are not recorded yet.
- UI: `SessionCardData.runError` → red `RunErrorGlyph`
  (`src/components/chat/run-error.tsx`); `RunErrorBanner` in `ChatWindow`
  replaces the in-memory `ErrorBanner` once the error is persisted. Login
  errors (`auth_failed` or `isCliAuthError`) get **Log in**
  (`openBackendLoginModal`, for the session's Claude account); aborted
  sends get **Retry** (sends `retry_message`) and **Edit message**.

## Antigravity CLI backend

Jean integrates Google's native `agy` executable through its documented headless interface. Interactive turns use `agy -p --output-format stream-json`; structured one-shot operations use `--output-format json --json-schema`. Jean maps Plan to `--mode plan`, Build to `--mode accept-edits`, and Yolo to `--mode accept-edits --dangerously-skip-permissions`.

Antigravity conversation IDs are stored in `antigravity_session_id`. Follow-up turns resume with `--conversation`. Jean stores the NDJSON output in its run log, maps text, thinking, tool, result, and usage events to the common chat model, and cancels by stopping the registered process tree.

Tool steps use the documented nested `tool_info` object. Subagent steps use `subagent_info` and are normalized into Jean's agent activity model. Terminal result states are authoritative: error and waiting states fail the turn, while canceled and interrupted states are stored as cancellations. Jean can also discover the latest workspace conversation from `~/.gemini/antigravity-cli/cache/last_conversations.json`.

Antigravity MCP servers come from project `.agents/mcp_config.json` and user `~/.gemini/config/mcp_config.json`. Antigravity CLI owns authentication and secrets in the operating system keyring; Jean does not copy OAuth tokens.

Headless mode has no interactive approval surface. Plan is read-only and sandboxed. Build runs in Antigravity's native terminal sandbox and auto-approves tools so a default `request-review` policy does not soft-deny required commands. Yolo explicitly auto-approves without the sandbox. Jean queues follow-up messages because the headless interface does not expose in-turn steering.

Magic Prompts pass Jean's contract to Antigravity's native `--json-schema` option and read `structured_output` from the final JSON envelope.

Current official references:

- https://antigravity.google/docs/cli/install
- https://antigravity.google/docs/cli/headless
- https://antigravity.google/docs/cli/conversations
- https://antigravity.google/docs/cli/permissions
- https://antigravity.google/docs/cli/mcp
- https://antigravity.google/docs/cli/gcli-migration
