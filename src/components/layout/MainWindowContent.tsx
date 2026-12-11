import { PRODUCT_NAME } from '@/lib/build-info'
import { Suspense, lazy, useCallback, useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useProjects } from '@/services/projects'
import { useUIStore } from '@/store/ui-store'
import { useTerminalStore } from '@/store/terminal-store'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Plus, Loader2 } from 'lucide-react'
import { HomeView } from '@/components/home/HomeView'
import { isFolder, isVisibleProject } from '@/types/projects'
import { useInstalledBackends } from '@/hooks/useInstalledBackends'
import { scheduleIdleWork } from '@/lib/idle'
import {
  closeChatTerminal,
  isChatTerminalOpen,
  openChatTerminal,
} from '@/lib/terminal-gesture'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSwipeBack } from '@/hooks/useSwipeBack'
import { JeanLoadingScreen } from '@/components/shared/JeanLoadingScreen'
import { MobileTabShell } from '@/components/mobile/MobileTabShell'

const ChatWindow = lazy(() =>
  import('@/components/chat/ChatWindow').then(mod => ({
    default: mod.ChatWindow,
  }))
)

const ArchivedView = lazy(() =>
  import('@/components/archive/ArchivedModal').then(mod => ({
    default: mod.ArchivedView,
  }))
)

const ServerDetailView = lazy(() =>
  import('@/components/servers/ServerDetailView').then(mod => ({
    default: mod.ServerDetailView,
  }))
)
const ScheduleDetailView = lazy(() =>
  import('@/components/schedules/ScheduleDetailView').then(mod => ({
    default: mod.ScheduleDetailView,
  }))
)
const AutomationDetailView = lazy(() =>
  import('@/components/automations/AutomationDetailView').then(mod => ({
    default: mod.AutomationDetailView,
  }))
)
const ReportDetailView = lazy(() =>
  import('@/components/reports/ReportDetailView').then(mod => ({
    default: mod.ReportDetailView,
  }))
)
const GraphView = lazy(() =>
  import('@/components/graphs/GraphView').then(mod => ({
    default: mod.GraphView,
  }))
)

const ProjectCanvasView = lazy(() =>
  import('@/components/dashboard/ProjectCanvasView').then(mod => ({
    default: mod.ProjectCanvasView,
  }))
)

interface MainWindowContentProps {
  children?: React.ReactNode
  className?: string
}

export function MainWindowContent({
  children,
  className,
}: MainWindowContentProps) {
  const activeWorktreePath = useChatStore(state => state.activeWorktreePath)
  const activeWorktreeId = useChatStore(state => state.activeWorktreeId)
  const isMobile = useIsMobile()
  // Subscribe so swipe-back can prefer closing terminal over navigating away
  const terminalPanelOpen = useTerminalStore(state =>
    activeWorktreeId
      ? (state.terminalPanelOpen[activeWorktreeId] ?? false)
      : false
  )
  const terminalVisible = useTerminalStore(state => state.terminalVisible)
  const isPanelTerminalOpen =
    !!activeWorktreeId && terminalPanelOpen && terminalVisible

  // Full ChatWindow (active worktree path): edge swipe right →
  // close terminal if open, otherwise back to project
  const swipeBackCallback = useCallback(() => {
    const worktreeId = useChatStore.getState().activeWorktreeId
    if (worktreeId && isChatTerminalOpen(worktreeId, 'panel')) {
      closeChatTerminal(worktreeId, 'panel')
      return
    }
    useChatStore.getState().clearActiveWorktree()
  }, [])
  const swipeBack = useSwipeBack({
    onSwipeBack: swipeBackCallback,
    enabled: isMobile && !!activeWorktreePath,
    // Closing terminal is an overlay dismiss — no full content slide-off
    animateToEnd: !isPanelTerminalOpen,
  })

  // Full ChatWindow: right-edge swipe left → open terminal
  const swipeOpenTerminalCallback = useCallback(() => {
    const worktreeId = useChatStore.getState().activeWorktreeId
    if (!worktreeId) return
    openChatTerminal(worktreeId, 'panel')
  }, [])
  const canSwipeOpenTerminal =
    isMobile &&
    !!activeWorktreePath &&
    !!activeWorktreeId &&
    !isPanelTerminalOpen
  const swipeOpenTerminal = useSwipeBack({
    onSwipeBack: swipeOpenTerminalCallback,
    enabled: canSwipeOpenTerminal,
    animateToEnd: false,
    visualFeedback: true,
    edge: 'right',
  })

  const selectedProjectId = useProjectsStore(state => state.selectedProjectId)
  const archivedViewOpen = useUIStore(state => state.archivedViewOpen)
  const activeScheduleId = useUIStore(state => state.activeScheduleId)
  const activeServerId = useUIStore(state => state.activeServerId)
  const activeAutomationId = useUIStore(state => state.activeAutomationId)
  const activeReportId = useUIStore(state => state.activeReportId)
  const activeGraphId = useUIStore(state => state.activeGraphId)

  // The Archived, graph and schedule views replace Home only while nothing is
  // selected.
  // Opening a project or a session (from anywhere, also a restore) closes it, so going
  // back later lands on Home.
  useEffect(() => {
    if (selectedProjectId || activeWorktreeId) {
      useUIStore.getState().setArchivedViewOpen(false)
      useUIStore.getState().setActiveScheduleId(null)
      useUIStore.getState().setActiveServerId(null)
      useUIStore.getState().setActiveAutomationId(null)
      useUIStore.getState().setActiveReportId(null)
      useUIStore.getState().setActiveGraphId(null)
    }
  }, [selectedProjectId, activeWorktreeId])
  const setAddProjectDialogOpen = useProjectsStore(
    state => state.setAddProjectDialogOpen
  )
  const {
    data: projectsData,
    isError: projectsFailed,
    refetch: refetchProjects,
  } = useProjects()
  // The homes of global agents are not projects the user manages.
  const projects = (projectsData ?? []).filter(isVisibleProject)
  // No project list yet: still loading, or the load failed. Neither means
  // "this host has no projects", so never show first-run UI for it.
  const projectsUnknown = projectsData === undefined
  const [backendCheckReady, setBackendCheckReady] = useState(false)
  useEffect(() => scheduleIdleWork(() => setBackendCheckReady(true), 1500), [])

  const realProjects = projects.filter(p => !isFolder(p))

  const showWelcome = !activeWorktreePath && !selectedProjectId && !children
  const shouldCheckBackends = backendCheckReady && showWelcome
  const {
    installedBackends,
    isLoading: backendsLoading,
    isUnknown: backendsUnknown,
  } = useInstalledBackends({
    enabled: shouldCheckBackends,
  })
  const awaitingBackendCheck = showWelcome && !backendCheckReady
  const setupIncomplete =
    shouldCheckBackends &&
    !backendsLoading &&
    !backendsUnknown &&
    installedBackends.length === 0
  const showAddButton =
    showWelcome && !projectsUnknown && projects.length === 0 && !setupIncomplete

  const handleProjectClick = useCallback((projectId: string) => {
    const { selectProject, expandProject } = useProjectsStore.getState()
    selectProject(projectId)
    expandProject(projectId)
  }, [])

  // Enter key opens add project dialog on welcome screen
  useEffect(() => {
    if (!showAddButton) return
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept if a modal is open
      if (useUIStore.getState().featureTourOpen) return
      // Don't intercept Enter from input elements (e.g. preferences font size)
      const tag = (e.target as HTMLElement)?.tagName
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        (e.target as HTMLElement)?.isContentEditable
      )
        return
      if (e.key === 'Enter') {
        e.preventDefault()
        setAddProjectDialogOpen(true)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [showAddButton, setAddProjectDialogOpen])

  const nonChatContent = selectedProjectId ? (
    <Suspense fallback={<JeanLoadingScreen />}>
      <ProjectCanvasView
        key={selectedProjectId}
        projectId={selectedProjectId}
      />
    </Suspense>
  ) : children ? (
    children
  ) : activeGraphId ? (
    <Suspense fallback={<JeanLoadingScreen />}>
      <GraphView key={activeGraphId} graphId={activeGraphId} />
    </Suspense>
  ) : archivedViewOpen ? (
    <Suspense fallback={<JeanLoadingScreen />}>
      <ArchivedView />
    </Suspense>
  ) : activeScheduleId ? (
    <Suspense fallback={<JeanLoadingScreen />}>
      <ScheduleDetailView
        key={activeScheduleId}
        scheduleId={activeScheduleId}
      />
    </Suspense>
  ) : activeServerId ? (
    <Suspense fallback={<JeanLoadingScreen />}>
      <ServerDetailView key={activeServerId} serverId={activeServerId} />
    </Suspense>
  ) : activeAutomationId ? (
    <Suspense fallback={<JeanLoadingScreen />}>
      <AutomationDetailView
        key={activeAutomationId}
        automationId={activeAutomationId}
      />
    </Suspense>
  ) : activeReportId ? (
    <Suspense fallback={<JeanLoadingScreen />}>
      <ReportDetailView key={activeReportId} reportId={activeReportId} />
    </Suspense>
  ) : realProjects.length > 0 ? (
    <HomeView
      // With the folders, so Home groups the projects as the tree does.
      projects={projects}
      onProjectClick={handleProjectClick}
      onAddProject={() => setAddProjectDialogOpen(true)}
    />
  ) : projectsUnknown && projectsFailed ? (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 font-sans">
      <p className="text-sm text-muted-foreground">
        Couldn&apos;t load projects.
      </p>
      <Button variant="outline" onClick={() => refetchProjects()}>
        Retry
      </Button>
    </div>
  ) : projectsUnknown ? (
    <JeanLoadingScreen />
  ) : (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 font-sans">
      <h1 className="text-4xl font-bold text-foreground">
        Welcome to {PRODUCT_NAME}!
      </h1>
      {awaitingBackendCheck || backendsLoading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Calling {PRODUCT_NAME}…</span>
        </div>
      ) : setupIncomplete ? (
        <div className="flex flex-col items-center gap-3">
          <p className="text-sm text-muted-foreground">
            Complete setup to start adding projects.
          </p>
          <Button
            variant="outline"
            size="lg"
            onClick={() =>
              useUIStore.setState({
                onboardingManuallyTriggered: true,
                onboardingDismissed: false,
                onboardingOpen: true,
              })
            }
          >
            Complete Setup
          </Button>
        </div>
      ) : (
        <Button
          variant="outline"
          size="lg"
          onClick={() => setAddProjectDialogOpen(true)}
        >
          <Plus className="mr-2 h-4 w-4" />
          Add Your First Project
          <Kbd className="ml-2 h-5 px-1.5 text-[10px]">↵</Kbd>
        </Button>
      )}
    </div>
  )

  return (
    <div
      className={cn(
        'relative flex h-full w-full min-w-0 flex-col overflow-hidden bg-background',
        className
      )}
    >
      {activeWorktreePath ? (
        <div
          ref={isMobile ? swipeBack.containerRef : undefined}
          className="relative h-full w-full"
          data-testid="mobile-swipe-chat"
          style={
            isMobile && (swipeBack.isSwiping || swipeBack.translateX !== 0)
              ? {
                  transform: `translateX(${swipeBack.translateX}px)`,
                  transition: swipeBack.transitionStyle || undefined,
                  willChange: swipeBack.isSwiping ? 'transform' : undefined,
                }
              : undefined
          }
        >
          {/* Inner layer owns right-edge swipe → open terminal */}
          <div
            ref={isMobile ? swipeOpenTerminal.containerRef : undefined}
            className="relative h-full min-h-0 w-full"
            data-testid="mobile-swipe-open-terminal"
            style={
              isMobile &&
              (swipeOpenTerminal.isSwiping ||
                swipeOpenTerminal.translateX !== 0)
                ? {
                    transform: `translateX(${swipeOpenTerminal.translateX}px)`,
                    transition: swipeOpenTerminal.transitionStyle || undefined,
                    willChange: swipeOpenTerminal.isSwiping
                      ? 'transform'
                      : undefined,
                  }
                : undefined
            }
          >
            {isMobile && (
              <>
                <div
                  className={cn(
                    'absolute left-0 top-1/2 z-50 h-10 w-1 -translate-y-1/2 rounded-r-full bg-muted-foreground/20 transition-opacity duration-300',
                    swipeBack.isSwiping ? 'opacity-0' : 'opacity-100'
                  )}
                  aria-hidden
                />
                {canSwipeOpenTerminal && (
                  <div
                    className="pointer-events-none absolute right-0 top-1/2 z-50 h-10 w-1 -translate-y-1/2 rounded-l-full bg-muted-foreground/20"
                    aria-hidden
                  />
                )}
              </>
            )}
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                  Loading chat…
                </div>
              }
            >
              <ChatWindow />
            </Suspense>
          </div>
        </div>
      ) : isMobile &&
        !(activeGraphId && !selectedProjectId) &&
        (realProjects.length > 0 || selectedProjectId) ? (
        // The phone layout: tabs at the root, a project as a modal over them.
        // An empty app keeps the welcome screen below — there is nothing to
        // navigate between yet. An open graph replaces the tabs (it has its
        // own Back button).
        <MobileTabShell projects={projects} />
      ) : (
        <div
          className="relative flex h-full w-full min-w-0 flex-col bg-background"
          data-testid="main-window-content"
        >
          {nonChatContent}
        </div>
      )}
    </div>
  )
}

export default MainWindowContent
