import { createRepo, seedProject } from '../local/helpers'
import { freePort, prepareInstance, startInstance } from '../local/launcher'
import { SYSTEM_PATH, writeServerEnv } from './env'

/** Start `ready` (stub CLI, seeded project) and `fresh` (no AI CLI). */
export default async function globalSetup(): Promise<void> {
  const ready = prepareInstance('ready', await freePort())
  const fresh = prepareInstance('fresh', await freePort(), { stub: false })
  await startInstance(ready, [])
  await startInstance(fresh, [], { path: SYSTEM_PATH })
  const acme = await seedProject(ready, createRepo(ready, 'acme'), 'feature')
  writeServerEnv({ ready, fresh, acme })
}
