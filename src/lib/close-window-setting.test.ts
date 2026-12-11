import { afterEach, describe, expect, it, vi } from 'vitest'

async function load(platform: { linux?: boolean; windows?: boolean }) {
  vi.resetModules()
  vi.doMock('@/lib/platform', () => ({
    isClientLinux: platform.linux ?? false,
    isWindows: platform.windows ?? false,
  }))
  return import('./close-window-setting')
}

afterEach(() => {
  vi.doUnmock('@/lib/platform')
})

describe('close window setting', () => {
  it('is available on macOS', async () => {
    const setting = await load({})
    expect(setting.closeWindowAvailable(false)).toBe(true)
    expect(setting.closeWindowDescription(false)).toMatch(/schedules run/)
  })

  it('is unavailable on Linux, with the reason', async () => {
    const setting = await load({ linux: true })
    expect(setting.closeWindowAvailable(true)).toBe(false)
    expect(setting.closeWindowDescription(true)).toMatch(
      /^Not available on Linux/
    )
  })

  it('needs the tray icon on Windows', async () => {
    const setting = await load({ windows: true })
    expect(setting.closeWindowAvailable(true)).toBe(true)
    expect(setting.closeWindowAvailable(false)).toBe(false)
    expect(setting.closeWindowDescription(false)).toMatch(/Show in menu bar/)
  })

  it('shows the default from the schedules until the user chooses', async () => {
    const setting = await load({})
    expect(setting.effectiveCloseWindowAction(null, true)).toBe('background')
    expect(setting.effectiveCloseWindowAction(null, false)).toBe('quit')
    expect(setting.effectiveCloseWindowAction('background', false)).toBe(
      'background'
    )
    expect(setting.effectiveCloseWindowAction('quit', true)).toBe('quit')
  })
})
