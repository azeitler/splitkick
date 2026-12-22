import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useUIStore, type PendingServerUpdate } from '@/store/ui-store'
import { toast } from 'sonner'
import { applyServerUpdate, useServerUpdateCheck } from './useServerUpdateCheck'

const invokeMock = vi.fn()
const isLocalBackendMock = vi.fn(() => false)
const listeners = new Map<string, (event: { payload: unknown }) => void>()

vi.mock('@/lib/transport', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    listeners.set(event, handler)
    return Promise.resolve(() => listeners.delete(event))
  },
}))

vi.mock('@/lib/environment', () => ({
  isLocalBackend: () => isLocalBackendMock(),
}))

let backendOffline = false
vi.mock('@/lib/backend-online', () => ({
  useBackendOffline: () => backendOffline,
}))

vi.mock('sonner', () => ({
  toast: {
    info: vi.fn(),
    loading: vi.fn(() => 'toast-id'),
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  },
}))

const serverPending: PendingServerUpdate = {
  latestVersion: '1.2.0',
  currentVersion: '1.0.0',
  canUpdate: true,
  reason: null,
  channel: 'server',
  hostInstallPhase: 'idle',
  hostInstallMessage: null,
}

function reset() {
  sessionStorage.clear()
  backendOffline = false
  useUIStore.getState().setPendingServerUpdate(null)
  useUIStore.getState().setPendingUpdateVersion(null)
  useUIStore.getState().setUpdateModalVersion(null)
}

describe('useServerUpdateCheck', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    invokeMock.mockReset()
    listeners.clear()
    isLocalBackendMock.mockReturnValue(false)
    reset()
  })

  afterEach(() => {
    vi.useRealTimers()
    reset()
  })

  it('stores a sticky pending server update that survives toast-only dismissal', async () => {
    invokeMock.mockResolvedValue({
      updateAvailable: true,
      currentVersion: '1.0.0',
      latestVersion: '1.2.0',
      canUpdate: true,
      reason: null,
      channel: 'server',
    })

    renderHook(() => useServerUpdateCheck())

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })

    expect(useUIStore.getState().pendingServerUpdate).toEqual(serverPending)
  })

  it('shows a desktop host update as a host badge, not this app update', async () => {
    invokeMock.mockResolvedValue({
      updateAvailable: true,
      currentVersion: '0.1.73-z.13',
      latestVersion: '0.1.73-z.15',
      canUpdate: true,
      reason: 'Install runs on the host Jean desktop app (native updater)',
      channel: 'desktop',
      hostInstall: { phase: 'idle', version: null, message: null },
    })

    renderHook(() => useServerUpdateCheck())

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })

    expect(useUIStore.getState().pendingServerUpdate).toEqual({
      latestVersion: '0.1.73-z.15',
      currentVersion: '0.1.73-z.13',
      canUpdate: true,
      reason: 'Install runs on the host Jean desktop app (native updater)',
      channel: 'desktop',
      hostInstallPhase: 'idle',
      hostInstallMessage: null,
    })
    // The local app-update state must stay untouched (that badge means *this*
    // app needs updating).
    expect(useUIStore.getState().updateModalVersion).toBeNull()
    expect(useUIStore.getState().pendingUpdateVersion).toBeNull()
  })

  it('folds host install progress from host:update-state into the badge', async () => {
    invokeMock.mockResolvedValue({
      updateAvailable: true,
      currentVersion: '0.1.73-z.13',
      latestVersion: '0.1.73-z.15',
      canUpdate: true,
      channel: 'desktop',
    })

    renderHook(() => useServerUpdateCheck())

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })

    await act(async () => {
      listeners.get('host:update-state')?.({
        payload: { phase: 'downloading', version: '0.1.73-z.15' },
      })
    })
    expect(useUIStore.getState().pendingServerUpdate?.hostInstallPhase).toBe(
      'downloading'
    )

    await act(async () => {
      listeners.get('host:update-state')?.({
        payload: { phase: 'ready', version: '0.1.73-z.15' },
      })
    })
    expect(useUIStore.getState().pendingServerUpdate?.hostInstallPhase).toBe(
      'ready'
    )
  })

  it('clears the badge once a later check finds the host is current', async () => {
    invokeMock.mockResolvedValueOnce({
      updateAvailable: true,
      currentVersion: '0.1.73-z.13',
      latestVersion: '0.1.73-z.15',
      canUpdate: true,
      channel: 'desktop',
    })

    renderHook(() => useServerUpdateCheck())

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(useUIStore.getState().pendingServerUpdate).not.toBeNull()

    invokeMock.mockResolvedValue({
      updateAvailable: false,
      currentVersion: '0.1.73-z.15',
      latestVersion: '0.1.73-z.15',
      canUpdate: false,
      channel: 'desktop',
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
    })

    expect(useUIStore.getState().pendingServerUpdate).toBeNull()
  })

  // #195: the page went blank after "Update" — the restart cleared the offer
  // and nothing waited for the host to come back on the new version.
  it('shows the restart and then the new version after the host is back', async () => {
    useUIStore.getState().setPendingServerUpdate(serverPending)

    invokeMock.mockResolvedValueOnce({
      success: true,
      version: '1.2.0',
      message: 'Installed Splitkick server 1.2.0; restart scheduled',
      restartScheduled: true,
    })

    await applyServerUpdate('1.2.0')

    expect(invokeMock).toHaveBeenCalledWith('apply_server_update')
    expect(useUIStore.getState().pendingServerUpdate?.hostInstallPhase).toBe(
      'restarting'
    )
    expect(toast.loading).toHaveBeenLastCalledWith(
      'Restarting the host to apply 1.2.0...',
      expect.objectContaining({ id: 'host-update-progress' })
    )

    // The host is down for a while, then answers on the new version.
    invokeMock.mockRejectedValueOnce(new Error('offline'))
    invokeMock.mockResolvedValue({
      updateAvailable: false,
      currentVersion: '1.2.0',
      latestVersion: '1.2.0',
      canUpdate: false,
      channel: 'server',
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })

    expect(useUIStore.getState().pendingServerUpdate).toBeNull()
    expect(toast.success).toHaveBeenLastCalledWith(
      'Host updated to 1.2.0',
      expect.objectContaining({ id: 'host-update-progress' })
    )
  })

  it('shows each install phase the host reports, like the desktop update', async () => {
    invokeMock.mockResolvedValue({
      updateAvailable: true,
      currentVersion: '1.0.0',
      latestVersion: '1.2.0',
      canUpdate: true,
      channel: 'server',
    })
    renderHook(() => useServerUpdateCheck())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })

    const emit = (phase: string, message?: string) =>
      act(async () => {
        listeners.get('host:update-state')?.({
          payload: { phase, version: '1.2.0', message },
        })
      })

    await emit('downloading')
    expect(toast.loading).toHaveBeenLastCalledWith(
      'Downloading update 1.2.0 on the host...',
      expect.objectContaining({ id: 'host-update-progress' })
    )
    // A Sparkle host reports the percent in the same phase
    await emit('downloading', '40%')
    expect(toast.loading).toHaveBeenLastCalledWith(
      'Downloading update 1.2.0 on the host... 40%',
      expect.objectContaining({ id: 'host-update-progress' })
    )
    await emit('installing')
    expect(toast.loading).toHaveBeenLastCalledWith(
      'Installing update 1.2.0 on the host...',
      expect.objectContaining({ id: 'host-update-progress' })
    )
    await emit('failed', 'checksum mismatch')
    expect(toast.error).toHaveBeenLastCalledWith(
      'Host update failed: checksum mismatch',
      expect.objectContaining({
        id: 'host-update-progress',
        action: expect.objectContaining({ label: 'Retry' }),
      })
    )
  })

  it('reads the install phase again after a reconnect', async () => {
    invokeMock.mockResolvedValue({
      updateAvailable: true,
      currentVersion: '1.0.0',
      latestVersion: '1.2.0',
      canUpdate: true,
      channel: 'desktop',
      hostInstall: { phase: 'idle' },
    })
    const { rerender } = renderHook(() => useServerUpdateCheck())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })

    // The socket was down while the host finished downloading.
    backendOffline = true
    rerender()
    invokeMock.mockResolvedValue({
      updateAvailable: true,
      currentVersion: '1.0.0',
      latestVersion: '1.2.0',
      canUpdate: true,
      channel: 'desktop',
      hostInstall: { phase: 'ready', version: '1.2.0' },
    })
    backendOffline = false
    rerender()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(useUIStore.getState().pendingServerUpdate?.hostInstallPhase).toBe(
      'ready'
    )
    expect(toast.success).toHaveBeenLastCalledWith(
      '1.2.0 is ready on the host. Restart it to install.',
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Restart host' }),
      })
    )
  })

  it('keeps the badge when a desktop host only accepted the request', async () => {
    const desktopPending = {
      ...serverPending,
      channel: 'desktop' as const,
      latestVersion: '0.1.73-z.15',
    }
    useUIStore.getState().setPendingServerUpdate(desktopPending)

    invokeMock.mockResolvedValue({
      success: true,
      version: '0.1.73-z.15',
      message: 'Update requested on the host desktop app',
      restartScheduled: false,
    })

    await applyServerUpdate('0.1.73-z.15')

    // Nothing is installed yet — clearing here is what made the badge come
    // back on the next check and look permanent.
    expect(useUIStore.getState().pendingServerUpdate).toEqual({
      ...desktopPending,
      hostInstallPhase: 'requested',
    })
  })

  it('keeps sticky state when apply fails so the user can retry', async () => {
    useUIStore.getState().setPendingServerUpdate(serverPending)

    invokeMock.mockRejectedValue(new Error('sessions still running'))

    await applyServerUpdate('1.2.0')

    expect(useUIStore.getState().pendingServerUpdate).toEqual({
      ...serverPending,
      hostInstallPhase: 'failed',
      hostInstallMessage: 'sessions still running',
    })
    expect(toast.error).toHaveBeenLastCalledWith(
      'Host update failed: sessions still running',
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Retry' }),
      })
    )
  })
})
