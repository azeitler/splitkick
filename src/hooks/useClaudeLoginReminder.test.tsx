import type * as CliAuth from '@/lib/cli-auth'
import type * as Environment from '@/lib/environment'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import type { ClaudeLogin } from '@/types/claude-cli'
import { useClaudeLoginReminder } from './useClaudeLoginReminder'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  openBackendLoginModal: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}))

vi.mock('@/lib/transport', () => ({
  invoke: (...args: unknown[]) => mocks.invoke(...args),
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    mocks.listeners.set(event, handler)
    return Promise.resolve(() => mocks.listeners.delete(event))
  },
  useWsConnectionStatus: () => true,
}))
vi.mock('@/lib/environment', async importOriginal => ({
  ...(await importOriginal<typeof Environment>()),
  hasBackendTransport: () => true,
  isNativeApp: () => false,
  isLocalBackend: () => false,
}))
vi.mock('@/lib/cli-auth', async importOriginal => ({
  ...(await importOriginal<typeof CliAuth>()),
  openBackendLoginModal: mocks.openBackendLoginModal,
}))
vi.mock('sonner', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}))

const day = 86_400
const now = Math.floor(Date.now() / 1000)
const login = (patch: Partial<ClaudeLogin> = {}): ClaudeLogin => ({
  accountId: 'root',
  label: 'Account A',
  active: true,
  email: null,
  endsAt: now + 4 * day + 60,
  endsBy: now + 7 * day,
  stage: 'fiveDays',
  due: 'fiveDays',
  checkedAt: now,
  ...patch,
})

/** A host that gives each reminder out once, like the backend. */
function host(initial: ClaudeLogin) {
  let current = initial
  mocks.invoke.mockImplementation((command: string) => {
    if (command === 'get_claude_logins') return Promise.resolve([current])
    const claimed = current.due ? current : null
    current = { ...current, due: null }
    return Promise.resolve(claimed)
  })
}

function client() {
  const queryClient = new QueryClient()
  return renderHook(() => useClaudeLoginReminder(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  })
}

const gets = () =>
  mocks.invoke.mock.calls.filter(([c]) => c === 'get_claude_logins').length

describe('useClaudeLoginReminder', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners.clear()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  })

  it('shows one reminder for two clients and a restart', async () => {
    host(login())
    client()
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1))
    expect(toast.warning).toHaveBeenCalledWith(
      'Claude login ends in 4 days',
      expect.objectContaining({ duration: Infinity })
    )
    client()
    await waitFor(() => expect(gets()).toBe(2))
    expect(toast.warning).toHaveBeenCalledTimes(1)
  })

  it('logs in to the account of the reminder', async () => {
    host(login({ accountId: 'acc-b', active: false }))
    client()
    await waitFor(() => expect(toast.warning).toHaveBeenCalled())
    const options = vi.mocked(toast.warning).mock.calls[0]?.[1] as unknown as {
      action: { label: string; onClick: () => void }
    }
    expect(options.action.label).toBe('Re-login')
    options.action.onClick()
    expect(mocks.openBackendLoginModal).toHaveBeenCalledWith('claude', 'acc-b')
  })

  it('takes the reminder away after a login on any client', async () => {
    host(login())
    client()
    await waitFor(() => expect(toast.warning).toHaveBeenCalled())
    act(() =>
      mocks.listeners.get('claude-login:updated')?.({
        payload: [login({ stage: null, due: null, endsAt: now + 25 * day })],
      })
    )
    await waitFor(() =>
      expect(toast.dismiss).toHaveBeenCalledWith('claude-login-root')
    )
  })

  it('leaves the reminder to another client while the tab is hidden', async () => {
    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden')
    host(login({ stage: 'expired', due: 'expired' }))
    client()
    await waitFor(() => expect(gets()).toBe(1))
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'claim_claude_login_reminder',
      expect.anything()
    )
    visibility.mockReturnValue('visible')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Claude login expired',
        expect.anything()
      )
    )
  })

  it('stays quiet on a server without the command', async () => {
    mocks.invoke.mockRejectedValue('Unknown command: get_claude_logins')
    client()
    await waitFor(() => expect(gets()).toBe(1))
    expect(toast.warning).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })
})
