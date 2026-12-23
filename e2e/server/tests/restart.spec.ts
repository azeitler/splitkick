import { expect, test } from '@playwright/test'
import { api, createSession } from '../../local/helpers'
import { startInstance } from '../../local/launcher'
import { goToSession, openApp, uniqueName } from '../../local/tests/ui'
import { readServerEnv, stopAndWait, writeServerEnv } from '../env'

// A server restart (update, reboot) keeps projects, worktrees and sessions.
test('projects and sessions survive a server restart', async ({ page }) => {
  const env = readServerEnv()
  const { ready, acme } = env
  const name = uniqueName('Restart')
  const sessionId = await createSession(ready, acme, name)
  // Returns when the run has ended.
  await api(ready, 'send_chat_message', {
    sessionId,
    worktreeId: acme.worktreeId,
    worktreePath: acme.worktreePath,
    message: 'STUB:say before the restart',
  })

  await stopAndWait(ready.pid)
  await startInstance(ready, [])
  // Teardown stops the instance by this pid.
  writeServerEnv(env)

  const worktrees = await api<{ id: string }[]>(ready, 'list_worktrees', {
    projectId: acme.projectId,
  })
  expect(worktrees.map(w => w.id)).toContain(acme.worktreeId)

  await openApp(page, ready)
  await goToSession(page, name)
  await expect(
    page.locator('p', { hasText: /^before the restart$/ }).first()
  ).toBeVisible()
})
