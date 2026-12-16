// Types that match the Rust UIState struct
// Contains ephemeral UI state that should be restored on app restart
// Note: Field names use snake_case to match Rust struct exactly
//
// Durable session state (answered_questions, submitted_answers, fixed_findings,
// pending_permission_denials, denied_message_context, reviewing_sessions) is
// stored in Session files. Lightweight unsent input drafts (textarea text plus
// image / large-text paste attachment metadata) stay here so session composers
// survive a full UI reload. Attachment file bytes live on disk; only metadata
// is stored in UI state.
// Review results are also stored in Session files (review_results field).

import type { LabelData } from '@/types/chat'

/** A starred session (mirrors the Rust StarredSessionEntry). */
/**
 * A bottom tab of the phone layout. Below the mobile breakpoint the app is
 * navigated by these tabs; a project opens as a modal over them and a
 * session pushes on top of the project.
 */
export type MobileTab = 'home' | 'starred' | 'history' | 'usage'

export const MOBILE_TABS: readonly MobileTab[] = [
  'home',
  'starred',
  'history',
  'usage',
]

/** The two lists of the phone's Home tab, switched below Continue. */
export type MobileHomeSegment = 'sessions' | 'projects'

/** The two lists of a project on the phone: its worktrees, or its recent
 *  sessions and activity. */
export type MobileProjectSegment = 'worktrees' | 'recent'

/** Narrow a persisted value, which may predate a tab or be hand-edited. */
export function isMobileTab(value: unknown): value is MobileTab {
  return MOBILE_TABS.includes(value as MobileTab)
}

/** The tabs of the sidebar, below the Home row, in their order. */
export const SIDEBAR_TABS = [
  'projects',
  'recent',
  'starred',
  'agents',
  'todo',
  'graphs',
  'reports',
  'servers',
  'scheduled',
  'automations',
  'archived',
] as const

/** A tab of the sidebar, below the Home row. */
export type SidebarTab = (typeof SIDEBAR_TABS)[number]

/** Narrow a persisted value, which may predate a tab or be hand-edited. */
export function isSidebarTab(value: unknown): value is SidebarTab {
  return SIDEBAR_TABS.includes(value as SidebarTab)
}

/** How the Archived page orders its rows: last archived, name, or project. */
export type ArchivedSort = 'archived' | 'name' | 'project'

/** Narrow a persisted value, which may predate a sort or be hand-edited. */
export function isArchivedSort(value: unknown): value is ArchivedSort {
  return value === 'archived' || value === 'name' || value === 'project'
}

/** Which sessions the sidebar Recent tab and the phone History tab show:
 *  every one, the ones not done, or the ones that wait for the user. */
export type SessionStateFilter = 'all' | 'open' | 'needs_me'

/** Narrow a persisted value, which may predate a filter or be hand-edited. */
export function isSessionStateFilter(
  value: unknown
): value is SessionStateFilter {
  return value === 'all' || value === 'open' || value === 'needs_me'
}

/** How the Projects sidebar orders folders and projects (#186). `manual` is
 *  the drag order. */
export type ProjectsSort = 'manual' | 'name' | 'last_activity'

/** Narrow a persisted value, which may predate a sort or be hand-edited. */
export function isProjectsSort(value: unknown): value is ProjectsSort {
  return value === 'manual' || value === 'name' || value === 'last_activity'
}

/** How the Reports tab groups its rows: not at all, by the sidebar folder of
 *  the report's project, or by project. */
export type ReportsGroup = 'none' | 'folder' | 'project'

/** Narrow a persisted value, which may predate a group or be hand-edited. */
export function isReportsGroup(value: unknown): value is ReportsGroup {
  return value === 'none' || value === 'folder' || value === 'project'
}

/** How the Reports tab orders its rows and groups. */
export type ReportsSort = 'updated' | 'name'

/** Narrow a persisted value, which may predate a sort or be hand-edited. */
export function isReportsSort(value: unknown): value is ReportsSort {
  return value === 'updated' || value === 'name'
}

export interface StarredSessionEntry {
  project_id: string
  worktree_id: string
  session_id: string
}

/** A session pinned to a project root (mirrors the Rust PinnedSessionEntry). */
export interface PinnedSessionEntry {
  session_id: string
  worktree_id: string
}

export interface ProjectCanvasSettingsState {
  worktree_sort_mode?: 'created' | 'last_activity' | 'manual'
  pinned_labels?: LabelData[]
  labels?: LabelData[]
  pinned_sessions?: PinnedSessionEntry[]
  session_sort_mode?: 'default' | 'last_activity' | 'title'
  session_sort_direction?: 'asc' | 'desc'
}

export type ModalTerminalDockMode = 'floating' | 'left' | 'right' | 'bottom'

export type ModalBrowserDockMode = 'floating' | 'left' | 'right' | 'bottom'

export interface PersistedTerminalInstance {
  id: string
  command: string | null
  command_args?: string[] | null
  label: string
  kind?: 'panel' | 'session'
  session_id?: string | null
}

export interface BrowserTabPersisted {
  id: string
  url: string
  title?: string
}

/** Persisted unsent image attachment (file already saved to disk) */
export interface PendingImageDraft {
  id: string
  path: string
  filename: string
}

/**
 * Persisted unsent large-text paste attachment.
 * `content` is optional so older saves / stripped payloads can rehydrate from disk.
 */
export interface PendingTextFileDraft {
  id: string
  path: string
  filename: string
  size: number
  /** Optional; omitted when persisting to keep UI state small */
  content?: string
}

export interface UIState {
  active_worktree_id: string | null
  active_worktree_path: string | null
  last_active_worktree_id: string | null
  active_project_id: string | null
  expanded_project_ids: string[]
  expanded_folder_ids: string[]
  /** Worktree IDs whose session lists are expanded in the sidebar */
  expanded_worktree_ids?: string[]
  /** Project IDs whose pinned-sessions row is expanded in the sidebar */
  expanded_pinned_project_ids?: string[]
  /** Project IDs whose Graphs row is expanded in the sidebar (#99) */
  expanded_graphs_project_ids?: string[]
  /** Agent IDs whose row is open in the sidebar's Agents tab (rows start
   *  closed). Replaces `collapsed_agent_ids` (1.6.x), which is ignored. */
  expanded_agent_ids?: string[]
  /** Collapsed session nodes in the Agents tab tree, `<agentId>:<sessionId>` */
  collapsed_agent_node_keys?: string[]
  /** Agent IDs whose "Previous Sessions" group is open in the Agents tab */
  expanded_agent_previous_ids?: string[]
  /** Starred sessions across every project, in star order */
  starred_sessions?: StarredSessionEntry[]
  /** Whether the sidebar's Starred section is collapsed */
  starred_sessions_collapsed?: boolean
  /** Whether the sidebar's To-Do section is collapsed (#125) */
  todo_sessions_collapsed?: boolean
  /** Whether the sidebar's Graphs section is collapsed */
  graphs_section_collapsed?: boolean
  /** Whether graph detail panels show the expert layer ("Show details") */
  graph_details_shown?: boolean
  /** Whether graph detail panels show the "Relationships" foldout */
  graph_relations_shown?: boolean
  /** Whether the project canvas hides its Home rail */
  project_rail_hidden?: boolean
  /** Whether the vertical navigation shows icons only */
  vertical_nav_collapsed?: boolean
  /** The phone layout's selected bottom tab; absent means Home */
  mobile_active_tab?: MobileTab | null
  /** The desktop sidebar's selected tab; absent means Projects */
  sidebar_tab?: SidebarTab | null
  /** The Archived page's sort; absent means last archived */
  archived_sort?: ArchivedSort | null
  /** The Recent / History state filter; absent means Open */
  recent_state_filter?: SessionStateFilter | null
  /** The Projects sidebar's sort; absent means manual (drag order) */
  projects_sort?: ProjectsSort | null
  /** Direction of `projects_sort`; absent means the sort's natural one */
  projects_sort_direction?: 'asc' | 'desc' | null
  /** The Reports tab's grouping; absent means by project */
  reports_group?: ReportsGroup | null
  /** The Reports tab's sort; absent means last updated */
  reports_sort?: ReportsSort | null
  /** Left sidebar width in pixels, defaults to 250 */
  left_sidebar_size?: number
  /** Left sidebar visibility, defaults to false */
  left_sidebar_visible?: boolean
  /** File browser sidebar width in pixels, defaults to 280 */
  file_browser_size?: number
  /** File browser sidebar visibility, defaults to false */
  file_browser_visible?: boolean
  /** Active tab of the left context panel (#98), defaults to "files" */
  context_panel_tab?: 'files' | 'network' | 'graph' | 'artifacts' | null
  /** Whether the session chat is using the reduced-chrome zen layout */
  zen_mode?: boolean
  /** Sessions whose follow-ups panel is open (per session) */
  follow_ups_open_session_ids?: string[]
  /** Active session ID per worktree (for restoring open tabs) */
  active_session_ids: Record<string, string>
  /** Unsent chat textarea content per session */
  input_drafts?: Record<string, string>
  /** Last failed-run error per session, shown until dismissed or the next send */
  session_errors?: Record<string, string>
  /**
   * Unsent image attachments per session (files already on disk).
   * Only fully-saved images are persisted — loading placeholders are omitted.
   */
  pending_images?: Record<string, PendingImageDraft[]>
  /**
   * Unsent large-text paste attachments per session (files already on disk).
   * Content is optional in persistence; restore re-reads from disk when missing.
   */
  pending_text_files?: Record<string, PendingTextFileDraft[]>
  /** Worktrees whose setup-script status card was dismissed */
  dismissed_setup_scripts?: string[]
  /** Whether the review sidebar is visible */
  review_sidebar_visible?: boolean
  /** Modal terminal drawer open state per worktree */
  modal_terminal_open?: Record<string, boolean>
  /** Modal terminal dock mode */
  modal_terminal_dock_mode?: ModalTerminalDockMode
  /** Legacy pinned state; maps to right dock when true */
  modal_terminal_pinned?: boolean
  /** Modal terminal width in pixels for left/right dock */
  modal_terminal_width?: number
  /** Modal terminal height in pixels for bottom dock */
  modal_terminal_height?: number
  /** Terminal instances persisted per worktree for restoration after web refresh */
  terminal_instances?: Record<string, PersistedTerminalInstance[]>
  /** Active terminal id per worktree */
  terminal_active_ids?: Record<string, string>
  /** Terminal panel open state per worktree */
  terminal_panel_open?: Record<string, boolean>
  /** Global terminal panel expanded/collapsed state */
  terminal_visible?: boolean
  /** Terminal panel height percentage */
  terminal_height?: number
  /** Session terminal id per session for full-screen terminal surfaces */
  session_terminal_ids?: Record<string, string>
  /** Session primary surface per session */
  session_primary_surface?: Record<string, 'chat' | 'terminal'>
  /** Browser tabs persisted per worktree */
  browser_tabs?: Record<string, BrowserTabPersisted[]>
  /** Active browser tab id per worktree */
  browser_active_tab_ids?: Record<string, string>
  /** Browser side-pane open state per worktree */
  browser_side_pane_open?: Record<string, boolean>
  /** Browser side-pane width in pixels (global) */
  browser_side_pane_width?: number
  /** Browser modal drawer open state per worktree */
  browser_modal_open?: Record<string, boolean>
  /** Browser modal drawer dock mode */
  browser_modal_dock_mode?: ModalBrowserDockMode
  /** Browser modal drawer width in pixels for left/right dock */
  browser_modal_width?: number
  /** Browser modal drawer height in pixels for bottom dock */
  browser_modal_height?: number
  /** Browser bottom panel open state per worktree */
  browser_bottom_panel_open?: Record<string, boolean>
  /** Browser bottom panel height in pixels (global) */
  browser_bottom_panel_height?: number
  /** Last-accessed timestamps per project for recency sorting: projectId → unix ms */
  project_access_timestamps?: Record<string, number>
  /** Dashboard worktree collapse overrides: worktreeId → collapsed (true/false) */
  dashboard_worktree_collapse_overrides?: Record<string, boolean>
  /** Project canvas settings per project */
  project_canvas_settings?: Record<string, ProjectCanvasSettingsState>
  /** Favorited projects shown first in the GitHub Dashboard */
  github_dashboard_favorite_project_ids?: string[]
  /** Last opened worktree+session per project: projectId → { worktree_id, session_id } */
  last_opened_per_project?: Record<
    string,
    { worktree_id: string; session_id: string }
  >
  /**
   * GitHub Actions workflow run database IDs the user has already opened
   * (failed-run badges only count runs not in this list).
   */
  seen_failed_workflow_run_ids?: number[]
  version: number
}

export const defaultUIState: UIState = {
  active_worktree_id: null,
  active_worktree_path: null,
  last_active_worktree_id: null,
  active_project_id: null,
  expanded_project_ids: [],
  expanded_folder_ids: [],
  expanded_worktree_ids: [],
  expanded_pinned_project_ids: [],
  expanded_graphs_project_ids: [],
  expanded_agent_ids: [],
  collapsed_agent_node_keys: [],
  expanded_agent_previous_ids: [],
  starred_sessions: [],
  starred_sessions_collapsed: false,
  todo_sessions_collapsed: false,
  graphs_section_collapsed: false,
  graph_details_shown: false,
  graph_relations_shown: false,
  project_rail_hidden: false,
  vertical_nav_collapsed: false,
  mobile_active_tab: null,
  sidebar_tab: null,
  archived_sort: null,
  recent_state_filter: null,
  projects_sort: null,
  projects_sort_direction: null,
  reports_group: null,
  reports_sort: null,
  left_sidebar_size: 250,
  left_sidebar_visible: false,
  file_browser_size: 280,
  file_browser_visible: false,
  context_panel_tab: 'files',
  zen_mode: false,
  follow_ups_open_session_ids: [],
  active_session_ids: {},
  input_drafts: {},
  pending_images: {},
  pending_text_files: {},
  dismissed_setup_scripts: [],
  modal_terminal_open: {},
  modal_terminal_dock_mode: 'floating',
  modal_terminal_width: 400,
  modal_terminal_height: 280,
  modal_terminal_pinned: false,
  terminal_instances: {},
  terminal_active_ids: {},
  terminal_panel_open: {},
  terminal_visible: false,
  terminal_height: 30,
  session_terminal_ids: {},
  session_primary_surface: {},
  browser_tabs: {},
  browser_active_tab_ids: {},
  browser_side_pane_open: {},
  browser_side_pane_width: 520,
  browser_modal_open: {},
  browser_modal_dock_mode: 'floating',
  browser_modal_width: 520,
  browser_modal_height: 400,
  browser_bottom_panel_open: {},
  browser_bottom_panel_height: 360,
  github_dashboard_favorite_project_ids: [],
  seen_failed_workflow_run_ids: [],
  version: 1,
}
