import type { Page } from '@playwright/test'
import { asDesktopApp, test, expect } from '../fixtures/tauri-mock'
import { mockPreferences } from '../fixtures/mock-data'

/**
 * A loading spinner must never stand still: not with "Reduce motion", not in
 * a desktop window without focus, and not after a click in a frame. Status
 * dots may pause in a window without focus, because they can run for hours.
 */

/** Spinners with the app's classes: an icon, a ring and a status dot. */
async function addSpinners(page: Page) {
  await page.evaluate(() => {
    const box = document.createElement('div')
    box.innerHTML = `
      <svg id="t-icon" class="size-4 animate-spin"></svg>
      <div id="t-ring" class="size-4 animate-spin"></div>
      <span id="t-dot" class="status-spin block size-4 animate-spin motion-reduce:animate-none"></span>`
    document.body.append(box)
  })
}

/** Whether the element's rendered angle changes. */
function turns(page: Page, id: string): Promise<boolean> {
  return page.evaluate(async id => {
    const el = document.getElementById(id) as Element
    const before = getComputedStyle(el).transform
    await new Promise(r => setTimeout(r, 200))
    return getComputedStyle(el).transform !== before
  }, id)
}

const blurred = (page: Page) =>
  page.evaluate(() =>
    document.documentElement.classList.contains('window-blurred')
  )

test.use({
  responseOverrides: {
    // No tour or intro dialog: it would take the focus back from the frame.
    load_preferences: {
      ...mockPreferences,
      has_seen_feature_tour: true,
      has_seen_jean_mcp_intro: true,
    },
  },
})

test('with "Reduce motion" spinners turn slowly and status dots stand still', async ({
  mockPage,
}) => {
  await mockPage.emulateMedia({ reducedMotion: 'reduce' })
  await addSpinners(mockPage)
  expect(await turns(mockPage, 't-icon')).toBe(true)
  expect(await turns(mockPage, 't-ring')).toBe(true)
  expect(await turns(mockPage, 't-dot')).toBe(false)
  await expect(mockPage.locator('#t-icon')).toHaveCSS(
    'animation-duration',
    '2.4s'
  )
})

test('desktop: a window without focus pauses only status dots, a click in a frame pauses nothing', async ({
  mockPage,
}) => {
  // The blur handler is native only.
  await asDesktopApp(mockPage)
  await expect(mockPage.locator('body.native-app')).toBeAttached()
  await addSpinners(mockPage)

  // A report frame takes the focus; the window itself keeps it.
  await mockPage.evaluate(() => {
    const frame = document.createElement('iframe')
    frame.id = 't-frame'
    frame.srcdoc = '<input id="field">'
    frame.style.cssText = 'position:fixed;inset:0;z-index:99999'
    document.body.append(frame)
  })
  await mockPage.frameLocator('#t-frame').locator('#field').click()
  expect(await mockPage.evaluate(() => document.activeElement?.id)).toBe(
    't-frame'
  )
  expect(await blurred(mockPage)).toBe(false)

  // Another app takes the focus.
  await mockPage.evaluate(() => {
    document.hasFocus = () => false
    window.dispatchEvent(new Event('blur'))
  })
  expect(await blurred(mockPage)).toBe(true)
  expect(await turns(mockPage, 't-icon')).toBe(true)
  expect(await turns(mockPage, 't-ring')).toBe(true)
  expect(await turns(mockPage, 't-dot')).toBe(false)

  await mockPage.evaluate(() => {
    document.hasFocus = () => true
    window.dispatchEvent(new Event('focus'))
  })
  expect(await turns(mockPage, 't-dot')).toBe(true)
})
