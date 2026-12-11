import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { useServerTabLinks } from './useServerTabLinks'

const mocks = vi.hoisted(() => ({
  native: true,
  connectionWindow: false,
  invoke: vi.fn(),
  handlers: {} as Record<string, () => void>,
  openServerView: vi.fn(),
  openAddServer: vi.fn(),
}))

vi.mock('@/lib/environment', () => ({ isNativeApp: () => mocks.native }))
vi.mock('@/lib/transport', () => ({
  invoke: mocks.invoke,
  listenMenu: async (event: string, handler: () => void) => {
    mocks.handlers[event] = handler
    return () => undefined
  },
}))
vi.mock('@/lib/remote-connections', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isConnectionWindow: () => mocks.connectionWindow,
  getActiveConnectionId: () => 'local',
}))
vi.mock('@/lib/servers-view', () => ({
  openServerView: mocks.openServerView,
  openAddServer: mocks.openAddServer,
}))

describe('useServerTabLinks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.native = true
    mocks.connectionWindow = false
    mocks.handlers = {}
    mocks.invoke.mockResolvedValue(null)
  })

  it('fills in Add server from a pending splitkick://connect link, without saving', async () => {
    mocks.invoke.mockResolvedValue(
      'splitkick://connect?url=http%3A%2F%2Fmac-2%3A3456&token=tok&name=mac-2'
    )
    renderHook(() => useServerTabLinks())
    await waitFor(() =>
      expect(mocks.openAddServer).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'http://mac-2:3456',
          token: 'tok',
          name: 'mac-2',
        })
      )
    )
  })

  it('shows the Servers tab for the Connections menu event', async () => {
    renderHook(() => useServerTabLinks())
    await waitFor(() =>
      expect(mocks.handlers['connections:open']).toBeDefined()
    )
    mocks.handlers['connections:open']?.()
    expect(mocks.openServerView).toHaveBeenCalledWith('local')
  })

  it('does nothing in Web Access or in a connection window', () => {
    mocks.native = false
    renderHook(() => useServerTabLinks())
    mocks.native = true
    mocks.connectionWindow = true
    renderHook(() => useServerTabLinks())
    expect(mocks.invoke).not.toHaveBeenCalled()
    expect(mocks.handlers).toEqual({})
  })
})
