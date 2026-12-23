import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { api, createSession, mcp, waitForIdle } from '../../local/helpers'
import { startInstance, type Instance } from '../../local/launcher'
import { uniqueName } from '../../local/tests/ui'
import { readServerEnv, stopAndWait, writeServerEnv } from '../env'

interface Run {
  run_id: string
  status: string
  cancelled: boolean
  pid?: number
  user_message: string
}

function metadata(instance: Instance, sessionId: string) {
  return JSON.parse(
    readFileSync(
      join(instance.data, 'sessions/data', sessionId, 'metadata.json'),
      'utf8'
    )
  ) as { runs: Run[]; queued_messages?: unknown[] }
}

function runLog(instance: Instance, sessionId: string, runId: string): string {
  return readFileSync(
    join(instance.data, 'sessions/data', sessionId, `${runId}.jsonl`),
    'utf8'
  )
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Start a long turn, restart the server while it runs, return its pid. */
async function restartDuringTurn(name: string, sleepMs: number) {
  const env = readServerEnv()
  const { ready, acme } = env
  const sessionId = await createSession(ready, acme, uniqueName(name))
  // Its answer is lost with the old server.
  void api(ready, 'send_chat_message', {
    sessionId,
    worktreeId: acme.worktreeId,
    worktreePath: acme.worktreePath,
    message: `STUB:sleep ${sleepMs}\nSTUB:say first turn done`,
  }).catch(() => undefined)
  await expect
    .poll(() => {
      try {
        const run = metadata(ready, sessionId).runs[0]
        return Boolean(
          run?.pid && runLog(ready, sessionId, run.run_id).includes('"init"')
        )
      } catch {
        return false
      }
    })
    .toBe(true)
  const pid = metadata(ready, sessionId).runs[0]?.pid ?? 0

  // SIGTERM would wait for the open send request, so for the end of the turn.
  await stopAndWait(ready.pid, 'SIGKILL')
  await startInstance(ready, [])
  writeServerEnv(env)
  expect(alive(pid), 'the detached turn outlives the server').toBe(true)
  return { ready, acme, sessionId, pid }
}

async function expectSecondTurnWaited(
  ready: Instance,
  sessionId: string,
  firstPid: number
) {
  // While the first process lives there is one run and one waiting message.
  await new Promise(done => setTimeout(done, 1500))
  expect(alive(firstPid)).toBe(true)
  expect(metadata(ready, sessionId).runs).toHaveLength(1)
  expect(metadata(ready, sessionId).queued_messages).toHaveLength(1)

  await waitForIdle(ready, sessionId, 2)
  const { runs, queued_messages } = metadata(ready, sessionId)
  expect(runs.map(run => [run.status, run.cancelled])).toEqual([
    ['completed', false],
    ['completed', false],
  ])
  expect(runs[1]?.user_message).toContain('second turn done')
  expect(queued_messages ?? []).toHaveLength(0)
  for (const [index, text] of ['first', 'second'].entries()) {
    expect(runLog(ready, sessionId, runs[index]?.run_id ?? '')).toContain(
      `${text} turn done`
    )
  }
}

// Issue #197: a restart must not start a second CLI process for a session
// whose detached process still runs.
test('a message after a restart waits for the turn that still runs', async () => {
  const { ready, sessionId, pid } = await restartDuringTurn('Busy', 12_000)
  // No client is connected: only the server can pick the run up again.
  await mcp(ready, sessionId, 'send_chat_message', {
    sessionId,
    message: 'STUB:say second turn done',
  })
  await expectSecondTurnWaited(ready, sessionId, pid)
})

test('a message sent between recovery and resume waits as well', async () => {
  const { ready, acme, sessionId, pid } = await restartDuringTurn(
    'Resumable',
    12_000
  )
  await api(ready, 'check_resumable_sessions')
  const target = {
    sessionId,
    worktreeId: acme.worktreeId,
    worktreePath: acme.worktreePath,
  }
  await expect(
    api(ready, 'send_chat_message', { ...target, message: 'STUB:say no' })
  ).rejects.toThrow('already has an active request')
  await api(ready, 'enqueue_message', {
    ...target,
    message: { id: 'queued-197', message: 'STUB:say second turn done' },
  })
  // The client's part of the recovery, now a no-op.
  await api(ready, 'resume_session', target)
  await expectSecondTurnWaited(ready, sessionId, pid)
})

test('a turn that survived the restart can be cancelled at once', async () => {
  const { ready, acme, sessionId, pid } = await restartDuringTurn(
    'Cancel',
    60_000
  )
  const cancelled = await api(ready, 'cancel_chat_message', {
    sessionId,
    worktreeId: acme.worktreeId,
  })
  expect(cancelled).toBe(true)
  await expect.poll(() => alive(pid), { timeout: 3000 }).toBe(false)
  expect(metadata(ready, sessionId).runs[0]?.status).toBe('cancelled')
  // The session takes a new message right away.
  await api(ready, 'send_chat_message', {
    sessionId,
    worktreeId: acme.worktreeId,
    worktreePath: acme.worktreePath,
    message: 'STUB:say after the cancel',
  })
  expect(metadata(ready, sessionId).runs[1]?.status).toBe('completed')
})

// The dead run is still saved as running. It must not swallow the message.
test('a message after a restart runs when the old turn died', async () => {
  const { ready, sessionId, pid } = await restartDuringTurn('Dead', 60_000)
  process.kill(pid, 'SIGKILL')
  await expect.poll(() => alive(pid)).toBe(false)
  await mcp(ready, sessionId, 'send_chat_message', {
    sessionId,
    message: 'STUB:say after the crash',
  })
  await waitForIdle(ready, sessionId, 2)
  expect(metadata(ready, sessionId).runs.map(run => run.status)).toEqual([
    'crashed',
    'completed',
  ])
})
