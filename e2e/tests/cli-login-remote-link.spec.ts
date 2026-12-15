import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures/tauri-mock'

/**
 * Claude re-login: the CLI prints its sign-in URL as an OSC 8 hyperlink. A
 * click must open the full URL in this machine's browser. xterm's default
 * handler asked with `confirm()` and then called `window.open()`, which the
 * desktop webview drops, so in a remote window (CLI on the server, browser
 * here) the login could not go on. The code from the browser page is then
 * typed or pasted into the CLI's PTY.
 */

const LOGIN_URL =
  'https://login.example.test/oauth/authorize?code=true&client_id=00000000-0000-0000-0000-000000000000&response_type=code&redirect_uri=https%3A%2F%2Flogin.example.test%2Foauth%2Fcode%2Fcallback&scope=user%3Aprofile&code_challenge=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG&code_challenge_method=S256&state=stateabcdefghijklmnopqrstuvwxyz'
const LINK_TEXT = 'Open sign-in page'

/** The desktop shell in a window of a remote connection (`remote-*`). */
async function asRemoteWindow(page: Page) {
  await page.addInitScript(() => {
    let next = 1
    const w = window as unknown as Record<string, unknown>
    w.__TAURI_INTERNALS__ = {
      invoke: () => Promise.resolve(null),
      transformCallback: () => next++,
      unregisterCallback: () => undefined,
      convertFileSrc: (src: string) => src,
      metadata: {
        currentWindow: { label: 'remote-acme' },
        currentWebview: { windowLabel: 'remote-acme', label: 'main' },
      },
    }
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined }
  })
  await page.reload()
  const skip = page.getByRole('button', { name: /^Skip/ })
  if (
    await skip
      .waitFor({ timeout: 5000 })
      .then(() => true)
      .catch(() => false)
  ) {
    await skip.click()
  }
}

/**
 * Opens the Claude login modal, prints the CLI's login text with the link,
 * and clicks the link. Returns the `window.confirm`/`alert` messages shown.
 */
async function clickLoginLink(
  page: Page,
  emitEvent: (event: string, payload: unknown) => Promise<void>
): Promise<string[]> {
  const dialogs: string[] = []
  page.on('dialog', dialog => {
    dialogs.push(dialog.message())
    void dialog.dismiss()
  })

  // Record what the CLI's PTY receives.
  await page.evaluate(() => {
    const w = window as unknown as {
      __JEAN_E2E_MOCK__: {
        invokeHandlers: Record<string, (args?: unknown) => unknown>
      }
      __PTY_INPUT__: string[]
    }
    w.__PTY_INPUT__ = []
    w.__JEAN_E2E_MOCK__.invokeHandlers.terminal_write = args => {
      w.__PTY_INPUT__.push((args as { data: string }).data)
      return null
    }
  })

  await page.evaluate(async () => {
    const { useUIStore } = await import(
      /* @vite-ignore */ '/src/store/ui-store.ts'
    )
    useUIStore.getState().openCliLoginModal('claude', 'claude', [])
  })

  const surface = page.getByTestId('standalone-terminal-surface')
  await expect(surface).toBeVisible()
  const terminalId = await surface.getAttribute('data-terminal-id')
  expect(terminalId).toBeTruthy()
  await expect(surface.locator('.xterm-screen')).toBeVisible()

  const osc8 = `\x1b]8;;${LOGIN_URL}\x07${LINK_TEXT}\x1b]8;;\x07`
  await emitEvent('terminal:output', {
    terminal_id: terminalId,
    data: `Opening browser to sign in…\r\nIf the browser didn't open, visit: ${osc8}\r\n\r\nPaste code here if prompted > `,
  })
  const rows = surface.locator('.xterm-rows')
  await expect(rows).toContainText(LINK_TEXT)

  // Hover the link text so xterm detects it, then click it.
  const point = await rows.evaluate((el, text) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = (node.textContent ?? '').replace(/ /g, ' ')
      const at = value.indexOf(text)
      if (at < 0) continue
      const range = document.createRange()
      // A cell a few characters into the link.
      range.setStart(node, at + 3)
      range.setEnd(node, at + 4)
      const rect = range.getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    }
    return null
  }, LINK_TEXT)
  expect(point).not.toBeNull()
  const { x, y } = point!
  await page.mouse.move(x, y)
  await page.mouse.move(x + 2, y)
  await page.mouse.click(x + 2, y)
  return dialogs
}

async function expectCodeReachesPty(page: Page) {
  await page.keyboard.type('CODE-123#abc')
  await page.keyboard.press('Enter')
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __PTY_INPUT__: string[] }).__PTY_INPUT__.join(
          ''
        )
      )
    )
    .toBe('CODE-123#abc\r')
}

test('remote window: Claude login link opens locally and the code reaches the PTY', async ({
  mockPage: page,
  emitEvent,
}) => {
  await asRemoteWindow(page)
  expect(
    await page.evaluate(async () => {
      const mod = await import(
        /* @vite-ignore */ '/src/lib/remote-connections.ts'
      )
      return mod.isConnectionWindow()
    })
  ).toBe(true)

  const dialogs = await clickLoginLink(page, emitEvent)

  // The Tauri opener runs in this desktop shell: the local browser.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __E2E_OPENED_URLS__?: string[] })
            .__E2E_OPENED_URLS__ ?? []
      )
    )
    .toEqual([LOGIN_URL])
  expect(dialogs).toEqual([])

  await expectCodeReachesPty(page)
})

test('Web Access: Claude login link opens a browser tab with the full URL', async ({
  mockPage: page,
  emitEvent,
}) => {
  await page.evaluate(() => {
    const w = window as unknown as {
      __WINDOW_OPEN_URLS__: string[]
      open: (url?: string) => null
    }
    w.__WINDOW_OPEN_URLS__ = []
    w.open = (url?: string) => {
      w.__WINDOW_OPEN_URLS__.push(String(url ?? ''))
      return null
    }
  })

  const dialogs = await clickLoginLink(page, emitEvent)

  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __WINDOW_OPEN_URLS__: string[] })
            .__WINDOW_OPEN_URLS__
      )
    )
    .toEqual([LOGIN_URL])
  expect(dialogs).toEqual([])

  await expectCodeReachesPty(page)
})
