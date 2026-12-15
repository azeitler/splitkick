import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const openExternal = vi.fn()
vi.mock('@/lib/platform', () => ({
  openExternal: (url: string) => openExternal(url),
}))

const { terminalLinkHandler } = await import('./terminal-link-handler')

const LOGIN_URL =
  'https://login.example.test/oauth/authorize?code=true&client_id=abc&redirect_uri=https%3A%2F%2Fexample.test%2Fcallback&state=xyz'

const range = { start: { x: 1, y: 1 }, end: { x: 80, y: 3 } }

describe('terminalLinkHandler (OSC 8 links)', () => {
  beforeEach(() => {
    openExternal.mockReset()
    openExternal.mockResolvedValue(undefined)
  })

  it('opens the full URL with openExternal, without a confirm dialog', () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    terminalLinkHandler.activate(new MouseEvent('click'), LOGIN_URL, range)
    expect(openExternal).toHaveBeenCalledWith(LOGIN_URL)
    expect(confirm).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('does not throw when the opener fails', async () => {
    openExternal.mockRejectedValue(new Error('denied'))
    expect(() =>
      terminalLinkHandler.activate(new MouseEvent('click'), LOGIN_URL, range)
    ).not.toThrow()
    await Promise.resolve()
  })

  it('keeps xterm limited to http(s) links', () => {
    expect(terminalLinkHandler.allowNonHttpProtocols).toBeFalsy()
  })

  it('is the link handler of every xterm terminal', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/lib/terminal-instances.ts'),
      'utf8'
    )
    expect(source).toMatch(
      /new XtermTerminal\(\{[\s\S]*?linkHandler: terminalLinkHandler/
    )
  })
})
