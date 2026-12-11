import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures/tauri-mock'
import {
  createProject,
  createSession,
  createWorktree,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * Retry on the loading view. The first answer never comes and is never
 * released: only the request Retry sends can load the view. On a bad network
 * that answer is slow too, so Retry must show at once that it works (back to
 * "loading", no second Retry), then end in the loaded view.
 */

const project = createProject({ name: 'Acme Project' })
const session = createSession({
  name: 'Acme Session',
  last_opened_at: 1_700_000_900,
})
const worktree = createWorktree(project.id, {
  name: 'acme-worktree',
  sessions: [session],
})
const emptySession = createSession({ name: 'Empty Session' })
// No active session for it in the store, so its modal waits for the list.
const emptyWorktree = createWorktree(project.id, {
  name: 'acme-empty',
  sessions: [],
})

const overrides = {
  list_projects: [project],
  list_worktrees: [worktree, emptyWorktree],
  list_worktrees_by_project: { [project.id]: [worktree, emptyWorktree] },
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
}

/** How late the answer to the Retry request comes. */
const RETRY_ANSWER_MS = 1500

/**
 * Calls for the Acme project that start before Retry never settle (a lost
 * answer). Calls after Retry answer `RETRY_ANSWER_MS` late. With `fail`, the
 * calls before Retry reject instead. `only` narrows it to calls whose args
 * match; `answer` replaces the mock's answer.
 */
async function loseFirstAnswer(
  page: Page,
  commands: string[],
  opts: {
    fail?: boolean
    only?: Record<string, unknown>
    answer?: unknown
  } = {}
) {
  await page.evaluate(
    ({ commands, ids, fail, only, answer, delay }) => {
      const w = window as any
      const handlers = w.__JEAN_E2E_MOCK__.invokeHandlers
      w.__beforeRetry = true
      for (const command of commands) {
        // No mock (bootstrap_project): answer null, as the mock transport does.
        const original = handlers[command] ?? (() => null)
        handlers[command] = (args: any) => {
          const json = JSON.stringify(args ?? {})
          // The shared request for all projects has no args.
          const forAcme =
            command === 'list_worktrees_by_project' ||
            ids.some((id: string) => json.includes(id))
          const matches =
            !only || Object.entries(only).every(([k, v]) => args?.[k] === v)
          if (!forAcme || !matches) return original(args)
          if (w.__beforeRetry) {
            if (fail) return Promise.reject(new Error('Network request failed'))
            return new Promise(() => undefined)
          }
          return new Promise(resolve =>
            setTimeout(
              () => resolve(answer ? structuredClone(answer) : original(args)),
              delay
            )
          )
        }
      }
    },
    {
      commands,
      ids: [project.id, worktree.id, emptyWorktree.id, session.id],
      fail: opts.fail ?? false,
      only: opts.only ?? null,
      answer: opts.answer ?? null,
      delay: RETRY_ANSWER_MS,
    }
  )
}

const PROJECT_LOAD = [
  'bootstrap_project',
  'list_worktrees',
  'list_worktrees_by_project',
  'get_sessions',
]

/** Wait for Retry, click it, and check that the view shows it works. */
async function retry(page: Page, from: 'slow' | 'error' = 'slow') {
  const state = page.getByTestId('loading-state')
  await expect(state).toHaveAttribute('data-phase', from, { timeout: 15_000 })
  await page.evaluate(() => ((window as any).__beforeRetry = false))
  await state.getByRole('button', { name: 'Retry' }).click()
  // While the new request runs: loading again, with a spinner, no Retry.
  await expect(state).toHaveAttribute('data-phase', 'loading')
  await expect(state.locator('.animate-spin')).toBeVisible()
  await expect(state.getByRole('button', { name: 'Retry' })).toHaveCount(0)
  await shot(page, `retry-${from}`)
  return state
}

async function shot(page: Page, name: string) {
  const dir = process.env.LOADING_SHOT_DIR
  if (!dir) return
  const stamp = process.env.LOADING_SHOT_STAMP ?? `${Date.now()}`
  const size = page.viewportSize()
  const device = size && size.width < 600 ? 'phone' : 'desktop'
  await page.screenshot({ path: `${dir}/${name}-${device}-${stamp}.png` })
}

async function setUp(page: Page) {
  await page.addStyleTag({
    content: '.tsqd-parent-container { display: none !important; }',
  })
  // Load the lazy canvas chunk now: the dev server compiles it on first use.
  await page.evaluate(
    () => import('/src/components/dashboard/ProjectCanvasView.tsx')
  )
}

test.describe('Desktop: Retry after a lost first answer', () => {
  test.use({ responseOverrides: overrides })

  test.beforeEach(async ({ mockPage }) => setUp(mockPage))

  test('project canvas: Retry loads the project', async ({ mockPage }) => {
    await loseFirstAnswer(mockPage, PROJECT_LOAD)
    await mockPage.getByText('Acme Project').first().click()

    const state = mockPage.getByTestId('loading-state')
    await expect(state).toHaveAttribute('data-phase', 'loading', {
      timeout: 15_000,
    })
    await shot(mockPage, 'project-loading')
    await expect(state).toHaveAttribute('data-phase', 'slow', {
      timeout: 15_000,
    })
    await shot(mockPage, 'project-loading-slow')

    await retry(mockPage)
    await expect(state).toHaveCount(0, { timeout: 15_000 })
    await expect(
      mockPage.getByRole('button', { name: 'Open acme-worktree' })
    ).toBeVisible()
    await shot(mockPage, 'project-after-retry')
  })

  test('session modal: Retry loads the session list', async ({ mockPage }) => {
    await mockPage.getByText('Acme Project').first().click()
    const row = mockPage.getByRole('button', { name: 'Open acme-empty' })
    await expect(row).toBeVisible({ timeout: 15_000 })
    // The modal opens over the canvas: close it first if it opened itself.
    const modal = mockPage.getByTestId('session-chat-modal-swipe')
    if (await modal.isVisible()) {
      await mockPage.getByRole('button', { name: 'Close', exact: true }).click()
    }
    await expect(modal).toHaveCount(0)

    await loseFirstAnswer(mockPage, ['get_sessions'], {
      only: { includeMessageCounts: false, worktreeId: emptyWorktree.id },
      answer: {
        worktree_id: emptyWorktree.id,
        sessions: [emptySession],
        active_session_id: emptySession.id,
        version: 2,
      },
    })
    await row.click()

    const state = await retry(mockPage)
    await expect(state).toHaveCount(0, { timeout: 15_000 })
    await expect(
      mockPage.locator(`[data-session-id="${emptySession.id}"]`)
    ).toBeVisible()
  })

  test('chat window: Retry loads the session', async ({ mockPage }) => {
    await loseFirstAnswer(mockPage, ['get_session'])
    await mockPage.getByText('Acme Project').first().click()
    await expect(mockPage.getByTestId('session-chat-modal-swipe')).toBeVisible({
      timeout: 15_000,
    })

    const state = await retry(mockPage)
    await expect(state).toHaveCount(0, { timeout: 15_000 })
  })
})

test.describe('Phone: Retry after a lost first answer', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    responseOverrides: overrides,
  })

  test.beforeEach(async ({ mockPage }) => {
    await setUp(mockPage)
    await mockPage.getByRole('tab', { name: 'History' }).click()
    await expect(
      mockPage.getByTestId('mobile-history-sessions').getByRole('button')
    ).toHaveCount(1)
  })

  async function openFromHistory(page: Page) {
    await page.getByRole('tab', { name: 'History' }).click()
    await page
      .getByTestId('mobile-history-sessions')
      .getByRole('button', { name: /Acme Session/ })
      .click()
  }

  test('session from History: Retry opens it', async ({ mockPage }) => {
    await loseFirstAnswer(mockPage, PROJECT_LOAD)
    await openFromHistory(mockPage)

    const state = mockPage.getByTestId('loading-state')
    await expect(state).toHaveAttribute('data-phase', 'loading', {
      timeout: 15_000,
    })
    await shot(mockPage, 'session-loading')
    await expect(state).toHaveAttribute('data-phase', 'slow', {
      timeout: 15_000,
    })
    await shot(mockPage, 'session-loading-slow')

    await retry(mockPage)
    await expect(mockPage.getByTestId('session-chat-modal-swipe')).toBeVisible({
      timeout: 15_000,
    })
    await expect(state).toHaveCount(0)
    await shot(mockPage, 'session-after-retry')
  })

  test('failed session from History: Retry leaves the error and opens it', async ({
    mockPage,
  }) => {
    await loseFirstAnswer(mockPage, PROJECT_LOAD, { fail: true })
    await openFromHistory(mockPage)

    const state = await retry(mockPage, 'error')
    await expect(mockPage.getByTestId('session-chat-modal-swipe')).toBeVisible({
      timeout: 15_000,
    })
    await expect(state).toHaveCount(0)
  })

  test('project from Home: Retry loads the project', async ({ mockPage }) => {
    await loseFirstAnswer(mockPage, PROJECT_LOAD)
    await mockPage.getByRole('tab', { name: 'Home' }).click()
    await mockPage.getByTestId('mobile-home-segment-projects').click()
    await mockPage
      .getByTestId('mobile-home-projects')
      .getByRole('button', { name: 'Acme Project' })
      .click()

    const state = await retry(mockPage)
    await expect(state).toHaveCount(0, { timeout: 15_000 })
    await expect(
      mockPage.getByTestId(`worktree-expand-${worktree.id}`)
    ).toBeVisible()
  })

  test('session messages: Retry loads them', async ({ mockPage }) => {
    await loseFirstAnswer(mockPage, ['get_session'])
    await openFromHistory(mockPage)
    await expect(mockPage.getByTestId('session-chat-modal-swipe')).toBeVisible({
      timeout: 15_000,
    })
    const state = await retry(mockPage)
    await expect(state).toHaveCount(0, { timeout: 15_000 })
  })
})
