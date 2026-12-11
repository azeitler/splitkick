import { isActionableWaitingStatus } from '@/components/chat/session-card-utils'
import type { SessionCardData } from '@/components/chat/session-card-utils'
import { isUnreadSession } from '@/components/unread/unread-utils'
import type { Session } from '@/types/chat'

/**
 * Sessions a schedule created (`target: new_session`) are listed apart from
 * the regular sessions, in one collapsed "Scheduled runs" group per worktree
 * (#174).
 */
export function isScheduledRunSession(session: Session): boolean {
  return !!session.schedule_id
}

/** One schedule's run sessions, newest first. */
export interface ScheduledRunGroup {
  scheduleId: string
  name: string
  cards: SessionCardData[]
}

/** Split cards into regular sessions and scheduled run sessions. */
export function splitScheduledRuns(cards: SessionCardData[]): {
  regular: SessionCardData[]
  runs: SessionCardData[]
} {
  const regular: SessionCardData[] = []
  const runs: SessionCardData[] = []
  for (const card of cards) {
    ;(isScheduledRunSession(card.session) ? runs : regular).push(card)
  }
  return { regular, runs }
}

/**
 * Group run cards by schedule: each group newest run first, and the group
 * with the newest run first. The name is the one the newest run recorded.
 */
export function groupScheduledRuns(
  runs: SessionCardData[]
): ScheduledRunGroup[] {
  const sorted = [...runs].sort(
    (a, b) => b.session.created_at - a.session.created_at
  )
  const groups = new Map<string, ScheduledRunGroup>()
  for (const card of sorted) {
    const scheduleId = card.session.schedule_id ?? ''
    const group = groups.get(scheduleId)
    if (group) {
      group.cards.push(card)
    } else {
      groups.set(scheduleId, {
        scheduleId,
        name: card.session.schedule_name || 'Schedule',
        cards: [card],
      })
    }
  }
  return [...groups.values()]
}

/** Why the collapsed group header needs a badge, if it does. */
export type ScheduledRunsAttention = 'waiting' | 'error' | 'unread' | null

/**
 * The most urgent state among the run sessions, so a collapsed group does
 * not hide a run that waits for input, failed, or was not read yet.
 */
export function scheduledRunsAttention(
  runs: SessionCardData[]
): ScheduledRunsAttention {
  if (runs.some(card => isActionableWaitingStatus(card.status)))
    return 'waiting'
  if (runs.some(card => card.runError || card.status === 'crashed'))
    return 'error'
  if (runs.some(card => isUnreadSession(card.session))) return 'unread'
  return null
}
