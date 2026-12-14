import type { Page } from '@playwright/test'
import { test, expect, activateWorktree } from '../fixtures/tauri-mock'
import {
  createProject,
  createSession,
  createWorktree,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * The chat says when it may miss newer messages (#182).
 *
 * The client has a session in its cache, loses the host, and the host goes on
 * with the session. The mock transport never drops, so the test plays the
 * drop on the state behind it (`connection-state.ts`, `backend-online.ts`)
 * and then starts the refresh that App.tsx starts on a reconnect. The real
 * transport runs in e2e/server/tests/missing-messages.spec.ts.
 */

const now = Math.floor(Date.now() / 1000)
const project = createProject({ name: 'Acme' })
const session = createSession({ name: 'Release notes', order: 0 })
const sid = session.id as string

const turn = (n: number, prompt: string, answer: string) => [
  {
    id: `${sid}-u${n}`,
    session_id: sid,
    role: 'user',
    content: prompt,
    timestamp: now - 1000 + n * 10,
    tool_calls: [],
  },
  {
    id: `${sid}-a${n}`,
    session_id: sid,
    role: 'assistant',
    content: answer,
    // A tool call: the compact view folds such an answer unless it is the
    // latest one.
    content_blocks: [
      { type: 'tool_use', tool_call_id: `tool-${n}` },
      { type: 'text', text: answer },
    ],
    timestamp: now - 995 + n * 10,
    tool_calls: [
      {
        id: `tool-${n}`,
        name: 'Read',
        input: { file_path: '/tmp/e2e-missing/notes.md' },
        output: 'Sample file',
      },
    ],
  },
]
const list = (title: string, count: number) =>
  [
    title,
    ...Array.from({ length: count }, (_, i) => `- Sample entry ${i + 1}`),
  ].join('\n')

const oldTurns = [1, 2, 3, 4, 5, 6].flatMap(n =>
  turn(n, `Sample question ${n}`, list(`Sample answer ${n}`, 6))
)
const missedTurns = [
  ...turn(7, 'Add the missed entry', list('The missed answer', 14)),
  ...turn(8, 'Check it again', list('The last missed answer', 14)),
]
Object.assign(session, {
  backend: 'claude',
  last_opened_at: now - 900,
  last_run_status: 'completed',
  last_run_started_at: now - 940,
  messages: oldTurns,
})
const worktree = createWorktree(project.id, {
  name: 'release-notes',
  path: '/tmp/e2e-missing/.worktrees/release-notes',
  sessions: [session],
})

const overrides = {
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
        sessions: [session],
      },
    ],
  },
  load_preferences: { ...mockPreferences, zoom_level: 100 },
  load_ui_state: {
    ...mockUIState,
    active_project_id: project.id,
    expanded_project_ids: [project.id],
  },
}
test.use({ responseOverrides: overrides })

type Load = 'fast' | 'hold' | 'fail'

/** The host: it can get more turns, and `get_session` can hang or fail. */
async function installHost(page: Page) {
  await page.evaluate(
    ({ sid, missed, started }) => {
      const w = window as any
      const handlers = w.__JEAN_E2E_MOCK__.invokeHandlers
      const getSession = handlers.get_session
      const getSessions = handlers.get_sessions
      const host = (w.__host = {
        load: 'fast',
        missed: false,
        listKnows: true,
        held: [] as (() => void)[],
      })
      handlers.get_session = (args: any) => {
        if (args?.sessionId !== sid) return getSession(args)
        const answer = () => {
          const fresh = getSession(args)
          if (!host.missed) return fresh
          return {
            ...fresh,
            messages: [...fresh.messages, ...missed],
            last_run_started_at: started,
          }
        }
        if (host.load === 'fail')
          return Promise.reject(new Error('Sample load error'))
        if (host.load === 'hold')
          return new Promise(done => host.held.push(() => done(answer())))
        return answer()
      }
      handlers.get_sessions = (args: any) => {
        const answer = structuredClone(getSessions(args))
        for (const s of answer.sessions)
          if (s.id === sid && host.missed && host.listKnows)
            s.last_run_started_at = started
        return answer
      }
    },
    { sid, missed: missedTurns, started: now - 900 }
  )
}

const setHost = (page: Page, next: Record<string, unknown>) =>
  page.evaluate(next => {
    const host = (window as any).__host
    Object.assign(host, next)
    if (host.load === 'fast') for (const answer of host.held) answer()
  }, next)

async function setOffline(page: Page, offline: boolean, silentMs = 0) {
  await page.evaluate(
    async ({ offline, silentMs }) => {
      const connection = await import('/src/lib/connection-state.ts' as string)
      const { queryClient } = await import('/src/lib/query-client.ts' as string)
      const mock = (window as any).__JEAN_E2E_MOCK__
      if (offline) connection.noteConnectionLost(Date.now() - silentMs)
      else connection.noteConnectionOpened()
      mock.offline = offline
      mock.eventEmitter.dispatchEvent(new CustomEvent('e2e:connection'))
      if (!offline) queryClient.invalidateQueries()
    },
    { offline, silentMs }
  )
}

async function shot(page: Page, name: string) {
  const dir = process.env.MISSING_SHOT_DIR
  if (!dir) return
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  await page.screenshot({ path: `${dir}/${name}-${stamp}.png` })
}

const notice = (page: Page) => page.getByTestId('missing-messages')
const viewport = (page: Page) =>
  page
    .getByTestId('session-chat-modal-swipe')
    .locator('[data-slot="scroll-area-viewport"]')
    .filter({ has: page.getByText('Sample answer 6') })
    .first()
/** Where a message of the old chat is on the screen. */
const topOf = async (page: Page, text: string) =>
  Math.round((await page.getByText(text).last().boundingBox())?.y ?? NaN)

async function openChat(page: Page, view: 'normal' | 'compact') {
  await page.evaluate(compact => {
    localStorage.setItem(
      'jean-client-preferences-v1',
      JSON.stringify({ compact_chat_view_enabled: compact })
    )
  }, view === 'compact')
  await page.reload()
  await page.addStyleTag({
    content: '.tsqd-parent-container { display: none !important; }',
  })
  if ((page.viewportSize()?.width ?? 0) < 600) {
    await page.getByRole('tab', { name: 'History' }).click()
    await page
      .getByTestId('mobile-history-sessions')
      .getByRole('button', { name: /Release notes/ })
      .click()
  } else {
    await activateWorktree(page, 'release-notes')
    await page.locator(`[data-session-id="${sid}"]`).first().click()
  }
  // In the compact view the folded row holds the text too.
  await expect(page.getByText('Sample answer 6').last()).toBeVisible()
  await installHost(page)
  // First connection of the page.
  await page.evaluate(async () => {
    const connection = await import('/src/lib/connection-state.ts' as string)
    connection.noteConnectionOpened()
  })
  // The view is at the end of the chat.
  await expect
    .poll(() =>
      viewport(page).evaluate(
        el => el.scrollHeight - el.scrollTop - el.clientHeight
      )
    )
    .toBeLessThan(5)
  await page.waitForTimeout(500)
}

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    // Start on the tabs, not in the project.
    responseOverrides: {
      ...overrides,
      load_ui_state: { ...mockUIState, active_project_id: null },
    },
  },
}

for (const [device, use] of Object.entries(DEVICES)) {
  test.describe(device, () => {
    test.use(use)

    for (const view of ['normal', 'compact'] as const) {
      test(`${view} view: offline, slow refresh, new messages`, async ({
        mockPage: page,
      }) => {
        await openChat(page, view)
        await expect(notice(page)).toHaveCount(0)

        await setOffline(page, true)
        await expect(notice(page)).toHaveText('Newer messages may be missing.')
        // The sign takes its place from the messages, not from the last line.
        await expect
          .poll(() =>
            viewport(page).evaluate(
              el => el.scrollHeight - el.scrollTop - el.clientHeight
            )
          )
          .toBeLessThan(5)
        await shot(page, `offline-${device}-${view}`)

        await setHost(page, { missed: true, load: 'hold' })
        await setOffline(page, false)
        await expect(notice(page)).toHaveText(
          'Newer messages are missing. Loading them'
        )
        await expect(notice(page).locator('.animate-spin')).toBeVisible()
        await expect(page.locator('textarea').first()).toBeEnabled()
        await shot(page, `checking-${device}-${view}`)

        const before = await topOf(page, 'Sample answer 6')
        await setHost(page, { load: 'fast' })
        await expect(
          page.getByText('The last missed answer').last()
        ).toBeAttached()
        await expect(notice(page)).toHaveCount(0)
        const separator = page.getByTestId('new-messages-separator')
        await expect(separator).toHaveCount(1)
        const down = page.getByRole('button', {
          name: 'New messages',
          exact: true,
        })
        await expect(down).toBeVisible()
        await page.waitForTimeout(600)
        // The reading position stays.
        expect(await topOf(page, 'Sample answer 6')).toBe(before)
        await shot(page, `arrived-${device}-${view}`)

        await down.click()
        await expect(
          page.getByText('The last missed answer').last()
        ).toBeInViewport()
        await expect(down).toHaveCount(0)
      })
    }

    test('a failed refresh offers Retry', async ({ mockPage: page }) => {
      await openChat(page, 'normal')
      await setOffline(page, true)
      await setHost(page, { missed: true, listKnows: false, load: 'fail' })
      await setOffline(page, false)
      await expect(notice(page)).toContainText(
        'Could not check for newer messages.'
      )
      await shot(page, `failed-${device}`)

      await setHost(page, { load: 'hold' })
      await notice(page).getByRole('button', { name: 'Retry' }).click()
      await expect(notice(page)).toHaveText('Checking for newer messages')
      await setHost(page, { load: 'fast' })
      await expect(notice(page)).toHaveCount(0)
      await expect(page.getByTestId('new-messages-separator')).toHaveCount(1)
    })
  })
}

test.describe('timing', () => {
  test.use(DEVICES.desktop)

  test('after a long sleep the sign is there at once', async ({
    mockPage: page,
  }) => {
    await openChat(page, 'normal')
    await setHost(page, { load: 'hold' })
    await setOffline(page, true, 600_000)
    await setOffline(page, false)
    // Less than the second a short drop gets.
    await expect(notice(page)).toBeVisible({ timeout: 500 })
    // The host had nothing new: the sign goes, and nothing is marked.
    await setHost(page, { load: 'fast' })
    await expect(notice(page)).toHaveCount(0)
    await expect(page.getByTestId('new-messages-separator')).toHaveCount(0)
  })

  test('a fast refresh shows nothing', async ({ mockPage: page }) => {
    await openChat(page, 'normal')
    await page.evaluate(() => {
      const w = window as any
      w.__seen = false
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="missing-messages"]'))
          w.__seen = true
      }).observe(document.body, { childList: true, subtree: true })
    })
    await setHost(page, { missed: true })
    await setOffline(page, true)
    await setOffline(page, false)
    await expect(page.getByText('The last missed answer').last()).toBeAttached()
    await page.waitForTimeout(1500)
    expect(await page.evaluate(() => (window as any).__seen)).toBe(false)
  })

  test('a position further up stays, and the button names the messages', async ({
    mockPage: page,
  }) => {
    await openChat(page, 'normal')
    await viewport(page).hover()
    await page.mouse.wheel(0, -500)
    await expect(
      page.getByRole('button', { name: 'Bottom', exact: true })
    ).toBeVisible()
    await page.waitForTimeout(300)
    await setHost(page, { missed: true })
    const before = await topOf(page, 'Sample answer 5')
    await setOffline(page, true)
    await setOffline(page, false)
    await expect(
      page.getByRole('button', { name: 'New messages', exact: true })
    ).toBeVisible()
    await page.waitForTimeout(500)
    expect(await topOf(page, 'Sample answer 5')).toBe(before)
  })
})
