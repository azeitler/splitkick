import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures/tauri-mock'
import {
  createProject,
  createSession,
  createWorktree,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * A queued message leaves the queued list on the phone once it ran (#193).
 *
 * In Web Access the backend drains the queue and tells the clients with
 * `queue:updated`. A phone loses its socket all the time (screen lock, app
 * switch), and the server does not replay `queue:updated` after a reconnect.
 * So the phone must read the queue again when the backend is back.
 */

const FIRST = 'First long sample task'
const QUEUED = 'Queued sample follow-up'

const project = createProject({ name: 'Phone Project' })
const session = createSession({
  name: 'Queue session',
  last_opened_at: 1_700_000_900,
})
Object.assign(session, { backend: 'claude', last_run_status: 'completed' })
const worktree = createWorktree(project.id, {
  name: 'phone-queue',
  path: '/tmp/e2e-phone-queue/.worktrees/phone-queue',
  sessions: [session],
})

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  responseOverrides: {
    list_projects: [project],
    list_worktrees: [worktree],
    get_worktree: worktree,
    get_ports: [],
    list_all_sessions: {
      entries: [
        {
          project_id: project.id,
          project_name: project.name,
          worktree_id: worktree.id,
          worktree_name: worktree.name,
          worktree_path: worktree.path,
          sessions: worktree.sessions,
        },
      ],
    },
    load_ui_state: { ...mockUIState, active_project_id: null },
  },
})

/**
 * A backend with one run and a queue. While `__dropEvents` is set, its
 * events do not reach this client, like a phone whose socket is down.
 */
async function fakeBackend(page: Page) {
  await page.evaluate(
    ({ sid, wid }) => {
      const w = window as any
      const mock = w.__JEAN_E2E_MOCK__
      const emit = (event: string, payload: unknown) => {
        if (w.__dropEvents) return
        mock.eventEmitter.dispatchEvent(
          new CustomEvent(event, { detail: payload })
        )
      }
      const be = (w.__backend = {
        queue: [] as { id: string; message: string }[],
        endRun: null as null | ((v: unknown) => void),
      })
      const queueChanged = () =>
        emit('queue:updated', { sessionId: sid, queue: [...be.queue] })
      const handlers = mock.invokeHandlers
      handlers.send_chat_message = (args: { message: string }) => {
        if (be.endRun) throw new Error('Session already has an active request')
        emit('chat:sending', {
          session_id: sid,
          worktree_id: wid,
          user_message: args.message,
        })
        return new Promise(resolve => (be.endRun = resolve))
      }
      handlers.enqueue_message = (args: { message: any }) => {
        be.queue.push(args.message)
        queueChanged()
        return [...be.queue]
      }
      const getSession = handlers.get_session
      handlers.get_session = (args: unknown) => ({
        ...getSession(args),
        queued_messages: structuredClone(be.queue),
      })
      // The run ends and the backend drain starts the queued message.
      w.__drainQueue = () => {
        be.endRun?.({
          id: `a-${Date.now()}`,
          session_id: sid,
          role: 'assistant',
          content: 'Done',
          content_blocks: [],
          timestamp: Math.floor(Date.now() / 1000),
          tool_calls: [],
          cancelled: false,
        })
        be.endRun = null
        const next = be.queue.shift()
        queueChanged()
        if (next) handlers.send_chat_message(next)
      }
    },
    { sid: session.id, wid: worktree.id }
  )
}

/** Play a lost backend connection (the mock transport is always connected). */
const setBackendOffline = (page: Page, offline: boolean) =>
  page.evaluate(value => {
    const w = window as any
    w.__dropEvents = value
    w.__JEAN_E2E_MOCK__.offline = value
    w.__JEAN_E2E_MOCK__.eventEmitter.dispatchEvent(
      new CustomEvent('e2e:connection')
    )
  }, offline)

async function openSession(page: Page) {
  await page.addStyleTag({
    content: '.tsqd-parent-container { display: none !important; }',
  })
  await page.getByRole('tab', { name: 'History' }).click()
  await page
    .getByTestId('mobile-history-sessions')
    .getByRole('button', { name: /Queue session/ })
    .click()
  const modal = page.getByTestId('session-chat-modal-swipe')
  await expect(modal).toBeVisible({ timeout: 15_000 })
  await fakeBackend(page)
  const input = modal.locator('textarea').first()
  await expect(input).toBeVisible()
  return { modal, input }
}

async function queueOne(page: Page) {
  const { modal, input } = await openSession(page)
  // On a phone, Enter adds a new line: the Send button sends.
  const send = modal.getByRole('button', { name: 'Send', exact: true })
  await input.fill(FIRST)
  await send.tap()
  await expect(modal.getByText(FIRST)).toBeVisible()
  await input.fill(QUEUED)
  await modal
    .getByRole('button', { name: /^(Send|Queue)/ })
    .first()
    .tap()
  const sendNow = page.getByRole('button', { name: 'Send now' })
  await expect(sendNow).toHaveCount(1)
  return { modal, sendNow }
}

test('a queued message leaves the list when it runs', async ({
  mockPage: page,
}) => {
  const { sendNow } = await queueOne(page)

  await page.evaluate(() => (window as any).__drainQueue())

  await expect(sendNow).toHaveCount(0)
})

test('a queued message that ran while the phone was offline leaves the list', async ({
  mockPage: page,
}) => {
  const { sendNow } = await queueOne(page)

  // The phone loses its socket; the run ends and the backend drain starts
  // the queued message. The phone gets none of these events.
  await setBackendOffline(page, true)
  await page.evaluate(() => (window as any).__drainQueue())
  await page.waitForTimeout(300)
  await setBackendOffline(page, false)

  await expect(sendNow).toHaveCount(0)

  // A reload does not bring it back: the outbox does not hold it.
  const outbox = await page.evaluate(() =>
    Object.values(
      JSON.parse(localStorage.getItem('jean:prompt-outbox:v1') ?? '{}')
    ).map((e: any) => e.text)
  )
  expect(outbox).not.toContain(QUEUED)
  await page.reload()
  await openSession(page)
  await page.waitForTimeout(500)
  await expect(page.getByRole('button', { name: 'Send now' })).toHaveCount(0)
})
