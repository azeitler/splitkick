import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures/tauri-mock'
import {
  createProject,
  createSession,
  createWorktree,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * A phone has no right-click, so the session menu (fork, move, rename,
 * label, pin, archive) opens from the "…" button in the session header.
 */

const project = createProject({ name: 'Phone Project' })
const session = createSession({
  name: 'Session A',
  last_opened_at: 1_700_000_900,
})
const worktree = createWorktree(project.id, {
  name: 'worktree-a',
  sessions: [session],
})

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  responseOverrides: {
    list_projects: [project],
    list_worktrees: [worktree],
    get_worktree: worktree,
    get_ports: [],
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
    // Real size, so the touch target checks measure real pixels.
    load_preferences: {
      ...mockPreferences,
      zoom_level: 100,
      mobile_zoom_level: 100,
    },
  },
})

async function shot(page: Page, name: string) {
  const dir = process.env.SESSION_ACTIONS_SHOT_DIR
  if (!dir) return
  const stamp = process.env.SESSION_ACTIONS_SHOT_STAMP ?? `${Date.now()}`
  await page.screenshot({ path: `${dir}/${name}-${stamp}.png` })
}

test.describe('Phone: session actions menu', () => {
  test('the header "…" button opens the session menu and forks the session', async ({
    mockPage,
  }) => {
    await mockPage.addStyleTag({
      content: '.tsqd-parent-container { display: none !important; }',
    })
    // The fork creates a sibling session in the mocked store, like the
    // backend, and the cross-project list reads the same store. Answers are
    // copies, as from the real transport: the store array changes in place.
    await mockPage.evaluate(worktreeId => {
      const handlers = (window as any).__JEAN_E2E_MOCK__.invokeHandlers
      const getSessions = handlers.get_sessions
      handlers.get_sessions = (args: unknown) =>
        structuredClone(getSessions(args))
      const listAll = handlers.list_all_sessions
      handlers.list_all_sessions = () => {
        const all = listAll()
        all.entries[0].sessions = handlers.get_sessions({ worktreeId }).sessions
        return all
      }
      handlers.fork_session_in_place = (args: { worktreeId: string }) =>
        handlers.create_session({
          worktreeId: args.worktreeId,
          name: 'Session A (fork)',
        })
    }, worktree.id)

    await mockPage.getByRole('tab', { name: 'History' }).click()
    await mockPage
      .getByTestId('mobile-history-sessions')
      .getByRole('button', { name: /Session A/ })
      .click()
    await expect(mockPage.getByTestId('session-chat-modal-swipe')).toBeVisible({
      timeout: 15_000,
    })
    await shot(mockPage, 'mobile-session-header')

    const button = mockPage.getByRole('button', { name: 'Session actions' })
    await expect(button).toBeVisible()
    // A phone touch target: at least 44 × 44 px.
    const box = await button.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(44)
    expect(box?.height).toBeGreaterThanOrEqual(44)

    await button.tap()
    const menu = mockPage.locator('[data-slot="context-menu-content"]')
    await expect(menu).toBeVisible()
    for (const name of ['Rename', 'Fork', 'Move to', 'Archive Session']) {
      await expect(
        menu.getByRole('menuitem', { name: new RegExp(`^${name}`) })
      ).toBeVisible()
    }
    // Rows fit a finger (poll: the menu opens with a short zoom).
    const rename = menu.getByRole('menuitem', { name: 'Rename' })
    await expect
      .poll(async () => (await rename.boundingBox())?.height ?? 0)
      .toBeGreaterThanOrEqual(44)
    await shot(mockPage, 'mobile-session-menu')

    await menu.getByRole('menuitem', { name: 'Fork' }).tap()
    await menu.getByRole('menuitem', { name: 'Same Worktree' }).tap()

    await expect(
      mockPage
        .locator('[data-session-id][aria-current="true"]')
        .filter({ hasText: 'Session A (fork)' })
    ).toBeVisible()
    await expect(menu).toHaveCount(0)
    await shot(mockPage, 'mobile-session-forked')
  })
})
