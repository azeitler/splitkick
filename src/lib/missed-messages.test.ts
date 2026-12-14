import { describe, expect, it } from 'vitest'
import type { ChatMessage, Session } from '@/types/chat'
import { findFirstMissedMessage, hostHasNewerRun } from './missed-messages'

const msg = (
  id: string,
  role: 'user' | 'assistant',
  content = id
): ChatMessage => ({
  id,
  session_id: 's',
  role,
  content,
  timestamp: 1,
  tool_calls: [],
})
const u1 = msg('u1', 'user')
const a1 = msg('a1', 'assistant')
const u2 = msg('u2', 'user')
const a2 = msg('a2', 'assistant')

describe('findFirstMissedMessage', () => {
  it('finds the first message after the last known one', () => {
    expect(
      findFirstMissedMessage([u1, a1], [u1, a1], [u1, a1, u2, a2])?.id
    ).toBe('u2')
  })

  it('finds nothing when the host had no more', () => {
    expect(findFirstMissedMessage([u1, a1], [u1, a1], [u1, a1])).toBeNull()
  })

  it('matches a message that got another id on the host', () => {
    const own = msg('optimistic', 'user', 'Same text')
    const stored = msg('run-1', 'user', 'Same text')
    expect(findFirstMissedMessage([own], [own], [stored, a1])?.id).toBe('a1')
  })

  it('does not count the own message sent meanwhile', () => {
    const own = msg('optimistic', 'user', 'Next')
    const stored = msg('run-2', 'user', 'Next')
    expect(
      findFirstMissedMessage([u1, a1], [u1, a1, own], [u1, a1, stored])
    ).toBeNull()
    expect(
      findFirstMissedMessage([u1, a1], [u1, a1, own], [u1, a1, u2, a2, stored])
        ?.id
    ).toBe('u2')
  })

  it('claims nothing when the last known message is not found', () => {
    expect(findFirstMissedMessage([u1, a1], [u1, a1], [u2, a2])).toBeNull()
    expect(findFirstMissedMessage([], [], [u1, a1])).toBeNull()
  })
})

describe('hostHasNewerRun', () => {
  const cached = (messages: ChatMessage[], started?: number) =>
    ({ id: 's', messages, last_run_started_at: started }) as Session

  it('is certain only for a later run after a finished turn', () => {
    expect(hostHasNewerRun(cached([u1, a1], 100), 200)).toBe(true)
    expect(hostHasNewerRun(cached([u1, a1], 100), 100)).toBe(false)
    expect(hostHasNewerRun(cached([u1, a1], 100), undefined)).toBe(false)
    expect(hostHasNewerRun(cached([u1, a1]), 200)).toBe(false)
  })

  it('does not take the own run for a missed one', () => {
    expect(hostHasNewerRun(cached([u1, a1, u2], 100), 200)).toBe(false)
  })
})
