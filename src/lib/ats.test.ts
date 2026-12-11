import { afterEach, describe, expect, it, vi } from 'vitest'
import { isAtsBlockedHttpUrl } from './ats'

describe('isAtsBlockedHttpUrl', () => {
  it.each([
    ['http://box.tail1234.ts.net:3460', true],
    ['http://box.tail1234.ts.net', true],
    ['http://example.com/', true],
    ['http://BOX.Tail1234.TS.NET:3460', true],
    ['http://box.tail1234.ts.net.:3460', true],
    ['https://box.tail1234.ts.net', false],
    ['https://example.com:3460', false],
    ['http://100.64.1.2:3460', false],
    ['http://192.168.1.10', false],
    ['http://[fd7a:115c:a1e0::1]:3460', false],
    ['http://[::1]', false],
    ['http://localhost:3456', false],
    ['http://box:3460', false],
    ['http://box', false],
    ['http://box.local:3460', false],
    ['http://BOX.LOCAL', false],
    ['not a url', false],
    ['', false],
  ])('%s → %s', (url, blocked) => {
    expect(isAtsBlockedHttpUrl(url)).toBe(blocked)
  })
})

describe('atsBlocksUrl', () => {
  afterEach(() => {
    vi.resetModules()
    vi.doUnmock('./platform')
    vi.doUnmock('./environment')
  })

  const load = async (native: boolean, mac: boolean) => {
    vi.resetModules()
    vi.doMock('./environment', () => ({ isNativeApp: () => native }))
    vi.doMock('./platform', () => ({ isClientMacOS: mac }))
    return (await import('./ats')).atsBlocksUrl
  }

  const url = 'http://box.tail1234.ts.net:3460'

  it('matches in the native macOS app', async () => {
    expect((await load(true, true))(url)).toBe(true)
  })

  it('does not match on Windows or Linux', async () => {
    expect((await load(true, false))(url)).toBe(false)
  })

  it('does not match in web access', async () => {
    expect((await load(false, true))(url)).toBe(false)
  })
})
