import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from '@/store/chat-store'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@/lib/transport', async importOriginal => ({
  ...(await importOriginal<object>()),
  invoke,
}))
vi.mock('@/lib/environment', async importOriginal => ({
  ...(await importOriginal<object>()),
  hasBackendTransport: () => true,
}))

import {
  noteConnectionLost,
  noteConnectionOpened,
} from '@/lib/connection-state'
import { chatQueryKeys, useCreateSession, useSessions } from './chat'

// #182: after a reconnect the phone refreshed the session list with the query
// function of a view that had no worktree path yet. The list became empty.
describe('useSessions with a second view that has no path', () => {
  beforeEach(() => {
    invoke.mockReset()
    invoke.mockResolvedValue({
      worktree_id: 'w1',
      sessions: [{ id: 's1' }],
      active_session_id: 's1',
      version: 2,
    })
    useChatStore.getState().registerWorktreePath('w1', '/tmp/w1')
  })

  it('keeps the sessions on a refresh', async () => {
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const key = chatQueryKeys.sessions('w1')
    client.setQueryData(key, await invoke())
    renderHook(() => useSessions('w1', '/tmp/w1'), { wrapper })
    // The last view to render gives the shared query its function.
    renderHook(() => useSessions('w1', null), { wrapper })
    await client.invalidateQueries({ queryKey: key })
    expect(client.getQueryData(key)).toMatchObject({ sessions: [{ id: 's1' }] })
  })
})

// #182: without the mark of the current connection, a session created after a
// reconnect would say "Checking for messages".
describe('useCreateSession after a reconnect', () => {
  it('stores the new session as loaded on the current connection', async () => {
    noteConnectionOpened()
    noteConnectionLost(Date.now())
    noteConnectionOpened()
    invoke.mockReset()
    invoke.mockResolvedValue({ id: 'new', messages: [] })
    const client = new QueryClient()
    const { result } = renderHook(() => useCreateSession(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    })
    await act(() =>
      result.current.mutateAsync({ worktreeId: 'w1', worktreePath: '/tmp/w1' })
    )
    expect(client.getQueryData(chatQueryKeys.session('new'))).toMatchObject({
      loaded_in_connection: 2,
    })
  })
})
