import { expect, test } from '@playwright/test'
import { openApp } from '../../local/tests/ui'
import { readServerEnv } from '../env'

// The web UI comes from the server binary itself (embedded or next to it),
// not from a Vite dev server.
test('the server serves a web UI that boots and connects', async ({ page }) => {
  const { ready } = readServerEnv()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))

  const auth = await (
    await fetch(`${ready.url}/api/auth?token=${ready.token}`)
  ).json()
  expect(auth.ok).toBe(true)
  expect(auth.webBuildId, 'the served UI has a build id').toBeTruthy()

  await openApp(page, ready)
  await expect(page.getByText('acme').first()).toBeVisible()
  expect(errors).toEqual([])
})

test('a wrong token shows an error, not a blank page', async ({ page }) => {
  const { ready } = readServerEnv()
  await page.goto(`${ready.url}/?token=wrong`)
  const error = page.getByText(/Invalid access token/)
  await expect(error).toBeVisible()

  // A later connect (here a page wake, on a slow machine a chunk that loads
  // late) has no token any more. The message must stay (#179).
  const secondCheck = page.waitForResponse(/\/api\/auth$/)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await (await secondCheck).finished()
  await expect(page.getByText(/No access token provided/)).toHaveCount(0)
  await expect(error).toBeVisible()
})
