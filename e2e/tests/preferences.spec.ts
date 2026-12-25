import type { Locator } from '@playwright/test'
import { test, expect, openSettings } from '../fixtures/tauri-mock'

test.describe('Preferences', () => {
  const getDesktopHeaderSearchInput = (dialog: Locator) =>
    dialog.locator('header').getByPlaceholder('Search settings...')

  test('Cmd+, opens settings dialog', async ({ mockPage }) => {
    await openSettings(mockPage)
    await expect(
      mockPage.getByRole('dialog').filter({ hasText: 'Settings' })
    ).toBeVisible({ timeout: 3000 })
  })

  test('settings dialog shows navigation tabs', async ({ mockPage }) => {
    const dialog = await openSettings(mockPage)
    await expect(dialog.getByRole('button', { name: 'General' })).toBeVisible()
    await expect(
      dialog.getByRole('button', { name: 'Appearance' })
    ).toBeVisible()
    await expect(
      dialog.getByRole('button', { name: 'Keybindings' })
    ).toBeVisible()
  })

  test('searching jumps to matching pane', async ({ mockPage }) => {
    const dialog = await openSettings(mockPage)
    const searchInput = getDesktopHeaderSearchInput(dialog)
    await searchInput.fill('keybindings')
    const result = dialog.getByRole('option', {
      name: 'Keybindings',
      exact: true,
    })
    await expect(result).toBeVisible()
    await result.click()
    await expect(dialog.getByText('Focus chat input')).toBeVisible()
    const keybindingsTab = dialog.getByRole('button', { name: 'Keybindings' })
    await expect(keybindingsTab).toHaveAttribute('data-active', 'true')
  })

  test('keyboard navigation selects search result', async ({ mockPage }) => {
    const dialog = await openSettings(mockPage)
    const searchInput = getDesktopHeaderSearchInput(dialog)
    await searchInput.fill('appearance')
    await searchInput.press('ArrowDown')
    await searchInput.press('ArrowDown')
    await searchInput.press('Enter')
    await expect(dialog.getByText('Color theme')).toBeVisible()
    const appearanceTab = dialog.getByRole('button', { name: 'Appearance' })
    await expect(appearanceTab).toHaveAttribute('data-active', 'true')
  })

  test('desktop header close button still closes while search results are open', async ({
    mockPage,
  }) => {
    await mockPage.setViewportSize({ width: 1280, height: 720 })
    const dialog = await openSettings(mockPage)
    const searchInput = getDesktopHeaderSearchInput(dialog)
    // At desktop width the header's mobile Close button is hidden, so the
    // only Close button role-visible in the header is the desktop one.
    const desktopClose = dialog
      .locator('header')
      .getByRole('button', { name: 'Close' })

    await searchInput.fill('provider')
    await expect(
      dialog.getByRole('option', { name: /Provider/i }).first()
    ).toBeVisible()

    await expect(desktopClose).toHaveCount(1)
    await desktopClose.click()

    await expect(dialog).toBeHidden()
  })
})
