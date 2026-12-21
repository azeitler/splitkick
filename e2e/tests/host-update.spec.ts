/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Host update from Web Access (#195): after "Update", the page shows the
 * install like the desktop update does (downloading, installing, restarting)
 * and, once the host is back, the new version. A failure offers a retry.
 */
import { test, expect } from '../fixtures/tauri-mock'
import type { Page } from '@playwright/test'

/**
 * The host badge lives in the sidebar's Updates popover (the window toolbar
 * has no update buttons). Opens the sidebar and the popover when needed.
 */
async function hostBadge(page: Page) {
  const badge = page.getByTestId('host-update-indicator')
  if (await badge.isVisible().catch(() => false)) return badge
  const updates = page.getByTestId('sidebar-updates')
  if (!(await updates.isVisible().catch(() => false))) {
    await page.getByTestId('toggle-left-sidebar').first().click()
  }
  await updates.click()
  return badge
}

/** A host on 1.0.0 with 1.0.1 out. `apply_server_update` waits for the test. */
async function mockHost(page: Page, channel: 'server' | 'desktop') {
  await page.evaluate(channel => {
    const w = window as any
    w.__host = { version: '1.0.0', phase: 'idle', releaseApply: null }
    const handlers = w.__JEAN_E2E_MOCK__.invokeHandlers
    handlers.check_server_update = () => ({
      updateAvailable: w.__host.version === '1.0.0',
      currentVersion: w.__host.version,
      latestVersion: '1.0.1',
      canUpdate: true,
      channel,
      hostInstall: { phase: w.__host.phase, version: '1.0.1' },
    })
    handlers.apply_server_update = () =>
      new Promise(resolve => {
        w.__host.releaseApply = (result: unknown) => resolve(result)
      })
  }, channel)
}

const releaseApply = (page: Page, restartScheduled: boolean) =>
  page.evaluate(
    restartScheduled =>
      (window as any).__host.releaseApply({
        success: true,
        version: '1.0.1',
        message: 'ok',
        restartScheduled,
      }),
    restartScheduled
  )

/** Play a lost backend connection (the mock transport is always connected). */
const setBackendOffline = (page: Page, offline: boolean) =>
  page.evaluate(value => {
    const w = window as any
    w.__JEAN_E2E_MOCK__.offline = value
    w.__JEAN_E2E_MOCK__.eventEmitter.dispatchEvent(
      new CustomEvent('e2e:connection')
    )
  }, offline)

async function shot(page: Page, name: string) {
  const dir = process.env.CAPTURE_DIR
  if (!dir) return
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  await page.screenshot({ path: `${dir}/${name}-${stamp}.png` })
}

test('a server update shows each phase and the new version after the restart', async ({
  mockPage,
  emitEvent,
}) => {
  await mockHost(mockPage, 'server')
  await expect(await hostBadge(mockPage)).toHaveText('Server update', {
    timeout: 15_000,
  })

  await (await hostBadge(mockPage)).click()
  const toasts = mockPage.locator('[data-sonner-toast]')
  await expect(
    toasts.getByText('Update 1.0.1 requested on the host...')
  ).toBeVisible()

  await emitEvent('host:update-state', {
    phase: 'downloading',
    version: '1.0.1',
  })
  await expect(
    toasts.getByText('Downloading update 1.0.1 on the host...')
  ).toBeVisible()
  await expect(await hostBadge(mockPage)).toHaveText('Updating host…')
  await expect(await hostBadge(mockPage)).toBeDisabled()
  await shot(mockPage, 'host-update-downloading')

  await emitEvent('host:update-state', {
    phase: 'installing',
    version: '1.0.1',
  })
  await expect(
    toasts.getByText('Installing update 1.0.1 on the host...')
  ).toBeVisible()

  // The binary is replaced; the host restarts and drops the socket.
  await releaseApply(mockPage, true)
  await expect(
    toasts.getByText('Restarting the host to apply 1.0.1...')
  ).toBeVisible()
  await expect(await hostBadge(mockPage)).toHaveText('Restarting host…')
  await expect(
    toasts.getByText('Splitkick server 1.0.1 is available')
  ).toHaveCount(0)
  await shot(mockPage, 'host-update-restarting')
  await setBackendOffline(mockPage, true)
  await mockPage.evaluate(() => ((window as any).__host.version = '1.0.1'))
  await setBackendOffline(mockPage, false)

  await expect(toasts.getByText('Host updated to 1.0.1')).toBeVisible()
  await expect(toasts.getByText('This page reconnects by itself.')).toHaveCount(
    0
  )
  await expect(mockPage.getByTestId('sidebar-updates')).toHaveCount(0)
  await shot(mockPage, 'host-update-done')
})

test('a desktop host asks here for the restart, and a failure offers a retry', async ({
  mockPage,
  emitEvent,
}) => {
  await mockHost(mockPage, 'desktop')
  await expect(await hostBadge(mockPage)).toHaveText('Host update', {
    timeout: 15_000,
  })

  await (await hostBadge(mockPage)).click()
  await releaseApply(mockPage, false)
  const toasts = mockPage.locator('[data-sonner-toast]')
  await emitEvent('host:update-state', {
    phase: 'failed',
    version: '1.0.1',
    message: 'signature mismatch',
  })
  await expect(
    toasts.getByText('Host update failed: signature mismatch')
  ).toBeVisible()
  // The offer toast stays away while an install runs.
  await expect(
    toasts.getByText('Version 1.0.1 is available on the host')
  ).toHaveCount(0)
  await shot(mockPage, 'host-update-failed')

  // Retry: the host downloads again and is then ready to restart.
  await toasts.getByRole('button', { name: 'Retry' }).click()
  await releaseApply(mockPage, false)
  await emitEvent('host:update-state', {
    phase: 'downloading',
    version: '1.0.1',
  })
  await expect(
    toasts.getByText('Downloading update 1.0.1 on the host...')
  ).toBeVisible()

  // The client was offline when the host finished: it reads the phase again.
  await setBackendOffline(mockPage, true)
  await mockPage.evaluate(() => ((window as any).__host.phase = 'ready'))
  await setBackendOffline(mockPage, false)
  await expect(
    toasts.getByText('1.0.1 is ready on the host. Restart it to install.')
  ).toBeVisible()
  await expect(await hostBadge(mockPage)).toHaveText('Restart host')
  await expect(
    toasts.getByRole('button', { name: 'Restart host' })
  ).toBeVisible()
  await shot(mockPage, 'host-update-ready')

  // The confirmation from here restarts the host; the toast follows it.
  await toasts.getByRole('button', { name: 'Restart host' }).click()
  await releaseApply(mockPage, true)
  await expect(
    toasts.getByText('Restarting the host to apply 1.0.1...')
  ).toBeVisible()
  await expect(
    toasts.getByRole('button', { name: 'Restart host' })
  ).toHaveCount(0)
  await shot(mockPage, 'host-update-desktop-restarting')
})
