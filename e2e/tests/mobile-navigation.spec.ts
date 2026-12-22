import { test, expect } from '../fixtures/tauri-mock'
import {
  mockPreferences,
  createProject,
  createSession,
  createWorktree,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * The phone layout: four tabs at the root, a project as a modal over them, a
 * session pushed on top. The only e2e run at a phone viewport — every other
 * spec runs at the desktop default.
 */

const project = createProject({ name: 'Phone Project' })
// The lists sort by activity, so the sessions need fixed, different times.
const recent = createSession({
  name: 'Opened recently',
  created_at: 1_700_000_900,
  last_opened_at: 1_700_000_900,
})
const earlier = createSession({
  name: 'Opened earlier',
  order: 1,
  created_at: 1_700_000_100,
  last_opened_at: 1_700_000_100,
})
const starred = createSession({ name: 'Starred work', order: 2 })
const worktree = createWorktree(project.id, {
  name: 'fuzzy-tiger',
  sessions: [recent, earlier, starred],
})

const phoneOverrides = {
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
        sessions: [recent, earlier, starred],
      },
    ],
  },
  // Start at the tab root, with one star.
  load_ui_state: {
    ...mockUIState,
    active_project_id: null,
    starred_sessions: [
      {
        project_id: project.id,
        worktree_id: worktree.id,
        session_id: starred.id,
      },
    ],
  },
}

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  responseOverrides: phoneOverrides,
})

/** The project card on the Home tab's Projects list. */
async function projectCard(page: import('@playwright/test').Page) {
  await page.getByTestId('mobile-home-segment-projects').click()
  return page
    .getByTestId('mobile-home-projects')
    .getByRole('button', { name: 'Phone Project' })
}

test.describe('Phone navigation', () => {
  test.beforeEach(async ({ mockPage }) => {
    // The dev build's TanStack Query devtools logo floats in the bottom-right
    // corner, on top of the search button. It does not exist in production.
    await mockPage.addStyleTag({
      content: '.tsqd-parent-container { display: none !important; }',
    })
  })

  test('lands on Home with the tab bar and search button', async ({
    mockPage,
  }) => {
    const tabs = mockPage.getByRole('tablist', { name: 'Sections' })
    await expect(tabs).toBeVisible()
    await expect(tabs.getByRole('tab')).toHaveText([
      'Home',
      'Starred',
      'History',
      'Usage',
    ])
    await expect(mockPage.getByRole('button', { name: 'Search' })).toBeVisible()

    // Continue comes first and offers the most recently opened session.
    await expect(mockPage.getByTestId('mobile-home-continue')).toContainText(
      'Opened recently'
    )
    await expect(await projectCard(mockPage)).toBeVisible()
  })

  test('has no project drawer', async ({ mockPage }) => {
    await expect(mockPage.getByTestId('mobile-tab-bar')).toBeVisible()
    await expect(mockPage.getByTestId('projects-sidebar')).toHaveCount(0)
  })

  test('switches between Starred and History', async ({ mockPage }) => {
    await mockPage.getByRole('tab', { name: 'Starred' }).click()
    await expect(mockPage.getByTestId('mobile-starred-sessions')).toContainText(
      'Starred work'
    )

    await mockPage.getByRole('tab', { name: 'History' }).click()
    const history = mockPage.getByTestId('mobile-history-sessions')
    const rows = history.getByRole('button')
    // Every session by activity, also one that was never opened: the starred
    // session was made last and never opened.
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('Starred work')
    await expect(rows.nth(1)).toContainText('Opened recently')
    await expect(rows.nth(2)).toContainText('Opened earlier')
  })

  test('opens a project as a modal and closes it back to the tab', async ({
    mockPage,
  }) => {
    await (await projectCard(mockPage)).click()

    const layer = mockPage.getByTestId('mobile-project-layer')
    await expect(layer).toHaveAttribute('data-entry', 'modal')
    await expect(
      layer.getByRole('heading', { name: 'Phone Project', level: 2 })
    ).toBeVisible()

    await layer.getByRole('button', { name: 'Close project' }).click()

    await expect(layer).toHaveCount(0)
    await expect(mockPage.getByTestId('mobile-tab-home')).toBeVisible()
  })

  test('switches a project between its worktrees and recent sessions', async ({
    mockPage,
  }) => {
    await (await projectCard(mockPage)).click()
    const layer = mockPage.getByTestId('mobile-project-layer')

    // Worktrees first, without the recent sessions stacked above them.
    await expect(
      layer.getByRole('tab', { name: 'Worktrees', selected: true })
    ).toBeVisible()
    await expect(layer.getByText('fuzzy-tiger').first()).toBeVisible()
    await expect(layer.getByTestId('home-recent-sessions')).toHaveCount(0)

    if (process.env.SIDEBAR_SCREENSHOT_DIR) {
      await mockPage.screenshot({
        path: `${process.env.SIDEBAR_SCREENSHOT_DIR}/phone-project-worktrees.png`,
      })
    }

    await layer.getByRole('tab', { name: 'Recent' }).click()

    const recent = layer.getByTestId('home-recent-sessions')
    await expect(recent).toContainText('Opened recently')
    await expect(recent).toContainText('fuzzy-tiger')
    await expect(
      layer.getByRole('tablist', { name: 'Worktree filters' })
    ).toHaveCount(0)

    if (process.env.SIDEBAR_SCREENSHOT_DIR) {
      await mockPage.screenshot({
        path: `${process.env.SIDEBAR_SCREENSHOT_DIR}/phone-project-recent.png`,
      })
    }
  })

  test('shows the sessions of the active worktree and opens the one tapped', async ({
    mockPage,
  }) => {
    await (await projectCard(mockPage)).click()
    const layer = mockPage.getByTestId('mobile-project-layer')

    // The one worktree is the active one; its sessions show without a tap.
    await expect(layer.getByTestId('mobile-worktree-header')).toContainText(
      'fuzzy-tiger'
    )
    const list = layer.getByTestId(`worktree-sessions-${worktree.id}`)
    await expect(list.getByRole('button')).toHaveCount(3)
    // A phone touch target (min-h-11), not a desktop tree row. In rem: the
    // harness zoom scales the root font size.
    const rowRem = await list
      .getByRole('button')
      .first()
      .evaluate(
        el =>
          el.getBoundingClientRect().height /
          parseFloat(getComputedStyle(document.documentElement).fontSize)
      )
    expect(rowRem).toBeGreaterThanOrEqual(2.75)

    if (process.env.SIDEBAR_SCREENSHOT_DIR) {
      await mockPage.screenshot({
        path: `${process.env.SIDEBAR_SCREENSHOT_DIR}/phone-worktree-sessions.png`,
      })
    }

    await list.getByRole('button', { name: /Opened earlier/ }).click()

    await expect(mockPage.getByTestId('session-chat-modal-swipe')).toBeVisible()
    await expect(
      mockPage.locator(`[data-session-id="${earlier.id}"]`)
    ).toHaveAttribute('aria-current', 'true')
  })

  test('pushes a session from History and goes back to History', async ({
    mockPage,
  }) => {
    await mockPage.getByRole('tab', { name: 'History' }).click()
    await mockPage
      .getByTestId('mobile-history-sessions')
      .getByRole('button')
      .first()
      .click()

    // The session opens over the tab, not over a project the user never saw.
    await expect(mockPage.getByTestId('mobile-project-layer')).toHaveAttribute(
      'data-entry',
      'push'
    )
    await expect(mockPage.getByTestId('session-chat-modal-swipe')).toBeVisible()

    await mockPage.getByTestId('session-modal-back').click()

    await expect(mockPage.getByTestId('mobile-project-layer')).toHaveCount(0)
    await expect(mockPage.getByTestId('mobile-tab-history')).toBeVisible()
  })

  test('has no title bar', async ({ mockPage }) => {
    await expect(mockPage.getByTestId('mobile-tab-home')).toBeVisible()
    await expect(mockPage.getByTestId('titlebar-mobile')).toHaveCount(0)
  })

  test('the tab bar sits low, inside the home-indicator inset', async ({
    mockPage,
  }) => {
    // Chromium reports no safe area, so the fallback applies: 0.5rem. In rem,
    // not px: the harness runs at a zoom that scales the root font size.
    const bar = mockPage.getByTestId('mobile-tab-bar')
    const inRem = await bar.evaluate(
      el =>
        parseFloat(getComputedStyle(el).paddingBottom) /
        parseFloat(getComputedStyle(document.documentElement).fontSize)
    )
    expect(inRem).toBe(0.5)
  })

  test('the Usage tab shows plan usage only', async ({ mockPage }) => {
    await mockPage.getByRole('tab', { name: /^Usage/ }).click()
    await expect(mockPage.getByTestId('mobile-usage-pane')).toBeVisible()
    await expect(
      mockPage.getByTestId('mobile-settings-pane-general')
    ).toHaveCount(0)
  })

  test('Settings opens from Home top right, and a pane opens over it', async ({
    mockPage,
  }) => {
    await mockPage.getByTestId('mobile-home-settings').click()
    const page = mockPage.getByTestId('mobile-settings-page')
    await expect(page).toBeVisible()

    await mockPage.getByTestId('mobile-settings-pane-appearance').click()
    // The dialog is a portal, so it must land above the page, not under it.
    const dialog = mockPage.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const box = await dialog.boundingBox()
    const topmost = await mockPage.evaluate(
      ([x, y]) => !!document.elementFromPoint(x, y)?.closest('[role="dialog"]'),
      [box!.x + box!.width / 2, box!.y + box!.height / 2]
    )
    expect(topmost).toBe(true)
  })

  test('opens the command palette from the search button', async ({
    mockPage,
  }) => {
    await mockPage.getByRole('button', { name: 'Search' }).click()

    await expect(mockPage.getByRole('dialog')).toBeVisible()
  })
})

// The composer swaps to its phone controls by container width, and the mock
// harness runs at 50% zoom, which makes the composer twice as wide in rem.
test.describe('Phone session menu at true size', () => {
  test.use({
    responseOverrides: {
      ...phoneOverrides,
      // The gear menu's session items need the worktree (for its project).
      get_worktree: worktree,
      get_ports: [],
      load_preferences: {
        ...mockPreferences,
        zoom_level: 100,
        mobile_zoom_level: 100,
      },
    },
  })

  test.beforeEach(async ({ mockPage }) => {
    await mockPage.addStyleTag({
      content: '.tsqd-parent-container { display: none !important; }',
    })
  })

  test('stars and pins the open session from the gear menu', async ({
    mockPage,
  }) => {
    await (await projectCard(mockPage)).click()
    const layer = mockPage.getByTestId('mobile-project-layer')
    await layer
      .getByTestId(`worktree-sessions-${worktree.id}`)
      .getByRole('button', { name: /Opened earlier/ })
      .click()
    await expect(mockPage.getByTestId('session-chat-modal-swipe')).toBeVisible()

    const gear = mockPage.getByRole('button', { name: /settings/i }).last()
    await gear.click()
    await mockPage.getByRole('menuitem', { name: 'Star' }).click()
    await expect(mockPage.getByRole('menu')).toHaveCount(0)

    await gear.click()
    await expect(
      mockPage.getByRole('menuitem', { name: 'Unstar' })
    ).toBeVisible()
    await expect(
      mockPage.getByRole('menuitem', { name: 'Pin to Project' })
    ).toBeVisible()

    if (process.env.SIDEBAR_SCREENSHOT_DIR) {
      await mockPage.screenshot({
        path: `${process.env.SIDEBAR_SCREENSHOT_DIR}/phone-session-star-pin.png`,
      })
    }
  })
})

// History and Continue list the sessions you opened, by activity: viewing a
// session must not move it to the top.
test.describe('Phone recents follow activity', () => {
  const busy = createSession({
    name: 'Busy work',
    last_message_at: 1_700_000_800,
    last_opened_at: 1_700_000_100,
  })
  const quiet = createSession({
    name: 'Quiet work',
    order: 1,
    last_message_at: 1_700_000_050,
    last_opened_at: 1_700_000_900,
  })
  const tree = createWorktree(project.id, {
    name: 'calm-otter',
    sessions: [busy, quiet],
  })

  test.use({
    responseOverrides: {
      ...phoneOverrides,
      list_worktrees: [tree],
      get_worktree: tree,
      list_all_sessions: {
        entries: [
          {
            project_id: project.id,
            project_name: project.name,
            worktree_id: tree.id,
            worktree_name: tree.name,
            worktree_path: tree.path,
            sessions: [busy, quiet],
          },
        ],
      },
    },
  })

  test.beforeEach(async ({ mockPage }) => {
    await mockPage.addStyleTag({
      content: '.tsqd-parent-container { display: none !important; }',
    })
  })

  test('viewing a session does not move it in History or Continue', async ({
    mockPage,
  }) => {
    const continueRow = mockPage.getByTestId('mobile-home-continue')
    await expect(continueRow).toContainText('Busy work')

    await mockPage.getByRole('tab', { name: 'History' }).click()
    const rows = mockPage
      .getByTestId('mobile-history-sessions')
      .getByRole('button')
    await expect(rows).toHaveText([/Busy work/, /Quiet work/])

    // View the quiet session and come back.
    await rows.filter({ hasText: 'Quiet work' }).click()
    await expect(mockPage.getByTestId('session-chat-modal-swipe')).toBeVisible()
    await mockPage.getByTestId('session-modal-back').click()

    await expect(mockPage.getByTestId('mobile-tab-history')).toBeVisible()
    await expect(rows).toHaveText([/Busy work/, /Quiet work/])

    await mockPage.getByRole('tab', { name: 'Home' }).click()
    await expect(continueRow).toContainText('Busy work')
  })
})
