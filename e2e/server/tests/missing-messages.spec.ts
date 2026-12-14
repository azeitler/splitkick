import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { api, createSession } from '../../local/helpers'
import {
  chatInput,
  goToSession,
  openApp,
  shot,
  uniqueName,
} from '../../local/tests/ui'
import { readServerEnv } from '../env'

/**
 * The chat says when it may miss newer messages (#182), over the real
 * transport and a real server. The mocked spec
 * (e2e/tests/missing-messages.spec.ts) skips src/lib/transport.ts.
 */

/** A connection that can drop, and whose `get_session` can hang or fail. */
async function connectionControl(page: Page) {
  const open = new Set<WebSocketRoute>()
  let refuse = false
  let load: 'pass' | 'hold' | 'fail' = 'pass'
  let held: (() => void)[] = []

  await page.route(/\/api\/auth(\?|$)/, route =>
    refuse ? route.abort('internetdisconnected') : route.continue()
  )
  await page.routeWebSocket(/\/ws(\?|$)/, ws => {
    const server = ws.connectToServer()
    open.add(ws)
    ws.onClose(() => open.delete(ws))
    ws.onMessage(message => {
      const text = typeof message === 'string' ? message : ''
      if (text.includes('"command":"get_session"') && load !== 'pass') {
        if (load === 'hold') held.push(() => server.send(message))
        else {
          const { id } = JSON.parse(text) as { id: string }
          ws.send(
            JSON.stringify({ type: 'error', id, error: 'Sample load error' })
          )
        }
        return
      }
      server.send(message)
    })
  })

  return {
    goOffline() {
      refuse = true
      for (const ws of open) ws.close()
    },
    goOnline() {
      refuse = false
    },
    /** What happens to the next `get_session` requests. */
    sessionLoad(mode: typeof load) {
      load = mode
      if (mode !== 'pass') return
      for (const send of held) send()
      held = []
    },
  }
}

const notice = (page: Page) => page.getByTestId('missing-messages')
const reply = (page: Page, text: string) =>
  page.locator('p', { hasText: new RegExp(`^${text}$`) }).first()

/** A session with one turn, open in the page. */
async function openSession(page: Page, label: string) {
  const { ready, acme } = readServerEnv()
  const name = uniqueName(label)
  const sessionId = await createSession(ready, acme, name)
  const runTurn = (text: string) =>
    api(ready, 'send_chat_message', {
      sessionId,
      worktreeId: acme.worktreeId,
      worktreePath: acme.worktreePath,
      message: `STUB:say ${text}`,
    })
  await runTurn('first answer')
  const connection = await connectionControl(page)
  await openApp(page, ready)
  await goToSession(page, name)
  await expect(reply(page, 'first answer')).toBeVisible()
  await expect(notice(page)).toHaveCount(0)
  return { connection, runTurn }
}

test('offline, then a slow refresh: the chat says what is missing', async ({
  page,
}) => {
  const { connection, runTurn } = await openSession(page, 'Missing slow')

  connection.goOffline()
  await expect(notice(page)).toHaveText('Newer messages may be missing.')
  await runTurn('second answer')

  connection.sessionLoad('hold')
  connection.goOnline()
  // The session list answers: the host has a newer run.
  await expect(notice(page)).toHaveText(
    'Newer messages are missing. Loading them',
    { timeout: 30_000 }
  )
  await expect(notice(page).locator('.animate-spin')).toBeVisible()
  await expect(chatInput(page)).toBeEnabled()
  await shot(page, 'missing-messages-checking')

  connection.sessionLoad('pass')
  await expect(page.getByText('second answer').first()).toBeAttached()
  await expect(notice(page)).toHaveCount(0)
  await expect(page.getByTestId('new-messages-separator')).toBeVisible()
  await shot(page, 'missing-messages-arrived')
})

test('a failed refresh says so, and Retry loads the messages', async ({
  page,
}) => {
  const { connection, runTurn } = await openSession(page, 'Missing failed')
  connection.goOffline()
  await runTurn('second answer')
  connection.sessionLoad('fail')
  connection.goOnline()
  await expect(notice(page)).toHaveAttribute('data-phase', 'failed', {
    timeout: 30_000,
  })
  await shot(page, 'missing-messages-failed')

  connection.sessionLoad('pass')
  await notice(page).getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('second answer').first()).toBeAttached()
  await expect(notice(page)).toHaveCount(0)
})

test('a message sent while the chat catches up does not stop the refresh', async ({
  page,
}) => {
  const { connection, runTurn } = await openSession(page, 'Missing send')
  connection.goOffline()
  await runTurn('second answer')
  connection.sessionLoad('hold')
  connection.goOnline()
  await expect(notice(page)).toHaveAttribute('data-phase', 'checking', {
    timeout: 30_000,
  })

  await chatInput(page).fill('STUB:sleep 8000\nSTUB:say third answer')
  await page.keyboard.press('Enter')
  // The send cancels the request in flight. The chat is still incomplete.
  await page.waitForTimeout(1500)
  await expect(notice(page)).toBeVisible()

  connection.sessionLoad('pass')
  // Both the missed turn and the own message show while the run goes on.
  await expect(page.getByText('second answer').first()).toBeAttached({
    timeout: 5000,
  })
  await expect(notice(page)).toHaveCount(0)
  await expect(page.getByText('STUB:say third answer')).toBeVisible()
  await expect(reply(page, 'third answer')).toBeVisible()
})

test('a short drop shows no sign', async ({ page }) => {
  const { connection } = await openSession(page, 'Missing blip')
  await page.evaluate(() => {
    const w = window as unknown as { __noticeSeen: boolean }
    w.__noticeSeen = false
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="missing-messages"]'))
        w.__noticeSeen = true
    }).observe(document.body, { childList: true, subtree: true })
  })
  connection.goOffline()
  connection.goOnline()
  await page.waitForTimeout(3000)
  expect(
    await page.evaluate(
      () => (window as unknown as { __noticeSeen: boolean }).__noticeSeen
    )
  ).toBe(false)
})
