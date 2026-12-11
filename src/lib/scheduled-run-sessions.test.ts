import { describe, expect, it } from 'vitest'
import type {
  SessionCardData,
  SessionStatus,
} from '@/components/chat/session-card-utils'
import type { Session } from '@/types/chat'
import {
  groupScheduledRuns,
  scheduledRunsAttention,
  splitScheduledRuns,
} from './scheduled-run-sessions'

function card(
  id: string,
  createdAt: number,
  schedule?: { id: string; name: string },
  extra: Partial<SessionCardData> = {},
  session: Partial<Session> = {}
): SessionCardData {
  return {
    session: {
      id,
      name: id,
      created_at: createdAt,
      updated_at: createdAt,
      last_opened_at: createdAt,
      schedule_id: schedule?.id,
      schedule_name: schedule?.name,
      ...session,
    } as Session,
    status: 'idle' as SessionStatus,
    runError: null,
    ...extra,
  } as SessionCardData
}

const daily = { id: 'daily', name: 'Daily report' }
const weekly = { id: 'weekly', name: 'Weekly digest' }

describe('scheduled run sessions', () => {
  it('splits regular sessions from run sessions', () => {
    const { regular, runs } = splitScheduledRuns([
      card('a', 1),
      card('r1', 2, daily),
      card('b', 3),
    ])
    expect(regular.map(c => c.session.id)).toEqual(['a', 'b'])
    expect(runs.map(c => c.session.id)).toEqual(['r1'])
  })

  it('groups by schedule, newest run first, newest group first', () => {
    const groups = groupScheduledRuns([
      card('d1', 10, daily),
      card('w1', 15, weekly),
      card('d2', 20, { ...daily, name: 'Daily report (renamed)' }),
    ])
    expect(groups.map(g => [g.name, g.cards.map(c => c.session.id)])).toEqual([
      ['Daily report (renamed)', ['d2', 'd1']],
      ['Weekly digest', ['w1']],
    ])
  })

  it('names the most urgent state for the collapsed header', () => {
    const read = card('read', 1, daily)
    expect(scheduledRunsAttention([read])).toBeNull()

    const unread = card('u', 1, daily, {}, {
      last_run_status: 'completed',
      updated_at: 5,
      last_opened_at: 1,
    } as Partial<Session>)
    expect(scheduledRunsAttention([read, unread])).toBe('unread')

    const failed = card('f', 1, daily, {
      runError: { message: 'boom' } as SessionCardData['runError'],
    })
    expect(scheduledRunsAttention([unread, failed])).toBe('error')

    const waiting = card('w', 1, daily, { status: 'waiting' })
    expect(scheduledRunsAttention([unread, failed, waiting])).toBe('waiting')
  })
})
