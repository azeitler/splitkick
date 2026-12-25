import {
  appendFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { api, createSession, git, mcp, waitForIdle } from '../../local/helpers'
import { startInstance, type Instance } from '../../local/launcher'
import { uniqueName } from '../../local/tests/ui'
import { readServerEnv, stopAndWait, writeServerEnv } from '../env'

// Issue #183: a restart between "the run is saved" and "the CLI runs". The
// checkpoint before the CLI start runs a git filter that waits while GATE
// exists, so a test decides how long a send stays in that window.
const env = readServerEnv()
const { ready, acme } = env
const GATE = join(ready.root, 'hold-cli-start')
const SLOW_FILE = join(acme.worktreePath, 'gate.slow')
const TARGET = {
  worktreeId: acme.worktreeId,
  worktreePath: acme.worktreePath,
}

interface Metadata {
  runs: { run_id: string; status: string; pid?: number; user_message: string }[]
  queued_messages?: { message: string }[]
}

function metadata(sessionId: string): Metadata {
  return JSON.parse(
    readFileSync(
      join(ready.data, 'sessions/data', sessionId, 'metadata.json'),
      'utf8'
    )
  ) as Metadata
}

function runs(sessionId: string): Metadata['runs'] {
  try {
    return metadata(sessionId).runs
  } catch {
    return []
  }
}

function answer(instance: Instance, sessionId: string, index = 0): string {
  const run = metadata(sessionId).runs[index]
  return readFileSync(
    join(instance.data, 'sessions/data', sessionId, `${run?.run_id}.jsonl`),
    'utf8'
  )
}

/** Send through MCP, so no client holds a request open, and wait until the
 *  run is saved while its CLI cannot start. */
async function sendIntoTheWindow(name: string, text: string): Promise<string> {
  const sessionId = await createSession(ready, acme, uniqueName(name))
  writeFileSync(GATE, '')
  await mcp(ready, sessionId, 'send_chat_message', {
    sessionId,
    message: `STUB:say ${text}`,
  })
  await expect.poll(() => runs(sessionId).length).toBe(1)
  expect(runs(sessionId)[0]?.pid).toBeUndefined()
  return sessionId
}

async function start() {
  await startInstance(ready, [])
  writeServerEnv(env)
}

test.beforeAll(() => {
  const common = join(ready.repos, 'acme')
  git(
    common,
    'config',
    'filter.slow.clean',
    `while [ -e '${GATE}' ]; do sleep 0.1; done; cat`
  )
  appendFileSync(join(common, '.git/info/attributes'), '*.slow filter=slow\n')
  writeFileSync(SLOW_FILE, 'x\n')
})

// A failed test can leave the server stopped.
test.beforeEach(async () => {
  if (!(await fetch(ready.url).catch(() => null))) await start()
})
test.afterEach(() => rmSync(GATE, { force: true }))
test.afterAll(() => rmSync(SLOW_FILE, { force: true }))

test('a restart waits until the CLI of a sent message has started', async () => {
  const sessionId = await sendIntoTheWindow('Window', 'the answer')

  const stopped = stopAndWait(ready.pid)
  await new Promise(done => setTimeout(done, 1500))
  rmSync(GATE)
  await stopped
  await start()
  await api(ready, 'check_resumable_sessions')
  await expect
    .poll(() => runs(sessionId).map(run => run.status))
    .toEqual(['completed'])
  // The first process did the work: it is known, and nothing was sent twice.
  expect(runs(sessionId)[0]?.pid).toBeGreaterThan(0)
  expect(answer(ready, sessionId)).toContain('the answer')
})

test('a message that arrives while the server waits is not lost', async () => {
  const other = await createSession(ready, acme, uniqueName('Late'))
  await sendIntoTheWindow('Holds the restart', 'the answer')

  const stopped = stopAndWait(ready.pid)
  await new Promise(done => setTimeout(done, 500))
  // Refused with a clear text, or queued.
  await expect(
    api(ready, 'send_chat_message', {
      ...TARGET,
      sessionId: other,
      message: 'STUB:say too late',
    })
  ).rejects.toThrow('is about to restart')
  const late = await mcp(ready, other, 'send_chat_message', {
    sessionId: other,
    message: 'STUB:say after the restart',
  })
  expect(JSON.stringify(late)).toContain('queued')
  expect(runs(other)).toHaveLength(0)

  rmSync(GATE)
  await stopped
  await start()
  // No client asked for it: the server itself starts the queue again.
  await waitForIdle(ready, other, 1)
  expect(runs(other).map(run => run.status)).toEqual(['completed'])
  expect(answer(ready, other)).toContain('after the restart')
  expect(metadata(other).queued_messages ?? []).toHaveLength(0)
})

test('a message whose CLI never started is sent once after the start', async () => {
  const sessionId = await sendIntoTheWindow('Never started', 'sent again')
  const [lost] = runs(sessionId)

  await stopAndWait(ready.pid, 'SIGKILL')
  rmSync(GATE)
  await start()

  await waitForIdle(ready, sessionId, 1)
  // Several clients that look for old runs must not send it again.
  await api(ready, 'check_resumable_sessions')
  await api(ready, 'check_resumable_sessions')
  await new Promise(done => setTimeout(done, 1500))
  const { runs: all, queued_messages } = metadata(sessionId)
  expect(all.map(run => [run.status, run.user_message])).toEqual([
    ['completed', 'STUB:say sent again'],
  ])
  expect(all[0]?.run_id).not.toBe(lost?.run_id)
  expect(queued_messages ?? []).toHaveLength(0)
  expect(answer(ready, sessionId)).toContain('sent again')
  // Nothing of the first try stays behind.
  for (const suffix of ['jsonl', 'input.jsonl']) {
    expect(
      existsSync(
        join(
          ready.data,
          'sessions/data',
          sessionId,
          `${lost?.run_id}.${suffix}`
        )
      )
    ).toBe(false)
  }
})

test('a send that hangs does not block the restart for ever', async () => {
  const sessionId = await sendIntoTheWindow('Hanging', 'late answer')
  // The gate stays: the send cannot go on before the server has ended. systemd
  // gives the server 20 s.
  await stopAndWait(ready.pid, 'SIGTERM', 20)
  expect(runs(sessionId)[0]?.pid).toBeUndefined()
  rmSync(GATE)
  await start()
  await waitForIdle(ready, sessionId, 1)
  expect(runs(sessionId).map(run => run.status)).toEqual(['completed'])
  expect(answer(ready, sessionId)).toContain('late answer')
})
