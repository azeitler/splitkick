import {
  test,
  expect,
  ensureSidebarOpen,
  openSidebarTab,
} from '../fixtures/tauri-mock'
import {
  createProject,
  createSession,
  createWorktree,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * The Recent tab's state switch: Open (the default) hides done sessions,
 * Needs me keeps the ones that wait for the user, and "Show" goes back to
 * All. Sample data only.
 */

const now = Date.now() / 1000
const at = (minutesAgo: number) => ({
  created_at: now - minutesAgo * 60,
  updated_at: now - minutesAgo * 60,
})

const project = createProject({ name: 'Acme Web', path: '/tmp/e2e-recent' })
const worktree = createWorktree(project.id, {
  name: 'main',
  path: '/tmp/e2e-recent/main',
  sessions: [
    createSession({ name: 'Fix flaky e2e tests', ...at(2) }),
    createSession({
      name: 'Mobile session links',
      status_override: 'review',
      ...at(10),
    }),
    createSession({
      name: 'Release notes',
      status_override: 'completed',
      ...at(20),
    }),
    createSession({ name: 'Server dialog look', ...at(30) }),
    createSession({
      name: 'Old spike',
      last_run_status: 'cancelled',
      ...at(40),
    }),
  ],
})

test.use({
  viewport: { width: 1280, height: 720 },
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
          sessions: worktree.sessions,
        },
      ],
    },
    load_preferences: { ...mockPreferences, zoom_level: 100 },
    load_ui_state: { ...mockUIState, active_project_id: null },
  },
})

const shotDir = process.env.SIDEBAR_SCREENSHOT_DIR
const shotStamp = process.env.SIDEBAR_SCREENSHOT_STAMP ?? 'shot'

test.describe('Sidebar Recent state filter', () => {
  test('Open hides done sessions; Needs me and Show switch the list', async ({
    mockPage,
  }) => {
    const page = mockPage
    await ensureSidebarOpen(page)
    await openSidebarTab(page, 'recent')

    const list = page.getByTestId('sidebar-recent-sessions')
    const panel = page.locator('#sidebar-panel-recent')
    await expect(page.getByTestId('session-state-filter-open')).toHaveAttribute(
      'data-state',
      'on'
    )
    await expect(list.getByText('Fix flaky e2e tests')).toBeVisible()
    await expect(list.getByText('Release notes')).toHaveCount(0)
    await expect(list.getByText('Old spike')).toHaveCount(0)
    await expect(page.getByTestId('session-state-filter-hidden')).toHaveText(
      '2 done sessions hidden · Show'
    )
    if (shotDir) {
      await panel.screenshot({
        path: `${shotDir}/recent-filter-open-${shotStamp}.png`,
      })
    }

    await page.getByTestId('session-state-filter-needs_me').click()
    await expect(list.getByText('Mobile session links')).toBeVisible()
    await expect(list.getByText('Fix flaky e2e tests')).toHaveCount(0)
    if (shotDir) {
      // Let the segment's shadow fade out before the capture.
      await page.waitForTimeout(300)
      await panel.screenshot({
        path: `${shotDir}/recent-filter-needs-me-${shotStamp}.png`,
      })
    }

    await page
      .getByTestId('session-state-filter-hidden')
      .getByRole('button', { name: 'Show' })
      .click()
    await expect(page.getByTestId('session-state-filter-all')).toHaveAttribute(
      'data-state',
      'on'
    )
    await expect(list.getByText('Release notes')).toBeVisible()
    await expect(list.getByText('Old spike')).toBeVisible()
  })
})
