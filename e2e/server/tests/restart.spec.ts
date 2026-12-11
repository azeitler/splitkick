import { expect, test } from '@playwright/test'
import { api, createSession } from '../../local/helpers'
import { startInstance } from '../../local/launcher'
import { goToSession, openApp, uniqueName } from '../../local/tests/ui'
import { readServerEnv, writeServerEnv } from '../env'

/** Stop the process and wait until it is gone. */
async function stopAndWait(pid: number): Promise<void> {
  process.kill(pid, 'SIGTERM')
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    await new Promise(done => setTimeout(done, 100))
  }
  throw new Error(`server ${pid} did not stop in 10 s`)
}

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
