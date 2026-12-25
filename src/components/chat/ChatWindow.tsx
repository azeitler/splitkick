import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  lazy,
  Suspense,
  type ComponentProps,
} from 'react'
import { useConfirmKeyboard } from '@/components/ui/confirm-dialog'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { formatShortcutDisplay, DEFAULT_KEYBINDINGS } from '@/types/keybindings'
import { ScrollArea } from '@/components/ui/scroll-area'
import { LoadingState } from '@/components/chat/LoadingState'
import { retryQuery } from '@/components/chat/loading-state'
import { useFileReferenceEvidence } from '@/lib/file-reference'
import { ChatSearchBar } from './ChatSearchBar'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog'
import { ErrorBoundary } from '@/components/ui/ErrorBoundary'
import { invoke } from '@/lib/transport'
import { isRunAwaitingAnswer } from './claude-dialog-events'
import { hydrateRunningSnapshot } from '@/lib/hydrate-running-snapshot'
import { GitBranch, GitMerge, Layers, Loader2 } from 'lucide-react'
import {
  useSession,
  useSessions,
  useSendMessage,
  useSetSessionModel,
  useSetSessionThinkingLevel,
  useSetSessionEffortLevel,
  useSetSessionBackend,
  useSetSessionProvider,
  useCreateSession,
  useLoadOlderMessages,
  markPlanApproved as markPlanApprovedService,
  chatQueryKeys,
  reconnectNativeCliSession,
  canReconnectSession,
  persistEnqueue,
} from '@/services/chat'
import { discardPrompt, type OutboxEntry } from '@/lib/prompt-outbox'
import {
  useWorktree,
  useProjects,
  useRunScripts,
  usePackageScripts,
  type PackageScript,
} from '@/services/projects'
import { useProjectsStore } from '@/store/projects-store'
import { isPlainProject, type Worktree } from '@/types/projects'
import {
  useLoadedIssueContexts,
  useLoadedPRContexts,
  useLoadedSecurityContexts,
  useLoadedAdvisoryContexts,
  useAttachedSavedContexts,
} from '@/services/github'
import { useLoadedLinearIssueContexts } from '@/services/linear'
import { useLoadedSentryContexts } from '@/services/sentry'
import { useChatStore, DEFAULT_THINKING_LEVEL } from '@/store/chat-store'
import { usePreferences, usePatchPreferences } from '@/services/preferences'
import { getLabelTextColor } from '@/lib/label-colors'
import { formatLastActive, toMilliseconds } from '@/lib/relative-time'
import { getSessionActivityTimestamp } from '@/components/projects/worktree-sort-utils'
import {
  DEFAULT_PARALLEL_EXECUTION_PROMPT,
  PREDEFINED_CLI_PROFILES,
  resolveMagicPromptBackend,
  resolveMagicPromptProvider,
  type CliBackend,
} from '@/types/preferences'
import type {
  ChatMessage,
  ToolCall,
  ThinkingLevel,
  EffortLevel,
  ContentBlock,
  PendingImage,
  PendingTextFile,
  PendingSkill,
  CodexCommandApprovalRequest,
  CodexPermissionRequest,
  OpenCodePermissionRequest,
  CodexUserInputRequest,
  CodexMcpElicitationRequest,
  CodexDynamicToolCallRequest,
  PermissionDenial,
  PendingFile,
  Question,
  QuestionAnswer,
  FollowUp,
} from '@/types/chat'
import {
  findCodexUserInputRequest,
  getCodexUserInputRequestId,
  isAskUserQuestion,
  isPlanToolCall,
  normalizeCodexQuestions,
} from '@/types/chat'
import { getFilename, normalizePath } from '@/lib/path-utils'
import { registerChatComposer } from '@/lib/chat-composer-metrics'
import { cn } from '@/lib/utils'
import { PermissionApproval } from './PermissionApproval'
import { AskUserQuestion } from './AskUserQuestion'
import { CodexCommandApprovalRequestCard } from './CodexCommandApprovalRequest'
import { resolveCodexYoloDecision } from './codex-command-approval-utils'
import { CodexPermissionsRequest } from './CodexPermissionsRequest'
import { OpenCodePermissionsRequest } from './OpenCodePermissionsRequest'
import { CodexMcpElicitationRequest as CodexMcpElicitationRequestCard } from './CodexMcpElicitationRequest'
import { CodexDynamicToolCallRequest as CodexDynamicToolCallRequestCard } from './CodexDynamicToolCallRequest'
import { SetupScriptOutput } from './SetupScriptOutput'
import { requestDebugSession } from '@/lib/debug-session'
import { isFirstWorktreeSession } from './setup-script-visibility'
import { TodoWidget } from './TodoWidget'
import { AgentWidget } from './AgentWidget'
import { normalizeTodosForDisplay } from './tool-call-utils'
import { ImagePreview } from './ImagePreview'
import { TextFilePreview } from './TextFilePreview'
import { SkillBadge } from './SkillBadge'
import { FilePreview } from './FilePreview'
import { ChatInput } from './ChatInput'
import { SessionDebugPanel } from './SessionDebugPanel'
import { ChatToolbar } from './ChatToolbar'
import { SendCancelButton } from './toolbar/SendCancelButton'
import { useComposerSchedule } from './useComposerSchedule'
import { FollowUpsButton } from './toolbar/FollowUpsButton'
import { ArtifactsButton } from './toolbar/ArtifactsButton'
import { ReviewResultsPanel } from './ReviewResultsPanel'
import { ReviewMethodModal } from './ReviewMethodModal'
import { QueuedPromptsPanel } from './QueuedPromptsPanel'
import { MissingMessagesNotice } from './MissingMessagesNotice'
import { UnsentPrompts } from './UnsentPrompts'
import { useMissingMessages } from './hooks/useMissingMessages'
import { FollowUpsPanel } from './FollowUpsPanel'
import { useFollowUpsPlacement } from './follow-ups-placement'
import { ADD_FOLLOW_UP_EVENT } from './message-thread-context-menu'
import { useFollowUpActions } from './hooks/useFollowUpActions'
import { useQueuedPromptActions } from './hooks/useQueuedPromptActions'
import { FloatingButtons } from './FloatingButtons'
import { PlanDialog } from './PlanDialog'
import type { ApprovalModelOverride } from './ApprovalModelSubmenu'
import { resolveApprovalLabel } from './approval-label-utils'
import { StreamingMessage } from './StreamingMessage'
import { CompactStreamingTicker } from './CompactStreamingTicker'
import { CompactMessageList } from './CompactMessageList'
import {
  DEFAULT_VISIBLE_PROMPTS,
  getRecentPromptsWindow,
  REVEAL_PROMPT_BATCH,
  remapIndexForWindow,
} from './compact-history-window'
import { CodexGoalBanner } from './CodexGoalBanner'
import { CurrentSessionContext } from './CurrentSessionContext'
import { SessionOriginBanner } from './SessionOriginBanner'
import { ScheduledBanner } from './ScheduledBanner'
import { StreamingStatusBar } from './StreamingStatusBar'
import { ChatErrorFallback } from './ChatErrorFallback'
import { logger } from '@/lib/logger'
import { saveCrashState } from '@/lib/recovery'
import { resolveSelectedModelForBackend } from '@/lib/session-defaults'
import {
  isBackendAutoSteerEnabled,
  isSteerCapableBackend,
} from '@/lib/backend-auto-steer'
import { ErrorBanner } from './ErrorBanner'
import { LimitHitBanner } from './LimitHitBanner'
import { RunErrorBanner } from './RunErrorBanner'
import { openBackendLoginModal } from '@/lib/cli-auth'
import { claudeAccountLabel } from '@/lib/claude-accounts'
import {
  VirtualizedMessageList,
  type VirtualizedMessageListHandle,
} from './VirtualizedMessageList'
import { RecentContexts } from './RecentContexts'
import {
  buildPromptAttachmentMetadata,
  encodePromptAttachmentMetadata,
  stripAllMarkers,
} from './message-content-utils'
import { useUIStore } from '@/store/ui-store'
import { buildMcpConfigJson } from '@/services/mcp'
import type { McpServerInfo } from '@/types/chat'
import { useGitStatus } from '@/services/git-status'
import { useRemotePicker } from '@/hooks/useRemotePicker'
import {
  getModelImpliedBackend,
  supportsAdaptiveThinking,
} from '@/lib/model-utils'
import { copyToClipboard, copyHtmlToClipboard } from '@/lib/clipboard'
import { useClaudeCliStatus } from '@/services/claude-cli'
import {
  getCatalogModelReasoning,
  useModelCatalog,
} from '@/services/model-catalog'
import { useAvailablePiModels } from '@/services/pi-cli'
import { usePrStatus, usePrStatusEvents } from '@/services/pr-status'
import type { PrDisplayStatus, CheckStatus } from '@/types/pr-status'
import type { QueuedMessage, Session, WorktreeSessions } from '@/types/chat'
import type { DiffRequest } from '@/types/git-diff'
import {
  getEffectiveSessionWaiting,
  isDedicatedEmptyCodeReviewSession,
  shouldShowCodeReviewLoadingPanel,
  shouldShowReviewFullWidth,
} from './session-card-utils'

// Lazy-loaded heavy modals (code splitting)
const GitDiffModal = lazy(() =>
  import('./GitDiffModal').then(mod => ({ default: mod.GitDiffModal }))
)
const LoadContextModal = lazy(() =>
  import('../magic/LoadContextModal').then(mod => ({
    default: mod.LoadContextModal,
  }))
)
const LinkedProjectsModal = lazy(() =>
  import('../magic/LinkedProjectsModal').then(mod => ({
    default: mod.LinkedProjectsModal,
  }))
)

// The terminal surfaces pull in xterm and ghostty-web (the `terminal` chunk).
// Loaded on first use, so the first screen does not download it.
const LazyTerminalPanel = lazy(() =>
  import('./TerminalPanel').then(mod => ({ default: mod.TerminalPanel }))
)
const LazyFullScreenTerminalSurface = lazy(() =>
  import('./FullScreenTerminalSurface').then(mod => ({
    default: mod.FullScreenTerminalSurface,
  }))
)

function TerminalPanel(props: ComponentProps<typeof LazyTerminalPanel>) {
  return (
    <Suspense fallback={null}>
      <LazyTerminalPanel {...props} />
    </Suspense>
  )
}

function FullScreenTerminalSurface(
  props: ComponentProps<typeof LazyFullScreenTerminalSurface>
) {
  return (
    <Suspense fallback={null}>
      <LazyFullScreenTerminalSurface {...props} />
    </Suspense>
  )
}
import { SessionGraphToggle } from '@/components/graphs/SessionGraphToggle'
import { SessionTodoToggle } from './SessionTodoToggle'
import { ToolbarContent } from '@/components/toolbar/toolbar-slots'
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
  type ImperativePanelHandle,
} from '@/components/ui/resizable'
import { useTerminalStore } from '@/store/terminal-store'

// Extracted hooks (useStreamingEvents is now in App.tsx for global persistence)
import { useScrollManagement } from './hooks/useScrollManagement'
import { useGitOperations } from './hooks/useGitOperations'
import { useContextOperations } from './hooks/useContextOperations'
import { useMessageHandlers } from './hooks/useMessageHandlers'
import { useMagicCommands } from './hooks/useMagicCommands'
import { useDragAndDropImages } from './hooks/useDragAndDropImages'
import { usePlanDialogApproval } from './hooks/usePlanDialogApproval'
import {
  createWorktreeAndWait,
  finishPlanHandoff,
  getSourceBranch,
} from './hooks/plan-handoff'
import { useChatWindowEvents } from './hooks/useChatWindowEvents'
import { useInvestigateHandlers } from './hooks/useInvestigateHandlers'
import { useMcpServerResolution } from './hooks/useMcpServerResolution'
import { useInstalledBackends } from '@/hooks/useInstalledBackends'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSoftKeyboardOpen } from '@/hooks/useVisualViewportShell'
import { useToolbarHandlers } from './hooks/useToolbarHandlers'
import { useMessageSending } from './hooks/useMessageSending'
import { usePlanState } from './hooks/usePlanState'
import { useActiveTodosAndAgents } from './hooks/useActiveTodosAndAgents'
import { usePendingAttachments } from './hooks/usePendingAttachments'
import {
  dedupeInFlightAssistantMessage,
  withoutRenderedQuestions,
} from './in-flight-message-dedupe'
import { shouldShowPermissionApproval } from './permission-approval-utils'
import { useSessionFork } from './hooks/useSessionFork'

/** Below this age the "Last active" badge stays hidden — the session is still warm. */
const LAST_ACTIVE_MIN_AGE_MS = 60 * 60 * 1000

// PERFORMANCE: Stable empty array references to prevent infinite render loops
// When Zustand selectors return [], a new reference is created each time
// Using these constants ensures referential equality for empty states
const EMPTY_TOOL_CALLS: ToolCall[] = []
const EMPTY_CONTENT_BLOCKS: ContentBlock[] = []
const EMPTY_PENDING_IMAGES: PendingImage[] = []
const EMPTY_PENDING_TEXT_FILES: PendingTextFile[] = []
const EMPTY_PENDING_FILES: PendingFile[] = []

const EMPTY_PENDING_SKILLS: PendingSkill[] = []
const EMPTY_QUEUED_MESSAGES: QueuedMessage[] = []
const EMPTY_FOLLOW_UPS: FollowUp[] = []
const EMPTY_PERMISSION_DENIALS: PermissionDenial[] = []
const EMPTY_CODEX_PERMISSION_REQUESTS: CodexPermissionRequest[] = []
const EMPTY_OPENCODE_PERMISSION_REQUESTS: OpenCodePermissionRequest[] = []
const EMPTY_CODEX_COMMAND_APPROVAL_REQUESTS: CodexCommandApprovalRequest[] = []
const EMPTY_CODEX_USER_INPUT_REQUESTS: CodexUserInputRequest[] = []
const EMPTY_CODEX_MCP_ELICITATION_REQUESTS: CodexMcpElicitationRequest[] = []
const EMPTY_CODEX_DYNAMIC_TOOL_CALL_REQUESTS: CodexDynamicToolCallRequest[] = []

interface ChatWindowProps {
  /** When true, hides terminal panel and other elements not needed in modal */
  isModal?: boolean
  /** Override worktree ID (used in modal mode to avoid setting global state) */
  worktreeId?: string
  /** Override worktree path (used in modal mode to avoid setting global state) */
  worktreePath?: string
}

export function ChatWindow({
  isModal = false,
  worktreeId: propWorktreeId,
  worktreePath: propWorktreePath,
}: ChatWindowProps = {}) {
  const isMobile = useIsMobile()
  const zenMode = useUIStore(state => state.zenMode)
  // PERFORMANCE: Use focused selectors instead of whole-store destructuring
  // This prevents re-renders when other sessions' state changes (e.g., streaming chunks)

  // Stable values that don't change per-session
  // Use props if provided (modal mode), otherwise fall back to store
  const storeWorktreeId = useChatStore(state => state.activeWorktreeId)
  const storeWorktreePath = useChatStore(state => state.activeWorktreePath)
  const activeWorktreeId = propWorktreeId ?? storeWorktreeId
  const activeWorktreePath = propWorktreePath ?? storeWorktreePath
  // Auto-investigate flags are owned by useBackgroundInvestigation (App-level)
  // so remote/web clients still queue the prompt even when this ChatWindow mounts.

  // PERFORMANCE: Proper selector for activeSessionId - subscribes to changes
  // This triggers re-render when tabs are clicked (setActiveSession updates activeSessionIds)
  // Without this, ChatWindow wouldn't know when to re-render on tab switch
  let activeSessionId = useChatStore(state =>
    activeWorktreeId ? state.activeSessionIds[activeWorktreeId] : undefined
  )

  // PERF: Direct data subscription for isSending - triggers re-render when sendingSessionIds changes
  // (Previously used function selector which was a stable ref that never triggered re-renders)
  const isSendingForSession = useChatStore(state =>
    activeSessionId
      ? (state.sendingSessionIds[activeSessionId] ?? false)
      : false
  )
  // Timestamp when current send started (for elapsed timer)
  const sendStartedAt = useChatStore(state =>
    activeSessionId ? (state.sendStartedAt[activeSessionId] ?? null) : null
  )
  // Duration of last completed run (ms) — stored by completeSession
  const completedDurationMs = useChatStore(state =>
    activeSessionId ? (state.completedDurations[activeSessionId] ?? null) : null
  )
  // Session label for top-right badge
  const sessionLabel = useChatStore(state =>
    activeSessionId ? (state.sessionLabels[activeSessionId] ?? null) : null
  )

  // Function selectors - these return stable function references
  const isQuestionAnswered = useChatStore(state => state.isQuestionAnswered)
  const getSubmittedAnswers = useChatStore(state => state.getSubmittedAnswers)
  const areQuestionsSkipped = useChatStore(state => state.areQuestionsSkipped)
  const isFindingFixed = useChatStore(state => state.isFindingFixed)
  // DATA subscription for answered questions - triggers re-render when persisted state is restored
  // Subscribe to the size of answered questions (a stable primitive) to trigger re-renders
  // when questions are answered, without creating new Set references on every store update
  const answeredQuestionsSize = useChatStore(state =>
    activeSessionId ? (state.answeredQuestions[activeSessionId]?.size ?? 0) : 0
  )
  // Review sidebar state
  const reviewSidebarVisible = useChatStore(state => state.reviewSidebarVisible)
  // Terminal panel visibility (per-worktree)
  const terminalVisible = useTerminalStore(state => state.terminalVisible)
  const terminalPanelOpen = useTerminalStore(state =>
    activeWorktreeId
      ? (state.terminalPanelOpen[activeWorktreeId] ?? false)
      : false
  )
  const primarySurface = useUIStore(state =>
    activeSessionId
      ? (state.sessionPrimarySurface[activeSessionId] ?? 'chat')
      : 'chat'
  )
  const sessionTerminalId = useUIStore(state =>
    activeSessionId ? state.sessionTerminalIds[activeSessionId] : undefined
  )
  const { setTerminalVisible } = useTerminalStore.getState()

  // Sync terminal panel with terminalVisible state
  useEffect(() => {
    const panel = terminalPanelRef.current
    if (!panel) return

    if (terminalVisible) {
      panel.expand()
    } else {
      panel.collapse()
    }
  }, [terminalVisible])

  // Terminal panel collapse/expand handlers
  const handleTerminalCollapse = useCallback(() => {
    setTerminalVisible(false)
  }, [setTerminalVisible])

  const handleTerminalExpand = useCallback(() => {
    setTerminalVisible(true)
  }, [setTerminalVisible])

  // Review sidebar collapse/expand handlers
  const handleReviewSidebarCollapse = useCallback(() => {
    useChatStore.getState().setReviewSidebarVisible(false)
  }, [])

  const handleReviewSidebarExpand = useCallback(() => {
    useChatStore.getState().setReviewSidebarVisible(true)
  }, [])

  // Actions - get via getState() for stable references (no subscriptions needed)
  const {
    setInputDraft,
    clearInputDraft,
    setExecutionMode,
    setError,
    dismissSetupScript,
  } = useChatStore.getState()

  const queryClient = useQueryClient()

  // Load sessions to ensure we have a valid active session
  const {
    data: sessionsData,
    isLoading: isSessionsLoading,
    isFetching: isSessionsFetching,
  } = useSessions(activeWorktreeId, activeWorktreePath)

  const isFirstSession = isFirstWorktreeSession(
    activeSessionId,
    sessionsData?.sessions
  )

  const uiStateInitialized = useUIStore(state => state.uiStateInitialized)

  // Sync active session from backend if store doesn't have one
  useEffect(() => {
    // Wait for UI state to be restored from persisted storage first,
    // otherwise we'd overwrite the restored activeSessionIds with the first session
    if (!uiStateInitialized) return
    // Skip while refetching - stale cached data could overwrite a valid selection
    // (e.g., when creating a new session, the cache doesn't include it yet)
    if (!activeWorktreeId || !sessionsData || isSessionsFetching) return

    const store = useChatStore.getState()
    const currentActive = store.activeSessionIds[activeWorktreeId]
    const sessions = sessionsData.sessions
    if (!sessions) return
    const firstSession = sessions[0]

    // If no active session in store, or it doesn't exist in loaded sessions
    if (sessions.length > 0 && firstSession) {
      const sessionExists = sessions.some(s => s.id === currentActive)
      if (!currentActive || !sessionExists) {
        const targetSession = sessionsData.active_session_id ?? firstSession.id
        store.setActiveSession(activeWorktreeId, targetSession)
      }
    }
  }, [sessionsData, activeWorktreeId, isSessionsFetching, uiStateInitialized])

  // Use backend's active session if store doesn't have one yet
  if (!activeSessionId && sessionsData?.sessions?.length) {
    activeSessionId =
      sessionsData.active_session_id ?? sessionsData.sessions[0]?.id
  }

  // PERFORMANCE: Defer the session ID used for content rendering
  // This allows React to show old session content while rendering new session in background
  // The activeSessionId is used for immediate feedback (tab highlighting, sending messages)
  // The deferredSessionId is used for content that can be rendered concurrently
  const deferredSessionId = useDeferredValue(activeSessionId)
  const isSessionSwitching = deferredSessionId !== activeSessionId

  // Load the active session's messages (uses deferred ID for concurrent rendering)
  const {
    data: session,
    isLoading,
    error: sessionError,
  } = useSession(
    deferredSessionId ?? null,
    activeWorktreeId,
    activeWorktreePath
  )

  // The chat may miss newer messages after a lost connection (#182)
  const missing = useMissingMessages({
    sessionId: deferredSessionId ?? null,
    session,
    error: sessionError,
  })

  const hasReviewResults = useChatStore(state =>
    deferredSessionId ? !!state.reviewResults[deferredSessionId] : false
  )
  // Whether session is in review state (used to hide "restored session" indicator after prompt finishes)
  const isSessionReviewing = useChatStore(state =>
    deferredSessionId
      ? (state.reviewingSessions[deferredSessionId] ?? false)
      : false
  )
  const isCodeReviewLoadingPanel = shouldShowCodeReviewLoadingPanel({
    session,
    isSessionReviewing,
    hasReviewResults,
  })
  const hasReviewPanel = hasReviewResults || isCodeReviewLoadingPanel
  // Dedicated Code Review tabs have no transcript (background job). On mobile
  // web those used to render as empty chat + loading sidebar — full-width instead.
  // Normal sessions on mobile keep chat mounted; findings stay via inline blocks.
  const isDedicatedEmptyCodeReview = isDedicatedEmptyCodeReviewSession(session)
  const showReviewFullWidth = shouldShowReviewFullWidth({
    hasReviewPanel,
    reviewSidebarVisible,
    isMobile,
    session,
  })

  // Auto-open review panel when a review is active. On mobile, only for
  // dedicated empty Code Review sessions (full-width surface).
  useEffect(() => {
    if (isMobile && !isDedicatedEmptyCodeReview) return
    if (hasReviewPanel && !reviewSidebarVisible) {
      useChatStore.getState().setReviewSidebarVisible(true)
    }
  }, [
    hasReviewPanel,
    reviewSidebarVisible,
    isMobile,
    isDedicatedEmptyCodeReview,
  ])

  useEffect(() => {
    const panel = reviewPanelRef.current
    if (!panel) return

    if (reviewSidebarVisible) {
      panel.expand()
    } else {
      panel.collapse()
    }
  }, [reviewSidebarVisible])

  // Rebuild streamingContentBlocks from snapshot when opening a session whose
  // last message is still running. Covers web-access click-to-open, sidebar
  // navigation, and any other entry that bypasses App.tsx auto-resume.
  useEffect(() => {
    if (!deferredSessionId || !session) return
    const lastMsg = session.messages.at(-1)
    if (lastMsg?.role === 'assistant' && lastMsg.id.startsWith('running-')) {
      const store = useChatStore.getState()
      const isSending = !!store.sendingSessionIds[deferredSessionId]
      const hasLiveStreamingState =
        !!store.streamingContents[deferredSessionId] ||
        (store.streamingContentBlocks[deferredSessionId]?.length ?? 0) > 0 ||
        (store.activeToolCalls[deferredSessionId]?.length ?? 0) > 0

      // A live sender already has the incremental event state. A restored web
      // session is also marked sending, but starts without that state and must
      // hydrate the persisted running snapshot (including prior tool calls).
      if (isSending && hasLiveStreamingState) return
      hydrateRunningSnapshot(deferredSessionId, lastMsg, {
        allowWhileSending: true,
        dedupeReplayedOutput: true,
      })
    }
  }, [deferredSessionId, session])

  // Hydrate the chat-store mirror of Session.codex_goal whenever the session
  // (re)loads. Live updates flow through the chat:codex_goal listener.
  useEffect(() => {
    if (!deferredSessionId) return
    useChatStore
      .getState()
      .setCodexGoal(deferredSessionId, session?.codex_goal ?? null)
  }, [deferredSessionId, session?.codex_goal])

  // Auto-restore a native CLI terminal session after an app restart. On startup
  // prefetchSessions restores the persisted `primary_surface: 'terminal'`, but
  // the live PTY is gone so `sessionTerminalId` is unset — without this the
  // terminal guard fails and ChatWindow falls back to an empty chat. Relaunch
  // the terminal (e.g. `claude --resume <id>`) lazily for the active session so
  // the conversation reappears in its terminal surface. The ref guards against
  // a duplicate spawn while the async relaunch is in flight.
  // Lazy init so we don't allocate a new Set on every render.
  const autoReconnectingRef = useRef<Set<string> | null>(null)
  if (autoReconnectingRef.current === null) {
    autoReconnectingRef.current = new Set()
  }
  const autoReconnecting = autoReconnectingRef.current
  const [terminalReconnectError, setTerminalReconnectError] = useState<
    string | null
  >(null)
  useEffect(() => {
    setTerminalReconnectError(null)
  }, [deferredSessionId])
  useEffect(() => {
    if (!deferredSessionId || !session || !activeWorktreeId) return
    // `primarySurface`/`sessionTerminalId` are keyed on `activeSessionId`, while
    // `session`/`deferredSessionId` lag behind during a switch. Acting on that
    // mismatch could relaunch the previous session's terminal (and yank the user
    // back to it). Wait until the deferred value has caught up to the active one.
    if (isSessionSwitching) return
    const shouldRestoreTerminal =
      session.primary_surface === 'terminal' || primarySurface === 'terminal'
    if (!shouldRestoreTerminal || sessionTerminalId) return
    if (!canReconnectSession(session)) return
    if (autoReconnecting.has(deferredSessionId)) return

    const sessionId = deferredSessionId
    autoReconnecting.add(sessionId)
    setTerminalReconnectError(null)
    void reconnectNativeCliSession(session, activeWorktreeId, {
      openModal: false,
      showToast: false,
      markOpened: false,
    })
      .catch(error => {
        logger.error('Auto-reconnect of terminal session failed', { error })
        setTerminalReconnectError(
          error instanceof Error ? error.message : String(error)
        )
      })
      .finally(() => {
        autoReconnecting.delete(sessionId)
      })
  }, [
    deferredSessionId,
    session,
    activeWorktreeId,
    primarySurface,
    sessionTerminalId,
    isSessionSwitching,
  ])

  const loadOlderMessages = useLoadOlderMessages()
  const loadedRunStartIndex = session?.loaded_run_start_index ?? 0
  const totalRuns = session?.total_runs ?? 0
  const hasOlderOnDisk = loadedRunStartIndex > 0 && totalRuns > 0
  const handleLoadOlderRuns = useCallback(() => {
    if (!deferredSessionId || !hasOlderOnDisk || loadOlderMessages.isPending) {
      return
    }
    loadOlderMessages.mutate({
      sessionId: deferredSessionId,
      beforeRunIndex: loadedRunStartIndex,
    })
  }, [
    deferredSessionId,
    hasOlderOnDisk,
    loadedRunStartIndex,
    loadOlderMessages,
  ])

  const { data: preferences } = usePreferences()
  const patchPreferences = usePatchPreferences()
  const sessionModalOpen = useUIStore(state => state.sessionChatModalOpen)
  const focusChatShortcut = formatShortcutDisplay(
    (preferences?.keybindings?.focus_chat_input ??
      DEFAULT_KEYBINDINGS.focus_chat_input) as string
  )
  const approveShortcut = formatShortcutDisplay(
    (preferences?.keybindings?.approve_plan ??
      DEFAULT_KEYBINDINGS.approve_plan) as string
  )
  const approveShortcutYolo = formatShortcutDisplay(
    (preferences?.keybindings?.approve_plan_yolo ??
      DEFAULT_KEYBINDINGS.approve_plan_yolo) as string
  )
  const approveShortcutClearContext = formatShortcutDisplay(
    (preferences?.keybindings?.approve_plan_clear_context ??
      DEFAULT_KEYBINDINGS.approve_plan_clear_context) as string
  )
  const approveShortcutClearContextBuild = formatShortcutDisplay(
    (preferences?.keybindings?.approve_plan_clear_context_build ??
      DEFAULT_KEYBINDINGS.approve_plan_clear_context_build) as string
  )
  const sendMessage = useSendMessage()
  const createSession = useCreateSession()
  const setSessionModel = useSetSessionModel()
  const setSessionThinkingLevel = useSetSessionThinkingLevel()
  const setSessionEffortLevel = useSetSessionEffortLevel()
  const setSessionBackend = useSetSessionBackend()
  const setSessionProvider = useSetSessionProvider()

  // Fetch worktree data for PR link display
  const { data: worktree } = useWorktree(activeWorktreeId ?? null)

  // Fetch projects to get project path for run toggle
  const { data: projects } = useProjects()
  const project = worktree
    ? projects?.find(p => p.id === worktree.project_id)
    : null
  // "Build in a new worktree" needs git: not for a plain project (#93).
  const canBuildInWorktree = !!worktree?.project_id && !isPlainProject(project)

  // Git status for pull indicator
  const { data: gitStatus } = useGitStatus(activeWorktreeId ?? null)

  // Loaded issue contexts for indicator
  const { data: loadedIssueContexts } = useLoadedIssueContexts(
    activeSessionId ?? null,
    activeWorktreeId
  )

  // Loaded PR contexts for indicator and investigate PR functionality
  const { data: loadedPRContexts } = useLoadedPRContexts(
    activeSessionId ?? null,
    activeWorktreeId
  )

  // Loaded security alert contexts for indicator
  const { data: loadedSecurityContexts } = useLoadedSecurityContexts(
    activeSessionId ?? null,
    activeWorktreeId
  )

  // Loaded advisory contexts for indicator
  const { data: loadedAdvisoryContexts } = useLoadedAdvisoryContexts(
    activeSessionId ?? null,
    activeWorktreeId
  )

  // Loaded Linear issue contexts for indicator
  const { data: loadedLinearContexts } = useLoadedLinearIssueContexts(
    activeSessionId ?? null,
    activeWorktreeId ?? null,
    worktree?.project_id ?? null
  )
  const { data: loadedSentryContexts } = useLoadedSentryContexts(
    activeSessionId ?? null,
    activeWorktreeId ?? null,
    worktree?.project_id ?? null
  )

  // Attached saved contexts for indicator
  const { data: attachedSavedContexts } = useAttachedSavedContexts(
    activeSessionId ?? null
  )
  // Diff stats with cached fallback
  const uncommittedAdded =
    gitStatus?.uncommitted_added ?? worktree?.cached_uncommitted_added ?? 0
  const uncommittedRemoved =
    gitStatus?.uncommitted_removed ?? worktree?.cached_uncommitted_removed ?? 0
  const branchDiffAdded =
    gitStatus?.branch_diff_added ?? worktree?.cached_branch_diff_added ?? 0
  const branchDiffRemoved =
    gitStatus?.branch_diff_removed ?? worktree?.cached_branch_diff_removed ?? 0

  // PR status for dynamic PR button
  usePrStatusEvents() // Listen for PR status updates
  const { data: prStatus } = usePrStatus(activeWorktreeId ?? null)
  // Use live status if available, otherwise fall back to cached
  const displayStatus =
    prStatus?.display_status ??
    (worktree?.cached_pr_status as PrDisplayStatus | undefined)
  const checkStatus =
    prStatus?.check_status ??
    (worktree?.cached_check_status as CheckStatus | undefined)
  const mergeableStatus = prStatus?.mergeable ?? undefined

  // Run scripts for this worktree (used by CMD+R keybinding)
  const { data: runScripts = [] } = useRunScripts(activeWorktreePath ?? null)
  const { data: packageScripts = [] } = usePackageScripts(
    activeWorktreePath ?? null
  )
  const handleRunCommand = useCallback(
    (command: string) => {
      if (!activeWorktreeId) return
      useTerminalStore.getState().startRun(activeWorktreeId, command)
      useUIStore.getState().setSessionChatModalOpen(true, activeWorktreeId)
      useTerminalStore.getState().setModalTerminalOpen(activeWorktreeId, true)
    },
    [activeWorktreeId]
  )
  const handleRunPackageScript = useCallback(
    (script: PackageScript) => {
      if (!activeWorktreeId) return
      useTerminalStore
        .getState()
        .addTerminal(activeWorktreeId, script.command, script.name, {
          commandArgs: script.args,
        })
      useUIStore.getState().setSessionChatModalOpen(true, activeWorktreeId)
      useTerminalStore.getState().setModalTerminalOpen(activeWorktreeId, true)
    },
    [activeWorktreeId]
  )
  const favoritePackageScripts = useMemo(() => {
    const projectId = worktree?.project_id
    if (!projectId) return []
    const prefix = `${projectId}:`
    return (preferences?.favorite_package_scripts ?? []).flatMap(key =>
      key.startsWith(prefix) ? [key.slice(prefix.length)] : []
    )
  }, [preferences?.favorite_package_scripts, worktree?.project_id])
  const handleToggleFavoritePackageScript = useCallback(
    (scriptName: string) => {
      const projectId = worktree?.project_id
      if (!projectId) return
      const key = `${projectId}:${scriptName}`
      const favorites = preferences?.favorite_package_scripts ?? []
      patchPreferences.mutate({
        favorite_package_scripts: favorites.includes(key)
          ? favorites.filter(favorite => favorite !== key)
          : [...favorites, key],
      })
    },
    [
      patchPreferences,
      preferences?.favorite_package_scripts,
      worktree?.project_id,
    ]
  )

  // Per-session provider selection: persisted session → zustand → backend defaults
  // Claude: project default_provider → global default_provider
  // Codex: global default_codex_provider
  const projectDefaultProvider = project?.default_provider ?? null
  const globalDefaultProvider = preferences?.default_provider ?? null
  const globalDefaultCodexProvider = preferences?.default_codex_provider ?? null
  const zustandProvider = useChatStore(state =>
    deferredSessionId ? state.selectedProviders[deferredSessionId] : undefined
  )
  // Prefer in-memory toolbar selection when present so mid-session provider
  // switches apply immediately (session query can lag until invalidate).
  const sessionProvider =
    zustandProvider !== undefined ? zustandProvider : session?.selected_provider

  // Installed backends (only these should be selectable)
  const { installedBackends } = useInstalledBackends()
  const { data: availablePiModels } = useAvailablePiModels({
    enabled: installedBackends.includes('pi'),
  })
  const availablePiModelOptions = useMemo(
    () =>
      availablePiModels?.map(model => ({
        value: `pi/${model.id}`,
        label: model.label,
        is_default: model.is_default,
      })),
    [availablePiModels]
  )

  // Per-session backend selection: session → zustand → project default → global default
  const zustandBackend = useChatStore(state =>
    deferredSessionId ? state.selectedBackends[deferredSessionId] : undefined
  )
  const projectDefaultBackend = (project?.default_backend ??
    null) as CliBackend | null
  const globalDefaultBackend = (preferences?.default_backend ??
    'claude') as CliBackend
  const resolvedBackend: CliBackend =
    (session?.backend as CliBackend) ??
    zustandBackend ??
    projectDefaultBackend ??
    globalDefaultBackend
  // Model string is definitive backend source (matches Rust safety net in send_chat_message).
  // Prevents race where setSessionModel invalidation refetches before setSessionBackend persists.
  const modelImpliedBackend: CliBackend | null = getModelImpliedBackend(
    session?.selected_model
  )
  // Clamp to installed+authenticated backends — no model for backends the user
  // isn't logged into (and no uninstalled ones either).
  const preferredBackend: CliBackend = modelImpliedBackend ?? resolvedBackend
  const selectedBackend: CliBackend =
    installedBackends.length > 0 &&
    !installedBackends.includes(preferredBackend)
      ? (installedBackends[0] as CliBackend)
      : preferredBackend
  const isCodexBackend = selectedBackend === 'codex'
  const isGrokBackend = selectedBackend === 'grok'
  const isCursorBackend = selectedBackend === 'cursor'

  // Provider is backend-scoped: Claude uses custom_cli_profiles defaults;
  // Codex uses custom_codex_providers / default_codex_provider.
  const defaultProviderForBackend =
    selectedBackend === 'codex'
      ? globalDefaultCodexProvider
      : selectedBackend === 'claude'
        ? (projectDefaultProvider ?? globalDefaultProvider)
        : null
  const selectedProvider =
    sessionProvider !== undefined ? sessionProvider : defaultProviderForBackend
  // Sentinels mean "use backend default" — treat as non-custom for feature detection
  const isCustomProvider = Boolean(
    selectedProvider &&
    selectedProvider !== '__anthropic__' &&
    selectedProvider !== '__default__'
  )

  // Per-session model selection, falls back to preferences default (backend-aware)
  const selectedModel = resolveSelectedModelForBackend(
    selectedBackend,
    session?.selected_model,
    preferences,
    selectedBackend === 'pi' ? availablePiModelOptions : undefined
  )
  const buildNewContextLabel = resolveApprovalLabel(
    'build',
    preferences,
    selectedBackend,
    { forceModeOverride: true }
  )
  const yoloNewContextLabel = resolveApprovalLabel(
    'yolo',
    preferences,
    selectedBackend,
    { forceModeOverride: true }
  )

  // Per-session thinking level, falls back to preferences default
  const defaultThinkingLevel =
    (preferences?.thinking_level as ThinkingLevel) ?? DEFAULT_THINKING_LEVEL
  // PERFORMANCE: Use deferredSessionId for content selectors to prevent sync cascade on tab switch
  const sessionThinkingLevel = useChatStore(state =>
    deferredSessionId ? state.thinkingLevels[deferredSessionId] : undefined
  )
  const selectedThinkingLevel =
    (session?.selected_thinking_level as ThinkingLevel) ??
    sessionThinkingLevel ??
    defaultThinkingLevel

  // Per-session effort level, falls back to preferences default (backend-aware)
  const defaultEffortLevel = isCodexBackend
    ? ((
        {
          low: 'low',
          medium: 'medium',
          high: 'high',
          xhigh: 'xhigh',
        } as Record<string, EffortLevel>
      )[preferences?.default_codex_reasoning_effort ?? 'high'] ?? 'high')
    : isGrokBackend
      ? ((
          {
            low: 'low',
            medium: 'medium',
            high: 'high',
            xhigh: 'xhigh',
            max: 'max',
          } as Record<string, EffortLevel>
        )[preferences?.default_grok_reasoning_effort ?? 'high'] ?? 'high')
      : ((preferences?.default_effort_level as EffortLevel) ?? 'high')
  const sessionEffortLevel = useChatStore(state =>
    deferredSessionId ? state.effortLevels[deferredSessionId] : undefined
  )
  const rawSelectedEffortLevel: EffortLevel =
    (session?.selected_effort_level as EffortLevel | undefined) ??
    sessionEffortLevel ??
    defaultEffortLevel
  const selectedEffortLevel: EffortLevel = rawSelectedEffortLevel

  // MCP servers: resolve enabled servers cascade (session → project → global)
  // Fetches from ALL installed backends so toolbar shows grouped sections
  const { availableMcpServers, enabledMcpServers } = useMcpServerResolution({
    activeWorktreePath,
    deferredSessionId,
    project,
    preferences,
    selectedBackend,
  })

  // CLI version for adaptive thinking feature detection
  const { data: cliStatus } = useClaudeCliStatus()
  const { data: modelCatalog } = useModelCatalog()
  const selectedModelReasoning = getCatalogModelReasoning(
    modelCatalog,
    selectedBackend,
    selectedModel
  )
  // Custom providers don't support Opus 4.6 adaptive thinking — use thinking levels instead
  const useAdaptiveThinkingFlag =
    selectedBackend === 'antigravity' ||
    (!isCustomProvider &&
      supportsAdaptiveThinking(
        selectedModel,
        cliStatus?.version ?? null,
        selectedModelReasoning === undefined
          ? undefined
          : selectedModelReasoning?.type === 'effort'
      ))

  // Hide thinking level UI entirely for providers that don't support it
  const customCliProfiles = preferences?.custom_cli_profiles ?? []
  const activeProfile =
    isCustomProvider && selectedBackend === 'claude'
      ? customCliProfiles.find(p => p.name === selectedProvider)
      : null
  // Fall back to predefined template's supports_thinking for profiles saved before this field existed
  const activeSupportsThinking =
    activeProfile?.supports_thinking ??
    PREDEFINED_CLI_PROFILES.find(p => p.name === selectedProvider)
      ?.supports_thinking
  const hideThinkingLevel = activeSupportsThinking === false || isCursorBackend

  const isSending = isSendingForSession

  // PERFORMANCE: Content selectors use deferredSessionId to prevent sync re-render cascade
  // When switching tabs, these selectors return stable values until React catches up
  // This prevents the ~1 second freeze from 15+ selectors re-evaluating simultaneously
  // IMPORTANT: Use stable empty array constants to prevent infinite render loops
  const streamingContent = useChatStore(state =>
    deferredSessionId ? (state.streamingContents[deferredSessionId] ?? '') : ''
  )
  const currentToolCalls = useChatStore(state =>
    deferredSessionId
      ? (state.activeToolCalls[deferredSessionId] ?? EMPTY_TOOL_CALLS)
      : EMPTY_TOOL_CALLS
  )
  // The live run waits for an answer to a streamed question: no running timer.
  const runAwaitsAnswer = useMemo(
    () =>
      isRunAwaitingAnswer({
        toolCalls: currentToolCalls,
        isAnswered: id =>
          !!deferredSessionId && isQuestionAnswered(deferredSessionId, id),
      }),
    // answeredQuestionsSize re-runs this when a question is answered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      currentToolCalls,
      deferredSessionId,
      isQuestionAnswered,
      answeredQuestionsSize,
    ]
  )
  const currentStreamingContentBlocks = useChatStore(state =>
    deferredSessionId
      ? (state.streamingContentBlocks[deferredSessionId] ??
        EMPTY_CONTENT_BLOCKS)
      : EMPTY_CONTENT_BLOCKS
  )
  // Per-session input - check if there's any input for submit button state
  // PERFORMANCE: Track hasValue via callback from ChatInput instead of store subscription
  // ChatInput notifies on mount, session change, and empty/non-empty boundary changes
  const [hasInputValue, setHasInputValue] = useState(false)
  const [steerModifierActive, setSteerModifierActive] = useState(false)
  // Per-session execution mode (defaults to preference or 'plan' for new sessions)
  // Uses deferredSessionId for display consistency with other content
  const defaultExecutionMode = preferences?.default_execution_mode ?? 'plan'
  const executionMode = useChatStore(state =>
    deferredSessionId
      ? (state.executionModes[deferredSessionId] ??
        session?.selected_execution_mode ??
        defaultExecutionMode)
      : defaultExecutionMode
  )
  // Executing mode - the mode the currently-running prompt was sent with
  // Uses activeSessionId for immediate status feedback (not deferred)
  const executingMode = useChatStore(state =>
    activeSessionId ? state.executingModes[activeSessionId] : undefined
  )
  // Streaming execution mode - uses executing mode when sending, otherwise selected mode
  const streamingExecutionMode = executingMode ?? executionMode
  // Whether this session is waiting for user input (AskUserQuestion/ExitPlanMode)
  const rawIsWaitingForInput = useChatStore(state =>
    activeSessionId
      ? (state.waitingForInputSessionIds[activeSessionId] ?? false)
      : false
  )
  const rawIsReviewingActiveSession = useChatStore(state =>
    activeSessionId
      ? (state.reviewingSessions[activeSessionId] ?? false)
      : false
  )
  const activeSessionForStatus = useMemo(() => {
    if (!activeSessionId) return null
    if (session?.id === activeSessionId) return session
    return sessionsData?.sessions.find(s => s.id === activeSessionId) ?? null
  }, [activeSessionId, session, sessionsData?.sessions])
  const isWaitingForInput = activeSessionForStatus
    ? getEffectiveSessionWaiting(activeSessionForStatus, {
        waitingForInputSessionIds: rawIsWaitingForInput
          ? { [activeSessionId as string]: true }
          : {},
        reviewingSessions: rawIsReviewingActiveSession
          ? { [activeSessionId as string]: true }
          : {},
      })
    : rawIsWaitingForInput
  // Per-session error state (uses deferredSessionId for content consistency)
  const currentError = useChatStore(state =>
    deferredSessionId ? (state.errors[deferredSessionId] ?? null) : null
  )
  // Per-worktree setup script result (stays at worktree level)
  const setupScriptResult = useChatStore(state =>
    activeWorktreeId ? state.setupScriptResults[activeWorktreeId] : undefined
  )
  const isSetupScriptDismissed = useChatStore(state =>
    activeWorktreeId
      ? (state.dismissedSetupScripts[activeWorktreeId] ?? false)
      : false
  )
  // PERFORMANCE: Input-related selectors use activeSessionId for immediate feedback
  // When user switches tabs, attachments should reflect the NEW session immediately
  const currentPendingImages = useChatStore(state =>
    activeSessionId
      ? (state.pendingImages[activeSessionId] ?? EMPTY_PENDING_IMAGES)
      : EMPTY_PENDING_IMAGES
  )
  const currentPendingTextFiles = useChatStore(state =>
    activeSessionId
      ? (state.pendingTextFiles[activeSessionId] ?? EMPTY_PENDING_TEXT_FILES)
      : EMPTY_PENDING_TEXT_FILES
  )
  const currentPendingFiles = useChatStore(state =>
    activeSessionId
      ? (state.pendingFiles[activeSessionId] ?? EMPTY_PENDING_FILES)
      : EMPTY_PENDING_FILES
  )
  const currentPendingSkills = useChatStore(state =>
    activeSessionId
      ? (state.pendingSkills[activeSessionId] ?? EMPTY_PENDING_SKILLS)
      : EMPTY_PENDING_SKILLS
  )
  // PERFORMANCE: Only subscribe to existence/count for toolbar button state
  // This prevents toolbar re-renders when file contents change
  const hasPendingAttachments = useChatStore(state => {
    if (!activeSessionId) return false
    const images = state.pendingImages[activeSessionId]
    const textFiles = state.pendingTextFiles[activeSessionId]
    const files = state.pendingFiles[activeSessionId]
    const skills = state.pendingSkills[activeSessionId]
    return (
      (images?.length ?? 0) > 0 ||
      (textFiles?.length ?? 0) > 0 ||
      (files?.length ?? 0) > 0 ||
      (skills?.length ?? 0) > 0
    )
  })
  // Per-session message queue (uses deferredSessionId for content consistency)
  const currentQueuedMessages = useChatStore(state =>
    deferredSessionId
      ? (state.messageQueues[deferredSessionId] ?? EMPTY_QUEUED_MESSAGES)
      : EMPTY_QUEUED_MESSAGES
  )
  // Per-session pending permission denials (uses deferredSessionId for content consistency)
  const pendingDenials = useChatStore(state =>
    deferredSessionId
      ? (state.pendingPermissionDenials[deferredSessionId] ??
        EMPTY_PERMISSION_DENIALS)
      : EMPTY_PERMISSION_DENIALS
  )
  const pendingCodexPermissionRequests = useChatStore(state =>
    deferredSessionId
      ? (state.pendingCodexPermissionRequests[deferredSessionId] ??
        EMPTY_CODEX_PERMISSION_REQUESTS)
      : EMPTY_CODEX_PERMISSION_REQUESTS
  )
  const pendingOpencodePermissionRequests = useChatStore(state =>
    deferredSessionId
      ? (state.pendingOpencodePermissionRequests[deferredSessionId] ??
        EMPTY_OPENCODE_PERMISSION_REQUESTS)
      : EMPTY_OPENCODE_PERMISSION_REQUESTS
  )
  const pendingCodexCommandApprovalRequests = useChatStore(state =>
    deferredSessionId
      ? (state.pendingCodexCommandApprovalRequests[deferredSessionId] ??
        EMPTY_CODEX_COMMAND_APPROVAL_REQUESTS)
      : EMPTY_CODEX_COMMAND_APPROVAL_REQUESTS
  )
  const pendingCodexUserInputRequests = useChatStore(state =>
    deferredSessionId
      ? (state.pendingCodexUserInputRequests[deferredSessionId] ??
        EMPTY_CODEX_USER_INPUT_REQUESTS)
      : EMPTY_CODEX_USER_INPUT_REQUESTS
  )
  const pendingCodexMcpElicitationRequests = useChatStore(state =>
    deferredSessionId
      ? (state.pendingCodexMcpElicitationRequests[deferredSessionId] ??
        EMPTY_CODEX_MCP_ELICITATION_REQUESTS)
      : EMPTY_CODEX_MCP_ELICITATION_REQUESTS
  )
  const pendingCodexDynamicToolCallRequests = useChatStore(state =>
    deferredSessionId
      ? (state.pendingCodexDynamicToolCallRequests[deferredSessionId] ??
        EMPTY_CODEX_DYNAMIC_TOOL_CALL_REQUESTS)
      : EMPTY_CODEX_DYNAMIC_TOOL_CALL_REQUESTS
  )
  const showPermissionApproval = shouldShowPermissionApproval({
    pendingDenialsCount: pendingDenials.length,
    isSending,
    executionMode,
    isCodexBackend,
  })
  const activeCodexCommandApprovalRequest =
    pendingCodexCommandApprovalRequests[0]
  const activeCodexPermissionRequest = pendingCodexPermissionRequests[0]
  const activeOpencodePermissionRequest = pendingOpencodePermissionRequests[0]
  const activeCodexUserInputRequest = pendingCodexUserInputRequests[0]
  const activeCodexMcpElicitationRequest = pendingCodexMcpElicitationRequests[0]
  const activeCodexDynamicToolCallRequest =
    pendingCodexDynamicToolCallRequests[0]
  const activeCodexUserInputQuestions = useMemo(
    () => normalizeCodexQuestions(activeCodexUserInputRequest?.questions),
    [activeCodexUserInputRequest]
  )

  // PERFORMANCE: Pre-compute last assistant message to avoid rescanning in multiple memos
  // This reference only changes when the actual last assistant message changes
  const lastAssistantMessage = useMemo(() => {
    const messages = session?.messages ?? []
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role === 'assistant') {
        return messages[i]
      }
    }
    return undefined
  }, [session?.messages])

  const activeCodexUserInputToolCallId = activeCodexUserInputRequest
    ? getCodexUserInputRequestId(activeCodexUserInputRequest)
    : null
  const hasInlineCodexUserInput = Boolean(
    activeCodexUserInputToolCallId &&
    (isSending ? currentToolCalls : lastAssistantMessage?.tool_calls)?.some(
      toolCall =>
        toolCall.id === activeCodexUserInputToolCallId &&
        isAskUserQuestion(toolCall)
    )
  )

  // Check if there are pending (unanswered) questions
  // Look at the last assistant message's tool_calls since streaming tool calls
  // are cleared when the response completes (chat:done calls clearToolCalls)
  // Note: Uses answeredQuestionsSize as dependency to trigger re-render when questions
  // are answered, then reads the actual Set from getState() for the .has() check
  const hasPendingQuestions = useMemo(() => {
    if (!activeSessionId || isSending) return false
    if (!lastAssistantMessage?.tool_calls) return false

    const answered = useChatStore.getState().answeredQuestions[activeSessionId]
    return lastAssistantMessage.tool_calls.some(
      tc => isAskUserQuestion(tc) && !answered?.has(tc.id)
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId, lastAssistantMessage, isSending, answeredQuestionsSize])

  const inputRef = useRef<HTMLTextAreaElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  // The shell follows the visual viewport (useVisualViewportShell in
  // MainWindow), so the composer already sits above the soft keyboard. Only
  // the home-indicator padding depends on it.
  const keyboardOpen = useSoftKeyboardOpen()
  const unregisterChatComposerRef = useRef<(() => void) | null>(null)
  // Measured for the follow-up list placement (#66)
  const [chatComposerNode, setChatComposerNodeState] =
    useState<HTMLDivElement | null>(null)
  const [chatInputAreaNode, setChatInputAreaNode] =
    useState<HTMLDivElement | null>(null)
  const followUpsPlacement = useFollowUpsPlacement(
    chatInputAreaNode,
    chatComposerNode
  )
  const setChatComposerNode = useCallback((node: HTMLDivElement | null) => {
    unregisterChatComposerRef.current?.()
    unregisterChatComposerRef.current = node ? registerChatComposer(node) : null
    setChatComposerNodeState(node)
  }, [])
  const clearChatInputStateRef = useRef<(() => void) | null>(null)
  // PERFORMANCE: Refs for session/worktree IDs and settings to avoid recreating callbacks when session changes
  // This enables stable callback references that read current values from refs
  const activeSessionIdRef = useRef(activeSessionId)
  const activeWorktreeIdRef = useRef(activeWorktreeId)
  const activeWorktreePathRef = useRef(activeWorktreePath)
  const selectedModelRef = useRef(selectedModel)
  const buildModelRef = useRef<string | null>(preferences?.build_model ?? null)
  const yoloModelRef = useRef<string | null>(preferences?.yolo_model ?? null)
  const buildBackendRef = useRef<string | null>(
    preferences?.build_backend ?? null
  )
  const buildThinkingLevelRef = useRef<string | null>(
    preferences?.build_thinking_level ?? null
  )
  const buildEffortLevelRef = useRef<string | null>(
    preferences?.build_effort_level ?? null
  )
  const yoloBackendRef = useRef<string | null>(
    preferences?.yolo_backend ?? null
  )
  const yoloThinkingLevelRef = useRef<string | null>(
    preferences?.yolo_thinking_level ?? null
  )
  const yoloEffortLevelRef = useRef<string | null>(
    preferences?.yolo_effort_level ?? null
  )
  const selectedProviderRef = useRef(selectedProvider)
  const selectedThinkingLevelRef = useRef(selectedThinkingLevel)
  const selectedEffortLevelRef = useRef(selectedEffortLevel)
  const useAdaptiveThinkingRef = useRef(useAdaptiveThinkingFlag)
  const isCodexBackendRef = useRef(isCodexBackend)
  const executionModeRef = useRef(executionMode)
  const projectIdRef = useRef<string | null>(worktree?.project_id ?? null)
  const enabledMcpServersRef = useRef(enabledMcpServers)
  const mcpServersDataRef = useRef<McpServerInfo[]>(availableMcpServers)
  const selectedBackendRef = useRef(selectedBackend)

  // Keep refs in sync with current values (layout effect keeps render pure)
  useLayoutEffect(() => {
    activeSessionIdRef.current = activeSessionId
    activeWorktreeIdRef.current = activeWorktreeId
    activeWorktreePathRef.current = activeWorktreePath
    selectedModelRef.current = selectedModel
    buildModelRef.current = preferences?.build_model ?? null
    yoloModelRef.current = preferences?.yolo_model ?? null
    buildBackendRef.current = preferences?.build_backend ?? null
    buildThinkingLevelRef.current = preferences?.build_thinking_level ?? null
    buildEffortLevelRef.current = preferences?.build_effort_level ?? null
    yoloBackendRef.current = preferences?.yolo_backend ?? null
    yoloThinkingLevelRef.current = preferences?.yolo_thinking_level ?? null
    yoloEffortLevelRef.current = preferences?.yolo_effort_level ?? null
    selectedProviderRef.current = selectedProvider
    selectedThinkingLevelRef.current = selectedThinkingLevel
    selectedEffortLevelRef.current = selectedEffortLevel
    useAdaptiveThinkingRef.current = useAdaptiveThinkingFlag
    isCodexBackendRef.current = isCodexBackend
    executionModeRef.current = executionMode
    projectIdRef.current = worktree?.project_id ?? null
    enabledMcpServersRef.current = enabledMcpServers
    mcpServersDataRef.current = availableMcpServers
    selectedBackendRef.current = selectedBackend
  })

  // Stable callback for useMessageHandlers to build MCP config from current refs
  const getMcpConfig = useCallback(
    () =>
      buildMcpConfigJson(
        mcpServersDataRef.current,
        enabledMcpServersRef.current,
        selectedBackendRef.current
      ),
    []
  )

  const virtualizedListRef = useRef<VirtualizedMessageListHandle>(null)

  // Ref for approve button (passed to VirtualizedMessageList)
  const approveButtonRef = useRef<HTMLButtonElement>(null)
  const triggerChatAttachRef = useRef<(() => void) | null>(null)

  // Terminal panel ref for imperative collapse/expand
  const terminalPanelRef = useRef<ImperativePanelHandle>(null)
  // Review sidebar panel ref for imperative collapse/expand
  const reviewPanelRef = useRef<ImperativePanelHandle>(null)

  // In-chat find bar on a match: the view stays on it (no auto-scroll).
  const findBarHoldsMatch = useUIStore(state =>
    deferredSessionId
      ? (state.chatSearchBySession[deferredSessionId]?.matchCount ?? 0) > 0
      : false
  )

  // Scroll management hook - handles scroll state and callbacks
  const {
    scrollViewportRef,
    isAtBottom,
    areFindingsVisible,
    scrollToBottom,
    markAtBottom,
    holdOnArrival,
    beginKeyboardScroll,
    endKeyboardScroll,
    scrollToFindings,
    handleScroll,
    handleScrollToBottomHandled,
  } = useScrollManagement({
    messages: session?.messages,
    virtualizedListRef,
    // Key scroll restoration on the displayed session (deferred) so we save
    // and restore against the transcript that is actually mounted (issue #594).
    activeSessionId: deferredSessionId,
    contentReady:
      !isLoading && !isSessionsLoading && !isSessionSwitching && !!session,
    isSending,
    holdPosition: findBarHoldsMatch,
    awaitsArrival: missing.incomplete,
  })

  // Missed messages arrived: the user goes on reading where they were and
  // sees where the new ones start. A running turn keeps following the tail.
  const holdForNewMessages = missing.justArrived && !isSending
  useLayoutEffect(() => {
    if (holdForNewMessages) holdOnArrival()
  }, [holdForNewMessages, holdOnArrival])

  // Keep the tail visible when the soft keyboard shrinks the message area.
  // Read `isAtBottom` through a ref so opening the keyboard does not re-run
  // this effect on every bottom-state flip.
  const isAtBottomForKeyboardRef = useRef(isAtBottom)
  isAtBottomForKeyboardRef.current = isAtBottom
  useEffect(() => {
    if (!keyboardOpen || !isAtBottomForKeyboardRef.current) return
    // Focusing the find bar opens the keyboard too; do not pull to the tail.
    if (document.activeElement?.closest('[data-chat-search-bar]')) return
    const timer = setTimeout(() => scrollToBottom(), 50)
    return () => clearTimeout(timer)
  }, [keyboardOpen, scrollToBottom])

  // The sign above the composer takes a line from the message area.
  useLayoutEffect(() => {
    if (missing.visible && isAtBottomForKeyboardRef.current) {
      scrollToBottom(true)
    }
  }, [missing.visible, scrollToBottom])

  // Drag and drop images into chat input
  const { isDragging } = useDragAndDropImages(activeSessionId)

  // File content modal is global (MainWindow) so the file browser can open it too
  const setViewingFilePath = useUIStore(state => state.setViewingFilePath)

  // State for git diff modal (opened by clicking diff stats)
  const [diffRequest, setDiffRequest] = useState<DiffRequest | null>(null)

  // Sync git diff modal open state to UI store (blocks execute_run keybinding)
  useEffect(() => {
    useUIStore.getState().setGitDiffModalOpen(!!diffRequest)
    return () => useUIStore.getState().setGitDiffModalOpen(false)
  }, [diffRequest])

  // Active todos and agents from streaming/persisted tool calls (with dismissal tracking)
  const {
    activeTodos,
    todoSourceMessageId,
    todoIsFromStreaming: isFromStreaming,
    dismissedTodoMessageId,
    setDismissedTodoMessageId,
    activeAgents,
    agentSourceMessageId,
    agentIsFromStreaming,
    dismissedAgentMessageId,
    setDismissedAgentMessageId,
  } = useActiveTodosAndAgents({
    activeSessionId,
    isSending,
    currentToolCalls,
    lastAssistantMessage,
  })

  // Plan state: finished pending plan, content, file path
  const {
    pendingPlanMessage,
    hasPendingPlanApproval,
    latestPlanContent,
    latestPlanFilePath,
  } = usePlanState({
    sessionMessages: session?.messages,
    currentToolCalls,
    currentStreamingContent: streamingContent,
    currentStreamingContentBlocks,
    isSending,
  })

  // State for plan dialog
  const [isPlanDialogOpen, setIsPlanDialogOpen] = useState(false)
  const [planDialogContent, setPlanDialogContent] = useState<string | null>(
    null
  )

  // Plan dialog approval handlers (DRYs 4x-duplicated onApprove/onApproveYolo callbacks)
  const { handlePlanDialogApprove, handlePlanDialogApproveYolo } =
    usePlanDialogApproval({
      activeSessionId,
      activeWorktreeId,
      activeWorktreePath,
      pendingPlanMessage,
      selectedModelRef,
      buildModelRef,
      buildBackendRef,
      buildThinkingLevelRef,
      buildEffortLevelRef,
      yoloModelRef,
      yoloBackendRef,
      yoloThinkingLevelRef,
      yoloEffortLevelRef,
      selectedProviderRef,
      selectedThinkingLevelRef,
      selectedEffortLevelRef,
      useAdaptiveThinkingRef,
      isCodexBackendRef,
      mcpServersDataRef,
      enabledMcpServersRef,
      selectedBackendRef,
      markAtBottom,
    })

  // Clear context approval handler for PlanDialog
  const handlePlanDialogClearContextApprove = useCallback(
    async (editedPlanContent: string, override?: ApprovalModelOverride) => {
      if (!activeSessionId || !activeWorktreeId || !activeWorktreePath) return

      // Mark pending plan approved if exists
      if (pendingPlanMessage) {
        markPlanApprovedService(
          activeWorktreeId,
          activeWorktreePath,
          activeSessionId,
          pendingPlanMessage.id
        )
        queryClient.setQueryData<Session>(
          chatQueryKeys.session(activeSessionId),
          old => {
            if (!old) return old
            return {
              ...old,
              approved_plan_message_ids: [
                ...(old.approved_plan_message_ids ?? []),
                pendingPlanMessage.id,
              ],
              messages: old.messages.map(msg =>
                msg.id === pendingPlanMessage.id
                  ? { ...msg, plan_approved: true }
                  : msg
              ),
            }
          }
        )
      }

      const store = useChatStore.getState()
      store.clearToolCalls(activeSessionId)
      store.clearStreamingContentBlocks(activeSessionId)
      store.setSessionReviewing(activeSessionId, false)
      store.setWaitingForInput(activeSessionId, false)

      // Create new session
      let newSession: Session
      try {
        newSession = await createSession.mutateAsync({
          worktreeId: activeWorktreeId,
          worktreePath: activeWorktreePath,
        })
      } catch (err) {
        toast.error(`Failed to create session: ${err}`)
        return
      }

      // Switch to new session
      store.setActiveSession(activeWorktreeId, newSession.id)

      // Send plan as first message in YOLO mode
      const yoloBackend =
        override?.backend ??
        (yoloBackendRef.current as Session['backend']) ??
        undefined
      const yoloModel =
        override?.model ??
        yoloModelRef.current ??
        (yoloBackend === 'codex'
          ? (preferences?.selected_codex_model ?? 'gpt-5.6-sol')
          : yoloBackend === 'opencode'
            ? (preferences?.selected_opencode_model ?? 'opencode/gpt-5.6-sol')
            : yoloBackend === 'cursor'
              ? (preferences?.selected_cursor_model ?? 'cursor/auto')
              : yoloBackend === 'pi'
                ? (preferences?.selected_pi_model ?? 'pi/sonnet')
                : yoloBackend === 'commandcode'
                  ? (preferences?.selected_commandcode_model ??
                    'commandcode/default')
                  : yoloBackend === 'grok'
                    ? (preferences?.selected_grok_model ?? 'grok/grok-4.6')
                    : yoloBackend === 'kimi'
                      ? (preferences?.selected_kimi_model ?? 'kimi/default')
                      : selectedModelRef.current)
      const yoloOverride =
        override || yoloModelRef.current || yoloBackend
          ? [yoloBackend, yoloModel].filter(Boolean).join(' / ')
          : ''
      const message = yoloOverride
        ? `[Yolo: ${yoloOverride}]\nExecute this plan. Implement all changes described.\n\n<plan>\n${editedPlanContent}\n</plan>`
        : `Execute this plan. Implement all changes described.\n\n<plan>\n${editedPlanContent}\n</plan>`
      store.setExecutionMode(newSession.id, 'yolo')
      store.setLastSentMessage(newSession.id, message)
      store.setError(newSession.id, null)
      store.addSendingSession(newSession.id)
      store.setSelectedModel(newSession.id, yoloModel)
      store.setExecutingMode(newSession.id, 'yolo')
      if (yoloBackend) {
        store.setSelectedBackend(
          newSession.id,
          yoloBackend as
            | 'claude'
            | 'codex'
            | 'opencode'
            | 'cursor'
            | 'commandcode'
        )
        store.setSelectedBackend(newSession.id, yoloBackend as CliBackend)
      }
      // Optimistically update TanStack Query cache so UI shows correct backend/model immediately.
      queryClient.setQueryData<Session>(
        chatQueryKeys.session(newSession.id),
        old =>
          old
            ? {
                ...old,
                backend: yoloBackend ?? old.backend,
                selected_model: yoloModel,
              }
            : old
      )

      // Persist model and backend to Rust session BEFORE sending so send_chat_message
      // reads the updated session state (both use with_sessions_mut, so ordering matters)
      await invoke('set_session_model', {
        worktreeId: activeWorktreeId,
        worktreePath: activeWorktreePath,
        sessionId: newSession.id,
        model: yoloModel,
      }).catch(err =>
        console.error('[PlanDialog CC Yolo] Failed to persist model:', err)
      )
      if (yoloBackend) {
        await invoke('set_session_backend', {
          worktreeId: activeWorktreeId,
          worktreePath: activeWorktreePath,
          sessionId: newSession.id,
          backend: yoloBackend,
        }).catch(err =>
          console.error('[PlanDialog CC Yolo] Failed to persist backend:', err)
        )
      }

      const effectiveYoloBackend = yoloBackend ?? session?.backend
      const yoloModeThinking = yoloThinkingLevelRef.current
      const yoloModeEffort = yoloEffortLevelRef.current
      const yoloUsesEffort =
        effectiveYoloBackend === 'codex' || effectiveYoloBackend === 'pi'
      const yoloThinkingLevel: ThinkingLevel = yoloUsesEffort
        ? 'off'
        : ((yoloModeThinking ??
            selectedThinkingLevelRef.current) as ThinkingLevel)
      const yoloEffortLevel: EffortLevel | undefined = yoloUsesEffort
        ? ((yoloModeEffort as EffortLevel | null) ??
          selectedEffortLevelRef.current)
        : useAdaptiveThinkingRef.current
          ? ((yoloModeEffort as EffortLevel | null) ??
            selectedEffortLevelRef.current)
          : undefined
      sendMessage.mutate({
        sessionId: newSession.id,
        worktreeId: activeWorktreeId,
        worktreePath: activeWorktreePath,
        message,
        model: yoloModel,
        executionMode: 'yolo',
        thinkingLevel: yoloThinkingLevel,
        effortLevel: yoloEffortLevel,
        backend: yoloBackend,
      })

      finishPlanHandoff({
        queryClient,
        prefs: preferences,
        worktreeId: activeWorktreeId,
        worktreePath: activeWorktreePath,
        sessionId: activeSessionId,
        messageId: pendingPlanMessage?.id,
        newSession,
        mode: 'yolo',
      })
    },
    [
      activeSessionId,
      activeWorktreeId,
      activeWorktreePath,
      pendingPlanMessage,
      preferences,
      queryClient,
      createSession,
      sendMessage,
      selectedModelRef,
      yoloModelRef,
      yoloBackendRef,
      yoloThinkingLevelRef,
      yoloEffortLevelRef,
      selectedThinkingLevelRef,
      selectedEffortLevelRef,
      useAdaptiveThinkingRef,
      preferences?.selected_codex_model,
      preferences?.selected_opencode_model,
      preferences?.selected_cursor_model,
      preferences?.selected_pi_model,
      preferences?.selected_commandcode_model,
      session?.backend,
    ]
  )

  // Clear context approval handler for PlanDialog (build mode)
  const handlePlanDialogClearContextBuildApprove = useCallback(
    async (editedPlanContent: string, override?: ApprovalModelOverride) => {
      if (!activeSessionId || !activeWorktreeId || !activeWorktreePath) return

      // Mark pending plan approved if exists
      if (pendingPlanMessage) {
        markPlanApprovedService(
          activeWorktreeId,
          activeWorktreePath,
          activeSessionId,
          pendingPlanMessage.id
        )
        queryClient.setQueryData<Session>(
          chatQueryKeys.session(activeSessionId),
          old => {
            if (!old) return old
            return {
              ...old,
              approved_plan_message_ids: [
                ...(old.approved_plan_message_ids ?? []),
                pendingPlanMessage.id,
              ],
              messages: old.messages.map(msg =>
                msg.id === pendingPlanMessage.id
                  ? { ...msg, plan_approved: true }
                  : msg
              ),
            }
          }
        )
      }

      const store = useChatStore.getState()
      store.clearToolCalls(activeSessionId)
      store.clearStreamingContentBlocks(activeSessionId)
      store.setSessionReviewing(activeSessionId, false)
      store.setWaitingForInput(activeSessionId, false)

      // Create new session
      let newSession: Session
      try {
        newSession = await createSession.mutateAsync({
          worktreeId: activeWorktreeId,
          worktreePath: activeWorktreePath,
        })
      } catch (err) {
        toast.error(`Failed to create session: ${err}`)
        return
      }

      // Switch to new session
      store.setActiveSession(activeWorktreeId, newSession.id)

      // Send plan as first message in build mode using build overrides
      const buildBackend =
        override?.backend ??
        (buildBackendRef.current as Session['backend']) ??
        undefined
      const buildModel =
        override?.model ??
        buildModelRef.current ??
        (buildBackend === 'codex'
          ? (preferences?.selected_codex_model ?? 'gpt-5.6-sol')
          : buildBackend === 'opencode'
            ? (preferences?.selected_opencode_model ?? 'opencode/gpt-5.6-sol')
            : buildBackend === 'cursor'
              ? (preferences?.selected_cursor_model ?? 'cursor/auto')
              : buildBackend === 'pi'
                ? (preferences?.selected_pi_model ?? 'pi/sonnet')
                : buildBackend === 'commandcode'
                  ? (preferences?.selected_commandcode_model ??
                    'commandcode/default')
                  : buildBackend === 'grok'
                    ? (preferences?.selected_grok_model ?? 'grok/grok-4.6')
                    : buildBackend === 'kimi'
                      ? (preferences?.selected_kimi_model ?? 'kimi/default')
                      : selectedModelRef.current)
      const buildOverride =
        override || buildModelRef.current || buildBackend
          ? [buildBackend, buildModel].filter(Boolean).join(' / ')
          : ''
      const message = buildOverride
        ? `[Build: ${buildOverride}]\nExecute this plan. Implement all changes described.\n\n<plan>\n${editedPlanContent}\n</plan>`
        : `Execute this plan. Implement all changes described.\n\n<plan>\n${editedPlanContent}\n</plan>`
      store.setExecutionMode(newSession.id, 'build')
      store.setLastSentMessage(newSession.id, message)
      store.setError(newSession.id, null)
      store.addSendingSession(newSession.id)
      store.setSelectedModel(newSession.id, buildModel)
      store.setExecutingMode(newSession.id, 'build')
      if (buildBackend) {
        store.setSelectedBackend(
          newSession.id,
          buildBackend as
            | 'claude'
            | 'codex'
            | 'opencode'
            | 'cursor'
            | 'commandcode'
        )
        store.setSelectedBackend(newSession.id, buildBackend as CliBackend)
      }
      // Optimistically update TanStack Query cache so UI shows correct backend/model immediately.
      queryClient.setQueryData<Session>(
        chatQueryKeys.session(newSession.id),
        old =>
          old
            ? {
                ...old,
                backend: buildBackend ?? old.backend,
                selected_model: buildModel,
              }
            : old
      )

      // Persist model and backend to Rust session BEFORE sending so send_chat_message
      // reads the updated session state (both use with_sessions_mut, so ordering matters)
      await invoke('set_session_model', {
        worktreeId: activeWorktreeId,
        worktreePath: activeWorktreePath,
        sessionId: newSession.id,
        model: buildModel,
      }).catch(err =>
        console.error('[PlanDialog CC Build] Failed to persist model:', err)
      )
      if (buildBackend) {
        await invoke('set_session_backend', {
          worktreeId: activeWorktreeId,
          worktreePath: activeWorktreePath,
          sessionId: newSession.id,
          backend: buildBackend,
        }).catch(err =>
          console.error('[PlanDialog CC Build] Failed to persist backend:', err)
        )
      }

      const effectiveBuildBackend = buildBackend ?? session?.backend
      const buildModeThinking = buildThinkingLevelRef.current
      const buildModeEffort = buildEffortLevelRef.current
      const buildUsesEffort =
        effectiveBuildBackend === 'codex' || effectiveBuildBackend === 'pi'
      const buildThinkingLevel: ThinkingLevel = buildUsesEffort
        ? 'off'
        : ((buildModeThinking ??
            selectedThinkingLevelRef.current) as ThinkingLevel)
      const buildEffortLevel: EffortLevel | undefined = buildUsesEffort
        ? ((buildModeEffort as EffortLevel | null) ??
          selectedEffortLevelRef.current)
        : useAdaptiveThinkingRef.current
          ? ((buildModeEffort as EffortLevel | null) ??
            selectedEffortLevelRef.current)
          : undefined
      sendMessage.mutate({
        sessionId: newSession.id,
        worktreeId: activeWorktreeId,
        worktreePath: activeWorktreePath,
        message,
        model: buildModel,
        executionMode: 'build',
        thinkingLevel: buildThinkingLevel,
        effortLevel: buildEffortLevel,
        backend: buildBackend,
      })

      finishPlanHandoff({
        queryClient,
        prefs: preferences,
        worktreeId: activeWorktreeId,
        worktreePath: activeWorktreePath,
        sessionId: activeSessionId,
        messageId: pendingPlanMessage?.id,
        newSession,
        mode: 'build',
      })
    },
    [
      activeSessionId,
      activeWorktreeId,
      activeWorktreePath,
      pendingPlanMessage,
      preferences,
      queryClient,
      createSession,
      sendMessage,
      selectedModelRef,
      buildModelRef,
      buildBackendRef,
      buildThinkingLevelRef,
      buildEffortLevelRef,
      selectedThinkingLevelRef,
      selectedEffortLevelRef,
      useAdaptiveThinkingRef,
      preferences?.selected_codex_model,
      preferences?.selected_opencode_model,
      preferences?.selected_cursor_model,
      preferences?.selected_pi_model,
      preferences?.selected_commandcode_model,
      session?.backend,
    ]
  )

  // Worktree approval handler for PlanDialog (creates new worktree + session)
  const handlePlanDialogWorktreeApprove = useCallback(
    async (
      editedPlanContent: string,
      mode: 'build' | 'yolo',
      override?: ApprovalModelOverride
    ) => {
      const projectId = worktree?.project_id
      if (
        !activeSessionId ||
        !activeWorktreeId ||
        !activeWorktreePath ||
        !projectId
      )
        return

      // Mark pending plan approved if exists
      if (pendingPlanMessage) {
        markPlanApprovedService(
          activeWorktreeId,
          activeWorktreePath,
          activeSessionId,
          pendingPlanMessage.id
        )
        queryClient.setQueryData<Session>(
          chatQueryKeys.session(activeSessionId),
          old => {
            if (!old) return old
            return {
              ...old,
              approved_plan_message_ids: [
                ...(old.approved_plan_message_ids ?? []),
                pendingPlanMessage.id,
              ],
              messages: old.messages.map(msg =>
                msg.id === pendingPlanMessage.id
                  ? { ...msg, plan_approved: true }
                  : msg
              ),
            }
          }
        )
      }

      const store = useChatStore.getState()
      store.clearToolCalls(activeSessionId)
      store.clearStreamingContentBlocks(activeSessionId)
      store.setSessionReviewing(activeSessionId, false)
      store.setWaitingForInput(activeSessionId, false)

      // Create new worktree
      let readyWorktree: Worktree
      try {
        readyWorktree = await createWorktreeAndWait(
          projectId,
          getSourceBranch(queryClient, projectId, activeWorktreeId)
        )
      } catch (err) {
        toast.error(`Worktree creation failed: ${err}`)
        return
      }

      // Navigate to new worktree
      const projectsStore = useProjectsStore.getState()
      projectsStore.expandProject(readyWorktree.project_id)
      projectsStore.selectWorktree(readyWorktree.id)
      store.registerWorktreePath(readyWorktree.id, readyWorktree.path)
      store.setActiveWorktree(readyWorktree.id, readyWorktree.path)

      // Use the default session auto-created by the backend, or create one if none exists
      let newSession: Session
      try {
        const sessionsData = await invoke<WorktreeSessions>('get_sessions', {
          worktreeId: readyWorktree.id,
          worktreePath: readyWorktree.path,
        })
        if (sessionsData.sessions.length > 0 && sessionsData.sessions[0]) {
          newSession = sessionsData.sessions[0]
        } else {
          newSession = await invoke<Session>('create_session', {
            worktreeId: readyWorktree.id,
            worktreePath: readyWorktree.path,
          })
        }
      } catch (err) {
        toast.error(`Failed to get session: ${err}`)
        return
      }

      store.setActiveSession(readyWorktree.id, newSession.id)
      store.addUserInitiatedSession(newSession.id)

      // Resolve mode-specific overrides
      const isYolo = mode === 'yolo'
      const modeLabel = isYolo ? 'Yolo' : 'Build'
      const modeBackendRef = isYolo ? yoloBackendRef : buildBackendRef
      const modeModelRef = isYolo ? yoloModelRef : buildModelRef
      const modeThinkingRef = isYolo
        ? yoloThinkingLevelRef
        : buildThinkingLevelRef
      const modeEffortRef = isYolo ? yoloEffortLevelRef : buildEffortLevelRef
      const modeBackend =
        override?.backend ??
        (modeBackendRef.current as Session['backend']) ??
        undefined
      const modeModel =
        override?.model ??
        modeModelRef.current ??
        (modeBackend === 'codex'
          ? (preferences?.selected_codex_model ?? 'gpt-5.6-sol')
          : modeBackend === 'opencode'
            ? (preferences?.selected_opencode_model ?? 'opencode/gpt-5.6-sol')
            : modeBackend === 'cursor'
              ? (preferences?.selected_cursor_model ?? 'cursor/auto')
              : modeBackend === 'pi'
                ? (preferences?.selected_pi_model ?? 'pi/sonnet')
                : modeBackend === 'commandcode'
                  ? (preferences?.selected_commandcode_model ??
                    'commandcode/default')
                  : modeBackend === 'grok'
                    ? (preferences?.selected_grok_model ?? 'grok/grok-4.6')
                    : modeBackend === 'kimi'
                      ? (preferences?.selected_kimi_model ?? 'kimi/default')
                      : selectedModelRef.current)
      const modeOverride =
        override || modeModelRef.current || modeBackend
          ? [modeBackend, modeModel].filter(Boolean).join(' / ')
          : ''
      const message = modeOverride
        ? `[${modeLabel}: ${modeOverride}]\nExecute this plan. Implement all changes described.\n\n<plan>\n${editedPlanContent}\n</plan>`
        : `Execute this plan. Implement all changes described.\n\n<plan>\n${editedPlanContent}\n</plan>`
      store.setExecutionMode(newSession.id, mode)
      store.setLastSentMessage(newSession.id, message)
      store.setError(newSession.id, null)
      store.addSendingSession(newSession.id)
      store.setSelectedModel(newSession.id, modeModel)
      store.setExecutingMode(newSession.id, mode)
      if (modeBackend) {
        store.setSelectedBackend(
          newSession.id,
          modeBackend as
            | 'claude'
            | 'codex'
            | 'opencode'
            | 'cursor'
            | 'commandcode'
        )
        store.setSelectedBackend(newSession.id, modeBackend as CliBackend)
      }
      queryClient.setQueryData<Session>(
        chatQueryKeys.session(newSession.id),
        old =>
          old
            ? {
                ...old,
                backend: modeBackend ?? old.backend,
                selected_model: modeModel,
              }
            : old
      )

      await invoke('set_session_model', {
        worktreeId: readyWorktree.id,
        worktreePath: readyWorktree.path,
        sessionId: newSession.id,
        model: modeModel,
      }).catch(err =>
        console.error(
          `[PlanDialog WT ${modeLabel}] Failed to persist model:`,
          err
        )
      )
      if (modeBackend) {
        await invoke('set_session_backend', {
          worktreeId: readyWorktree.id,
          worktreePath: readyWorktree.path,
          sessionId: newSession.id,
          backend: modeBackend,
        }).catch(err =>
          console.error(
            `[PlanDialog WT ${modeLabel}] Failed to persist backend:`,
            err
          )
        )
      }

      const effectiveBackend = modeBackend ?? session?.backend
      const modeThinking = modeThinkingRef.current
      const modeEffort = modeEffortRef.current
      const modeUsesEffort =
        effectiveBackend === 'codex' || effectiveBackend === 'pi'
      const thinkingLevel: ThinkingLevel = modeUsesEffort
        ? 'off'
        : ((modeThinking ?? selectedThinkingLevelRef.current) as ThinkingLevel)
      const effortLevel: EffortLevel | undefined = modeUsesEffort
        ? ((modeEffort as EffortLevel | null) ?? selectedEffortLevelRef.current)
        : useAdaptiveThinkingRef.current
          ? ((modeEffort as EffortLevel | null) ??
            selectedEffortLevelRef.current)
          : undefined
      sendMessage.mutate({
        sessionId: newSession.id,
        worktreeId: readyWorktree.id,
        worktreePath: readyWorktree.path,
        message,
        model: modeModel,
        executionMode: mode,
        thinkingLevel,
        effortLevel,
        backend: modeBackend,
      })

      finishPlanHandoff({
        queryClient,
        prefs: preferences,
        worktreeId: activeWorktreeId,
        worktreePath: activeWorktreePath,
        sessionId: activeSessionId,
        messageId: pendingPlanMessage?.id,
        newSession,
        newWorktree: readyWorktree,
        mode,
      })
    },
    [
      activeSessionId,
      activeWorktreeId,
      activeWorktreePath,
      worktree?.project_id,
      pendingPlanMessage,
      preferences,
      queryClient,
      sendMessage,
      selectedModelRef,
      buildModelRef,
      buildBackendRef,
      buildThinkingLevelRef,
      buildEffortLevelRef,
      yoloModelRef,
      yoloBackendRef,
      yoloThinkingLevelRef,
      yoloEffortLevelRef,
      selectedThinkingLevelRef,
      selectedEffortLevelRef,
      useAdaptiveThinkingRef,
      preferences?.selected_codex_model,
      preferences?.selected_opencode_model,
      preferences?.selected_cursor_model,
      preferences?.selected_pi_model,
      preferences?.selected_commandcode_model,
      session?.backend,
    ]
  )

  const handlePlanDialogWorktreeBuildApprove = useCallback(
    (editedPlanContent: string, override?: ApprovalModelOverride) =>
      handlePlanDialogWorktreeApprove(editedPlanContent, 'build', override),
    [handlePlanDialogWorktreeApprove]
  )

  const handlePlanDialogWorktreeYoloApprove = useCallback(
    (editedPlanContent: string, override?: ApprovalModelOverride) =>
      handlePlanDialogWorktreeApprove(editedPlanContent, 'yolo', override),
    [handlePlanDialogWorktreeApprove]
  )

  // Opens new session(s) and sends review fix message(s) there.
  // Pass a string for one combined fix, or string[] to send each finding separately.
  // Prefer the selected reviewer's backend/model (multi-review) so MiniMax/Grok
  // findings keep the same auth path as the review job (issue #630).
  const handleReviewFix = useCallback(
    async (
      messageOrMessages: string | string[],
      executionMode: 'plan' | 'yolo',
      options?: { backend?: string; model?: string }
    ) => {
      if (!activeSessionId || !activeWorktreeId || !activeWorktreePath) return

      const messages = (
        Array.isArray(messageOrMessages)
          ? messageOrMessages
          : [messageOrMessages]
      ).filter(message => message.trim().length > 0)
      if (messages.length === 0) return

      // Mark the current session as no longer reviewing
      const store = useChatStore.getState()
      store.setSessionReviewing(activeSessionId, false)

      const defaultBackend = (preferences?.default_backend ??
        'claude') as CliBackend
      const backend = (options?.backend ??
        resolveMagicPromptBackend(
          preferences?.magic_prompt_backends,
          'code_review_backend',
          defaultBackend
        ) ??
        defaultBackend) as CliBackend
      const model =
        options?.model ??
        preferences?.magic_prompt_models?.code_review_model ??
        selectedModelRef.current
      // Code-review magic prompt provider (e.g. MiniMax custom CLI profile).
      // Without this, Claude fix sessions run unauthenticated OAuth and fail
      // with "Not logged in · Please run /login" (issue #630).
      const provider = resolveMagicPromptProvider(
        preferences?.magic_prompt_providers,
        'code_review_provider',
        preferences?.default_provider
      )
      const isCustomProvider = Boolean(
        provider && provider !== '__anthropic__' && provider !== '__default__'
      )
      // Claude custom profiles only apply to Claude-compatible backends.
      const customProfileName =
        backend === 'claude' && isCustomProvider
          ? (provider ?? undefined)
          : undefined

      const usesEffortBackend =
        backend === 'codex' ||
        backend === 'opencode' ||
        backend === 'pi' ||
        backend === 'grok' ||
        backend === 'kimi' ||
        backend === 'antigravity'
      const effortLevel = usesEffortBackend
        ? ((preferences?.magic_prompt_efforts?.code_review_effort as
            | EffortLevel
            | null
            | undefined) ?? selectedEffortLevelRef.current)
        : undefined
      const thinkingLevel = usesEffortBackend
        ? undefined
        : selectedThinkingLevelRef.current

      // Sequential on purpose: each session must fully create before the next
      // (TanStack Query per-call onSuccess is unreliable across consecutive
      // mutate() calls). Do not Promise.all — order and store setup matter.
      for (const message of messages) {
        let newSession: Session
        try {
          newSession = await createSession.mutateAsync({
            worktreeId: activeWorktreeId,
            worktreePath: activeWorktreePath,
            name: 'Fix review findings',
            backend,
          })
        } catch (err) {
          toast.error(`Failed to create session: ${err}`)
          continue
        }

        const nextStore = useChatStore.getState()
        nextStore.setExecutionMode(newSession.id, executionMode)
        nextStore.setLastSentMessage(newSession.id, message)
        nextStore.setError(newSession.id, null)
        nextStore.addSendingSession(newSession.id)
        nextStore.setSelectedModel(newSession.id, model)
        nextStore.setSelectedBackend(newSession.id, backend)
        if (provider !== undefined) {
          nextStore.setSelectedProvider(newSession.id, provider)
        }
        nextStore.setExecutingMode(newSession.id, executionMode)
        if (effortLevel) {
          nextStore.setEffortLevel(newSession.id, effortLevel)
        }
        // Map session → worktree without switching the active tab (background fix).
        useChatStore.setState(s => ({
          sessionWorktreeMap: {
            ...s.sessionWorktreeMap,
            [newSession.id]: activeWorktreeId,
          },
        }))

        // Persist so the toolbar matches when the user opens the fix tab.
        setSessionBackend.mutate({
          sessionId: newSession.id,
          worktreeId: activeWorktreeId,
          worktreePath: activeWorktreePath,
          backend,
        })
        setSessionModel.mutate({
          sessionId: newSession.id,
          worktreeId: activeWorktreeId,
          worktreePath: activeWorktreePath,
          model,
        })
        setSessionProvider.mutate({
          sessionId: newSession.id,
          worktreeId: activeWorktreeId,
          worktreePath: activeWorktreePath,
          provider,
        })

        sendMessage.mutate({
          sessionId: newSession.id,
          worktreeId: activeWorktreeId,
          worktreePath: activeWorktreePath,
          message,
          model,
          backend,
          executionMode,
          thinkingLevel,
          effortLevel,
          customProfileName,
          mcpConfig: buildMcpConfigJson(
            mcpServersDataRef.current ?? [],
            enabledMcpServersRef.current,
            backend
          ),
          parallelExecutionPrompt:
            preferences?.parallel_execution_prompt_enabled
              ? (preferences.magic_prompts?.parallel_execution ??
                DEFAULT_PARALLEL_EXECUTION_PROMPT)
              : undefined,
          chromeEnabled: preferences?.chrome_enabled ?? false,
          aiLanguage: preferences?.ai_language,
        })
      }
    },
    [
      activeSessionId,
      activeWorktreeId,
      activeWorktreePath,
      createSession,
      preferences,
      sendMessage,
      selectedEffortLevelRef,
      selectedModelRef,
      selectedThinkingLevelRef,
      setSessionBackend,
      setSessionModel,
      setSessionProvider,
      mcpServersDataRef,
      enabledMcpServersRef,
    ]
  )

  // Note: Streaming event listeners are in App.tsx, not here
  // This ensures they stay active even when ChatWindow is unmounted

  // Message sending pipeline: resolveCustomProfile, sendMessageNow, handleSubmit, git diff handlers
  const {
    resolveCustomProfile,
    sendMessageNow,
    handleSubmit,
    handleCancel,
    handleGitDiffAddToPrompt,
    captureScheduleDraft,
    clearComposer,
  } = useMessageSending({
    activeSessionId,
    activeWorktreeId,
    activeWorktreePath,
    inputRef,
    selectedModelRef,
    selectedProviderRef,
    selectedThinkingLevelRef,
    selectedEffortLevelRef,
    executionModeRef,
    useAdaptiveThinkingRef,
    isCodexBackendRef,
    mcpServersDataRef,
    enabledMcpServersRef,
    selectedBackendRef,
    preferences,
    sendMessage,
    createSession,
    queryClient,
    markAtBottom,
    sessionsData,
    clearInputDraft,
    clearChatInputState: () => clearChatInputStateRef.current?.(),
  })

  // Send menu → Send later… / Repeat… (#38)
  const { onSchedule: handleSchedule, dialog: scheduleDialog } =
    useComposerSchedule(captureScheduleDraft, clearComposer)

  // Note: Queue processing moved to useQueueProcessor hook in App.tsx
  // This ensures queued messages execute even when the worktree is unfocused

  // Git operations hook - handles commit, PR, review, merge operations
  const {
    handleCommit,
    handleCommitAndPush,
    handlePull,
    handlePush,
    handleRevertLastCommit,
    handleOpenPr,
    handleReview,
    handleCodeRabbitReview,
    handleCodeRabbitPrReview,
    handleMerge,
    handleMergePr,
    handleResolveConflicts,
    handleResolvePrConflicts,
    executeMerge,
    showMergeDialog,
    setShowMergeDialog,
  } = useGitOperations({
    activeWorktreeId,
    activeSessionId,
    activeWorktreePath,
    worktree,
    project,
    queryClient,
    inputRef,
    preferences,
    setSessionModel,
    setSessionBackend,
    setSessionProvider,
    sendMessage,
    selectedThinkingLevelRef,
    selectedEffortLevelRef,
    mcpServersDataRef,
    enabledMcpServersRef,
  })

  // Merge to base: "Preserve History" has focus, so Return merges with it
  // (shared confirm rules). P / S / R pick an option directly.
  const mergeKeys = useConfirmKeyboard({
    open: showMergeDialog,
    onConfirm: () => executeMerge('merge'),
  })

  // Wrap push/pull/commit-and-push with remote picker for multi-remote repos
  const pickRemoteOrRun = useRemotePicker(activeWorktreePath)

  const handlePushWithPicker = useCallback(
    () =>
      worktree?.pr_number
        ? handlePush()
        : pickRemoteOrRun(remote => handlePush(remote)),
    [worktree?.pr_number, pickRemoteOrRun, handlePush]
  )

  const handleCommitAndPushWithPicker = useCallback(
    () =>
      worktree?.pr_number
        ? handleCommitAndPush()
        : pickRemoteOrRun(remote => handleCommitAndPush(remote)),
    [worktree?.pr_number, pickRemoteOrRun, handleCommitAndPush]
  )

  const handlePullWithPicker = useCallback(
    () => pickRemoteOrRun(remote => handlePull(remote)),
    [pickRemoteOrRun, handlePull]
  )

  // Global cancel keyboard shortcut (Cmd+Option+Backspace / Ctrl+Alt+Backspace)
  // ChatInput handles this when focused, but we need a global handler for when
  // focus is elsewhere (e.g., ReviewResultsPanel after clicking Fix)
  useEffect(() => {
    if (!isSending) return

    const handleGlobalCancel = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.altKey &&
        (e.key === 'Backspace' || e.key === 'Delete')
      ) {
        e.preventDefault()
        e.stopPropagation()
        handleCancel()
      }
    }

    document.addEventListener('keydown', handleGlobalCancel)
    return () => document.removeEventListener('keydown', handleGlobalCancel)
  }, [isSending, handleCancel])

  // Context operations hook - handles save/load context
  const {
    handleLoadContext,
    handleSaveContext,
    loadContextModalOpen,
    setLoadContextModalOpen,
  } = useContextOperations({
    activeSessionId,
    activeWorktreeId,
    activeWorktreePath,
    worktree,
    queryClient,
    preferences,
  })

  // Window event listeners are called after useMessageHandlers (needs plan approval handlers)

  // PERFORMANCE: Stable callbacks for ChatToolbar to prevent re-renders
  const {
    handleToolbarModelChange,
    handleToolbarBackendModelChange,
    handleTabBackendSwitch,
    handleToolbarProviderChange,
    handleToolbarThinkingLevelChange,
    handleToolbarEffortLevelChange,
    handleToggleMcpServer,
    handleOpenProjectSettings,
    handleToolbarSetExecutionMode,
    handleOpenMagicModal,
    handleLoadContextModalChange,
  } = useToolbarHandlers({
    activeSessionId,
    activeWorktreeId,
    activeWorktreePath,
    activeSessionIdRef,
    activeWorktreeIdRef,
    activeWorktreePathRef,
    enabledMcpServersRef,
    selectedBackend,
    installedBackends,
    session,
    preferences,
    piModelOptions: availablePiModelOptions,
    queryClient,
    worktreeProjectId: worktree?.project_id,
    setSessionModel,
    setSessionBackend,
    setSessionProvider,
    setSessionThinkingLevel,
    setSessionEffortLevel,
    setExecutionMode,
    setLoadContextModalOpen,
  })

  // Investigate issue/PR and workflow run handlers
  const {
    handleInvestigate,
    handleInvestigateWorkflowRun,
    handleReviewComments,
    handleSmokeTest,
  } = useInvestigateHandlers({
    activeSessionId,
    activeWorktreeId,
    activeWorktreePath,
    inputRef,
    preferences,
    defaultBackend: projectDefaultBackend ?? globalDefaultBackend,
    selectedModelRef,
    selectedThinkingLevelRef,
    selectedEffortLevelRef,
    executionModeRef,
    mcpServersDataRef,
    enabledMcpServersRef,
    activeWorktreeIdRef,
    activeWorktreePathRef,
    sendMessage,
    setSessionProvider,
    setSessionBackend,
    setSessionModel,
    createSession,
    resolveCustomProfile,
    cliVersion: cliStatus?.version ?? null,
    worktreeProjectId: worktree?.project_id,
  })

  const [reviewMethodModalOpen, setReviewMethodModalOpen] = useState(false)

  // Linked projects modal state
  const linkedProjectsModalOpen = useUIStore(
    state => state.linkedProjectsModalOpen
  )
  const handleLinkedProjects = useCallback(() => {
    useUIStore.getState().setLinkedProjectsModalOpen(true)
  }, [])
  const handleLinkedProjectsModalChange = useCallback((open: boolean) => {
    useUIStore.getState().setLinkedProjectsModalOpen(open)
  }, [])

  const { forkToWorktree, forkInPlace } = useSessionFork()

  const handleForkSession = useCallback(() => {
    if (!activeWorktreeId || !activeSessionId) {
      toast.error('No active session to fork')
      return
    }
    void forkToWorktree(
      { worktreeId: activeWorktreeId, sessionId: activeSessionId },
      { sessionChatModalOpen: isModal || sessionModalOpen }
    )
  }, [
    activeSessionId,
    activeWorktreeId,
    forkToWorktree,
    isModal,
    sessionModalOpen,
  ])

  const handleForkSessionInPlace = useCallback(() => {
    if (!activeWorktreeId || !activeSessionId) {
      toast.error('No active session to fork')
      return
    }
    void forkInPlace({
      worktreeId: activeWorktreeId,
      sessionId: activeSessionId,
    })
  }, [activeSessionId, activeWorktreeId, forkInPlace])

  // Listen for magic-command events from MagicModal
  useMagicCommands({
    handleSaveContext,
    handleLoadContext,
    handleLinkedProjects,
    handleForkSession,
    handleForkSessionInPlace,
    handleCommit,
    handleCommitAndPush: handleCommitAndPushWithPicker,
    handlePull: handlePullWithPicker,
    handlePush: handlePushWithPicker,
    handleRevertLastCommit,
    handleOpenPr,
    handleReview,
    handleMerge,
    handleMergePr,
    handleResolveConflicts,
    handleInvestigateWorkflowRun,
    handleInvestigate,
    handleReviewComments,
    handleSmokeTest,
    isModal,
    sessionModalOpen,
  })

  // Message handlers hook - handles questions, plan approval, permission approval, finding fixes
  const {
    handleQuestionAnswer,
    handleSkipQuestion,
    handlePlanApproval,
    handlePlanApprovalYolo,
    handleClearContextApproval,
    handleClearContextApprovalBuild,
    handleWorktreeBuildApproval,
    handleWorktreeYoloApproval,
    handlePermissionApproval,
    handlePermissionApprovalYolo,
    handlePermissionDeny,
    handleCodexCommandApproval,
    handleCodexPermissionRequest,
    handleCodexPermissionRequestDecline,
    handleOpencodePermissionReply,
    handleCodexUserInputAnswer,
    handleCodexMcpElicitationAccept,
    handleCodexMcpElicitationDecline,
    handleCodexMcpElicitationCancel,
    handleCodexDynamicToolCallUnsupported,
    handleFixFinding,
    handleFixAllFindings,
  } = useMessageHandlers({
    activeSessionIdRef,
    activeWorktreeIdRef,
    activeWorktreePathRef,
    selectedModelRef,
    buildModelRef,
    buildBackendRef,
    buildThinkingLevelRef,
    buildEffortLevelRef,
    yoloModelRef,
    yoloBackendRef,
    yoloThinkingLevelRef,
    yoloEffortLevelRef,
    selectedBackendRef,
    getCustomProfileName: () => {
      return selectedProviderRef.current ?? undefined
    },
    executionModeRef,
    selectedThinkingLevelRef,
    selectedEffortLevelRef,
    useAdaptiveThinkingRef,
    getMcpConfig,
    sendMessage,
    createSession,
    queryClient,
    scrollToBottom,
    markAtBottom,
    inputRef,
    pendingPlanMessage,
    projectIdRef,
  })

  const handleResolvedQuestionAnswer = useCallback(
    (toolCallId: string, answers: QuestionAnswer[], questions: Question[]) => {
      const sessionId = activeSessionIdRef.current
      if (
        sessionId &&
        useChatStore.getState().isQuestionAnswered(sessionId, toolCallId)
      ) {
        return
      }
      const pendingRequest = sessionId
        ? findCodexUserInputRequest(
            useChatStore.getState().pendingCodexUserInputRequests[sessionId] ??
              [],
            toolCallId
          )
        : undefined

      if (pendingRequest) {
        handleCodexUserInputAnswer(pendingRequest, answers)
        return
      }
      handleQuestionAnswer(toolCallId, answers, questions)
    },
    [handleCodexUserInputAnswer, handleQuestionAnswer]
  )

  const handleResolvedQuestionSkip = useCallback(
    (toolCallId: string) => {
      const sessionId = activeSessionIdRef.current
      if (
        sessionId &&
        useChatStore.getState().isQuestionAnswered(sessionId, toolCallId)
      ) {
        return
      }
      const pendingRequest = sessionId
        ? findCodexUserInputRequest(
            useChatStore.getState().pendingCodexUserInputRequests[sessionId] ??
              [],
            toolCallId
          )
        : undefined

      if (pendingRequest) {
        handleCodexUserInputAnswer(pendingRequest, [])
        return
      }
      handleSkipQuestion(toolCallId)
    },
    [handleCodexUserInputAnswer, handleSkipQuestion]
  )

  // Copy a sent user message to the clipboard with attachment metadata
  // When pasted back, ChatInput detects the custom format and restores attachments
  const handleCopyToInput = useCallback(async (message: ChatMessage) => {
    // Extract clean text (without attachment markers)
    const cleanText = stripAllMarkers(message.content)

    const metadata = buildPromptAttachmentMetadata(message.content, path => {
      const parts = normalizePath(path).split('/')
      const skillsIdx = parts.findIndex(p => p === 'skills')
      return skillsIdx >= 0 && parts[skillsIdx + 1]
        ? (parts[skillsIdx + 1] ?? getFilename(path))
        : getFilename(path)
    })
    const encodedMetadata = encodePromptAttachmentMetadata(metadata)
    // Write to clipboard: plain text + HTML with embedded metadata. If rich
    // clipboard writes are unavailable, fall back to clean plain text so normal
    // external paste targets never receive Jean metadata comments.
    const escapedCleanText = cleanText
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
    const htmlContent = `<span data-jean-prompt="${encodedMetadata}">${escapedCleanText}</span>`

    try {
      await copyHtmlToClipboard(htmlContent, cleanText, cleanText)
      toast.success('Prompt copied')
    } catch {
      // User-safe fallback: avoid leaking Jean metadata comments into normal
      // external paste targets when rich clipboard writes are unavailable.
      await copyToClipboard(cleanText)
      toast.success('Prompt copied')
    }
  }, [])

  const handleCopySteeredText = useCallback(
    (text: string) => {
      void handleCopyToInput({
        id: `${activeSessionId ?? 'streaming'}-steered-copy`,
        session_id: activeSessionId ?? '',
        role: 'user',
        content: text,
        timestamp: Date.now(),
        content_blocks: [],
        tool_calls: [],
      })
    },
    [activeSessionId, handleCopyToInput]
  )

  // Window event listeners (focus, plan, git-diff, cancel, create-session, plan approval, etc.)
  useChatWindowEvents({
    inputRef,
    activeSessionId,
    activeWorktreeId,
    activeWorktreePath,
    isModal,
    latestPlanContent,
    latestPlanFilePath,
    setPlanDialogContent,
    setIsPlanDialogOpen,
    session,
    gitStatus,
    setDiffRequest,
    isAtBottom: isAtBottom && !holdForNewMessages,
    scrollToBottom,
    currentStreamingContentBlocks,
    isSending,
    currentQueuedMessages,
    preferences,
    patchPreferences,
    handleSaveContext,
    handleLoadContext,
    runScripts,
    hasPendingPlanApproval,
    pendingPlanMessage,
    handlePlanApproval: isCursorBackend
      ? handleClearContextApprovalBuild
      : handlePlanApproval,
    handlePlanApprovalYolo: isCursorBackend
      ? handleClearContextApproval
      : handlePlanApprovalYolo,
    handleClearContextApproval,
    handleClearContextApprovalBuild,
    handleWorktreeBuildApproval,
    handleWorktreeYoloApproval,
    scrollViewportRef,
    beginKeyboardScroll,
    endKeyboardScroll,
  })

  // Combined floating-button approval callbacks (dispatch to streaming or pending variant)
  // Cursor can't switch modes on a resumed session, so always use clear-context (new session)
  const floatingApprove = useCallback(() => {
    if (pendingPlanMessage) {
      if (isCursorBackend) {
        handleClearContextApprovalBuild(pendingPlanMessage.id)
      } else {
        handlePlanApproval(pendingPlanMessage.id)
      }
    }
  }, [
    pendingPlanMessage,
    handlePlanApproval,
    handleClearContextApprovalBuild,
    isCursorBackend,
  ])

  const floatingYoloApprove = useCallback(() => {
    if (pendingPlanMessage) {
      if (isCursorBackend) {
        handleClearContextApproval(pendingPlanMessage.id)
      } else {
        handlePlanApprovalYolo(pendingPlanMessage.id)
      }
    }
  }, [
    pendingPlanMessage,
    handlePlanApprovalYolo,
    handleClearContextApproval,
    isCursorBackend,
  ])

  const floatingClearContextBuildApprove = useCallback(
    (override?: ApprovalModelOverride) => {
      if (pendingPlanMessage)
        handleClearContextApprovalBuild(pendingPlanMessage.id, override)
    },
    [pendingPlanMessage, handleClearContextApprovalBuild]
  )

  const floatingClearContextApprove = useCallback(
    (override?: ApprovalModelOverride) => {
      if (pendingPlanMessage)
        handleClearContextApproval(pendingPlanMessage.id, override)
    },
    [pendingPlanMessage, handleClearContextApproval]
  )

  const floatingWorktreeBuildApprove = useCallback(
    (override?: ApprovalModelOverride) => {
      if (pendingPlanMessage)
        handleWorktreeBuildApproval(pendingPlanMessage.id, override)
    },
    [pendingPlanMessage, handleWorktreeBuildApproval]
  )

  const floatingWorktreeYoloApprove = useCallback(
    (override?: ApprovalModelOverride) => {
      if (pendingPlanMessage)
        handleWorktreeYoloApproval(pendingPlanMessage.id, override)
    },
    [pendingPlanMessage, handleWorktreeYoloApproval]
  )

  // Queued prompts panel actions (remove / send-now)
  const {
    handleRemoveQueuedMessage,
    handleEditQueuedMessage,
    handleSendQueuedNow,
  } = useQueuedPromptActions({
    worktreeId: activeWorktreeId,
    worktreePath: activeWorktreePath,
  })

  // Pending attachment removal, slash command execution
  const {
    handleRemovePendingImage,
    handleRemovePendingTextFile,
    handleRemovePendingSkill,
    handleRemovePendingFile,
    handleCommandExecute,
    sendTextMessage,
  } = usePendingAttachments({
    activeSessionId,
    activeWorktreeId,
    activeWorktreePath,
    selectedModelRef,
    selectedProviderRef,
    executionModeRef,
    selectedThinkingLevelRef,
    selectedEffortLevelRef,
    useAdaptiveThinkingRef,
    isCodexBackendRef,
    mcpServersDataRef,
    enabledMcpServersRef,
    selectedBackendRef,
    setInputDraft,
    sendMessageNow,
  })

  // Follow-up list (#46): read from the session file, changed through atomic ops
  const {
    onEdit: handleEditFollowUps,
    onUse: handleUseFollowUp,
    onQueue: handleQueueFollowUp,
  } = useFollowUpActions({
    sessionId: activeSessionId ?? null,
    worktreeId: activeWorktreeId ?? null,
    worktreePath: activeWorktreePath ?? null,
    sendTextMessage,
  })
  // Per session (saved in UI state): another session keeps its own state.
  const followUpsOpen = useUIStore(state =>
    activeSessionId ? state.followUpsOpenSessionIds.has(activeSessionId) : false
  )
  const followUps =
    (session?.id === activeSessionId ? session?.follow_ups : undefined) ??
    EMPTY_FOLLOW_UPS
  const openFollowUpCount = useMemo(
    () => followUps.filter(item => !item.done).length,
    [followUps]
  )
  // Artifacts (#107): the button opens the left panel's Artifacts tab
  const artifactCount =
    session?.id === activeSessionId ? (session?.artifacts?.length ?? 0) : 0
  const handleToggleFollowUps = useCallback(() => {
    if (!activeSessionId) return
    const { followUpsOpenSessionIds, setFollowUpsOpen } = useUIStore.getState()
    setFollowUpsOpen(
      activeSessionId,
      !followUpsOpenSessionIds.has(activeSessionId)
    )
  }, [activeSessionId])
  const setFollowUpsOpen = useCallback(
    (open: boolean) => {
      if (activeSessionId) {
        useUIStore.getState().setFollowUpsOpen(activeSessionId, open)
      }
    },
    [activeSessionId]
  )
  // "Add to follow-ups" from the message context menu
  useEffect(() => {
    const handler = (event: Event) => {
      const { text } = (event as CustomEvent<{ text: string }>).detail
      void handleEditFollowUps({ kind: 'add', text }).then(added => {
        if (added) toast.success('Added to follow-ups')
      })
    }
    window.addEventListener(ADD_FOLLOW_UP_EVENT, handler)
    return () => window.removeEventListener(ADD_FOLLOW_UP_EVENT, handler)
  }, [handleEditFollowUps])
  const followUpsShortcut = formatShortcutDisplay(
    (preferences?.keybindings?.add_follow_up ??
      DEFAULT_KEYBINDINGS.add_follow_up) as string
  )

  const handleResumeWithContinue = useCallback(
    () => sendTextMessage('continue'),
    [sendTextMessage]
  )
  const handleResumeWithMessage = useCallback(
    () => inputRef.current?.focus(),
    []
  )
  // The last turn failed before the model answered: its prompt is the last
  // message. Retry sends it again instead of a superfluous "continue".
  const failedPrompt = useMemo(() => {
    if (!session?.last_run_error) return null
    const last = session.messages.at(-1)
    return last?.role === 'user' ? last : null
  }, [session?.last_run_error, session?.messages])
  // Take the failed turn back, so the retry does not show the prompt twice.
  const withdrawFailedPrompt = useCallback(async () => {
    if (!failedPrompt || !activeSessionId || !activeWorktreeId) return
    const sessionId = activeSessionId
    try {
      await invoke<boolean>('withdraw_failed_turn', {
        worktreeId: activeWorktreeId,
        sessionId,
        userMessageId: failedPrompt.id,
      })
    } catch (error) {
      console.error('Failed to withdraw the failed turn:', error)
      return
    }
    queryClient.setQueryData<Session>(chatQueryKeys.session(sessionId), old =>
      old && old.messages.at(-1)?.id === failedPrompt.id
        ? {
            ...old,
            messages: old.messages.slice(0, -1),
            last_run_error: undefined,
          }
        : old
    )
  }, [activeSessionId, activeWorktreeId, failedPrompt, queryClient])
  const handleRetryFailedSend = useCallback(
    async (message: string) => {
      // An aborted send was restored into the composer; drop that copy.
      const { inputDrafts, setInputDraft } = useChatStore.getState()
      if (activeSessionId && inputDrafts[activeSessionId] === message) {
        setInputDraft(activeSessionId, '')
      }
      await withdrawFailedPrompt()
      sendTextMessage(message)
    },
    [activeSessionId, sendTextMessage, withdrawFailedPrompt]
  )
  const handleEditFailedPrompt = useCallback(async () => {
    if (failedPrompt && activeSessionId) {
      const text = stripAllMarkers(failedPrompt.content).trim()
      await withdrawFailedPrompt()
      useChatStore.getState().setInputDraft(activeSessionId, text)
    }
    inputRef.current?.focus()
  }, [activeSessionId, failedPrompt, withdrawFailedPrompt])
  // "Send again" on an unsent message: the same outbox entry follows it, so
  // it stays saved until the backend confirms this try.
  const handleSendUnsent = useCallback(
    (entry: OutboxEntry) => {
      if (!entry.queued) {
        discardPrompt(entry.id)
        sendTextMessage(entry.text)
        return
      }
      const queued = { ...entry.queued, id: entry.id, queuedAt: Date.now() }
      const { isSending, enqueueMessage } = useChatStore.getState()
      if (isSending(entry.sessionId)) {
        enqueueMessage(entry.sessionId, queued)
        persistEnqueue(
          entry.worktreeId,
          entry.worktreePath,
          entry.sessionId,
          queued
        )
      } else {
        sendMessageNow(queued)
      }
    },
    [sendMessageNow, sendTextMessage]
  )
  const handleRunErrorLogin = useCallback(() => {
    void openBackendLoginModal(resolvedBackend)
  }, [resolvedBackend])

  // Pre-calculate last plan message index for approve button logic
  const lastPlanMessageIndex = useMemo(() => {
    const messages = dedupeInFlightAssistantMessage(session?.messages ?? [], {
      isSending,
      streamingContent,
      streamingContentBlocks: currentStreamingContentBlocks,
      streamingToolCalls: currentToolCalls,
    })
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (
        m &&
        m.role === 'assistant' &&
        m.tool_calls?.some(tc => isPlanToolCall(tc))
      ) {
        return i
      }
    }
    return -1
  }, [
    session?.messages,
    isSending,
    streamingContent,
    currentStreamingContentBlocks,
    currentToolCalls,
  ])

  // Messages for rendering - memoize to ensure stable reference
  const messages = useMemo(
    () =>
      dedupeInFlightAssistantMessage(session?.messages ?? [], {
        isSending,
        streamingContent,
        streamingContentBlocks: currentStreamingContentBlocks,
        streamingToolCalls: currentToolCalls,
      }),
    [
      session?.messages,
      isSending,
      streamingContent,
      currentStreamingContentBlocks,
      currentToolCalls,
    ]
  )

  // What the streaming copy draws: without questions a rendered message
  // already shows, so one question draws one form (#146).
  const streamingDisplay = useMemo(
    () =>
      withoutRenderedQuestions(
        messages,
        currentStreamingContentBlocks,
        currentToolCalls
      ),
    [messages, currentStreamingContentBlocks, currentToolCalls]
  )

  // Let the links and @-mentions inside this thread resolve their own paths
  // against the files it has actually touched (src/lib/file-reference.ts).
  useFileReferenceEvidence({
    worktreePath: activeWorktreePath,
    messages,
    isSending,
  })

  // Staleness hint for a session you are returning to. Suppressed while the
  // session is live and below an hour, so it never nags during normal use.
  const lastActiveLabel = useMemo(() => {
    if (!session || isSending || messages.length === 0) return null
    const activityAt = getSessionActivityTimestamp(session)
    if (!activityAt) return null
    if (Date.now() - toMilliseconds(activityAt) < LAST_ACTIVE_MIN_AGE_MS)
      return null
    return formatLastActive(activityAt)
  }, [session, isSending, messages.length])

  // Compact view renders the most recent prompts only. Scrolling up (or the
  // "Load old prompts" button) reveals another batch. The revealed count is
  // scoped to the session, so it survives new prompts but resets on switch.
  const compactScopeKey = deferredSessionId ?? 'no-session'
  const [revealedCompactPrompts, setRevealedCompactPrompts] = useState<{
    key: string
    count: number
  } | null>(null)
  const visibleCompactPromptCount =
    revealedCompactPrompts?.key === compactScopeKey
      ? revealedCompactPrompts.count
      : DEFAULT_VISIBLE_PROMPTS
  const { newMessagesFromId } = missing
  const compactHistoryWindow = useMemo(() => {
    // Missed prompts come on top of the window, so the ones above stay.
    const newFrom = messages.findIndex(m => m.id === newMessagesFromId)
    const newPrompts =
      newFrom < 0
        ? 0
        : messages.slice(newFrom).filter(m => m.role === 'user').length
    return getRecentPromptsWindow(
      messages,
      visibleCompactPromptCount + newPrompts
    )
  }, [messages, visibleCompactPromptCount, newMessagesFromId])
  const compactMessages = useMemo(
    () => messages.slice(compactHistoryWindow.startIndex),
    [messages, compactHistoryWindow.startIndex]
  )
  const compactLastPlanMessageIndex = remapIndexForWindow(
    lastPlanMessageIndex,
    compactHistoryWindow.startIndex
  )
  const handleRevealOlderCompactPrompts = useCallback(() => {
    setRevealedCompactPrompts({
      key: compactScopeKey,
      count: visibleCompactPromptCount + REVEAL_PROMPT_BATCH,
    })
  }, [compactScopeKey, visibleCompactPromptCount])

  // Virtualizer for message list - always use virtualization for consistent performance
  // Even small conversations benefit from virtualization when messages have heavy content
  // Note: MainWindowContent handles the case when no worktree is selected
  if (!activeWorktreePath || !activeWorktreeId) {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        Select a worktree to start chatting
      </div>
    )
  }

  const isTerminalPrimarySurface =
    (primarySurface === 'terminal' ||
      session?.primary_surface === 'terminal') &&
    !!activeSessionId &&
    !!sessionTerminalId
  const isPersistedTerminalSurface =
    !isSessionSwitching &&
    session?.id === activeSessionId &&
    session?.primary_surface === 'terminal'
  const isTerminalAwaitingReconnect =
    isPersistedTerminalSurface && !sessionTerminalId
  const canReconnectTerminal = session ? canReconnectSession(session) : false
  const handleChooseNativeSession = () => {
    useUIStore.getState().openNewSessionModeModal({
      worktreeId: activeWorktreeId,
      worktreePath: activeWorktreePath,
      origin: sessionModalOpen ? 'modal' : 'chat',
    })
  }

  const content = (
    <ErrorBoundary
      resetKeys={[activeWorktreeId]}
      onError={(error, errorInfo) => {
        logger.error('ChatWindow crashed', {
          error: error.message,
          stack: error.stack,
        })
        saveCrashState(
          { activeWorktreeId, activeSessionId },
          {
            error: error.message,
            stack: error.stack ?? '',
            componentStack: errorInfo.componentStack ?? undefined,
          }
        ).catch(() => {
          /* noop */
        })
      }}
      fallbackRender={({ error, resetErrorBoundary }) => (
        <ChatErrorFallback
          error={error}
          resetErrorBoundary={resetErrorBoundary}
          activeWorktreeId={activeWorktreeId}
        />
      )}
    >
      <div
        data-chat-session-id={activeSessionId}
        className="flex h-full w-full min-w-0 flex-col overflow-hidden"
      >
        {/* Full chat view: the session window has its own header (#84). */}
        {!isModal && (
          <ToolbarContent
            actions={
              <>
                {activeWorktreeId && (
                  <SessionTodoToggle
                    session={session}
                    worktreeId={activeWorktreeId}
                  />
                )}
                <SessionGraphToggle session={session} />
              </>
            }
          />
        )}
        <ReviewMethodModal
          open={reviewMethodModalOpen}
          onOpenChange={setReviewMethodModalOpen}
          onAiReview={handleReview}
          onCodeRabbitCliReview={handleCodeRabbitReview}
          onCodeRabbitPrReview={handleCodeRabbitPrReview}
          codeRabbitPrAvailable={Boolean(worktree?.pr_number)}
        />
        {isTerminalPrimarySurface ? (
          <FullScreenTerminalSurface
            worktreeId={activeWorktreeId}
            worktreePath={activeWorktreePath}
            sessionId={activeSessionId}
            terminalId={sessionTerminalId}
          />
        ) : isTerminalAwaitingReconnect ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <div className="flex max-w-md flex-col items-center gap-3 text-center">
              {canReconnectTerminal && !terminalReconnectError ? (
                <>
                  <Loader2 className="size-5 animate-spin text-muted-foreground" />
                  <div className="text-sm font-medium">
                    Reconnecting terminal session…
                  </div>
                </>
              ) : (
                <>
                  <div className="text-sm font-medium">
                    Terminal session needs to be reconnected
                  </div>
                  <div className="text-xs leading-5 text-muted-foreground">
                    {terminalReconnectError ??
                      'This older session has no saved native CLI resume ID. Choose the matching native session to continue it safely.'}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleChooseNativeSession}
                  >
                    Choose native session
                  </Button>
                </>
              )}
            </div>
          </div>
        ) : showReviewFullWidth && activeSessionId ? (
          <div className="flex-1 min-h-0">
            <ReviewResultsPanel
              sessionId={activeSessionId}
              isReviewing={isCodeReviewLoadingPanel}
              onSendFix={handleReviewFix}
            />
          </div>
        ) : (
          <ResizablePanelGroup
            direction="horizontal"
            className="min-h-0 flex-1"
          >
            <ResizablePanel
              id="chat-main"
              order={1}
              defaultSize={100}
              minSize={isMobile ? 0 : 40}
              className="min-h-0"
            >
              <ResizablePanelGroup
                direction="vertical"
                className="h-full min-h-0"
              >
                <ResizablePanel
                  defaultSize={terminalVisible ? 70 : 100}
                  minSize={isMobile || isModal ? 0 : 30}
                  className="min-h-0"
                >
                  <div className="flex h-full min-h-0 flex-col">
                    {/* Messages area */}
                    <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
                      {/* Session badges - absolute positioned to avoid covering content */}
                      {(lastActiveLabel || sessionLabel) && (
                        <div className="absolute top-2 right-4 z-20 flex items-center gap-1.5">
                          {lastActiveLabel && (
                            <span className="inline-flex items-center rounded-md bg-muted/60 px-2 py-0.5 text-xs text-muted-foreground">
                              Last active {lastActiveLabel}
                            </span>
                          )}
                          {sessionLabel && (
                            <span
                              className="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium"
                              style={{
                                backgroundColor: sessionLabel.color,
                                color: getLabelTextColor(sessionLabel.color),
                              }}
                            >
                              {sessionLabel.name}
                            </span>
                          )}
                        </div>
                      )}
                      {deferredSessionId && (
                        <ChatSearchBar
                          key={deferredSessionId}
                          sessionId={deferredSessionId}
                          scrollContainerRef={scrollViewportRef}
                        />
                      )}
                      {/* Bottom fade gradient so messages don't hard-cut at the input area */}
                      <div className="pointer-events-none absolute bottom-0 left-0 right-0 z-10 h-8 bg-gradient-to-b from-transparent to-background" />
                      <ScrollArea
                        className="h-full w-full"
                        viewportRef={scrollViewportRef}
                        viewportClassName="will-change-scroll"
                        onScroll={handleScroll}
                      >
                        <div className="mx-auto max-w-7xl px-4 pt-4 pb-6 md:px-6 min-w-0 w-full">
                          <div
                            className="select-text space-y-4 font-mono text-sm min-w-0 break-words overflow-x-hidden"
                            // Suppress browser default menu on empty thread chrome
                            // (gaps/padding). Message rows provide a custom menu.
                            // Leave native menus alone for form fields.
                            onContextMenu={event => {
                              const target = event.target
                              if (
                                target instanceof HTMLElement &&
                                target.closest(
                                  'input, textarea, select, [contenteditable="true"]'
                                )
                              ) {
                                return
                              }
                              event.preventDefault()
                            }}
                          >
                            {/* Debug info (enabled via Settings → Experimental → Debug mode) */}
                            {preferences?.debug_mode_enabled &&
                              activeWorktreeId &&
                              activeWorktreePath &&
                              activeSessionId && (
                                <div className="text-[0.625rem] text-muted-foreground/50 bg-muted/30 rounded font-mono">
                                  <SessionDebugPanel
                                    worktreeId={activeWorktreeId}
                                    worktreePath={activeWorktreePath}
                                    sessionId={activeSessionId}
                                    selectedModel={selectedModel}
                                    selectedProvider={selectedProvider}
                                    selectedBackend={selectedBackend}
                                    onFileClick={setViewingFilePath}
                                  />
                                </div>
                              )}
                            {/* Setup script running indicator */}
                            {worktree?.setup_script &&
                              worktree.setup_success == null &&
                              !setupScriptResult &&
                              isFirstSession &&
                              !isSetupScriptDismissed && (
                                <div className="my-2 flex items-center gap-2 rounded border border-muted bg-muted/30 px-3 py-2 font-mono text-sm text-muted-foreground">
                                  <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                                  <span>
                                    Running setup script:{' '}
                                    <code className="rounded bg-muted px-1 py-0.5">
                                      {worktree.setup_script}
                                    </code>
                                  </span>
                                </div>
                              )}
                            {/* Setup script output from jean.json */}
                            {setupScriptResult &&
                              activeWorktreeId &&
                              isFirstSession &&
                              !isSetupScriptDismissed && (
                                <SetupScriptOutput
                                  result={setupScriptResult}
                                  onDismiss={() =>
                                    dismissSetupScript(activeWorktreeId)
                                  }
                                  onDebug={() =>
                                    requestDebugSession({
                                      kind: 'setup-script',
                                      worktreeId: activeWorktreeId,
                                      command: setupScriptResult.script,
                                      workdir: setupScriptResult.worktreePath,
                                      output: setupScriptResult.output,
                                    })
                                  }
                                />
                              )}
                            <CodexGoalBanner
                              sessionId={activeSessionId ?? null}
                              worktreeId={activeWorktreeId ?? null}
                              worktreePath={activeWorktreePath ?? null}
                              isCodexBackend={isCodexBackend}
                            />
                            {session?.id === activeSessionId && (
                              <SessionOriginBanner
                                startedBySessionId={
                                  session?.started_by_session_id
                                }
                                forkedFromSessionId={
                                  session?.forked_from_session_id
                                }
                              />
                            )}
                            {isLoading ||
                            isSessionsLoading ||
                            isSessionSwitching ||
                            (sessionError && !session) ? (
                              <div className="flex justify-center">
                                <LoadingState
                                  key={deferredSessionId ?? 'none'}
                                  subject="session"
                                  error={session ? null : sessionError}
                                  onRetry={() =>
                                    Promise.all([
                                      isSessionsLoading && activeWorktreeId
                                        ? retryQuery(
                                            queryClient,
                                            chatQueryKeys.sessions(
                                              activeWorktreeId
                                            )
                                          )
                                        : null,
                                      deferredSessionId
                                        ? retryQuery(
                                            queryClient,
                                            chatQueryKeys.session(
                                              deferredSessionId
                                            )
                                          )
                                        : null,
                                    ])
                                  }
                                />
                              </div>
                            ) : (
                              <>
                                {messages.length === 0 &&
                                  !isSending &&
                                  activeSessionId && (
                                    <RecentContexts
                                      sessionId={activeSessionId}
                                      queryClient={queryClient}
                                      projectId={worktree?.project_id}
                                    />
                                  )}
                                {preferences?.compact_chat_view_enabled ? (
                                  <CompactMessageList
                                    ref={virtualizedListRef}
                                    messages={compactMessages}
                                    scrollContainerRef={scrollViewportRef}
                                    totalMessages={compactMessages.length}
                                    lastPlanMessageIndex={
                                      compactLastPlanMessageIndex
                                    }
                                    sessionId={deferredSessionId ?? ''}
                                    worktreePath={activeWorktreePath ?? ''}
                                    worktreeId={activeWorktreeId ?? null}
                                    approveShortcut={approveShortcut}
                                    approveShortcutYolo={approveShortcutYolo}
                                    approveShortcutClearContext={
                                      approveShortcutClearContext
                                    }
                                    approveShortcutClearContextBuild={
                                      approveShortcutClearContextBuild
                                    }
                                    approveButtonRef={approveButtonRef}
                                    isSending={isSending}
                                    onPlanApproval={
                                      isCursorBackend
                                        ? handleClearContextApprovalBuild
                                        : handlePlanApproval
                                    }
                                    onPlanApprovalYolo={
                                      isCursorBackend
                                        ? handleClearContextApproval
                                        : handlePlanApprovalYolo
                                    }
                                    onClearContextApproval={
                                      handleClearContextApproval
                                    }
                                    onClearContextApprovalBuild={
                                      handleClearContextApprovalBuild
                                    }
                                    onWorktreeBuildApproval={
                                      canBuildInWorktree
                                        ? handleWorktreeBuildApproval
                                        : undefined
                                    }
                                    onWorktreeYoloApproval={
                                      canBuildInWorktree
                                        ? handleWorktreeYoloApproval
                                        : undefined
                                    }
                                    onQuestionAnswer={
                                      handleResolvedQuestionAnswer
                                    }
                                    onQuestionSkip={handleResolvedQuestionSkip}
                                    onFileClick={setViewingFilePath}
                                    onFixFinding={handleFixFinding}
                                    onFixAllFindings={handleFixAllFindings}
                                    isQuestionAnswered={isQuestionAnswered}
                                    getSubmittedAnswers={getSubmittedAnswers}
                                    areQuestionsSkipped={areQuestionsSkipped}
                                    isFindingFixed={isFindingFixed}
                                    onCopyToInput={handleCopyToInput}
                                    shouldScrollToBottom={
                                      isAtBottom &&
                                      !findBarHoldsMatch &&
                                      !holdForNewMessages
                                    }
                                    onScrollToBottomHandled={
                                      handleScrollToBottomHandled
                                    }
                                    completedDurationMs={completedDurationMs}
                                    hasOlderOnDisk={!zenMode && hasOlderOnDisk}
                                    isLoadingOlder={loadOlderMessages.isPending}
                                    onLoadOlderRuns={
                                      zenMode ? undefined : handleLoadOlderRuns
                                    }
                                    loadedRunStartIndex={loadedRunStartIndex}
                                    newMessagesFromId={newMessagesFromId}
                                    hiddenPromptCount={
                                      zenMode
                                        ? 0
                                        : compactHistoryWindow.hiddenPromptCount
                                    }
                                    onRevealOlderPrompts={
                                      zenMode
                                        ? undefined
                                        : handleRevealOlderCompactPrompts
                                    }
                                  />
                                ) : (
                                  <VirtualizedMessageList
                                    ref={virtualizedListRef}
                                    messages={messages}
                                    scrollContainerRef={scrollViewportRef}
                                    totalMessages={messages.length}
                                    lastPlanMessageIndex={lastPlanMessageIndex}
                                    sessionId={deferredSessionId ?? ''}
                                    worktreePath={activeWorktreePath ?? ''}
                                    worktreeId={activeWorktreeId ?? null}
                                    approveShortcut={approveShortcut}
                                    approveShortcutYolo={approveShortcutYolo}
                                    approveShortcutClearContext={
                                      approveShortcutClearContext
                                    }
                                    approveShortcutClearContextBuild={
                                      approveShortcutClearContextBuild
                                    }
                                    approveButtonRef={approveButtonRef}
                                    isSending={isSending}
                                    onPlanApproval={
                                      isCursorBackend
                                        ? handleClearContextApprovalBuild
                                        : handlePlanApproval
                                    }
                                    onPlanApprovalYolo={
                                      isCursorBackend
                                        ? handleClearContextApproval
                                        : handlePlanApprovalYolo
                                    }
                                    onClearContextApproval={
                                      handleClearContextApproval
                                    }
                                    onClearContextApprovalBuild={
                                      handleClearContextApprovalBuild
                                    }
                                    onWorktreeBuildApproval={
                                      canBuildInWorktree
                                        ? handleWorktreeBuildApproval
                                        : undefined
                                    }
                                    onWorktreeYoloApproval={
                                      canBuildInWorktree
                                        ? handleWorktreeYoloApproval
                                        : undefined
                                    }
                                    onQuestionAnswer={
                                      handleResolvedQuestionAnswer
                                    }
                                    onQuestionSkip={handleResolvedQuestionSkip}
                                    onFileClick={setViewingFilePath}
                                    onFixFinding={handleFixFinding}
                                    onFixAllFindings={handleFixAllFindings}
                                    isQuestionAnswered={isQuestionAnswered}
                                    getSubmittedAnswers={getSubmittedAnswers}
                                    areQuestionsSkipped={areQuestionsSkipped}
                                    isFindingFixed={isFindingFixed}
                                    onCopyToInput={handleCopyToInput}
                                    shouldScrollToBottom={
                                      isAtBottom &&
                                      !findBarHoldsMatch &&
                                      !holdForNewMessages
                                    }
                                    onScrollToBottomHandled={
                                      handleScrollToBottomHandled
                                    }
                                    completedDurationMs={completedDurationMs}
                                    hasOlderOnDisk={hasOlderOnDisk}
                                    isLoadingOlder={loadOlderMessages.isPending}
                                    onLoadOlderRuns={handleLoadOlderRuns}
                                    loadedRunStartIndex={loadedRunStartIndex}
                                    newMessagesFromId={newMessagesFromId}
                                  />
                                )}
                              </>
                            )}
                            {/* Streaming response + elapsed timer in one wrapper to avoid space-y-4 gap */}
                            {isSending && activeSessionId && (
                              <div>
                                {(streamingDisplay.contentBlocks.length > 0 ||
                                  streamingDisplay.toolCalls.length > 0 ||
                                  streamingContent.trim().length > 0) &&
                                  (preferences?.compact_chat_view_enabled ? (
                                    <CompactStreamingTicker
                                      sessionId={activeSessionId}
                                      contentBlocks={
                                        streamingDisplay.contentBlocks
                                      }
                                      toolCalls={streamingDisplay.toolCalls}
                                      streamingContent={streamingContent}
                                      onQuestionAnswer={
                                        handleResolvedQuestionAnswer
                                      }
                                      onQuestionSkip={
                                        handleResolvedQuestionSkip
                                      }
                                      onFileClick={setViewingFilePath}
                                      worktreePath={activeWorktreePath}
                                      isQuestionAnswered={isQuestionAnswered}
                                      getSubmittedAnswers={getSubmittedAnswers}
                                      areQuestionsSkipped={areQuestionsSkipped}
                                      onCopySteeredText={handleCopySteeredText}
                                    />
                                  ) : (
                                    <StreamingMessage
                                      sessionId={activeSessionId}
                                      contentBlocks={
                                        streamingDisplay.contentBlocks
                                      }
                                      toolCalls={streamingDisplay.toolCalls}
                                      streamingContent={streamingContent}
                                      onQuestionAnswer={
                                        handleResolvedQuestionAnswer
                                      }
                                      onQuestionSkip={
                                        handleResolvedQuestionSkip
                                      }
                                      onFileClick={setViewingFilePath}
                                      worktreePath={activeWorktreePath}
                                      isQuestionAnswered={isQuestionAnswered}
                                      getSubmittedAnswers={getSubmittedAnswers}
                                      areQuestionsSkipped={areQuestionsSkipped}
                                      onCopySteeredText={handleCopySteeredText}
                                    />
                                  ))}
                                <StreamingStatusBar
                                  isSending={isSending}
                                  awaitingAnswer={runAwaitsAnswer}
                                  sendStartedAt={sendStartedAt}
                                  streamingExecutionMode={
                                    streamingExecutionMode
                                  }
                                  restoredRunStatus={
                                    !isSending &&
                                    !isWaitingForInput &&
                                    !hasPendingQuestions &&
                                    !isSessionReviewing
                                      ? session?.last_run_status
                                      : undefined
                                  }
                                  restoredExecutionMode={
                                    session?.last_run_execution_mode
                                  }
                                />
                              </div>
                            )}

                            {/* Permission approval UI - shown when tools require approval (never in yolo mode) */}
                            {showPermissionApproval && activeSessionId && (
                              <PermissionApproval
                                sessionId={activeSessionId}
                                denials={pendingDenials}
                                onApprove={handlePermissionApproval}
                                onApproveYolo={handlePermissionApprovalYolo}
                                onDeny={handlePermissionDeny}
                              />
                            )}

                            {activeCodexCommandApprovalRequest && (
                              <CodexCommandApprovalRequestCard
                                request={activeCodexCommandApprovalRequest}
                                onApprove={() =>
                                  handleCodexCommandApproval(
                                    activeCodexCommandApprovalRequest,
                                    'accept'
                                  )
                                }
                                onApproveYolo={() => {
                                  // Prefer acceptForSession when Codex allows it;
                                  // otherwise accept once and Jean auto-approves
                                  // residual prompts after promoting to YOLO (#626).
                                  const decision = resolveCodexYoloDecision(
                                    activeCodexCommandApprovalRequest.available_decisions
                                  )
                                  handleCodexCommandApproval(
                                    activeCodexCommandApprovalRequest,
                                    decision,
                                    true
                                  )
                                }}
                                onDecline={() =>
                                  handleCodexCommandApproval(
                                    activeCodexCommandApprovalRequest,
                                    'decline'
                                  )
                                }
                                onCancel={() =>
                                  handleCodexCommandApproval(
                                    activeCodexCommandApprovalRequest,
                                    'cancel'
                                  )
                                }
                              />
                            )}

                            {activeCodexPermissionRequest && (
                              <CodexPermissionsRequest
                                request={activeCodexPermissionRequest}
                                onGrant={scope =>
                                  handleCodexPermissionRequest(
                                    activeCodexPermissionRequest,
                                    scope
                                  )
                                }
                                onDecline={() =>
                                  handleCodexPermissionRequestDecline(
                                    activeCodexPermissionRequest
                                  )
                                }
                              />
                            )}

                            {activeOpencodePermissionRequest && (
                              <OpenCodePermissionsRequest
                                request={activeOpencodePermissionRequest}
                                onOnce={() =>
                                  handleOpencodePermissionReply(
                                    activeOpencodePermissionRequest,
                                    'once'
                                  )
                                }
                                onAlways={() =>
                                  handleOpencodePermissionReply(
                                    activeOpencodePermissionRequest,
                                    'always'
                                  )
                                }
                                onReject={() =>
                                  handleOpencodePermissionReply(
                                    activeOpencodePermissionRequest,
                                    'reject'
                                  )
                                }
                              />
                            )}

                            {activeCodexUserInputRequest &&
                              !hasInlineCodexUserInput &&
                              activeCodexUserInputQuestions.length > 0 && (
                                <AskUserQuestion
                                  toolCallId={
                                    activeCodexUserInputToolCallId as string
                                  }
                                  questions={activeCodexUserInputQuestions}
                                  onSubmit={(_toolCallId, answers) =>
                                    handleCodexUserInputAnswer(
                                      activeCodexUserInputRequest,
                                      answers
                                    )
                                  }
                                  onSkip={() =>
                                    handleCodexUserInputAnswer(
                                      activeCodexUserInputRequest,
                                      []
                                    )
                                  }
                                  isSkipped={false}
                                />
                              )}

                            {activeCodexMcpElicitationRequest && (
                              <CodexMcpElicitationRequestCard
                                request={activeCodexMcpElicitationRequest}
                                onAccept={(content, meta) =>
                                  handleCodexMcpElicitationAccept(
                                    activeCodexMcpElicitationRequest,
                                    content,
                                    meta
                                  )
                                }
                                onDecline={() =>
                                  handleCodexMcpElicitationDecline(
                                    activeCodexMcpElicitationRequest
                                  )
                                }
                                onCancel={() =>
                                  handleCodexMcpElicitationCancel(
                                    activeCodexMcpElicitationRequest
                                  )
                                }
                              />
                            )}

                            {activeCodexDynamicToolCallRequest && (
                              <CodexDynamicToolCallRequestCard
                                request={activeCodexDynamicToolCallRequest}
                                onRespondUnsupported={() =>
                                  handleCodexDynamicToolCallUnsupported(
                                    activeCodexDynamicToolCallRequest
                                  )
                                }
                              />
                            )}
                          </div>
                        </div>
                      </ScrollArea>

                      {/* Floating scroll buttons */}
                      <FloatingButtons
                        showApproveButton={hasPendingPlanApproval}
                        showFindingsButton={!areFindingsVisible}
                        isAtBottom={isAtBottom || messages.length === 0}
                        hasNewMessages={newMessagesFromId !== null}
                        isSending={isSending}
                        approveShortcut={approveShortcut}
                        buildDefaultModelLabel={buildNewContextLabel}
                        yoloDefaultModelLabel={yoloNewContextLabel}
                        onApprove={floatingApprove}
                        onYoloApprove={floatingYoloApprove}
                        onClearContextBuildApprove={
                          floatingClearContextBuildApprove
                        }
                        onClearContextApprove={floatingClearContextApprove}
                        onWorktreeBuildApprove={
                          canBuildInWorktree
                            ? floatingWorktreeBuildApprove
                            : undefined
                        }
                        onWorktreeYoloApprove={
                          canBuildInWorktree
                            ? floatingWorktreeYoloApprove
                            : undefined
                        }
                        onScrollToFindings={scrollToFindings}
                        onScrollToBottom={scrollToBottom}
                      />
                    </div>

                    {/* Claude stopped the last run at the usage limit */}
                    {session?.last_run_limit_hit && !isSending && (
                      <LimitHitBanner
                        limit={session.last_run_limit_hit}
                        accountLabel={claudeAccountLabel(
                          preferences,
                          session.claude_account_id
                        )}
                        onResume={handleResumeWithContinue}
                        onResumeWithMessage={handleResumeWithMessage}
                      />
                    )}

                    {/* The last run ended with an error; offers a retry */}
                    {session?.last_run_error && !isSending && (
                      <RunErrorBanner
                        error={session.last_run_error}
                        failedPrompt={failedPrompt?.content}
                        onResume={handleResumeWithContinue}
                        onResumeWithMessage={handleResumeWithMessage}
                        onEditFailedPrompt={handleEditFailedPrompt}
                        onRetry={handleRetryFailedSend}
                        onLogin={handleRunErrorLogin}
                      />
                    )}

                    {/* Error banner - shows when request fails (until the
                        persisted run error above takes over) */}
                    {currentError && !session?.last_run_error && (
                      <ErrorBanner
                        error={currentError}
                        onDismiss={() =>
                          activeSessionId && setError(activeSessionId, null)
                        }
                      />
                    )}

                    {/* Input container - full width, centered content */}
                    <div ref={setChatInputAreaNode} className="bg-background">
                      <div className="mx-auto max-w-7xl">
                        <div
                          ref={setChatComposerNode}
                          data-chat-composer=""
                          // Same side space as the messages (md:px-6), also when
                          // the column is narrower than max-w-3xl (file browser
                          // open, small window): mx-auto alone left it flush.
                          className="relative md:mx-auto md:mb-3 md:w-[calc(100%-3rem)] md:max-w-3xl xl:max-w-4xl"
                        >
                          {/* Here, not in the message list: it stays in view
                              while the chat scrolls (#124) */}
                          <ScheduledBanner
                            sessionId={activeSessionId ?? null}
                          />
                          {/* Follow-up list: above the composer when the side
                              column has no room (sheet on phones) */}
                          {activeSessionId &&
                            followUpsPlacement === 'above' && (
                              <FollowUpsPanel
                                open={followUpsOpen}
                                onOpenChange={setFollowUpsOpen}
                                items={followUps}
                                isSessionBusy={isSending}
                                onEdit={handleEditFollowUps}
                                onUse={handleUseFollowUp}
                                onQueue={handleQueueFollowUp}
                              />
                            )}
                          {/* Prompts the backend does not hold (prompt outbox) */}
                          {activeSessionId && (
                            <UnsentPrompts
                              sessionId={activeSessionId}
                              onSendAgain={handleSendUnsent}
                              missingMessages={missing.visible}
                            />
                          )}
                          {missing.visible && !missing.offline && session && (
                            <MissingMessagesNotice
                              key={session.id}
                              session={session}
                              hostRunStartedAt={
                                sessionsData?.sessions.find(
                                  s => s.id === session.id
                                )?.last_run_started_at
                              }
                              error={sessionError}
                            />
                          )}
                          {/* Queued prompts - rendered as an extension above the chat input */}
                          {activeSessionId &&
                            currentQueuedMessages.length > 0 && (
                              <QueuedPromptsPanel
                                key={activeSessionId}
                                sessionId={activeSessionId}
                                messages={currentQueuedMessages}
                                isSessionBusy={isSending || isWaitingForInput}
                                onRemove={handleRemoveQueuedMessage}
                                onSendNow={handleSendQueuedNow}
                                onEdit={handleEditQueuedMessage}
                              />
                            )}
                          {/* Input area - unified container with textarea and toolbar */}
                          <form
                            ref={formRef}
                            onSubmit={handleSubmit}
                            className={cn(
                              'relative overflow-hidden border-t border-border bg-card transition-[background-color,box-shadow] duration-150 md:rounded-lg md:border',
                              activeSessionId &&
                                currentQueuedMessages.length > 0 &&
                                'md:rounded-t-none',
                              isDragging &&
                                'ring-2 ring-primary ring-inset bg-primary/5'
                            )}
                            style={
                              isMobile && !keyboardOpen
                                ? { paddingBottom: 'var(--safe-area-bottom)' }
                                : undefined
                            }
                          >
                            {/* Pending file preview (@ mentions) */}
                            <FilePreview
                              files={currentPendingFiles}
                              onRemove={handleRemovePendingFile}
                              rootPath={activeWorktreePath}
                            />

                            {/* Pending image preview */}
                            <ImagePreview
                              images={currentPendingImages}
                              onRemove={handleRemovePendingImage}
                            />

                            {/* Pending text file preview */}
                            <TextFilePreview
                              textFiles={currentPendingTextFiles}
                              onRemove={handleRemovePendingTextFile}
                              sessionId={activeSessionId}
                            />

                            {/* Pending skills preview */}
                            {currentPendingSkills.length > 0 && (
                              <div className="px-4 md:px-6 pt-2 flex flex-wrap gap-2">
                                {currentPendingSkills.map(skill => (
                                  <SkillBadge
                                    key={skill.id}
                                    skill={skill}
                                    onRemove={() =>
                                      handleRemovePendingSkill(skill.id)
                                    }
                                  />
                                ))}
                              </div>
                            )}

                            {/* Task widget - inline fallback for narrow screens */}
                            {!zenMode &&
                              activeTodos.length > 0 &&
                              (dismissedTodoMessageId === null ||
                                (todoSourceMessageId !== null &&
                                  todoSourceMessageId !==
                                    dismissedTodoMessageId)) && (
                                <div
                                  className={
                                    terminalPanelOpen
                                      ? 'px-4 md:px-6 pt-2'
                                      : 'px-4 md:px-6 pt-2 xl:hidden'
                                  }
                                >
                                  <TodoWidget
                                    todos={normalizeTodosForDisplay(
                                      activeTodos,
                                      isFromStreaming
                                    )}
                                    isStreaming={isSending}
                                    onClose={() =>
                                      setDismissedTodoMessageId(
                                        todoSourceMessageId ?? '__streaming__'
                                      )
                                    }
                                  />
                                </div>
                              )}

                            {/* Agent widget - inline fallback for narrow screens */}
                            {!zenMode &&
                              activeAgents.length > 0 &&
                              (dismissedAgentMessageId === null ||
                                (agentSourceMessageId !== null &&
                                  agentSourceMessageId !==
                                    dismissedAgentMessageId)) && (
                                <div
                                  className={
                                    terminalPanelOpen
                                      ? 'px-4 md:px-6 pt-2'
                                      : 'px-4 md:px-6 pt-2 xl:hidden'
                                  }
                                >
                                  <AgentWidget
                                    agents={activeAgents}
                                    isStreaming={agentIsFromStreaming}
                                    onClose={() =>
                                      setDismissedAgentMessageId(
                                        agentSourceMessageId ?? '__streaming__'
                                      )
                                    }
                                  />
                                </div>
                              )}

                            <div
                              className={cn(
                                zenMode && 'flex items-center overflow-hidden',
                                zenMode && 'max-h-20'
                              )}
                            >
                              {/* Textarea section */}
                              <div
                                className={cn(
                                  'px-4 pt-3 pb-2 md:px-6',
                                  zenMode && 'min-w-0 flex-1'
                                )}
                              >
                                <ChatInput
                                  activeSessionId={activeSessionId}
                                  activeWorktreePath={activeWorktreePath}
                                  activeProjectId={worktree?.project_id ?? null}
                                  isSending={isSending}
                                  executionMode={executionMode}
                                  canSwitchBackendWithTab={
                                    (session?.messages?.length ?? 0) === 0
                                  }
                                  focusChatShortcut={focusChatShortcut}
                                  onSubmit={handleSubmit}
                                  onCancel={handleCancel}
                                  onSwitchBackendWithTab={
                                    handleTabBackendSwitch
                                  }
                                  onCommandExecute={handleCommandExecute}
                                  onHasValueChange={setHasInputValue}
                                  onSteerModifierChange={setSteerModifierActive}
                                  onRegisterClearHandler={(
                                    handler: (() => void) | null
                                  ) => {
                                    clearChatInputStateRef.current = handler
                                  }}
                                  onRegisterAttachHandler={handler => {
                                    triggerChatAttachRef.current = handler
                                  }}
                                  formRef={formRef}
                                  inputRef={inputRef}
                                  installedBackends={installedBackends}
                                  selectedBackend={selectedBackend}
                                />
                              </div>

                              {/* Bottom toolbar */}
                              {zenMode ? (
                                <div className="flex shrink-0 items-center gap-1 pr-3">
                                  <SendCancelButton
                                    isSending={isSending}
                                    canSend={
                                      hasInputValue || hasPendingAttachments
                                    }
                                    willSteer={
                                      isBackendAutoSteerEnabled(
                                        selectedBackend,
                                        preferences
                                      ) ||
                                      (steerModifierActive &&
                                        isSteerCapableBackend(selectedBackend))
                                    }
                                    steerWithModifier={
                                      steerModifierActive &&
                                      !isBackendAutoSteerEnabled(
                                        selectedBackend,
                                        preferences
                                      )
                                    }
                                    queuedMessageCount={
                                      currentQueuedMessages.length
                                    }
                                    onCancel={handleCancel}
                                  />
                                  <ArtifactsButton count={artifactCount} />
                                  <FollowUpsButton
                                    openCount={openFollowUpCount}
                                    open={followUpsOpen}
                                    onToggle={handleToggleFollowUps}
                                    shortcut={followUpsShortcut}
                                  />
                                </div>
                              ) : (
                                <div className={cn(zenMode && 'shrink-0')}>
                                  <ChatToolbar
                                    isSending={isSending}
                                    hasPendingQuestions={hasPendingQuestions}
                                    hasPendingAttachments={
                                      hasPendingAttachments
                                    }
                                    hasInputValue={hasInputValue}
                                    executionMode={executionMode}
                                    selectedBackend={selectedBackend}
                                    sessionHasMessages={
                                      (session?.messages?.length ?? 0) > 0
                                    }
                                    selectedModel={selectedModel}
                                    selectedProvider={selectedProvider}
                                    providerLocked={
                                      (session?.messages?.length ?? 0) > 0
                                    }
                                    selectedThinkingLevel={
                                      selectedThinkingLevel
                                    }
                                    selectedEffortLevel={selectedEffortLevel}
                                    useAdaptiveThinking={
                                      useAdaptiveThinkingFlag
                                    }
                                    hideThinkingLevel={hideThinkingLevel}
                                    baseBranch={
                                      gitStatus?.base_branch ??
                                      worktree?.base_branch ??
                                      'main'
                                    }
                                    baseRemote={
                                      gitStatus?.base_remote ??
                                      worktree?.base_remote
                                    }
                                    uncommittedAdded={uncommittedAdded}
                                    uncommittedRemoved={uncommittedRemoved}
                                    branchDiffAdded={branchDiffAdded}
                                    branchDiffRemoved={branchDiffRemoved}
                                    prUrl={worktree?.pr_url}
                                    prNumber={worktree?.pr_number}
                                    displayStatus={displayStatus}
                                    checkStatus={checkStatus}
                                    mergeableStatus={mergeableStatus}
                                    activeWorktreePath={activeWorktreePath}
                                    worktreeId={activeWorktreeId ?? null}
                                    activeSessionId={activeSessionId}
                                    projectId={worktree?.project_id}
                                    runScripts={runScripts}
                                    loadedIssueContexts={
                                      loadedIssueContexts ?? []
                                    }
                                    loadedPRContexts={loadedPRContexts ?? []}
                                    loadedSecurityContexts={
                                      loadedSecurityContexts ?? []
                                    }
                                    loadedAdvisoryContexts={
                                      loadedAdvisoryContexts ?? []
                                    }
                                    loadedLinearContexts={
                                      loadedLinearContexts ?? []
                                    }
                                    loadedSentryContexts={
                                      loadedSentryContexts ?? []
                                    }
                                    attachedSavedContexts={
                                      attachedSavedContexts ?? []
                                    }
                                    onOpenMagicModal={handleOpenMagicModal}
                                    onSaveContext={handleSaveContext}
                                    onLoadContext={handleLoadContext}
                                    onCommit={handleCommit}
                                    onCommitAndPush={
                                      handleCommitAndPushWithPicker
                                    }
                                    onOpenPr={handleOpenPr}
                                    onReview={() =>
                                      setReviewMethodModalOpen(true)
                                    }
                                    onMerge={handleMerge}
                                    onMergePr={handleMergePr}
                                    onResolvePrConflicts={
                                      handleResolvePrConflicts
                                    }
                                    onBackendModelChange={
                                      handleToolbarBackendModelChange
                                    }
                                    onResolveConflicts={handleResolveConflicts}
                                    hasOpenPr={Boolean(
                                      worktree?.pr_number || worktree?.pr_url
                                    )}
                                    onSetDiffRequest={setDiffRequest}
                                    installedBackends={installedBackends}
                                    onModelChange={handleToolbarModelChange}
                                    onProviderChange={
                                      handleToolbarProviderChange
                                    }
                                    customCliProfiles={
                                      preferences?.custom_cli_profiles ?? []
                                    }
                                    customCodexProviders={
                                      preferences?.custom_codex_providers ?? []
                                    }
                                    onThinkingLevelChange={
                                      handleToolbarThinkingLevelChange
                                    }
                                    onEffortLevelChange={
                                      handleToolbarEffortLevelChange
                                    }
                                    onSetExecutionMode={
                                      handleToolbarSetExecutionMode
                                    }
                                    onAttach={() =>
                                      triggerChatAttachRef.current?.()
                                    }
                                    onCancel={handleCancel}
                                    onSchedule={handleSchedule}
                                    willSteer={
                                      isBackendAutoSteerEnabled(
                                        selectedBackend,
                                        preferences
                                      ) ||
                                      (steerModifierActive &&
                                        isSteerCapableBackend(selectedBackend))
                                    }
                                    steerWithModifier={
                                      steerModifierActive &&
                                      !isBackendAutoSteerEnabled(
                                        selectedBackend,
                                        preferences
                                      )
                                    }
                                    queuedMessageCount={
                                      currentQueuedMessages.length
                                    }
                                    followUpCount={openFollowUpCount}
                                    followUpsOpen={followUpsOpen}
                                    onToggleFollowUps={handleToggleFollowUps}
                                    followUpsShortcut={followUpsShortcut}
                                    artifactCount={artifactCount}
                                    availableMcpServers={availableMcpServers}
                                    enabledMcpServers={enabledMcpServers}
                                    onToggleMcpServer={handleToggleMcpServer}
                                    onOpenProjectSettings={
                                      handleOpenProjectSettings
                                    }
                                    onRunCommand={handleRunCommand}
                                    packageScripts={packageScripts}
                                    favoritePackageScripts={
                                      favoritePackageScripts
                                    }
                                    onRunPackageScript={handleRunPackageScript}
                                    onToggleFavoritePackageScript={
                                      handleToggleFavoritePackageScript
                                    }
                                  />
                                </div>
                              )}
                            </div>
                          </form>

                          {/* Side column beside the chat: the follow-up list when
                              there is room (#66), Tasks + Agents on wide screens */}
                          {((activeSessionId &&
                            followUpsOpen &&
                            followUpsPlacement === 'beside') ||
                            (!zenMode &&
                              !terminalPanelOpen &&
                              (activeTodos.length > 0 ||
                                activeAgents.length > 0))) && (
                            <div className="absolute left-full bottom-0 z-20 ml-3 flex flex-col items-start gap-2">
                              {activeSessionId &&
                                followUpsPlacement === 'beside' && (
                                  <FollowUpsPanel
                                    placement="beside"
                                    open={followUpsOpen}
                                    onOpenChange={setFollowUpsOpen}
                                    items={followUps}
                                    isSessionBusy={isSending}
                                    onEdit={handleEditFollowUps}
                                    onUse={handleUseFollowUp}
                                    onQueue={handleQueueFollowUp}
                                  />
                                )}
                              {!zenMode &&
                                !terminalPanelOpen &&
                                (activeTodos.length > 0 ||
                                  activeAgents.length > 0) && (
                                  <div className="hidden xl:flex w-64 flex-col gap-2">
                                    {activeTodos.length > 0 &&
                                      (dismissedTodoMessageId === null ||
                                        (todoSourceMessageId !== null &&
                                          todoSourceMessageId !==
                                            dismissedTodoMessageId)) && (
                                        <TodoWidget
                                          todos={normalizeTodosForDisplay(
                                            activeTodos,
                                            isFromStreaming
                                          )}
                                          isStreaming={isSending}
                                          onClose={() =>
                                            setDismissedTodoMessageId(
                                              todoSourceMessageId ??
                                                '__streaming__'
                                            )
                                          }
                                        />
                                      )}
                                    {activeAgents.length > 0 &&
                                      (dismissedAgentMessageId === null ||
                                        (agentSourceMessageId !== null &&
                                          agentSourceMessageId !==
                                            dismissedAgentMessageId)) && (
                                        <AgentWidget
                                          agents={activeAgents}
                                          isStreaming={agentIsFromStreaming}
                                          onClose={() =>
                                            setDismissedAgentMessageId(
                                              agentSourceMessageId ??
                                                '__streaming__'
                                            )
                                          }
                                        />
                                      )}
                                  </div>
                                )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </ResizablePanel>

                {/* Terminal panel - only render when panel is open (not in modal) */}
                {!isModal && activeWorktreePath && terminalPanelOpen && (
                  <>
                    <ResizableHandle withHandle />
                    <ResizablePanel
                      ref={terminalPanelRef}
                      defaultSize={terminalVisible ? 30 : 4}
                      minSize={terminalVisible ? 15 : 4}
                      collapsible
                      collapsedSize={4}
                      onCollapse={handleTerminalCollapse}
                      onExpand={handleTerminalExpand}
                    >
                      <TerminalPanel
                        isCollapsed={!terminalVisible}
                        onExpand={handleTerminalExpand}
                      />
                    </ResizablePanel>
                  </>
                )}
              </ResizablePanelGroup>
            </ResizablePanel>

            {/* Review sidebar — desktop split only. Mobile dedicated Code Review
                uses full-width branch above; other mobile sessions keep chat. */}
            {hasReviewPanel && !isMobile && (
              <>
                <ResizableHandle withHandle />
                <ResizablePanel
                  id="chat-review"
                  order={2}
                  ref={reviewPanelRef}
                  defaultSize={reviewSidebarVisible ? 50 : 0}
                  minSize={reviewSidebarVisible ? 20 : 0}
                  collapsible
                  collapsedSize={0}
                  onCollapse={handleReviewSidebarCollapse}
                  onExpand={handleReviewSidebarExpand}
                >
                  {activeSessionId && (
                    <ReviewResultsPanel
                      sessionId={activeSessionId}
                      isReviewing={isCodeReviewLoadingPanel}
                      onSendFix={handleReviewFix}
                    />
                  )}
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
        )}

        {scheduleDialog}

        {/* Git diff modal for viewing diffs */}
        <Suspense fallback={null}>
          <GitDiffModal
            diffRequest={diffRequest}
            onClose={() => setDiffRequest(null)}
            onAddToPrompt={handleGitDiffAddToPrompt}
            uncommittedStats={{
              added: uncommittedAdded,
              removed: uncommittedRemoved,
            }}
            branchStats={{ added: branchDiffAdded, removed: branchDiffRemoved }}
          />
        </Suspense>

        {/* Load Context modal for selecting saved contexts */}
        <Suspense fallback={null}>
          <LoadContextModal
            open={loadContextModalOpen}
            onOpenChange={handleLoadContextModalChange}
            worktreeId={activeWorktreeId}
            worktreePath={activeWorktreePath ?? null}
            activeSessionId={activeSessionId ?? null}
            projectName={worktree?.name ?? 'unknown-project'}
            projectId={worktree?.project_id ?? null}
          />
        </Suspense>

        {/* Linked Projects modal for managing cross-project links */}
        <Suspense fallback={null}>
          <LinkedProjectsModal
            open={linkedProjectsModalOpen}
            onOpenChange={handleLinkedProjectsModalChange}
            projectId={worktree?.project_id ?? null}
          />
        </Suspense>

        {/* Plan dialog - editable view of latest plan */}
        {isPlanDialogOpen &&
          (planDialogContent ? (
            <PlanDialog
              content={planDialogContent}
              isOpen={isPlanDialogOpen}
              onClose={() => {
                setIsPlanDialogOpen(false)
                setPlanDialogContent(null)
              }}
              editable={true}
              disabled={isSending}
              approvalContext={
                activeWorktreeId && activeWorktreePath && activeSessionId
                  ? {
                      worktreeId: activeWorktreeId,
                      worktreePath: activeWorktreePath,
                      sessionId: activeSessionId,
                      pendingPlanMessageId: pendingPlanMessage?.id ?? null,
                    }
                  : undefined
              }
              onApprove={
                isCursorBackend
                  ? handlePlanDialogClearContextBuildApprove
                  : handlePlanDialogApprove
              }
              onApproveYolo={
                isCursorBackend
                  ? handlePlanDialogClearContextApprove
                  : handlePlanDialogApproveYolo
              }
              onClearContextApprove={handlePlanDialogClearContextApprove}
              onClearContextBuildApprove={
                handlePlanDialogClearContextBuildApprove
              }
              onWorktreeBuildApprove={
                canBuildInWorktree
                  ? handlePlanDialogWorktreeBuildApprove
                  : undefined
              }
              onWorktreeYoloApprove={
                canBuildInWorktree
                  ? handlePlanDialogWorktreeYoloApprove
                  : undefined
              }
            />
          ) : latestPlanFilePath ? (
            <PlanDialog
              filePath={latestPlanFilePath}
              isOpen={isPlanDialogOpen}
              onClose={() => setIsPlanDialogOpen(false)}
              editable={true}
              disabled={isSending}
              approvalContext={
                activeWorktreeId && activeWorktreePath && activeSessionId
                  ? {
                      worktreeId: activeWorktreeId,
                      worktreePath: activeWorktreePath,
                      sessionId: activeSessionId,
                      pendingPlanMessageId: pendingPlanMessage?.id ?? null,
                    }
                  : undefined
              }
              onApprove={
                isCursorBackend
                  ? handlePlanDialogClearContextBuildApprove
                  : handlePlanDialogApprove
              }
              onApproveYolo={
                isCursorBackend
                  ? handlePlanDialogClearContextApprove
                  : handlePlanDialogApproveYolo
              }
              onClearContextApprove={handlePlanDialogClearContextApprove}
              onClearContextBuildApprove={
                handlePlanDialogClearContextBuildApprove
              }
              onWorktreeBuildApprove={
                canBuildInWorktree
                  ? handlePlanDialogWorktreeBuildApprove
                  : undefined
              }
              onWorktreeYoloApprove={
                canBuildInWorktree
                  ? handlePlanDialogWorktreeYoloApprove
                  : undefined
              }
            />
          ) : null)}

        {/* Merge options dialog */}
        <AlertDialog open={showMergeDialog} onOpenChange={setShowMergeDialog}>
          <AlertDialogContent
            {...mergeKeys.contentProps}
            onKeyDown={e => {
              mergeKeys.contentProps.onKeyDown(e)
              const key = e.key.toLowerCase()
              if (key === 'p') {
                e.preventDefault()
                executeMerge('merge')
              } else if (key === 's') {
                e.preventDefault()
                executeMerge('squash')
              } else if (key === 'r') {
                e.preventDefault()
                executeMerge('rebase')
              }
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Merge to Base</AlertDialogTitle>
              <AlertDialogDescription>
                Choose how to merge your changes into the base branch.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="flex flex-col gap-2 py-4">
              <Button
                ref={mergeKeys.confirmRef}
                variant="outline"
                className="h-auto justify-between py-3"
                onClick={mergeKeys.confirm}
              >
                <div className="flex items-center">
                  <GitMerge className="mr-3 h-5 w-5 shrink-0" />
                  <div className="text-left">
                    <div className="font-medium">Preserve History</div>
                    <div className="text-xs text-muted-foreground">
                      Keep all commits, create merge commit
                    </div>
                  </div>
                </div>
                <kbd className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
                  P
                </kbd>
              </Button>
              <Button
                variant="outline"
                className="h-auto justify-between py-3"
                onClick={() => executeMerge('squash')}
              >
                <div className="flex items-center">
                  <Layers className="mr-3 h-5 w-5 shrink-0" />
                  <div className="text-left">
                    <div className="font-medium">Squash Commits</div>
                    <div className="text-xs text-muted-foreground">
                      Combine all commits into one
                    </div>
                  </div>
                </div>
                <kbd className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
                  S
                </kbd>
              </Button>
              <Button
                variant="outline"
                className="h-auto justify-between py-3"
                onClick={() => executeMerge('rebase')}
              >
                <div className="flex items-center">
                  <GitBranch className="mr-3 h-5 w-5 shrink-0" />
                  <div className="text-left">
                    <div className="font-medium">Rebase</div>
                    <div className="text-xs text-muted-foreground">
                      Replay commits on top of base
                    </div>
                  </div>
                </div>
                <kbd className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
                  R
                </kbd>
              </Button>
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </ErrorBoundary>
  )

  return (
    <CurrentSessionContext.Provider value={activeSessionId ?? null}>
      {content}
    </CurrentSessionContext.Provider>
  )
}
