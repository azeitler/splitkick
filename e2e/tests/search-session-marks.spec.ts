import {
  createProject,
  createSession,
  createWorktree,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'
import { test, expect } from '../fixtures/tauri-mock'

/** Search results mark agent, starred and pinned sessions like the sidebar. */

const project = createProject({ name: 'Acme Web' })
const marked = createSession({ name: 'Invoice export', order: 1 })
const plain = createSession({ name: 'Invoice layout', order: 2 })
const worktree = createWorktree(project.id, {
  name: 'fuzzy-tiger',
  path: '/tmp/e2e-search-marks/fuzzy-tiger',
  sessions: [marked, plain],
})

const hit = (session: typeof marked) => ({
  session_id: session.id,
  session_name: session.name,
  project_id: project.id,
  project_name: project.name,
  worktree_id: worktree.id,
  worktree_name: worktree.name,
  worktree_path: worktree.path,
  snippet: 'the invoice totals are wrong',
  match_count: 1,
  updated_at: Math.floor(Date.now() / 1000) - 600,
})

test.use({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 2,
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
          sessions: [marked, plain],
        },
      ],
    },
    search_session_messages: {
      truncated: false,
      hits: [hit(marked), hit(plain)],
    },
    list_agents: [
      {
        id: 'agent-1',
        name: 'Release Manager',
        scope: 'global',
        projectId: null,
        projectName: null,
        roleId: null,
        worktreeId: worktree.id,
        worktreePath: worktree.path,
        sessionId: marked.id,
        sessionName: marked.name,
        pastSessionIds: [],
        createdAt: 1_700_000_000,
      },
    ],
    load_preferences: { ...mockPreferences, zoom_level: 100 },
    load_ui_state: {
      ...mockUIState,
      active_project_id: null,
      starred_sessions: [
        {
          project_id: project.id,
          worktree_id: worktree.id,
          session_id: marked.id,
        },
      ],
      project_canvas_settings: {
        [project.id]: {
          pinned_sessions: [
            { session_id: marked.id, worktree_id: worktree.id },
          ],
        },
      },
    },
  },
})

const shotDir = process.env.SEARCH_MARKS_SCREENSHOT_DIR
const shotStamp = process.env.SEARCH_MARKS_SCREENSHOT_STAMP ?? 'shot'

for (const tab of ['Quick', 'Sessions', 'Search messages']) {
  test(`${tab}: agent, star and pin are on the session's row`, async ({
    mockPage,
  }) => {
    await expect(mockPage.getByText('Acme Web').first()).toBeVisible()
    await mockPage.keyboard.press('ControlOrMeta+k')
    const dialog = mockPage.getByRole('dialog')
    await dialog.getByRole('button', { name: tab }).click()
    await dialog.locator('[cmdk-input]').fill('invoice')

    const rows = dialog.locator('[cmdk-item]')
    const markedRow = rows.filter({ hasText: marked.name }).first()
    await expect(markedRow.getByTestId('agent-name-badge')).toBeVisible()
    await expect(markedRow.getByTestId('starred-glyph')).toBeVisible()
    await expect(markedRow.getByTestId('pinned-glyph')).toBeVisible()
    // Small marks, not the 20px that the dialog gives the other row icons.
    for (const icon of [
      markedRow.getByTestId('agent-name-badge').locator('svg'),
      markedRow.getByTestId('starred-glyph'),
      markedRow.getByTestId('pinned-glyph'),
    ]) {
      await expect(icon).toHaveCSS('width', '12px')
      await expect(icon).toHaveCSS('height', '12px')
    }

    const plainRow = rows.filter({ hasText: plain.name }).first()
    await expect(plainRow).toBeVisible()
    await expect(plainRow.getByTestId('agent-name-badge')).toHaveCount(0)
    await expect(plainRow.getByTestId('starred-glyph')).toHaveCount(0)
    await expect(plainRow.getByTestId('pinned-glyph')).toHaveCount(0)

    if (shotDir) {
      const name = tab.toLowerCase().replace(' ', '-')
      await dialog.screenshot({
        path: `${shotDir}/search-marks-${name}-${shotStamp}.png`,
      })
    }
  })
}
