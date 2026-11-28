import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { createSession, readEnv, runCount, waitForIdle } from '../helpers'
import { chatInput, goToSession, openApp, shot, uniqueName } from './ui'

/**
 * The prompt outbox over the real transport (docs/developer/prompt-outbox.md):
 * the real web client, the real WebSocket and a real headless server. The
 * mocked suite (e2e/tests/prompt-outbox.spec.ts) skips src/lib/transport.ts;
 * here a route sits between the page and the server and cuts the socket,
 * refuses reconnects, or drops one request on its way to the server.
 */

/** Control over the page's WebSocket to the server. */
async function socketControl(page: Page) {
  const open = new Set<WebSocketRoute>()
  let refuse = false
  let dropSends = false
  let cutAfterSend = false
  let flapping = false

  // Offline like a real outage: the transport checks its token over HTTP
  // before it opens a socket, and that check fails, so no socket opens. (A
  // socket that the route accepted and closed at once would look like a
  // connection that opened and dropped.)
  await page.route(/\/api\/auth(\?|$)/, route =>
    refuse ? route.abort('internetdisconnected') : route.continue()
  )
  await page.routeWebSocket(/\/ws(\?|$)/, ws => {
    if (flapping) {
      // Opens and drops at once, again and again.
      ws.close()
      return
    }
    const server = ws.connectToServer()
    open.add(ws)
    ws.onClose(() => open.delete(ws))
    ws.onMessage(message => {
      const isSend =
        typeof message === 'string' &&
        message.includes('"command":"send_chat_message"')
      if (isSend && dropSends) return // lost on the way: never reaches the server
      server.send(message)
      if (isSend && cutAfterSend) {
        // The server has the send; the page never hears back from it.
        cutAfterSend = false
        refuse = true
        ws.close()
      }
    })
  })

  return {
    /** Cut the socket now and refuse new ones. */
    goOffline() {
      refuse = true
      for (const ws of open) ws.close()
    },
    goOnline() {
      refuse = false
    },
    /** The next send reaches the server, then the socket drops. */
    cutAfterNextSend() {
      cutAfterSend = true
    },
    dropSends(on: boolean) {
      dropSends = on
    },
    /** Every socket opens and drops at once (a flapping connection). */
    flap(on: boolean) {
      flapping = on
      if (on) for (const ws of open) ws.close()
    },
  }
}

/** The offline sign: in the sidebar footer, or above the input when the
 *  sidebar is closed (as in this run's window). */
const offlineSign = (page: Page) => page.getByTestId('offline-indicator')

/** After a reload the app can open on the project overview, which has no
 *  "Go to…" search: open the session from its row there. */
async function reopenSession(page: Page, name: string) {
  const row = page.getByText(name, { exact: true }).first()
  const goTo = page.getByText('Go to…').first()
  await expect(row.or(goTo).first()).toBeVisible()
  if (await goTo.isVisible()) await goToSession(page, name)
  else await row.click()
}

const outboxEntries = (page: Page) =>
  page.evaluate(
    () =>
      Object.keys(
        JSON.parse(localStorage.getItem('jean:prompt-outbox:v1') ?? '{}')
      ).length
  )

const reply = (page: Page, marker: string) =>
  page.locator('p', { hasText: new RegExp(`^${marker}$`) }).first()

test('a send whose answer the socket loses is not sent twice', async ({
  page,
}) => {
  const { a, alphaA } = readEnv()
  const name = uniqueName('Outbox cut')
  const sessionId = await createSession(a, alphaA, name)
  const socket = await socketControl(page)
  await openApp(page, a)
  await goToSession(page, name)

  socket.cutAfterNextSend()
  await chatInput(page).fill(
    ['STUB:sleep 3000', 'STUB:say E2E-OUTBOX-ONCE'].join('\n')
  )
  await page.keyboard.press('Enter')

  // The real transport lost the socket: the footer says so.
  await expect(offlineSign(page)).toContainText('Offline')
  await shot(page, 'outbox-real-offline')
  socket.goOnline()
  await expect(offlineSign(page)).toHaveCount(0, { timeout: 30_000 })

  // The outbox checks the session: the server has the prompt, so it does not
  // come back, and the run happens once.
  await expect(reply(page, 'E2E-OUTBOX-ONCE')).toBeVisible({ timeout: 60_000 })
  await waitForIdle(a, sessionId, 1)
  expect(runCount(a, sessionId)).toBe(1)
  await expect(chatInput(page)).toHaveValue('')
  await expect(page.getByTestId('unsent-prompts')).toHaveCount(0)
  await expect.poll(() => outboxEntries(page)).toBe(0)
})

test('a send while offline goes out when the connection is back', async ({
  page,
}) => {
  const { a, alphaA } = readEnv()
  const name = uniqueName('Outbox offline')
  const sessionId = await createSession(a, alphaA, name)
  const socket = await socketControl(page)
  await openApp(page, a)
  await goToSession(page, name)

  socket.goOffline()
  await expect(offlineSign(page)).toContainText('Offline')
  await chatInput(page).fill('STUB:say E2E-OUTBOX-LATER')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('outbox-waiting')).toBeVisible()
  await shot(page, 'outbox-real-waiting')
  expect(runCount(a, sessionId)).toBe(0)

  socket.goOnline()
  await expect(reply(page, 'E2E-OUTBOX-LATER')).toBeVisible({
    timeout: 60_000,
  })
  await waitForIdle(a, sessionId, 1)
  expect(runCount(a, sessionId)).toBe(1)
  await expect(chatInput(page)).toHaveValue('')
  await expect(page.getByTestId('unsent-prompts')).toHaveCount(0)
  await expect.poll(() => outboxEntries(page)).toBe(0)
})

test('a send on a flapping connection comes back into the input', async ({
  page,
}) => {
  const { a, alphaA } = readEnv()
  const name = uniqueName('Outbox flap')
  const sessionId = await createSession(a, alphaA, name)
  const socket = await socketControl(page)
  await openApp(page, a)
  await goToSession(page, name)

  socket.flap(true)
  await expect(offlineSign(page)).toContainText('Offline')
  const prompt = 'STUB:say E2E-OUTBOX-FLAP'
  await chatInput(page).fill(prompt)
  await page.keyboard.press('Enter')
  // A socket that opens and drops rejects the waiting send. The prompt stays
  // in the outbox, and the composer says so.
  await expect(page.getByTestId('outbox-waiting')).toHaveText(
    /saved until the connection is back/
  )
  await page.waitForTimeout(3000)
  expect(runCount(a, sessionId)).toBe(0)
  await expect(chatInput(page)).toHaveValue('')

  socket.flap(false)
  // The server does not have it: it comes back into the input, not sent.
  await expect(chatInput(page)).toHaveValue(prompt, { timeout: 60_000 })
  expect(runCount(a, sessionId)).toBe(0)

  await chatInput(page).press('Enter')
  await expect(reply(page, 'E2E-OUTBOX-FLAP')).toBeVisible({ timeout: 60_000 })
  await waitForIdle(a, sessionId, 1)
  expect(runCount(a, sessionId)).toBe(1)
})

test('a send lost on the way comes back after a reload', async ({ page }) => {
  const { a, alphaA } = readEnv()
  const name = uniqueName('Outbox lost')
  const sessionId = await createSession(a, alphaA, name)
  const socket = await socketControl(page)
  await openApp(page, a)
  await goToSession(page, name)

  const prompt = 'STUB:say E2E-OUTBOX-RESTORED'
  socket.dropSends(true)
  await chatInput(page).fill(prompt)
  await page.keyboard.press('Enter')
  await expect(chatInput(page)).toHaveValue('')
  await expect.poll(() => outboxEntries(page)).toBe(1)
  expect(runCount(a, sessionId)).toBe(0)

  socket.dropSends(false)
  await page.reload()
  await reopenSession(page, name)

  // The server never got it: the prompt is back in the input.
  await expect(chatInput(page)).toHaveValue(prompt, { timeout: 30_000 })
  await shot(page, 'outbox-real-restored')
  expect(runCount(a, sessionId)).toBe(0)

  await chatInput(page).press('Enter')
  await expect(reply(page, 'E2E-OUTBOX-RESTORED')).toBeVisible({
    timeout: 60_000,
  })
  await waitForIdle(a, sessionId, 1)
  expect(runCount(a, sessionId)).toBe(1)
})
