/** Shared state of the server suite: written by global setup. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RUN_DIR, type Fixture } from '../local/helpers'
import type { Instance } from '../local/launcher'

const FILE = join(RUN_DIR, 'server-env.json')

export interface ServerEnv {
  /** Server with the stub Claude CLI and a seeded project. */
  ready: Instance
  /** Fresh server: no AI CLI, no project. */
  fresh: Instance
  acme: Fixture
}

export function readServerEnv(): ServerEnv {
  return JSON.parse(readFileSync(FILE, 'utf8')) as ServerEnv
}

export function writeServerEnv(env: ServerEnv): void {
  mkdirSync(RUN_DIR, { recursive: true })
  writeFileSync(FILE, JSON.stringify(env, null, 2))
}

/** PATH for the fresh server: system tools only, so an AI CLI installed on
 *  this machine does not count as installed on the server. */
export const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

/** Stop the process and wait until it is gone. */
export async function stopAndWait(
  pid: number,
  signal: NodeJS.Signals = 'SIGTERM',
  seconds = 10
): Promise<void> {
  process.kill(pid, signal)
  for (let i = 0; i < seconds * 10; i++) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    await new Promise(done => setTimeout(done, 100))
  }
  throw new Error(`server ${pid} did not stop in ${seconds} s`)
}
