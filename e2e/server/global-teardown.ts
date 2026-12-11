import { cpSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { leaks, stop } from '../local/global-teardown'
import { RUN_DIR } from '../local/helpers'
import { readServerEnv } from './env'

export default async function globalTeardown(): Promise<void> {
  if (!existsSync(join(RUN_DIR, 'server-env.json'))) return
  const { ready, fresh } = readServerEnv()
  const instances = [ready, fresh]
  for (const instance of instances) stop(instance)
  await new Promise(done => setTimeout(done, 1000))

  for (const instance of instances) {
    cpSync(instance.log, join(RUN_DIR, `server-${instance.name}.log`))
    if (process.env.E2E_KEEP !== '1') {
      rmSync(instance.root, { recursive: true, force: true })
    }
  }

  const found = leaks(instances, ['acme/feature'])
  if (found.length > 0) throw new Error(`Sealing leak:\n${found.join('\n')}`)
}
