import {
  useMemo,
  useCallback,
  useRef,
  useEffect,
  useState,
  lazy,
  Suspense,
  type CSSProperties,
} from 'react'
import { cn } from '@/lib/utils'
import { PRODUCT_NAME } from '@/lib/build-info'
import { TitleBar } from '@/components/titlebar/TitleBar'
import { ToolbarSlotsProvider } from '@/components/toolbar/toolbar-slots'
import { useServerTabLinks } from '@/hooks/useServerTabLinks'
import { RemoteConnectionsDialog } from '@/components/remote/RemoteConnectionsDialog'
import { useIsMobile } from '@/hooks/use-mobile'
import { useDebugSessionListener } from '@/hooks/useDebugSessionListener'
import { useIsTouchDevice } from '@/hooks/use-touch-device'
import { useSwipeDown } from '@/hooks/useSwipeDown'
import { useVisualViewportShell } from '@/hooks/useVisualViewportShell'
import { DevModeBanner } from './DevModeBanner'
import { MainWindowContent } from './MainWindowContent'
import { CommandPalette } from '@/components/command-palette/CommandPalette'
import { BranchConflictDialog } from '@/components/worktree/BranchConflictDialog'
import { ClearContextConfirmDialog } from '@/components/chat/ClearContextConfirmDialog'
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog'
import { TeardownOutputDialog } from '@/components/worktree/TeardownOutputDialog'
import { WindowResizeHandles } from './WindowResizeHandles'
import { VerticalNavLayout } from './vertical-nav/VerticalNavLayout'

// Lazy-loaded heavy modals (code splitting)
const ContextPanel = lazy(() =>
  import('./ContextPanel').then(mod => ({
    default: mod.ContextPanel,
  }))
)
const MobileFileBrowser = lazy(() =>
  import('@/components/file-browser').then(mod => ({
    default: mod.MobileFileBrowser,
  }))
)
const FileContentModal = lazy(() =>
  import('@/components/chat/FileContentModal').then(mod => ({
    default: mod.FileContentModal,
  }))
)
const PreferencesDialog = lazy(() =>
  import('@/components/preferences/PreferencesDialog').then(mod => ({
    default: mod.PreferencesDialog,
  }))
)
const ProjectSettingsDialog = lazy(() =>
  import('@/components/projects/ProjectSettingsDialog').then(mod => ({
    default: mod.ProjectSettingsDialog,
  }))
)
const CommitModal = lazy(() =>
  import('@/components/commit/CommitModal').then(mod => ({
    default: mod.CommitModal,
  }))
)
const OnboardingDialog = lazy(() =>
  import('@/components/onboarding/OnboardingDialog').then(mod => ({
    default: mod.OnboardingDialog,
  }))
)
const FeatureTourDialog = lazy(() =>
  import('@/components/onboarding/FeatureTourDialog').then(mod => ({
    default: mod.FeatureTourDialog,
  }))
)
const JeanConfigWizard = lazy(() =>
  import('@/components/onboarding/JeanConfigWizard').then(mod => ({
    default: mod.JeanConfigWizard,
  }))
)
const JeanMcpIntroDialog = lazy(() =>
  import('@/components/onboarding/JeanMcpIntroDialog').then(mod => ({
    default: mod.JeanMcpIntroDialog,
  }))
)
const CliUpdateModal = lazy(() =>
  import('@/components/layout/CliUpdateModal').then(mod => ({
    default: mod.CliUpdateModal,
  }))
)
const UpdateCheckResultDialog = lazy(() =>
  import('@/components/layout/UpdateCheckResultDialog').then(mod => ({
    default: mod.UpdateCheckResultDialog,
  }))
)
const UpdateAvailableModal = lazy(() =>
  import('@/components/layout/UpdateAvailableModal').then(mod => ({
    default: mod.UpdateAvailableModal,
  }))
)
const CliLoginModal = lazy(() =>
  import('@/components/preferences/CliLoginModal').then(mod => ({
    default: mod.CliLoginModal,
  }))
)
const OpenInModal = lazy(() =>
  import('@/components/open-in/OpenInModal').then(mod => ({
    default: mod.OpenInModal,
  }))
)
const TransferSessionDialog = lazy(() =>
  import('@/components/remote/TransferSessionDialog').then(mod => ({
    default: mod.TransferSessionDialog,
  }))
)
const MoveSessionDialog = lazy(() =>
  import('@/components/chat/MoveSessionDialog').then(mod => ({
    default: mod.MoveSessionDialog,
  }))
)
const LinkToGraphDialog = lazy(() =>
  import('@/components/graphs/LinkToGraphDialog').then(mod => ({
    default: mod.LinkToGraphDialog,
  }))
)
const AgentDialog = lazy(() =>
  import('@/components/agents/AgentDialog').then(mod => ({
    default: mod.AgentDialog,
  }))
)
const StartRoleSessionDialog = lazy(() =>
  import('@/components/graphs/StartRoleSessionDialog').then(mod => ({
    default: mod.StartRoleSessionDialog,
  }))
)
const NewGraphDialog = lazy(() =>
  import('@/components/graphs/NewGraphDialog').then(mod => ({
    default: mod.NewGraphDialog,
  }))
)
const RemotePickerModal = lazy(() =>
  import('@/components/magic/RemotePickerModal').then(mod => ({
    default: mod.RemotePickerModal,
  }))
)
const UpdatePrDialog = lazy(() =>
  import('@/components/magic/UpdatePrDialog').then(mod => ({
    default: mod.UpdatePrDialog,
  }))
)
const ReviewCommentsDialog = lazy(() =>
  import('@/components/magic/ReviewCommentsDialog').then(mod => ({
    default: mod.ReviewCommentsDialog,
  }))
)
const NewWorktreeModal = lazy(() =>
  import('@/components/worktree/NewWorktreeModal').then(mod => ({
    default: mod.NewWorktreeModal,
  }))
)
const AddProjectDialog = lazy(() =>
  import('@/components/projects/AddProjectDialog').then(mod => ({
    default: mod.AddProjectDialog,
  }))
)
const GitInitModal = lazy(() =>
  import('@/components/projects/GitInitModal').then(mod => ({
    default: mod.GitInitModal,
  }))
)
const CloneProjectModal = lazy(() =>
  import('@/components/projects/CloneProjectModal').then(mod => ({
    default: mod.CloneProjectModal,
  }))
)
const ArchivedModal = lazy(() =>
  import('@/components/archive/ArchivedModal').then(mod => ({
    default: mod.ArchivedModal,
  }))
)
const ReleaseNotesDialog = lazy(() =>
  import('@/components/magic/ReleaseNotesDialog').then(mod => ({
    default: mod.ReleaseNotesDialog,
  }))
)
const WorkflowRunsModal = lazy(() =>
  import('@/components/shared/WorkflowRunsModal').then(mod => ({
    default: mod.WorkflowRunsModal,
  }))
)
const MagicModal = lazy(() =>
  import('@/components/magic/MagicModal').then(mod => ({
    default: mod.MagicModal,
  }))
)
const ResolveConflictsDialog = lazy(() =>
  import('@/components/magic/ResolveConflictsDialog').then(mod => ({
    default: mod.ResolveConflictsDialog,
  }))
)
const GitHubDashboardModal = lazy(() =>
  import('@/components/github-dashboard').then(mod => ({
    default: mod.GitHubDashboardModal,
  }))
)
const NewSessionModeModal = lazy(() =>
  import('@/components/chat/NewSessionModeModal').then(mod => ({
    default: mod.NewSessionModeModal,
  }))
)
const CloseWorktreeDialog = lazy(() =>
  import('@/components/chat/CloseWorktreeDialog').then(mod => ({
    default: mod.CloseWorktreeDialog,
  }))
)
import { Toaster } from '@/components/ui/sonner'
import { toast } from 'sonner'
import { BrowserSidePane } from '@/components/browser/BrowserSidePane'
import { BrowserPanel } from '@/components/browser/BrowserPanel'
import { useBrowserEvents } from '@/hooks/useBrowserPane'
import { useToasterOffset } from '@/hooks/useToasterOffset'
import { useWindowMaximized } from '@/hooks/use-window-maximized'
import { useTerminalThemeSync } from '@/hooks/useTerminalThemeSync'
import { useUIStore } from '@/store/ui-store'
import { useContextPanelShown } from './use-context-panel-shown'
import { openArchivedView, type OpenArchivedDetail } from '@/lib/archived-view'
import { useProjectsStore } from '@/store/projects-store'
import { useDockSync } from '@/hooks/useDockSync'
import { useTraySync } from '@/hooks/useTraySync'
import { useBackgroundNotes } from '@/hooks/useBackgroundNotes'
import { useWebviewRecovery } from '@/hooks/useWebviewRecovery'
import { useMainWindowEventListeners } from '@/hooks/useMainWindowEventListeners'
import { useGlobalInputSanitizer } from '@/hooks/useGlobalInputSanitizer'
import { useCloseSessionOrWorktreeKeybinding } from '@/services/chat'
import { useUIStatePersistence } from '@/hooks/useUIStatePersistence'
import { useSessionStatePersistence } from '@/hooks/useSessionStatePersistence'
import { useSessionPrefetch } from '@/hooks/useSessionPrefetch'
import { useRestoreLastArchived } from '@/hooks/useRestoreLastArchived'
import { useArchiveCleanup } from '@/hooks/useArchiveCleanup'
import { usePrWorktreeSweep } from '@/hooks/usePrWorktreeSweep'
import {
  useAppFocusTracking,
  useGitStatusEvents,
  useWorktreePolling,
  type WorktreePollingInfo,
} from '@/services/git-status'
import {
  useWorktree,
  useProjects,
  useCreateWorktreeKeybinding,
  useWorktreeEvents,
  useIsPlainProject,
} from '@/services/projects'
import { isNativeApp } from '@/lib/environment'
import { useActiveRemoteConnection } from '@/lib/remote-connections'
import { formatWindowTitle } from '@/lib/window-title'
import { useWindowTitle } from '@/hooks/use-window-title'
import { useWindowTitleView } from '@/hooks/use-window-title-view'
import { useOtherAppWindows } from '@/hooks/use-other-app-windows'
import { isLinux, isWindows } from '@/lib/platform'
import { ImportFromJeanDialog } from '@/components/onboarding/ImportFromJeanDialog'
import { isPlainProject } from '@/types/projects'

// File browser sidebar resize constraints (pixels)
const MIN_FILE_BROWSER_WIDTH = 180
const MAX_FILE_BROWSER_WIDTH = 520

function useRetainedMount(active: boolean) {
  const [shouldMount, setShouldMount] = useState(active)

  useEffect(() => {
    if (active) {
      setShouldMount(true)
    }
  }, [active])

  return shouldMount
}

export function MainWindow() {
  useTerminalThemeSync()
  useServerTabLinks()
  const isMaximized = useWindowMaximized()
  const { offset: toasterOffset, mobileOffset: toasterMobileOffset } =
    useToasterOffset()
  // The left context panel (Files | Network | Graph, #98). Home hides it
  // without touching the persisted visibility preference.
  const fileBrowserVisible = useContextPanelShown()
  const fileBrowserSize = useUIStore(state => state.fileBrowserSize)
  const setFileBrowserSize = useUIStore(state => state.setFileBrowserSize)
  const setFileBrowserVisible = useUIStore(state => state.setFileBrowserVisible)
  const viewingFilePath = useUIStore(state => state.viewingFilePath)
  const viewingFileLabel = useUIStore(state => state.viewingFileLabel)
  const setViewingFilePath = useUIStore(state => state.setViewingFilePath)
  const preferencesOpen = useUIStore(state => state.preferencesOpen)
  const commitModalOpen = useUIStore(state => state.commitModalOpen)
  const onboardingOpen = useUIStore(state => state.onboardingOpen)
  const featureTourOpen = useUIStore(state => state.featureTourOpen)
  const jeanMcpIntroOpen = useUIStore(state => state.jeanMcpIntroOpen)
  const openInModalOpen = useUIStore(state => state.openInModalOpen)
  const remotePickerOpen = useUIStore(state => state.remotePickerOpen)
  const transferSessionOpen = useUIStore(
    state => state.transferSessionTarget !== null
  )
  const moveSessionOpen = useUIStore(state => state.moveSessionTarget !== null)
  const linkToGraphOpen = useUIStore(state => state.linkToGraphTarget !== null)
  const agentDialogOpen = useUIStore(state => state.agentDialog !== null)
  const startRoleSessionOpen = useUIStore(
    state => state.startRoleSessionTarget !== null
  )
  const newGraphDialogOpen = useUIStore(state => state.newGraphDialogOpen)
  const resolveConflictsDialogOpen = useUIStore(
    state => state.resolveConflictsDialogOpen
  )
  const setResolveConflictsDialogOpen = useUIStore(
    state => state.setResolveConflictsDialogOpen
  )
  const newWorktreeModalOpen = useUIStore(state => state.newWorktreeModalOpen)
  const releaseNotesModalOpen = useUIStore(state => state.releaseNotesModalOpen)
  const updatePrModalOpen = useUIStore(state => state.updatePrModalOpen)
  const reviewCommentsModalOpen = useUIStore(
    state => state.reviewCommentsModalOpen
  )
  const workflowRunsModalOpen = useUIStore(state => state.workflowRunsModalOpen)
  const cliUpdateModalOpen = useUIStore(state => state.cliUpdateModalOpen)
  const cliLoginModalOpen = useUIStore(state => state.cliLoginModalOpen)
  const updateModalVersion = useUIStore(state => state.updateModalVersion)
  const updateCheckResultOpen = useUIStore(
    state => state.updateCheckResult !== null
  )
  const githubDashboardOpen = useUIStore(state => state.githubDashboardOpen)
  const newSessionModeTarget = useUIStore(state => state.newSessionModeTarget)
  const selectedWorktreeId = useProjectsStore(state => state.selectedWorktreeId)
  const addProjectDialogOpen = useProjectsStore(
    state => state.addProjectDialogOpen
  )
  const projectSettingsDialogOpen = useProjectsStore(
    state => state.projectSettingsDialogOpen
  )
  const gitInitModalOpen = useProjectsStore(state => state.gitInitModalOpen)
  const cloneModalOpen = useProjectsStore(state => state.cloneModalOpen)
  const jeanConfigWizardOpen = useProjectsStore(
    state => state.jeanConfigWizardOpen
  )

  const isMobile = useIsMobile()
  useVisualViewportShell(!isNativeApp())
  const zenMode = useUIStore(state => state.zenMode)
  // A phone has no title bar: each screen carries its own heading (the tab's
  // large title, the project header, the session header), and the bar only
  // ever repeated the app name. Zen is the exception — it hides the tab bar
  // and the session header, so the bar holds the only way out of zen.
  const showTitleBar = !isMobile || zenMode
  const isTouch = useIsTouchDevice()
  const swipeDown = useSwipeDown({
    onSwipeDown: useCallback(() => {
      useUIStore.getState().setCommandPaletteOpen(true)
    }, []),
    enabled: isTouch,
  })

  // Fetch worktree data for polling initialization
  const { data: worktree } = useWorktree(selectedWorktreeId ?? null)
  const { data: projects } = useProjects()
  const project = worktree
    ? projects?.find(p => p.id === worktree.project_id)
    : null

  // The window title names the view on screen. A connection window puts its
  // remote name in front, so you always see which machine you drive; the main
  // window marks itself while other windows are open.
  const remoteConnection = useActiveRemoteConnection()
  const titleView = useWindowTitleView()
  const otherWindowsOpen = useOtherAppWindows()
  const windowTitle = formatWindowTitle({
    productName: PRODUCT_NAME,
    view: titleView,
    isMobile,
    remoteName: remoteConnection?.name,
    markMain: otherWindowsOpen,
  })

  // Compute polling info - null if no worktree or data not loaded.
  // Must use the worktree's own base_branch (e.g. v4.x), not the project
  // default (next/main), or status shows false behind counts and huge diffs.
  const pollingInfo: WorktreePollingInfo | null = useMemo(() => {
    // A plain project has no git to poll (#93).
    if (!worktree || !project || isPlainProject(project)) return null
    return {
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      baseBranch: worktree.base_branch ?? project.default_branch ?? 'main',
      prNumber: worktree.pr_number,
      prUrl: worktree.pr_url,
    }
  }, [worktree, project])

  // Initialize polling for active worktree (handles startup & worktree changes)
  useWorktreePolling(pollingInfo)

  // Persist UI state (last opened worktree, expanded projects)
  const { isInitialized } = useUIStatePersistence()

  // Persist session-specific state (answered questions, fixed findings, etc.)
  useSessionStatePersistence()

  // Prefetch sessions for the selected or expanded projects after the UI state
  // is restored so the first render path stays light.
  useSessionPrefetch(isInitialized ? projects : undefined)

  const fileBrowserRef = useRef<HTMLDivElement>(null)

  // Set up global event listeners (keyboard shortcuts, etc.)
  useMainWindowEventListeners()
  useGlobalInputSanitizer()

  // macOS dock badge (unread count) and dock menu (sessions)
  useDockSync()
  useTraySync()

  // Toast after the shell reloaded an empty window (#97)
  useWebviewRecovery()

  // Note when the window comes back from background mode (#119)
  useBackgroundNotes()

  // Subscribe to Rust → React browser events (loading/loaded/title/nav/closed)
  useBrowserEvents()

  // Handle CMD+W keybinding to close session or worktree (with optional confirmation)
  const [closeConfirmBranch, setCloseConfirmBranch] = useState<
    string | undefined
  >()
  const [closeConfirmMode, setCloseConfirmMode] = useState<
    'worktree' | 'session'
  >('worktree')
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false)
  const handleConfirmRequired = useCallback(
    (branchName?: string, mode?: 'worktree' | 'session') => {
      setCloseConfirmBranch(branchName)
      setCloseConfirmMode(mode ?? 'worktree')
      setCloseConfirmOpen(true)
    },
    []
  )
  const { executeClose } = useCloseSessionOrWorktreeKeybinding(
    handleConfirmRequired
  )

  // Handle restore-last-archived keybinding
  useRestoreLastArchived()

  // Archived items (command palette, dock, sidebar row): the Archived view in
  // the main area on desktop, a dialog on phones, which have no main area
  // beside the sidebar.
  const [archivedModalOpen, setArchivedModalOpen] = useState(false)
  useEffect(() => {
    const handler = (event: Event) => {
      const projectId =
        (event as CustomEvent<OpenArchivedDetail | null>).detail?.projectId ??
        null
      if (isMobile) {
        useUIStore.getState().setArchivedViewProjectId(projectId)
        setArchivedModalOpen(true)
      } else openArchivedView(projectId)
    }
    window.addEventListener('command:open-archived-modal', handler)
    return () =>
      window.removeEventListener('command:open-archived-modal', handler)
  }, [isMobile])

  // Auto-cleanup old archived items on startup
  useArchiveCleanup()

  // Sync all worktrees with open PRs to backend for sweep polling
  usePrWorktreeSweep(projects)

  // Track app focus state for background task manager
  useAppFocusTracking()

  // Listen for git status updates from the background task
  useGitStatusEvents()

  // Listen for background worktree events (creation/deletion) - must be here
  // (not in sidebar) so events are received even when sidebar is closed
  useWorktreeEvents()

  // "Debug in new Session" buttons on setup/run-script failures (#143)
  useDebugSessionListener()

  // Handle CMD+N keybinding to create new worktree
  useCreateWorktreeKeybinding()

  useWindowTitle(windowTitle)

  const handleFileBrowserResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      const startX = e.clientX
      const startWidth = fileBrowserSize
      let currentWidth = startWidth

      const handleMouseMove = (moveEvent: MouseEvent) => {
        const delta = moveEvent.clientX - startX
        currentWidth = Math.min(
          MAX_FILE_BROWSER_WIDTH,
          Math.max(MIN_FILE_BROWSER_WIDTH, startWidth + delta)
        )
        if (fileBrowserRef.current) {
          fileBrowserRef.current.style.width = `${currentWidth}px`
        }
      }

      const handleMouseUp = () => {
        document.removeEventListener('mousemove', handleMouseMove)
        document.removeEventListener('mouseup', handleMouseUp)
        setFileBrowserSize(currentWidth)
      }

      document.addEventListener('mousemove', handleMouseMove)
      document.addEventListener('mouseup', handleMouseUp)
    },
    [fileBrowserSize, setFileBrowserSize]
  )

  const shouldRenderPreferencesDialog = useRetainedMount(preferencesOpen)
  const shouldRenderProjectSettingsDialog = useRetainedMount(
    projectSettingsDialogOpen
  )
  const shouldRenderCommitModal = useRetainedMount(commitModalOpen)
  const shouldRenderOnboardingDialog = useRetainedMount(onboardingOpen)
  const shouldRenderFeatureTourDialog = useRetainedMount(featureTourOpen)
  const shouldRenderJeanConfigWizard = useRetainedMount(jeanConfigWizardOpen)
  const shouldRenderJeanMcpIntroDialog = useRetainedMount(jeanMcpIntroOpen)
  const shouldRenderCliUpdateModal = useRetainedMount(cliUpdateModalOpen)
  const shouldRenderUpdateAvailableModal = useRetainedMount(
    updateModalVersion !== null
  )
  const shouldRenderUpdateCheckResultDialog = useRetainedMount(
    updateCheckResultOpen
  )
  const shouldRenderCliLoginModal = useRetainedMount(cliLoginModalOpen)
  const shouldRenderOpenInModal = useRetainedMount(openInModalOpen)
  const shouldRenderRemotePickerModal = useRetainedMount(remotePickerOpen)
  const shouldRenderTransferSessionDialog =
    useRetainedMount(transferSessionOpen)
  const shouldRenderMoveSessionDialog = useRetainedMount(moveSessionOpen)
  const shouldRenderLinkToGraphDialog = useRetainedMount(linkToGraphOpen)
  const shouldRenderAgentDialog = useRetainedMount(agentDialogOpen)
  const shouldRenderStartRoleSessionDialog =
    useRetainedMount(startRoleSessionOpen)
  const shouldRenderNewGraphDialog = useRetainedMount(newGraphDialogOpen)
  const shouldRenderUpdatePrDialog = useRetainedMount(updatePrModalOpen)
  const shouldRenderReviewCommentsDialog = useRetainedMount(
    reviewCommentsModalOpen
  )
  const shouldRenderWorkflowRunsModal = useRetainedMount(workflowRunsModalOpen)
  // Always mount MagicModal so canvas/mobile magic-command dispatches and
  // prompt-session starters work even when the dialog has never been opened.
  const shouldRenderMagicModal = true
  const shouldRenderResolveConflictsDialog = useRetainedMount(
    resolveConflictsDialogOpen
  )
  const shouldRenderReleaseNotesDialog = useRetainedMount(releaseNotesModalOpen)
  // A plain project has no worktrees (#93). Every opener (button, ⌘N,
  // badge, command palette) ends here, so the modal is gated once.
  const selectedProjectId = useProjectsStore(state => state.selectedProjectId)
  const selectedProjectIsPlain = useIsPlainProject(selectedProjectId)
  useEffect(() => {
    if (!newWorktreeModalOpen || !selectedProjectIsPlain) return
    useUIStore.getState().setNewWorktreeModalOpen(false)
    toast.info('A plain project has no worktrees', {
      description: 'Initialize Git in Project Settings to use worktrees.',
    })
  }, [newWorktreeModalOpen, selectedProjectIsPlain])
  const shouldRenderNewWorktreeModal =
    useRetainedMount(newWorktreeModalOpen) && !selectedProjectIsPlain
  const shouldRenderAddProjectDialog = useRetainedMount(addProjectDialogOpen)
  const shouldRenderGitInitModal = useRetainedMount(gitInitModalOpen)
  const shouldRenderCloneProjectModal = useRetainedMount(cloneModalOpen)
  const shouldRenderArchivedModal = useRetainedMount(archivedModalOpen)
  const shouldRenderCloseWorktreeDialog = useRetainedMount(closeConfirmOpen)
  const shouldRenderGitHubDashboardModal = useRetainedMount(githubDashboardOpen)
  const shouldRenderNewSessionModeModal = useRetainedMount(
    newSessionModeTarget !== null
  )

  // On Windows, use smaller border radius and remove it when maximized
  // On other platforms, use rounded-xl only in native app mode
  const roundedClass = isWindows
    ? !isMaximized && 'rounded-sm'
    : isNativeApp() && 'rounded-xl'

  // File browser, main column and browser pane: the same on phone and desktop.
  const contentRow = (
    <>
      {/* Desktop: left context panel (Files | Network | Graph, #98) */}
      {!isMobile && fileBrowserVisible && isInitialized && (
        <div
          ref={fileBrowserRef}
          className="h-full overflow-hidden"
          style={{ width: fileBrowserSize }}
        >
          <Suspense fallback={null}>
            <ContextPanel />
          </Suspense>
        </div>
      )}

      {/* Desktop: resize handle for file browser */}
      {!isMobile && fileBrowserVisible && isInitialized && (
        <div
          role="separator"
          tabIndex={-1}
          aria-orientation="vertical"
          aria-label="Resize side panel"
          className="relative h-full w-px bg-border"
          onMouseDown={handleFileBrowserResizeStart}
        >
          <div className="absolute inset-y-0 -left-1.5 -right-1.5 cursor-col-resize" />
        </div>
      )}

      {/* Mobile has no project drawer: MobileTabShell's tabs are the
        navigation (see docs/developer/mobile-layout.md). */}

      {/* Mobile: file browser overlay drawer */}
      {isMobile && isInitialized && (
        <Suspense fallback={null}>
          <MobileFileBrowser
            open={fileBrowserVisible}
            onOpenChange={setFileBrowserVisible}
            width={fileBrowserSize}
          />
        </Suspense>
      )}

      {/* Main Content + bottom browser panel stacked vertically */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="relative min-w-0 flex-1 overflow-hidden">
          <MainWindowContent />
        </div>
        {/* Browser bottom panel - native-only, pinned to bottom */}
        <BrowserPanel />
      </div>

      {/* Browser side pane - native-only, mounts on right edge */}
      <BrowserSidePane />
    </>
  )

  return (
    <div
      ref={isTouch ? swipeDown.containerRef : undefined}
      className={cn(
        // --app-height follows the visual viewport in web access (soft keyboard).
        'flex h-[var(--app-height,100dvh)] w-full flex-col overflow-hidden bg-background',
        roundedClass
      )}
    >
      {isNativeApp() && isLinux && <WindowResizeHandles />}

      {/* One Server connections dialog per window, mounted here and not in the
          sidebar: a hidden sidebar must not drop "Manage all connections" or
          a splitkick://connect link. The sidebar button only opens it. */}
      {isNativeApp() && <RemoteConnectionsDialog showTrigger={false} />}

      {/* Touch swipe-down pull indicator */}
      {isTouch && swipeDown.isSwiping && (
        <div
          className="pointer-events-none absolute left-1/2 z-[60] flex -translate-x-1/2 items-center justify-center"
          style={{ top: swipeDown.translateY - 8 }}
        >
          <div
            className="rounded-full bg-muted-foreground/30 transition-transform"
            style={{
              width: 8 + swipeDown.progress * 24,
              height: 8 + swipeDown.progress * 24,
              opacity: 0.3 + swipeDown.progress * 0.7,
            }}
          />
        </div>
      )}

      {isMobile ? (
        <>
          {/* Phone: the title bar is an absolute overlay, zen only. */}
          {showTitleBar && (
            <TitleBar
              title={windowTitle}
              className="absolute top-0 left-0 right-0"
            />
          )}
          {/* iOS 26 lays its scroll-edge blur over the top ~40pt of the page
              (status bar plus the session header under it) unless a fixed
              box with a solid background spans the top edge; then it uses
              that colour instead (WebKit LocalFrameView::fixedContainerEdges).
              This band under the status bar is that box (#114). Above the
              zen title bar and dialogs (z-50), which pad out the same strip. */}
          <div
            aria-hidden
            data-testid="status-bar-band"
            className="fixed inset-x-0 top-0 z-[55] h-[var(--safe-area-top)] bg-background"
          />
          <DevModeBanner />
          {/* Offset by the title bar — see --titlebar-height in App.css.
              Without a bar, still clear the status bar and the notch. */}
          <div
            className={cn(
              'flex flex-1 overflow-hidden',
              showTitleBar
                ? 'pt-[var(--titlebar-height)]'
                : 'pt-[var(--safe-area-top)]'
            )}
          >
            {contentRow}
          </div>
        </>
      ) : (
        // Desktop (app and web access): the vertical navigation. The toolbar
        // sits above the main column and belongs to the view on screen (see
        // components/toolbar/toolbar-slots.tsx).
        <ToolbarSlotsProvider>
          <VerticalNavLayout
            windowTitle={windowTitle}
            isInitialized={isInitialized}
          >
            {contentRow}
          </VerticalNavLayout>
        </ToolbarSlotsProvider>
      )}

      {/* Global UI Components (hidden until triggered) */}
      <CommandPalette />
      {/* Global file viewer/editor (tool clicks + file browser) */}
      <Suspense fallback={null}>
        <FileContentModal
          filePath={viewingFilePath}
          displayPath={viewingFileLabel}
          onClose={() => setViewingFilePath(null)}
        />
      </Suspense>
      {shouldRenderPreferencesDialog && (
        <Suspense fallback={null}>
          <PreferencesDialog />
        </Suspense>
      )}
      {shouldRenderProjectSettingsDialog && (
        <Suspense fallback={null}>
          <ProjectSettingsDialog />
        </Suspense>
      )}
      {shouldRenderCommitModal && (
        <Suspense fallback={null}>
          <CommitModal />
        </Suspense>
      )}
      {shouldRenderOnboardingDialog && (
        <Suspense fallback={null}>
          <OnboardingDialog />
        </Suspense>
      )}
      {shouldRenderFeatureTourDialog && (
        <Suspense fallback={null}>
          <FeatureTourDialog />
        </Suspense>
      )}
      {shouldRenderJeanConfigWizard && (
        <Suspense fallback={null}>
          <JeanConfigWizard />
        </Suspense>
      )}
      {shouldRenderJeanMcpIntroDialog && (
        <Suspense fallback={null}>
          <JeanMcpIntroDialog />
        </Suspense>
      )}
      <ImportFromJeanDialog />
      {shouldRenderCliUpdateModal && (
        <Suspense fallback={null}>
          <CliUpdateModal />
        </Suspense>
      )}
      {shouldRenderUpdateAvailableModal && (
        <Suspense fallback={null}>
          <UpdateAvailableModal />
        </Suspense>
      )}
      {shouldRenderUpdateCheckResultDialog && (
        <Suspense fallback={null}>
          <UpdateCheckResultDialog />
        </Suspense>
      )}
      {shouldRenderCliLoginModal && (
        <Suspense fallback={null}>
          <CliLoginModal />
        </Suspense>
      )}
      {shouldRenderOpenInModal && (
        <Suspense fallback={null}>
          <OpenInModal />
        </Suspense>
      )}
      {shouldRenderWorkflowRunsModal && (
        <Suspense fallback={null}>
          <WorkflowRunsModal />
        </Suspense>
      )}
      {shouldRenderMagicModal && (
        <Suspense fallback={null}>
          <MagicModal />
        </Suspense>
      )}
      {shouldRenderResolveConflictsDialog && (
        <Suspense fallback={null}>
          <ResolveConflictsDialog
            open={resolveConflictsDialogOpen}
            onOpenChange={setResolveConflictsDialogOpen}
            onConfirm={override => {
              window.dispatchEvent(
                new CustomEvent('magic-command', {
                  detail: { command: 'resolve-conflicts', override },
                })
              )
            }}
          />
        </Suspense>
      )}
      {shouldRenderTransferSessionDialog && (
        <Suspense fallback={null}>
          <TransferSessionDialog />
        </Suspense>
      )}
      {shouldRenderMoveSessionDialog && (
        <Suspense fallback={null}>
          <MoveSessionDialog />
        </Suspense>
      )}
      {shouldRenderLinkToGraphDialog && (
        <Suspense fallback={null}>
          <LinkToGraphDialog />
        </Suspense>
      )}
      {shouldRenderAgentDialog && (
        <Suspense fallback={null}>
          <AgentDialog />
        </Suspense>
      )}
      {shouldRenderStartRoleSessionDialog && (
        <Suspense fallback={null}>
          <StartRoleSessionDialog />
        </Suspense>
      )}
      {shouldRenderNewGraphDialog && (
        <Suspense fallback={null}>
          <NewGraphDialog
            open={newGraphDialogOpen}
            onOpenChange={open =>
              useUIStore.getState().setNewGraphDialogOpen(open)
            }
          />
        </Suspense>
      )}
      {shouldRenderRemotePickerModal && (
        <Suspense fallback={null}>
          <RemotePickerModal />
        </Suspense>
      )}
      {shouldRenderReleaseNotesDialog && (
        <Suspense fallback={null}>
          <ReleaseNotesDialog />
        </Suspense>
      )}
      {shouldRenderUpdatePrDialog && (
        <Suspense fallback={null}>
          <UpdatePrDialog />
        </Suspense>
      )}
      {shouldRenderReviewCommentsDialog && (
        <Suspense fallback={null}>
          <ReviewCommentsDialog />
        </Suspense>
      )}
      {shouldRenderNewWorktreeModal && (
        <Suspense fallback={null}>
          <NewWorktreeModal />
        </Suspense>
      )}
      {shouldRenderNewSessionModeModal && (
        <Suspense fallback={null}>
          <NewSessionModeModal />
        </Suspense>
      )}
      {shouldRenderAddProjectDialog && (
        <Suspense fallback={null}>
          <AddProjectDialog />
        </Suspense>
      )}
      {shouldRenderGitInitModal && (
        <Suspense fallback={null}>
          <GitInitModal />
        </Suspense>
      )}
      {shouldRenderCloneProjectModal && (
        <Suspense fallback={null}>
          <CloneProjectModal />
        </Suspense>
      )}
      {shouldRenderArchivedModal && (
        <Suspense fallback={null}>
          <ArchivedModal
            open={archivedModalOpen}
            onOpenChange={setArchivedModalOpen}
          />
        </Suspense>
      )}
      {shouldRenderCloseWorktreeDialog && (
        <Suspense fallback={null}>
          <CloseWorktreeDialog
            open={closeConfirmOpen}
            onOpenChange={setCloseConfirmOpen}
            onConfirm={executeClose}
            branchName={closeConfirmBranch}
            mode={closeConfirmMode}
          />
        </Suspense>
      )}
      {shouldRenderGitHubDashboardModal && (
        <Suspense fallback={null}>
          <GitHubDashboardModal />
        </Suspense>
      )}
      <BranchConflictDialog />
      <ClearContextConfirmDialog />
      <ConfirmDialogHost />
      <TeardownOutputDialog />
      <Toaster
        position="bottom-right"
        offset={toasterOffset}
        mobileOffset={toasterMobileOffset}
        expand={true}
        swipeDirections={['left', 'right', 'top', 'bottom']}
        style={{ '--width': '400px' } as CSSProperties}
        toastOptions={{
          classNames: {
            toast:
              'group toast group-[.toaster]:bg-[var(--toast-background)] group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg',
            description: 'group-[.toast]:text-muted-foreground',
            actionButton:
              'group-[.toast]:bg-primary group-[.toast]:text-primary-foreground',
            cancelButton:
              'group-[.toast]:bg-muted group-[.toast]:text-muted-foreground',
          },
        }}
      />
    </div>
  )
}

export default MainWindow
