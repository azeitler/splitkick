import {
  isActionableWaitingStatus,
  type SessionStatus,
} from '@/components/chat/session-card-utils'
import type { SessionStateFilter } from '@/types/ui-state'

/** The switch's segments, in order. */
export const SESSION_STATE_FILTER_OPTIONS: {
  value: SessionStateFilter
  label: string
}[] = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'needs_me', label: 'Needs me' },
]

/** Done: the status the card shows is completed or cancelled. */
function isDoneStatus(status: SessionStatus): boolean {
  return status === 'completed' || status === 'cancelled'
}

/**
 * Waits for the user: a question, plan, permission or approval, or a run to
 * look at. Crashed counts too: the canvas files it under Review because it
 * still needs attention (`STATUS_GROUP_ORDER` in session-card-utils).
 */
function needsUser(status: SessionStatus): boolean {
  return (
    isActionableWaitingStatus(status) ||
    status === 'review' ||
    status === 'crashed'
  )
}

/** Does a session with this card status pass the filter? */
export function matchesSessionStateFilter(
  status: SessionStatus,
  filter: SessionStateFilter
): boolean {
  if (filter === 'open') return !isDoneStatus(status)
  if (filter === 'needs_me') return needsUser(status)
  return true
}

/**
 * Filter items by the status their card shows, keeping their order, and count
 * every segment over the whole input. Apply a display limit afterwards, so a
 * filtered list stays full.
 */
export function filterByState<T>(
  items: readonly T[],
  statusOf: (item: T) => SessionStatus,
  filter: SessionStateFilter
): { visible: T[]; counts: Record<SessionStateFilter, number> } {
  const counts: Record<SessionStateFilter, number> = {
    all: items.length,
    open: 0,
    needs_me: 0,
  }
  const visible: T[] = []
  for (const item of items) {
    const status = statusOf(item)
    if (!isDoneStatus(status)) counts.open += 1
    if (needsUser(status)) counts.needs_me += 1
    if (matchesSessionStateFilter(status, filter)) visible.push(item)
  }
  return { visible, counts }
}

const plural = (count: number) => (count === 1 ? 'session' : 'sessions')

/** The muted line at the end of a filtered list; null when nothing is hidden. */
export function hiddenSessionsText(
  filter: SessionStateFilter,
  hidden: number
): string | null {
  if (filter === 'all' || hidden <= 0) return null
  return filter === 'open'
    ? `${hidden} done ${plural(hidden)} hidden`
    : `${hidden} other ${plural(hidden)} hidden`
}

/** What an emptied list says, when the filter hid every session. */
export function emptyFilterText(filter: SessionStateFilter): string {
  return filter === 'needs_me' ? 'Nothing needs you' : 'No open sessions'
}
