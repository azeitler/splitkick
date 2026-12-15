import { test, expect, asDesktopApp } from '../fixtures/tauri-mock'
import type { Page } from '@playwright/test'

// The add/edit server form shows the group, color and icon (#187): from the
// connect link, else from the server's probe, locked by default. Edit
// saves them on the connection as a local override; Reset goes back to the
// server's values. Set CAPTURE_DIR to save screenshots.

test.use({ deviceScaleFactor: 2, viewport: { width: 1280, height: 900 } })

interface Saved {
  connection: { id: string; styleOverride: unknown }
}

const json = (body: object) => ({
  status: 200,
  contentType: 'application/json',
  headers: { 'access-control-allow-origin': '*' },
  body: JSON.stringify(body),
})

/** The desktop shell: hands out `connections`, records every save. */
async function desktopShell(
  page: Page,
  connections: object[] = [],
  link: string | null = null
) {
  await asDesktopApp(page)
  await page.addInitScript(
    ({ stored, link }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any
      w.__saved = []
      // The link that started the app.
      if (link)
        w.__JEAN_E2E_MOCK__.invokeHandlers.take_pending_connection_link = () =>
          Promise.resolve(link)
      w.__TAURI_INTERNALS__.invoke = (
        command: string,
        args?: { command?: string; args?: { connection?: unknown } }
      ) => {
        if (command === 'get_remote_connection_secrets')
          return Promise.resolve(stored)
        if (
          command === 'dispatch_core_command' &&
          args?.command === 'save_remote_connection'
        ) {
          w.__saved.push(args.args)
          return Promise.resolve(args.args?.connection ?? null)
        }
        return Promise.resolve(null)
      }
    },
    { stored: connections, link }
  )
  await page.reload()
  await expect(page.getByText('Test Project').first()).toBeVisible()
}

async function openServersTab(page: Page) {
  const tab = page.getByTestId('vertical-nav-servers').first()
  const show = page.getByRole('button', { name: 'Show sidebar' })
  await expect(tab.or(show).first()).toBeVisible()
  if (!(await tab.isVisible())) await show.click()
  await tab.click()
  await expect(page.getByTestId('sidebar-servers-section')).toBeVisible()
}

const saved = (page: Page) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page.evaluate(() => (window as any).__saved as Saved[])

const LINK =
  'splitkick://connect?url=https%3A%2F%2Flink.example&token=t&name=Link%20box&color=22C55E&group=Lab&icon=flask-conical'

test.describe('with a connect link', () => {
  test('shows the values from the link, locked', async ({ mockPage }) => {
    // The server does not answer: the link's values stay.
    await mockPage.route('https://link.example/**', route =>
      route.abort('connectionrefused')
    )
    await desktopShell(mockPage, [], LINK)
    // A modal over the restored view: the main area stays as it was.
    const dialog = mockPage.getByRole('dialog')
    await expect(
      dialog.getByRole('heading', { name: 'Add server' })
    ).toBeVisible()
    await expect(dialog.getByLabel('Web Access URL')).toHaveValue(
      'https://link.example'
    )
    await expect(mockPage.getByTestId('server-detail')).toHaveCount(0)
    const style = mockPage.getByTestId('connection-style')
    await expect(style).toHaveAttribute('data-locked', 'true')
    await expect(mockPage.getByTestId('connection-style-group')).toHaveText(
      'Lab'
    )
    await expect(mockPage.getByTestId('connection-style-color')).toHaveText(
      'Green'
    )
    await expect(
      mockPage
        .getByTestId('connection-style-icon')
        .locator('svg.lucide-flask-conical')
    ).toBeVisible()
    await expect(mockPage.getByTestId('connection-style-source')).toContainText(
      'From the connect link'
    )
    await expect(
      style.getByTestId('server-tile').locator('svg.lucide-flask-conical')
    ).toBeVisible()
  })
})

test('values from the probe; Edit, change and save', async ({ mockPage }) => {
  await mockPage.route('https://probe.example/**', route =>
    route.fulfill(
      json({
        ok: true,
        appVersion: null,
        instance: { color: '#3B82F6', group: 'Office', icon: 'building-2' },
      })
    )
  )
  await desktopShell(mockPage)
  await openServersTab(mockPage)
  await mockPage.getByTestId('sidebar-servers-add').click()
  // A modal; the main area keeps what it showed (#187).
  const dialog = mockPage.getByRole('dialog')
  await expect(
    dialog.getByRole('heading', { name: 'Add server' })
  ).toBeVisible()
  await expect(mockPage.getByTestId('server-add')).toHaveCount(0)
  await mockPage.getByLabel('Name').fill('Probe box')
  await mockPage.getByLabel('Web Access URL').fill('https://probe.example')
  await mockPage.getByLabel('Access token').fill('t')

  await expect(mockPage.getByTestId('connection-style-source')).toContainText(
    'From the server'
  )
  await expect(mockPage.getByTestId('connection-style-group')).toHaveText(
    'Office'
  )
  await expect(mockPage.getByTestId('connection-style-color')).toHaveText(
    'Blue'
  )
  await expect(
    mockPage
      .getByTestId('connection-style-icon')
      .locator('svg.lucide-building-2')
  ).toBeVisible()
  await shot(mockPage, 'server-add-style-locked')
  await shot(mockPage, 'server-add-modal', true)

  await mockPage.getByTestId('connection-style-edit').click()
  await expect(mockPage.getByTestId('connection-style')).toHaveAttribute(
    'data-locked',
    'false'
  )
  await mockPage.getByLabel('Group').fill('Home')
  await mockPage.getByRole('radio', { name: 'Green' }).click()
  await expect(mockPage.getByRole('radio', { name: 'Green' })).toHaveAttribute(
    'aria-checked',
    'true'
  )
  await mockPage.mouse.move(0, 0)
  await mockPage.waitForTimeout(300)
  await shot(mockPage, 'server-add-style-edit')

  await mockPage.getByRole('button', { name: 'Save & Connect' }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => (await saved(mockPage)).length).toBe(1)
  expect((await saved(mockPage))[0]?.connection.styleOverride).toEqual({
    color: '#22C55E',
    group: 'Home',
    icon: 'building-2',
  })
  // The override wins over the server's group in the sidebar.
  await expect(
    mockPage.getByTestId('sidebar-servers-group').filter({ hasText: 'Home' })
  ).toContainText('Probe box')
})

test('the footer button lists the servers, with Manage Servers', async ({
  mockPage,
}) => {
  await mockPage.route('https://footer.example/**', route =>
    route.fulfill(
      json({
        ok: true,
        appVersion: null,
        instance: { color: '#8B5CF6', group: 'Lab', icon: 'rocket' },
      })
    )
  )
  await desktopShell(mockPage, [
    {
      id: 'r-ftr',
      name: 'Footer box',
      url: 'https://footer.example',
      token: 't',
    },
  ])
  await openServersTab(mockPage)
  await mockPage.getByRole('button', { name: 'Server connections' }).click()
  const dialog = mockPage.getByRole('dialog')
  await expect(
    dialog.getByRole('heading', { name: 'Server connections' })
  ).toBeVisible()
  // The sidebar's rows, then Manage Servers (#187).
  await expect(dialog.getByTestId('sidebar-server-row-local')).toBeVisible()
  await expect(dialog.getByTestId('sidebar-server-row-r-ftr')).toContainText(
    'Footer box'
  )
  await expect(
    dialog.getByTestId('sidebar-server-row-r-ftr').locator('svg.lucide-rocket')
  ).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Add remote' })).toHaveCount(
    0
  )
  await mockPage.waitForTimeout(400) // the dialog's open animation
  await shot(mockPage, 'server-connections-footer', true)
  await dialog.getByRole('button', { name: 'Manage Servers' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(mockPage.getByTestId('server-detail')).toBeVisible()
})

test('reset goes back to the server values', async ({ mockPage }) => {
  await mockPage.route('https://saved.example/**', route =>
    route.fulfill(
      json({
        ok: true,
        appVersion: null,
        instance: { color: '#3B82F6', group: 'Office', icon: 'server' },
      })
    )
  )
  await desktopShell(mockPage, [
    {
      id: 'r-saved',
      name: 'Saved box',
      url: 'https://saved.example',
      token: 't',
      styleOverride: { color: '#EC4899', group: 'Mine', icon: 'rocket' },
    },
  ])
  await openServersTab(mockPage)
  const group = (name: string) =>
    mockPage.getByTestId('sidebar-servers-group').filter({ hasText: name })
  await expect(group('Mine')).toContainText('Saved box')

  await mockPage
    .getByTestId('sidebar-server-row-r-saved')
    .getByRole('button')
    .first()
    .click()
  await mockPage.getByTestId('server-detail-edit').click()
  const style = mockPage.getByTestId('connection-style')
  await expect(style).toHaveAttribute('data-locked', 'false')
  await expect(mockPage.getByLabel('Group')).toHaveValue('Mine')

  await mockPage.getByTestId('connection-style-reset').click()
  await expect(style).toHaveAttribute('data-locked', 'true')
  await expect(mockPage.getByTestId('connection-style-group')).toHaveText(
    'Office'
  )
  await mockPage.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await saved(mockPage)).length).toBe(1)
  expect((await saved(mockPage))[0]?.connection.styleOverride).toBeNull()
  await expect(group('Office')).toContainText('Saved box')
})

async function shot(page: Page, name: string, fullWindow = false) {
  const dir = process.env.CAPTURE_DIR
  if (!dir) return
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const path = `${dir}/${name}-${stamp}.png`
  if (fullWindow) {
    await page.screenshot({ path })
    return
  }
  await page
    .getByTestId('connection-style')
    .locator('xpath=ancestor::*[@role="dialog"]')
    .screenshot({ path })
}
