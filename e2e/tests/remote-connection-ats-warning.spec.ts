import { test, expect, asDesktopApp } from '../fixtures/tauri-mock'
import type { Page } from '@playwright/test'

// Server connections → Add remote → Existing URL in the macOS desktop app.
// macOS App Transport Security blocks plain HTTP to full domain names, so the
// form warns before save (issue #166). Set CAPTURE_DIR (and optionally
// CAPTURE_STAMP) to save a screenshot of the warning.

test.use({
  deviceScaleFactor: 2,
  viewport: { width: 1280, height: 900 },
})

const WARNING = /macOS blocks unencrypted HTTP to domain names/

/** Report a Mac client: the app reads the platform once, at load. */
async function asMacClient(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })
  })
}

async function openExistingUrlForm(page: Page) {
  await expect(page.getByText('Test Project')).toBeVisible({ timeout: 5000 })
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('open-remote-connections'))
  )
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Add remote' }).click()
  const tab = dialog.getByRole('tab', { name: /Existing URL/ })
  if (await tab.isVisible().catch(() => false)) await tab.click()
  await expect(dialog.getByLabel('Web Access URL')).toBeVisible()
  return dialog
}

test('warns about plain HTTP to a domain name in the macOS app', async ({
  mockPage,
}) => {
  await asMacClient(mockPage)
  await asDesktopApp(mockPage)
  const dialog = await openExistingUrlForm(mockPage)
  const url = dialog.getByLabel('Web Access URL')

  await url.fill('http://box.tail1234.ts.net:3460')
  await expect(dialog.getByText(WARNING)).toBeVisible()
  await expect(dialog.getByText('tailscale serve --bg 3460')).toBeVisible()
  await expect(
    dialog.getByRole('button', { name: 'Save & Connect' })
  ).toBeEnabled()

  const dir = process.env.CAPTURE_DIR
  if (dir) {
    const stamp = process.env.CAPTURE_STAMP ?? String(Date.now())
    await dialog.screenshot({ path: `${dir}/remote-ats-warning-${stamp}.png` })
  }

  for (const ok of [
    'https://box.tail1234.ts.net',
    'http://100.64.1.2:3460',
    'http://box:3460',
    'http://box.local:3460',
  ]) {
    await url.fill(ok)
    await expect(dialog.getByText(WARNING)).toHaveCount(0)
  }
})

// Web access, Windows and Linux: see the component tests.
