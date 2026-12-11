import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockInvoke = vi.fn()
const mockDestroy = vi.fn().mockResolvedValue(undefined)
const mockHasBackend = vi.fn(() => true)
const mockIsNativeApp = vi.fn(() => true)

vi.mock('@/lib/transport', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('@/lib/environment', () => ({
  hasBackend: () => mockHasBackend(),
  isNativeApp: () => mockIsNativeApp(),
}))

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    destroy: mockDestroy,
  }),
}))

describe('window-close helpers', () => {
  beforeEach(() => {
    mockInvoke.mockReset()
    mockDestroy.mockReset()
    mockDestroy.mockResolvedValue(undefined)
    mockHasBackend.mockReturnValue(true)
    mockIsNativeApp.mockReturnValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('skips the running-session check while the backend is unavailable', async () => {
    mockHasBackend.mockReturnValue(false)
    mockIsNativeApp.mockReturnValue(false)
    // Fresh import not required — module reads mocks at call time
    const { checkQuitInterruptsSessions } = await import('./window-close')

    await expect(checkQuitInterruptsSessions()).resolves.toBe(false)
    expect(mockInvoke).not.toHaveBeenCalled()
  })

  it('checks local sessions when a native remote backend is disconnected', async () => {
    mockHasBackend.mockReturnValue(false)
    mockIsNativeApp.mockReturnValue(true)
    mockInvoke.mockResolvedValue(true)
    const { checkQuitInterruptsSessions } = await import('./window-close')

    await expect(checkQuitInterruptsSessions()).resolves.toBe(true)
    expect(mockInvoke).toHaveBeenCalledWith(
      'has_nonsurvivable_running_sessions'
    )
  })

  it('fail-opens when the session check times out', async () => {
    mockInvoke.mockImplementation(
      () =>
        new Promise(() => {
          /* never resolves — hung WS during loading */
        })
    )
    const { checkQuitInterruptsSessions } = await import('./window-close')

    await expect(checkQuitInterruptsSessions(30)).resolves.toBe(false)
  })

  it('returns true when quitting would interrupt a run', async () => {
    mockInvoke.mockResolvedValue(true)
    const { checkQuitInterruptsSessions } = await import('./window-close')

    await expect(checkQuitInterruptsSessions()).resolves.toBe(true)
    expect(mockInvoke).toHaveBeenCalledWith(
      'has_nonsurvivable_running_sessions'
    )
  })

  it('destroys the window when quit is allowed', async () => {
    mockInvoke.mockResolvedValue(false)
    const { requestAppQuit } = await import('./window-close')

    await requestAppQuit()
    // In vitest import.meta.env.DEV is typically true, so session check is
    // skipped and destroy runs immediately — same as production-allowed path.
    expect(mockDestroy).toHaveBeenCalledOnce()
  })

  describe('requestAppQuit in a production build', () => {
    let requested: ReturnType<typeof vi.fn<(event: Event) => void>>

    beforeEach(() => {
      vi.stubEnv('DEV', false)
      requested = vi.fn<(event: Event) => void>()
      window.addEventListener('quit-confirmation-requested', requested)
    })

    afterEach(() => {
      window.removeEventListener('quit-confirmation-requested', requested)
      vi.unstubAllEnvs()
    })

    // Same rule as Cmd+Q and the tray: detached runs (Claude, Codex on Unix)
    // keep going after quit, so the backend answers false for them.
    it('quits without a dialog when only survivable runs are active', async () => {
      mockInvoke.mockResolvedValue(false)
      const { requestAppQuit } = await import('./window-close')

      await requestAppQuit()

      expect(mockInvoke).toHaveBeenCalledWith(
        'has_nonsurvivable_running_sessions'
      )
      expect(mockInvoke).not.toHaveBeenCalledWith('has_running_sessions')
      expect(requested).not.toHaveBeenCalled()
      expect(mockDestroy).toHaveBeenCalledOnce()
    })

    it('asks first when a run would stop with the app', async () => {
      mockInvoke.mockResolvedValue(true)
      const { requestAppQuit } = await import('./window-close')

      await requestAppQuit()

      expect(requested).toHaveBeenCalledOnce()
      expect(mockDestroy).not.toHaveBeenCalled()
    })

    it('quits when the session check times out', async () => {
      vi.useFakeTimers()
      mockInvoke.mockImplementation(
        () =>
          new Promise(() => {
            /* never resolves */
          })
      )
      const { requestAppQuit, SESSION_CHECK_TIMEOUT_MS } =
        await import('./window-close')

      const pending = requestAppQuit()
      await vi.advanceTimersByTimeAsync(SESSION_CHECK_TIMEOUT_MS)
      await pending

      expect(requested).not.toHaveBeenCalled()
      expect(mockDestroy).toHaveBeenCalledOnce()
    })
  })

  it('no-ops when not running as a native app', async () => {
    mockIsNativeApp.mockReturnValue(false)
    const { requestAppQuit } = await import('./window-close')

    await requestAppQuit()
    expect(mockDestroy).not.toHaveBeenCalled()
    expect(mockInvoke).not.toHaveBeenCalled()
  })

  // The quit path destroys the webview, so no page unload fires. A session
  // switch made in the last 500 ms only survives if the write finishes first.
  it('writes the pending UI state before it destroys the window', async () => {
    const { registerUIStateSaver } = await import('./ui-state-teardown')
    const order: string[] = []
    let finishSave: (() => void) | undefined
    registerUIStateSaver(
      () =>
        new Promise<void>(resolve => {
          order.push('save-started')
          finishSave = () => {
            order.push('save-finished')
            resolve()
          }
        })
    )
    mockDestroy.mockImplementation(() => {
      order.push('destroyed')
      return Promise.resolve()
    })

    const { destroyAppWindow } = await import('./window-close')
    const pending = destroyAppWindow()
    await Promise.resolve()

    expect(mockDestroy).not.toHaveBeenCalled()
    finishSave?.()
    await pending

    expect(order).toEqual(['save-started', 'save-finished', 'destroyed'])
    registerUIStateSaver(null)
  })

  it('still quits when the UI state write fails', async () => {
    const { registerUIStateSaver } = await import('./ui-state-teardown')
    registerUIStateSaver(() => Promise.reject(new Error('save failed')))

    const { destroyAppWindow } = await import('./window-close')
    await destroyAppWindow()

    expect(mockDestroy).toHaveBeenCalledOnce()
    registerUIStateSaver(null)
  })
})
