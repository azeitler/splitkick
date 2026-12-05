import { test, expect } from '../fixtures/tauri-mock'
import {
  createProject,
  createSession,
  createWorktree,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * The search on a phone (the Search button of the tab bar).
 *
 * A phone has no Tab key to switch to "Search messages", so the first tab
 * must find text that only the messages hold. Before, Quick said "No results
 * found." and the tab's pill said 0, although the tab had matches.
 */

const projects = ['Acme Web', 'Billing API'].map((name, order) =>
  createProject({ name, order })
)
const worktrees = projects.map((project, i) =>
  createWorktree(project.id, {
    name: `branch-${i}`,
    path: `/tmp/e2e-mobile-search/p${i}`,
    sessions: [1, 2, 3].map(k =>
      createSession({ name: `${project.name} task ${k}`, order: k })
    ),
  })
)
const hitSession = worktrees[1].sessions[1]
const SNIPPET = 'the invoice export fails for long customer names'

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  responseOverrides: {
    list_projects: projects,
    list_worktrees: worktrees,
    list_all_sessions: {
      entries: projects.map((project, i) => ({
        project_id: project.id,
        project_name: project.name,
        worktree_id: worktrees[i].id,
        worktree_name: worktrees[i].name,
        worktree_path: worktrees[i].path,
        sessions: worktrees[i].sessions,
      })),
    },
    load_preferences: { ...mockPreferences, zoom_level: 100 },
    load_ui_state: { ...mockUIState, active_project_id: null },
  },
})

test.beforeEach(async ({ mockPage }) => {
  // The backend scans message content; it knows nothing about names.
  await mockPage.evaluate(
    ({ hit, snippet }) => {
      const mock = (window as any).__JEAN_E2E_MOCK__
      mock.invokeHandlers.search_session_messages = (args: {
        query: string
      }) => ({
        truncated: false,
        hits: snippet.includes(args.query.toLowerCase()) ? [hit] : [],
      })
    },
    {
      snippet: SNIPPET,
      hit: {
        session_id: hitSession.id,
        session_name: hitSession.name,
        project_id: projects[1].id,
        project_name: projects[1].name,
        worktree_id: worktrees[1].id,
        worktree_name: worktrees[1].name,
        worktree_path: worktrees[1].path,
        snippet: SNIPPET,
        match_count: 2,
        updated_at: Math.floor(Date.now() / 1000) - 600,
      },
    }
  )
  // The query devtools button of the dev build lies over the tab bar.
  await mockPage.addStyleTag({
    content: '.tsqd-parent-container { display: none !important; }',
  })
  await mockPage.getByTestId('mobile-search-button').tap()
  await expect(mockPage.locator('[cmdk-input]')).toBeFocused()
})

const shot = async (page: import('@playwright/test').Page, name: string) => {
  const dir = process.env.MOBILE_SEARCH_SHOT_DIR
  if (dir) {
    await page.screenshot({
      path: `${dir}/${name}-${process.env.MOBILE_SEARCH_SHOT_STAMP}.png`,
    })
  }
}

test('finds a session by name and opens it', async ({ mockPage: page }) => {
  await page.locator('[cmdk-input]').fill('Billing API task 3')
  const row = page
    .locator('[cmdk-item]')
    .filter({ hasText: 'Billing API task 3' })
    .first()
  await row.tap()

  await expect(page.locator('[cmdk-input]')).toHaveCount(0)
  await expect(page.getByTestId('session-chat-modal-swipe')).toBeVisible()
  await expect(
    page.locator(`[data-session-id="${worktrees[1].sessions[2].id}"]`)
  ).toHaveAttribute('aria-current', 'true')
})

test('the first tab finds text that only a message holds', async ({
  mockPage: page,
}) => {
  await page.locator('[cmdk-input]').fill('invoice')

  // No name matches "invoice"; the message match shows without a tab switch.
  const group = page.getByTestId('palette-quick-messages')
  await expect(group).toBeVisible()
  await expect(group.locator('[cmdk-item]')).toHaveCount(1)
  await expect(group).toContainText(hitSession.name)
  await expect(group).toContainText(SNIPPET)
  await expect(page.getByText('No results found.')).toHaveCount(0)
  // The tab's count is the real one.
  await expect(page.getByTestId('palette-pill-search')).toHaveText('1')
  await shot(page, 'mobile-search-message-match')

  await group.locator('[cmdk-item]').tap()
  await expect(page.getByTestId('session-chat-modal-swipe')).toBeVisible()
  await expect(
    page.locator(`[data-session-id="${hitSession.id}"]`)
  ).toHaveAttribute('aria-current', 'true')
})

test('name matches come first, message matches below them', async ({
  mockPage: page,
}) => {
  // "customer" is in the message; "task" is in six session names.
  await page.locator('[cmdk-input]').fill('task')
  await expect(page.locator('[cmdk-item]')).toHaveCount(6)
  await expect(page.getByTestId('palette-quick-messages')).toHaveCount(0)

  await page.locator('[cmdk-input]').fill('export')
  await expect(page.getByTestId('palette-quick-messages')).toBeVisible()
})

test('says so when neither names nor messages match', async ({
  mockPage: page,
}) => {
  await page.locator('[cmdk-input]').fill('zzzzqq')

  await expect(page.getByText('No results found.')).toBeVisible()
  await expect(page.getByTestId('palette-pill-search')).toHaveText('0')
  await expect(page.getByTestId('palette-quick-messages')).toHaveCount(0)
})

test('the dialog and its rows stay inside the screen', async ({
  mockPage: page,
}) => {
  await page.locator('[cmdk-input]').fill('invoice')
  await expect(page.getByTestId('palette-quick-messages')).toBeVisible()

  const dialog = (await page.getByRole('dialog').boundingBox())!
  expect(dialog.x).toBeGreaterThanOrEqual(0)
  expect(dialog.x + dialog.width).toBeLessThanOrEqual(390)
  // Long snippets are cut, not scrolled sideways.
  const list = page.locator('[cmdk-list]')
  expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})
