import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures/tauri-mock'

/**
 * The desktop app's update flow, with the updater stub
 * (`e2e/stubs/tauri-plugin-updater.ts`). From 1.5.9 to 1.5.14 the only
 * Restart button sat in a toast that could not be seen, so no update was
 * applied (#135). A finished download shows a toast with Restart; the
 * sidebar's Updates button and the tray also offer the restart, so it never
 * depends on the toast alone. The window toolbar has no update button.
 */
const VERSION = '9.9.9'

interface UpdaterState {
  version: string
  calls: string[]
}

/** The mock app is Web Access; a stub Tauri IPC makes it the released
 * desktop app, so the update check runs. Calls the app sends through its
 * transport still go to the e2e mock; the ones the update flow sends are
 * recorded next to the updater's own calls. */
async function asReleasedDesktopApp(page: Page, version = VERSION) {
  await page.addInitScript(version => {
    const state = { version, calls: [] as string[] }
    ;(window as unknown as { __E2E_UPDATER__: UpdaterState }).__E2E_UPDATER__ =
      state
    let next = 1
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).__TAURI_INTERNALS__ = {
      invoke: (cmd: string) => {
        if (cmd === 'plugin:app|identifier')
          return Promise.resolve('app.splitkick.desktop')
        if (cmd === 'plugin:app|version') return Promise.resolve('1.0.0')
        return Promise.resolve(null)
      },
      transformCallback: () => next++,
      unregisterCallback: () => undefined,
      convertFileSrc: (src: string) => src,
      metadata: {
        currentWindow: { label: 'main' },
        currentWebview: { windowLabel: 'main', label: 'main' },
      },
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: () => undefined,
    }
    // Added after the fixture's script, so its handlers exist.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const handlers = (window as any).__JEAN_E2E_MOCK__.invokeHandlers
    for (const cmd of [
      'relaunch_app',
      'prepare_restart',
      'cancel_restart',
      'send_native_notification',
      'set_tray_update_ready',
    ]) {
      handlers[cmd] = (args?: Record<string, unknown>) => {
        state.calls.push(`${cmd} ${JSON.stringify(args ?? null)}`)
        return null
      }
    }
  }, version)
  await page.reload()
  await skipOnboarding(page)
}

async function skipOnboarding(page: Page) {
  const skip = page.getByRole('button', { name: /^Skip/ })
  const shown = await skip
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false)
  if (shown) await skip.click()
}

const calls = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __E2E_UPDATER__: UpdaterState }).__E2E_UPDATER__
        .calls
  )

/** The auto check runs 5 s after start and offers the update in a toast,
 * not a modal; the toolbar also shows "Update available". */
async function expectOffer(page: Page) {
  const offer = page.locator('[data-sonner-toast]', {
    hasText: `${VERSION} is available`,
  })
  await expect(offer).toBeInViewport({ timeout: 15_000 })
  await expect(
    page.getByRole('dialog', { name: 'Update Available' })
  ).toHaveCount(0)
  // The window toolbar has no update button; the sidebar has Updates.
  await expect(
    page.getByTestId('window-toolbar').getByTestId('app-update-indicator')
  ).toHaveCount(0)
  return offer
}

async function downloadToReady(page: Page) {
  const offer = await expectOffer(page)
  await offer.getByRole('button', { name: 'Update' }).click()
  // Progress shows while the package downloads.
  await expect(
    page.locator('[data-sonner-toast]', { hasText: /Downloading update/ })
  ).toBeInViewport()
  const ready = page.locator('[data-sonner-toast]', {
    hasText: `${VERSION} is ready`,
  })
  await expect(ready).toBeInViewport({ timeout: 10_000 })
  // A toast, not a modal: the work is not interrupted.
  await expect(page.getByRole('dialog', { name: 'Update Ready' })).toHaveCount(
    0
  )
  return ready
}

test.describe('App update flow (#135)', () => {
  test('check → download → ready toast → Restart installs and relaunches', async ({
    mockPage,
  }) => {
    await asReleasedDesktopApp(mockPage)
    const ready = await downloadToReady(mockPage)

    // The progress toast does not stay behind as the only "ready" signal.
    await expect(
      mockPage.locator('[data-sonner-toast]', { hasText: /Downloading/ })
    ).toHaveCount(0)

    await ready.getByRole('button', { name: 'Restart' }).click()

    await expect.poll(() => calls(mockPage)).toContain('relaunch_app null')
    const sequence = await calls(mockPage)
    expect(sequence.indexOf('install')).toBeGreaterThan(
      sequence.indexOf('download')
    )
    // Starting messages get their CLI before the install can end the app (#183).
    expect(sequence.indexOf('prepare_restart null')).toBeGreaterThan(-1)
    expect(sequence.indexOf('install')).toBeGreaterThan(
      sequence.indexOf('prepare_restart null')
    )
    expect(sequence.indexOf('relaunch_app null')).toBeGreaterThan(
      sequence.indexOf('install')
    )
    expect(sequence).toContain(
      `set_tray_update_ready ${JSON.stringify({ version: VERSION })}`
    )
    expect(
      sequence.filter(call => call.startsWith('send_native_notification'))
    ).toHaveLength(1)
  })

  test('the sidebar Updates button offers the restart; the toolbar has none', async ({
    mockPage,
  }) => {
    await asReleasedDesktopApp(mockPage)
    await downloadToReady(mockPage)

    await expect(
      mockPage.getByTestId('window-toolbar').getByTestId('app-update-indicator')
    ).toHaveCount(0)
    const updates = mockPage.getByTestId('sidebar-updates')
    if (!(await updates.isVisible().catch(() => false))) {
      await mockPage.getByTestId('toggle-left-sidebar').first().click()
    }
    await updates.click()
    const restart = mockPage.getByTestId('app-update-indicator')
    await expect(restart).toHaveText('Restart to update')
    const dir = process.env.CAPTURE_DIR
    if (dir) {
      const d = new Date()
      const two = (n: number) => String(n).padStart(2, '0')
      const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
      await mockPage.screenshot({ path: `${dir}/update-sidebar-${stamp}.png` })
    }

    await restart.click()
    await expect.poll(() => calls(mockPage)).toContain('relaunch_app null')
    expect(await calls(mockPage)).toContain('install')
  })

  test('a downloaded update that was not installed is offered at the next start', async ({
    mockPage,
  }) => {
    await asReleasedDesktopApp(mockPage)
    await downloadToReady(mockPage)

    // Quit without a restart: the package was never installed.
    await mockPage.reload()
    await skipOnboarding(mockPage)

    const offer = await expectOffer(mockPage)
    // Offered before any new download; the new start cleared the stale
    // "Restart to update" tray entry (the package was in the old process).
    expect(await calls(mockPage)).toEqual([
      'set_tray_update_ready {"version":null}',
      'check',
    ])
    await offer.getByRole('button', { name: 'Update' }).click()
    await expect(
      mockPage.locator('[data-sonner-toast]', {
        hasText: `${VERSION} is ready`,
      })
    ).toBeInViewport({ timeout: 10_000 })
    // One notification per version, also across starts.
    expect(
      (await calls(mockPage)).filter(call =>
        call.startsWith('send_native_notification')
      )
    ).toHaveLength(0)
  })

  test('a manual check without an update answers in an in-app dialog', async ({
    mockPage,
  }) => {
    // No newer version: the manual check must answer in the app's own
    // dialog, not in a native one.
    await asReleasedDesktopApp(mockPage, '')
    const more = mockPage.getByTestId('sidebar-more')
    const sidebarShown = await more
      .waitFor({ timeout: 3000 })
      .then(() => true)
      .catch(() => false)
    if (!sidebarShown) {
      await mockPage.getByRole('button', { name: 'Show sidebar' }).click()
    }
    await more.click()
    await mockPage.getByRole('menuitem', { name: /Check for Updates/ }).click()

    const dialog = mockPage.getByRole('dialog', { name: 'Check for Updates' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText(
      'You are running the latest version (1.0.0).'
    )
    expect(await calls(mockPage)).toContain('check')
    if (process.env.E2E_SHOT) {
      await mockPage.screenshot({ path: process.env.E2E_SHOT })
    }

    await dialog.getByRole('button', { name: 'OK' }).click()
    await expect(dialog).toHaveCount(0)
  })
})
