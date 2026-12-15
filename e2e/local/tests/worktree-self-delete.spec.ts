import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import {
  api,
  createRepo,
  createSession,
  mcp,
  readEnv,
  seedProject,
  type Fixture,
} from '../helpers'
import { uniqueName } from './ui'

// An agent deletes its own worktree through MCP `delete_worktree` while a
// message waits in its queue. The delete cancels the agent's run, and the end
// of a run sends the next queued message. That message must not start a run
// in the deleted worktree: it did, and the run wrote the session's metadata
// again after the delete had removed it.

interface WorktreeInfo {
  id: string
}

let fixture: Fixture

/** Send through MCP as `source`; the status of the tool's JSON result. */
async function send(source: string, sessionId: string, message: string) {
  const result = await mcp<{ content: { text: string }[] }>(
    readEnv().b,
    source,
    'send_chat_message',
    { sessionId, message }
  )
  return (JSON.parse(result.content[0]!.text) as { status: string }).status
}

test.beforeAll(async () => {
  const { b } = readEnv()
  const repo = createRepo(b, uniqueName('selfdelete').replace(' ', '-'))
  fixture = await seedProject(b, repo, 'sd-seed')
})

test('a queued message does not run after its worktree is deleted', async () => {
  const { b } = readEnv()
  const sessionId = await createSession(b, fixture, uniqueName('Self delete'))

  // The run waits, so the second message goes into the queue; then the
  // agent deletes the worktree its own session lives in.
  const first = await send(
    sessionId,
    sessionId,
    [
      'STUB:sleep 2500',
      `STUB:mcp delete_worktree ${JSON.stringify({ worktreeId: fixture.worktreeId })}`,
      'STUB:sleep 5000',
    ].join('\n')
  )
  expect(first).toBe('started')
  expect(await send('e2e', sessionId, 'E2E-QUEUED-AFTER-DELETE')).toBe('queued')

  await expect
    .poll(
      async () => {
        const list = await api<WorktreeInfo[]>(b, 'list_worktrees', {
          projectId: fixture.projectId,
        })
        return list.some(w => w.id === fixture.worktreeId)
      },
      { timeout: 20_000 }
    )
    .toBe(false)

  // The delete finishes in the background: folder gone, session data gone.
  const sessionDir = join(b.data, 'sessions/data', sessionId)
  await expect
    .poll(() => existsSync(fixture.worktreePath) || existsSync(sessionDir), {
      timeout: 20_000,
    })
    .toBe(false)

  // A run started by the queued message would write the session data again.
  await new Promise(done => setTimeout(done, 4000))
  expect(existsSync(sessionDir)).toBe(false)
})
