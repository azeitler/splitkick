import type { SortDirection } from '@/types/projects'
import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import type {
  ArchivedSort,
  MobileHomeSegment,
  MobileProjectSegment,
  MobileTab,
  ProjectsSort,
  ReportsGroup,
  ReportsSort,
  SessionStateFilter,
  SidebarTab,
} from '@/types/ui-state'
import type { CliType } from '@/lib/cli-update'
import type { TransferSessionTarget } from '@/lib/session-transfer'

/** The session "Link to Graph…" edits, with its refs when the dialog opened. */
export interface LinkToGraphTarget {
  sessionId: string
  sessionName: string
  serves: string[]
}
import { mergeSeenFailedWorkflowRunIds } from '@/components/shared/workflow-run-utils'

export type PreferencePane =
  | 'general'
  | 'claude'
  | 'codex'
  | 'opencode'
  | 'cursor'
  | 'pi'
  | 'commandcode'
  | 'grok'
  | 'kimi'
  | 'antigravity'
  | 'github'
  | 'coderabbit'
  | 'appearance'
  | 'keybindings'
  | 'terminal'
  | 'magic-prompts'
  | 'agents'
  | 'mcp-servers'
  | 'providers'
  | 'usage'
  | 'integrations'
  | 'experimental'
  | 'web-access'
  | 'web-browser'
  | 'opinionated'

/** Presets of the "Start session from agent" dialog. */
export interface StartRoleSessionTarget {
  roleId?: string
  /** Graph ref: `<graph-id>` or `<graph-id>#<node-id>` */
  serves?: string
}

/** The agent dialog: create one, make a session an agent, rename one, or
 *  schedule a prompt for one. */
export type AgentDialogTarget =
  | { mode: 'new' }
  | { mode: 'make'; sessionId: string; sessionName: string }
  | { mode: 'rename'; agentId: string; name: string }
  | { mode: 'schedule'; agentId: string; sessionId: string; name: string }

export type OnboardingStartStep = 'claude' | 'gh' | null

export type WorktreePrimarySurface = 'chat' | 'terminal'
export type NewSessionModeOrigin = 'chat' | 'modal' | 'canvas'
/** 'agent' opens the picker with the first agent chosen (#109). */
export type NewSessionModeIntent = 'picker' | 'default' | 'agent'

export interface NewSessionModeTarget {
  worktreeId: string
  worktreePath: string
  origin: NewSessionModeOrigin
  intent?: NewSessionModeIntent
}

export type CliUpdateModalType =
  | 'claude'
  | 'gh'
  | 'codex'
  | 'opencode'
  | 'pi'
  | 'coderabbit'
  | 'commandcode'
  | 'grok'
  | 'kimi'
  | null

export interface PendingCliUpdate {
  type: CliType
  currentVersion: string
  latestVersion: string
  cliSource?: 'jean' | 'path'
  cliPath?: string | null
  packageManager?: string | null
}

/** Sticky jean-server update offer for remote / Web Access clients. */
/** How far a remotely requested install has got on a desktop host. */
export type HostInstallPhase =
  | 'idle'
  | 'requested'
  | 'downloading'
  | 'installing'
  | 'ready'
  | 'restarting'
  | 'failed'

export interface PendingServerUpdate {
  latestVersion: string
  currentVersion: string
  canUpdate: boolean
  reason?: string | null
  /**
   * `desktop` = the host is a native Jean app updated by its own Tauri
   * updater; `server` = a headless jean-server that replaces its binary.
   * Both are the *host*, never this client's own app update.
   */
  channel: 'server' | 'desktop'
  /** Drives the badge and the install toast between offer and restart. */
  hostInstallPhase: HostInstallPhase
  /** Failure reason from the host install, when the phase is `failed`. */
  hostInstallMessage?: string | null
}

export type CliLoginModalType =
  | 'claude'
  | 'gh'
  | 'codex'
  | 'opencode'
  | 'cursor'
  | 'pi'
  | 'commandcode'
  | 'grok'
  | 'kimi'
  | 'antigravity'
  | 'coderabbit'
  | null

/** Tabs of the left context panel (#98): file tree, session network, graph,
 *  and the artifacts the agent registered (#107). */
export type ContextPanelTab = 'files' | 'network' | 'graph' | 'artifacts'

export const CONTEXT_PANEL_TABS: readonly ContextPanelTab[] = [
  'files',
  'network',
  'graph',
  'artifacts',
]

/** Find-bar state of one session (`chatSearchBySession`). */
export interface ChatSearchState {
  query: string
  /** Current match, 0-based. */
  activeIndex: number
  /** Matches found by the last search of the rendered chat. */
  matchCount: number
}

export interface UpdateCheckResult {
  text: string
  kind: 'info' | 'error'
}
interface UIState {
  leftSidebarVisible: boolean
  leftSidebarSize: number // Width in pixels, persisted across sessions
  /** Left context panel visibility (Files | Network | Graph | Artifacts, #98) */
  fileBrowserVisible: boolean
  /** Left context panel width in pixels, persisted across sessions */
  fileBrowserSize: number
  /** Active tab of the left context panel, persisted across sessions */
  contextPanelTab: ContextPanelTab
  /** Absolute path of file open in the global FileContentModal (null = closed) */
  viewingFilePath: string | null
  /**
   * What to show as the file's name, when it differs from the path Jean
   * opened. A chat reference resolves to somewhere on disk, but the user
   * wrote `~/Downloads/a.png` and wants to read that back, not its expansion.
   */
  viewingFileLabel: string | null
  rightSidebarVisible: boolean
  commandPaletteOpen: boolean
  preferencesOpen: boolean
  preferencesPane: PreferencePane | null
  commitModalOpen: boolean
  onboardingOpen: boolean
  onboardingDismissed: boolean
  onboardingManuallyTriggered: boolean
  onboardingStartStep: OnboardingStartStep
  /** The user moved past the first setup screen (see startup-onboarding.ts) */
  onboardingEngaged: boolean
  openInModalOpen: boolean
  remotePickerOpen: boolean
  remotePickerRepoPath: string | null
  /** Session the "Transfer to Remote Jean" dialog is open for (issue #35). */
  transferSessionTarget: TransferSessionTarget | null
  /** Session the "Move to…" dialog is open for (issue #67). */
  moveSessionTarget: TransferSessionTarget | null
  /**
   * Session the Network tab shows instead of the current session (#77, #98),
   * set by "Show Session Network" on another session. Cleared when the panel
   * closes.
   */
  sessionNetworkSessionId: string | null
  /** Session the "Link to Graph…" dialog is open for (issue #88). */
  linkToGraphTarget: LinkToGraphTarget | null
  loadContextModalOpen: boolean
  linkedProjectsModalOpen: boolean
  magicModalOpen: boolean
  resolveConflictsDialogOpen: boolean
  newWorktreeModalOpen: boolean
  newWorktreeModalDefaultTab:
    | 'quick'
    | 'issues'
    | 'prs'
    | 'security'
    | 'branches'
    | 'linear'
    | 'sentry'
    | null
  releaseNotesModalOpen: boolean
  updatePrModalOpen: boolean
  reviewCommentsModalOpen: boolean
  workflowRunsModalOpen: boolean
  workflowRunsModalProjectPath: string | null
  workflowRunsModalBranch: string | null
  /**
   * GitHub Actions run database IDs already viewed by the user.
   * Failed-workflow badges only count IDs not in this list.
   */
  seenFailedWorkflowRunIds: number[]
  cliUpdateModalOpen: boolean
  cliUpdateModalType: CliUpdateModalType
  cliLoginModalOpen: boolean
  cliLoginModalType: CliLoginModalType
  cliLoginModalCommand: string | null
  cliLoginModalCommandArgs: string[] | null
  cliLoginModalAction: 'login' | 'update' | 'install'
  /** Worktree IDs that should auto-trigger investigate-issue when created */
  autoInvestigateWorktreeIds: Set<string>
  /** Worktree IDs that should auto-trigger investigate-pr when created */
  autoInvestigatePRWorktreeIds: Set<string>
  /** Worktree IDs that should auto-trigger investigate-security-alert when created */
  autoInvestigateSecurityAlertWorktreeIds: Set<string>
  /** Worktree IDs that should auto-trigger investigate-advisory when created */
  autoInvestigateAdvisoryWorktreeIds: Set<string>
  /** Worktree IDs that should auto-trigger investigate-linear-issue when created */
  autoInvestigateLinearIssueWorktreeIds: Set<string>
  /** Worktree IDs that should auto-trigger Sentry issue investigation */
  autoInvestigateSentryIssueWorktreeIds: Set<string>
  /** Counter for background worktree creations (CMD+Click) — skip auto-navigation */
  pendingBackgroundCreations: number
  /** Worktree IDs that should auto-open first session modal when canvas mounts */
  autoOpenSessionWorktreeIds: Set<string>
  /** Specific session ID to auto-open per worktree (overrides first-session default) */
  pendingAutoOpenSessionIds: Record<string, string>
  /** Sidebar row the tree should reveal once, after a programmatic navigation.
   *  Holds the value of the row's `data-sidebar-row-id`; null when nothing is
   *  pending. One reveal per navigation, so scrolling away does not re-scroll. */
  pendingSidebarRevealId: string | null
  /** Whether the main area shows the Archived view. Only meaningful while no
   *  project and no worktree is selected; not persisted. */
  archivedViewOpen: boolean
  /** Project the Archived view (or dialog) filters to when it opens; null =
   *  all projects. Set by `openArchivedView`; not persisted. */
  archivedViewProjectId: string | null
  /** Schedule whose detail the main area shows (#38), picked in the
   *  sidebar's Scheduled tab. Like a graph; not persisted. */
  activeScheduleId: string | null
  /** Server connection whose details the main area shows, picked in the
   *  sidebar's Servers tab (`'local'` or a connection id). Not persisted. */
  activeServerId: string | null
  /** Automation whose detail the main area shows (#175), picked in the
   *  sidebar's Automations tab. Not persisted. */
  activeAutomationId: string | null
  /** Report whose detail the main area shows (#176), picked in the
   *  sidebar's Reports tab. Not persisted. */
  activeReportId: string | null
  /** Graph shown in the main area (graph layer, #79). Like the Archived view
   *  it needs no project and no worktree selected; not persisted. */
  activeGraphId: string | null
  /** Node the graph view selects once (set by `openGraphView(id, nodeId)`,
   *  cleared by the view). Not persisted. */
  graphFocusNodeId: string | null
  /** Agent the Settings → Agents pane opens on. Not persisted. */
  editingRoleId: string | null
  /** Open "Start session from agent" dialog with its presets, or null. */
  startRoleSessionTarget: StartRoleSessionTarget | null
  /** The open agent dialog, or null. Not persisted. */
  agentDialog: AgentDialogTarget | null
  /** Global New graph dialog (command palette). Not persisted. */
  newGraphDialogOpen: boolean
  /** Whether the follow-up list (#46) is open next to the send button.
   *  Not persisted. */
  /** Sessions whose follow-ups panel is open; saved in UI state */
  followUpsOpenSessionIds: Set<string>
  /** Project whose canvas must show its own home page once, not the last
   *  session. Set by a sidebar project-row click; the canvas consumes it, even
   *  when it mounts later. */
  pendingProjectHomeId: string | null
  /** Whether a session chat modal is open (for magic command keybinding checks) */
  sessionChatModalOpen: boolean
  /** The phone layout's selected bottom tab. Persisted. */
  mobileActiveTab: MobileTab
  /** The desktop sidebar's tab below Home: the project tree or recent
   *  sessions. Persisted. */
  sidebarTab: SidebarTab
  /** A tab picked on Home shows its panel next to the Home view. Not
   *  persisted; cleared when Home closes (VerticalNavLayout). */
  homePanelOpen: boolean
  /** Whether the vertical navigation shows icons only.
   *  Persisted. */
  verticalNavCollapsed: boolean
  /** The Archived page's sort. Persisted. */
  archivedSort: ArchivedSort
  /** The Recent tab's and phone History's state filter. Persisted. */
  recentStateFilter: SessionStateFilter
  /** The Projects sidebar's sort and its direction (#186). Persisted. */
  projectsSort: ProjectsSort
  projectsSortDirection: SortDirection
  /** The Reports tab's grouping and sort. Persisted. */
  reportsGroup: ReportsGroup
  reportsSort: ReportsSort
  /** Which list the phone's Home tab shows below Continue. Not persisted:
   *  kept while switching tabs, which unmount, and reset on reload. */
  mobileHomeSegment: MobileHomeSegment
  /** Which list a project shows on the phone. Not persisted, like
   *  `mobileHomeSegment`: kept across projects, reset on reload. */
  mobileProjectSegment: MobileProjectSegment
  /** Which worktree the session chat modal is for (for magic command worktree resolution) */
  sessionChatModalWorktreeId: string | null
  /** Per-session primary surface shown inside the chat bounds */
  sessionPrimarySurface: Record<string, WorktreePrimarySurface>
  /** Terminal instance ID owned by a terminal session */
  sessionTerminalIds: Record<string, string>
  /** New session mode picker target; null means closed */
  newSessionModeTarget: NewSessionModeTarget | null
  /** Whether a git diff modal is open (blocks execute_run keybinding) */
  gitDiffModalOpen: boolean
  /** File paths selected for commit in GitDiffModal (uncommitted tab only) */
  gitDiffSelectedFiles: Set<string>
  /** Whether a plan dialog is open (blocks canvas approve keybindings) */
  planDialogOpen: boolean
  /** Whether the context viewer dialog is open (blocks SessionChatModal ESC close) */
  contextViewerOpen: boolean
  /** Whether the feature tour dialog is open */
  featureTourOpen: boolean
  /** Whether the one-time Jean MCP introduction dialog is open */
  jeanMcpIntroOpen: boolean
  /** Whether UI state has been restored from persisted storage */
  uiStateInitialized: boolean
  /** Pending app update that user skipped — shown as indicator in title bar */
  pendingUpdateVersion: string | null
  /** When non-null, shows the update available modal */
  updateModalVersion: string | null
  /** Answer of a manual "Check for Updates" (up to date, error, …) */
  updateCheckResult: UpdateCheckResult | null
  /**
   * App update package installed but not applied yet — title bar shows Restart.
   * Prevents re-download loops while the old binary is still running (#507).
   */
  updateReadyVersion: string | null
  /** True while the update download is in progress */
  isUpdateInstalling: boolean
  /**
   * Pending update of the *host* this client is connected to (remote / Web
   * Access), headless or desktop — sticky title-bar indicator so dismissing
   * the toast does not lose the offer. Never this app's own update.
   */
  pendingServerUpdate: PendingServerUpdate | null
  /** CLI updates detected — shown as badge+popover in title bar */
  availableCliUpdates: PendingCliUpdate[]
  toggleLeftSidebar: () => void
  setLeftSidebarVisible: (visible: boolean) => void
  setLeftSidebarSize: (size: number) => void
  setContextPanelTab: (tab: ContextPanelTab) => void
  /** Open the panel on `tab`. */
  openContextPanel: (tab: ContextPanelTab) => void
  /** Open the panel on `tab`, or close it when it already shows `tab`. */
  toggleContextPanel: (tab: ContextPanelTab) => void
  setFileBrowserVisible: (visible: boolean) => void
  setFileBrowserSize: (size: number) => void
  setViewingFilePath: (path: string | null, label?: string | null) => void
  toggleRightSidebar: () => void
  setRightSidebarVisible: (visible: boolean) => void
  toggleCommandPalette: () => void
  setCommandPaletteOpen: (open: boolean) => void
  togglePreferences: () => void
  setPreferencesOpen: (open: boolean) => void
  openPreferencesPane: (pane: PreferencePane) => void
  setCommitModalOpen: (open: boolean) => void
  setOnboardingOpen: (open: boolean) => void
  setOnboardingManuallyTriggered: (triggered: boolean) => void
  setOnboardingStartStep: (step: OnboardingStartStep) => void
  setOpenInModalOpen: (open: boolean) => void
  openRemotePicker: (
    repoPath: string,
    callback: (remote: string) => void
  ) => void
  closeRemotePicker: () => void
  setTransferSessionTarget: (target: TransferSessionTarget | null) => void
  setMoveSessionTarget: (target: TransferSessionTarget | null) => void
  setSessionNetworkSessionId: (sessionId: string | null) => void
  setLinkToGraphTarget: (target: LinkToGraphTarget | null) => void
  setLoadContextModalOpen: (open: boolean) => void
  setLinkedProjectsModalOpen: (open: boolean) => void
  setMagicModalOpen: (open: boolean) => void
  setResolveConflictsDialogOpen: (open: boolean) => void
  setNewWorktreeModalOpen: (open: boolean) => void
  setNewWorktreeModalDefaultTab: (
    tab:
      | 'quick'
      | 'issues'
      | 'prs'
      | 'security'
      | 'branches'
      | 'linear'
      | 'sentry'
      | null
  ) => void
  setReleaseNotesModalOpen: (open: boolean) => void
  setUpdatePrModalOpen: (open: boolean) => void
  setReviewCommentsModalOpen: (open: boolean) => void
  setWorkflowRunsModalOpen: (
    open: boolean,
    projectPath?: string | null,
    branch?: string | null
  ) => void
  markFailedWorkflowRunsSeen: (runIds: number[]) => void
  setSeenFailedWorkflowRunIds: (runIds: number[]) => void
  openCliUpdateModal: (type: Exclude<CliUpdateModalType, null>) => void
  closeCliUpdateModal: () => void
  openCliLoginModal: (
    type: Exclude<CliLoginModalType, null>,
    command: string,
    commandArgs?: string[],
    action?: 'login' | 'update' | 'install'
  ) => void
  closeCliLoginModal: () => void
  incrementPendingBackgroundCreations: () => void
  consumePendingBackgroundCreation: () => boolean
  markWorktreeForAutoInvestigate: (worktreeId: string) => void
  consumeAutoInvestigate: (worktreeId: string) => boolean
  markWorktreeForAutoInvestigatePR: (worktreeId: string) => void
  consumeAutoInvestigatePR: (worktreeId: string) => boolean
  markWorktreeForAutoInvestigateSecurityAlert: (worktreeId: string) => void
  consumeAutoInvestigateSecurityAlert: (worktreeId: string) => boolean
  markWorktreeForAutoInvestigateAdvisory: (worktreeId: string) => void
  consumeAutoInvestigateAdvisory: (worktreeId: string) => boolean
  markWorktreeForAutoInvestigateLinearIssue: (worktreeId: string) => void
  consumeAutoInvestigateLinearIssue: (worktreeId: string) => boolean
  markWorktreeForAutoInvestigateSentryIssue: (worktreeId: string) => void
  consumeAutoInvestigateSentryIssue: (worktreeId: string) => boolean
  markSidebarReveal: (rowId: string) => void
  setArchivedViewOpen: (open: boolean) => void
  setArchivedViewProjectId: (projectId: string | null) => void
  setActiveScheduleId: (scheduleId: string | null) => void
  setActiveServerId: (serverId: string | null) => void
  setActiveAutomationId: (automationId: string | null) => void
  setActiveReportId: (reportId: string | null) => void
  setActiveGraphId: (graphId: string | null) => void
  setGraphFocusNodeId: (nodeId: string | null) => void
  /** Open Settings → Agents on one agent (or the first when null). */
  openRoleEditor: (roleId: string | null) => void
  setStartRoleSessionTarget: (target: StartRoleSessionTarget | null) => void
  setAgentDialog: (target: AgentDialogTarget | null) => void
  setNewGraphDialogOpen: (open: boolean) => void
  setFollowUpsOpen: (sessionId: string, open: boolean) => void
  clearSidebarReveal: (rowId: string) => void
  requestProjectHome: (projectId: string) => void
  clearProjectHomeRequest: (projectId: string) => void
  /**
   * Queue a session to open when its project canvas is ready.
   *
   * `supersede`: a user navigation. It drops the session opens queued before
   * it in other worktrees, so a late load for an older tap cannot open that
   * session over the newer one. Worktree-only opens (no session) stay.
   */
  markWorktreeForAutoOpenSession: (
    worktreeId: string,
    sessionId?: string,
    options?: { supersede?: boolean }
  ) => void
  consumeAutoOpenSession: (worktreeId: string) => {
    shouldOpen: boolean
    sessionId?: string
  }
  /** Drop every queued session open (the user left before it loaded).
   *  Worktree-only opens stay. */
  dropQueuedSessionOpens: () => void
  setSessionChatModalOpen: (open: boolean, worktreeId?: string | null) => void
  setMobileActiveTab: (tab: MobileTab) => void
  setSidebarTab: (tab: SidebarTab) => void
  setHomePanelOpen: (open: boolean) => void
  setVerticalNavCollapsed: (collapsed: boolean) => void
  setArchivedSort: (sort: ArchivedSort) => void
  setRecentStateFilter: (filter: SessionStateFilter) => void
  setProjectsSort: (sort: ProjectsSort, direction: SortDirection) => void
  setReportsGroup: (group: ReportsGroup) => void
  setReportsSort: (sort: ReportsSort) => void
  setMobileHomeSegment: (segment: MobileHomeSegment) => void
  setMobileProjectSegment: (segment: MobileProjectSegment) => void
  setSessionPrimarySurface: (
    sessionId: string,
    surface: WorktreePrimarySurface
  ) => void
  setSessionTerminalId: (sessionId: string, terminalId: string) => void
  clearSessionTerminalSurface: (sessionId: string) => string | undefined
  openNewSessionModeModal: (target: NewSessionModeTarget) => void
  closeNewSessionModeModal: () => void
  setGitDiffModalOpen: (open: boolean) => void
  toggleGitDiffSelectedFile: (filePath: string) => void
  clearGitDiffSelectedFiles: () => void
  setPlanDialogOpen: (open: boolean) => void
  setContextViewerOpen: (open: boolean) => void
  setFeatureTourOpen: (open: boolean) => void
  setJeanMcpIntroOpen: (open: boolean) => void
  setUIStateInitialized: (initialized: boolean) => void
  setPendingUpdateVersion: (version: string | null) => void
  setUpdateModalVersion: (version: string | null) => void
  setUpdateCheckResult: (result: UpdateCheckResult | null) => void
  setUpdateReadyVersion: (version: string | null) => void
  setIsUpdateInstalling: (installing: boolean) => void
  setPendingServerUpdate: (update: PendingServerUpdate | null) => void
  setAvailableCliUpdates: (updates: PendingCliUpdate[]) => void
  dismissCliUpdateNotice: (type: PendingCliUpdate['type']) => void
  /**
   * In-chat find bar per session. An entry means the bar is open in that
   * session. In memory only (not persisted).
   */
  chatSearchBySession: Record<string, ChatSearchState>
  openChatSearch: (sessionId: string) => void
  updateChatSearch: (sessionId: string, patch: Partial<ChatSearchState>) => void
  closeChatSearch: (sessionId: string) => void
  githubDashboardOpen: boolean
  setGitHubDashboardOpen: (open: boolean) => void
  /**
   * Zen mode: full-screen the active session chat.
   * Hides session tabs, modal action chrome, and sidebars.
   */
  zenMode: boolean
  toggleZenMode: () => void
  setZenMode: (enabled: boolean) => void
}

/** Snapshot of chrome visibility restored when leaving zen mode. */
let zenModeChromeSnapshot: {
  leftSidebarVisible: boolean
  fileBrowserVisible: boolean
} | null = null

// Store callback outside Zustand state to avoid serialization issues with
// devtools and deep-comparison utilities (functions are not serializable).
let _remotePickerCallback: ((remote: string) => void) | null = null

export function getRemotePickerCallback() {
  return _remotePickerCallback
}

export const useUIStore = create<UIState>()(
  devtools(
    (set, get) => ({
      leftSidebarVisible: false,
      leftSidebarSize: 250, // Default width in pixels
      fileBrowserVisible: false,
      fileBrowserSize: 280,
      contextPanelTab: 'files',
      viewingFilePath: null,
      viewingFileLabel: null,
      rightSidebarVisible: false,
      commandPaletteOpen: false,
      preferencesOpen: false,
      preferencesPane: null,
      commitModalOpen: false,
      onboardingOpen: false,
      onboardingDismissed: false,
      onboardingManuallyTriggered: false,
      onboardingStartStep: null,
      onboardingEngaged: false,
      openInModalOpen: false,
      remotePickerOpen: false,
      remotePickerRepoPath: null,
      transferSessionTarget: null,
      moveSessionTarget: null,
      sessionNetworkSessionId: null,
      linkToGraphTarget: null,
      loadContextModalOpen: false,
      linkedProjectsModalOpen: false,
      magicModalOpen: false,
      resolveConflictsDialogOpen: false,
      newWorktreeModalOpen: false,
      newWorktreeModalDefaultTab: null,
      releaseNotesModalOpen: false,
      updatePrModalOpen: false,
      reviewCommentsModalOpen: false,
      workflowRunsModalOpen: false,
      workflowRunsModalProjectPath: null,
      workflowRunsModalBranch: null,
      seenFailedWorkflowRunIds: [],
      cliUpdateModalOpen: false,
      cliUpdateModalType: null,
      cliLoginModalOpen: false,
      cliLoginModalType: null,
      cliLoginModalCommand: null,
      cliLoginModalCommandArgs: null,
      cliLoginModalAction: 'login',
      autoInvestigateWorktreeIds: new Set(),
      autoInvestigatePRWorktreeIds: new Set(),
      autoInvestigateSecurityAlertWorktreeIds: new Set(),
      autoInvestigateAdvisoryWorktreeIds: new Set(),
      autoInvestigateLinearIssueWorktreeIds: new Set(),
      autoInvestigateSentryIssueWorktreeIds: new Set(),
      pendingBackgroundCreations: 0,
      autoOpenSessionWorktreeIds: new Set(),
      pendingAutoOpenSessionIds: {},
      pendingSidebarRevealId: null,
      archivedViewOpen: false,
      archivedViewProjectId: null,
      activeScheduleId: null,
      activeServerId: null,
      activeAutomationId: null,
      activeReportId: null,
      activeGraphId: null,
      graphFocusNodeId: null,
      editingRoleId: null,
      startRoleSessionTarget: null,
      agentDialog: null,
      newGraphDialogOpen: false,
      followUpsOpenSessionIds: new Set<string>(),
      pendingProjectHomeId: null,
      sessionChatModalOpen: false,
      mobileActiveTab: 'home',
      sidebarTab: 'projects',
      homePanelOpen: false,
      verticalNavCollapsed: false,
      archivedSort: 'archived',
      recentStateFilter: 'open',
      projectsSort: 'manual',
      projectsSortDirection: 'asc',
      reportsGroup: 'project',
      reportsSort: 'updated',
      mobileHomeSegment: 'sessions',
      mobileProjectSegment: 'worktrees',
      sessionChatModalWorktreeId: null,
      sessionPrimarySurface: {},
      sessionTerminalIds: {},
      newSessionModeTarget: null,
      gitDiffModalOpen: false,
      gitDiffSelectedFiles: new Set<string>(),
      planDialogOpen: false,
      contextViewerOpen: false,
      featureTourOpen: false,
      jeanMcpIntroOpen: false,
      uiStateInitialized: false,
      pendingUpdateVersion: null,
      updateModalVersion: null,
      updateCheckResult: null,
      updateReadyVersion: null,
      isUpdateInstalling: false,
      pendingServerUpdate: null,
      availableCliUpdates: [],
      chatSearchBySession: {},
      githubDashboardOpen: false,
      zenMode: false,
      toggleZenMode: () => {
        const { zenMode } = get()
        get().setZenMode(!zenMode)
      },
      setZenMode: enabled =>
        set(
          state => {
            if (state.zenMode === enabled) return state
            if (enabled) {
              zenModeChromeSnapshot = {
                leftSidebarVisible: state.leftSidebarVisible,
                fileBrowserVisible: state.fileBrowserVisible,
              }
              return {
                zenMode: true,
                leftSidebarVisible: false,
                fileBrowserVisible: false,
              }
            }
            const snap = zenModeChromeSnapshot
            zenModeChromeSnapshot = null
            return {
              zenMode: false,
              ...(snap
                ? {
                    leftSidebarVisible: snap.leftSidebarVisible,
                    fileBrowserVisible: snap.fileBrowserVisible,
                  }
                : {}),
            }
          },
          undefined,
          'setZenMode'
        ),
      toggleLeftSidebar: () =>
        set(
          state => ({ leftSidebarVisible: !state.leftSidebarVisible }),
          undefined,
          'toggleLeftSidebar'
        ),

      setLeftSidebarVisible: visible =>
        set(
          state =>
            state.leftSidebarVisible === visible
              ? state
              : { leftSidebarVisible: visible },
          undefined,
          'setLeftSidebarVisible'
        ),

      toggleRightSidebar: () =>
        set(
          state => ({ rightSidebarVisible: !state.rightSidebarVisible }),
          undefined,
          'toggleRightSidebar'
        ),

      setLeftSidebarSize: size =>
        set(
          state =>
            state.leftSidebarSize === size ? state : { leftSidebarSize: size },
          undefined,
          'setLeftSidebarSize'
        ),

      setContextPanelTab: tab =>
        set(
          state =>
            state.contextPanelTab === tab ? state : { contextPanelTab: tab },
          undefined,
          'setContextPanelTab'
        ),

      openContextPanel: tab =>
        set(
          state =>
            state.fileBrowserVisible && state.contextPanelTab === tab
              ? state
              : { fileBrowserVisible: true, contextPanelTab: tab },
          undefined,
          'openContextPanel'
        ),

      toggleContextPanel: tab =>
        set(
          state =>
            state.fileBrowserVisible && state.contextPanelTab === tab
              ? { fileBrowserVisible: false, sessionNetworkSessionId: null }
              : { fileBrowserVisible: true, contextPanelTab: tab },
          undefined,
          'toggleContextPanel'
        ),

      setFileBrowserVisible: visible =>
        set(
          state =>
            state.fileBrowserVisible === visible
              ? state
              : visible
                ? { fileBrowserVisible: true }
                : { fileBrowserVisible: false, sessionNetworkSessionId: null },
          undefined,
          'setFileBrowserVisible'
        ),

      setFileBrowserSize: size =>
        set(
          state =>
            state.fileBrowserSize === size ? state : { fileBrowserSize: size },
          undefined,
          'setFileBrowserSize'
        ),

      setViewingFilePath: (path, label = null) =>
        set(
          state =>
            state.viewingFilePath === path && state.viewingFileLabel === label
              ? state
              : { viewingFilePath: path, viewingFileLabel: label },
          undefined,
          'setViewingFilePath'
        ),

      setRightSidebarVisible: visible =>
        set(
          state =>
            state.rightSidebarVisible === visible
              ? state
              : { rightSidebarVisible: visible },
          undefined,
          'setRightSidebarVisible'
        ),

      toggleCommandPalette: () =>
        set(
          state => ({ commandPaletteOpen: !state.commandPaletteOpen }),
          undefined,
          'toggleCommandPalette'
        ),

      setCommandPaletteOpen: open =>
        set(
          state =>
            state.commandPaletteOpen === open
              ? state
              : { commandPaletteOpen: open },
          undefined,
          'setCommandPaletteOpen'
        ),

      togglePreferences: () =>
        set(
          state => ({ preferencesOpen: !state.preferencesOpen }),
          undefined,
          'togglePreferences'
        ),

      setPreferencesOpen: open =>
        set(
          state =>
            state.preferencesOpen === open && state.preferencesPane === null
              ? state
              : { preferencesOpen: open, preferencesPane: null },
          undefined,
          'setPreferencesOpen'
        ),

      openPreferencesPane: pane =>
        set(
          state =>
            state.preferencesOpen && state.preferencesPane === pane
              ? state
              : { preferencesOpen: true, preferencesPane: pane },
          undefined,
          'openPreferencesPane'
        ),

      setCommitModalOpen: open =>
        set(
          state =>
            state.commitModalOpen === open ? state : { commitModalOpen: open },
          undefined,
          'setCommitModalOpen'
        ),

      setOnboardingOpen: open =>
        set(
          state =>
            state.onboardingOpen === open ? state : { onboardingOpen: open },
          undefined,
          'setOnboardingOpen'
        ),

      setOnboardingManuallyTriggered: triggered =>
        set(
          state =>
            state.onboardingManuallyTriggered === triggered
              ? state
              : { onboardingManuallyTriggered: triggered },
          undefined,
          'setOnboardingManuallyTriggered'
        ),

      setOnboardingStartStep: step =>
        set(
          state =>
            state.onboardingStartStep === step
              ? state
              : { onboardingStartStep: step },
          undefined,
          'setOnboardingStartStep'
        ),

      setOpenInModalOpen: open =>
        set(
          state =>
            state.openInModalOpen === open ? state : { openInModalOpen: open },
          undefined,
          'setOpenInModalOpen'
        ),

      openRemotePicker: (repoPath, callback) => {
        _remotePickerCallback = callback
        set(
          {
            remotePickerOpen: true,
            remotePickerRepoPath: repoPath,
          },
          undefined,
          'openRemotePicker'
        )
      },

      closeRemotePicker: () => {
        _remotePickerCallback = null
        set(
          {
            remotePickerOpen: false,
            remotePickerRepoPath: null,
          },
          undefined,
          'closeRemotePicker'
        )
      },

      setTransferSessionTarget: target =>
        set(
          state => {
            const current = state.transferSessionTarget
            if (
              current?.worktreeId === target?.worktreeId &&
              current?.sessionId === target?.sessionId
            ) {
              return state
            }
            return { transferSessionTarget: target }
          },
          undefined,
          'setTransferSessionTarget'
        ),

      setMoveSessionTarget: target =>
        set(
          state => {
            const current = state.moveSessionTarget
            if (
              current?.worktreeId === target?.worktreeId &&
              current?.sessionId === target?.sessionId
            ) {
              return state
            }
            return { moveSessionTarget: target }
          },
          undefined,
          'setMoveSessionTarget'
        ),

      setSessionNetworkSessionId: sessionId =>
        set(
          state =>
            state.sessionNetworkSessionId === sessionId
              ? state
              : { sessionNetworkSessionId: sessionId },
          undefined,
          'setSessionNetworkSessionId'
        ),

      setLinkToGraphTarget: target =>
        set(
          state =>
            state.linkToGraphTarget === target
              ? state
              : { linkToGraphTarget: target },
          undefined,
          'setLinkToGraphTarget'
        ),

      setLoadContextModalOpen: open =>
        set(
          state =>
            state.loadContextModalOpen === open
              ? state
              : { loadContextModalOpen: open },
          undefined,
          'setLoadContextModalOpen'
        ),
      setLinkedProjectsModalOpen: open =>
        set(
          state =>
            state.linkedProjectsModalOpen === open
              ? state
              : { linkedProjectsModalOpen: open },
          undefined,
          'setLinkedProjectsModalOpen'
        ),

      setMagicModalOpen: open =>
        set(
          state =>
            state.magicModalOpen === open ? state : { magicModalOpen: open },
          undefined,
          'setMagicModalOpen'
        ),

      setResolveConflictsDialogOpen: open =>
        set(
          { resolveConflictsDialogOpen: open },
          undefined,
          'setResolveConflictsDialogOpen'
        ),

      setNewWorktreeModalOpen: open =>
        set(
          {
            newWorktreeModalOpen: open,
            ...(open ? {} : { newWorktreeModalDefaultTab: null }),
          },
          undefined,
          'setNewWorktreeModalOpen'
        ),

      setNewWorktreeModalDefaultTab: tab =>
        set(
          { newWorktreeModalDefaultTab: tab },
          undefined,
          'setNewWorktreeModalDefaultTab'
        ),

      setReleaseNotesModalOpen: open =>
        set(
          state =>
            state.releaseNotesModalOpen === open
              ? state
              : { releaseNotesModalOpen: open },
          undefined,
          'setReleaseNotesModalOpen'
        ),

      setUpdatePrModalOpen: open =>
        set(
          state =>
            state.updatePrModalOpen === open
              ? state
              : { updatePrModalOpen: open },
          undefined,
          'setUpdatePrModalOpen'
        ),
      setReviewCommentsModalOpen: open =>
        set(
          { reviewCommentsModalOpen: open },
          undefined,
          'setReviewCommentsModalOpen'
        ),

      setWorkflowRunsModalOpen: (open, projectPath, branch) =>
        set(
          {
            workflowRunsModalOpen: open,
            workflowRunsModalProjectPath: open ? (projectPath ?? null) : null,
            workflowRunsModalBranch: open ? (branch ?? null) : null,
          },
          undefined,
          'setWorkflowRunsModalOpen'
        ),

      markFailedWorkflowRunsSeen: runIds =>
        set(
          state => {
            if (runIds.length === 0) return state
            const next = mergeSeenFailedWorkflowRunIds(
              state.seenFailedWorkflowRunIds,
              runIds
            )
            if (next === state.seenFailedWorkflowRunIds) return state
            return { seenFailedWorkflowRunIds: next }
          },
          undefined,
          'markFailedWorkflowRunsSeen'
        ),

      setSeenFailedWorkflowRunIds: runIds =>
        set(
          state =>
            state.seenFailedWorkflowRunIds === runIds
              ? state
              : { seenFailedWorkflowRunIds: runIds },
          undefined,
          'setSeenFailedWorkflowRunIds'
        ),

      openCliUpdateModal: type =>
        set(
          { cliUpdateModalOpen: true, cliUpdateModalType: type },
          undefined,
          'openCliUpdateModal'
        ),

      closeCliUpdateModal: () =>
        set(
          { cliUpdateModalOpen: false, cliUpdateModalType: null },
          undefined,
          'closeCliUpdateModal'
        ),

      openCliLoginModal: (type, command, commandArgs, action) =>
        set(
          {
            cliLoginModalOpen: true,
            cliLoginModalType: type,
            cliLoginModalCommand: command,
            cliLoginModalCommandArgs: commandArgs ?? null,
            cliLoginModalAction: action ?? 'login',
          },
          undefined,
          'openCliLoginModal'
        ),

      closeCliLoginModal: () =>
        set(
          {
            cliLoginModalOpen: false,
            cliLoginModalType: null,
            cliLoginModalCommand: null,
            cliLoginModalCommandArgs: null,
            cliLoginModalAction: 'login',
          },
          undefined,
          'closeCliLoginModal'
        ),

      incrementPendingBackgroundCreations: () =>
        set(
          state => ({
            pendingBackgroundCreations: state.pendingBackgroundCreations + 1,
          }),
          undefined,
          'incrementPendingBackgroundCreations'
        ),

      consumePendingBackgroundCreation: () => {
        const state = useUIStore.getState()
        if (state.pendingBackgroundCreations > 0) {
          set(
            state => ({
              pendingBackgroundCreations: state.pendingBackgroundCreations - 1,
            }),
            undefined,
            'consumePendingBackgroundCreation'
          )
          return true
        }
        return false
      },

      markWorktreeForAutoInvestigate: worktreeId =>
        set(
          state => ({
            autoInvestigateWorktreeIds: new Set([
              ...state.autoInvestigateWorktreeIds,
              worktreeId,
            ]),
          }),
          undefined,
          'markWorktreeForAutoInvestigate'
        ),

      consumeAutoInvestigate: worktreeId => {
        if (get().autoInvestigateWorktreeIds.has(worktreeId)) {
          set(
            state => {
              const newSet = new Set(state.autoInvestigateWorktreeIds)
              newSet.delete(worktreeId)
              return { autoInvestigateWorktreeIds: newSet }
            },
            undefined,
            'consumeAutoInvestigate'
          )
          return true
        }
        return false
      },

      markWorktreeForAutoInvestigatePR: worktreeId =>
        set(
          state => ({
            autoInvestigatePRWorktreeIds: new Set([
              ...state.autoInvestigatePRWorktreeIds,
              worktreeId,
            ]),
          }),
          undefined,
          'markWorktreeForAutoInvestigatePR'
        ),

      consumeAutoInvestigatePR: worktreeId => {
        if (get().autoInvestigatePRWorktreeIds.has(worktreeId)) {
          set(
            state => {
              const newSet = new Set(state.autoInvestigatePRWorktreeIds)
              newSet.delete(worktreeId)
              return { autoInvestigatePRWorktreeIds: newSet }
            },
            undefined,
            'consumeAutoInvestigatePR'
          )
          return true
        }
        return false
      },

      markWorktreeForAutoInvestigateSecurityAlert: worktreeId =>
        set(
          state => ({
            autoInvestigateSecurityAlertWorktreeIds: new Set([
              ...state.autoInvestigateSecurityAlertWorktreeIds,
              worktreeId,
            ]),
          }),
          undefined,
          'markWorktreeForAutoInvestigateSecurityAlert'
        ),

      consumeAutoInvestigateSecurityAlert: worktreeId => {
        if (get().autoInvestigateSecurityAlertWorktreeIds.has(worktreeId)) {
          set(
            state => {
              const newSet = new Set(
                state.autoInvestigateSecurityAlertWorktreeIds
              )
              newSet.delete(worktreeId)
              return { autoInvestigateSecurityAlertWorktreeIds: newSet }
            },
            undefined,
            'consumeAutoInvestigateSecurityAlert'
          )
          return true
        }
        return false
      },

      markWorktreeForAutoInvestigateAdvisory: worktreeId =>
        set(
          state => ({
            autoInvestigateAdvisoryWorktreeIds: new Set([
              ...state.autoInvestigateAdvisoryWorktreeIds,
              worktreeId,
            ]),
          }),
          undefined,
          'markWorktreeForAutoInvestigateAdvisory'
        ),

      consumeAutoInvestigateAdvisory: worktreeId => {
        if (get().autoInvestigateAdvisoryWorktreeIds.has(worktreeId)) {
          set(
            state => {
              const newSet = new Set(state.autoInvestigateAdvisoryWorktreeIds)
              newSet.delete(worktreeId)
              return { autoInvestigateAdvisoryWorktreeIds: newSet }
            },
            undefined,
            'consumeAutoInvestigateAdvisory'
          )
          return true
        }
        return false
      },

      markWorktreeForAutoInvestigateLinearIssue: worktreeId =>
        set(
          state => ({
            autoInvestigateLinearIssueWorktreeIds: new Set([
              ...state.autoInvestigateLinearIssueWorktreeIds,
              worktreeId,
            ]),
          }),
          undefined,
          'markWorktreeForAutoInvestigateLinearIssue'
        ),

      consumeAutoInvestigateLinearIssue: worktreeId => {
        if (get().autoInvestigateLinearIssueWorktreeIds.has(worktreeId)) {
          set(
            state => {
              const newSet = new Set(
                state.autoInvestigateLinearIssueWorktreeIds
              )
              newSet.delete(worktreeId)
              return { autoInvestigateLinearIssueWorktreeIds: newSet }
            },
            undefined,
            'consumeAutoInvestigateLinearIssue'
          )
          return true
        }
        return false
      },

      markWorktreeForAutoInvestigateSentryIssue: worktreeId =>
        set(
          state => {
            if (state.autoInvestigateSentryIssueWorktreeIds.has(worktreeId)) {
              return state
            }
            return {
              autoInvestigateSentryIssueWorktreeIds: new Set([
                ...state.autoInvestigateSentryIssueWorktreeIds,
                worktreeId,
              ]),
            }
          },
          undefined,
          'markWorktreeForAutoInvestigateSentryIssue'
        ),

      consumeAutoInvestigateSentryIssue: worktreeId => {
        if (!get().autoInvestigateSentryIssueWorktreeIds.has(worktreeId)) {
          return false
        }
        set(
          state => {
            const next = new Set(state.autoInvestigateSentryIssueWorktreeIds)
            next.delete(worktreeId)
            return { autoInvestigateSentryIssueWorktreeIds: next }
          },
          undefined,
          'consumeAutoInvestigateSentryIssue'
        )
        return true
      },

      setArchivedViewOpen: open =>
        set(
          state =>
            state.archivedViewOpen === open
              ? state
              : { archivedViewOpen: open },
          undefined,
          'setArchivedViewOpen'
        ),

      setArchivedViewProjectId: projectId =>
        set(
          state =>
            state.archivedViewProjectId === projectId
              ? state
              : { archivedViewProjectId: projectId },
          undefined,
          'setArchivedViewProjectId'
        ),

      setActiveScheduleId: scheduleId =>
        set(
          state =>
            state.activeScheduleId === scheduleId
              ? state
              : { activeScheduleId: scheduleId },
          undefined,
          'setActiveScheduleId'
        ),

      setActiveServerId: serverId =>
        set(
          state =>
            state.activeServerId === serverId
              ? state
              : { activeServerId: serverId },
          undefined,
          'setActiveServerId'
        ),

      setActiveAutomationId: automationId =>
        set(
          state =>
            state.activeAutomationId === automationId
              ? state
              : { activeAutomationId: automationId },
          undefined,
          'setActiveAutomationId'
        ),

      setActiveReportId: reportId =>
        set(
          state =>
            state.activeReportId === reportId
              ? state
              : { activeReportId: reportId },
          undefined,
          'setActiveReportId'
        ),

      setActiveGraphId: graphId =>
        set(
          state =>
            state.activeGraphId === graphId
              ? state
              : { activeGraphId: graphId },
          undefined,
          'setActiveGraphId'
        ),

      setGraphFocusNodeId: nodeId =>
        set(
          state =>
            state.graphFocusNodeId === nodeId
              ? state
              : { graphFocusNodeId: nodeId },
          undefined,
          'setGraphFocusNodeId'
        ),

      openRoleEditor: roleId =>
        set(
          {
            editingRoleId: roleId,
            preferencesOpen: true,
            preferencesPane: 'agents',
          },
          undefined,
          'openRoleEditor'
        ),

      setStartRoleSessionTarget: target =>
        set(
          state =>
            state.startRoleSessionTarget === target
              ? state
              : { startRoleSessionTarget: target },
          undefined,
          'setStartRoleSessionTarget'
        ),

      setAgentDialog: target =>
        set(
          state =>
            state.agentDialog === target ? state : { agentDialog: target },
          undefined,
          'setAgentDialog'
        ),

      setNewGraphDialogOpen: open =>
        set(
          state =>
            state.newGraphDialogOpen === open
              ? state
              : { newGraphDialogOpen: open },
          undefined,
          'setNewGraphDialogOpen'
        ),

      setFollowUpsOpen: (sessionId, open) =>
        set(
          state => {
            if (state.followUpsOpenSessionIds.has(sessionId) === open) {
              return state
            }
            const next = new Set(state.followUpsOpenSessionIds)
            if (open) next.add(sessionId)
            else next.delete(sessionId)
            return { followUpsOpenSessionIds: next }
          },
          undefined,
          'setFollowUpsOpen'
        ),

      markSidebarReveal: rowId =>
        set(
          state =>
            state.pendingSidebarRevealId === rowId
              ? state
              : { pendingSidebarRevealId: rowId },
          undefined,
          'markSidebarReveal'
        ),

      // Takes the row id, so a stale clear cannot swallow a newer reveal.
      clearSidebarReveal: rowId =>
        set(
          state =>
            state.pendingSidebarRevealId === rowId
              ? { pendingSidebarRevealId: null }
              : state,
          undefined,
          'clearSidebarReveal'
        ),

      requestProjectHome: projectId =>
        set(
          state =>
            state.pendingProjectHomeId === projectId
              ? state
              : { pendingProjectHomeId: projectId },
          undefined,
          'requestProjectHome'
        ),

      // Takes the project id, so a stale clear cannot swallow a newer request.
      clearProjectHomeRequest: projectId =>
        set(
          state =>
            state.pendingProjectHomeId === projectId
              ? { pendingProjectHomeId: null }
              : state,
          undefined,
          'clearProjectHomeRequest'
        ),

      markWorktreeForAutoOpenSession: (worktreeId, sessionId, options) =>
        set(
          state => {
            const supersededIds =
              options?.supersede && sessionId
                ? Object.keys(state.pendingAutoOpenSessionIds).filter(
                    id => id !== worktreeId
                  )
                : []
            const alreadyQueued =
              state.autoOpenSessionWorktreeIds.has(worktreeId)
            const existingSessionId =
              state.pendingAutoOpenSessionIds[worktreeId]
            if (
              supersededIds.length === 0 &&
              alreadyQueued &&
              (sessionId ? existingSessionId === sessionId : !existingSessionId)
            ) {
              return state
            }

            const worktreeIds = new Set(state.autoOpenSessionWorktreeIds)
            for (const id of supersededIds) worktreeIds.delete(id)
            worktreeIds.add(worktreeId)
            const pending = Object.fromEntries(
              Object.entries(state.pendingAutoOpenSessionIds).filter(
                ([id]) => !supersededIds.includes(id)
              )
            )
            if (sessionId) pending[worktreeId] = sessionId

            return {
              autoOpenSessionWorktreeIds: worktreeIds,
              pendingAutoOpenSessionIds: pending,
            }
          },
          undefined,
          'markWorktreeForAutoOpenSession'
        ),

      dropQueuedSessionOpens: () =>
        set(
          state => {
            const ids = Object.keys(state.pendingAutoOpenSessionIds)
            if (ids.length === 0) return state
            const worktreeIds = new Set(state.autoOpenSessionWorktreeIds)
            for (const id of ids) worktreeIds.delete(id)
            return {
              autoOpenSessionWorktreeIds: worktreeIds,
              pendingAutoOpenSessionIds: {},
            }
          },
          undefined,
          'dropQueuedSessionOpens'
        ),

      consumeAutoOpenSession: worktreeId => {
        const state = useUIStore.getState()
        if (state.autoOpenSessionWorktreeIds.has(worktreeId)) {
          const sessionId = state.pendingAutoOpenSessionIds[worktreeId]
          set(
            state => {
              const newSet = new Set(state.autoOpenSessionWorktreeIds)
              newSet.delete(worktreeId)
              const { [worktreeId]: _, ...restPending } =
                state.pendingAutoOpenSessionIds
              return {
                autoOpenSessionWorktreeIds: newSet,
                pendingAutoOpenSessionIds: restPending,
              }
            },
            undefined,
            'consumeAutoOpenSession'
          )
          return { shouldOpen: true, sessionId }
        }
        return { shouldOpen: false }
      },

      setSessionChatModalOpen: (open: boolean, worktreeId?: string | null) =>
        set(
          {
            sessionChatModalOpen: open,
            sessionChatModalWorktreeId: open ? (worktreeId ?? null) : null,
          },
          undefined,
          'setSessionChatModalOpen'
        ),

      setMobileActiveTab: (tab: MobileTab) =>
        set(
          state =>
            state.mobileActiveTab === tab ? state : { mobileActiveTab: tab },
          undefined,
          'setMobileActiveTab'
        ),

      setSidebarTab: (tab: SidebarTab) =>
        set(
          state => (state.sidebarTab === tab ? state : { sidebarTab: tab }),
          undefined,
          'setSidebarTab'
        ),

      setHomePanelOpen: (open: boolean) =>
        set(
          state =>
            state.homePanelOpen === open ? state : { homePanelOpen: open },
          undefined,
          'setHomePanelOpen'
        ),

      setVerticalNavCollapsed: (collapsed: boolean) =>
        set(
          state =>
            state.verticalNavCollapsed === collapsed
              ? state
              : { verticalNavCollapsed: collapsed },
          undefined,
          'setVerticalNavCollapsed'
        ),

      setArchivedSort: (sort: ArchivedSort) =>
        set(
          state =>
            state.archivedSort === sort ? state : { archivedSort: sort },
          undefined,
          'setArchivedSort'
        ),

      setRecentStateFilter: (filter: SessionStateFilter) =>
        set(
          state =>
            state.recentStateFilter === filter
              ? state
              : { recentStateFilter: filter },
          undefined,
          'setRecentStateFilter'
        ),

      setProjectsSort: (sort: ProjectsSort, direction: SortDirection) =>
        set(
          state =>
            state.projectsSort === sort &&
            state.projectsSortDirection === direction
              ? state
              : { projectsSort: sort, projectsSortDirection: direction },
          undefined,
          'setProjectsSort'
        ),

      setReportsGroup: (group: ReportsGroup) =>
        set(
          state =>
            state.reportsGroup === group ? state : { reportsGroup: group },
          undefined,
          'setReportsGroup'
        ),

      setReportsSort: (sort: ReportsSort) =>
        set(
          state => (state.reportsSort === sort ? state : { reportsSort: sort }),
          undefined,
          'setReportsSort'
        ),

      setMobileHomeSegment: (segment: MobileHomeSegment) =>
        set(
          state =>
            state.mobileHomeSegment === segment
              ? state
              : { mobileHomeSegment: segment },
          undefined,
          'setMobileHomeSegment'
        ),

      setMobileProjectSegment: (segment: MobileProjectSegment) =>
        set(
          state =>
            state.mobileProjectSegment === segment
              ? state
              : { mobileProjectSegment: segment },
          undefined,
          'setMobileProjectSegment'
        ),

      setSessionPrimarySurface: (
        sessionId: string,
        surface: WorktreePrimarySurface
      ) =>
        set(
          state => {
            if (state.sessionPrimarySurface[sessionId] === surface) {
              return state
            }
            return {
              sessionPrimarySurface: {
                ...state.sessionPrimarySurface,
                [sessionId]: surface,
              },
            }
          },
          undefined,
          'setSessionPrimarySurface'
        ),

      setSessionTerminalId: (sessionId: string, terminalId: string) =>
        set(
          state => {
            if (state.sessionTerminalIds[sessionId] === terminalId) {
              return state
            }
            return {
              sessionTerminalIds: {
                ...state.sessionTerminalIds,
                [sessionId]: terminalId,
              },
            }
          },
          undefined,
          'setSessionTerminalId'
        ),

      clearSessionTerminalSurface: (sessionId: string) => {
        const current = get()
        const terminalId = current.sessionTerminalIds[sessionId]
        const hasSurface = sessionId in current.sessionPrimarySurface
        if (!hasSurface && terminalId === undefined) {
          return undefined
        }

        set(
          state => {
            const { [sessionId]: _removedSurface, ...sessionPrimarySurface } =
              state.sessionPrimarySurface
            const { [sessionId]: _removedTerminal, ...sessionTerminalIds } =
              state.sessionTerminalIds
            return { sessionPrimarySurface, sessionTerminalIds }
          },
          undefined,
          'clearSessionTerminalSurface'
        )

        return terminalId
      },

      openNewSessionModeModal: (target: NewSessionModeTarget) =>
        set(
          state =>
            state.newSessionModeTarget?.worktreeId === target.worktreeId &&
            state.newSessionModeTarget?.worktreePath === target.worktreePath &&
            state.newSessionModeTarget?.origin === target.origin &&
            state.newSessionModeTarget?.intent === target.intent
              ? state
              : { newSessionModeTarget: target },
          undefined,
          'openNewSessionModeModal'
        ),

      closeNewSessionModeModal: () =>
        set(
          state =>
            state.newSessionModeTarget === null
              ? state
              : { newSessionModeTarget: null },
          undefined,
          'closeNewSessionModeModal'
        ),

      setGitDiffModalOpen: (open: boolean) =>
        set(
          state =>
            state.gitDiffModalOpen === open
              ? state
              : { gitDiffModalOpen: open },
          undefined,
          'setGitDiffModalOpen'
        ),

      toggleGitDiffSelectedFile: (filePath: string) =>
        set(
          state => {
            const next = new Set(state.gitDiffSelectedFiles)
            if (next.has(filePath)) next.delete(filePath)
            else next.add(filePath)
            return { gitDiffSelectedFiles: next }
          },
          undefined,
          'toggleGitDiffSelectedFile'
        ),

      clearGitDiffSelectedFiles: () =>
        set(
          state => {
            if (state.gitDiffSelectedFiles.size === 0) return state
            return { gitDiffSelectedFiles: new Set<string>() }
          },
          undefined,
          'clearGitDiffSelectedFiles'
        ),

      setPlanDialogOpen: (open: boolean) =>
        set(
          state =>
            state.planDialogOpen === open ? state : { planDialogOpen: open },
          undefined,
          'setPlanDialogOpen'
        ),

      setContextViewerOpen: (open: boolean) =>
        set(
          state =>
            state.contextViewerOpen === open
              ? state
              : { contextViewerOpen: open },
          undefined,
          'setContextViewerOpen'
        ),

      setFeatureTourOpen: (open: boolean) =>
        set(
          state =>
            state.featureTourOpen === open ? state : { featureTourOpen: open },
          undefined,
          'setFeatureTourOpen'
        ),

      setJeanMcpIntroOpen: (open: boolean) =>
        set(
          state =>
            state.jeanMcpIntroOpen === open
              ? state
              : { jeanMcpIntroOpen: open },
          undefined,
          'setJeanMcpIntroOpen'
        ),

      setUIStateInitialized: (initialized: boolean) =>
        set(
          state =>
            state.uiStateInitialized === initialized
              ? state
              : { uiStateInitialized: initialized },
          undefined,
          'setUIStateInitialized'
        ),

      setPendingUpdateVersion: (version: string | null) =>
        set(
          state =>
            state.pendingUpdateVersion === version
              ? state
              : { pendingUpdateVersion: version },
          undefined,
          'setPendingUpdateVersion'
        ),

      setUpdateModalVersion: (version: string | null) =>
        set(
          state =>
            state.updateModalVersion === version
              ? state
              : { updateModalVersion: version },
          undefined,
          'setUpdateModalVersion'
        ),

      setUpdateCheckResult: (result: UpdateCheckResult | null) =>
        set(
          state =>
            state.updateCheckResult === result
              ? state
              : { updateCheckResult: result },
          undefined,
          'setUpdateCheckResult'
        ),

      setUpdateReadyVersion: (version: string | null) =>
        set(
          state =>
            state.updateReadyVersion === version
              ? state
              : { updateReadyVersion: version },
          undefined,
          'setUpdateReadyVersion'
        ),

      setIsUpdateInstalling: (installing: boolean) =>
        set(
          state =>
            state.isUpdateInstalling === installing
              ? state
              : { isUpdateInstalling: installing },
          undefined,
          'setIsUpdateInstalling'
        ),

      setPendingServerUpdate: (update: PendingServerUpdate | null) =>
        set(
          state => {
            const prev = state.pendingServerUpdate
            if (prev === update) return state
            if (
              prev &&
              update &&
              prev.latestVersion === update.latestVersion &&
              prev.currentVersion === update.currentVersion &&
              prev.canUpdate === update.canUpdate &&
              prev.reason === update.reason &&
              prev.channel === update.channel &&
              prev.hostInstallPhase === update.hostInstallPhase &&
              prev.hostInstallMessage === update.hostInstallMessage
            ) {
              return state
            }
            if (!prev && !update) return state
            return { pendingServerUpdate: update }
          },
          undefined,
          'setPendingServerUpdate'
        ),

      setAvailableCliUpdates: (updates: PendingCliUpdate[]) =>
        set(
          { availableCliUpdates: updates },
          undefined,
          'setAvailableCliUpdates'
        ),

      dismissCliUpdateNotice: (type: PendingCliUpdate['type']) =>
        set(
          state => ({
            availableCliUpdates: state.availableCliUpdates.filter(
              u => u.type !== type
            ),
          }),
          undefined,
          'dismissCliUpdateNotice'
        ),

      openChatSearch: (sessionId: string) =>
        set(
          state => {
            if (state.chatSearchBySession[sessionId]) return state
            return {
              chatSearchBySession: {
                ...state.chatSearchBySession,
                [sessionId]: { query: '', activeIndex: 0, matchCount: 0 },
              },
            }
          },
          undefined,
          'openChatSearch'
        ),

      updateChatSearch: (sessionId: string, patch: Partial<ChatSearchState>) =>
        set(
          state => {
            const current = state.chatSearchBySession[sessionId]
            if (!current) return state
            const keys = Object.keys(patch) as (keyof ChatSearchState)[]
            if (keys.every(key => current[key] === patch[key])) return state
            return {
              chatSearchBySession: {
                ...state.chatSearchBySession,
                [sessionId]: { ...current, ...patch },
              },
            }
          },
          undefined,
          'updateChatSearch'
        ),

      closeChatSearch: (sessionId: string) =>
        set(
          state => {
            if (!state.chatSearchBySession[sessionId]) return state
            const { [sessionId]: _closed, ...rest } = state.chatSearchBySession
            return { chatSearchBySession: rest }
          },
          undefined,
          'closeChatSearch'
        ),

      setGitHubDashboardOpen: (open: boolean) =>
        set(
          state =>
            state.githubDashboardOpen === open
              ? state
              : { githubDashboardOpen: open },
          undefined,
          'setGitHubDashboardOpen'
        ),
    }),
    {
      name: 'ui-store',
    }
  )
)
