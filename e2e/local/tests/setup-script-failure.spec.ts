import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import {
  api,
  createRepo,
  createSession,
  git,
  mcp,
  readEnv,
  seedProject,
  type Fixture,
} from '../helpers'
import type { Instance } from '../launcher'
import { goToSession, openApp, runCommand, shot, uniqueName } from './ui'

// A window on a remote instance creates a worktree whose jean.json setup
// script fails. "Setup script failed" may only show for a worktree that
// still exists, and "Debug in new Session" must never end in a raw
// "Worktree not found".

interface WorktreeInfo {
  id: string
  name: string
  path: string
  status?: string
  session_type?: string
  setup_success?: boolean | null
}

let fixture: Fixture
let marker: string

test.beforeAll(async () => {
  const { b } = readEnv()
  const repo = createRepo(b, uniqueName('setupfail').replace(' ', '-'))
  fixture = await seedProject(b, repo, 'sf-seed')
  // Committed after the seed worktree: only new worktrees run it. The sleep
  // leaves time to delete the worktree while the script runs.
  writeFileSync(
    join(repo, 'jean.json'),
    JSON.stringify({
      scripts: { setup: 'sleep 4; echo setup-broke; exit 1' },
    })
  )
  git(repo, 'add', 'jean.json')
  git(repo, 'commit', '-q', '-m', 'Add failing setup script')
  marker = uniqueName('Setup fail marker')
  await createSession(b, fixture, marker)
})

async function openOnB(page: Page): Promise<void> {
  const { a, b } = readEnv()
  await openApp(page, a, [
    { id: 'b', name: 'Instance B', url: b.url, token: b.token },
  ])
  await runCommand(page, 'Instance B')
  await expect(page.getByLabel('Remote instance Instance B')).toBeVisible()
  await goToSession(page, marker)
}

function listWorktrees(b: Instance): Promise<WorktreeInfo[]> {
  return api<WorktreeInfo[]>(b, 'list_worktrees', {
    projectId: fixture.projectId,
  })
}

/** Create a worktree the way the "New worktree" key binding (mod+N) does. */
async function createInUi(page: Page, b: Instance): Promise<WorktreeInfo> {
  const before = await listWorktrees(b)
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('create-new-worktree'))
  )
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  let created: WorktreeInfo | undefined
  await expect(async () => {
    created = (await listWorktrees(b)).find(
      w => !before.some(old => old.id === w.id)
    )
    expect(created).toBeDefined()
  }).toPass({ timeout: 30_000 })
  return created as WorktreeInfo
}

function setupFailedToast(page: Page) {
  return page.getByText('Setup script failed', { exact: true })
}

async function sessionNames(
  b: Instance,
  worktree: WorktreeInfo
): Promise<string[]> {
  const result = await api<{ sessions: { name: string }[] }>(
    b,
    'get_sessions',
    { worktreeId: worktree.id, worktreePath: worktree.path }
  )
  return result.sessions.map(s => s.name)
}

test('a failed setup script keeps the worktree and debugs in it', async ({
  page,
}) => {
  const { b } = readEnv()
  await openOnB(page)
  const created = await createInUi(page, b)

  await expect(setupFailedToast(page)).toBeVisible({ timeout: 60_000 })
  await shot(page, 'setup-script-failed-toast')
  const saved = (await listWorktrees(b)).find(w => w.id === created.id)
  expect(saved?.setup_success).toBe(false)

  await page
    .getByLabel(/^Notifications/)
    .getByRole('button', { name: 'Debug in new Session' })
    .click()
  await expect(page.getByText(/Failed to start debug session/)).toHaveCount(0)
  await expect(async () => {
    expect(await sessionNames(b, created)).toContain('Debug setup script')
  }).toPass({ timeout: 30_000 })
})

test('no "Setup script failed" toast for a worktree deleted during setup', async ({
  page,
}) => {
  const { b } = readEnv()
  await openOnB(page)
  const created = await createInUi(page, b)
  // Deleting removes the folder under the running script.
  await api(b, 'delete_worktree', { worktreeId: created.id })
  await expect(async () => {
    expect((await listWorktrees(b)).some(w => w.id === created.id)).toBe(false)
  }).toPass({ timeout: 30_000 })

  // The script ends 4 s after the start; give its event time to arrive.
  await page.waitForTimeout(8_000)
  await shot(page, 'setup-script-deleted-worktree')
  await expect(setupFailedToast(page)).toHaveCount(0)
})

test('MCP create_worktree: no toast once the worktree is deleted', async ({
  page,
}) => {
  const { b } = readEnv()
  await openOnB(page)
  const created = await mcp<{ content: { text: string }[] }>(
    b,
    'e2e-setup-fail',
    'create_worktree',
    { projectId: fixture.projectId }
  )
  const worktree = JSON.parse(created.content[0].text) as WorktreeInfo
  await mcp(b, 'e2e-setup-fail', 'delete_worktree', {
    worktreeId: worktree.id,
  })
  await page.waitForTimeout(8_000)
  await expect(setupFailedToast(page)).toHaveCount(0)
})

test('debugging a deleted worktree falls back to the base session', async ({
  page,
}) => {
  const { b } = readEnv()
  await openOnB(page)
  // A toast shown before its worktree was deleted still carries the id.
  await page.evaluate(
    ({ projectId }) =>
      window.dispatchEvent(
        new CustomEvent('debug-in-new-session', {
          detail: {
            kind: 'setup-script',
            worktreeId: '00000000-0000-4000-8000-000000000000',
            projectId,
            command: 'sleep 4; echo setup-broke; exit 1',
            output: 'setup-broke',
          },
        })
      ),
    { projectId: fixture.projectId }
  )
  await expect(page.getByText(/Failed to start debug session/)).toHaveCount(0)
  let base: WorktreeInfo | undefined
  await expect(async () => {
    base = (await listWorktrees(b)).find(w => w.session_type === 'base')
    expect(base).toBeDefined()
    expect(await sessionNames(b, base as WorktreeInfo)).toContain(
      'Debug setup script'
    )
  }).toPass({ timeout: 30_000 })
})
