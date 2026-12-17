import { readFileSync } from 'node:fs'
import { test, expect, asDesktopApp } from '../fixtures/tauri-mock'
import { defaultResponses } from '../fixtures/invoke-handlers'
import type { Page } from '@playwright/test'

// The Servers tab's list in the desktop app: two lines per server, a warning
// in place of the address, sections per group (also for an offline server),
// and the count in the navigation. Set CAPTURE_DIR to save screenshots.

test.use({
  deviceScaleFactor: 2,
  viewport: { width: 1280, height: 800 },
  responseOverrides: { list_connection_windows: ['r-ok'] },
})

const CONNECTIONS = [
  { id: 'r-ok', name: 'Office Mac', url: 'https://mac.example', token: 't' },
  { id: 'r-old', name: 'Build box', url: 'https://build.example', token: 't' },
  { id: 'r-open', name: 'Test box', url: 'https://test.example', token: '' },
  { id: 'r-off', name: 'Home server', url: 'https://home.example', token: 't' },
  { id: 'r-401', name: 'Cloud box', url: 'https://cloud.example', token: 'x' },
]

/** The version this build reports (`vite.config.ts`). */
const appVersion: string = JSON.parse(
  readFileSync('src-tauri/tauri.fork.conf.json', 'utf8')
).version

async function mockRemotes(page: Page, homeOnline: () => boolean) {
  const json = (body: object, status = 200) => ({
    status,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify(body),
  })
  const auth = (
    version: string,
    color: string,
    icon: string,
    group: string | null
  ) => json({ ok: true, appVersion: version, instance: { color, icon, group } })
  await page.route('https://mac.example/**', route =>
    route.fulfill(auth(appVersion, '#3B82F6', 'building-2', 'Office'))
  )
  await page.route('https://build.example/**', route =>
    route.fulfill(auth('1.0.0', '#F97316', 'hammer', 'Office'))
  )
  await page.route('https://test.example/**', route =>
    route.fulfill(auth(appVersion, '#22C55E', 'flask-conical', null))
  )
  await page.route('https://home.example/**', route =>
    homeOnline()
      ? route.fulfill(auth(appVersion, '#A855F7', 'house', 'Home'))
      : route.abort('connectionrefused')
  )
  await page.route('https://cloud.example/**', route =>
    route.fulfill(json({ ok: false }, 401))
  )
}

async function openServers(page: Page) {
  await expect(page.getByText('Test Project').first()).toBeVisible()
  const tab = page.getByTestId('vertical-nav-servers').first()
  const show = page.getByRole('button', { name: 'Show sidebar' })
  await expect(tab.or(show).first()).toBeVisible()
  if (!(await tab.isVisible())) await show.click()
  await tab.click()
  await expect(page.getByTestId('sidebar-servers-section')).toBeVisible()
}

test('two lines, warnings, groups and a count', async ({ mockPage }) => {
  let online = true
  await mockRemotes(mockPage, () => online)
  await asDesktopApp(mockPage)
  // After asDesktopApp's init script: the shell hands out the saved remotes.
  await mockPage.addInitScript(connections => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).__TAURI_INTERNALS__.invoke = (command: string) =>
      Promise.resolve(
        command === 'get_remote_connection_secrets' ? connections : null
      )
  }, CONNECTIONS)
  await mockPage.reload()
  await openServers(mockPage)

  await expect(mockPage.getByTestId('vertical-nav-count-servers')).toHaveText(
    '6'
  )

  const row = (id: string) => mockPage.getByTestId(`sidebar-server-row-${id}`)
  const warning = (id: string) =>
    mockPage.getByTestId(`sidebar-server-warning-${id}`)
  await expect(warning('r-old')).toContainText('Older app · 1.0.0')
  await expect(warning('r-open')).toContainText('No access token')
  await expect(warning('r-401')).toContainText('Access token rejected')
  await expect(warning('local')).toHaveCount(0)

  const group = (name: string) =>
    mockPage.getByTestId('sidebar-servers-group').filter({ hasText: name })
  await expect(group('Office')).toContainText('Build box')
  await expect(
    mockPage
      .getByTestId('sidebar-servers-group')
      .last()
      .getByTestId('sidebar-server-row-r-off')
  ).toBeVisible()

  // A server that another window shows says so; its button is Show.
  await expect(row('r-ok')).toContainText('Open')
  await expect(mockPage.getByTestId('server-connect-r-ok')).toHaveAttribute(
    'data-action',
    'show'
  )
  await expect(row('r-old')).not.toContainText('Open')

  // Every row has the height of two lines, with or without a warning.
  const heights = await Promise.all(
    ['local', ...CONNECTIONS.map(c => c.id)].map(
      async id => (await row(id).boundingBox())?.height ?? 0
    )
  )
  expect(
    Math.max(...heights) - Math.min(...heights),
    `${heights}`
  ).toBeLessThan(1)
  // The icons load in their own chunk.
  await expect(row('r-ok').locator('svg.lucide-building-2')).toBeVisible()
  await shot(mockPage, 'servers-list')

  // Offline after a restart: still in its group, with a warning.
  online = false
  await mockPage.reload()
  await openServers(mockPage)
  await expect(warning('r-off')).toContainText('Unreachable')
  const home = mockPage.getByTestId('sidebar-servers-group').last()
  await expect(home).toContainText(/^Home/)
  await expect(home.getByTestId('sidebar-server-row-r-off')).toBeVisible()
  await shot(mockPage, 'servers-list-offline')
  if (process.env.CAPTURE_DIR) {
    await mockPage.evaluate(() =>
      document.documentElement.classList.replace('light', 'dark')
    )
    await shot(mockPage, 'servers-list-dark')
  }
})

// Opening a server clears the selected project. That is not Home: the Servers
// tab and its list must stay. The tab is already open here, as after a
// restart: a click on the tab itself would keep the sidebar open.
test.describe('with a project open and the Servers tab showing', () => {
  test.use({
    responseOverrides: {
      load_ui_state: {
        ...(defaultResponses.load_ui_state as object),
        sidebar_tab: 'servers',
        left_sidebar_visible: true,
      },
    },
  })

  test('a click on a server keeps the sidebar', async ({ mockPage }) => {
    await asDesktopApp(mockPage)
    await expect(mockPage.getByPlaceholder('Filter worktrees')).toBeVisible()
    const list = mockPage.getByTestId('sidebar-servers-section')
    await expect(list).toBeVisible()

    await mockPage
      .getByTestId('sidebar-server-row-local')
      .getByRole('button')
      .first()
      .click()
    await expect(mockPage.getByTestId('server-detail')).toBeVisible()
    await shot(mockPage, 'server-click')
    await expect(list).toBeVisible()
    await expect(mockPage.getByTestId('vertical-nav-home')).not.toHaveAttribute(
      'aria-current',
      'page'
    )
  })
})

// An outdated server updates from its row, without opening its window: the
// list posts `apply_server_update` to the server's own `/api/invoke`, then
// waits until it answers with the new version.
test('updates an outdated server from its row', async ({ mockPage }) => {
  let version = '1.0.0'
  let releaseApply: () => void = () => undefined
  const applyGate = new Promise<void>(resolve => {
    releaseApply = resolve
  })
  const commands: string[] = []
  const json = (body: object) => ({
    status: 200,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify(body),
  })
  await mockPage.route('https://build.example/**', async route => {
    const request = route.request()
    if (request.method() === 'POST' && request.url().includes('/api/invoke')) {
      const { command } = request.postDataJSON() as { command: string }
      commands.push(command)
      if (command === 'check_server_update') {
        return route.fulfill(
          json({
            ok: true,
            data: {
              updateAvailable: version === '1.0.0',
              currentVersion: version,
              latestVersion: '1.0.1',
              canUpdate: true,
              channel: 'server',
            },
          })
        )
      }
      if (command === 'apply_server_update') {
        await applyGate
        version = '1.0.1'
        return route.fulfill(
          json({
            ok: true,
            data: {
              success: true,
              version: '1.0.1',
              message: 'Installed',
              restartScheduled: true,
            },
          })
        )
      }
      return route.fulfill(json({ ok: false, error: 'Unknown command' }))
    }
    return route.fulfill(
      json({
        ok: true,
        appVersion: '1.0.0',
        serverVersion: version,
        instance: { color: '#F97316', icon: 'hammer', group: 'Office' },
      })
    )
  })
  await asDesktopApp(mockPage)
  await mockPage.addInitScript(connections => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).__TAURI_INTERNALS__.invoke = (command: string) =>
      Promise.resolve(
        command === 'get_remote_connection_secrets' ? connections : null
      )
  }, CONNECTIONS.filter(c => c.id === 'r-old'))
  await mockPage.reload()
  await openServers(mockPage)

  const button = mockPage.getByTestId('server-update-r-old')
  await expect(button).toHaveAttribute('aria-label', 'Update Build box to 1.0.1')
  await expect(mockPage.getByTestId('server-update-local')).toHaveCount(0)
  await shot(mockPage, 'server-update-offer')

  await button.click()
  const line = mockPage.getByTestId('sidebar-server-update-r-old')
  await expect(line).toHaveText('Updating to 1.0.1…')
  await expect(button).toBeDisabled()
  await shot(mockPage, 'server-update-running')

  releaseApply()
  await expect(line).toHaveText('Updated to 1.0.1', { timeout: 15_000 })
  await expect(button).toHaveCount(0)
  expect(commands).toContain('apply_server_update')
  await shot(mockPage, 'server-update-done')
})

async function shot(page: Page, name: string) {
  const dir = process.env.CAPTURE_DIR
  if (!dir) return
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  await page.screenshot({ path: `${dir}/${name}-${stamp}.png` })
}
