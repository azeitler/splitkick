import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, Session } from '@/types/chat'

const state = vi.hoisted(() => ({
  offline: false,
  webSocket: true,
  connection: { count: 1, openedAt: 0, lostAt: 0 },
}))
vi.mock('@/lib/backend-online', () => ({
  useBackendOffline: () => state.offline,
}))
vi.mock('@/lib/connection-state', () => ({
  useConnection: () => state.connection,
}))
vi.mock('@/lib/transport', () => ({
  usesWebSocketBackend: () => state.webSocket,
}))

import { useMissingMessages } from './useMissingMessages'

const msg = (id: string, role: 'user' | 'assistant'): ChatMessage => ({
  id,
  session_id: 's1',
  role,
  content: id,
  timestamp: 1,
  tool_calls: [],
})
const old = [msg('u1', 'user'), msg('a1', 'assistant')]
const more = [...old, msg('u2', 'user'), msg('a2', 'assistant')]

const session = (messages: ChatMessage[], connection: number) =>
  ({ id: 's1', messages, loaded_in_connection: connection }) as Session

function render(initial: Session, error: unknown = null) {
  return renderHook(
    (props: { session: Session; error: unknown }) =>
      useMissingMessages({ sessionId: props.session.id, ...props }),
    { initialProps: { session: initial, error } }
  )
}
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))

describe('useMissingMessages', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    state.offline = false
    state.webSocket = true
    state.connection = { count: 1, openedAt: 0, lostAt: 0 }
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows nothing for a drop and a refresh that end within a second', () => {
    const { result, rerender } = render(session(old, 1))
    wait(60_000)
    state.offline = true
    state.connection = { count: 1, openedAt: 0, lostAt: Date.now() }
    rerender({ session: session(old, 1), error: null })
    wait(400)
    state.offline = false
    state.connection = { ...state.connection, count: 2 }
    rerender({ session: session(old, 1), error: null })
    wait(400)
    expect(result.current.visible).toBe(false)
    rerender({ session: session(old, 2), error: null })
    wait(5000)
    expect(result.current.visible).toBe(false)
  })

  it('shows at once after a long sleep, until the refresh is there', () => {
    const { result, rerender } = render(session(old, 1))
    wait(600_000)
    state.connection = { count: 2, openedAt: 0, lostAt: Date.now() - 600_000 }
    rerender({ session: session(old, 1), error: null })
    wait(0)
    expect(result.current.visible).toBe(true)
    expect(result.current.newMessagesFromId).toBeNull()

    rerender({ session: session(more, 2), error: null })
    expect(result.current.visible).toBe(false)
    expect(result.current.newMessagesFromId).toBe('u2')
    expect(result.current.justArrived).toBe(true)

    // The next prompt ends the mark.
    rerender({
      session: session([...more, msg('u3', 'user')], 2),
      error: null,
    })
    expect(result.current.newMessagesFromId).toBeNull()
    expect(result.current.justArrived).toBe(false)
  })

  it('gives a session opened long after the reconnect its second', () => {
    const { result, rerender } = render(session(old, 2))
    wait(600_000)
    state.connection = { count: 2, openedAt: 0, lostAt: 1 }
    const other = { ...session(old, 1), id: 's2' }
    rerender({ session: other, error: null })
    wait(900)
    expect(result.current.visible).toBe(false)
    wait(200)
    expect(result.current.visible).toBe(true)
  })

  it('shows a failed refresh, but never in the local desktop app', () => {
    const first = render(session(old, 1), new Error('Load failed'))
    wait(2000)
    expect(first.result.current.visible).toBe(true)

    state.webSocket = false
    const local = render(session(old, 0), new Error('Load failed'))
    wait(2000)
    expect(local.result.current.visible).toBe(false)
  })
})
