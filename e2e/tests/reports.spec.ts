import type { Page } from '@playwright/test'
import { test, expect, asDesktopApp } from '../fixtures/tauri-mock'
import {
  createProject,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * Reports tab (#176): the vertical nav counts all reports, the panel
 * groups them by project, and a report opens in the main area with its
 * versions. Sample data only.
 */

const project = createProject({
  name: 'Acme Web',
  path: '/tmp/e2e-reports/acme',
  order: 0,
})
const now = Date.now()
const versions = [
  {
    version: 1,
    files: [{ name: 'report.md', size: 20, sha256: 'a' }],
    change: 'First draft',
    session_id: 'session-1',
    created_at: now - 86_400_000,
  },
  {
    version: 2,
    files: [{ name: 'report.md', size: 40, sha256: 'b' }],
    change: 'Added the numbers',
    session_id: 'session-1',
    created_at: now - 60_000,
  },
]
const audit = {
  id: 'report-1',
  title: 'Weekly audit',
  kind: 'markdown',
  project_id: project.id,
  source_sessions: ['session-1'],
  tags: ['weekly'],
  note: 'What changed this week',
  created_at: now - 86_400_000,
  updated_at: now - 60_000,
  unread: true,
  dir: '/tmp/e2e-reports/data/reports/report-1',
  versions_dir: '/tmp/e2e-reports/data/reports/report-1/versions',
  versions,
}
const loose = {
  ...audit,
  id: 'report-2',
  title: 'Dashboard link',
  kind: 'url',
  project_id: undefined,
  unread: false,
  versions: [
    {
      version: 1,
      files: [],
      url: 'https://example.com/dashboard',
      created_at: now - 3_600_000,
    },
  ],
}

test.use({
  viewport: { width: 1280, height: 720 },
  responseOverrides: {
    list_projects: [project],
    list_reports: [audit, loose],
    get_report: {
      ...audit,
      unread: false,
      sources: [
        {
          session_id: 'session-1',
          name: null,
          worktree_id: null,
          project_id: null,
          alive: false,
        },
      ],
    },
    mark_report_read: { ...audit, unread: false },
    read_file_content: '# Weekly audit\n\nAll checks passed.',
    load_preferences: {
      ...mockPreferences,
      zoom_level: 100,
      has_seen_feature_tour: true,
    },
    load_ui_state: {
      ...mockUIState,
      active_project_id: null,
      left_sidebar_visible: true,
      left_sidebar_size: 250,
    },
  },
})

const shotDir = process.env.REPORTS_SCREENSHOT_DIR
const shotStamp = process.env.REPORTS_SCREENSHOT_STAMP ?? 'shot'
async function shot(page: Page, name: string) {
  if (shotDir) {
    await page.screenshot({ path: `${shotDir}/${name}-${shotStamp}.png` })
  }
}

test('the Reports tab lists, groups and opens a report', async ({
  mockPage,
}) => {
  await asDesktopApp(mockPage)
  const tab = mockPage.getByTestId('vertical-nav-reports').first()
  await expect(tab).toBeVisible()
  await expect(mockPage.getByTestId('vertical-nav-count-reports')).toHaveText(
    '2'
  )

  await tab.click()
  const section = mockPage.getByTestId('sidebar-reports-section')
  await expect(section).toBeVisible()
  const group = section.getByTestId(`sidebar-reports-group-${project.id}`)
  await expect(group).toContainText('Acme Web')
  const row = group.getByTestId('sidebar-report-row-report-1')
  await expect(row).toContainText('Weekly audit')
  await expect(row.getByTestId('sidebar-report-unread')).toBeVisible()
  await expect(section.getByTestId('sidebar-reports-group-none')).toContainText(
    'Dashboard link'
  )
  await shot(mockPage, 'reports-tab')

  // One flat list by name: no headers, "Dashboard link" first.
  const view = section.getByTestId('sidebar-reports-view')
  const rows = section.getByTestId(/^sidebar-report-row-/)
  await expect(rows.first()).toContainText('Weekly audit')
  await view.click()
  await mockPage.getByRole('menuitemradio', { name: 'None' }).click()
  await mockPage.getByRole('menuitemradio', { name: 'Name' }).click()
  await expect(view).toHaveText('All reports · Name')
  await expect(rows.first()).toContainText('Dashboard link')
  await mockPage.getByRole('menuitemradio', { name: 'Project' }).click()
  await mockPage.keyboard.press('Escape')
  await expect(mockPage.getByRole('menu')).toHaveCount(0)

  await row.click()
  const detail = mockPage.getByTestId('report-detail')
  await expect(
    detail.getByRole('heading', { name: 'Weekly audit' })
  ).toBeVisible()
  await expect(detail.getByTestId('report-content')).toHaveAttribute(
    'data-version',
    '2'
  )
  await expect(detail.getByText('All checks passed.')).toBeVisible()
  await expect(detail.getByTestId('report-source-deleted')).toBeVisible()
  await shot(mockPage, 'report-detail')

  await detail.getByTestId('report-versions-trigger').click()
  await mockPage.getByTestId('report-version-1').click()
  await expect(detail.getByTestId('report-content')).toHaveAttribute(
    'data-version',
    '1'
  )

  await detail.getByTestId('report-compare').click()
  await expect(mockPage.getByRole('dialog')).toBeVisible()
})
