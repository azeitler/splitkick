import type { Page } from '@playwright/test'
import { test, expect, activateWorktree } from '../fixtures/tauri-mock'
import {
  createProject,
  createSession,
  createWorktree,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * A `splitkick://` link in a reply opens its target on a phone too: the
 * linked session replaces the open one, in the same worktree or in another
 * project, and Back leaves it.
 */

const now = Math.floor(Date.now() / 1000)

function reply(sessionId: string, text: string) {
  return [
    {
      id: `${sessionId}-m0`,
      session_id: sessionId,
      role: 'user',
      content: 'Where is it?',
      timestamp: now - 120,
      tool_calls: [],
    },
    {
      id: `${sessionId}-m1`,
      session_id: sessionId,
      role: 'assistant',
      content: text,
      content_blocks: [{ type: 'text', text }],
      timestamp: now - 60,
      tool_calls: [],
    },
  ]
}

const project = createProject({ name: 'Phone Project' })
const other = createProject({ name: 'Other Project' })
const sibling = createSession({
  name: 'Sibling Target',
  order: 1,
  last_opened_at: now - 600,
})
const remote = createSession({
  name: 'Remote Target',
  order: 0,
  last_opened_at: now - 900,
})
const linker = createSession({
  name: 'Linker',
  order: 0,
  last_opened_at: now - 60,
})
linker.messages = reply(
  linker.id,
  `See [Sibling Target](splitkick://session/${sibling.id}) and ` +
    `[Remote Target](splitkick://session/${remote.id}). ` +
    '[Gone](splitkick://session/00000000-0000-0000-0000-000000000000).'
)
const worktree = createWorktree(project.id, {
  name: 'worktree-a',
  sessions: [linker, sibling],
})
const otherWorktree = createWorktree(other.id, {
  name: 'worktree-b',
  sessions: [remote],
})

const targets = {
  [sibling.id]: { session: sibling, project, worktree },
  [remote.id]: { session: remote, project: other, worktree: otherWorktree },
}

function entry(p: typeof project, w: typeof worktree) {
  return {
    project_id: p.id,
    project_name: p.name,
    worktree_id: w.id,
    worktree_name: w.name,
    worktree_path: w.path,
    sessions: w.sessions,
  }
}

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  responseOverrides: {
    list_projects: [project, other],
    // Seeds the mocked session store; filtered per project below.
    list_worktrees: [worktree, otherWorktree],
    get_ports: [],
    list_all_sessions: {
      entries: [entry(project, worktree), entry(other, otherWorktree)],
    },
    load_ui_state: { ...mockUIState, active_project_id: null },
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
  await mockPage.evaluate(
    ({ targets, worktrees }) => {
      const handlers = (window as any).__JEAN_E2E_MOCK__.invokeHandlers
      handlers.list_worktrees = (args: { projectId: string }) =>
        worktrees.filter(w => w.project_id === args.projectId)
      handlers.get_worktree = (args: { worktreeId: string }) =>
        worktrees.find(w => w.id === args.worktreeId)
      handlers.resolve_splitkick_link = (args: { kind: string; id: string }) => {
        const t = (targets as Record<string, any>)[args.id]
        if (!t || args.kind !== 'session') return null
        return {
          kind: 'session',
          id: t.session.id,
          name: t.session.name,
          projectId: t.project.id,
          projectName: t.project.name,
          worktreeId: t.worktree.id,
          worktreeName: t.worktree.name,
          worktreePath: t.worktree.path,
          archived: false,
          sessionId: t.session.id,
        }
      }
    },
    { targets, worktrees: [worktree, otherWorktree] }
  )
})

async function openLinker(page: Page) {
  await page.getByRole('tab', { name: 'History' }).click()
  await page
    .getByTestId('mobile-history-sessions')
    .getByRole('button', { name: /Linker/ })
    .click()
  const modal = page.getByTestId('session-chat-modal-swipe')
  await expect(modal).toBeVisible({ timeout: 15_000 })
  return modal
}

const header = (page: Page, name: string) =>
  page
    .locator('[data-session-id][aria-current="true"]')
    .filter({ hasText: name })

for (const [label, name] of [
  ['the same worktree', 'Sibling Target'],
  ['another project', 'Remote Target'],
] as const) {
  test(`Phone: a session link to ${label} opens that session`, async ({
    mockPage: page,
  }) => {
    const modal = await openLinker(page)
    const link = modal.locator('a[data-chat-link]').filter({ hasText: name })
    await expect(link).toBeVisible()
    await link.tap()

    await expect(header(page, name)).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('session-chat-modal-swipe')).toBeVisible()

    // Back leaves the linked session.
    await page.getByRole('button', { name: /^Back/ }).first().tap()
    await expect(header(page, name)).toHaveCount(0)
  })
}

test('Phone: a link to an unknown session says so on tap', async ({
  mockPage: page,
}) => {
  const modal = await openLinker(page)
  const link = modal.locator('a[data-chat-link]').filter({ hasText: 'Gone' })
  await expect(link).toContainText('not found')
  await link.tap()
  await expect(page.getByText('This session was not found here')).toBeVisible()
  await expect(header(page, 'Linker')).toBeVisible()
})

test.describe('tablet', () => {
  test.use({
    viewport: { width: 820, height: 1180 },
    responseOverrides: {
      list_projects: [project, other],
      list_worktrees: [worktree, otherWorktree],
      get_ports: [],
      list_all_sessions: {
        entries: [entry(project, worktree), entry(other, otherWorktree)],
      },
      load_ui_state: {
        ...mockUIState,
        active_project_id: project.id,
        expanded_project_ids: [project.id],
      },
      load_preferences: { ...mockPreferences, zoom_level: 100 },
    },
  })

  test('a session link to another project opens that session', async ({
    mockPage: page,
  }) => {
    await activateWorktree(page, 'worktree-a')
    const link = page
      .getByTestId('session-chat-modal-swipe')
      .locator('a[data-chat-link]')
      .filter({ hasText: 'Remote Target' })
    await expect(link).toBeVisible()
    await link.tap()
    await expect(header(page, 'Remote Target')).toBeVisible({
      timeout: 10_000,
    })
  })
})
