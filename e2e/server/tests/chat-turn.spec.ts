import { expect, test } from '@playwright/test'
import { createSession, waitForIdle } from '../../local/helpers'
import { goToSession, openApp, send, uniqueName } from '../../local/tests/ui'
import { readServerEnv } from '../env'

// One chat turn through the server's WebSocket with the stub Claude CLI.
test('a chat turn runs and its history survives a reload', async ({ page }) => {
  const { ready, acme } = readServerEnv()
  const name = uniqueName('Chat')
  const sessionId = await createSession(ready, acme, name)

  await openApp(page, ready)
  await goToSession(page, name)
  expect(await send(page, 'Hello from the server suite')).toMatch(/^STUB REPLY/)
  await waitForIdle(ready, sessionId, 1)

  await page.reload()
  await goToSession(page, name)
  await expect(page.getByText('Hello from the server suite')).toBeVisible()
  await expect(page.locator('p', { hasText: /^STUB REPLY/ })).toHaveCount(1)
})
