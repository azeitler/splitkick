import { useNow } from '@/hooks/useNow'
import {
  confirmDeleteSchedule,
  scheduleDisplayName,
} from '@/lib/destructive-confirms'
import { useCallback, useMemo, useState } from 'react'
import { Clock, Repeat, X } from 'lucide-react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import {
  formatMessageTimestamp,
  formatRelativeTime,
  formatTimeUntil,
} from '@/lib/relative-time'
import { describeRecurrence, outcomeText } from '@/lib/schedule-format'
import type { Schedule } from '@/types/chat'
import {
  deleteSchedule,
  schedulesQueryKeys,
  useSchedules,
} from '@/services/schedules'

interface ScheduledBannerProps {
  sessionId: string | null
}

/**
 * "Scheduled · in 2h (…)" or "Repeats daily at 09:00 · next in 2h (…)",
 * "paused" instead of the next time, then the last run as
 * "last 3h ago (…) · skipped".
 */
export function scheduleHeadline(schedule: Schedule, now = Date.now()): string {
  const paused = schedule.enabled === false
  const when = paused
    ? 'paused'
    : `${formatTimeUntil(schedule.fire_at_unix, now)} (${formatMessageTimestamp(schedule.fire_at_unix, now)})`
  const where = schedule.target === 'new_session' ? ' · in a new session' : ''
  let text = schedule.recurrence
    ? `Repeats ${describeRecurrence(schedule.recurrence)}${where} · ${paused ? '' : 'next '}${when}`
    : `Scheduled · ${when}${where}`
  if (schedule.last_run_unix) {
    text += ` · last ${formatRelativeTime(schedule.last_run_unix, now)} (${formatMessageTimestamp(schedule.last_run_unix, now)})`
    if (schedule.last_outcome && schedule.last_outcome !== 'queued')
      text += ` · ${outcomeText(schedule.last_outcome)}`
  }
  return text
}

/**
 * Pending schedules of the session, soonest first, each with a cancel
 * button, its headline (see `scheduleHeadline`) and the prompt. It sits above
 * the composer, so it keeps to two lines for each and scrolls when there are
 * many (#124).
 */
export function ScheduledBanner({ sessionId }: ScheduledBannerProps) {
  const queryClient = useQueryClient()
  const { data: schedules } = useSchedules()
  const [deleting, setDeleting] = useState<string | null>(null)
  // "next in 2h" / "last 5m ago" tick without a refetch (#123).
  const now = useNow()

  const pending = useMemo(
    () => (schedules ?? []).filter(s => s.session_id === sessionId),
    [schedules, sessionId]
  )

  const handleCancel = useCallback(
    async (scheduleId: string) => {
      setDeleting(scheduleId)
      try {
        await deleteSchedule(scheduleId)
        await queryClient.invalidateQueries({
          queryKey: schedulesQueryKeys.all,
        })
      } catch (err) {
        toast.error(`Failed to cancel schedule: ${err}`)
      } finally {
        setDeleting(null)
      }
    },
    [queryClient]
  )

  if (!sessionId || pending.length === 0) return null

  return (
    <div
      className="mx-2 mb-2 flex max-h-32 flex-col gap-1 overflow-y-auto md:mx-0"
      data-testid="scheduled-banner"
    >
      {pending.map(schedule => (
        <div
          key={schedule.id}
          className="flex shrink-0 items-start gap-2 rounded-md border border-border bg-muted/40 px-3 py-1.5 text-sm"
        >
          {schedule.recurrence ? (
            <Repeat className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-muted-foreground">
              {scheduleHeadline(schedule, now)}
            </div>
            <div className="truncate text-foreground">{schedule.prompt}</div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6 shrink-0 text-muted-foreground hover:text-foreground"
            onClick={async () => {
              if (!(await confirmDeleteSchedule(scheduleDisplayName(schedule))))
                return
              void handleCancel(schedule.id)
            }}
            disabled={deleting === schedule.id}
            aria-label="Cancel schedule"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      ))}
    </div>
  )
}
