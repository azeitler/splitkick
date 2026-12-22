import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  native: true,
  invoke: vi.fn(),
  flush: vi.fn(),
  handlers: new Map<string, () => void>(),
}))

vi.mock('@/lib/environment', () => ({ isNativeApp: () => mocks.native }))
vi.mock('@/lib/transport', () => ({
  invoke: mocks.invoke,
  listenLocal: (event: string, handler: () => void) => {
    mocks.handlers.set(event, handler)
    return Promise.resolve(() => mocks.handlers.delete(event))
  },
}))
vi.mock('@/lib/ui-state-teardown', () => ({
  flushUIStateBeforeTeardown: mocks.flush,
}))

describe('native updater', () => {
  beforeEach(() => {
    vi.resetModules()
    mocks.native = true
    mocks.invoke.mockReset()
    mocks.flush.mockReset()
    mocks.handlers.clear()
  })

  it('asks the shell once', async () => {
    mocks.invoke.mockResolvedValue(true)
    const { nativeUpdaterActive } = await import('./native-updater')
    expect(await nativeUpdaterActive()).toBe(true)
    expect(await nativeUpdaterActive()).toBe(true)
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith(
      'native_updater_active'
    )
  })

  it('is off in Web Access and when the shell does not answer', async () => {
    mocks.invoke.mockRejectedValue(new Error('unknown command'))
    const { nativeUpdaterActive } = await import('./native-updater')
    expect(await nativeUpdaterActive()).toBe(false)

    vi.resetModules()
    mocks.native = false
    mocks.invoke.mockReset()
    const web = await import('./native-updater')
    expect(await web.nativeUpdaterActive()).toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalled()
  })

  it.each([
    ['saves the UI state, then lets the restart go on', false],
    ['lets the restart go on when the save fails', true],
  ])('%s', async (_name, fails) => {
    let finish: () => void = () => undefined
    mocks.flush.mockReturnValue(
      new Promise<void>((resolve, reject) => {
        finish = () => (fails ? reject(new Error('disk full')) : resolve())
      })
    )
    const { listenForNativeRelaunch } = await import('./native-updater')
    await listenForNativeRelaunch()
    mocks.handlers.get('native-update:prepare-relaunch')?.()
    expect(mocks.flush).toHaveBeenCalledOnce()
    expect(mocks.invoke).not.toHaveBeenCalled()
    finish()
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('native_update_prepared')
    )
  })
})
