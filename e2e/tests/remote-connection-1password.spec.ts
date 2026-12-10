import { test, expect, asDesktopApp } from '../fixtures/tauri-mock'
import type { Page } from '@playwright/test'

// Server connections → Add remote → From 1Password. A local-backend feature,
// so the client runs in desktop mode. (The web client does not mount this
// dialog on the desktop layout; the unit tests cover the local-backend gate.) Set CAPTURE_DIR (and optionally
// CAPTURE_STAMP) to save screenshots of the menu, the picker and the form.

const TOKEN = 'sample-token-0000'

test.use({
  deviceScaleFactor: 2,
  viewport: { width: 1280, height: 900 },
  responseOverrides: {
    get_onepassword_status: { installed: true },
    list_onepassword_connections: [
      { id: 'aa1', title: 'Splitkick – Mac 1', vault: 'Private' },
      { id: 'bb2', title: 'Splitkick – Mac 2', vault: 'Private' },
    ],
    read_onepassword_connection: {
      name: 'Mac 1',
      urls: [
        { label: 'Tailscale', href: 'https://box.tail1234.ts.net' },
        { label: 'Web Access', href: 'http://192.168.1.20:3456' },
      ],
      token: TOKEN,
    },
  },
})

/** Record the names of the shell (Tauri IPC) commands; never the args. */
async function recordShellCommands(page: Page) {
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any
    const original = w.__TAURI_INTERNALS__.invoke
    w.__shellCommands = [] as string[]
    w.__TAURI_INTERNALS__.invoke = (
      command: string,
      args?: { command?: string }
    ) => {
      w.__shellCommands.push(args?.command ?? command)
      return original(command, args)
    }
  })
}

const shellCommands = (page: Page) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page.evaluate(() => (window as any).__shellCommands as string[])

async function capture(page: Page, name: string) {
  const dir = process.env.CAPTURE_DIR
  if (!dir) return
  const stamp = process.env.CAPTURE_STAMP ?? String(Date.now())
  await page
    .getByRole('dialog')
    .screenshot({ path: `${dir}/${name}-${stamp}.png` })
}

test('adds a remote connection from a 1Password item', async ({ mockPage }) => {
  await asDesktopApp(mockPage)
  await expect(mockPage.getByText('Test Project')).toBeVisible({
    timeout: 5000,
  })
  await recordShellCommands(mockPage)

  await mockPage.evaluate(() =>
    window.dispatchEvent(new CustomEvent('open-remote-connections'))
  )
  const dialog = mockPage.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Add remote' }).click()

  const tab = dialog.getByRole('tab', { name: /From 1Password/ })
  await expect(tab).toBeVisible()
  await capture(mockPage, 'remote-1password-menu')

  await tab.click()
  await expect(
    dialog.getByText(/Reads the 1Password app on this computer/)
  ).toBeVisible()
  const item = dialog.getByRole('button', { name: /Splitkick – Mac 1/ })
  await expect(item).toBeVisible()
  await capture(mockPage, 'remote-1password-picker')

  await item.click()
  // Two URLs: the primary one is chosen first.
  await expect(dialog.getByRole('radio', { name: /Tailscale/ })).toBeChecked()
  await dialog.getByRole('button', { name: 'Use this URL' }).click()

  await expect(dialog.getByLabel('Name')).toHaveValue('Mac 1')
  await expect(dialog.getByLabel('Web Access URL')).toHaveValue(
    'https://box.tail1234.ts.net'
  )
  await expect(dialog.getByLabel('Access token')).toHaveValue(TOKEN)
  await expect(dialog.getByText(/Filled in from 1Password/)).toBeVisible()
  await capture(mockPage, 'remote-1password-form')

  // Nothing is saved before the user clicks Save & Connect.
  expect(await shellCommands(mockPage)).not.toContain('save_remote_connection')
  await dialog.getByRole('button', { name: 'Save & Connect' }).click()
  await expect
    .poll(() => shellCommands(mockPage), { timeout: 5000 })
    .toContain('save_remote_connection')
})
