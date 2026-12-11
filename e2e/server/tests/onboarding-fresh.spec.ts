import { expect, test, type Page } from '@playwright/test'
import { installStub, type Instance } from '../../local/launcher'
import { readServerEnv } from '../env'

/**
 * Load the UI as a desktop connection window for `server`: the window the
 * desktop app opens when it connects to a remote server.
 *
 * The `__TAURI_INTERNALS__` shim makes `isNativeApp()` true. `?connection=`
 * and the `remote-` window label pin the window to the connection, so every
 * core command goes over the real WebSocket. The shim answers only the
 * desktop shell: the saved connection list, and null for window, dock, tray.
 */
async function openAsDesktopRemote(page: Page, server: Instance) {
  const connection = {
    id: 'fresh',
    name: 'Fresh server',
    url: server.url,
    token: server.token,
  }
  await page.addInitScript(connection => {
    const w = window as any
    let callback = 0
    w.__TAURI_INTERNALS__ = {
      invoke: async (command: string) =>
        command === 'get_remote_connection_secrets' ? [connection] : null,
      transformCallback: () => ++callback,
      unregisterCallback: () => {},
      convertFileSrc: (path: string) => path,
      metadata: {
        currentWindow: { label: `remote-${connection.id}` },
        currentWebview: {
          label: `remote-${connection.id}`,
          windowLabel: `remote-${connection.id}`,
        },
      },
    }
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
  }, connection)
  await page.goto(`${server.url}/?connection=${connection.id}`)
}

// A desktop app that connects to a fresh server (no AI CLI) must walk the
// user through setup. The install/auth answers come from the real server.
test('a fresh server opens the setup wizard in the desktop app', async ({
  page,
}) => {
  const { fresh } = readServerEnv()
  await openAsDesktopRemote(page, fresh)

  const wizard = page.getByRole('dialog')
  await expect(
    wizard.getByRole('heading', { name: 'Welcome to Splitkick' })
  ).toBeVisible()
  await wizard.getByText('Claude CLI', { exact: true }).click()
  await wizard.getByRole('button', { name: 'Continue' }).click()

  await expect(
    wizard.getByRole('heading', { name: 'Setup Claude CLI' })
  ).toBeVisible()
  // The server found no Claude CLI, neither managed nor on its PATH.
  await expect(wizard.getByText(/No system Claude CLI detected/)).toBeVisible()
  await expect(wizard.getByText('Install with Splitkick')).toBeVisible()
})

test('once the server has a ready AI CLI, the wizard stays closed', async ({
  page,
}) => {
  const { fresh } = readServerEnv()
  // The stub passes the install and auth checks.
  installStub(fresh)
  await openAsDesktopRemote(page, fresh)

  await expect(
    page.getByRole('button', { name: /Add Your First Project/ })
  ).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
