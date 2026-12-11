import type { Page } from '@playwright/test'
import { test, expect, asDesktopApp } from '../fixtures/tauri-mock'
import {
  createProject,
  createSession,
  createWorktree,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * Automations tab (#175): open an automation, Run now asks for its params,
 * and the run starts with the given values. Sample data only.
 */

const now = Math.floor(Date.now() / 1000)
const project = createProject({
  name: 'Acme Web',
  path: '/tmp/e2e-automations/acme',
})
const earlier = createSession({
  name: 'Release notes: v1.1',
  last_run_status: 'completed',
})
const worktree = createWorktree(project.id, {
  name: 'main',
  path: '/tmp/e2e-automations/acme',
  sessions: [earlier],
})

const automations = [
  {
    id: 'release-notes',
    name: 'Release notes',
    description: 'Notes for the changes since a tag',
    prompt: 'Write release notes for the changes since {{since}}.',
    params: [{ name: 'since', label: 'Since tag' }],
    template: { executionMode: 'plan' },
    target: { project_id: project.id, worktree: { kind: 'base' } },
    trigger: { kind: 'manual' },
    enabled: true,
    origin: 'user',
    created_at_unix: now - 86_400,
    updated_at_unix: now - 86_400,
    history: [
      {
        run_id: 'r-old',
        started_at_unix: now - 3600,
        trigger: 'manual',
        params: { since: 'v1.1' },
        outcome: 'queued',
        session_id: earlier.id,
        worktree_id: worktree.id,
        end: 'completed',
      },
    ],
  },
]

const shotDir = process.env.AUTOMATIONS_SCREENSHOT_DIR
const shotStamp = process.env.AUTOMATIONS_SCREENSHOT_STAMP ?? 'shot'

async function shot(page: Page, name: string) {
  if (shotDir) {
    await page.screenshot({ path: `${shotDir}/${name}-${shotStamp}.png` })
  }
}

test.use({
  viewport: { width: 1280, height: 860 },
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
          sessions: [earlier],
        },
      ],
    },
    list_automations: automations,
    load_preferences: {
      ...mockPreferences,
      zoom_level: 100,
      has_seen_feature_tour: true,
    },
    load_ui_state: {
      ...mockUIState,
      active_project_id: project.id,
      expanded_project_ids: [project.id],
      left_sidebar_visible: true,
      left_sidebar_size: 250,
    },
  },
})

test('Run now asks for the params and starts the run with them', async ({
  mockPage,
}) => {
  await asDesktopApp(mockPage)
  await mockPage.evaluate(
    ({ worktreeId, projectId }) => {
      const mock = (window as any).__JEAN_E2E_MOCK__
      const calls: unknown[] = ((window as any).__runCalls = [])
      mock.invokeHandlers.run_automation = (args: unknown) => {
        calls.push(args)
        return {
          run_id: 'r-new',
          session_id: 's-new',
          worktree_id: worktreeId,
          project_id: projectId,
        }
      }
    },
    { worktreeId: worktree.id, projectId: project.id }
  )

  await mockPage.getByTestId('vertical-nav-automations').first().click()
  const row = mockPage.getByTestId('sidebar-automation-row-release-notes')
  await expect(row).toContainText('Only on demand')
  await row.click()

  const detail = mockPage.getByTestId('automation-detail')
  await expect(
    detail.getByRole('heading', { name: 'Release notes' })
  ).toBeVisible()
  await expect(detail.getByTestId('automation-detail-prompt')).toContainText(
    '{{since}}'
  )
  const runs = detail.getByTestId('automation-run')
  await expect(runs).toHaveCount(1)
  await expect(runs.first()).toContainText('Release notes: v1.1')
  await expect(runs.first()).toContainText('since: v1.1')
  await shot(mockPage, 'automation-detail')

  await detail.getByTestId('automation-run-now').click()
  const dialog = mockPage.getByTestId('run-automation-dialog')
  await expect(dialog.getByText('Since tag')).toBeVisible()
  await expect(dialog.getByTestId('run-automation-start')).toBeDisabled()
  await dialog.getByTestId('run-param-since').fill('v1.2')
  await shot(mockPage, 'automation-run-dialog')
  await dialog.getByTestId('run-automation-start').click()

  await expect(mockPage.getByText('Release notes is running')).toBeVisible()
  await expect(dialog).toBeHidden()
  const calls = await mockPage.evaluate(() => (window as any).__runCalls)
  expect(calls).toEqual([
    { automationId: 'release-notes', params: { since: 'v1.2' } },
  ])
  await shot(mockPage, 'automation-run-started')
})
