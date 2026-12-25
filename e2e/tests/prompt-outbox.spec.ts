import {
  test,
  expect,
  activateWorktree,
  loadLazyCode,
} from '../fixtures/tauri-mock'
import type { Page } from '@playwright/test'
import {
  createProject,
  createSession,
  createWorktree,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * The prompt outbox: a prompt the user submitted is never lost.
 *
 * Each test runs in the web client (Web Access, the harness default) and in
 * the desktop app (`desktopMode`, as in queue-send-now-desktop.spec.ts: the
 * desktop client runs its own queue processor). The mock backend plays the
 * failures: a send whose response is lost, an enqueue that fails, a reload
 * before any answer.
 */

const PROMPT = 'Sample prompt that must not get lost'
const QUEUED = 'Sample follow-up while the run is active'

const QUESTION = 'Which scope must the sample feature have?'
const now = Math.floor(Date.now() / 1000)

const project = createProject({ name: 'Acme' })
const session = createSession({ name: 'Outbox session', order: 0 })
Object.assign(session, { backend: 'claude', last_run_status: 'completed' })

function userMessage(sessionId: string, text: string) {
  return {
    id: `${sessionId}-u0`,
    session_id: sessionId,
    role: 'user',
    content: text,
    timestamp: now - 120,
    tool_calls: [],
  }
}

/** A turn that ended on its question (as in question-form-once.spec.ts). */
const questionSession = createSession({ name: 'Question session', order: 1 })
questionSession.messages = [
  userMessage(questionSession.id, 'Plan the sample feature.'),
  {
    id: `${questionSession.id}-a0`,
    session_id: questionSession.id,
    role: 'assistant',
    content: 'I need one answer first.',
    content_blocks: [
      { type: 'text', text: 'I need one answer first.' },
      { type: 'tool_use', tool_call_id: 'toolu_e2e_outbox_question' },
    ],
    timestamp: now - 60,
    tool_calls: [
      {
        id: 'toolu_e2e_outbox_question',
        name: 'AskUserQuestion',
        input: {
          questions: [
            {
              question: QUESTION,
              header: 'Scope',
              multiSelect: false,
              options: [
                { label: 'Project', description: 'One project' },
                { label: 'Global', description: 'All projects' },
              ],
            },
          ],
        },
      },
    ],
  },
]
Object.assign(questionSession, {
  backend: 'claude',
  waiting_for_input: true,
  waiting_for_input_type: 'question',
  last_run_status: 'completed',
})

/** A turn that ended on its plan (as in plan-approval-buttons.spec.ts). */
const planSession = createSession({ name: 'Plan session', order: 2 })
planSession.messages = [
  userMessage(planSession.id, 'Plan the settings field.'),
  {
    id: `${planSession.id}-a0`,
    session_id: planSession.id,
    role: 'assistant',
    content: 'Here is my plan.',
    content_blocks: [
      { type: 'text', text: 'Here is my plan.' },
      { type: 'tool_use', tool_call_id: 'toolu_e2e_outbox_plan' },
    ],
    timestamp: now - 60,
    tool_calls: [
      {
        id: 'toolu_e2e_outbox_plan',
        name: 'ExitPlanMode',
        input: { plan: '## Plan\n\n1. Add the settings field' },
      },
    ],
  },
]
Object.assign(planSession, {
  backend: 'claude',
  execution_mode: 'plan',
  waiting_for_input: true,
  waiting_for_input_type: 'plan',
  last_run_status: 'completed',
})

const worktree = createWorktree(project.id, {
  name: 'outbox-wt',
  path: '/tmp/e2e-prompt-outbox/.worktrees/outbox-wt',
  sessions: [session, questionSession, planSession],
})

test.use({
  viewport: { width: 1280, height: 800 },
  responseOverrides: {
    list_projects: [project],
    list_worktrees: [worktree],
    load_ui_state: {
      ...mockUIState,
      active_project_id: project.id,
      expanded_project_ids: [project.id],
    },
  },
})

type Mode = 'web' | 'desktop'

/** Make the loaded client the desktop app talking to its local backend. */
async function desktopMode(page: Page) {
  await page.evaluate(async () => {
    const w = window as any
    w.__TAURI_INTERNALS__ = {
      invoke: async () => null,
      transformCallback: () => 0,
      metadata: {
        currentWindow: { label: 'main' },
        currentWebview: { label: 'main', windowLabel: 'main' },
      },
    }
    const ui = (await import('/src/store/ui-store.ts' as string)).useUIStore
    ui.setState({ jeanMcpIntroOpen: true })
    await new Promise(r => setTimeout(r, 300))
    ui.setState({ jeanMcpIntroOpen: false })
  })
  await page.waitForTimeout(1500)
}

type SendMode =
  | 'ok'
  | 'hang'
  | 'hang-silent'
  | 'disconnect'
  | 'error'
  | 'error-later'

/**
 * The backend's answers. `send`: 'ok' answers at once, 'hang' never answers
 * (a run), 'hang-silent' never answers and sends no chat:sending (a request
 * lost on the way), 'disconnect' fails like a dropped socket, 'error' fails
 * at once, 'error-later' after a delay. `setSendMode` changes it later.
 *
 * The queue is kept like the real one: `enqueue_message` adds, and
 * `dequeue_message` hands out the front once `releaseQueue` ran (until then
 * the run holds it).
 */
async function fakeBackend(
  page: Page,
  opts: {
    send: SendMode
    enqueueFails?: boolean
    updateFails?: boolean
  }
) {
  await page.evaluate(
    ({ wid, opts }) => {
      const w = window as any
      const mock = w.__JEAN_E2E_MOCK__
      const emit = (event: string, payload: unknown) =>
        mock.eventEmitter.dispatchEvent(
          new CustomEvent(event, { detail: payload })
        )
      const calls: string[] = (w.__calls = [])
      const sent: string[] = (w.__sent = [])
      w.__sendMode = opts.send
      w.__queue = []
      w.__queueReleased = false
      const on = (name: string, fn: (args: any) => unknown) => {
        mock.invokeHandlers[name] = (args: any) => {
          calls.push(name)
          return fn(args)
        }
      }
      on('send_chat_message', async args => {
        sent.push(args.message)
        const mode = w.__sendMode
        if (mode === 'disconnect') throw new Error('WebSocket disconnected')
        if (mode === 'error') throw new Error('Worktree folder is not readable')
        if (mode === 'error-later') {
          await new Promise(r => setTimeout(r, 1500))
          throw new Error('Worktree folder is not readable')
        }
        if (mode !== 'hang-silent') {
          emit('chat:sending', {
            session_id: args.sessionId,
            worktree_id: wid,
            user_message: args.message,
          })
        }
        if (mode === 'hang' || mode === 'hang-silent') {
          return new Promise(() => undefined)
        }
        return {
          id: `a-${Date.now()}`,
          session_id: args.sessionId,
          role: 'assistant',
          content: 'Done',
          content_blocks: [{ type: 'text', text: 'Done' }],
          timestamp: Math.floor(Date.now() / 1000),
          tool_calls: [],
          cancelled: false,
        }
      })
      const queueChanged = (sessionId: string) =>
        emit('queue:updated', { sessionId, queue: [...w.__queue] })
      on('enqueue_message', args => {
        if (opts.enqueueFails) throw new Error('WebSocket disconnected')
        w.__queue.push(args.message)
        queueChanged(args.sessionId)
        return [...w.__queue]
      })
      on('dequeue_message', args => {
        if (!w.__queueReleased || w.__queue.length === 0) return null
        const front = w.__queue.shift()
        queueChanged(args.sessionId)
        return front
      })
      on('update_queued_message', () => {
        if (opts.updateFails) throw new Error('WebSocket disconnected')
        return true
      })
    },
    { wid: worktree.id, opts }
  )
}

const setSendMode = (page: Page, mode: SendMode) =>
  page.evaluate(m => ((window as any).__sendMode = m), mode)

const sentMessages = (page: Page) =>
  page.evaluate(() => ((window as any).__sent ?? []) as string[])

async function openSession(page: Page, mode: Mode, id = session.id) {
  await activateWorktree(page, 'outbox-wt')
  await page.locator(`[data-session-id="${id}"]`).first().click()
  if (mode === 'desktop') await desktopMode(page)
  const input = page.locator('textarea').first()
  await expect(input).toBeVisible()
  return input
}

const calls = (page: Page) =>
  page.evaluate(() => ((window as any).__calls ?? []) as string[])

/** Play a lost backend connection (the mock transport is always connected). */
const setBackendOffline = (page: Page, offline: boolean) =>
  page.evaluate(value => {
    const mock = (window as any).__JEAN_E2E_MOCK__
    mock.offline = value
    mock.eventEmitter.dispatchEvent(new CustomEvent('e2e:connection'))
  }, offline)

const outboxEntries = (page: Page) =>
  page.evaluate(() =>
    Object.values(
      JSON.parse(localStorage.getItem('jean:prompt-outbox:v1') ?? '{}')
    ).map((e: any) => ({ text: e.text, status: e.status }))
  )

for (const mode of ['web', 'desktop'] as const) {
  test.describe(`prompt outbox (${mode})`, () => {
    test('a send whose response is lost comes back into the input', async ({
      mockPage: page,
    }) => {
      const input = await openSession(page, mode)
      await fakeBackend(page, { send: 'disconnect' })

      await input.fill(PROMPT)
      await input.press('Enter')

      // Before, a dropped socket only refetched the session: the prompt was
      // gone from the input and the backend never got it.
      await expect(input).toHaveValue(PROMPT, { timeout: 5000 })
    })

    test('a failed send while the user types anew shows as unsent', async ({
      mockPage: page,
    }) => {
      const input = await openSession(page, mode)
      await fakeBackend(page, { send: 'error-later' })

      await input.fill(PROMPT)
      await input.press('Enter')
      await expect(input).toHaveValue('')
      await input.fill('Something new')

      const item = page.getByTestId('unsent-prompt')
      await expect(item).toBeVisible({ timeout: 5000 })
      await expect(item).toContainText(PROMPT)
      await expect(input).toHaveValue('Something new')

      // "Edit" moves it into the input, below the new text.
      await item.getByRole('button', { name: 'Edit' }).click()
      await expect(input).toHaveValue(
        new RegExp(`Something new[\\s\\S]*${PROMPT}`)
      )
      await expect(item).toHaveCount(0)
    })

    test('a message sent during a run is not lost when the enqueue fails', async ({
      mockPage: page,
    }) => {
      const input = await openSession(page, mode)
      await fakeBackend(page, { send: 'hang', enqueueFails: true })

      await input.fill(PROMPT)
      await input.press('Enter')
      await page.waitForTimeout(500)
      await input.fill(QUEUED)
      await input.press('Enter')

      await expect
        .poll(() => calls(page), { timeout: 5000 })
        .toContain('enqueue_message')
      // Before, the failed enqueue was only logged: the prompt lived in this
      // client's queue copy until the next queue:updated or reload.
      await expect(input).toHaveValue(QUEUED, { timeout: 5000 })
      await expect(page.getByRole('button', { name: 'Send now' })).toHaveCount(
        0
      )
    })

    test('a prompt submitted right before a reload is offered again', async ({
      mockPage: page,
    }) => {
      const input = await openSession(page, mode)
      await fakeBackend(page, { send: 'hang-silent' })

      await input.fill(PROMPT)
      await input.press('Enter')
      await expect(input).toHaveValue('')
      await expect
        .poll(() => outboxEntries(page))
        .toEqual([{ text: PROMPT, status: 'pending' }])

      await page.reload()
      const again = await openSession(page, mode)

      await expect(again).toHaveValue(PROMPT, { timeout: 8000 })
    })

    test('a send the backend accepted is not restored (no duplicate)', async ({
      mockPage: page,
    }) => {
      const input = await openSession(page, mode)
      await fakeBackend(page, { send: 'hang' })

      await input.fill(PROMPT)
      await input.press('Enter')
      await expect.poll(() => calls(page)).toContain('send_chat_message')

      // chat:sending confirmed it: nothing is left in the outbox.
      await expect.poll(() => outboxEntries(page)).toEqual([])
      await page.reload()
      const again = await openSession(page, mode)
      await page.waitForTimeout(1500)
      await expect(again).toHaveValue('')
      await expect(page.getByTestId('unsent-prompt')).toHaveCount(0)
    })

    test('a normal send leaves nothing behind', async ({ mockPage: page }) => {
      const input = await openSession(page, mode)
      await fakeBackend(page, { send: 'ok' })

      await input.fill(PROMPT)
      await input.press('Enter')

      await expect.poll(() => sentMessages(page)).toEqual([PROMPT])
      await expect.poll(() => outboxEntries(page)).toEqual([])
      await page.waitForTimeout(1500)
      await expect(input).toHaveValue('')
      await expect(page.getByTestId('unsent-prompts')).toHaveCount(0)
      expect(await outboxEntries(page)).toEqual([])
    })

    test('"Send again" sends the unsent message, once', async ({
      mockPage: page,
    }) => {
      const input = await openSession(page, mode)
      await fakeBackend(page, { send: 'error-later' })
      await input.fill(PROMPT)
      await input.press('Enter')
      await input.fill('Something new')
      const item = page.getByTestId('unsent-prompt')
      await expect(item).toBeVisible({ timeout: 5000 })

      await setSendMode(page, 'ok')
      await item.getByRole('button', { name: 'Send again' }).click()

      await expect.poll(() => sentMessages(page)).toEqual([PROMPT, PROMPT])
      await expect(item).toHaveCount(0)
      await expect.poll(() => outboxEntries(page)).toEqual([])
      // The new text stays where it was.
      await expect(input).toHaveValue('Something new')
    })

    test('"Discard" drops the unsent message and keeps the input', async ({
      mockPage: page,
    }) => {
      const input = await openSession(page, mode)
      await fakeBackend(page, { send: 'error-later' })
      await input.fill(PROMPT)
      await input.press('Enter')
      await input.fill('Something new')
      const item = page.getByTestId('unsent-prompt')
      await expect(item).toBeVisible({ timeout: 5000 })

      // No confirm dialog: nothing in the chat flow asks.
      await item.getByRole('button', { name: 'Discard' }).click()

      await expect(item).toHaveCount(0)
      await expect.poll(() => outboxEntries(page)).toEqual([])
      await expect(input).toHaveValue('Something new')
      expect(await sentMessages(page)).toEqual([PROMPT])
    })

    test('a failed send brings back its attachments', async ({
      mockPage: page,
    }) => {
      const input = await openSession(page, mode)
      await fakeBackend(page, { send: 'disconnect' })
      const image = {
        id: 'img-e2e-1',
        path: '/tmp/e2e-prompt-outbox/sample.png',
        filename: 'sample.png',
      }
      await page.evaluate(
        async ({ sid, image }) => {
          const chat = (await import('/src/store/chat-store.ts' as string))
            .useChatStore
          chat.setState(state => ({
            pendingImages: { ...state.pendingImages, [sid]: [image] },
          }))
        },
        { sid: session.id, image }
      )

      await input.fill(PROMPT)
      await input.press('Enter')

      await expect(input).toHaveValue(PROMPT, { timeout: 5000 })
      const images = () =>
        page.evaluate(async sid => {
          const chat = (await import('/src/store/chat-store.ts' as string))
            .useChatStore
          return chat.getState().pendingImages[sid] ?? []
        }, session.id)
      await expect.poll(images).toEqual([image])
    })

    test('a failed queue edit keeps the edited text', async ({
      mockPage: page,
    }) => {
      const input = await openSession(page, mode)
      await fakeBackend(page, { send: 'hang', updateFails: true })
      await input.fill(PROMPT)
      await input.press('Enter')
      await page.waitForTimeout(500)
      await input.fill(QUEUED)
      await input.press('Enter')
      await expect(page.getByRole('button', { name: 'Send now' })).toHaveCount(
        1
      )

      await page
        .getByRole('button', { name: 'Edit queued prompt' })
        .evaluate(button => (button as HTMLElement).click())
      const editor = page.getByRole('textbox', { name: 'Queued prompt text' })
      await editor.fill('Edited follow-up text')
      await page
        .getByRole('button', { name: 'Save queued prompt' })
        .evaluate(button => (button as HTMLElement).click())

      // Before, the editor closed and the failed edit was only logged. The
      // input is empty, so the edited text goes back there.
      await expect(input).toHaveValue('Edited follow-up text', {
        timeout: 5000,
      })
    })

    test('a failed answer to a question comes back', async ({
      mockPage: page,
    }) => {
      const input = await openSession(page, mode, questionSession.id)
      await fakeBackend(page, { send: 'disconnect' })
      const modal = page.getByTestId('session-chat-modal-swipe')

      await modal.getByRole('radio', { name: /Project/ }).click()
      await modal.getByRole('button', { name: /^Answer(?!ed)/ }).click()

      await expect.poll(() => sentMessages(page)).toHaveLength(1)
      // Before, only a toast showed and the answer was gone.
      await expect(input).toHaveValue(
        `Answer to your question "${QUESTION}": Project`,
        { timeout: 5000 }
      )
    })

    test('a failed plan approval comes back', async ({ mockPage: page }) => {
      const input = await openSession(page, mode, planSession.id)
      await fakeBackend(page, { send: 'disconnect' })
      const modal = page.getByTestId('session-chat-modal-swipe')

      await modal.getByRole('button', { name: /^Approve$/ }).click()

      await expect.poll(() => sentMessages(page)).toHaveLength(1)
      const [approval] = await sentMessages(page)
      expect(approval).toMatch(/plan/i)
      await expect(input).toHaveValue(approval!, { timeout: 5000 })
    })

    test('no internet: a local instance says the models cannot be reached', async ({
      mockPage: page,
      context,
    }) => {
      await openSession(page, mode)
      const footer = page.getByTestId('sidebar-footer')
      const indicator = footer.getByTestId('offline-indicator')
      await expect(indicator).toHaveCount(0)

      await context.setOffline(true)
      if (mode === 'desktop') {
        // The local backend runs the CLIs on this machine: without internet
        // they cannot reach the model APIs.
        await expect(indicator).toHaveText('No internet')
        await expect(indicator).toHaveAttribute(
          'aria-label',
          'No internet. The models cannot be reached.'
        )
      } else {
        // A web client's own network says nothing about the host's. Its
        // backend connection has its own sign (next test).
        await page.waitForTimeout(500)
        await expect(page.getByTestId('offline-indicator')).toHaveCount(0)
      }

      await context.setOffline(false)
      await expect(page.getByTestId('offline-indicator')).toHaveCount(0)
    })

    test('the offline sign shows in the sidebar footer, and in the chat when the sidebar is hidden', async ({
      mockPage: page,
    }) => {
      const input = await openSession(page, mode)
      const footer = page.getByTestId('sidebar-footer')
      const inFooter = footer.getByTestId('offline-indicator')
      const chatStatus = page.getByTestId('chat-offline-status')
      await expect(page.getByTestId('offline-indicator')).toHaveCount(0)

      await setBackendOffline(page, true)
      await expect(inFooter).toHaveText('Offline')
      await expect(inFooter).toHaveAttribute(
        'aria-label',
        'Offline. Reconnecting…'
      )
      // One offline sign only: while the footer shows it, the chat says what
      // it means for the messages (#182).
      await expect(chatStatus).toHaveText('Offline. Messages may be missing.')
      await expect(page.getByTestId('offline-indicator')).toHaveCount(1)

      // A submit while offline is kept and says so, at the input.
      await fakeBackend(page, { send: 'hang-silent' })
      await input.fill(PROMPT)
      await input.press('Enter')
      await expect(page.getByTestId('outbox-waiting')).toBeVisible()

      // Without the sidebar, the chat window carries the sign.
      await page.evaluate(async () => {
        const ui = (await import('/src/store/ui-store.ts' as string)).useUIStore
        ui.setState({ leftSidebarVisible: false })
      })
      await expect(footer).toHaveCount(0)
      await expect(chatStatus.getByTestId('offline-indicator')).toHaveText(
        'Offline. Reconnecting…'
      )

      await setBackendOffline(page, false)
      await expect(page.getByTestId('offline-indicator')).toHaveCount(0)
      await expect(chatStatus).toHaveCount(0)
    })
  })
}

test.describe('prompt outbox (desktop queue processor)', () => {
  test('a queued message whose send fails comes back, also when the user types', async ({
    mockPage: page,
    emitEvent,
  }) => {
    const input = await openSession(page, 'desktop')
    await fakeBackend(page, { send: 'hang' })
    await input.fill(PROMPT)
    await input.press('Enter')
    await page.waitForTimeout(500)
    await input.fill(QUEUED)
    await input.press('Enter')
    await expect(page.getByRole('button', { name: 'Send now' })).toHaveCount(1)
    await input.fill('Draft in progress')

    // The run ends; the desktop queue processor takes the queued message out
    // of the backend queue and sends it. That send fails.
    await setSendMode(page, 'error')
    await page.evaluate(() => ((window as any).__queueReleased = true))
    await emitEvent('chat:done', {
      session_id: session.id,
      worktree_id: worktree.id,
    })

    await expect
      .poll(() => sentMessages(page), { timeout: 10_000 })
      .toEqual([PROMPT, QUEUED])
    // Before, the message was out of the queue and was only put back into an
    // empty input: with a draft there, it was gone.
    const item = page.getByTestId('unsent-prompt')
    await expect(item).toContainText(QUEUED, { timeout: 5000 })
    await expect(input).toHaveValue('Draft in progress')
  })
})

test.describe('prompt outbox (phone)', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    responseOverrides: {
      list_projects: [project],
      list_worktrees: [worktree],
      list_all_sessions: {
        entries: [
          {
            project_id: project.id,
            project_name: project.name,
            worktree_id: worktree.id,
            worktree_name: worktree.name,
            worktree_path: worktree.path,
            // History lists only sessions that were opened before.
            sessions: [{ ...session, last_opened_at: 1_700_000_900 }],
          },
        ],
      },
      load_ui_state: { ...mockUIState, active_project_id: null },
    },
  })

  test('the chat window shows the offline sign above the input', async ({
    mockPage: page,
  }) => {
    await page.getByRole('tab', { name: 'History' }).click()
    await loadLazyCode(page, '/src/components/chat/ChatWindow.tsx')
    await page
      .getByTestId('mobile-history-sessions')
      .getByRole('button', { name: /Outbox session/ })
      .click()
    await expect(page.locator('textarea').first()).toBeVisible()

    await setBackendOffline(page, true)
    const status = page.getByTestId('chat-offline-status')
    await expect(status.getByTestId('offline-indicator')).toHaveText(
      'Offline. Reconnecting…'
    )
    await expect(page.getByTestId('offline-indicator')).toHaveCount(1)

    await setBackendOffline(page, false)
    await expect(status).toHaveCount(0)
  })
})
