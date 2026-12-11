import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { confirmRemoveProject } from '@/lib/destructive-confirms'
import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine'
import {
  attachClosestEdge,
  type Edge,
} from '@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  lazy,
  Suspense,
} from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { invoke } from '@/lib/transport'
import { cn } from '@/lib/utils'
import { canOpenInEditor, canOpenNativeApps } from '@/lib/environment'
import { dismissibleToast } from '@/lib/dismissible-toast'
import { navigateToSession } from '@/lib/navigate-to-session'
import {
  ChevronDown,
  Search,
  X,
  MoreHorizontal,
  ArrowUpDown,
  Settings,
  Plus,
  FileJson,
  Clock3,
  Activity,
  AlertCircle,
  CircleDot,
  GitBranch,
  GitBranchPlus,
  GitPullRequestArrow,
  ShieldAlert,
  Code,
  ExternalLink,
  Folder,
  FolderOpen,
  Home,
  Terminal,
  Trash2,
  GripVertical,
  PanelRightClose,
  PanelRightOpen,
  Tag,
  Bot,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { PinnedSessionsSection } from '@/components/chat/PinnedSessionsSection'
import {
  resolveProjectShortcutRows,
  type ProjectShortcutRow,
} from '@/components/chat/pinned-sessions'
import { LoadingState } from '@/components/chat/LoadingState'
import { retryQuery } from '@/components/chat/loading-state'
import { GitStatusBadges } from '@/components/ui/git-status-badges'
import {
  useWorktrees,
  useProjects,
  useJeanConfig,
  isTauri,
  useCreateBaseSession,
  useOpenProjectOnGitHub,
  useOpenProjectWorktreesFolder,
  useOpenWorktreeInEditor,
  useOpenWorktreeInFinder,
  useOpenWorktreeInTerminal,
  useRemoveProject,
  useReorderWorktrees,
  projectsQueryKeys,
  type PackageScript,
} from '@/services/projects'
import { chatQueryKeys, cancelChatMessage } from '@/services/chat'
import {
  useDependabotAlerts,
  useGitHubIssues,
  useGitHubPRs,
  useRepositoryAdvisories,
  useWorkflowRuns,
} from '@/services/github'
import { useGhCliAuth } from '@/services/gh-cli'
import { useGitStatus } from '@/services/git-status'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore, type NewSessionModeIntent } from '@/store/ui-store'
import { useTerminalStore } from '@/store/terminal-store'
import { isBaseSession, isPlainProject, type Worktree } from '@/types/projects'
import { getEditorLabel, getTerminalLabel } from '@/types/preferences'
import type { LabelData, Session, WorktreeSessions } from '@/types/chat'
import { NewIssuesBadge } from '@/components/shared/NewIssuesBadge'
import { OpenPRsBadge } from '@/components/shared/OpenPRsBadge'
import { FailedRunsBadge } from '@/components/shared/FailedRunsBadge'
import { countUnreadFailedWorkflowRuns } from '@/components/shared/workflow-run-utils'
import { SecurityAlertsBadge } from '@/components/shared/SecurityAlertsBadge'
import { PlainProjectGitNotice } from '@/components/projects/PlainProjectGitNotice'
import { PlanDialog } from '@/components/chat/PlanDialog'
import { SessionChatModal } from '@/components/chat/SessionChatModal'
import {
  ProjectIssuesColumn,
  ProjectOverviewColumn,
} from './ProjectHomeColumns'
import { MobileProjectSegments } from '@/components/mobile/MobileProjectSegments'
import { HomeSection } from '@/components/home/HomeSection'
import {
  getStackedBaseBranch,
  resolveStackedOnPr,
  shouldShowWorktreeBranchBadge,
} from '@/components/chat/worktree-branch-badge'

import { LabelModal } from '@/components/chat/LabelModal'
import { LabelsSubmenu } from '@/components/chat/LabelsSubmenu'
import { getLabelTextColor } from '@/lib/label-colors'
import { getKnownLabels } from '@/lib/labels'
import {
  countWorktreesWithLabel,
  deleteLabelFromRegistry,
  getWorktreeLabels,
  getPinnedWorktreeLabelTabs,
  mergeLabelRegistry,
  mergePinnedLabels,
  removeLabelFromLabels,
  setLabelPinned,
  type PinnedWorktreeLabelTab,
  updateWorktreeLabelsByName,
} from '@/lib/worktree-labels'
import {
  type SessionCardData,
  computeSessionCardData,
  groupCardsByStatus,
  flattenGroups,
  isActionableWaitingStatus,
} from '@/components/chat/session-card-utils'
import { WorktreeSetupCard } from '@/components/chat/WorktreeSetupCard'
import {
  CanvasWorktreeExpandButton,
  CanvasWorktreeSessions,
} from './CanvasWorktreeSessions'
import { OpenInButton } from '@/components/open-in/OpenInButton'
import { ScriptsButton } from '@/components/open-in/ScriptsButton'
import { useCanvasStoreState } from '@/components/chat/hooks/useCanvasStoreState'
import {
  type WorktreeSortMode,
  compareWorktreesForCanvasSort,
  getSessionActivityTimestamp,
  getWorktreeLastActivity,
} from '@/components/projects/worktree-sort-utils'
import { BaseSessionBadge } from '@/components/projects/BaseSessionBadge'
import { usePlanApproval } from '@/components/chat/hooks/usePlanApproval'
import { useClearContextApproval } from '@/components/chat/hooks/useClearContextApproval'
import { useWorktreeApproval } from '@/components/chat/hooks/useWorktreeApproval'
import { useCanvasKeyboardNav } from '@/components/chat/hooks/useCanvasKeyboardNav'
import { useCanvasShortcutEvents } from '@/components/chat/hooks/useCanvasShortcutEvents'
import {
  useArchiveWorktree,
  useDeleteWorktree,
  useCloseBaseSessionClean,
  useCloseBaseSessionArchive,
} from '@/services/projects'
import { TerminalStatusIndicator } from '@/hooks/useWorktreeTerminalStatus'
import { usePreferences } from '@/services/preferences'
import { DEFAULT_KEYBINDINGS, formatShortcutDisplay } from '@/types/keybindings'
import { CloseWorktreeDialog } from '@/components/chat/CloseWorktreeDialog'
import { useIsMobile } from '@/hooks/use-mobile'
import { hasBackendTransport } from '@/lib/environment'
import { consumeWebDeviceModal } from '@/lib/web-device-view'
import {
  shouldDisableWorktreeTextSelection,
  shouldShowWorktreeLabelContextMenu,
} from './worktree-label-context'
import {
  CANVAS_FILTER_TABS,
  getCanvasFilterTabCount,
  isLabelFilterTab,
  matchesCanvasFilterTab,
  matchesCanvasWorktreeSearch,
  shouldShowCanvasWorktreeSection,
  type CanvasFilterTab,
  type CanvasPredefinedFilterTab,
  type CanvasPredefinedFilterTabItem,
} from './canvas-worktree-filters'
import { getCanvasStatusRefreshMs } from './canvas-status-refresh'
import { getWorktreeLabelContainerClassName } from './worktree-label-layout'
const GitDiffModal = lazy(() =>
  import('@/components/chat/GitDiffModal').then(mod => ({
    default: mod.GitDiffModal,
  }))
)
const LinkedProjectsModal = lazy(() =>
  import('@/components/magic/LinkedProjectsModal').then(mod => ({
    default: mod.LinkedProjectsModal,
  }))
)
import type { DiffRequest } from '@/types/git-diff'
import { toast } from 'sonner'
import {
  gitPush,
  fetchWorktreesStatus,
  triggerImmediateGitPoll,
  performGitPull,
  performGitSync,
} from '@/services/git-status'
import { pushNeedsRemotePicker, useRemotePicker } from '@/hooks/useRemotePicker'
import {
  DRAG_SCOPE_CANVAS_WORKTREE_LIST,
  isWorktreeDragData,
} from '@/lib/drag-and-drop/types'
import { reorderWithClosestEdge } from '@/lib/drag-and-drop/reorder'
import { announceDrag } from '@/lib/drag-and-drop/live-region'
import { DropIndicator } from '@/components/drag-and-drop/DropIndicator'
import {
  applyWorktreeDropSnapshot,
  emptyWorktreeDropSnapshot,
  getSnapshotFromWorktreeDropTarget,
  getSnapshotFromWorktreeElement,
  getWorktreeDropTargetForScope,
  getWorktreeElementFromEventTarget,
  getWorktreeElementFromPoint,
  type WorktreeDropSnapshot,
  type WorktreeReorderDragState,
} from '@/lib/drag-and-drop/worktree-reorder-ux'
import { openCanvasConflictResolution } from './conflict-resolution-navigation'
import { getCanvasDiffRequest } from './canvas-diff-request'
import {
  ToolbarContent,
  useHasWindowToolbar,
} from '@/components/toolbar/toolbar-slots'
import { ToolbarFilterSearch } from '@/components/toolbar/ToolbarSearchField'
import { HostOnlyHint } from '@/components/ui/host-only-hint'
import { ProjectGraphsSection } from '@/components/projects/ProjectGraphsSection'
import { collectServedGraphIds } from '@/components/projects/project-graphs'
import { getFileManagerName } from '@/lib/platform'

interface ProjectCanvasViewProps {
  projectId: string
  /**
   * Phone layout only — how `MobileProjectLayer` presents the canvas. `push`
   * means a session was opened straight from a tab, so the canvas itself stays
   * invisible and the tab shows through behind the session.
   */
  mobilePresentation?: 'modal' | 'push'
  /** Phone layout only — closes the project modal from a header control. */
  onDismiss?: () => void
}

const EMPTY_PINNED_LABELS: LabelData[] = []
const EMPTY_LABELS: LabelData[] = []

interface WorktreeSection {
  worktree: Worktree
  cards: SessionCardData[]
  isPending?: boolean
}

function canManuallyReorderWorktree(worktree: Worktree): boolean {
  return (
    !isBaseSession(worktree) &&
    (!worktree.status ||
      worktree.status === 'ready' ||
      worktree.status === 'error')
  )
}

type CanvasWorktreeDragState = WorktreeReorderDragState

function SortableCanvasWorktreeSection({
  section,
  disabled,
  isDragging,
  closestEdge,
  projectId,
  children,
}: {
  section: WorktreeSection
  disabled: boolean
  isDragging: boolean
  closestEdge: Edge | null
  projectId: string
  children: React.ReactNode
}) {
  const elementRef = useRef<HTMLDivElement | null>(null)
  const dragHandleRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const element = elementRef.current
    if (!element) return

    const cleanupFns = [
      dropTargetForElements({
        element,
        canDrop: ({ source }) => {
          return (
            !disabled &&
            isWorktreeDragData(source.data) &&
            source.data.projectId === projectId &&
            source.data.scope === DRAG_SCOPE_CANVAS_WORKTREE_LIST &&
            source.data.worktreeId !== section.worktree.id
          )
        },
        getData: ({ input, element }) => {
          return attachClosestEdge(
            {
              type: 'worktree-section',
              projectId,
              worktreeId: section.worktree.id,
              scope: DRAG_SCOPE_CANVAS_WORKTREE_LIST,
            },
            {
              input,
              element,
              allowedEdges: ['top', 'bottom'],
            }
          )
        },
      }),
    ]

    const dragHandle = dragHandleRef.current
    if (!disabled && dragHandle) {
      cleanupFns.push(
        draggable({
          element,
          dragHandle,
          canDrag: () => !disabled,
          getInitialData: () => ({
            type: 'worktree-section',
            projectId,
            worktreeId: section.worktree.id,
            scope: DRAG_SCOPE_CANVAS_WORKTREE_LIST,
          }),
        })
      )
    }

    return combine(...cleanupFns)
  }, [disabled, projectId, section.worktree.id])

  return (
    <div
      ref={elementRef}
      data-pdnd-worktree-id={section.worktree.id}
      data-pdnd-worktree-scope={DRAG_SCOPE_CANVAS_WORKTREE_LIST}
      className={cn('relative transition-opacity', isDragging && 'opacity-40')}
    >
      <DropIndicator edge={closestEdge} insetClassName="left-0 right-0" />
      {!disabled && (
        <button
          ref={dragHandleRef}
          type="button"
          className="absolute -left-5 top-2 z-10 flex h-7 w-5 cursor-grab items-center justify-center rounded text-muted-foreground/45 opacity-0 transition-opacity hover:bg-muted/70 hover:text-muted-foreground group-hover/canvas-list:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60 active:cursor-grabbing"
          aria-label={`Reorder ${section.worktree.name}${isBaseSession(section.worktree) ? ' (Base Session)' : ''}`}
          onClick={event => event.stopPropagation()}
        >
          <GripVertical className="h-4 w-4" />
        </button>
      )}
      {children}
    </div>
  )
}

interface FlatCard {
  worktreeId: string
  worktreePath: string
  card: SessionCardData | null // null for pending worktrees
  globalIndex: number
  isPending?: boolean
}

interface CanvasHighlight {
  worktreeId: string
  sessionId?: string
}

export function getCanvasHighlight(
  item: Pick<FlatCard, 'worktreeId' | 'card'>
): CanvasHighlight {
  return {
    worktreeId: item.worktreeId,
    sessionId: item.card?.session.id,
  }
}

type ActiveStatus =
  | 'waiting'
  | 'planning'
  | 'vibing'
  | 'yoloing'
  | 'review'
  | null

interface CanvasLabelFilterTabItem extends PinnedWorktreeLabelTab {
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>
}

type CanvasFilterTabItem =
  | CanvasPredefinedFilterTabItem
  | CanvasLabelFilterTabItem

function isLabelFilterTabItem(
  tab: CanvasFilterTabItem
): tab is CanvasLabelFilterTabItem {
  return isLabelFilterTab(tab.value)
}

/**
 * The launch restore decision is made once, from the first render that holds a
 * populated canvas. Preferences are a separate query and can still be loading
 * then, which would read `restore_last_session` as `false` and silently drop
 * the reopen.
 *
 * Gated on `isPending`, not on `data === undefined`: a failed load leaves the
 * data undefined for good, and waiting on that forever would leave the canvas
 * with no selected row and no keyboard navigation at all. A failed load falls
 * through and reads the default instead.
 */
export function shouldWaitForCanvasRestorePreferences(preferencesQuery: {
  data: { restore_last_session: boolean } | undefined
  isPending: boolean
}): boolean {
  return preferencesQuery.isPending
}

function getActiveStatus(cards: SessionCardData[]): ActiveStatus {
  // Actionable waiting (plan/input/permission/codex queues) collapses only at
  // the worktree *summary* level — individual cards keep distinct statuses.
  if (cards.some(c => isActionableWaitingStatus(c.status))) return 'waiting'
  if (cards.some(c => c.status === 'planning' || c.status === 'scheduled'))
    return 'planning'
  if (cards.some(c => c.status === 'vibing')) return 'vibing'
  if (cards.some(c => c.status === 'yoloing')) return 'yoloing'
  // A clean finish already reports as `review`; a manual `completed` pin means
  // the user is done with it, so it must not pull the worktree back to review.
  if (cards.some(c => c.status === 'review')) return 'review'
  return null
}

function formatRelativeTime(timestamp?: number): string | null {
  if (!timestamp) return null
  // Some timestamps are stored in seconds; normalize to milliseconds.
  const normalizedTimestamp =
    timestamp > 0 && timestamp < 1_000_000_000_000
      ? timestamp * 1000
      : timestamp
  const diffMs = Date.now() - normalizedTimestamp
  if (diffMs < 0) return 'just now'
  const minuteMs = 60_000
  const hourMs = 60 * minuteMs
  const dayMs = 24 * hourMs
  if (diffMs < hourMs) {
    const minutes = Math.max(1, Math.floor(diffMs / minuteMs))
    return `${minutes}m ago`
  }
  if (diffMs < dayMs) {
    const hours = Math.floor(diffMs / hourMs)
    return `${hours}h ago`
  }
  const days = Math.floor(diffMs / dayMs)
  return `${days}d ago`
}

function getSessionMetrics(cards: SessionCardData[]) {
  const waitingCount = cards.filter(c =>
    isActionableWaitingStatus(c.status)
  ).length
  // Only review-ready counts. A manual `completed` pin is done, and
  // cancelled/crashed are not "ready for review" either.
  const reviewCount = cards.filter(c => c.status === 'review').length
  const planningCount = cards.filter(
    c => c.status === 'planning' || c.status === 'scheduled'
  ).length
  const buildingCount = cards.filter(c => c.status === 'vibing').length
  const yoloCount = cards.filter(c => c.status === 'yoloing').length
  const activeCount = planningCount + buildingCount + yoloCount
  const latestActivityAt = cards.reduce(
    (latest, card) =>
      Math.max(latest, getSessionActivityTimestamp(card.session)),
    0
  )

  return {
    totalCount: cards.length,
    waitingCount,
    reviewCount,
    planningCount,
    buildingCount,
    yoloCount,
    activeCount,
    latestActivityAt,
  }
}

function WorktreeSectionHeader({
  worktree,
  projectId,
  defaultBranch,
  openPRs,
  cards,
  showDetails = false,
  isSelected,
  shortcutNumber,
  onRowClick,
  onDiffClick,
  onSetLabels,
  assignedLabels,
  availableLabels,
  onLabelsChange,
  onNewAgentSession,
  onResolveConflicts,
  disableTextSelection = false,
}: {
  worktree: Worktree
  projectId: string
  defaultBranch: string
  openPRs?: { number: number; headRefName: string }[]
  cards?: SessionCardData[]
  showDetails?: boolean
  isSelected?: boolean
  shortcutNumber?: number
  onRowClick?: () => void
  onDiffClick?: (request: DiffRequest) => void
  /** Opens the label modal, used by the "Manage labels…" submenu item. */
  onSetLabels?: () => void
  /** "New Session with Role…" in the row's context menu (#109). */
  onNewAgentSession?: () => void
  /**
   * Labels on this worktree, merged with the project pinned state. Merged, not
   * raw: a toggle writes this whole list back, so an unmerged list would strip
   * `pinned` off the labels it leaves alone.
   */
  assignedLabels?: LabelData[]
  /** The catalog the submenu offers. Shared by every row. */
  availableLabels?: LabelData[]
  /** Applies the full next label list for this worktree. */
  onLabelsChange?: (labels: LabelData[]) => void
  onResolveConflicts?: (worktree: Worktree) => void
  disableTextSelection?: boolean
}) {
  const stackedBaseBranch = getStackedBaseBranch(
    worktree.base_branch,
    worktree.branch,
    defaultBranch,
    worktree.base_remote
  )
  const stackedOnPR = resolveStackedOnPr(
    stackedBaseBranch,
    openPRs,
    defaultBranch
  )
  const isBase = isBaseSession(worktree)
  const { data: gitStatus } = useGitStatus(worktree.id)
  const { data: preferences } = usePreferences()
  const gitSyncButton = preferences?.git_sync_button ?? false

  const behindCount =
    gitStatus?.behind_count ?? worktree.cached_behind_count ?? 0
  const unpushedCount =
    gitStatus?.unpushed_count ?? worktree.cached_unpushed_count ?? 0

  // Diff stats: branch diff + uncommitted for non-base; uncommitted only for base
  const branchDiffAdded =
    gitStatus?.branch_diff_added ?? worktree.cached_branch_diff_added ?? 0
  const branchDiffRemoved =
    gitStatus?.branch_diff_removed ?? worktree.cached_branch_diff_removed ?? 0
  const uncommittedAdded =
    gitStatus?.uncommitted_added ?? worktree.cached_uncommitted_added ?? 0
  const uncommittedRemoved =
    gitStatus?.uncommitted_removed ?? worktree.cached_uncommitted_removed ?? 0
  const diffAdded = isBase
    ? uncommittedAdded
    : branchDiffAdded + uncommittedAdded
  const diffRemoved = isBase
    ? uncommittedRemoved
    : branchDiffRemoved + uncommittedRemoved

  const pickRemoteOrRun = useRemotePicker(worktree.path)

  const handlePull = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation()
      await performGitPull({
        worktreeId: worktree.id,
        worktreePath: worktree.path,
        baseBranch: worktree.base_branch ?? defaultBranch,
        projectId,
        remote: worktree.base_remote,
        onMergeConflict: () => onResolveConflicts?.(worktree),
      })
    },
    [worktree, defaultBranch, projectId, onResolveConflicts]
  )

  const handlePush = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()

      const runPush = async (remote?: string) => {
        const opToast = dismissibleToast.loading('Pushing changes...')
        try {
          const result = await gitPush(
            worktree.path,
            worktree.pr_number,
            remote
          )
          triggerImmediateGitPoll()
          fetchWorktreesStatus(projectId)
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

      if (pushNeedsRemotePicker(worktree.pr_number)) {
        pickRemoteOrRun(runPush)
      } else {
        runPush()
      }
    },
    [pickRemoteOrRun, worktree.path, worktree.pr_number, projectId]
  )

  const handleSync = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()

      const runSync = async (remote?: string) => {
        await performGitSync({
          needsPull: behindCount > 0,
          needsPush: unpushedCount > 0,
          pull: {
            worktreeId: worktree.id,
            worktreePath: worktree.path,
            baseBranch: worktree.base_branch ?? defaultBranch,
            projectId,
            remote: worktree.base_remote,
            onMergeConflict: () => onResolveConflicts?.(worktree),
          },
          prNumber: worktree.pr_number,
          pushRemote: remote,
        })
      }

      if (unpushedCount > 0 && pushNeedsRemotePicker(worktree.pr_number)) {
        pickRemoteOrRun(runSync)
      } else {
        void runSync()
      }
    },
    [
      behindCount,
      unpushedCount,
      worktree,
      defaultBranch,
      projectId,
      onResolveConflicts,
      pickRemoteOrRun,
    ]
  )

  const handleDiffClick = useCallback(() => {
    onDiffClick?.(
      getCanvasDiffRequest(
        worktree,
        defaultBranch,
        isBase ? 'uncommitted' : 'branch'
      )
    )
  }, [onDiffClick, isBase, worktree, defaultBranch])

  const sessionMetrics = useMemo(
    () => (cards && cards.length > 0 ? getSessionMetrics(cards) : null),
    [cards]
  )

  const uniqueSessionLabels = useMemo(() => {
    if (!cards) return []
    const seen = new Set<string>()
    const result: LabelData[] = []
    for (const card of cards) {
      if (card.label && !seen.has(card.label.name)) {
        seen.add(card.label.name)
        result.push(card.label)
      }
    }
    return result
  }, [cards])

  const lastActivity = formatRelativeTime(sessionMetrics?.latestActivityAt)
  const displayBranch = gitStatus?.current_branch ?? worktree.branch
  const showBranchBadge = shouldShowWorktreeBranchBadge({
    displayBranch,
    worktreeName: worktree.name,
    stackedBaseBranch,
    prNumber: worktree.pr_number,
    securityAlertNumber: worktree.security_alert_number,
    advisoryGhsaId: worktree.advisory_ghsa_id,
  })
  const worktreeLabels = getWorktreeLabels(worktree)

  const row = (
    <div
      className={cn(
        'group relative border border-transparent transition-colors',
        showDetails
          ? 'mb-1 rounded-md px-3 py-2'
          : 'mb-0.5 flex items-center gap-2',
        onRowClick &&
          (showDetails
            ? 'cursor-pointer hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60'
            : 'cursor-pointer px-2 -mx-2 py-1 hover:bg-muted/50'),
        isSelected && onRowClick && 'border-border/40 bg-muted/35',
        disableTextSelection && 'select-none'
      )}
      style={disableTextSelection ? { WebkitTouchCallout: 'none' } : undefined}
      onClick={onRowClick}
      onKeyDown={e => {
        if (!onRowClick) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onRowClick()
        }
      }}
      role={onRowClick ? 'button' : undefined}
      tabIndex={onRowClick ? 0 : undefined}
      aria-label={
        onRowClick
          ? `Open ${worktree.name}${isBase ? ' (Base Session)' : ''}`
          : undefined
      }
    >
      {showDetails && isSelected && onRowClick && (
        <span className="absolute top-2 bottom-2 left-0 w-0.5 rounded-full bg-primary" />
      )}

      <div className={cn(showDetails ? 'flex flex-col gap-1.5' : 'contents')}>
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
          {shortcutNumber !== undefined && (
            <kbd className="hidden shrink-0 h-4 min-w-4 items-center justify-center rounded border border-border/50 bg-muted/50 px-0.5 font-mono text-muted-foreground sm:inline-flex">
              <span className="text-[9px]">⌘{shortcutNumber}</span>
            </kbd>
          )}
          <TerminalStatusIndicator
            worktreeId={worktree.id}
            iconSize="h-3 w-3"
          />
          <span className="flex min-w-0 flex-1 flex-col gap-1 font-medium sm:flex-row sm:items-center sm:gap-1.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate">{worktree.name}</span>
              {/* Same pill as the sidebar row, so the base session reads the
                  same way in both places. */}
              {isBase && <BaseSessionBadge />}
              {showBranchBadge && (
                <span className="hidden items-center gap-1 rounded border border-border/50 px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground sm:inline-flex">
                  <GitBranch className="h-2.5 w-2.5" />
                  <span className="max-w-40 truncate">{displayBranch}</span>
                  {stackedBaseBranch && (
                    <>
                      <span className="text-border">·</span>
                      <GitBranchPlus className="h-2.5 w-2.5" />
                      <span className="max-w-32 truncate">
                        {stackedBaseBranch}
                      </span>
                      {stackedOnPR && (
                        <>
                          <GitPullRequestArrow className="h-2.5 w-2.5" />#
                          {stackedOnPR.number}
                        </>
                      )}
                    </>
                  )}
                  {worktree.pr_number && (
                    <>
                      <span className="text-border">·</span>
                      <GitPullRequestArrow className="h-2.5 w-2.5" />#
                      {worktree.pr_number}
                    </>
                  )}
                  {worktree.security_alert_number && (
                    <>
                      <span className="text-border">·</span>
                      <ShieldAlert className="h-2.5 w-2.5 text-orange-500" />#
                      {worktree.security_alert_number}
                    </>
                  )}
                  {worktree.advisory_ghsa_id && (
                    <>
                      <span className="text-border">·</span>
                      <ShieldAlert className="h-2.5 w-2.5 text-orange-500" />
                      <span className="max-w-20 truncate">
                        {worktree.advisory_ghsa_id}
                      </span>
                    </>
                  )}
                </span>
              )}
              <span
                className="inline-flex items-center font-normal hover:bg-muted/50 rounded px-1.5 py-0.5"
                onClick={e => e.stopPropagation()}
              >
                <GitStatusBadges
                  behindCount={behindCount}
                  unpushedCount={unpushedCount}
                  diffAdded={diffAdded}
                  diffRemoved={diffRemoved}
                  syncMode={gitSyncButton}
                  onPull={handlePull}
                  onPush={handlePush}
                  onSync={handleSync}
                  onDiffClick={handleDiffClick}
                />
              </span>
            </span>
            {showBranchBadge && (
              <span className="inline-flex max-w-full items-center gap-1 self-start rounded border border-border/50 px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground sm:hidden">
                <GitBranch className="h-2.5 w-2.5 shrink-0" />
                <span className="max-w-full truncate">{displayBranch}</span>
                {stackedBaseBranch && (
                  <>
                    <span className="text-border">·</span>
                    <GitBranchPlus className="h-2.5 w-2.5 shrink-0" />
                    <span className="max-w-32 truncate">
                      {stackedBaseBranch}
                    </span>
                    {stackedOnPR && (
                      <>
                        <GitPullRequestArrow className="h-2.5 w-2.5 shrink-0" />
                        #{stackedOnPR.number}
                      </>
                    )}
                  </>
                )}
                {worktree.pr_number && (
                  <>
                    <span className="text-border">·</span>
                    <GitPullRequestArrow className="h-2.5 w-2.5 shrink-0" />#
                    {worktree.pr_number}
                  </>
                )}
                {worktree.security_alert_number && (
                  <>
                    <span className="text-border">·</span>
                    <ShieldAlert className="h-2.5 w-2.5 shrink-0 text-orange-500" />
                    #{worktree.security_alert_number}
                  </>
                )}
                {worktree.advisory_ghsa_id && (
                  <>
                    <span className="text-border">·</span>
                    <ShieldAlert className="h-2.5 w-2.5 shrink-0 text-orange-500" />
                    <span className="max-w-20 truncate">
                      {worktree.advisory_ghsa_id}
                    </span>
                  </>
                )}
              </span>
            )}
          </span>
          {worktreeLabels.length > 0 && (
            <span className={getWorktreeLabelContainerClassName()}>
              {worktreeLabels.slice(0, 3).map(label => (
                <span
                  key={label.name}
                  className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium"
                  style={{
                    backgroundColor: label.color,
                    color: getLabelTextColor(label.color),
                  }}
                >
                  {label.name}
                </span>
              ))}
              {worktreeLabels.length > 3 && (
                <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                  +{worktreeLabels.length - 3}
                </span>
              )}
            </span>
          )}
        </div>
        {showDetails && sessionMetrics && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {sessionMetrics.waitingCount > 0 && (
              <span className="rounded bg-yellow-500/90 px-2 py-0.5 text-black">
                {sessionMetrics.waitingCount} waiting
              </span>
            )}
            {sessionMetrics.planningCount > 0 && (
              <span className="rounded bg-sky-500/10 px-2 py-0.5 text-sky-600">
                {sessionMetrics.planningCount} planning
              </span>
            )}
            {sessionMetrics.buildingCount > 0 && (
              <span className="rounded bg-indigo-500/10 px-2 py-0.5 text-indigo-600">
                {sessionMetrics.buildingCount} building
              </span>
            )}
            {sessionMetrics.yoloCount > 0 && (
              <span className="rounded bg-red-500/10 px-2 py-0.5 text-red-600">
                {sessionMetrics.yoloCount} yolo
              </span>
            )}
            {sessionMetrics.reviewCount > 0 && (
              <span className="rounded bg-green-500/10 px-2 py-0.5 text-green-600">
                {sessionMetrics.reviewCount} review
              </span>
            )}
            {uniqueSessionLabels.map(label => (
              <span
                key={label.name}
                className="rounded px-2 py-0.5 text-[10px] font-medium"
                style={{
                  backgroundColor: label.color,
                  color: getLabelTextColor(label.color),
                }}
              >
                {label.name}
              </span>
            ))}
            {lastActivity && (
              <span className="inline-flex items-center gap-1 rounded px-2 py-0.5">
                <Clock3 className="h-3 w-3" />
                {lastActivity}
              </span>
            )}
            {onRowClick && (
              <span className="ml-auto hidden text-[11px] opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 sm:inline-flex">
                Press Enter to open
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  )

  if (!onLabelsChange && !onNewAgentSession) return row

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        {onNewAgentSession && (
          <ContextMenuItem onSelect={onNewAgentSession}>
            <Bot className="mr-2 h-4 w-4" />
            New Session with Role…
          </ContextMenuItem>
        )}
        {onLabelsChange && (
          <LabelsSubmenu
            mode="multi"
            labels={availableLabels ?? []}
            selected={assignedLabels ?? []}
            onChange={onLabelsChange}
            onManage={onSetLabels}
          />
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function ProjectCanvasView({
  projectId,
  mobilePresentation,
  onDismiss,
}: ProjectCanvasViewProps) {
  const preferencesQuery = usePreferences()
  const preferences = preferencesQuery.data
  const worktreeSortMode = useProjectsStore(
    state =>
      state.projectCanvasSettings[projectId]?.worktreeSortMode ?? 'created'
  )
  const projectPinnedLabels = useProjectsStore(
    state =>
      state.projectCanvasSettings[projectId]?.pinnedLabels ??
      EMPTY_PINNED_LABELS
  )
  const projectLabels = useProjectsStore(
    state => state.projectCanvasSettings[projectId]?.labels ?? EMPTY_LABELS
  )
  const projectRailHidden = useProjectsStore(state => state.projectRailHidden)

  // Project action mutations
  const createBaseSession = useCreateBaseSession()
  const removeProject = useRemoveProject()
  const reorderWorktrees = useReorderWorktrees()
  const openOnGitHub = useOpenProjectOnGitHub()
  const openInFinder = useOpenWorktreeInFinder()
  const openWorktreesFolder = useOpenProjectWorktreesFolder()
  const openInTerminal = useOpenWorktreeInTerminal()
  const openInEditor = useOpenWorktreeInEditor()

  const [searchQuery, setSearchQuery] = useState('')
  const [activeFilterTab, setActiveFilterTab] = useState<CanvasFilterTab>('all')
  const isMobile = useIsMobile()
  const hasToolbar = useHasWindowToolbar()
  // Phone only: the Recent segment swaps the worktree list for the project's
  // recent sessions and activity.
  const showMobileRecent = useUIStore(
    state => isMobile && state.mobileProjectSegment === 'recent'
  )
  const canOpenLocally = canOpenNativeApps()
  const canOpenEditor = canOpenInEditor()
  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false)
  const showWorktreeLabelContextMenu = shouldShowWorktreeLabelContextMenu({
    isMobile,
    isNative: isTauri(),
  })
  const disableWorktreeTextSelection = shouldDisableWorktreeTextSelection({
    isMobile,
  })

  // Get project info
  const { data: projects = [], isLoading: projectsLoading } = useProjects()
  const project = projects.find(p => p.id === projectId)
  // Plain project (#93): no git, so no GitHub queries, badges or worktrees.
  const isPlain = isPlainProject(project)
  // Null disables every GitHub query below for a plain project.
  const gitHubProjectPath = isPlain ? null : (project?.path ?? null)

  // Open PRs: used to link a worktree's base_branch to a PR number in row badges
  const { data: openPRs } = useGitHubPRs(gitHubProjectPath, 'open')

  // Mobile-only: GitHub status counts for project dropdown menu items.
  // Trigger gh auth query directly so it works on web/mobile access (App.tsx
  // only runs it in native mode).
  useGhCliAuth({ enabled: isMobile })
  const mobileGitHubEnabled = isMobile && !isPlain
  const BADGE_STALE_TIME = 5 * 60 * 1000
  const { data: mobileIssueResult } = useGitHubIssues(
    gitHubProjectPath,
    'open',
    { enabled: mobileGitHubEnabled, staleTime: BADGE_STALE_TIME }
  )
  const { data: mobileOpenPRs } = useGitHubPRs(gitHubProjectPath, 'open', {
    enabled: mobileGitHubEnabled,
    staleTime: BADGE_STALE_TIME,
  })
  const { data: mobileAlerts } = useDependabotAlerts(
    gitHubProjectPath,
    'open',
    { enabled: mobileGitHubEnabled, staleTime: BADGE_STALE_TIME }
  )
  const { data: mobileAdvisories } = useRepositoryAdvisories(
    gitHubProjectPath,
    undefined,
    { enabled: mobileGitHubEnabled, staleTime: BADGE_STALE_TIME }
  )
  const { data: mobileWorkflowRuns } = useWorkflowRuns(
    gitHubProjectPath,
    undefined,
    { enabled: mobileGitHubEnabled, staleTime: BADGE_STALE_TIME }
  )
  const mobileIssueCount = mobileIssueResult?.totalCount ?? 0
  const mobilePRCount = mobileOpenPRs?.length ?? 0
  const mobileSecurityCount =
    (mobileAlerts?.length ?? 0) +
    (mobileAdvisories?.filter(a => a.state === 'draft' || a.state === 'triage')
      .length ?? 0)
  const mobileWorkflowRunCount = mobileWorkflowRuns?.runs?.length ?? 0
  const seenFailedWorkflowRunIds = useUIStore(
    state => state.seenFailedWorkflowRunIds
  )
  const mobileFailedWorkflowCount = useMemo(
    () =>
      countUnreadFailedWorkflowRuns(
        mobileWorkflowRuns?.runs ?? [],
        seenFailedWorkflowRunIds
      ),
    [mobileWorkflowRuns?.runs, seenFailedWorkflowRunIds]
  )

  // Get worktrees (+ seed session lists in the same backend round-trip)
  const {
    data: worktrees = [],
    isLoading: worktreesLoading,
    error: worktreesError,
  } = useWorktrees(projectId)

  // Filter worktrees: include ready, pending, and error (exclude deleting)
  const visibleWorktrees = useMemo(() => {
    return worktrees.filter(wt => wt.status !== 'deleting')
  }, [worktrees])

  // Separate ready and pending worktrees for different handling
  const readyWorktrees = useMemo(() => {
    return visibleWorktrees.filter(
      wt => !wt.status || wt.status === 'ready' || wt.status === 'error'
    )
  }, [visibleWorktrees])

  const pendingWorktrees = useMemo(() => {
    return visibleWorktrees.filter(wt => wt.status === 'pending')
  }, [visibleWorktrees])

  const filterTabCounts = useMemo<
    Record<CanvasPredefinedFilterTab, number>
  >(() => {
    return {
      all: getCanvasFilterTabCount(visibleWorktrees, 'all'),
      manual: getCanvasFilterTabCount(visibleWorktrees, 'manual'),
      issues: getCanvasFilterTabCount(visibleWorktrees, 'issues'),
      prs: getCanvasFilterTabCount(visibleWorktrees, 'prs'),
      security: getCanvasFilterTabCount(visibleWorktrees, 'security'),
      auto_fix: getCanvasFilterTabCount(visibleWorktrees, 'auto_fix'),
    }
  }, [visibleWorktrees])

  const pinnedLabelTabs = useMemo(
    () => getPinnedWorktreeLabelTabs(visibleWorktrees, projectPinnedLabels),
    [visibleWorktrees, projectPinnedLabels]
  )

  const canvasFilterTabs = useMemo<CanvasFilterTabItem[]>(
    () => [
      // A plain project (#93) has only its base session: no worktree kinds,
      // issues, PRs, security or Mr. Robot to filter by.
      ...(isPlain
        ? CANVAS_FILTER_TABS.filter(tab => tab.value === 'all')
        : CANVAS_FILTER_TABS),
      ...pinnedLabelTabs.map(tab => ({
        ...tab,
        icon: Tag,
      })),
    ],
    [pinnedLabelTabs, isPlain]
  )

  useEffect(() => {
    if (!isLabelFilterTab(activeFilterTab)) return
    if (pinnedLabelTabs.some(tab => tab.value === activeFilterTab)) return
    setActiveFilterTab('all')
  }, [activeFilterTab, pinnedLabelTabs])

  const assignedWorktreeLabels = useMemo(() => {
    const labels: LabelData[] = []
    for (const wt of readyWorktrees) {
      labels.push(...getWorktreeLabels(wt))
    }
    for (const wt of pendingWorktrees) {
      labels.push(...getWorktreeLabels(wt))
    }
    return labels
  }, [readyWorktrees, pendingWorktrees])

  // All worktree labels (unfiltered by search) for the label modal
  const allWorktreeLabels = useMemo(
    () =>
      mergeLabelRegistry(
        mergeLabelRegistry(projectLabels, projectPinnedLabels),
        assignedWorktreeLabels
      ),
    [projectLabels, projectPinnedLabels, assignedWorktreeLabels]
  )

  // One catalog shared by every row's Labels submenu. Each row's own labels
  // drive its check marks.
  const labelCatalog = useMemo(
    () => getKnownLabels({ extraLabels: allWorktreeLabels }),
    [allWorktreeLabels]
  )

  // Load sessions for all worktrees dynamically using useQueries.
  // Bootstrap (via useWorktrees → bootstrap_project) seeds these keys; staleTime
  // avoids an immediate N-way refetch waterfall over WebSocket on project open.
  const sessionQueries = useQueries({
    queries: readyWorktrees.map(wt => ({
      queryKey: [...chatQueryKeys.sessions(wt.id), 'with-counts'],
      queryFn: async (): Promise<WorktreeSessions> => {
        if (!hasBackendTransport() || !wt.id || !wt.path) {
          return {
            worktree_id: wt.id,
            sessions: [],
            active_session_id: null,
            version: 2,
          }
        }
        return invoke<WorktreeSessions>('get_sessions', {
          worktreeId: wt.id,
          worktreePath: wt.path,
          includeMessageCounts: true,
        })
      },
      enabled: !!wt.id && !!wt.path,
      staleTime: 1000 * 60 * 5,
      gcTime: 1000 * 60 * 5,
    })),
  })

  // Derive a stable fingerprint from query data to avoid re-computing
  // sessionsByWorktreeId when useQueries returns a new array with same data.
  const sessionsFingerprint = sessionQueries
    .map(q => `${q.data?.worktree_id}:${q.dataUpdatedAt}:${q.isLoading}`)
    .join('|')

  // Build a Map of worktree ID -> session data for stable lookups
  const sessionsByWorktreeId = useMemo(() => {
    const map = new Map<string, { sessions: Session[]; isLoading: boolean }>()
    for (const query of sessionQueries) {
      const worktreeId = query.data?.worktree_id
      if (worktreeId) {
        map.set(worktreeId, {
          sessions: query.data?.sessions ?? [],
          isLoading: query.isLoading,
        })
      }
    }
    return map
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionsFingerprint])

  // Keep a ref to sessionsByWorktreeId so effects/callbacks can read the
  // latest value without re-triggering when the Map reference changes.
  const sessionsByWorktreeIdRef = useRef(sessionsByWorktreeId)
  useLayoutEffect(() => {
    sessionsByWorktreeIdRef.current = sessionsByWorktreeId
  })

  // React to explicit auto-open requests immediately. The effect below still
  // reads the latest store state imperatively, but this primitive signal makes
  // queued requests re-run it without waiting for session query refetches.
  const autoOpenSessionSignal = useUIStore(state => {
    const worktreeIds = [...state.autoOpenSessionWorktreeIds].sort().join(',')
    const sessionIds = Object.entries(state.pendingAutoOpenSessionIds)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([worktreeId, sessionId]) => `${worktreeId}:${sessionId}`)
      .join(',')
    return `${worktreeIds}|${sessionIds}`
  })

  // Use shared store state hook
  const storeState = useCanvasStoreState()
  const queryClient = useQueryClient()

  // Sessions pinned to the project root or starred in this project.
  // sessionsByWorktreeId already holds every session in the project, so this
  // costs no extra fetch. Rows that no longer resolve (archived, deleted,
  // worktree removed) simply drop out.
  const pinnedSessionRefs = useProjectsStore(
    state => state.projectCanvasSettings[projectId]?.pinnedSessions
  )
  const starredSessions = useProjectsStore(state => state.starredSessions)

  // Graphs this project's sessions serve, for the Graphs block (#99).
  const servedGraphIds = useMemo(
    () =>
      collectServedGraphIds(
        Array.from(sessionsByWorktreeId.values()).flatMap(
          entry => entry.sessions
        )
      ),
    [sessionsByWorktreeId]
  )

  const pinnedRows = useMemo(() => {
    const { rows } = resolveProjectShortcutRows(
      pinnedSessionRefs,
      starredSessions,
      projectId,
      worktreeId => sessionsByWorktreeId.get(worktreeId)?.sessions,
      readyWorktrees
    )
    return rows.map(row => ({
      row,
      card: computeSessionCardData(row.session, storeState),
    }))
  }, [
    pinnedSessionRefs,
    starredSessions,
    projectId,
    sessionsByWorktreeId,
    readyWorktrees,
    storeState,
  ])

  const handleOpenPinnedSession = useCallback(
    (row: ProjectShortcutRow) => {
      // Same helper the command palette and unread bell use: it queues the
      // auto-open that this component consumes below.
      navigateToSession({
        projectId,
        worktreeId: row.worktreeId,
        sessionId: row.sessionId,
      })
    },
    [projectId]
  )

  const markWorktreeLastUsed = useCallback(
    (worktreeId: string) => {
      if (!isTauri()) return

      const now = Math.floor(Date.now() / 1000)

      queryClient.setQueryData<Worktree[]>(
        projectsQueryKeys.worktrees(projectId),
        current =>
          current?.map(worktree =>
            worktree.id === worktreeId
              ? { ...worktree, last_opened_at: now }
              : worktree
          )
      )

      void invoke('set_worktree_last_opened', { worktreeId })
        .then(() => {
          queryClient.invalidateQueries({
            queryKey: projectsQueryKeys.worktrees(projectId),
          })
        })
        .catch(() => {
          queryClient.invalidateQueries({
            queryKey: projectsQueryKeys.worktrees(projectId),
          })
        })
    },
    [projectId, queryClient]
  )

  const openWorktreeModal = useCallback(
    (worktreeId: string, worktreePath: string) => {
      markWorktreeLastUsed(worktreeId)
      setSelectedWorktreeModal({ worktreeId, worktreePath })
      const sessionId = useChatStore.getState().activeSessionIds[worktreeId]
      if (sessionId) {
        useChatStore
          .getState()
          .setLastOpenedForProject(projectId, worktreeId, sessionId)
      }
    },
    [markWorktreeLastUsed, projectId]
  )

  const handlePackageScript = useCallback(
    async (script: PackageScript) => {
      let baseWorktree = worktrees.find(isBaseSession)
      if (!baseWorktree) {
        try {
          baseWorktree = await createBaseSession.mutateAsync(projectId)
        } catch {
          return
        }
      }

      useTerminalStore
        .getState()
        .addTerminal(baseWorktree.id, script.command, script.name, {
          commandArgs: script.args,
        })
      openWorktreeModal(baseWorktree.id, baseWorktree.path)
      useTerminalStore.getState().setModalTerminalOpen(baseWorktree.id, true)
    },
    [createBaseSession, openWorktreeModal, projectId, worktrees]
  )

  const handleCanvasResolveConflicts = useCallback(
    (worktree: Worktree) => {
      openCanvasConflictResolution(worktree, {
        setPendingMagicCommand: cmd =>
          useChatStore.getState().setPendingMagicCommand(cmd),
        openWorktreeModal,
      })
    },
    [openWorktreeModal]
  )

  // Build worktree sections with computed card data
  const worktreeSections: WorktreeSection[] = useMemo(() => {
    const result: WorktreeSection[] = []
    const latestActivityByWorktreeId = new Map<string, number>()

    // Add pending worktrees first
    const sortedPending = [...pendingWorktrees].sort(
      (a, b) => b.created_at - a.created_at
    )
    for (const worktree of sortedPending) {
      if (!matchesCanvasFilterTab(worktree, activeFilterTab)) continue
      if (!matchesCanvasWorktreeSearch(worktree, searchQuery)) continue
      latestActivityByWorktreeId.set(worktree.id, worktree.created_at)
      // Include pending worktrees even without sessions - show setup card
      result.push({ worktree, cards: [], isPending: true })
    }

    const readySections: WorktreeSection[] = []
    for (const worktree of readyWorktrees) {
      if (!matchesCanvasFilterTab(worktree, activeFilterTab)) continue
      const sessionData = sessionsByWorktreeId.get(worktree.id)
      const sessions = sessionData?.sessions ?? []
      const worktreeMatchesSearch = matchesCanvasWorktreeSearch(
        worktree,
        searchQuery
      )

      // Filter sessions based on search query (includes labels)
      const filteredSessions = searchQuery.trim()
        ? sessions.filter(session => {
            const q = searchQuery.trim().toLowerCase()
            return (
              session.name.toLowerCase().includes(q) ||
              worktreeMatchesSearch ||
              (session.label?.name ?? '').toLowerCase().includes(q) ||
              (storeState.sessionLabels[session.id]?.name ?? '')
                .toLowerCase()
                .includes(q)
            )
          })
        : sessions

      // Compute card data for each session
      const cards = filteredSessions.map(session =>
        computeSessionCardData(session, storeState)
      )

      // Sort: labeled first, grouped by label name, then unlabeled
      cards.sort((a, b) => {
        if (a.label && !b.label) return -1
        if (!a.label && b.label) return 1
        if (a.label && b.label) return a.label.name.localeCompare(b.label.name)
        return 0
      })

      // Re-order by status group so flat array matches visual group order
      const grouped = flattenGroups(groupCardsByStatus(cards))
      const latestActivityAt = getWorktreeLastActivity(
        filteredSessions,
        worktree.created_at
      )

      latestActivityByWorktreeId.set(worktree.id, latestActivityAt)

      // Keep every worktree available, including those without a session yet.
      if (
        shouldShowCanvasWorktreeSection(worktree) &&
        (!searchQuery.trim() || worktreeMatchesSearch || grouped.length > 0)
      ) {
        readySections.push({ worktree, cards: grouped })
      }
    }

    // Sort ready worktrees: base sessions first, then selected sort mode
    readySections.sort((a, b) =>
      compareWorktreesForCanvasSort(
        a.worktree,
        b.worktree,
        latestActivityByWorktreeId,
        worktreeSortMode
      )
    )

    result.push(...readySections)

    return result
  }, [
    readyWorktrees,
    pendingWorktrees,
    sessionsByWorktreeId,
    storeState,
    searchQuery,
    worktreeSortMode,
    activeFilterTab,
  ])

  const canvasReorderEnabled =
    activeFilterTab === 'all' && searchQuery.trim().length === 0

  const canvasDraggableIds = useMemo(
    () =>
      worktreeSections.flatMap(section =>
        canManuallyReorderWorktree(section.worktree)
          ? [section.worktree.id]
          : []
      ),
    [worktreeSections]
  )

  const canvasDraggableIdSet = useMemo(
    () => new Set(canvasDraggableIds),
    [canvasDraggableIds]
  )
  const [canvasDragState, setCanvasDragState] =
    useState<CanvasWorktreeDragState>({
      draggingId: null,
      targetId: null,
      closestEdge: null,
    })
  const latestCanvasDropTargetRef = useRef<WorktreeDropSnapshot>(
    emptyWorktreeDropSnapshot
  )
  const canvasDragStateRef = useRef(canvasDragState)

  useEffect(() => {
    canvasDragStateRef.current = canvasDragState
  }, [canvasDragState])

  const getCanvasWorktreeDropTarget = useCallback(
    (dropTargets: { data: Record<string | symbol, unknown> }[]) =>
      getWorktreeDropTargetForScope(
        dropTargets,
        DRAG_SCOPE_CANVAS_WORKTREE_LIST
      ),
    []
  )

  const reorderCanvasFromDrop = useCallback(
    (activeId: string, overId: string, closestEdge: Edge | null) => {
      if (!canvasReorderEnabled || activeId === overId) return

      const oldIndex = canvasDraggableIds.indexOf(activeId)
      const newIndex = canvasDraggableIds.indexOf(overId)

      if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return

      const reorderedDraggableIds = reorderWithClosestEdge({
        items: canvasDraggableIds,
        startIndex: oldIndex,
        indexOfTarget: newIndex,
        closestEdgeOfTarget: closestEdge,
      })
      const nextDraggableIds = [...reorderedDraggableIds]
      const fullOrderedIds = worktreeSections.map(section => {
        const worktreeId = section.worktree.id
        if (!canvasDraggableIdSet.has(worktreeId)) return worktreeId
        return nextDraggableIds.shift() ?? worktreeId
      })

      reorderWorktrees.mutate({
        projectId,
        worktreeIds: fullOrderedIds.filter(worktreeId => {
          const worktree = worktrees.find(wt => wt.id === worktreeId)
          return (
            worktree != null &&
            (isBaseSession(worktree) || canManuallyReorderWorktree(worktree))
          )
        }),
        switchToManualSort: worktreeSortMode !== 'manual',
      })
      announceDrag('Worktree section reordered')
    },
    [
      canvasDraggableIdSet,
      canvasDraggableIds,
      canvasReorderEnabled,
      projectId,
      reorderWorktrees,
      worktreeSections,
      worktrees,
      worktreeSortMode,
    ]
  )

  const nativeCanvasDropHandledRef = useRef(false)

  useEffect(() => {
    return monitorForElements({
      canMonitor: ({ source }) =>
        isWorktreeDragData(source.data) &&
        source.data.projectId === projectId &&
        source.data.scope === DRAG_SCOPE_CANVAS_WORKTREE_LIST,
      onDragStart: ({ source }) => {
        if (!isWorktreeDragData(source.data)) return
        latestCanvasDropTargetRef.current = emptyWorktreeDropSnapshot
        setCanvasDragState({
          draggingId: source.data.worktreeId,
          targetId: null,
          closestEdge: null,
        })
        announceDrag('Started dragging worktree section')
      },
      onDropTargetChange: ({ location }) => {
        const snapshot = getSnapshotFromWorktreeDropTarget(
          getCanvasWorktreeDropTarget(location.current.dropTargets)
        )
        latestCanvasDropTargetRef.current = snapshot
        setCanvasDragState(state => applyWorktreeDropSnapshot(state, snapshot))
      },
      onDrag: ({ location }) => {
        const snapshot = getSnapshotFromWorktreeDropTarget(
          getCanvasWorktreeDropTarget(location.current.dropTargets)
        )
        latestCanvasDropTargetRef.current = snapshot
        setCanvasDragState(state => applyWorktreeDropSnapshot(state, snapshot))
      },
      onDrop: ({ source, location }) => {
        if (nativeCanvasDropHandledRef.current) {
          nativeCanvasDropHandledRef.current = false
          return
        }
        setCanvasDragState({
          draggingId: null,
          targetId: null,
          closestEdge: null,
        })
        if (!isWorktreeDragData(source.data)) return
        const targetSnapshot = getSnapshotFromWorktreeDropTarget(
          getCanvasWorktreeDropTarget(location.current.dropTargets)
        )
        const fallback = latestCanvasDropTargetRef.current
        const snapshot = targetSnapshot.targetId ? targetSnapshot : fallback
        latestCanvasDropTargetRef.current = emptyWorktreeDropSnapshot
        const { targetId, closestEdge } = snapshot
        if (!targetId) {
          announceDrag('Worktree section move cancelled')
          return
        }
        reorderCanvasFromDrop(source.data.worktreeId, targetId, closestEdge)
      },
    })
  }, [getCanvasWorktreeDropTarget, projectId, reorderCanvasFromDrop])

  const handleNativeCanvasDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!canvasDragState.draggingId) return
      const target = getWorktreeElementFromEventTarget({
        eventTarget: event.target,
        scope: DRAG_SCOPE_CANVAS_WORKTREE_LIST,
      })
      const snapshot = getSnapshotFromWorktreeElement({
        element: target,
        draggingId: canvasDragState.draggingId,
        clientY: event.clientY,
      })
      if (!snapshot.targetId) return

      event.preventDefault()
      latestCanvasDropTargetRef.current = snapshot
      setCanvasDragState(state => applyWorktreeDropSnapshot(state, snapshot))
    },
    [canvasDragState.draggingId]
  )

  const handleNativeCanvasDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!canvasDragState.draggingId) return
      event.preventDefault()
      event.stopPropagation()
      const fallback = latestCanvasDropTargetRef.current
      nativeCanvasDropHandledRef.current = true
      setCanvasDragState({
        draggingId: null,
        targetId: null,
        closestEdge: null,
      })
      latestCanvasDropTargetRef.current = emptyWorktreeDropSnapshot
      if (fallback.targetId) {
        reorderCanvasFromDrop(
          canvasDragState.draggingId,
          fallback.targetId,
          fallback.closestEdge
        )
      }
    },
    [canvasDragState.draggingId, reorderCanvasFromDrop]
  )

  const handleNativeCanvasDragEnd = useCallback(() => {
    latestCanvasDropTargetRef.current = emptyWorktreeDropSnapshot
    setCanvasDragState({ draggingId: null, targetId: null, closestEdge: null })
  }, [])

  useEffect(() => {
    const handleDocumentDragOver = (event: DragEvent) => {
      const draggingId = canvasDragStateRef.current.draggingId
      if (!draggingId) return
      const target = getWorktreeElementFromPoint({
        clientX: event.clientX,
        clientY: event.clientY,
        scope: DRAG_SCOPE_CANVAS_WORKTREE_LIST,
      })
      const snapshot = getSnapshotFromWorktreeElement({
        element: target,
        draggingId,
        clientY: event.clientY,
      })
      if (!snapshot.targetId) return

      event.preventDefault()
      latestCanvasDropTargetRef.current = snapshot
      setCanvasDragState(state => applyWorktreeDropSnapshot(state, snapshot))
    }

    const handleDocumentDrop = (event: DragEvent) => {
      const draggingId = canvasDragStateRef.current.draggingId
      if (!draggingId) return
      const fallback = latestCanvasDropTargetRef.current
      if (!fallback.targetId) return
      event.preventDefault()
      event.stopPropagation()
      nativeCanvasDropHandledRef.current = true
      setCanvasDragState({
        draggingId: null,
        targetId: null,
        closestEdge: null,
      })
      latestCanvasDropTargetRef.current = emptyWorktreeDropSnapshot
      reorderCanvasFromDrop(draggingId, fallback.targetId, fallback.closestEdge)
    }

    const handleDocumentDragEnd = () => {
      if (!canvasDragStateRef.current.draggingId) return
      latestCanvasDropTargetRef.current = emptyWorktreeDropSnapshot
      setCanvasDragState({
        draggingId: null,
        targetId: null,
        closestEdge: null,
      })
    }

    document.addEventListener('dragover', handleDocumentDragOver, true)
    document.addEventListener('drop', handleDocumentDrop, true)
    document.addEventListener('dragend', handleDocumentDragEnd, true)

    return () => {
      document.removeEventListener('dragover', handleDocumentDragOver, true)
      document.removeEventListener('drop', handleDocumentDrop, true)
      document.removeEventListener('dragend', handleDocumentDragEnd, true)
    }
  }, [reorderCanvasFromDrop])

  const projectSummary = useMemo(() => {
    let reviewCount = 0
    let waitingCount = 0
    let activeCount = 0
    let totalReady = 0
    for (const section of worktreeSections) {
      if (section.isPending) continue
      totalReady++
      const status = getActiveStatus(section.cards)
      if (status === 'review') reviewCount++
      if (status === 'waiting') waitingCount++
      if (
        status === 'planning' ||
        status === 'vibing' ||
        status === 'yoloing'
      ) {
        activeCount++
      }
    }
    return { totalReady, reviewCount, waitingCount, activeCount }
  }, [worktreeSections])

  // Build flat array of all cards for keyboard navigation
  const flatCards: FlatCard[] = useMemo(() => {
    const result: FlatCard[] = []
    let globalIndex = 0
    for (const section of worktreeSections) {
      // One entry per worktree
      result.push({
        worktreeId: section.worktree.id,
        worktreePath: section.worktree.path,
        card: section.cards[0] ?? null,
        globalIndex,
        isPending: section.isPending,
      })
      globalIndex++
    }
    return result
  }, [worktreeSections])

  // Selection state
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const [selectedWorktreeModal, setSelectedWorktreeModal] = useState<{
    worktreeId: string
    worktreePath: string
  } | null>(null)

  useEffect(() => {
    const reloadState = consumeWebDeviceModal(projectId)
    if (!reloadState) return

    useChatStore
      .getState()
      .setActiveSession(
        reloadState.modalWorktreeId,
        reloadState.activeSessionId
      )
    setSelectedWorktreeModal({
      worktreeId: reloadState.modalWorktreeId,
      worktreePath: reloadState.modalWorktreePath,
    })
    // Record inline so we don't need a chained effect on selectedWorktreeModal
    useChatStore
      .getState()
      .setLastOpenedForProject(
        projectId,
        reloadState.modalWorktreeId,
        reloadState.activeSessionId
      )
  }, [projectId])
  const searchInputRef = useRef<HTMLInputElement>(null)
  // Track highlighted card to survive reordering
  const highlightedCardRef = useRef<CanvasHighlight | null>(null)
  const suppressNextRestoreAutoOpenRef = useRef(false)

  // Worktree close confirmation (CMD+W on canvas)
  const [closeWorktreeTarget, setCloseWorktreeTarget] = useState<{
    worktreeId: string
    branchName?: string
  } | null>(null)

  // Git diff modal (CMD+G on canvas)
  const [canvasDiffRequest, setCanvasDiffRequest] =
    useState<DiffRequest | null>(null)

  // Sync canvas-level git diff modal open state to UI store (blocks execute_run keybinding)
  useEffect(() => {
    useUIStore.getState().setGitDiffModalOpen(!!canvasDiffRequest)
    return () => useUIStore.getState().setGitDiffModalOpen(false)
  }, [canvasDiffRequest])

  // Get current selected card's worktree info for hooks
  const selectedFlatCard =
    selectedIndex !== null ? flatCards[selectedIndex] : null

  // Use shared hooks - pass the currently selected card's worktree
  const { handlePlanApproval, handlePlanApprovalYolo } = usePlanApproval({
    worktreeId: selectedFlatCard?.worktreeId ?? '',
    worktreePath: selectedFlatCard?.worktreePath ?? '',
  })
  const { handleClearContextApproval, handleClearContextApprovalBuild } =
    useClearContextApproval({
      worktreeId: selectedFlatCard?.worktreeId ?? '',
      worktreePath: selectedFlatCard?.worktreePath ?? '',
    })
  const { handleWorktreeApproval, handleWorktreeApprovalYolo } =
    useWorktreeApproval({
      worktreeId: selectedFlatCard?.worktreeId ?? '',
      worktreePath: selectedFlatCard?.worktreePath ?? '',
      projectId: projectId ?? null,
    })

  // Archive mutations - need to handle per-worktree
  const archiveWorktree = useArchiveWorktree()
  const deleteWorktree = useDeleteWorktree()
  const closeBaseSessionClean = useCloseBaseSessionClean()
  const closeBaseSessionArchive = useCloseBaseSessionArchive()

  const closeWorktreeDirectly = useCallback(
    (worktreeId: string) => {
      if (!project) return
      const wt = visibleWorktrees.find(w => w.id === worktreeId)
      if (!wt) return
      if (isBaseSession(wt)) {
        if (preferences?.removal_behavior === 'delete') {
          closeBaseSessionClean.mutate({
            worktreeId: wt.id,
            projectId: project.id,
          })
        } else {
          closeBaseSessionArchive.mutate({
            worktreeId: wt.id,
            projectId: project.id,
          })
        }
      } else if (preferences?.removal_behavior === 'delete') {
        deleteWorktree.mutate({ worktreeId: wt.id, projectId: project.id })
      } else {
        archiveWorktree.mutate({ worktreeId: wt.id, projectId: project.id })
      }
    },
    [
      project,
      visibleWorktrees,
      preferences?.removal_behavior,
      archiveWorktree,
      deleteWorktree,
      closeBaseSessionClean,
      closeBaseSessionArchive,
    ]
  )

  const handleConfirmCloseWorktree = useCallback(() => {
    if (!closeWorktreeTarget) return
    closeWorktreeDirectly(closeWorktreeTarget.worktreeId)
    setCloseWorktreeTarget(null)
  }, [closeWorktreeTarget, closeWorktreeDirectly])

  // Listen for focus-canvas-search event
  useEffect(() => {
    const handleFocusSearch = () => {
      if (isMobile) {
        setIsMobileSearchOpen(true)
      }
      setTimeout(() => searchInputRef.current?.focus(), 0)
    }
    window.addEventListener('focus-canvas-search', handleFocusSearch)
    return () =>
      window.removeEventListener('focus-canvas-search', handleFocusSearch)
  }, [isMobile])

  // Auto-focus search input when mobile search overlay opens
  useEffect(() => {
    if (isMobileSearchOpen) {
      requestAnimationFrame(() => searchInputRef.current?.focus())
    }
  }, [isMobileSearchOpen])

  // Track session modal open state for magic command keybindings
  useEffect(() => {
    useUIStore
      .getState()
      .setSessionChatModalOpen(
        !!selectedWorktreeModal,
        selectedWorktreeModal?.worktreeId ?? null
      )
    return () => {
      // Clear global modal flag on unmount (e.g. last session → project picker)
      useUIStore.getState().setSessionChatModalOpen(false)
    }
  }, [selectedWorktreeModal])

  // Close modal when worktree is deleted/archived (e.g. PR merged)
  useEffect(() => {
    const handleCloseModal = (e: CustomEvent<{ worktreeId: string }>) => {
      if (selectedWorktreeModal?.worktreeId === e.detail.worktreeId) {
        setSelectedWorktreeModal(null)
      }
    }
    window.addEventListener(
      'close-worktree-modal',
      handleCloseModal as EventListener
    )
    return () =>
      window.removeEventListener(
        'close-worktree-modal',
        handleCloseModal as EventListener
      )
  }, [selectedWorktreeModal?.worktreeId])

  // A sidebar project-row click asks for this page itself. Close any open
  // session, and stop "restore last session" from reopening one. Declared
  // before the restore effect so the suppression is in place when it runs.
  const projectHomeRequested = useUIStore(
    state => state.pendingProjectHomeId === projectId
  )
  useEffect(() => {
    if (!projectHomeRequested) return
    useUIStore.getState().clearProjectHomeRequest(projectId)
    suppressNextRestoreAutoOpenRef.current = true
    setSelectedWorktreeModal(null)
  }, [projectHomeRequested, projectId])

  // Open modal from external triggers (e.g. base session switch)
  useEffect(() => {
    const handleOpenModal = (
      e: CustomEvent<{ worktreeId: string; worktreePath: string }>
    ) => {
      openWorktreeModal(e.detail.worktreeId, e.detail.worktreePath)
    }
    window.addEventListener(
      'open-worktree-modal',
      handleOpenModal as EventListener
    )
    return () =>
      window.removeEventListener(
        'open-worktree-modal',
        handleOpenModal as EventListener
      )
  }, [])

  // Record last opened when the active session changes while the modal is open.
  // Uses a ref for the modal so this effect is not chained off selectedWorktreeModal
  // updates from other effects (web reload / openWorktreeModal already records).
  const selectedWorktreeModalRef = useRef(selectedWorktreeModal)
  useLayoutEffect(() => {
    selectedWorktreeModalRef.current = selectedWorktreeModal
  })
  const activeSessionIdForModal = useChatStore(state =>
    selectedWorktreeModal
      ? state.activeSessionIds[selectedWorktreeModal.worktreeId]
      : undefined
  )
  const lastRecordedOpenRef = useRef<{
    worktreeId: string
    sessionId: string
  } | null>(null)
  useEffect(() => {
    const modal = selectedWorktreeModalRef.current
    if (!modal || !activeSessionIdForModal) return
    const prev = lastRecordedOpenRef.current
    if (
      prev?.worktreeId === modal.worktreeId &&
      prev.sessionId === activeSessionIdForModal
    ) {
      return
    }
    lastRecordedOpenRef.current = {
      worktreeId: modal.worktreeId,
      sessionId: activeSessionIdForModal,
    }
    useChatStore
      .getState()
      .setLastOpenedForProject(
        projectId,
        modal.worktreeId,
        activeSessionIdForModal
      )
  }, [projectId, activeSessionIdForModal])

  // Track highlighted card when selectedIndex changes (for surviving reorders)
  const handleSelectedIndexChange = useCallback(
    (index: number | null) => {
      setSelectedIndex(index)
      if (index !== null && flatCards[index]) {
        highlightedCardRef.current = getCanvasHighlight(flatCards[index])
      }
    },
    [flatCards]
  )

  // Re-sync selectedIndex when flatCards reorders (status changes, etc.)
  useEffect(() => {
    const highlighted = selectedWorktreeModal
      ? { worktreeId: selectedWorktreeModal.worktreeId }
      : highlightedCardRef.current
    if (!highlighted) return
    const cardIndex = flatCards.findIndex(
      fc => fc.worktreeId === highlighted.worktreeId
    )
    if (cardIndex !== -1 && cardIndex !== selectedIndex) {
      setSelectedIndex(cardIndex)
      return
    }
    if (cardIndex === -1 && activeFilterTab !== 'all' && flatCards.length > 0) {
      setSelectedIndex(0)
      const fallbackItem = flatCards[0]
      highlightedCardRef.current = fallbackItem?.card
        ? {
            worktreeId: fallbackItem.worktreeId,
            sessionId: fallbackItem.card.session.id,
          }
        : null
    }
  }, [selectedWorktreeModal, flatCards, selectedIndex, activeFilterTab])

  // Keep a valid selection when the selected item disappears (archive/delete/close).
  // In list layout this prefers the previous row, matching expected canvas behavior.
  // Skip while search is active — transient empty search results should not erase selection memory.
  useEffect(() => {
    if (selectedIndex === null) return
    if (searchQuery) return
    if (flatCards.length === 0) {
      setSelectedIndex(null)
      highlightedCardRef.current = null
      return
    }

    const selectedItem = flatCards[selectedIndex]
    if (selectedItem) return

    const fallbackIndex = Math.max(
      0,
      Math.min(selectedIndex - 1, flatCards.length - 1)
    )
    const fallbackItem = flatCards[fallbackIndex]
    setSelectedIndex(fallbackIndex)

    if (fallbackItem?.card) {
      highlightedCardRef.current = {
        worktreeId: fallbackItem.worktreeId,
        sessionId: fallbackItem.card.session.id,
      }
    } else {
      highlightedCardRef.current = null
    }
  }, [flatCards, selectedIndex, searchQuery, activeFilterTab])

  // Auto-open session modal for newly created worktrees / unread-session clicks
  useEffect(() => {
    const currentSessions = sessionsByWorktreeIdRef.current
    const readyWorktreeById = new Map(readyWorktrees.map(w => [w.id, w]))
    const queuedWorktreeIds = [
      ...useUIStore.getState().autoOpenSessionWorktreeIds,
    ]
    for (const worktreeId of queuedWorktreeIds) {
      const worktree = readyWorktreeById.get(worktreeId)
      if (!worktree) continue

      const targetSessionId =
        useUIStore.getState().pendingAutoOpenSessionIds[worktreeId]

      // Explicit session opens (e.g. clicking a finished unread session) should
      // not wait for dashboard session-count queries. SessionChatModal and
      // ChatWindow fetch their own data and can render from the active ID.
      if (targetSessionId) {
        const autoOpen = useUIStore
          .getState()
          .consumeAutoOpenSession(worktreeId)
        if (!autoOpen.shouldOpen) continue

        const sessionId = autoOpen.sessionId ?? targetSessionId

        const exactCardIndex = flatCards.findIndex(
          fc =>
            fc.worktreeId === worktreeId && fc.card?.session.id === sessionId
        )
        const worktreeCardIndex =
          exactCardIndex !== -1
            ? exactCardIndex
            : flatCards.findIndex(
                fc => !fc.isPending && fc.card && fc.worktreeId === worktreeId
              )
        if (worktreeCardIndex !== -1) {
          setSelectedIndex(worktreeCardIndex)
          highlightedCardRef.current = {
            worktreeId,
            sessionId,
          }
        }

        useChatStore.getState().setActiveSession(worktreeId, sessionId)
        // The restore effect below runs in the same pass and still sees no
        // open modal. It must not reopen another session over this one: its
        // session list can predate the session just created (agent dialog).
        suppressNextRestoreAutoOpenRef.current = true
        openWorktreeModal(worktreeId, worktree.path)
        break
      }

      const sessionData = currentSessions.get(worktreeId)
      if (!sessionData?.sessions.length) continue

      const autoOpen = useUIStore.getState().consumeAutoOpenSession(worktreeId)
      if (!autoOpen.shouldOpen) continue

      // Use specific session if provided, otherwise fall back to first session
      const targetSession = sessionData.sessions[0]

      if (worktree && targetSession) {
        // Find the index in flatCards for keyboard selection
        const cardIndex = flatCards.findIndex(
          fc =>
            fc.worktreeId === worktreeId &&
            fc.card?.session.id === targetSession.id
        )
        if (cardIndex !== -1) {
          setSelectedIndex(cardIndex)
          highlightedCardRef.current = {
            worktreeId,
            sessionId: targetSession.id,
          }
        }

        // Set active session so the modal opens on the right tab
        useChatStore.getState().setActiveSession(worktreeId, targetSession.id)
        openWorktreeModal(worktreeId, worktree.path)
        break // Only one per render cycle
      }
    }
    // sessionsFingerprint tracks when session data changes (stable string, not Map reference)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    autoOpenSessionSignal,
    sessionsFingerprint,
    readyWorktrees,
    flatCards,
    openWorktreeModal,
  ])

  // Auto-select session when dashboard opens (visual selection only, no modal unless restore_last_session is on)
  // Prefers last opened per project, then persisted active session per worktree, falls back to first card
  useEffect(() => {
    // The canvas data can already be cached when the user returns from a
    // remote project, and the bootstrap seeds every session list in one
    // round-trip. Do not make the one-time reopen decision before local
    // preferences have loaded, or `restore_last_session` is treated as false.
    if (shouldWaitForCanvasRestorePreferences(preferencesQuery)) return
    if (selectedIndex !== null || selectedWorktreeModal) return
    if (flatCards.length === 0) return

    const { activeSessionIds, lastActiveWorktreeId, lastOpenedPerProject } =
      useChatStore.getState()
    let targetIndex = -1
    let shouldAutoOpenModal = false
    let resolvedLastOpenedSessionId: string | null = null

    // First: check lastOpenedPerProject for this project
    const lastOpened = lastOpenedPerProject[projectId]
    if (lastOpened) {
      const worktreeSessions =
        sessionsByWorktreeIdRef.current.get(lastOpened.worktreeId)?.sessions ??
        []
      const hasSavedSession = worktreeSessions.some(
        session => session.id === lastOpened.sessionId
      )
      resolvedLastOpenedSessionId = hasSavedSession
        ? lastOpened.sessionId
        : (worktreeSessions[0]?.id ?? null)

      for (const fc of flatCards) {
        if (!fc.card || fc.isPending) continue
        if (
          fc.worktreeId === lastOpened.worktreeId &&
          fc.card.session.id === lastOpened.sessionId
        ) {
          targetIndex = fc.globalIndex
          // Auto-open modal if restore_last_session is enabled
          if (preferences?.restore_last_session) {
            shouldAutoOpenModal = true
          }
          break
        }
      }

      // In list layout (or reordered cards), there may be only one card per worktree,
      // so exact session match can fail even when the worktree exists.
      if (targetIndex === -1) {
        const worktreeCard = flatCards.find(
          fc =>
            !fc.isPending &&
            fc.card !== null &&
            fc.worktreeId === lastOpened.worktreeId
        )
        if (worktreeCard) {
          targetIndex = worktreeCard.globalIndex
          if (preferences?.restore_last_session) {
            shouldAutoOpenModal = true
          }
        }
      }
    }

    // Second: check the last active worktree's session. That is a real last
    // active session, so it reopens like the last opened one. The two
    // fallbacks below are selection only — neither names a session the user
    // left open, and opening an arbitrary one on launch would be wrong.
    if (targetIndex === -1 && lastActiveWorktreeId) {
      const lastActiveSessionId = activeSessionIds[lastActiveWorktreeId]
      if (lastActiveSessionId) {
        for (const fc of flatCards) {
          if (!fc.card || fc.isPending) continue
          if (
            fc.worktreeId === lastActiveWorktreeId &&
            fc.card.session.id === lastActiveSessionId
          ) {
            targetIndex = fc.globalIndex
            if (preferences?.restore_last_session) {
              shouldAutoOpenModal = true
            }
            break
          }
        }
      }
    }

    // Fallback: check any worktree's persisted active session
    if (targetIndex === -1) {
      for (const fc of flatCards) {
        if (!fc.card || fc.isPending) continue
        const activeId = activeSessionIds[fc.worktreeId]
        if (activeId && fc.card.session.id === activeId) {
          targetIndex = fc.globalIndex
          break
        }
      }
    }

    // Fall back to first non-pending card
    if (targetIndex === -1) {
      const firstCardIndex = flatCards.findIndex(
        fc => fc.card !== null && !fc.isPending
      )
      if (firstCardIndex === -1) return
      targetIndex = firstCardIndex
    }

    const targetCard = flatCards[targetIndex]
    const suppressRestoreAutoOpen = suppressNextRestoreAutoOpenRef.current
    if (suppressRestoreAutoOpen) {
      suppressNextRestoreAutoOpenRef.current = false
    }
    setSelectedIndex(targetIndex)
    if (targetCard?.card) {
      // Sync projects store so commands (CMD+O, open terminal, etc.) work immediately
      useProjectsStore.getState().selectWorktree(targetCard.worktreeId)
      useChatStore
        .getState()
        .registerWorktreePath(targetCard.worktreeId, targetCard.worktreePath)

      // Auto-open SessionChatModal if restore_last_session is enabled
      if (shouldAutoOpenModal && !suppressRestoreAutoOpen) {
        const sessionIdToOpen =
          lastOpened && targetCard.worktreeId === lastOpened.worktreeId
            ? (resolvedLastOpenedSessionId ?? targetCard.card.session.id)
            : targetCard.card.session.id

        useChatStore
          .getState()
          .setActiveSession(targetCard.worktreeId, sessionIdToOpen)
        openWorktreeModal(targetCard.worktreeId, targetCard.worktreePath)
      }
    }
  }, [
    flatCards,
    selectedIndex,
    selectedWorktreeModal,
    projectId,
    preferences,
    openWorktreeModal,
  ])

  // Handle clicking on a worktree row - open modal
  const handleWorktreeClick = useCallback(
    (worktreeId: string, worktreePath: string) => {
      openWorktreeModal(worktreeId, worktreePath)

      // Persist last-opened project context immediately on open so project switch
      // restore does not depend on a subsequent tab change event.
      const { activeSessionIds, setActiveSession, setLastOpenedForProject } =
        useChatStore.getState()
      const existingSessionId = activeSessionIds[worktreeId]
      const firstSessionId =
        sessionsByWorktreeIdRef.current.get(worktreeId)?.sessions[0]?.id
      const targetSessionId = existingSessionId ?? firstSessionId

      if (targetSessionId) {
        if (!existingSessionId) {
          setActiveSession(worktreeId, targetSessionId)
        }
        setLastOpenedForProject(projectId, worktreeId, targetSessionId)
      }
    },
    [openWorktreeModal, projectId]
  )

  // Phone only: worktrees whose session list is open under their row. Local
  // state, not the sidebar's expandedWorktreeIds — that tree is desktop state.
  const [expandedWorktreeIds, setExpandedWorktreeIds] = useState<
    ReadonlySet<string>
  >(() => new Set())
  const toggleWorktreeSessions = useCallback((worktreeId: string) => {
    setExpandedWorktreeIds(prev => {
      const next = new Set(prev)
      if (!next.delete(worktreeId)) next.add(worktreeId)
      return next
    })
  }, [])
  const openWorktreeSession = useCallback(
    (worktreeId: string, worktreePath: string, sessionId: string) => {
      useChatStore.getState().setActiveSession(worktreeId, sessionId)
      openWorktreeModal(worktreeId, worktreePath)
    },
    [openWorktreeModal]
  )

  // Handle selection from keyboard nav
  const handleSelect = useCallback(
    (index: number) => {
      const item = flatCards[index]
      if (item && !item.isPending) {
        handleWorktreeClick(item.worktreeId, item.worktreePath)
      }
    },
    [flatCards, handleWorktreeClick]
  )

  const moveSelectedWorktreeByKeyboard = useCallback(
    (direction: -1 | 1) => {
      if (!canvasReorderEnabled || reorderWorktrees.isPending) return

      const selectedItem =
        selectedIndex === null ? null : (flatCards[selectedIndex] ?? null)
      const selectedWorktreeId =
        selectedItem?.worktreeId ??
        useProjectsStore.getState().selectedWorktreeId ??
        null
      if (!selectedWorktreeId || selectedItem?.isPending) return

      const activeId = selectedWorktreeId
      const oldIndex = canvasDraggableIds.indexOf(activeId)
      if (oldIndex === -1) return

      const targetId = canvasDraggableIds[oldIndex + direction]
      if (!targetId) return

      if (selectedItem?.card) {
        highlightedCardRef.current = {
          worktreeId: activeId,
          sessionId: selectedItem.card.session.id,
        }
      } else {
        highlightedCardRef.current = null
      }

      reorderCanvasFromDrop(
        activeId,
        targetId,
        direction > 0 ? 'bottom' : 'top'
      )
    },
    [
      canvasDraggableIds,
      canvasReorderEnabled,
      flatCards,
      reorderCanvasFromDrop,
      reorderWorktrees.isPending,
      selectedIndex,
    ]
  )

  // Handle selection change for tracking in store
  const syncSelectionToStore = useCallback(
    (index: number) => {
      const item = flatCards[index]
      if (item) {
        // Sync projects store so CMD+O, CMD+M (magic modal), etc. use the correct worktree
        useProjectsStore.getState().selectWorktree(item.worktreeId)
        // Register worktree path so OpenInModal can find it
        useChatStore
          .getState()
          .registerWorktreePath(item.worktreeId, item.worktreePath)
      }
    },
    [flatCards]
  )

  useEffect(() => {
    const handleMoveSelectedWorktree = (event: Event) => {
      const direction = (event as CustomEvent).detail?.direction
      if (direction === 'up') moveSelectedWorktreeByKeyboard(-1)
      if (direction === 'down') moveSelectedWorktreeByKeyboard(1)
    }

    window.addEventListener(
      'move-selected-worktree',
      handleMoveSelectedWorktree
    )
    return () =>
      window.removeEventListener(
        'move-selected-worktree',
        handleMoveSelectedWorktree
      )
  }, [moveSelectedWorktreeByKeyboard])

  const handleFilterTabChange = useCallback(
    (value: CanvasFilterTab) => {
      if (value === activeFilterTab) return
      suppressNextRestoreAutoOpenRef.current = true
      setActiveFilterTab(value)
    },
    [activeFilterTab]
  )

  const handleFilterTabKeyboardNav = useCallback(
    (delta: -1 | 1) => {
      const currentIndex = canvasFilterTabs.findIndex(
        tab => tab.value === activeFilterTab
      )
      const safeCurrentIndex = currentIndex === -1 ? 0 : currentIndex
      const nextIndex =
        (safeCurrentIndex + delta + canvasFilterTabs.length) %
        canvasFilterTabs.length
      const nextTab = canvasFilterTabs[nextIndex]

      if (nextTab) {
        handleFilterTabChange(nextTab.value)
      }
    },
    [activeFilterTab, canvasFilterTabs, handleFilterTabChange]
  )
  const handleNavigateFilterTabLeft = useCallback(() => {
    handleFilterTabKeyboardNav(-1)
  }, [handleFilterTabKeyboardNav])
  const handleNavigateFilterTabRight = useCallback(() => {
    handleFilterTabKeyboardNav(1)
  }, [handleFilterTabKeyboardNav])

  // Keep selectedWorktreeId in sync whenever selectedIndex changes (click, keyboard, or external)
  // This fixes the bug where closing a session calls selectProject() which clears selectedWorktreeId,
  // but the dashboard still has a card selected via selectedIndex
  useEffect(() => {
    if (selectedIndex !== null) {
      syncSelectionToStore(selectedIndex)
    }
  }, [selectedIndex, syncSelectionToStore])

  // CMD+1–9: open worktree by index (dispatched by centralized keybinding system)
  const onOpenWorktreeByIndex = useEffectEvent((e: Event) => {
    const index = (e as CustomEvent).detail?.index as number
    if (typeof index !== 'number') return
    // First flat-card index per worktree (O(n) once, then O(1) lookups)
    const firstFlatIndexByWorktreeId = new Map<string, number>()
    for (let i = 0; i < flatCards.length; i++) {
      const fc = flatCards[i]
      if (fc && !firstFlatIndexByWorktreeId.has(fc.worktreeId)) {
        firstFlatIndexByWorktreeId.set(fc.worktreeId, i)
      }
    }
    // Find the nth non-pending worktree section
    let count = 0
    for (const section of worktreeSections) {
      if (section.isPending) continue
      if (count === index) {
        const flatIndex = firstFlatIndexByWorktreeId.get(section.worktree.id)
        if (flatIndex !== undefined) handleSelectedIndexChange(flatIndex)
        handleWorktreeClick(section.worktree.id, section.worktree.path)
        return
      }
      count++
    }
  })

  useEffect(() => {
    const handleOpenWorktreeByIndex = (e: Event) => onOpenWorktreeByIndex(e)
    window.addEventListener('open-worktree-by-index', handleOpenWorktreeByIndex)
    return () =>
      window.removeEventListener(
        'open-worktree-by-index',
        handleOpenWorktreeByIndex
      )
  }, [])

  // Cancel running session via cancel-prompt event (dispatched by centralized keybinding system)
  useEffect(() => {
    const handleCancelPrompt = () => {
      // Skip when session modal is open — ChatWindow handles it in that case
      if (useUIStore.getState().sessionChatModalOpen) return

      if (!selectedFlatCard?.card) return
      const sessionId = selectedFlatCard.card.session.id
      const worktreeId = selectedFlatCard.worktreeId
      const isSending =
        useChatStore.getState().sendingSessionIds[sessionId] ?? false
      if (isSending) {
        void cancelChatMessage(sessionId, worktreeId)
      }
    }

    window.addEventListener('cancel-prompt', handleCancelPrompt)
    return () => window.removeEventListener('cancel-prompt', handleCancelPrompt)
  }, [selectedFlatCard])

  // Get selected card for shortcut events
  const selectedCard = selectedFlatCard?.card ?? null

  // Shortcut events (plan, approve) - must be before keyboard nav to get dialog states
  const {
    planDialogPath,
    planDialogContent,
    planApprovalContext,
    planDialogCard,
    closePlanDialog,
  } = useCanvasShortcutEvents({
    selectedCard,
    enabled: !selectedWorktreeModal && selectedIndex !== null,
    worktreeId: selectedFlatCard?.worktreeId ?? '',
    worktreePath: selectedFlatCard?.worktreePath ?? '',
    onPlanApproval: (card, updatedPlan) =>
      card.session.backend === 'cursor'
        ? handleClearContextApprovalBuild(card, updatedPlan)
        : handlePlanApproval(card, updatedPlan),
    onPlanApprovalYolo: (card, updatedPlan) =>
      card.session.backend === 'cursor'
        ? handleClearContextApproval(card, updatedPlan)
        : handlePlanApprovalYolo(card, updatedPlan),
    onClearContextApproval: (card, updatedPlan) =>
      handleClearContextApproval(card, updatedPlan),
    onClearContextApprovalBuild: (card, updatedPlan) =>
      handleClearContextApprovalBuild(card, updatedPlan),
    onWorktreeApproval: handleWorktreeApproval
      ? (card, updatedPlan) => handleWorktreeApproval(card, updatedPlan)
      : null,
    onWorktreeApprovalYolo: handleWorktreeApprovalYolo
      ? (card, updatedPlan) => handleWorktreeApprovalYolo(card, updatedPlan)
      : null,
    skipLabelHandling: true,
  })

  // Worktree label modal state
  const [worktreeLabelModalOpen, setWorktreeLabelModalOpen] = useState(false)
  const [worktreeLabelTarget, setWorktreeLabelTarget] = useState<{
    worktreeId: string
    currentLabels: LabelData[]
  } | null>(null)
  const [labelDeleteTarget, setLabelDeleteTarget] = useState<{
    label: LabelData
    assignedCount: number
  } | null>(null)

  /** A worktree's labels, merged with the project's pinned state. */
  const resolveWorktreeLabels = useCallback(
    (worktree: Worktree) =>
      mergePinnedLabels(getWorktreeLabels(worktree), projectPinnedLabels),
    [projectPinnedLabels]
  )

  const openWorktreeLabelModal = useCallback(
    (worktree: Worktree) => {
      setWorktreeLabelTarget({
        worktreeId: worktree.id,
        currentLabels: resolveWorktreeLabels(worktree),
      })
      setWorktreeLabelModalOpen(true)
    },
    [resolveWorktreeLabels]
  )

  // Listen for toggle-session-label event — open label modal for worktree
  const onToggleSessionLabel = useEffectEvent(() => {
    if (selectedIndex === null) return
    const flatCard = flatCards[selectedIndex]
    if (!flatCard) return

    const section = worktreeSections.find(
      s => s.worktree.id === flatCard.worktreeId
    )
    if (!section) return

    openWorktreeLabelModal(section.worktree)
  })

  useEffect(() => {
    if (!!selectedWorktreeModal || selectedIndex === null) return

    const handleToggleLabel = () => onToggleSessionLabel()
    window.addEventListener('toggle-session-label', handleToggleLabel)
    return () =>
      window.removeEventListener('toggle-session-label', handleToggleLabel)
  }, [selectedWorktreeModal, selectedIndex])

  // Linked projects modal (opened by MagicModal via UI store)
  const linkedProjectsModalOpen = useUIStore(
    state => state.linkedProjectsModalOpen
  )
  const handleLinkedProjectsModalChange = useCallback((open: boolean) => {
    useUIStore.getState().setLinkedProjectsModalOpen(open)
  }, [])

  // CMD+G: Open git diff for selected worktree
  useEffect(() => {
    if (!!selectedWorktreeModal || selectedIndex === null) return

    const handleOpenGitDiff = (e: Event) => {
      const requestedType = (e as CustomEvent).detail?.type as
        | 'uncommitted'
        | 'branch'
        | undefined

      const flatCard = flatCards[selectedIndex]
      if (!flatCard) return

      const section = worktreeSections.find(
        s => s.worktree.id === flatCard.worktreeId
      )
      if (!section) return

      const isBase = isBaseSession(section.worktree)
      const defaultBranch = project?.default_branch ?? 'main'

      setCanvasDiffRequest(prev => {
        if (requestedType) {
          return getCanvasDiffRequest(
            section.worktree,
            defaultBranch,
            requestedType
          )
        }
        if (prev) {
          return {
            ...prev,
            type: prev.type === 'uncommitted' ? 'branch' : 'uncommitted',
          }
        }
        return getCanvasDiffRequest(
          section.worktree,
          defaultBranch,
          isBase ? 'uncommitted' : 'branch'
        )
      })
    }

    window.addEventListener('open-git-diff', handleOpenGitDiff)
    return () => window.removeEventListener('open-git-diff', handleOpenGitDiff)
  }, [
    selectedWorktreeModal,
    selectedIndex,
    flatCards,
    worktreeSections,
    project?.default_branch,
  ])

  /**
   * Write a worktree's full label list. Patches the query cache first so the
   * submenu check marks flip at once, and rolls back when the write fails.
   *
   * Clearing `label` matters: `update_worktree_labels` clears the legacy field
   * on the backend, and `getWorktreeLabels` falls back to it when `labels` is
   * empty. Without this, removing the last label looks like it did nothing
   * until the refetch lands.
   */
  const applyWorktreeLabels = useCallback(
    async (worktreeId: string, labels: LabelData[]) => {
      const queryKey = projectsQueryKeys.worktrees(projectId)
      const previous = queryClient.getQueryData<Worktree[]>(queryKey)

      queryClient.setQueryData<Worktree[]>(queryKey, old =>
        old?.map(wt =>
          wt.id === worktreeId ? { ...wt, labels, label: undefined } : wt
        )
      )
      useProjectsStore
        .getState()
        .setProjectCanvasLabels(
          projectId,
          mergeLabelRegistry(projectLabels, labels)
        )

      try {
        await invoke('update_worktree_labels', { worktreeId, labels })
        queryClient.invalidateQueries({ queryKey })
      } catch (error) {
        if (previous) queryClient.setQueryData(queryKey, previous)
        toast.error(`Failed to update labels: ${error}`)
      }
    },
    [projectId, projectLabels, queryClient]
  )

  const handleWorktreeLabelApply = useCallback(
    async (labels: LabelData[]) => {
      if (!worktreeLabelTarget) return
      // The modal reads its selection from this mirror, not from the query.
      setWorktreeLabelTarget(target =>
        target ? { ...target, currentLabels: labels } : target
      )
      await applyWorktreeLabels(worktreeLabelTarget.worktreeId, labels)
    },
    [applyWorktreeLabels, worktreeLabelTarget]
  )

  const handleLabelPinnedChange = useCallback(
    async (label: LabelData, pinned: boolean) => {
      const nextPinnedLabels = setLabelPinned(
        projectPinnedLabels,
        label,
        pinned
      )

      useProjectsStore
        .getState()
        .setProjectCanvasPinnedLabels(projectId, nextPinnedLabels)
      useProjectsStore
        .getState()
        .setProjectCanvasLabels(
          projectId,
          mergeLabelRegistry(projectLabels, [{ ...label, pinned }])
        )

      const worktreesToUpdate = worktreeSections.flatMap(s => {
        const wt = s.worktree
        return getWorktreeLabels(wt).some(
          existing => existing.name.toLowerCase() === label.name.toLowerCase()
        )
          ? [wt]
          : []
      })

      if (worktreesToUpdate.length > 0) {
        const results = await Promise.allSettled(
          worktreesToUpdate.map(wt =>
            invoke('update_worktree_labels', {
              worktreeId: wt.id,
              labels: getWorktreeLabels(wt).map(existing =>
                existing.name.toLowerCase() === label.name.toLowerCase()
                  ? { ...existing, pinned }
                  : existing
              ),
            })
          )
        )

        const failures = results.filter(r => r.status === 'rejected')
        if (failures.length > 0) {
          toast.error(
            `Failed to update pinned state for ${failures.length} worktree(s)`
          )
        }

        queryClient.invalidateQueries({
          queryKey: projectsQueryKeys.worktrees(projectId),
        })
      }

      setWorktreeLabelTarget(target =>
        target
          ? {
              ...target,
              currentLabels: mergePinnedLabels(
                target.currentLabels.map(existing =>
                  existing.name.toLowerCase() === label.name.toLowerCase()
                    ? { ...existing, pinned }
                    : existing
                ),
                nextPinnedLabels
              ),
            }
          : target
      )
    },
    [
      projectId,
      projectLabels,
      projectPinnedLabels,
      queryClient,
      worktreeSections,
    ]
  )

  const handleLabelColorChange = useCallback(
    async (labelName: string, newColor: string, newName = labelName) => {
      useProjectsStore
        .getState()
        .setProjectCanvasLabels(
          projectId,
          updateWorktreeLabelsByName(
            projectLabels,
            labelName,
            newColor,
            newName
          )
        )

      if (
        projectPinnedLabels.some(
          label => label.name.toLowerCase() === labelName.toLowerCase()
        )
      ) {
        useProjectsStore.getState().setProjectCanvasPinnedLabels(
          projectId,
          projectPinnedLabels.map(label =>
            label.name.toLowerCase() === labelName.toLowerCase()
              ? { ...label, name: newName, color: newColor }
              : label
          )
        )
      }

      const worktreesToUpdate = worktreeSections.flatMap(s => {
        const wt = s.worktree
        return getWorktreeLabels(wt).some(
          label => label.name.toLowerCase() === labelName.toLowerCase()
        )
          ? [wt]
          : []
      })

      if (worktreesToUpdate.length === 0) return

      const results = await Promise.allSettled(
        worktreesToUpdate.map(wt =>
          invoke('update_worktree_labels', {
            worktreeId: wt.id,
            labels: updateWorktreeLabelsByName(
              getWorktreeLabels(wt),
              labelName,
              newColor,
              newName
            ),
          })
        )
      )

      const failures = results.filter(r => r.status === 'rejected')
      if (failures.length > 0) {
        toast.error(
          `Failed to update the label of ${failures.length} worktree(s)`
        )
      }

      queryClient.invalidateQueries({
        queryKey: projectsQueryKeys.worktrees(projectId),
      })
    },
    [
      projectId,
      projectLabels,
      projectPinnedLabels,
      worktreeSections,
      queryClient,
    ]
  )

  const handleDeleteLabelRequest = useCallback(
    (label: LabelData) => {
      const allWorktrees = [...readyWorktrees, ...pendingWorktrees]
      setLabelDeleteTarget({
        label,
        assignedCount: countWorktreesWithLabel(allWorktrees, label.name),
      })
    },
    [readyWorktrees, pendingWorktrees]
  )

  const handleConfirmDeleteLabel = useCallback(async () => {
    if (!labelDeleteTarget) return

    const labelName = labelDeleteTarget.label.name
    const allWorktrees = [...readyWorktrees, ...pendingWorktrees]
    const worktreesToUpdate = allWorktrees.filter(wt =>
      getWorktreeLabels(wt).some(
        label => label.name.toLowerCase() === labelName.toLowerCase()
      )
    )

    useProjectsStore
      .getState()
      .setProjectCanvasLabels(
        projectId,
        deleteLabelFromRegistry(projectLabels, labelName)
      )
    useProjectsStore
      .getState()
      .setProjectCanvasPinnedLabels(
        projectId,
        deleteLabelFromRegistry(projectPinnedLabels, labelName)
      )

    if (worktreesToUpdate.length > 0) {
      const results = await Promise.allSettled(
        worktreesToUpdate.map(wt =>
          invoke('update_worktree_labels', {
            worktreeId: wt.id,
            labels: removeLabelFromLabels(getWorktreeLabels(wt), labelName),
          })
        )
      )

      const failures = results.filter(r => r.status === 'rejected')
      if (failures.length > 0) {
        toast.error(
          `Failed to delete label from ${failures.length} worktree(s)`
        )
      } else {
        toast.success(`Deleted label "${labelName}"`)
      }

      queryClient.invalidateQueries({
        queryKey: projectsQueryKeys.worktrees(projectId),
      })
    } else {
      toast.success(`Deleted label "${labelName}"`)
    }

    setWorktreeLabelTarget(target =>
      target
        ? {
            ...target,
            currentLabels: removeLabelFromLabels(
              target.currentLabels,
              labelName
            ),
          }
        : target
    )
    setLabelDeleteTarget(null)
  }, [
    labelDeleteTarget,
    pendingWorktrees,
    projectId,
    projectLabels,
    projectPinnedLabels,
    queryClient,
    readyWorktrees,
  ])

  // Keyboard navigation - disable when any modal/dialog is open
  const isModalOpen =
    !!selectedWorktreeModal ||
    !!planDialogPath ||
    !!planDialogContent ||
    worktreeLabelModalOpen ||
    !!labelDeleteTarget
  const { cardRefs } = useCanvasKeyboardNav({
    cards: flatCards,
    selectedIndex,
    onSelectedIndexChange: handleSelectedIndexChange,
    onSelect: handleSelect,
    onNavigateLeft: handleNavigateFilterTabLeft,
    onNavigateRight: handleNavigateFilterTabRight,
    onMoveUp: () => moveSelectedWorktreeByKeyboard(-1),
    onMoveDown: () => moveSelectedWorktreeByKeyboard(1),
    enabled: !isModalOpen,
    onSelectionChange: syncSelectionToStore,
  })

  // Handle approve from dialog (with updated plan content)
  // Cursor can't switch modes on a resumed session, so redirect to clear-context (new session)
  const isDialogCardCursor = planDialogCard?.session.backend === 'cursor'
  const handleDialogApprove = useCallback(
    (updatedPlan: string) => {
      if (planDialogCard) {
        if (isDialogCardCursor) {
          handleClearContextApprovalBuild(planDialogCard, updatedPlan)
        } else {
          handlePlanApproval(planDialogCard, updatedPlan)
        }
      }
    },
    [
      planDialogCard,
      handlePlanApproval,
      handleClearContextApprovalBuild,
      isDialogCardCursor,
    ]
  )

  const handleDialogApproveYolo = useCallback(
    (updatedPlan: string) => {
      if (planDialogCard) {
        if (isDialogCardCursor) {
          handleClearContextApproval(planDialogCard, updatedPlan)
        } else {
          handlePlanApprovalYolo(planDialogCard, updatedPlan)
        }
      }
    },
    [
      planDialogCard,
      handlePlanApprovalYolo,
      handleClearContextApproval,
      isDialogCardCursor,
    ]
  )

  const handleDialogClearContextApprove = useCallback(
    (updatedPlan: string) => {
      if (planDialogCard) {
        handleClearContextApproval(planDialogCard, updatedPlan)
      }
    },
    [planDialogCard, handleClearContextApproval]
  )

  const handleDialogClearContextApproveBuild = useCallback(
    (updatedPlan: string) => {
      if (planDialogCard) {
        handleClearContextApprovalBuild(planDialogCard, updatedPlan)
      }
    },
    [planDialogCard, handleClearContextApprovalBuild]
  )

  const handleDialogWorktreeApprove = useCallback(
    (updatedPlan: string) => {
      if (planDialogCard && handleWorktreeApproval) {
        handleWorktreeApproval(planDialogCard, updatedPlan)
      }
    },
    [planDialogCard, handleWorktreeApproval]
  )

  const handleDialogWorktreeApproveYolo = useCallback(
    (updatedPlan: string) => {
      if (planDialogCard && handleWorktreeApprovalYolo) {
        handleWorktreeApprovalYolo(planDialogCard, updatedPlan)
      }
    },
    [planDialogCard, handleWorktreeApprovalYolo]
  )

  // Listen for close-session-or-worktree event to handle CMD+W
  useEffect(() => {
    const handleCloseSessionOrWorktree = (e: Event) => {
      // If modal is open, SessionChatModal intercepts CMD+W — let it handle
      if (selectedWorktreeModal) return

      // Consume the event to prevent the legacy useCloseSessionOrWorktreeKeybinding fallback
      e.stopImmediatePropagation()

      // No modal open — close the worktree of the selected card
      if (selectedIndex !== null && flatCards[selectedIndex]) {
        const item = flatCards[selectedIndex]
        if (!item.card) return // pending worktree, skip

        const section = worktreeSections.find(
          s => s.worktree.id === item.worktreeId
        )
        if (preferences?.confirm_session_close === false) {
          closeWorktreeDirectly(item.worktreeId)
        } else {
          setCloseWorktreeTarget({
            worktreeId: item.worktreeId,
            branchName: section?.worktree.branch,
          })
        }
      }
    }

    window.addEventListener(
      'close-session-or-worktree',
      handleCloseSessionOrWorktree,
      {
        capture: true,
      }
    )
    return () =>
      window.removeEventListener(
        'close-session-or-worktree',
        handleCloseSessionOrWorktree,
        { capture: true }
      )
  }, [
    selectedWorktreeModal,
    selectedIndex,
    flatCards,
    worktreeSections,
    preferences?.confirm_session_close,
    closeWorktreeDirectly,
  ])

  // Listen for create-new-session event to handle CMD+T / picker shortcut
  useEffect(() => {
    const handleCreateNewSession = (e: Event) => {
      // Don't create if modal is already open
      if (selectedWorktreeModal) return

      // Use selected card, or fallback to first card
      const item =
        selectedIndex !== null ? flatCards[selectedIndex] : flatCards[0]
      if (!item) return

      e.stopImmediatePropagation()
      const intent =
        (e as CustomEvent<{ intent?: NewSessionModeIntent }>).detail?.intent ??
        'picker'

      useUIStore.getState().openNewSessionModeModal({
        worktreeId: item.worktreeId,
        worktreePath: item.worktreePath,
        origin: 'canvas',
        intent,
      })
    }

    window.addEventListener('create-new-session', handleCreateNewSession, {
      capture: true,
    })
    return () =>
      window.removeEventListener('create-new-session', handleCreateNewSession, {
        capture: true,
      })
  }, [selectedWorktreeModal, selectedIndex, flatCards])

  // Listen for open-session-modal event (fired by ChatWindow when creating new session inside modal,
  // or by UnreadBell to open a session on the project canvas)
  const onOpenWorktreeModal = useEffectEvent(
    (worktreeId: string, worktreePath: string) => {
      openWorktreeModal(worktreeId, worktreePath)
    }
  )

  useEffect(() => {
    const handleOpenSessionModal = (
      e: CustomEvent<{
        sessionId: string
        worktreeId?: string
        worktreePath?: string
      }>
    ) => {
      const { sessionId, worktreeId, worktreePath } = e.detail

      // If worktreeId/worktreePath provided, open the modal for that worktree
      // (e.g. from UnreadBell navigating to a session on the project canvas)
      if (worktreeId && worktreePath) {
        if (sessionId) {
          highlightedCardRef.current = { worktreeId, sessionId }
          useChatStore.getState().setActiveSession(worktreeId, sessionId)
        }
        onOpenWorktreeModal(worktreeId, worktreePath)
        return
      }

      // Otherwise, the modal is already open — just switch tab
      if (selectedWorktreeModal) {
        useChatStore
          .getState()
          .setActiveSession(
            selectedWorktreeModal.worktreeId,
            e.detail.sessionId
          )
      }
    }

    window.addEventListener(
      'open-session-modal',
      handleOpenSessionModal as EventListener
    )
    return () =>
      window.removeEventListener(
        'open-session-modal',
        handleOpenSessionModal as EventListener
      )
  }, [selectedWorktreeModal])

  // Periodically refresh git status for all worktrees while on the dashboard
  useEffect(() => {
    if (!isTauri() || !projectId || readyWorktrees.length === 0 || isPlain)
      return

    const refreshMs = getCanvasStatusRefreshMs(preferences?.git_poll_interval)
    const interval = setInterval(() => {
      if (document.hasFocus()) {
        fetchWorktreesStatus(projectId)
      }
    }, refreshMs)

    return () => clearInterval(interval)
  }, [
    projectId,
    readyWorktrees.length,
    preferences?.git_poll_interval,
    isPlain,
  ])

  // Refresh git status when session modal closes (user returns to canvas)
  const prevModalRef = useRef(selectedWorktreeModal)
  useEffect(() => {
    const wasOpen = !!prevModalRef.current
    const isOpen = !!selectedWorktreeModal
    prevModalRef.current = selectedWorktreeModal

    if (wasOpen && !isOpen && isTauri() && projectId && !isPlain) {
      fetchWorktreesStatus(projectId)
    }
  }, [selectedWorktreeModal, projectId, isPlain])

  // Check if loading
  const isLoading =
    projectsLoading ||
    worktreesLoading ||
    (readyWorktrees.length > 0 &&
      readyWorktrees.some(wt => !sessionsByWorktreeId.has(wt.id)))

  // A failed load must not spin forever: a worktree whose session list failed
  // never lands in sessionsByWorktreeId, so isLoading would stay true.
  const loadError =
    worktreesError ?? sessionQueries.find(q => q.isError && !q.data)?.error
  if ((isLoading || loadError) && worktreeSections.length === 0) {
    // Retry every load this view waits for (see isLoading above).
    const retryLoad = () =>
      Promise.all([
        projectsLoading
          ? retryQuery(queryClient, projectsQueryKeys.list())
          : null,
        retryQuery(queryClient, projectsQueryKeys.worktrees(projectId)),
        ...readyWorktrees.map((wt, i) =>
          sessionQueries[i]?.data
            ? null
            : retryQuery(queryClient, [
                ...chatQueryKeys.sessions(wt.id),
                'with-counts',
              ])
        ),
      ])
    // Opaque and full page: the push layer passes taps through to the tab
    // under it, and a tap there must not start a second open meanwhile.
    return (
      <LoadingState
        key={projectId}
        subject={mobilePresentation === 'push' ? 'session' : 'project'}
        error={loadError}
        onRetry={retryLoad}
        onBack={onDismiss}
        layout="page"
        body={mobilePresentation === 'push' ? 'messages' : 'list'}
      />
    )
  }

  if (!project) {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        No project selected
      </div>
    )
  }

  const activeFilterLabel =
    canvasFilterTabs.find(tab => tab.value === activeFilterTab)?.label ?? 'All'
  const hasAnyVisibleWorktrees = filterTabCounts.all > 0

  // A search is a narrowing gesture: the overview columns would sit beside the
  // results unchanged and read as noise.
  const showHomeColumns = !projectRailHidden && !searchQuery.trim()
  // On the phone the overview has its own segment, so it never sits above the
  // worktrees; the issues stay with the worktrees.
  const showOverviewColumn = isMobile ? showMobileRecent : showHomeColumns
  // GitHub issues need git (#93).
  const showIssuesColumn = showHomeColumns && !showMobileRecent && !isPlain
  // Nothing on the canvas but the "Start Building" panel, which fills it and
  // supplies its own spacing. With the overview columns up the canvas is never
  // bare, and it keeps its padding.
  const isBareCanvas =
    !showHomeColumns &&
    !showMobileRecent &&
    worktreeSections.length === 0 &&
    !searchQuery &&
    pinnedRows.length === 0

  // Track global card index for refs
  let cardIndex = 0

  // The header pieces. Desktop shows them in the window toolbar
  // (ToolbarContent below); a phone, which has no toolbar, in its own header.
  const projectBadges = isPlain ? null : (
    <>
      <NewIssuesBadge projectPath={project.path} projectId={projectId} />
      <OpenPRsBadge projectPath={project.path} projectId={projectId} />
      <SecurityAlertsBadge projectPath={project.path} projectId={projectId} />
      <FailedRunsBadge projectPath={project.path} />
    </>
  )
  const projectActionsMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground"
          aria-label="Project actions"
        >
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        {!isPlain && (
          <DropdownMenuItem
            onSelect={() => {
              useProjectsStore.getState().selectProject(projectId)
              useUIStore.getState().setNewWorktreeModalOpen(true)
            }}
          >
            <Plus className="h-4 w-4" />
            New Worktree
          </DropdownMenuItem>
        )}

        <DropdownMenuItem onSelect={() => createBaseSession.mutate(projectId)}>
          <Home className="h-4 w-4" />
          {worktrees.find(isBaseSession)
            ? 'Open Base Session'
            : 'New Base Session'}
        </DropdownMenuItem>

        <DropdownMenuItem
          onSelect={() =>
            useProjectsStore.getState().openProjectSettings(projectId)
          }
        >
          <Settings className="h-4 w-4" />
          Project Settings
        </DropdownMenuItem>

        {mobileGitHubEnabled && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                useProjectsStore.getState().selectProject(projectId)
                const {
                  setNewWorktreeModalDefaultTab,
                  setNewWorktreeModalOpen,
                } = useUIStore.getState()
                setNewWorktreeModalDefaultTab('issues')
                setNewWorktreeModalOpen(true)
              }}
            >
              <CircleDot className="h-4 w-4 text-green-600" />
              {mobileIssueCount > 0 ? `${mobileIssueCount} Issues` : 'Issues'}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                useProjectsStore.getState().selectProject(projectId)
                const {
                  setNewWorktreeModalDefaultTab,
                  setNewWorktreeModalOpen,
                } = useUIStore.getState()
                setNewWorktreeModalDefaultTab('prs')
                setNewWorktreeModalOpen(true)
              }}
            >
              <GitPullRequestArrow className="h-4 w-4 text-blue-600" />
              {mobilePRCount > 0 ? `${mobilePRCount} PRs` : 'PRs'}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                useUIStore
                  .getState()
                  .setWorkflowRunsModalOpen(true, project.path)
              }
            >
              {mobileFailedWorkflowCount > 0 ? (
                <AlertCircle className="h-4 w-4 text-red-600" />
              ) : (
                <Activity className="h-4 w-4" />
              )}
              {mobileFailedWorkflowCount > 0
                ? `${mobileFailedWorkflowCount} Failed Workflows`
                : mobileWorkflowRunCount > 0
                  ? `${mobileWorkflowRunCount} Workflows`
                  : 'Workflows'}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                useProjectsStore.getState().selectProject(projectId)
                const {
                  setNewWorktreeModalDefaultTab,
                  setNewWorktreeModalOpen,
                } = useUIStore.getState()
                setNewWorktreeModalDefaultTab('security')
                setNewWorktreeModalOpen(true)
              }}
            >
              <ShieldAlert className="h-4 w-4 text-orange-600" />
              {mobileSecurityCount > 0
                ? `${mobileSecurityCount} Security`
                : 'Security'}
            </DropdownMenuItem>
          </>
        )}

        <DropdownMenuSeparator />

        <DropdownMenuItem
          disabled={!canOpenEditor}
          onSelect={() =>
            openInEditor.mutate({
              worktreePath: project.path,
              editor: preferences?.editor,
            })
          }
        >
          <Code className="h-4 w-4" />
          Open in {getEditorLabel(preferences?.editor)}
          {!canOpenEditor && <HostOnlyHint />}
        </DropdownMenuItem>

        <DropdownMenuItem
          disabled={!canOpenLocally}
          onSelect={() => openInFinder.mutate(project.path)}
        >
          <FolderOpen className="h-4 w-4" />
          Open in {getFileManagerName()}
          {!canOpenLocally && <HostOnlyHint />}
        </DropdownMenuItem>

        <DropdownMenuItem
          disabled={!canOpenLocally}
          onSelect={() =>
            openInTerminal.mutate({
              worktreePath: project.path,
              terminal: preferences?.terminal,
            })
          }
        >
          <Terminal className="h-4 w-4" />
          Open in {getTerminalLabel(preferences?.terminal)}
          {!canOpenLocally && <HostOnlyHint />}
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          disabled={!canOpenLocally}
          onSelect={() => openWorktreesFolder.mutate(projectId)}
        >
          <Folder className="h-4 w-4" />
          Open Worktrees Folder
          {!canOpenLocally && <HostOnlyHint />}
        </DropdownMenuItem>

        {!canOpenEditor && !canOpenLocally && <DropdownMenuSeparator />}

        <DropdownMenuItem onSelect={() => openOnGitHub.mutate(projectId)}>
          <ExternalLink className="h-4 w-4" />
          Open on GitHub
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          variant="destructive"
          onSelect={() =>
            void confirmRemoveProject(project.name).then(
              ok => ok && removeProject.mutate(projectId)
            )
          }
          disabled={worktrees.length > 0}
          className="whitespace-nowrap"
        >
          <Trash2 className="h-4 w-4 shrink-0" />
          Remove Project
          {worktrees.length > 0 && (
            <span className="ml-auto text-xs opacity-60 shrink-0">
              ({worktrees.length} worktrees)
            </span>
          )}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const worktreeSortMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground"
          aria-label="Sort worktrees"
        >
          <ArrowUpDown className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuLabel>Sort worktrees</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={worktreeSortMode}
          onValueChange={value =>
            useProjectsStore
              .getState()
              .setProjectCanvasWorktreeSortMode(
                projectId,
                value as WorktreeSortMode
              )
          }
        >
          <DropdownMenuRadioItem value="created">
            Creation date
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="last_activity">
            Last activity
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="manual">Manual</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const projectSummaryLine = (
    <p className="text-xs text-muted-foreground whitespace-nowrap">
      {isPlain ? (
        'Plain project (no git)'
      ) : projectSummary.totalReady > 0 ? (
        <>
          {projectSummary.totalReady} worktrees
          {projectSummary.reviewCount > 0 &&
            ` · ${projectSummary.reviewCount} review`}
          {projectSummary.waitingCount > 0 &&
            ` · ${projectSummary.waitingCount} waiting`}
          {projectSummary.activeCount > 0 &&
            ` · ${projectSummary.activeCount} active`}
        </>
      ) : (
        <span className="invisible">0 worktrees</span>
      )}
    </p>
  )
  const projectHeaderActions = (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 text-muted-foreground"
            onClick={() =>
              useProjectsStore.getState().toggleProjectRailHidden()
            }
            aria-label={
              projectRailHidden
                ? 'Show project overview'
                : 'Hide project overview'
            }
            aria-pressed={!projectRailHidden}
          >
            {projectRailHidden ? (
              <PanelRightOpen className="h-4 w-4" />
            ) : (
              <PanelRightClose className="h-4 w-4" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {projectRailHidden
            ? 'Show recent sessions, activity and issues'
            : 'Hide recent sessions, activity and issues'}
        </TooltipContent>
      </Tooltip>
      <OpenInButton worktreePath={project.path} />
      <ScriptsButton
        projectId={project.id}
        worktreePath={project.path}
        onRun={handlePackageScript}
      />
    </>
  )

  return (
    <div className="relative flex h-full flex-col">
      <div
        className={cn(
          'flex-1 flex flex-col overflow-auto',
          mobilePresentation === 'push' && 'invisible'
        )}
        aria-hidden={mobilePresentation === 'push' || undefined}
      >
        {/* Header and filters - sticky together over content */}
        <div className="sticky top-0 z-10 bg-background/60 backdrop-blur-md">
          {hasToolbar ? (
            <ToolbarContent
              title={project.name}
              subtitle={projectSummaryLine}
              chips={projectBadges}
              actions={
                <>
                  {projectHeaderActions}
                  {projectActionsMenu}
                  {worktreeSortMenu}
                </>
              }
              search={
                (worktreeSections.length > 0 || searchQuery) && (
                  <ToolbarFilterSearch
                    ref={searchInputRef}
                    placeholder="Filter worktrees"
                    value={searchQuery}
                    onChange={setSearchQuery}
                  />
                )
              }
            />
          ) : (
            <div className="relative grid grid-cols-[auto_1fr_auto] items-center gap-4 px-4 py-2 sm:py-3 border-b border-border/30 sm:min-h-[61px]">
              <div className="flex flex-col shrink-0">
                <div className="flex items-center gap-2">
                  {onDismiss && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="-ml-2 size-11 shrink-0 text-muted-foreground"
                      aria-label="Close project"
                      data-testid="mobile-close-project"
                      onClick={onDismiss}
                    >
                      <ChevronDown className="size-5" />
                    </Button>
                  )}
                  <h2 className="truncate text-lg font-semibold">
                    {project.name}
                  </h2>
                  <div className="hidden md:flex items-center gap-2">
                    {projectBadges}
                  </div>
                  {projectActionsMenu}
                  {worktreeSortMenu}
                  {/* Mobile: magnifier icon inline with badges */}
                  {isMobile &&
                    !showMobileRecent &&
                    (worktreeSections.length > 0 || searchQuery) &&
                    !isMobileSearchOpen && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="relative h-7 w-7 text-muted-foreground"
                        onClick={() => setIsMobileSearchOpen(true)}
                        aria-label="Open search"
                      >
                        <Search className="h-4 w-4" />
                        {searchQuery && (
                          <span className="absolute top-0.5 right-0.5 h-2 w-2 rounded-full bg-primary" />
                        )}
                      </Button>
                    )}
                </div>
                {projectSummaryLine}
              </div>
              {(worktreeSections.length > 0 || searchQuery) && (
                <>
                  {/* Desktop: inline search bar */}
                  {!isMobile && (
                    <div className="flex justify-center">
                      <div className="relative w-full max-w-md">
                        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          ref={searchInputRef}
                          placeholder="Search worktrees and sessions..."
                          value={searchQuery}
                          onChange={e => setSearchQuery(e.target.value)}
                          aria-label="Search worktrees and sessions"
                          name="worktree-search"
                          className="pl-9 bg-transparent border-border/30"
                        />
                      </div>
                    </div>
                  )}

                  {/* Mobile: full-width search overlay */}
                  {isMobile && isMobileSearchOpen && (
                    <div className="absolute inset-0 z-20 flex items-center gap-2 bg-background/95 backdrop-blur-md px-4">
                      <div className="relative flex-1">
                        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          ref={searchInputRef}
                          placeholder="Search worktrees and sessions..."
                          value={searchQuery}
                          onChange={e => setSearchQuery(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Escape') {
                              setIsMobileSearchOpen(false)
                            }
                          }}
                          aria-label="Search worktrees and sessions"
                          name="worktree-search"
                          className="pl-9 bg-transparent border-border/30"
                        />
                      </div>
                      {searchQuery && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 shrink-0 text-muted-foreground"
                          onClick={() => setSearchQuery('')}
                          aria-label="Clear search"
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="shrink-0 text-muted-foreground text-sm"
                        onClick={() => setIsMobileSearchOpen(false)}
                        aria-label="Close search"
                      >
                        Cancel
                      </Button>
                    </div>
                  )}
                </>
              )}
              {/* OpenInButton always visible on desktop (grid column 3) */}
              {!isMobile && (
                <div className="flex items-center gap-2 shrink-0 justify-end col-start-3">
                  {projectHeaderActions}
                </div>
              )}
            </div>
          )}
          {isMobile && (
            <div className="border-b border-border/30 bg-background/80 px-4 py-2">
              <MobileProjectSegments />
            </div>
          )}

          {!showMobileRecent && (
            <div className="border-b border-border/30 bg-background/80 px-4 py-2">
              <div
                role="tablist"
                aria-label="Worktree filters"
                className="flex gap-1 overflow-x-auto"
              >
                {canvasFilterTabs.map(tab => {
                  const Icon = tab.icon
                  const isActive = activeFilterTab === tab.value
                  const isPinnedLabelTab = isLabelFilterTabItem(tab)
                  const count = isPinnedLabelTab
                    ? tab.count
                    : filterTabCounts[tab.value]
                  const settingsPane =
                    'settingsPane' in tab ? tab.settingsPane : undefined
                  const settingsPlacement =
                    'settingsPlacement' in tab
                      ? tab.settingsPlacement
                      : undefined
                  const badge = 'badge' in tab ? tab.badge : undefined
                  if (settingsPane && settingsPlacement === 'inside') {
                    return (
                      <div
                        key={tab.value}
                        className={cn(
                          'inline-flex shrink-0 items-center overflow-hidden rounded-md border text-xs font-medium transition-colors',
                          isActive
                            ? 'border-primary/30 bg-primary/10 text-primary'
                            : 'border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                        )}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          className="inline-flex shrink-0 items-center gap-1.5 pl-3 py-1.5"
                          onClick={() => handleFilterTabChange(tab.value)}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          <span>{tab.label}</span>
                          {badge && (
                            <span
                              className={cn(
                                'rounded border px-1 py-0 text-[9px] uppercase leading-4 tracking-wide',
                                isActive
                                  ? 'border-primary/30 text-primary'
                                  : 'border-muted-foreground/20 text-muted-foreground'
                              )}
                            >
                              {badge}
                            </span>
                          )}
                          <span
                            className={cn(
                              'rounded-md px-1.5 py-0.5 text-[10px] leading-none',
                              isActive
                                ? 'bg-primary/15 text-primary'
                                : 'bg-muted text-muted-foreground'
                            )}
                          >
                            {count}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Configure ${tab.label}`}
                          title={`Configure ${tab.label}`}
                          className={cn(
                            'mx-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors',
                            isActive
                              ? 'text-primary hover:bg-primary/15'
                              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                          )}
                          onClick={() =>
                            useProjectsStore
                              .getState()
                              .openProjectSettings(projectId, settingsPane)
                          }
                        >
                          <Settings className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )
                  }
                  return (
                    <div
                      key={tab.value}
                      className="inline-flex shrink-0 gap-0.5"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        className={cn(
                          'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors',
                          isActive
                            ? 'border-primary/30 bg-primary/10 text-primary'
                            : 'border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                        )}
                        onClick={() => handleFilterTabChange(tab.value)}
                      >
                        <Icon
                          className="h-3.5 w-3.5"
                          style={
                            isPinnedLabelTab ? { color: tab.color } : undefined
                          }
                        />
                        <span>{tab.label}</span>
                        <span
                          className={cn(
                            'rounded-md px-1.5 py-0.5 text-[10px] leading-none',
                            isActive
                              ? 'bg-primary/15 text-primary'
                              : 'bg-muted text-muted-foreground'
                          )}
                        >
                          {count}
                        </span>
                      </button>
                      {settingsPane && (
                        <button
                          type="button"
                          aria-label={`Configure ${tab.label}`}
                          title={`Configure ${tab.label}`}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                          onClick={() =>
                            useProjectsStore
                              .getState()
                              .openProjectSettings(projectId, settingsPane)
                          }
                        >
                          <Settings className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>

        {/* The project home, in the reading order Home uses: what you did,
            what you can act on, what is waiting. Three equal columns on a wide
            canvas, from the same container-query grid as the Home view.

            The columns split later than Home's (@4xl / @7xl rather than @2xl /
            @4xl) because a worktree row carries branch, git badges, diff stats
            and PR state, and needs more width than a session row. */}
        <div className="@container flex-1">
          <div
            className={cn(
              // min-h-full so a short canvas still fills the view: the
              // empty states centre themselves with h-full inside their cell.
              'grid min-h-full gap-x-6 gap-y-8 pb-16',
              showHomeColumns && '@4xl:grid-cols-2 @7xl:grid-cols-3',
              isBareCanvas ? '' : 'px-4 pt-5'
            )}
          >
            {showOverviewColumn && (
              <ProjectOverviewColumn projectId={projectId} />
            )}

            {!showMobileRecent && (
              <div className="flex min-w-0 flex-col">
                <WorktreeColumnFrame
                  labelled={showHomeColumns}
                  title={isPlain ? 'Base session' : undefined}
                >
                  {/* Pinned sessions sit above the worktree sections and outside the
              empty-state branch, and stay visible on every filter tab. They are
              hidden during a search, where un-matching rows would be noise. */}
                  {project && <PlainProjectGitNotice project={project} />}
                  {!searchQuery.trim() && (
                    <PinnedSessionsSection
                      rows={pinnedRows}
                      variant="canvas"
                      projectId={projectId}
                      onOpen={handleOpenPinnedSession}
                    />
                  )}
                  {!searchQuery.trim() && (
                    <ProjectGraphsSection
                      projectId={projectId}
                      servedGraphIds={servedGraphIds}
                      variant="canvas"
                    />
                  )}
                  {worktreeSections.length === 0 ? (
                    searchQuery ? (
                      <div className="flex h-full items-center justify-center text-muted-foreground">
                        No {activeFilterLabel.toLowerCase()} worktrees or
                        sessions match your search
                      </div>
                    ) : activeFilterTab === 'all' && !hasAnyVisibleWorktrees ? (
                      <EmptyDashboardTabs
                        projectId={projectId}
                        projectPath={project?.path ?? null}
                        onStartBaseSession={
                          isPlain
                            ? () => createBaseSession.mutate(projectId)
                            : undefined
                        }
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-muted-foreground">
                        No {activeFilterLabel.toLowerCase()} worktrees
                      </div>
                    )
                  ) : (
                    <div
                      className="group/canvas-list flex flex-col gap-1"
                      onDragOver={handleNativeCanvasDragOver}
                      onDrop={handleNativeCanvasDrop}
                      onDragEnd={handleNativeCanvasDragEnd}
                    >
                      {(() => {
                        let shortcutNum = 0
                        return worktreeSections.map(section => {
                          const currentIndex = cardIndex++
                          const isReorderDisabled =
                            !canvasReorderEnabled ||
                            reorderWorktrees.isPending ||
                            !canManuallyReorderWorktree(section.worktree)

                          if (section.isPending) {
                            return (
                              <SortableCanvasWorktreeSection
                                key={section.worktree.id}
                                section={section}
                                disabled={true}
                                isDragging={
                                  canvasDragState.draggingId ===
                                  section.worktree.id
                                }
                                closestEdge={
                                  canvasDragState.targetId ===
                                  section.worktree.id
                                    ? canvasDragState.closestEdge
                                    : null
                                }
                                projectId={projectId}
                              >
                                <WorktreeSetupCard
                                  ref={el => {
                                    cardRefs.current[currentIndex] = el
                                  }}
                                  worktree={section.worktree}
                                  layout="list"
                                  isSelected={selectedIndex === currentIndex}
                                  onSelect={() =>
                                    handleSelectedIndexChange(currentIndex)
                                  }
                                />
                              </SortableCanvasWorktreeSection>
                            )
                          }
                          const thisShortcut =
                            ++shortcutNum <= 9 ? shortcutNum : undefined
                          return (
                            <SortableCanvasWorktreeSection
                              key={section.worktree.id}
                              section={section}
                              disabled={isReorderDisabled}
                              isDragging={
                                canvasDragState.draggingId ===
                                section.worktree.id
                              }
                              closestEdge={
                                canvasDragState.targetId === section.worktree.id
                                  ? canvasDragState.closestEdge
                                  : null
                              }
                              projectId={projectId}
                            >
                              <div
                                ref={el => {
                                  cardRefs.current[currentIndex] = el
                                }}
                                className={cn(isMobile && 'flex items-start')}
                              >
                                <div
                                  className={cn(isMobile && 'min-w-0 flex-1')}
                                >
                                  <WorktreeSectionHeader
                                    worktree={section.worktree}
                                    projectId={projectId}
                                    defaultBranch={project.default_branch}
                                    openPRs={openPRs}
                                    cards={section.cards}
                                    showDetails={true}
                                    isSelected={selectedIndex === currentIndex}
                                    shortcutNumber={thisShortcut}
                                    onRowClick={() => {
                                      handleSelectedIndexChange(currentIndex)
                                      handleWorktreeClick(
                                        section.worktree.id,
                                        section.worktree.path
                                      )
                                    }}
                                    onDiffClick={setCanvasDiffRequest}
                                    onSetLabels={
                                      showWorktreeLabelContextMenu
                                        ? () =>
                                            openWorktreeLabelModal(
                                              section.worktree
                                            )
                                        : undefined
                                    }
                                    assignedLabels={
                                      showWorktreeLabelContextMenu
                                        ? resolveWorktreeLabels(
                                            section.worktree
                                          )
                                        : undefined
                                    }
                                    availableLabels={labelCatalog}
                                    onLabelsChange={
                                      showWorktreeLabelContextMenu
                                        ? next =>
                                            void applyWorktreeLabels(
                                              section.worktree.id,
                                              next
                                            )
                                        : undefined
                                    }
                                    onNewAgentSession={() =>
                                      useUIStore
                                        .getState()
                                        .openNewSessionModeModal({
                                          worktreeId: section.worktree.id,
                                          worktreePath: section.worktree.path,
                                          origin: 'canvas',
                                          intent: 'agent',
                                        })
                                    }
                                    onResolveConflicts={
                                      handleCanvasResolveConflicts
                                    }
                                    disableTextSelection={
                                      disableWorktreeTextSelection
                                    }
                                  />
                                </div>
                                {isMobile && (
                                  <CanvasWorktreeExpandButton
                                    worktree={section.worktree}
                                    expanded={expandedWorktreeIds.has(
                                      section.worktree.id
                                    )}
                                    onToggle={() =>
                                      toggleWorktreeSessions(
                                        section.worktree.id
                                      )
                                    }
                                  />
                                )}
                              </div>
                              {isMobile &&
                                expandedWorktreeIds.has(
                                  section.worktree.id
                                ) && (
                                  <CanvasWorktreeSessions
                                    worktree={section.worktree}
                                    projectId={projectId}
                                    cards={section.cards}
                                    onOpen={sessionId =>
                                      openWorktreeSession(
                                        section.worktree.id,
                                        section.worktree.path,
                                        sessionId
                                      )
                                    }
                                  />
                                )}
                            </SortableCanvasWorktreeSection>
                          )
                        })
                      })()}
                    </div>
                  )}
                </WorktreeColumnFrame>
              </div>
            )}

            {showIssuesColumn && (
              <ProjectIssuesColumn
                projectId={projectId}
                projectPath={project.path}
                // Two columns leave an odd cell: the issues run full width
                // under the other two rather than beside a gap.
                className="@4xl:col-span-2 @7xl:col-span-1"
              />
            )}
          </div>
        </div>
      </div>

      {/* Plan Dialog */}
      {planDialogPath ? (
        <PlanDialog
          filePath={planDialogPath}
          isOpen={true}
          onClose={closePlanDialog}
          editable={true}
          disabled={planDialogCard?.isSending ?? false}
          approvalContext={planApprovalContext ?? undefined}
          onApprove={handleDialogApprove}
          onApproveYolo={handleDialogApproveYolo}
          onClearContextApprove={handleDialogClearContextApprove}
          onClearContextBuildApprove={handleDialogClearContextApproveBuild}
          onWorktreeBuildApprove={
            handleWorktreeApproval ? handleDialogWorktreeApprove : undefined
          }
          onWorktreeYoloApprove={
            handleWorktreeApprovalYolo
              ? handleDialogWorktreeApproveYolo
              : undefined
          }
        />
      ) : planDialogContent ? (
        <PlanDialog
          content={planDialogContent}
          isOpen={true}
          onClose={closePlanDialog}
          editable={true}
          disabled={planDialogCard?.isSending ?? false}
          approvalContext={planApprovalContext ?? undefined}
          onApprove={handleDialogApprove}
          onApproveYolo={handleDialogApproveYolo}
          onClearContextApprove={handleDialogClearContextApprove}
          onClearContextBuildApprove={handleDialogClearContextApproveBuild}
          onWorktreeBuildApprove={
            handleWorktreeApproval ? handleDialogWorktreeApprove : undefined
          }
          onWorktreeYoloApprove={
            handleWorktreeApprovalYolo
              ? handleDialogWorktreeApproveYolo
              : undefined
          }
        />
      ) : null}

      {/* Worktree Label Modal */}
      <LabelModal
        key={worktreeLabelTarget?.worktreeId ?? 'wt-label'}
        isOpen={worktreeLabelModalOpen}
        onClose={() => {
          setWorktreeLabelModalOpen(false)
          setWorktreeLabelTarget(null)
        }}
        sessionId={null}
        currentLabel={null}
        currentLabels={worktreeLabelTarget?.currentLabels ?? []}
        mode="multi"
        onApplyLabels={handleWorktreeLabelApply}
        onColorChange={handleLabelColorChange}
        onPinnedChange={handleLabelPinnedChange}
        onDeleteLabel={handleDeleteLabelRequest}
        extraLabels={allWorktreeLabels}
      />

      <ConfirmDialog
        open={!!labelDeleteTarget}
        onOpenChange={open => {
          if (!open) setLabelDeleteTarget(null)
        }}
        title={`Delete label “${labelDeleteTarget?.label.name ?? ''}”?`}
        description={`This removes it from the label list${
          labelDeleteTarget?.assignedCount
            ? ` and from ${labelDeleteTarget.assignedCount} worktree${
                labelDeleteTarget.assignedCount === 1 ? '' : 's'
              }`
            : ''
        }. This cannot be undone.`}
        confirmLabel="Delete label"
        onConfirm={handleConfirmDeleteLabel}
      />

      {/* Session Chat Modal */}
      <SessionChatModal
        worktreeId={selectedWorktreeModal?.worktreeId ?? ''}
        worktreePath={selectedWorktreeModal?.worktreePath ?? ''}
        isOpen={!!selectedWorktreeModal}
        onClose={() => setSelectedWorktreeModal(null)}
        onRequestCloseWorktree={() => {
          if (selectedWorktreeModal) {
            closeWorktreeDirectly(selectedWorktreeModal.worktreeId)
          }
        }}
      />

      {/* Git Diff Modal (CMD+G on canvas) */}
      <Suspense fallback={null}>
        <GitDiffModal
          diffRequest={canvasDiffRequest}
          onClose={() => setCanvasDiffRequest(null)}
        />
      </Suspense>

      <CloseWorktreeDialog
        open={!!closeWorktreeTarget}
        onOpenChange={open => {
          if (!open) setCloseWorktreeTarget(null)
        }}
        onConfirm={handleConfirmCloseWorktree}
        branchName={closeWorktreeTarget?.branchName}
      />

      {/* Linked Projects modal (triggered from MagicModal on canvas) */}
      <Suspense fallback={null}>
        <LinkedProjectsModal
          open={linkedProjectsModalOpen}
          onOpenChange={handleLinkedProjectsModalChange}
          projectId={projectId}
        />
      </Suspense>
    </div>
  )
}

/**
 * The worktree column, with the same heading as the columns beside it.
 *
 * The heading appears only when the overview columns are up. On its own the
 * worktree list is the whole canvas, and the project name in the header above
 * already names it.
 *
 * `flex-1` keeps the column full height either way, so the empty states inside
 * still centre themselves with `h-full`.
 */
function WorktreeColumnFrame({
  labelled,
  title = 'Worktrees',
  children,
}: {
  labelled: boolean
  /** "Base session" for a plain project (#93): it has no worktrees */
  title?: string
  children: React.ReactNode
}) {
  if (!labelled)
    return <div className="flex min-h-0 flex-1 flex-col">{children}</div>

  return (
    <HomeSection title={title} className="min-h-0 flex-1">
      {children}
    </HomeSection>
  )
}

function EmptyDashboardTabs({
  projectId,
  projectPath,
  onStartBaseSession,
}: {
  projectId: string
  projectPath: string | null
  /** Set for a plain project (#93): it has a base session, no worktrees */
  onStartBaseSession?: () => void
}) {
  const shortcut = formatShortcutDisplay(DEFAULT_KEYBINDINGS.new_worktree)
  const { data: jeanConfig } = useJeanConfig(
    onStartBaseSession ? null : projectPath
  )
  const { openProjectSettings } = useProjectsStore.getState()

  if (onStartBaseSession) {
    return (
      <div className="flex h-full items-center justify-center">
        <Button
          variant="outline"
          size="lg"
          className="gap-2"
          onClick={onStartBaseSession}
        >
          <Home className="h-4 w-4" />
          Start a session
        </Button>
      </div>
    )
  }

  return (
    <div className="flex h-full items-center justify-center">
      <div className="flex flex-col items-center gap-3">
        <p className="text-sm text-muted-foreground">
          Your imagination is the only limit
        </p>
        <Button
          variant="outline"
          size="lg"
          className="gap-2"
          onClick={() =>
            window.dispatchEvent(new CustomEvent('create-new-worktree'))
          }
        >
          <Plus className="h-4 w-4" />
          Start Building
          <kbd className="pointer-events-none ml-1 inline-flex h-5 items-center rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground">
            {shortcut}
          </kbd>
        </Button>
        {!jeanConfig && (
          <button
            type="button"
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            onClick={() => openProjectSettings(projectId, 'jean-json')}
          >
            <FileJson className="h-3 w-3" />
            Add a splitkick.json to automate setup &amp; dev server
          </button>
        )}
      </div>
    </div>
  )
}
