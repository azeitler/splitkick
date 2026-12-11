import { defineConfig } from '@playwright/test'
import { join } from 'node:path'

// Server suite: the web UI served by the `splitkick-server` binary, with a
// real backend and the stub Claude CLI. See docs/developer/e2e-local.md.
function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

// Workers import this config again: keep the first values. The launcher and
// helpers of e2e/local read both.
process.env.E2E_SERVER_BINARY ??= 'src-server/target/debug/splitkick-server'
process.env.E2E_LOCAL_RUN_DIR ??= join(
  import.meta.dirname,
  '../../tmp/e2e-server',
  stamp()
)
const runDir = process.env.E2E_LOCAL_RUN_DIR

export default defineConfig({
  testDir: './tests',
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  // The specs share two server instances; restart.spec restarts one.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 20_000 },
  outputDir: join(runDir, 'results'),
  reporter: [
    [process.env.CI ? 'github' : 'list'],
    ['html', { outputFolder: join(runDir, 'report'), open: 'never' }],
  ],
  use: {
    browserName: 'chromium',
    viewport: { width: 1440, height: 900 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
})
