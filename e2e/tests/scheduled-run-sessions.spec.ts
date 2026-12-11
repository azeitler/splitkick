import type { Page } from '@playwright/test'
import {
  test,
  expect,
  asDesktopApp,
  ensureSidebarOpen,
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
 * #174: sessions a schedule created are listed apart from the regular
 * sessions, in one collapsed "Scheduled runs" group per worktree, sub-grouped
 * by schedule. The schedule editor sets how many run sessions stay.
 * Sample data only.
 */

const now = Math.floor(Date.now() / 1000)
const day = 86_400
const project = createProject({
  name: 'Acme',
  path: '/tmp/e2e-scheduled-run-sessions/acme',
})
const daily = { schedule_id: 'daily', schedule_name: 'Daily report' }
const weekly = { schedule_id: 'weekly', schedule_name: 'Weekly digest' }
const regular = [
  createSession({ name: 'Fix login timeout', created_at: now - 3 * day }),
  createSession({ name: 'Write release notes', created_at: now - 2 * day }),
]
const runs = [
  createSession({
    name: 'Daily report · today',
    created_at: now - 600,
    waiting_for_input: true,
    ...daily,
  }),
  createSession({
    name: 'Daily report · yesterday',
    created_at: now - day,
    last_run_status: 'completed',
    last_opened_at: now,
    ...daily,
  }),
  createSession({
    name: 'Daily report · 2 days ago',
    created_at: now - 2 * day,
    last_run_status: 'completed',
    last_opened_at: now,
    ...daily,
  }),
  createSession({
    name: 'Weekly digest · Monday',
    created_at: now - 4 * day,
    last_run_status: 'completed',
    last_opened_at: now,
    ...weekly,
  }),
]
const sessions = [...regular, ...runs].map((session, order) => ({
  ...session,
  order,
}))
const worktree = createWorktree(project.id, {
  name: 'main',
  path: '/tmp/e2e-scheduled-run-sessions/acme',
  sessions,
})
const schedule = {
  id: 'daily',
  origin: 'user',
  name: 'Daily report',
  enabled: true,
  target: 'new_session',
  session_id: regular[0].id,
  worktree_id: worktree.id,
  prompt: 'Write the daily report',
  reason: '',
  fire_at_unix: now + 3600 * 10,
  created_at_unix: now - 30 * day,
  recurrence: { cron: '0 9 * * *', tz: 'UTC' },
  keep_run_sessions: 10,
}

const allSessions = {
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
}

const shotDir = process.env.SCHEDULED_RUN_SESSIONS_SCREENSHOT_DIR
const shotStamp = process.env.SCHEDULED_RUN_SESSIONS_SCREENSHOT_STAMP ?? 'shot'

async function shot(page: Page, name: string) {
  if (shotDir) {
    await page.screenshot({ path: `${shotDir}/${name}-${shotStamp}.png` })
  }
}

test.describe('desktop', () => {
  test.use({
    viewport: { width: 1280, height: 800 },
    responseOverrides: {
      list_projects: [project],
      list_worktrees: [worktree],
      list_all_sessions: allSessions,
      list_schedules: [schedule],
      load_preferences: {
        ...mockPreferences,
        zoom_level: 100,
        has_seen_feature_tour: true,
      },
      load_ui_state: {
        ...mockUIState,
        active_project_id: project.id,
        expanded_project_ids: [project.id],
        expanded_worktree_ids: [worktree.id],
        left_sidebar_visible: true,
        left_sidebar_size: 280,
      },
    },
  })

  test('the sidebar lists regular sessions, then a collapsed "Scheduled runs" group', async ({
    mockPage,
  }) => {
    await ensureSidebarOpen(mockPage)
    const panel = sidebar(mockPage)
    const row = (id: string) =>
      panel.locator(`[data-sidebar-row-id="session:${id}"]`)

    await expect(row(regular[0].id)).toBeVisible()
    await expect(row(regular[1].id)).toBeVisible()
    for (const run of runs) await expect(row(run.id)).toHaveCount(0)

    const toggle = panel.getByTestId(`scheduled-runs-toggle-${worktree.id}`)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toContainText('Scheduled runs')
    await expect(toggle.getByTestId('collapsed-count-badge')).toHaveText('4')
    // A run that waits for input is not hidden by the collapsed group.
    await expect(
      toggle.getByTestId('scheduled-runs-attention')
    ).toHaveAttribute('data-attention', 'waiting')

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const groups = panel.getByTestId('scheduled-run-group')
    await expect(groups).toHaveCount(2)
    await expect(groups.nth(0)).toContainText('Daily report')
    await expect(groups.nth(0)).toContainText('3')
    await expect(groups.nth(1)).toContainText('Weekly digest')
    for (const run of runs) await expect(row(run.id)).toBeVisible()

    // Newest run first inside a schedule.
    const list = panel.getByTestId(`scheduled-runs-list-${worktree.id}`)
    const names = await list
      .locator('[data-sidebar-row-id^="session:"]')
      .allTextContents()
    expect(names[0]).toContain('Daily report · today')
    expect(names[1]).toContain('Daily report · yesterday')
    expect(names[3]).toContain('Weekly digest · Monday')
    await shot(mockPage, 'scheduled-runs-sidebar')
  })

  test('the schedule editor sets "Keep run sessions"', async ({ mockPage }) => {
    await asDesktopApp(mockPage)
    await mockPage.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mock = (window as any).__JEAN_E2E_MOCK__
      const calls: unknown[] = []
      mock.updateScheduleCalls = calls
      mock.invokeHandlers.update_schedule = (args: unknown) => {
        calls.push(args)
        return null
      }
    })
    await mockPage.getByTestId('vertical-nav-scheduled').first().click()
    await mockPage
      .getByTestId('sidebar-scheduled-section')
      .getByTestId('sidebar-schedule-row-daily')
      .click()
    await mockPage
      .getByTestId('schedule-detail')
      .getByRole('button', { name: 'Edit' })
      .click()

    const dialog = mockPage.getByRole('dialog')
    const keep = dialog.getByLabel('Keep run sessions')
    await expect(keep).toHaveValue('10')
    await expect(keep.locator('option')).toHaveText([
      'All',
      'Last 5',
      'Last 10',
      'Last 20',
      'Last 50',
    ])
    await keep.selectOption('5')
    await shot(mockPage, 'scheduled-runs-editor')

    // Only a new session per run has run sessions to keep.
    await dialog.getByLabel('Run in').selectOption('session')
    await expect(dialog.getByLabel('Keep run sessions')).toHaveCount(0)
    await dialog.getByLabel('Run in').selectOption('new_session')

    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toHaveCount(0)
    const calls = await mockPage.evaluate(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      () => (window as any).__JEAN_E2E_MOCK__.updateScheduleCalls
    )
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      scheduleId: 'daily',
      target: 'new_session',
      keepRunSessions: 5,
    })
  })
})

test.describe('phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    responseOverrides: {
      list_projects: [project],
      list_worktrees: [worktree],
      list_all_sessions: allSessions,
      list_schedules: [schedule],
      load_ui_state: { ...mockUIState, active_project_id: null },
    },
  })

  test('the worktree list groups the run sessions too', async ({
    mockPage,
  }) => {
    await mockPage.getByTestId('mobile-home-segment-projects').click()
    await mockPage
      .getByTestId('mobile-home-projects')
      .getByRole('button', { name: 'Acme' })
      .click()
    const layer = mockPage.getByTestId('mobile-project-layer')
    await layer.getByTestId(`worktree-expand-${worktree.id}`).click()

    const list = layer.getByTestId(`worktree-sessions-${worktree.id}`)
    await expect(list).toContainText('Fix login timeout')
    await expect(list).not.toContainText('Daily report · today')
    const toggle = list.getByTestId(`scheduled-runs-toggle-${worktree.id}`)
    await expect(toggle.getByTestId('collapsed-count-badge')).toHaveText('4')

    await toggle.click()
    await expect(list).toContainText('Daily report · today')
    await expect(list.getByTestId('scheduled-run-group')).toHaveCount(2)
  })
})
