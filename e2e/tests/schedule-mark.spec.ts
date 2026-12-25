import type { Locator, Page } from '@playwright/test'
import {
  test,
  expect,
  activateWorktree,
  ensureSidebarOpen,
  openSidebarTab,
  sidebar,
} from '../fixtures/tauri-mock'
import {
  createProject,
  createSession,
  createWorktree,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * The schedule mark on session rows (#124): next to the status in every state,
 * not when the status already says "Scheduled". Set SCHEDULE_SHOT_DIR to save
 * screenshots. Sample data only.
 */

const now = Math.floor(Date.now() / 1000)
const wakeup = {
  fire_at_unix: now + 7500,
  scheduled_at_unix: now - 60,
  delay_seconds: 7560,
  prompt: 'Run the checks',
  reason: '',
  tool_call_id: '',
}
const plan = { waiting_for_input: true, waiting_for_input_type: 'plan' }

const project = createProject({ name: 'Acme' })
const row = (name: string, order: number, fields: Record<string, unknown>) =>
  Object.assign(createSession({ name, order }), {
    last_message_at: now - 600 * (order + 1),
    last_run_status: 'completed',
    ...fields,
  })
const waiting = row(
  'Nightly report with a name that is too long for a narrow row in the list',
  0,
  { ...plan, scheduled_wakeup: wakeup }
)
const review = row('Weekly summary', 1, {
  is_reviewing: true,
  scheduled_wakeup: wakeup,
})
const idle = row('Check the build', 2, { scheduled_wakeup: wakeup })
// Same data as a session whose schedules are all paused.
const plain = row('Checkout plan', 3, plan)
const sessions = [waiting, review, idle, plain]

const worktree = createWorktree(project.id, {
  name: 'reports',
  path: '/tmp/e2e-schedule-mark/.worktrees/reports',
  sessions,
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
        sessions,
      },
    ],
  },
  load_preferences: {
    ...mockPreferences,
    zoom_level: 100,
    mobile_zoom_level: 100,
  },
  load_ui_state: {
    ...mockUIState,
    active_project_id: null,
    starred_sessions: sessions.map(session => ({
      project_id: project.id,
      worktree_id: worktree.id,
      session_id: session.id,
    })),
  },
}

async function shot(page: Page, name: string) {
  const dir = process.env.SCHEDULE_SHOT_DIR
  if (!dir) return
  await page.waitForTimeout(500)
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  const prefix = process.env.SCHEDULE_SHOT_PREFIX ?? 'schedule-mark'
  await page.screenshot({ path: `${dir}/${prefix}-${name}-${stamp}.png` })
}

/** The marks in a list, and that a mark does not change the row height. */
async function expectMarks(list: Locator) {
  const rowOf = (name: string) =>
    list.getByRole('button').filter({ hasText: name }).first()
  const mark = (name: string) => rowOf(name).getByTestId('schedule-glyph')
  for (const name of ['Nightly report', 'Weekly summary']) {
    await expect(mark(name)).toBeInViewport({ ratio: 1 })
    await expect(mark(name)).toHaveAccessibleName(
      /^Scheduled · next in 2h \(.*\d\d:\d\d\)$/
    )
  }
  for (const name of ['Check the build', 'Checkout plan']) {
    await expect(rowOf(name)).toBeVisible()
    await expect(mark(name)).toHaveCount(0)
  }
  const height = async (name: string) =>
    (await rowOf(name).boundingBox())?.height
  expect(await height('Nightly report')).toBe(await height('Checkout plan'))
}

test.beforeEach(async ({ mockPage }) => {
  await mockPage.addStyleTag({
    content: '.tsqd-parent-container { display: none !important; }',
  })
})

test.describe('desktop', () => {
  test.use({
    viewport: { width: 1280, height: 860 },
    responseOverrides: {
      ...overrides,
      load_ui_state: {
        ...overrides.load_ui_state,
        active_project_id: project.id,
        expanded_project_ids: [project.id],
      },
    },
  })

  test('sidebar, canvas and tabs mark a scheduled session', async ({
    mockPage: page,
  }) => {
    const canvas = page.getByTestId('home-recent-sessions')
    await expect(canvas).toBeVisible()
    await shot(page, 'canvas')
    await expectMarks(canvas)

    await ensureSidebarOpen(page)
    for (const tab of ['recent', 'starred'] as const) {
      await openSidebarTab(page, tab)
      await expect(sidebar(page).getByText('Weekly summary')).toBeVisible()
      await shot(page, `sidebar-${tab}`)
      await expectMarks(sidebar(page))
    }

    await openSidebarTab(page, 'projects')
    await activateWorktree(page, 'reports')
    await expect(sidebar(page).getByText('Checkout plan').first()).toBeVisible()
    await shot(page, 'sidebar-projects')
    await expectMarks(sidebar(page))
    await expect(
      page
        .locator(`[data-session-id="${waiting.id}"]`)
        .getByTestId('schedule-glyph')
    ).toBeVisible()
  })
})

test.describe('phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    responseOverrides: overrides,
  })

  test('History and the project view mark a scheduled session', async ({
    mockPage: page,
  }) => {
    await page.getByRole('tab', { name: 'History' }).click()
    const history = page.getByTestId('mobile-history-sessions')
    await expect(history).toBeVisible()
    await shot(page, 'phone-history')
    await expectMarks(history)

    await page.getByRole('tab', { name: 'Home' }).click()
    await page.getByTestId('mobile-home-segment-projects').click()
    await page
      .getByTestId('mobile-home-projects')
      .getByRole('button', { name: 'Acme' })
      .click()
    const layer = page.getByTestId('mobile-worktree-view')
    await expect(layer).toBeVisible()
    await shot(page, 'phone-project')
    await expectMarks(layer)
  })
})
