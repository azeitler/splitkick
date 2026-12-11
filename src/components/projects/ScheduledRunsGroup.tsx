import { useCallback, useMemo, type ReactNode } from 'react'
import { CalendarClock, ChevronDown } from 'lucide-react'
import { useProjectsStore } from '@/store/projects-store'
import type { SessionCardData } from '@/components/chat/session-card-utils'
import {
  groupScheduledRuns,
  scheduledRunsAttention,
  type ScheduledRunGroup,
  type ScheduledRunsAttention,
} from '@/lib/scheduled-run-sessions'
import { cn } from '@/lib/utils'
import { CollapsedCountBadge } from './CollapsedCountBadge'

const ATTENTION: Record<
  Exclude<ScheduledRunsAttention, null>,
  { label: string; className: string }
> = {
  waiting: { label: 'A run waits for input', className: 'bg-yellow-500' },
  error: { label: 'A run failed', className: 'bg-destructive' },
  unread: { label: 'A run has unread activity', className: 'bg-primary' },
}

/**
 * The "Scheduled runs" group of one worktree (#174): the sessions its
 * schedules created, collapsed by default. The header keeps a dot for a run
 * that waits, failed or is unread, so the group never hides one. The open
 * state is shared by the sidebar and the canvas, and not persisted.
 */
export function ScheduledRunsGroup({
  worktreeId,
  runs,
  className,
  children,
}: {
  worktreeId: string
  runs: SessionCardData[]
  className?: string
  /** Renders the open group's content, one entry per schedule */
  children: (groups: ScheduledRunGroup[]) => ReactNode
}) {
  const open = useProjectsStore(state =>
    state.expandedScheduledRunIds.has(worktreeId)
  )
  const handleToggle = useCallback(() => {
    useProjectsStore.getState().toggleScheduledRunsExpanded(worktreeId)
  }, [worktreeId])
  const groups = useMemo(() => groupScheduledRuns(runs), [runs])
  const attention = scheduledRunsAttention(runs)

  if (runs.length === 0) return null

  return (
    <div data-testid={`scheduled-runs-${worktreeId}`}>
      <button
        type="button"
        onClick={e => {
          e.stopPropagation()
          handleToggle()
        }}
        aria-expanded={open}
        data-testid={`scheduled-runs-toggle-${worktreeId}`}
        className={cn(
          'group flex w-full items-center gap-1.5 rounded-md py-1 pr-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground',
          className
        )}
      >
        <CalendarClock className="size-3 shrink-0" aria-hidden="true" />
        <span className="flex min-w-0 flex-1 items-center gap-1">
          <span className="min-w-0 truncate">Scheduled runs</span>
          {attention && (
            <span
              role="img"
              data-testid="scheduled-runs-attention"
              data-attention={attention}
              aria-label={ATTENTION[attention].label}
              title={ATTENTION[attention].label}
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                ATTENTION[attention].className
              )}
            />
          )}
          {open ? (
            <ChevronDown
              className="size-3 shrink-0 rotate-180 opacity-0 transition-opacity group-hover:opacity-50"
              aria-hidden="true"
            />
          ) : (
            <CollapsedCountBadge count={runs.length} noun="run" />
          )}
        </span>
      </button>
      {open && (
        <div data-testid={`scheduled-runs-list-${worktreeId}`}>
          {children(groups)}
        </div>
      )}
    </div>
  )
}

/** The header of one schedule's runs inside the open group. */
export function ScheduledRunGroupHeader({
  group,
  className,
}: {
  group: ScheduledRunGroup
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex items-center gap-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground',
        className
      )}
      data-testid="scheduled-run-group"
    >
      <span className="min-w-0 truncate">{group.name}</span>
      <span className="text-muted-foreground/60">{group.cards.length}</span>
    </div>
  )
}
