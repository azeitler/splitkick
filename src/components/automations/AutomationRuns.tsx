import { useMemo, useState } from 'react'
import { formatMessageTimestamp, formatRelativeTime } from '@/lib/relative-time'
import { cn } from '@/lib/utils'
import type { Session } from '@/types/chat'
import type { Automation, AutomationRun } from '@/types/automations'
import {
  RunStateDot,
  VISIBLE_RUNS,
  runStateConfig,
  sessionRunState,
  type ScheduleRunState,
  type SessionPlace,
} from '@/components/schedules/ScheduleRuns'

/**
 * The state of one automation run. Every run has its own session, so an
 * open run takes the state of that session: its prompt still in the queue
 * is queued, else the session's live state. An ended run has its end.
 */
export function automationRunState(
  run: AutomationRun,
  session: Session | undefined
): ScheduleRunState {
  if (run.outcome !== 'queued') return run.outcome ?? 'failed'
  if (run.end === 'waiting') {
    return session?.waiting_for_input ? 'waiting' : 'completed'
  }
  if (run.end) return run.end
  if (!session) return 'queued'
  const inQueue = (session.queued_messages ?? []).some(
    m => m.automationRunId === run.run_id
  )
  return inQueue ? 'queued' : sessionRunState(session)
}

/** An automation's runs, newest first, each with its session and state. */
export function automationRunRows(
  automation: Automation,
  places: Map<string, SessionPlace>
): { run: AutomationRun; place?: SessionPlace; state: ScheduleRunState }[] {
  return [...automation.history].reverse().map(run => {
    const place = run.session_id ? places.get(run.session_id) : undefined
    return { run, place, state: automationRunState(run, place?.session) }
  })
}

const TRIGGER_LABEL: Record<AutomationRun['trigger'], string> = {
  manual: 'Run now',
  cron: 'Repeat',
  mcp: 'Agent',
}

/** "issue: #12, tone: short" */
function paramsText(run: AutomationRun): string {
  return Object.entries(run.params ?? {})
    .map(([name, value]) => `${name}: ${value}`)
    .join(', ')
}

/**
 * The runs an automation started (#175), newest first: the last
 * `VISIBLE_RUNS`, then all on request. A row shows the session, what started
 * it, its param values, its state and when; a click opens the session.
 */
export function AutomationRunList({
  automation,
  places,
  now,
  onOpenSession,
}: {
  automation: Automation
  places: Map<string, SessionPlace>
  now: number
  onOpenSession: (place: SessionPlace) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const runs = useMemo(
    () => automationRunRows(automation, places),
    [automation, places]
  )

  if (runs.length === 0) {
    return (
      <p
        className="px-1.5 py-1 text-sm text-muted-foreground"
        data-testid="automation-runs-empty"
      >
        No runs yet.
      </p>
    )
  }

  const visible = showAll ? runs : runs.slice(0, VISIBLE_RUNS)
  return (
    <ul className="flex flex-col text-sm" data-testid="automation-runs">
      {visible.map(({ run, place, state }) => {
        const when = `${formatRelativeTime(run.started_at_unix, now)} (${formatMessageTimestamp(run.started_at_unix, now)})`
        const params = paramsText(run)
        const content = (
          <>
            <RunStateDot state={state} />
            <span className="min-w-0 truncate">
              {run.session_id
                ? (place?.session.name ?? 'Unknown session')
                : 'No session'}
              <span className="text-muted-foreground">
                {' '}
                · {TRIGGER_LABEL[run.trigger] ?? run.trigger}
                {place && ` · ${place.projectName} › ${place.worktreeName}`}
              </span>
            </span>
            <span
              className={cn(
                'shrink-0',
                state === 'failed'
                  ? 'text-destructive'
                  : 'text-muted-foreground'
              )}
            >
              {runStateConfig[state].label}
            </span>
            <span className="shrink-0 text-muted-foreground">{when}</span>
          </>
        )
        const rowClass =
          'grid w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 rounded-md px-2 py-1.5 text-left'
        return (
          <li
            key={run.run_id}
            data-testid="automation-run"
            data-state={state}
            title={run.error}
          >
            {place ? (
              <button
                type="button"
                className={cn(rowClass, 'hover:bg-accent/50')}
                onClick={() => onOpenSession(place)}
              >
                {content}
              </button>
            ) : (
              <div className={rowClass}>{content}</div>
            )}
            {params && (
              <div className="truncate pb-1 pl-7 text-xs text-muted-foreground">
                {params}
              </div>
            )}
            {run.error && (
              <div className="truncate pb-1 pl-7 text-xs text-destructive">
                {run.error}
              </div>
            )}
          </li>
        )
      })}
      {runs.length > VISIBLE_RUNS && (
        <li>
          <button
            type="button"
            className="px-2 py-1.5 text-primary underline-offset-2 hover:underline"
            onClick={() => setShowAll(value => !value)}
          >
            {showAll ? 'Show fewer' : `Show all ${runs.length}`}
          </button>
        </li>
      )}
    </ul>
  )
}
