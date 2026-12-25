import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type MutableRefObject,
  type RefObject,
} from 'react'
import { LoadingState } from '@/components/chat/LoadingState'
import { retryQuery } from '@/components/chat/loading-state'
import {
  ChevronDown,
  ChevronLeft,
  FolderTree,
  GitBranchPlus,
  GitPullRequestArrow,
  Maximize2,
  Minimize2,
  Pause,
  Terminal,
  Globe,
  Play,
  Plus,
  X,
} from 'lucide-react'
import { ModalCloseButton } from '@/components/ui/modal-close-button'
import { cn } from '@/lib/utils'
import { getLabelTextColor } from '@/lib/label-colors'
import { dismissibleToast } from '@/lib/dismissible-toast'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from '@/components/ui/tooltip'
import { DismissButton } from '@/components/ui/dismiss-button'
import { StatusIndicator } from '@/components/ui/status-indicator'
import { GitStatusBadges } from '@/components/ui/git-status-badges'
import { NewIssuesBadge } from '@/components/shared/NewIssuesBadge'
import { OpenPRsBadge } from '@/components/shared/OpenPRsBadge'
import { FailedRunsBadge } from '@/components/shared/FailedRunsBadge'
import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area'
import { CloseWorktreeDialog } from './CloseWorktreeDialog'
import { useChatStore } from '@/store/chat-store'
import { isPanelTerminal, useTerminalStore } from '@/store/terminal-store'
import { useBrowserStore } from '@/store/browser-store'
import { useUIStore, type NewSessionModeIntent } from '@/store/ui-store'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import {
  chatQueryKeys,
  useSessions,
  useCreateSession,
  reconnectNativeCliSession,
} from '@/services/chat'
import { requestClearSessionContext } from './ClearContextConfirmDialog'
import { resolveBackendCliPath } from '@/services/cli-binary'
import { usePreferences } from '@/services/preferences'
import {
  useWorktree,
  useProjects,
  useRunScripts,
  type PackageScript,
} from '@/services/projects'
import { useGitHubPRs } from '@/services/github'
import {
  useGitStatus,
  gitPush,
  fetchWorktreesStatus,
  triggerImmediateGitPoll,
  performGitPull,
  performGitSync,
} from '@/services/git-status'
import { isBaseSession, isPlainProject } from '@/types/projects'
import type { Session } from '@/types/chat'
import { isNativeApp } from '@/lib/environment'
import { useModKeyHeld } from '@/hooks/use-mod-key-held'
import { SIDEBAR_ROW_SELECTED } from '@/components/projects/sidebar-row-styles'
import { LocalPathRootContext } from '@/lib/chat-links'
import { notify } from '@/lib/notifications'
import { ChatWindow } from './ChatWindow'
import { SessionRoleChip } from '@/components/graphs/SessionRoleChip'
import { SessionGraphToggle } from '@/components/graphs/SessionGraphToggle'
import { SessionTodoToggle } from './SessionTodoToggle'
import { ScheduleGlyph } from './ScheduleGlyph'
import { TodoGlyph } from './TodoGlyph'
import { ModalBrowserDrawer } from '@/components/browser/ModalBrowserDrawer'
import { OpenInButton } from '@/components/open-in/OpenInButton'
import { ScriptsButton } from '@/components/open-in/ScriptsButton'
import { DevToolsDropdown } from './DevToolsDropdown'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { DEFAULT_KEYBINDINGS, formatShortcutDisplay } from '@/types/keybindings'
import {
  buildNativeClientSessionInput,
  computeSessionCardData,
  isActionableWaitingStatus,
  statusConfig,
  type SessionCardData,
} from './session-card-utils'
import {
  resolveModalSessionId,
  sortSessionCardsForTabs,
} from './session-tab-order'
import { useCanvasStoreState } from './hooks/useCanvasStoreState'
import { useDraftSessionIds } from './hooks/useDraftSessionIds'
import { DraftGlyph } from './DraftGlyph'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { AgentBadge } from '@/components/agents/AgentBadge'
import { RoleBadge } from '@/components/graphs/RoleBadge'
import { NewSessionButtonMenuContent } from './NewSessionButtonMenu'
import {
  SessionContextMenuItems,
  closeOpenSessionContextMenus,
} from './SessionContextMenuItems'
import { SessionActionsMenuButton } from './SessionActionsMenuButton'
import { SessionNetworkGlyph } from './SessionNetworkIndicator'
import { useSessionRename } from './hooks/useSessionRename'
import { WorktreeDropdownMenu } from '@/components/projects/WorktreeDropdownMenu'
import { LabelModal } from './LabelModal'
import { useSessionArchive } from './hooks/useSessionArchive'
import { useIsMobile } from '@/hooks/use-mobile'
import { pushNeedsRemotePicker, useRemotePicker } from '@/hooks/useRemotePicker'
import { useIsTouchDevice } from '@/hooks/use-touch-device'
import { useSwipeBack } from '@/hooks/useSwipeBack'
import {
  closeChatTerminal,
  isChatTerminalOpen,
  openChatTerminal,
} from '@/lib/terminal-gesture'
import {
  MODAL_TERMINAL_PRIMARY_ROW_CLASS,
  MODAL_TERMINAL_SECONDARY_ROW_CLASS,
} from './modal-terminal-layout'
import {
  getStackedBaseBranch,
  resolveStackedOnPr,
} from './worktree-branch-badge'
import { isUnreadSession } from '@/components/unread/unread-utils'
import {
  ToolbarContent,
  useHasWindowToolbar,
} from '@/components/toolbar/toolbar-slots'
import { ToolbarPaletteSearch } from '@/components/toolbar/ToolbarSearchField'

// The terminal drawer pulls in xterm and ghostty-web (the `terminal` chunk).
// Loaded on first use, so the first screen does not download it.
const LazyModalTerminalDrawer = lazy(() =>
  import('./ModalTerminalDrawer').then(mod => ({
    default: mod.ModalTerminalDrawer,
  }))
)

function ModalTerminalDrawer(
  props: ComponentProps<typeof LazyModalTerminalDrawer>
) {
  return (
    <Suspense fallback={null}>
      <LazyModalTerminalDrawer {...props} />
    </Suspense>
  )
}

/** Track whether any waiting tabs are off-screen to the left or right */
function useOffScreenWaiting(
  sortedCards: SessionCardData[],
  viewportRef: RefObject<HTMLDivElement | null>
) {
  const [hasLeft, setHasLeft] = useState(false)
  const [hasRight, setHasRight] = useState(false)

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return

    const waitingIds = sortedCards.flatMap(c =>
      isActionableWaitingStatus(c.status) ? [c.session.id] : []
    )

    if (waitingIds.length === 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHasLeft(false)
      setHasRight(false)
      return
    }

    const check = () => {
      const { scrollLeft, clientWidth } = viewport
      let left = false
      let right = false
      for (const id of waitingIds) {
        const el = viewport.querySelector(
          `[data-session-id="${id}"]`
        ) as HTMLElement | null
        if (!el) continue
        if (el.offsetLeft + el.offsetWidth <= scrollLeft) left = true
        else if (el.offsetLeft >= scrollLeft + clientWidth) right = true
      }
      setHasLeft(left)
      setHasRight(right)
    }

    check()
    viewport.addEventListener('scroll', check, { passive: true })
    const ro = new ResizeObserver(check)
    ro.observe(viewport)
    return () => {
      viewport.removeEventListener('scroll', check)
      ro.disconnect()
    }
  }, [sortedCards, viewportRef])

  return { hasLeft, hasRight }
}

interface SessionChatModalProps {
  worktreeId: string
  worktreePath: string
  isOpen: boolean
  onClose: () => void
  onRequestCloseWorktree: () => void
}

export function SessionChatModal({
  worktreeId,
  worktreePath,
  isOpen,
  onClose,
  onRequestCloseWorktree,
}: SessionChatModalProps) {
  const isMobile = useIsMobile()
  const modKeyHeld = useModKeyHeld()
  const showTabShortcuts = modKeyHeld && isNativeApp() && !isMobile
  const hasToolbar = useHasWindowToolbar()
  const isTouch = useIsTouchDevice()
  const zenMode = useUIStore(state => state.zenMode)
  const toggleZenMode = useUIStore(state => state.toggleZenMode)
  const isModalTerminalOpen = useTerminalStore(
    state => state.modalTerminalOpen[worktreeId] ?? false
  )
  // Left-edge swipe right: close terminal if open, else dismiss modal
  const swipeBackCallback = useCallback(() => {
    if (worktreeId && isChatTerminalOpen(worktreeId, 'modal')) {
      closeChatTerminal(worktreeId, 'modal')
      return
    }
    onClose()
  }, [worktreeId, onClose])
  const swipe = useSwipeBack({
    onSwipeBack: swipeBackCallback,
    enabled: isTouch && isOpen,
    // Closing terminal is an overlay dismiss — no full content slide-off
    animateToEnd: !isModalTerminalOpen,
  })
  // Right-edge swipe left: open terminal
  const swipeOpenTerminalCallback = useCallback(() => {
    if (!worktreeId) return
    openChatTerminal(worktreeId, 'modal')
  }, [worktreeId])
  const canSwipeOpenTerminal =
    isTouch && isOpen && !!worktreeId && !isModalTerminalOpen
  const swipeOpenTerminal = useSwipeBack({
    onSwipeBack: swipeOpenTerminalCallback,
    enabled: canSwipeOpenTerminal,
    animateToEnd: false,
    visualFeedback: true,
    edge: 'right',
  })
  // Shared host for left-edge (back/close terminal) and right-edge (open terminal)
  const setSwipeContainerRef = useCallback(
    (el: HTMLDivElement | null) => {
      const swipeRef =
        swipe.containerRef as MutableRefObject<HTMLDivElement | null>
      const openTerminalRef =
        swipeOpenTerminal.containerRef as MutableRefObject<HTMLDivElement | null>
      if (!isTouch) {
        swipeRef.current = null
        openTerminalRef.current = null
        return
      }
      swipeRef.current = el
      openTerminalRef.current = el
    },
    [isTouch, swipe.containerRef, swipeOpenTerminal.containerRef]
  )
  const queryClient = useQueryClient()
  const { data: sessionsData, error: sessionsError } = useSessions(
    worktreeId || null,
    worktreePath || null
  )
  const sessions = useMemo(
    () => sessionsData?.sessions ?? [],
    [sessionsData?.sessions]
  )
  const { data: preferences } = usePreferences()
  const { data: runScripts = [] } = useRunScripts(worktreePath)
  const modalTerminalDockMode = useTerminalStore(
    state => state.modalTerminalDockMode
  )
  const hasBottomTerminal =
    isModalTerminalOpen && modalTerminalDockMode === 'bottom'
  const isBrowserModalOpen = useBrowserStore(
    state => state.modalOpen[worktreeId] ?? false
  )
  const browserModalDockMode = useBrowserStore(state => state.modalDockMode)
  const hasBottomBrowser =
    isBrowserModalOpen && browserModalDockMode === 'bottom'
  const hasBottomDock = hasBottomTerminal || hasBottomBrowser
  const hasRunningTerminal = useTerminalStore(state => {
    const terminals = state.terminals[worktreeId] ?? []
    return terminals.some(
      t => isPanelTerminal(t) && state.runningTerminals.has(t.id)
    )
  })
  const hasFailedTerminal = useTerminalStore(state => {
    const terminals = state.terminals[worktreeId] ?? []
    return terminals.some(
      t => isPanelTerminal(t) && !!t.command && state.failedTerminals.has(t.id)
    )
  })
  const terminalShortcut = formatShortcutDisplay(
    preferences?.keybindings?.toggle_terminal ??
      DEFAULT_KEYBINDINGS.toggle_terminal
  )
  const runShortcut = formatShortcutDisplay(
    preferences?.keybindings?.execute_run ?? DEFAULT_KEYBINDINGS.execute_run
  )
  // Horizontal scroll on session tabs
  const modalTabScrollRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const viewport = modalTabScrollRef.current
    if (!viewport) return

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY !== 0) {
        e.preventDefault()
        viewport.scrollLeft += e.deltaY
      }
    }

    viewport.addEventListener('wheel', handleWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', handleWheel)
  }, [sessions.length, zenMode])

  // Active session from store
  const activeSessionId = useChatStore(
    state => state.activeSessionIds[worktreeId]
  )
  const currentSessionId = resolveModalSessionId(
    activeSessionId,
    sessions.map(session => session.id)
  )
  const currentSession = sessions.find(s => s.id === currentSessionId) ?? null
  // Canonical store state shared with canvas for consistent status derivation.
  const storeState = useCanvasStoreState()
  // Sessions holding an unsent message, so a tab can show the draft pencil.
  const draftSessionIds = useDraftSessionIds()
  // Compute card data once per session — same derivation as ProjectCanvasView,
  // so canvas badges and modal tab badges stay in sync.
  const cards = useMemo(
    () => sessions.map(s => computeSessionCardData(s, storeState)),
    [sessions, storeState]
  )

  const cardForSession = useCallback(
    (id: string | null | undefined) =>
      id ? (cards.find(c => c.session.id === id) ?? null) : null,
    [cards]
  )

  // Track focused session's status so scroll fires when it changes position
  const currentSessionStatus =
    cardForSession(currentSession?.id)?.status ?? null

  // Auto-scroll active tab into view, including when modal opens or status changes
  useEffect(() => {
    if (!isOpen) return
    if (!currentSessionId) return
    const scrollId = requestAnimationFrame(() => {
      const viewport = modalTabScrollRef.current
      if (!viewport) return
      const activeTab = viewport.querySelector(
        `[data-session-id="${currentSessionId}"]`
      )
      if (activeTab) {
        activeTab.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
          inline: 'nearest',
        })
      }
    })
    return () => cancelAnimationFrame(scrollId)
  }, [isOpen, currentSessionId, sessions.length, currentSessionStatus])

  // Git status for header badges
  const { data: worktree } = useWorktree(worktreeId)
  const { data: projects } = useProjects()
  const project = worktree
    ? projects?.find(p => p.id === worktree.project_id)
    : null
  const stackedBaseBranch = getStackedBaseBranch(
    worktree?.base_branch,
    worktree?.branch,
    project?.default_branch,
    worktree?.base_remote
  )
  // A plain project (#93) has no git: no status, diffs or GitHub badges.
  const isPlain = isPlainProject(project)
  const { data: openPRs } = useGitHubPRs(
    isPlain ? null : (project?.path ?? null),
    'open'
  )
  const stackedOnPR = resolveStackedOnPr(
    stackedBaseBranch,
    openPRs,
    project?.default_branch
  )
  const isBase = worktree ? isBaseSession(worktree) : false
  const { data: gitStatus } = useGitStatus(worktreeId)
  const behindCount =
    gitStatus?.behind_count ?? worktree?.cached_behind_count ?? 0
  const unpushedCount =
    gitStatus?.unpushed_count ?? worktree?.cached_unpushed_count ?? 0
  const uncommittedAdded =
    gitStatus?.uncommitted_added ?? worktree?.cached_uncommitted_added ?? 0
  const uncommittedRemoved =
    gitStatus?.uncommitted_removed ?? worktree?.cached_uncommitted_removed ?? 0
  const branchDiffAdded =
    gitStatus?.branch_diff_added ?? worktree?.cached_branch_diff_added ?? 0
  const branchDiffRemoved =
    gitStatus?.branch_diff_removed ?? worktree?.cached_branch_diff_removed ?? 0
  const defaultBranch = project?.default_branch ?? 'main'

  const hasSetActiveRef = useRef<string | null>(null)

  // Set active session synchronously before paint
  useLayoutEffect(() => {
    if (
      isOpen &&
      currentSessionId &&
      hasSetActiveRef.current !== currentSessionId
    ) {
      const { setActiveSession } = useChatStore.getState()
      setActiveSession(worktreeId, currentSessionId)
      hasSetActiveRef.current = currentSessionId
    }
  }, [isOpen, currentSessionId, worktreeId])

  // Reset refs when modal closes
  useEffect(() => {
    if (!isOpen) {
      hasSetActiveRef.current = null
    }
  }, [isOpen])

  // Label modal state
  const [labelModalOpen, setLabelModalOpen] = useState(false)
  const [labelTargetSessionId, setLabelTargetSessionId] = useState<
    string | null
  >(null)
  const labelSessionId = labelTargetSessionId ?? currentSessionId
  const currentLabel = useChatStore(state =>
    labelSessionId ? (state.sessionLabels[labelSessionId] ?? null) : null
  )

  const createSession = useCreateSession()
  // Inline tab rename. Shared with the sidebar rows, so a rename started from
  // the context menu, a double-click or the command palette behaves the same.
  const {
    renamingSessionId,
    renameValue,
    setRenameValue,
    renameInputRef,
    startRename,
    handleRenameBlur,
    handleRenameKeyDown,
  } = useSessionRename()
  const handleStartRename = useCallback(
    (sessionId: string, currentName: string) =>
      startRename({ sessionId, currentName, worktreeId, worktreePath }),
    [startRename, worktreeId, worktreePath]
  )

  useEffect(() => {
    if (!isOpen) return

    const handleRenameSessionCommand = (
      e: CustomEvent<{ sessionId?: string }>
    ) => {
      const sessionId = e.detail?.sessionId
      if (!sessionId) return
      const session = sessions.find(s => s.id === sessionId)
      if (!session || session.archived_at) return

      handleStartRename(session.id, session.name)
    }

    window.addEventListener(
      'command:rename-session',
      handleRenameSessionCommand as EventListener
    )
    return () =>
      window.removeEventListener(
        'command:rename-session',
        handleRenameSessionCommand as EventListener
      )
  }, [isOpen, sessions, handleStartRename])

  // Session archive/delete handlers
  const { handleArchiveSession, handleDeleteSession } = useSessionArchive({
    worktreeId,
    worktreePath,
    removalBehavior: preferences?.removal_behavior,
  })

  // Select the visually adjacent session after closing a tab.
  // Uses the sorted tab order (what the user sees) rather than backend storage order.
  // Ref is updated after sortedSessions is computed (below).
  const sortedSessionsRef = useRef<Session[]>([])

  const selectVisualNeighbor = useCallback(
    (closedId: string) => {
      const activeId = useChatStore.getState().activeSessionIds[worktreeId]
      if (activeId !== closedId) return // Only switch if closing the active tab
      const sorted = sortedSessionsRef.current
      const idx = sorted.findIndex(s => s.id === closedId)
      if (idx === -1) return
      // Left neighbor first, then right
      const left = idx > 0 ? sorted[idx - 1] : undefined
      const right = idx < sorted.length - 1 ? sorted[idx + 1] : undefined
      const nextId = left?.id ?? right?.id ?? null
      if (nextId) {
        useChatStore.getState().setActiveSession(worktreeId, nextId)
      }
    },
    [worktreeId]
  )

  // CMD+W: close the active session tab, or close modal if last tab
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false)
  const [closeConfirmMode, setCloseConfirmMode] = useState<
    'worktree' | 'session'
  >('session')
  const pendingCloseAction = useRef<(() => void) | null>(null)

  const executeCloseAction = useCallback(() => {
    pendingCloseAction.current?.()
    pendingCloseAction.current = null
    setCloseConfirmOpen(false)
  }, [])

  const removeSessionTab = useCallback(
    (session: Session) => {
      const activeSessions = sessions.filter(s => !s.archived_at)
      const sessionIsEmpty = !session.message_count
      // Confirm any non-empty session when preference is on (default). Only
      // confirming the last tab allowed held/cascade closes to wipe chats
      // without a prompt (issue #56). Empty sessions close immediately.
      const needsConfirm =
        preferences?.confirm_session_close !== false && !sessionIsEmpty

      const action = () => {
        if (activeSessions.length > 1) {
          selectVisualNeighbor(session.id)
        }
        // The mutation navigates after success when this was the last session.
        handleDeleteSession(session.id)
      }

      if (needsConfirm) {
        setCloseConfirmMode('session')
        pendingCloseAction.current = action
        setCloseConfirmOpen(true)
      } else {
        action()
      }
    },
    [
      sessions,
      handleDeleteSession,
      preferences?.confirm_session_close,
      selectVisualNeighbor,
    ]
  )

  const handleTabAuxClick = useCallback(
    (e: MouseEvent<HTMLDivElement>, session: Session) => {
      if (e.button !== 1) return
      e.preventDefault()
      e.stopPropagation()
      removeSessionTab(session)
    },
    [removeSessionTab]
  )

  useEffect(() => {
    if (!isOpen) return
    const handler = (e: Event) => {
      e.stopImmediatePropagation()
      const activeSessions = sessions.filter(s => !s.archived_at)
      if (activeSessions.length === 0) {
        setCloseConfirmMode('worktree')
        pendingCloseAction.current = () => {
          onRequestCloseWorktree()
          onClose()
        }
        setCloseConfirmOpen(true)
        return
      }
      const action = () => {
        if (activeSessions.length <= 1) {
          if (currentSessionId) {
            handleDeleteSession(currentSessionId)
          }
        } else if (currentSessionId) {
          selectVisualNeighbor(currentSessionId)
          handleDeleteSession(currentSessionId)
        }
      }
      const currentSession = sessions.find(s => s.id === currentSessionId)
      const sessionIsEmpty = !currentSession?.message_count
      if (preferences?.confirm_session_close !== false && !sessionIsEmpty) {
        setCloseConfirmMode('session')
        pendingCloseAction.current = action
        setCloseConfirmOpen(true)
      } else {
        action()
      }
    }
    window.addEventListener('close-session-or-worktree', handler, {
      capture: true,
    })
    return () =>
      window.removeEventListener('close-session-or-worktree', handler, {
        capture: true,
      })
  }, [
    isOpen,
    sessions,
    currentSessionId,
    handleDeleteSession,
    selectVisualNeighbor,
    preferences?.confirm_session_close,
    onRequestCloseWorktree,
    onClose,
  ])

  // Listen for toggle-session-label event (CMD+S)
  useEffect(() => {
    if (!isOpen) return
    const handler = () => {
      setLabelTargetSessionId(null)
      setLabelModalOpen(true)
    }
    window.addEventListener('toggle-session-label', handler)
    return () => window.removeEventListener('toggle-session-label', handler)
  }, [isOpen])

  const handleClose = useCallback(() => {
    onClose()
  }, [onClose])

  const handleTabClick = useCallback(
    (sessionId: string) => {
      if (renamingSessionId === sessionId) return
      const { setActiveSession } = useChatStore.getState()
      setActiveSession(worktreeId, sessionId)
    },
    [renamingSessionId, worktreeId]
  )

  const handleCreateSession = useCallback(() => {
    useUIStore.getState().openNewSessionModeModal({
      worktreeId,
      worktreePath,
      origin: 'modal',
      intent: 'picker',
    })
  }, [worktreeId, worktreePath])

  // Right-click / long-press on "+": the picker with the first agent chosen.
  const handleCreateAgentSession = useCallback(() => {
    useUIStore.getState().openNewSessionModeModal({
      worktreeId,
      worktreePath,
      origin: 'modal',
      intent: 'agent',
    })
  }, [worktreeId, worktreePath])

  const handleClearContext = useCallback(() => {
    if (!currentSessionId) return
    requestClearSessionContext({
      worktreeId,
      worktreePath,
      sessionId: currentSessionId,
    })
  }, [currentSessionId, worktreeId, worktreePath])

  useEffect(() => {
    if (!isOpen) return
    window.addEventListener('clear-session-context', handleClearContext)
    return () =>
      window.removeEventListener('clear-session-context', handleClearContext)
  }, [handleClearContext, isOpen])

  const handleOpenInNativeClient = useCallback(
    (session: Session) => {
      void (async () => {
        // Prefer Jean-managed / resolved absolute path so bare names like
        // `grok` work when the CLI is not on PATH (default jean install).
        const resolvedCommand = await resolveBackendCliPath(session.backend)
        const input = buildNativeClientSessionInput(
          session,
          worktreeId,
          worktreePath,
          { resolvedCommand }
        )
        if (!input) {
          toast.error('No native resume command is available for this session')
          return
        }

        createSession.mutate(input, {
          onSuccess: nativeSession => {
            useChatStore
              .getState()
              .setSelectedBackend(nativeSession.id, input.backend)
            void reconnectNativeCliSession(nativeSession, worktreeId, {
              openModal: false,
              showToast: false,
            }).then(() => toast.success('Opened in native client'))
          },
        })
      })()
    },
    [createSession, worktreeId, worktreePath]
  )

  useEffect(() => {
    if (!isOpen) return
    const handler = (e: Event) => {
      e.stopImmediatePropagation()
      const intent =
        (e as CustomEvent<{ intent?: NewSessionModeIntent }>).detail?.intent ??
        'picker'
      useUIStore.getState().openNewSessionModeModal({
        worktreeId,
        worktreePath,
        origin: 'modal',
        intent,
      })
    }
    window.addEventListener('create-new-session', handler, { capture: true })
    return () =>
      window.removeEventListener('create-new-session', handler, {
        capture: true,
      })
  }, [isOpen, worktreeId, worktreePath])

  // Keep Code Review first, then show the most recently updated sessions.
  const sortedCards = useMemo(() => {
    return sortSessionCardsForTabs(cards)
  }, [cards])

  const sortedSessions = useMemo(
    () => sortedCards.map(c => c.session),
    [sortedCards]
  )
  const currentCard = sortedCards.find(c => c.session.id === currentSessionId)

  // Keep ref in sync for selectVisualNeighbor (declared above sortedSessions)
  useEffect(() => {
    sortedSessionsRef.current = sortedSessions
  }, [sortedSessions])

  // Off-screen waiting tab indicators
  const { hasLeft: hasWaitingLeft, hasRight: hasWaitingRight } =
    useOffScreenWaiting(sortedCards, modalTabScrollRef)

  const scrollToFirstWaiting = useCallback(
    (direction: 'left' | 'right') => {
      const viewport = modalTabScrollRef.current
      if (!viewport) return
      const { scrollLeft, clientWidth } = viewport
      for (const card of sortedCards) {
        if (!isActionableWaitingStatus(card.status)) continue
        const el = viewport.querySelector(
          `[data-session-id="${card.session.id}"]`
        ) as HTMLElement | null
        if (!el) continue
        const isLeft = el.offsetLeft + el.offsetWidth <= scrollLeft
        const isRight = el.offsetLeft >= scrollLeft + clientWidth
        if (
          (direction === 'left' && isLeft) ||
          (direction === 'right' && isRight)
        ) {
          el.scrollIntoView({
            behavior: 'smooth',
            block: 'nearest',
            inline: 'nearest',
          })
          handleTabClick(card.session.id)
          return
        }
      }
    },
    [sortedCards, handleTabClick]
  )

  // Listen for switch-session events from the global keybinding system (OPT+CMD+LEFT/RIGHT)
  useEffect(() => {
    if (!isOpen || sortedSessions.length <= 1) return

    const handleSwitchSession = (e: Event) => {
      const detail = (e as CustomEvent).detail
      let newIndex: number

      if (detail?.index !== undefined) {
        // CMD+1–9: switch by index directly
        if (detail.index >= sortedSessions.length) return
        newIndex = detail.index
      } else {
        const direction = detail?.direction as 'next' | 'previous'
        if (!direction) return
        const currentIndex = sortedSessions.findIndex(
          s => s.id === currentSessionId
        )
        if (currentIndex === -1) return
        newIndex =
          direction === 'next'
            ? (currentIndex + 1) % sortedSessions.length
            : (currentIndex - 1 + sortedSessions.length) % sortedSessions.length
      }

      const target = sortedSessions[newIndex]
      if (!target) return
      const { setActiveSession } = useChatStore.getState()
      setActiveSession(worktreeId, target.id)
    }

    window.addEventListener('switch-session', handleSwitchSession)
    return () =>
      window.removeEventListener('switch-session', handleSwitchSession)
  }, [isOpen, sortedSessions, currentSessionId, worktreeId])

  const handlePull = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation()
      await performGitPull({
        worktreeId,
        worktreePath,
        baseBranch: worktree?.base_branch ?? defaultBranch,
        projectId: project?.id,
        remote: worktree?.base_remote,
      })
    },
    [
      worktreeId,
      worktreePath,
      worktree?.base_branch,
      worktree?.base_remote,
      defaultBranch,
      project?.id,
    ]
  )

  const pickRemoteOrRun = useRemotePicker(worktreePath)

  const handlePush = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()

      const runPush = async (remote?: string) => {
        const opToast = dismissibleToast.loading('Pushing changes...')
        try {
          const result = await gitPush(
            worktreePath,
            worktree?.pr_number,
            remote
          )
          triggerImmediateGitPoll()
          if (project) fetchWorktreesStatus(project.id)
          if (result.permissionDenied) {
            opToast.error('Push failed', {
              duration: Infinity,
              description:
                result.output.trim() || 'The remote rejected the push.',
            })
          } else if (result.fellBack) {
            opToast.warning(
              'Could not push to PR branch, pushed to new branch instead'
            )
          } else {
            opToast.success('Changes pushed')
          }
        } catch (error) {
          opToast.error(`Push failed: ${error}`)
        }
      }

      if (pushNeedsRemotePicker(worktree?.pr_number)) {
        pickRemoteOrRun(runPush)
      } else {
        runPush()
      }
    },
    [pickRemoteOrRun, worktree, worktreePath, project]
  )

  const gitSyncButton = preferences?.git_sync_button ?? false

  const handleSync = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()

      const runSync = async (remote?: string) => {
        await performGitSync({
          needsPull: behindCount > 0,
          needsPush: unpushedCount > 0,
          pull: {
            worktreeId,
            worktreePath,
            baseBranch: worktree?.base_branch ?? defaultBranch,
            projectId: project?.id,
            remote: worktree?.base_remote,
          },
          prNumber: worktree?.pr_number,
          pushRemote: remote,
        })
      }

      if (unpushedCount > 0 && pushNeedsRemotePicker(worktree?.pr_number)) {
        pickRemoteOrRun(runSync)
      } else {
        void runSync()
      }
    },
    [
      behindCount,
      unpushedCount,
      worktreeId,
      worktreePath,
      worktree?.base_branch,
      worktree?.base_remote,
      worktree?.pr_number,
      defaultBranch,
      project?.id,
      pickRemoteOrRun,
    ]
  )

  const handleUncommittedDiffClick = useCallback(() => {
    window.dispatchEvent(
      new CustomEvent('open-git-diff', { detail: { type: 'uncommitted' } })
    )
  }, [])

  const handleBranchDiffClick = useCallback(() => {
    window.dispatchEvent(
      new CustomEvent('open-git-diff', { detail: { type: 'branch' } })
    )
  }, [])

  const handleRun = useCallback(() => {
    const first = runScripts[0]
    if (!first) {
      notify('No run script configured in splitkick.json', undefined, {
        type: 'error',
      })
      return
    }
    useTerminalStore.getState().startRun(worktreeId, first)
    useTerminalStore.getState().setModalTerminalOpen(worktreeId, true)
  }, [worktreeId, runScripts])

  const handleRunCommand = useCallback(
    (cmd: string) => {
      useTerminalStore.getState().startRun(worktreeId, cmd)
      useTerminalStore.getState().setModalTerminalOpen(worktreeId, true)
    },
    [worktreeId]
  )

  const handlePackageScript = useCallback(
    (script: PackageScript) => {
      useTerminalStore
        .getState()
        .addTerminal(worktreeId, script.command, script.name, {
          commandArgs: script.args,
        })
      useTerminalStore.getState().setModalTerminalOpen(worktreeId, true)
    },
    [worktreeId]
  )

  // Escape does not close the session.
  //
  // It used to, and it cost work: Escape is the reflex for dismissing a
  // popover, a menu or an autocomplete, and every miss threw the whole session
  // back to the project page mid-sentence. The guard list it needed - plan
  // dialog, diff modal, context viewer, close dialog, any portal, the terminal
  // - shows how many things Escape already means inside a session.
  //
  // Closing is `close_session_or_worktree` (Cmd/Ctrl+W by default, and
  // rebindable in Settings), the tab close button, and the back arrow.

  if (!isOpen || !worktreeId) return null

  // Header pieces. Desktop shows them in the window toolbar (ToolbarContent
  // below); a phone, which has no toolbar, in the modal's own header.
  const sessionChips = (
    <>
      {!zenMode && <SessionRoleChip session={currentSession} />}
      {!zenMode && stackedBaseBranch && (
        <span className="inline-flex shrink min-w-0 items-center gap-1 rounded border border-border/50 px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
          <GitBranchPlus className="h-2.5 w-2.5" />
          <span className="max-w-16 sm:max-w-40 truncate">
            {stackedBaseBranch}
          </span>
          {stackedOnPR && (
            <>
              <span className="text-border">·</span>
              <GitPullRequestArrow className="h-2.5 w-2.5" />#
              {stackedOnPR.number}
            </>
          )}
        </span>
      )}
      {!zenMode && !isPlain && (
        <GitStatusBadges
          behindCount={behindCount}
          unpushedCount={unpushedCount}
          diffAdded={isMobile ? 0 : uncommittedAdded}
          diffRemoved={isMobile ? 0 : uncommittedRemoved}
          branchDiffAdded={isBase || isMobile ? 0 : branchDiffAdded}
          branchDiffRemoved={isBase || isMobile ? 0 : branchDiffRemoved}
          syncMode={gitSyncButton}
          onPull={handlePull}
          onPush={handlePush}
          onSync={handleSync}
          onDiffClick={handleUncommittedDiffClick}
          onBranchDiffClick={handleBranchDiffClick}
        />
      )}
      {!zenMode && project && !isPlain && (
        <div className="hidden items-center gap-2 md:flex">
          <NewIssuesBadge projectPath={project.path} projectId={project.id} />
          <OpenPRsBadge projectPath={project.path} projectId={project.id} />
          <FailedRunsBadge projectPath={project.path} />
        </div>
      )}
      {!zenMode && worktree && project && (
        <WorktreeDropdownMenu
          worktree={worktree}
          projectId={project.id}
          projectPath={project.path}
          uncommittedAdded={uncommittedAdded}
          uncommittedRemoved={uncommittedRemoved}
          branchDiffAdded={isBase ? 0 : branchDiffAdded}
          branchDiffRemoved={isBase ? 0 : branchDiffRemoved}
          onUncommittedDiffClick={handleUncommittedDiffClick}
          onBranchDiffClick={handleBranchDiffClick}
        />
      )}
    </>
  )
  const sessionDesktopActions = (
    <>
      <OpenInButton worktreePath={worktreePath} branch={worktree?.branch} />
      <ScriptsButton
        projectId={worktree?.project_id}
        worktreePath={worktreePath}
        onRun={handlePackageScript}
      />
      {currentSessionId && (
        <DevToolsDropdown
          sessionId={currentSessionId}
          worktreeId={worktreeId}
          worktreePath={worktreePath}
          session={currentSession}
        />
      )}
      <SessionTodoToggle session={currentSession} worktreeId={worktreeId} />
      <SessionGraphToggle session={currentSession} />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            aria-label="Toggle terminal"
            onClick={() => {
              useTerminalStore.getState().toggleModalTerminal(worktreeId)
            }}
          >
            <Terminal className="h-3 w-3" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          Terminal{' '}
          <kbd className="ml-1 text-[0.625rem] opacity-60">
            {terminalShortcut}
          </kbd>
        </TooltipContent>
      </Tooltip>
      {isNativeApp() && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              aria-label="Toggle browser"
              onClick={() => {
                useBrowserStore.getState().toggleModal(worktreeId)
              }}
            >
              <Globe className="h-3 w-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Browser</TooltipContent>
        </Tooltip>
      )}
      {runScripts.length === 1 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              aria-label="Run"
              onClick={handleRun}
            >
              <Play
                className={`h-3 w-3 ${hasFailedTerminal ? 'text-red-500' : hasRunningTerminal ? 'text-brand animate-icon-glow' : ''}`}
              />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {hasFailedTerminal
              ? 'Crashed'
              : hasRunningTerminal
                ? 'Running'
                : 'Run'}{' '}
            <kbd className="ml-1 text-[0.625rem] opacity-60">{runShortcut}</kbd>
          </TooltipContent>
        </Tooltip>
      )}
      {runScripts.length > 1 && (
        <div className="flex items-center">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 rounded-r-none px-2 text-xs"
                aria-label="Run first command"
                onClick={handleRun}
              >
                <Play
                  className={`h-3 w-3 ${hasFailedTerminal ? 'text-red-500' : hasRunningTerminal ? 'text-brand animate-icon-glow' : ''}`}
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {hasFailedTerminal
                ? 'Crashed'
                : hasRunningTerminal
                  ? 'Running'
                  : 'Run first command'}{' '}
              <kbd className="ml-1 text-[0.625rem] opacity-60">
                {runShortcut}
              </kbd>
            </TooltipContent>
          </Tooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 rounded-l-none border-l border-border/50 px-1 text-xs"
                aria-label="Choose run command"
              >
                <ChevronDown className="h-3 w-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {runScripts.map(cmd => (
                <DropdownMenuItem
                  key={cmd}
                  onSelect={() => handleRunCommand(cmd)}
                  className="font-mono text-xs"
                >
                  {cmd}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </>
  )
  const sessionTitle = isBase ? 'Base Session' : (worktree?.name ?? 'Worktree')

  return (
    <>
      <div
        key={worktreeId}
        ref={setSwipeContainerRef}
        className={cn(
          // pointer-events-auto: on a phone the project layer can be
          // click-through (a session opened straight from a tab), and the
          // session must still take its own touches.
          'pointer-events-auto absolute inset-0 z-10 flex min-w-0 overflow-hidden bg-background',
          // The phone header needs the gap; on desktop the window toolbar sits
          // right above, and the gap would push the tabs off-centre.
          !hasToolbar && 'pt-[3px]',
          !isMobile && 'pb-2',
          // A session pushes onto the phone layout's stack.
          isMobile &&
            'motion-safe:animate-in motion-safe:slide-in-from-right motion-safe:duration-300 motion-safe:ease-out',
          hasBottomDock ? 'flex-col' : 'flex-row'
        )}
        data-testid="session-chat-modal-swipe"
        style={
          isMobile &&
          (swipe.isSwiping ||
            swipe.translateX !== 0 ||
            swipeOpenTerminal.isSwiping ||
            swipeOpenTerminal.translateX !== 0)
            ? {
                transform: `translateX(${
                  swipeOpenTerminal.isSwiping ||
                  swipeOpenTerminal.translateX !== 0
                    ? swipeOpenTerminal.translateX
                    : swipe.translateX
                }px)`,
                transition:
                  swipeOpenTerminal.transitionStyle ||
                  swipe.transitionStyle ||
                  undefined,
                willChange:
                  swipe.isSwiping || swipeOpenTerminal.isSwiping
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
                swipe.isSwiping ? 'opacity-0' : 'opacity-100'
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
        {isModalTerminalOpen && modalTerminalDockMode === 'left' && (
          <ModalTerminalDrawer
            worktreeId={worktreeId}
            worktreePath={worktreePath}
            dockMode="left"
          />
        )}
        <ModalBrowserDrawer worktreeId={worktreeId} dockMode="left" />
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {hasToolbar && (
            <ToolbarContent
              title={sessionTitle}
              subtitle={
                project && (
                  <>
                    <button
                      type="button"
                      className="cursor-pointer hover:text-foreground"
                      onClick={handleClose}
                    >
                      {project.name}
                    </button>
                    {worktree?.branch && (
                      <span className="text-muted-foreground/70">
                        {' › '}
                        {worktree.branch}
                      </span>
                    )}
                  </>
                )
              }
              chips={sessionChips}
              actions={
                <>
                  {sessionDesktopActions}
                  <ModalCloseButton onClick={handleClose} />
                </>
              }
              search={<ToolbarPaletteSearch />}
            />
          )}
          {!zenMode && !hasToolbar && (
            <div className="shrink-0 border-b sm:text-left">
              <div
                className={cn(
                  'flex items-center justify-between gap-2 px-4 py-2',
                  MODAL_TERMINAL_PRIMARY_ROW_CLASS
                )}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {isMobile && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="-ml-3 size-11 shrink-0 text-muted-foreground"
                      aria-label="Back"
                      data-testid="session-modal-back"
                      onClick={handleClose}
                    >
                      <ChevronLeft className="size-5" />
                    </Button>
                  )}
                  <h2 className="text-sm font-medium min-w-0 flex-1 truncate">
                    {/* A phone has no title bar, which used to name the
                        project; name it here, above the worktree. */}
                    {project && isMobile && (
                      <span
                        className="block truncate text-[11px] font-normal leading-tight text-muted-foreground"
                        data-testid="session-modal-project-name"
                      >
                        {project.name}
                      </span>
                    )}
                    {project && !isMobile && (
                      <span className="text-muted-foreground font-normal">
                        <button
                          type="button"
                          className="hover:text-foreground transition-colors cursor-pointer text-foreground text-lg font-semibold"
                          onClick={handleClose}
                        >
                          {project.name}
                        </button>
                        <span className="mx-1.5 text-muted-foreground/50">
                          ›
                        </span>
                      </span>
                    )}
                    {isBase ? 'Base Session' : (worktree?.name ?? 'Worktree')}
                  </h2>
                  {sessionChips}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {/* The phone title bar is only a title, so the side
                      panel (Files tab first, #98) opens from the session. */}
                  {isMobile && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-11 text-muted-foreground"
                      aria-label="Show file browser"
                      data-testid="session-modal-file-browser"
                      onClick={() =>
                        useUIStore.getState().openContextPanel('files')
                      }
                    >
                      <FolderTree className="size-4" />
                    </Button>
                  )}
                  {isMobile && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-11 text-muted-foreground"
                          aria-label={
                            zenMode ? 'Exit zen mode' : 'Enter zen mode'
                          }
                          aria-pressed={zenMode}
                          data-testid="toggle-zen-mode"
                          onClick={toggleZenMode}
                        >
                          {zenMode ? (
                            <Minimize2 className="size-4" />
                          ) : (
                            <Maximize2 className="size-4" />
                          )}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>
                        {zenMode ? 'Exit zen mode' : 'Zen mode'}{' '}
                        <kbd className="ml-1 text-[0.625rem] opacity-60">
                          {formatShortcutDisplay(
                            preferences?.keybindings?.toggle_zen_mode ??
                              DEFAULT_KEYBINDINGS.toggle_zen_mode
                          )}
                        </kbd>
                      </TooltipContent>
                    </Tooltip>
                  )}
                  {/* A phone has no right-click: the session menu opens
                      from here. */}
                  {isMobile && currentCard && (
                    <SessionActionsMenuButton
                      card={currentCard}
                      worktreeId={worktreeId}
                      projectId={worktree?.project_id}
                      onRename={handleStartRename}
                      onManageLabels={sessionId => {
                        setLabelTargetSessionId(sessionId)
                        setLabelModalOpen(true)
                      }}
                      onArchive={handleArchiveSession}
                      onDelete={handleDeleteSession}
                    />
                  )}
                  {!zenMode && (
                    <>
                      {/* Desktop: inline action buttons */}
                      <div className="hidden md:flex items-center gap-1">
                        {sessionDesktopActions}
                      </div>
                      {!isMobile && <ModalCloseButton onClick={handleClose} />}
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Session tabs — hidden in zen mode for an immersive chat surface */}
          {!zenMode && sessions.length > 0 && (
            <div
              className={cn(
                'relative flex shrink-0 items-center gap-1 border-b px-2',
                MODAL_TERMINAL_SECONDARY_ROW_CLASS
              )}
            >
              {hasWaitingLeft && (
                <button
                  type="button"
                  onClick={() => scrollToFirstWaiting('left')}
                  className="absolute left-0 top-0 bottom-0 w-1 bg-yellow-500 animate-blink rounded-r z-10 cursor-pointer"
                  aria-label="Scroll to waiting session"
                />
              )}
              {hasWaitingRight && (
                <button
                  type="button"
                  onClick={() => scrollToFirstWaiting('right')}
                  className="absolute right-0 top-0 bottom-0 w-1 bg-yellow-500 animate-blink rounded-l z-10 cursor-pointer"
                  aria-label="Scroll to waiting session"
                />
              )}
              <ScrollArea
                className="min-w-0 flex-1 sm:flex-initial"
                viewportClassName="overflow-x-auto overflow-y-hidden overscroll-x-contain overscroll-y-none touch-pan-x scrollbar-hide [-webkit-overflow-scrolling:touch]"
                viewportRef={modalTabScrollRef}
              >
                {/* Safari-style tabs: rounded, no dividers. The selected tab
                    gets the sidebar's selection fill (sidebar-row-styles.ts). */}
                <div className="flex min-w-max items-center gap-1">
                  {sortedCards.map((card, idx) => {
                    const session = card.session
                    const isActive = session.id === currentSessionId
                    const status = card.status
                    const config = statusConfig[status]
                    const sessionLabel = card.label
                    return (
                      <ContextMenu key={session.id}>
                        {/* Disabled while renaming: a right-click in the input
                            gets the text menu, not the session menu. */}
                        <ContextMenuTrigger
                          asChild
                          disabled={renamingSessionId === session.id}
                        >
                          <div
                            data-session-id={session.id}
                            // The active tab is otherwise only a colour.
                            aria-current={isActive ? 'true' : undefined}
                            onContextMenuCapture={closeOpenSessionContextMenus}
                            onClick={() => handleTabClick(session.id)}
                            onAuxClick={e => handleTabAuxClick(e, session)}
                            onDoubleClick={() =>
                              handleStartRename(session.id, session.name)
                            }
                            className={cn(
                              'group/tab flex h-6 w-44 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs transition-colors whitespace-nowrap cursor-pointer',
                              isActive
                                ? cn(SIDEBAR_ROW_SELECTED, 'font-medium')
                                : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
                              !isActive &&
                                !isActionableWaitingStatus(status) &&
                                isUnreadSession(session) &&
                                'font-semibold text-foreground',
                              isActionableWaitingStatus(status) &&
                                'text-yellow-700 hover:text-yellow-800 dark:text-yellow-300 dark:hover:text-yellow-200'
                            )}
                          >
                            {/* The status dot turns into the close button
                                while the pointer is on the tab (desktop). */}
                            <span className="relative flex size-3.5 shrink-0 items-center justify-center">
                              <StatusIndicator
                                status={config.indicatorStatus}
                                variant={config.indicatorVariant}
                                shape={config.indicatorShape}
                                label={config.label}
                                className={cn(
                                  'h-1.5 w-1.5',
                                  renamingSessionId !== session.id &&
                                    'md:group-hover/tab:hidden'
                                )}
                              />
                              {renamingSessionId !== session.id && (
                                <button
                                  type="button"
                                  aria-label="Remove session"
                                  data-testid="session-tab-close"
                                  onClick={e => {
                                    e.stopPropagation()
                                    removeSessionTab(session)
                                  }}
                                  className="absolute inset-0 hidden items-center justify-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground md:group-hover/tab:flex"
                                >
                                  <X className="size-3" />
                                </button>
                              )}
                            </span>
                            {status === 'paused' && (
                              <Pause className="h-3 w-3 shrink-0 text-muted-foreground" />
                            )}
                            {draftSessionIds.has(session.id) && <DraftGlyph />}
                            {renamingSessionId === session.id ? (
                              <input
                                ref={renameInputRef}
                                type="text"
                                value={renameValue}
                                onChange={e => setRenameValue(e.target.value)}
                                onBlur={e => handleRenameBlur(e, session.name)}
                                onKeyDown={e =>
                                  handleRenameKeyDown(e, session.name)
                                }
                                onPointerDown={e => e.stopPropagation()}
                                onClick={e => e.stopPropagation()}
                                aria-label="Rename session"
                                className="w-full min-w-0 bg-transparent text-base outline-none md:text-xs"
                              />
                            ) : (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="min-w-0 flex-1 truncate text-left">
                                    {session.name}
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">
                                  {session.name}
                                </TooltipContent>
                              </Tooltip>
                            )}
                            {renamingSessionId !== session.id && (
                              <>
                                <AgentBadge
                                  sessionId={session.id}
                                  sessionName={session.name}
                                />
                                <RoleBadge
                                  roleId={session.role_id}
                                  sessionName={session.name}
                                />
                              </>
                            )}
                            <SessionNetworkGlyph
                              sessionId={session.id}
                              startedBySessionId={session.started_by_session_id}
                            />
                            <ScheduleGlyph card={card} />
                            {session.todo_at && <TodoGlyph />}
                            {renamingSessionId !== session.id &&
                              sessionLabel && (
                                <span
                                  className="shrink-0 max-w-20 truncate rounded px-1 py-px text-[9px] font-medium uppercase tracking-wide"
                                  style={{
                                    backgroundColor: sessionLabel.color,
                                    color: getLabelTextColor(
                                      sessionLabel.color
                                    ),
                                  }}
                                >
                                  {sessionLabel.name}
                                </span>
                              )}
                            {/* ⌘1–⌘9 only while the key is held, as in macOS. */}
                            {idx < 9 && showTabShortcuts && (
                              <kbd className="shrink-0 text-[10px] font-normal leading-none text-muted-foreground/70">
                                ⌘{idx + 1}
                              </kbd>
                            )}
                            {/* Touch screens have no hover: keep a visible
                                close button there. */}
                            {renamingSessionId !== session.id && (
                              <DismissButton
                                tooltip={'Remove session'}
                                onClick={e => {
                                  e.stopPropagation()
                                  removeSessionTab(session)
                                }}
                                className="ml-0.5 opacity-60 hover:!opacity-100 md:hidden"
                                size="xs"
                              />
                            )}
                          </div>
                        </ContextMenuTrigger>
                        <SessionContextMenuItems
                          card={card}
                          worktreeId={worktreeId}
                          projectId={worktree?.project_id}
                          onRename={handleStartRename}
                          onManageLabels={sessionId => {
                            setLabelTargetSessionId(sessionId)
                            setLabelModalOpen(true)
                          }}
                          onArchive={handleArchiveSession}
                          onDelete={handleDeleteSession}
                          onOpenInNativeClient={handleOpenInNativeClient}
                          openInNativeClientDisabled={createSession.isPending}
                        />
                      </ContextMenu>
                    )
                  })}
                </div>
                <ScrollBar orientation="horizontal" className="h-1" />
              </ScrollArea>
              <ContextMenu>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <ContextMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 w-6 p-0 shrink-0"
                        // Icon-only: the tooltip is not an accessible name.
                        aria-label="New session"
                        onClick={handleCreateSession}
                      >
                        <Plus className="h-3 w-3" />
                      </Button>
                    </ContextMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent>New session</TooltipContent>
                </Tooltip>
                <NewSessionButtonMenuContent
                  onNewAgentSession={handleCreateAgentSession}
                />
              </ContextMenu>
            </div>
          )}

          <div className="relative min-h-0 flex-1 overflow-hidden">
            {currentSessionId ? (
              <div className="absolute inset-0 z-20 min-h-0 min-w-0">
                {/* The canvas clears the store's active worktree, so relative
                    links and images resolve against this modal's worktree. */}
                <LocalPathRootContext.Provider value={worktreePath || null}>
                  <ChatWindow
                    key={currentSessionId}
                    isModal
                    worktreeId={worktreeId}
                    worktreePath={worktreePath}
                  />
                </LocalPathRootContext.Provider>
              </div>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                {sessionsData ? (
                  <p className="text-sm text-muted-foreground">
                    No sessions yet. Create one to start chatting.
                  </p>
                ) : (
                  <LoadingState
                    key={worktreeId}
                    subject="sessions"
                    error={sessionsError}
                    onRetry={() =>
                      retryQuery(
                        queryClient,
                        chatQueryKeys.sessions(worktreeId)
                      )
                    }
                  />
                )}
                {sessionsData && (
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleCreateSession}
                      >
                        <Plus className="mr-2 h-3.5 w-3.5" />
                        New session
                      </Button>
                    </ContextMenuTrigger>
                    <NewSessionButtonMenuContent
                      onNewAgentSession={handleCreateAgentSession}
                    />
                  </ContextMenu>
                )}
              </div>
            )}
          </div>
        </div>

        {isModalTerminalOpen && modalTerminalDockMode === 'right' && (
          <ModalTerminalDrawer
            worktreeId={worktreeId}
            worktreePath={worktreePath}
            dockMode="right"
          />
        )}
        <ModalBrowserDrawer worktreeId={worktreeId} dockMode="right" />
        {isModalTerminalOpen && modalTerminalDockMode === 'bottom' && (
          <ModalTerminalDrawer
            worktreeId={worktreeId}
            worktreePath={worktreePath}
            dockMode="bottom"
          />
        )}
        {/* Browser bottom drawer sits at outer-flex bottom row alongside
            terminal-bottom; outer flex flips to flex-col when either is
            docked at bottom (see hasBottomDock). */}
        <ModalBrowserDrawer worktreeId={worktreeId} dockMode="bottom" />
        {modalTerminalDockMode === 'floating' && (
          <ModalTerminalDrawer
            worktreeId={worktreeId}
            worktreePath={worktreePath}
            dockMode="floating"
          />
        )}
        <ModalBrowserDrawer worktreeId={worktreeId} dockMode="floating" />
      </div>
      <LabelModal
        isOpen={labelModalOpen}
        onClose={() => {
          setLabelModalOpen(false)
          setLabelTargetSessionId(null)
        }}
        sessionId={labelSessionId}
        currentLabel={currentLabel}
      />

      <CloseWorktreeDialog
        open={closeConfirmOpen}
        onOpenChange={setCloseConfirmOpen}
        onConfirm={executeCloseAction}
        branchName={worktree?.branch}
        mode={closeConfirmMode}
      />
    </>
  )
}
