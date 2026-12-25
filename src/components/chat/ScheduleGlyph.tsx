import { CalendarClock } from 'lucide-react'
import { useNow } from '@/hooks/useNow'
import { formatMessageTimestamp, formatTimeUntil } from '@/lib/relative-time'
import type { SessionCardData } from './session-card-utils'

/**
 * The small mark of a session with an active schedule (#124), on its row next
 * to the status. Nothing when the status itself says "Scheduled", and nothing
 * when all schedules are paused: the backend then sends no `scheduled_wakeup`.
 */
export function ScheduleGlyph({
  card,
}: {
  card: Pick<SessionCardData, 'session' | 'status'>
}) {
  const wakeup = card.session.scheduled_wakeup
  if (!wakeup || card.status === 'scheduled') return null
  return <ScheduleIcon fireAt={wakeup.fire_at_unix} />
}

/** Apart, so that only rows with a mark run the minute timer of `useNow`. */
function ScheduleIcon({ fireAt }: { fireAt: number }) {
  const now = useNow()
  const label = `Scheduled · next ${formatTimeUntil(fireAt, now)} (${formatMessageTimestamp(fireAt, now)})`
  return (
    <CalendarClock
      data-testid="schedule-glyph"
      aria-label={label}
      className="size-3 shrink-0 text-cyan-500"
    >
      <title>{label}</title>
    </CalendarClock>
  )
}
