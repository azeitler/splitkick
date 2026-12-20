import type { Page } from '@playwright/test'
import { test, expect, MOD } from '../fixtures/tauri-mock'
import { mockPreferences } from '../fixtures/mock-data'

/**
 * The end of a Claude login (#192): the account rows in Settings, and the
 * reminder that a host gives out once. Set CAPTURE_DIR for screenshots.
 */
const captureDir = process.env.CAPTURE_DIR

async function capture(page: Page, testId: string | null, name: string) {
  if (!captureDir) return
  const d = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
  const path = `${captureDir}/${name}-${stamp}.png`
  await page.waitForTimeout(400) // toast animation
  await (testId ? page.getByTestId(testId) : page).screenshot({ path })
}

const DAY = 86_400
const now = Math.floor(Date.now() / 1000)
const login = (id: string, label: string, patch: object) => ({
  accountId: id,
  label,
  active: id === 'root',
  email: `${id}@example.com`,
  endsAt: null,
  endsBy: null,
  stage: null,
  due: null,
  checkedAt: now,
  ...patch,
})

const logins = [
  login('root', 'Account A', {
    endsAt: now + 4 * DAY + 3600,
    endsBy: now + 7 * DAY,
    stage: 'fiveDays',
    due: 'fiveDays',
  }),
  login('acc-b', 'Account B', {
    endsAt: now + 12 * DAY + 3600,
    endsBy: now + 15 * DAY,
  }),
  // Expired, not active: the row tells, no reminder.
  login('acc-c', 'Account C', { endsBy: now - DAY, stage: 'expired' }),
  // An older CLI does not name the end.
  login('acc-d', 'Account D', {}),
]

test.use({
  viewport: { width: 1100, height: 900 },
  deviceScaleFactor: 2,
  responseOverrides: {
    load_preferences: {
      ...mockPreferences,
      zoom_level: 100,
      claude_root_label: 'Account A',
      claude_accounts: ['b', 'c', 'd'].map(x => ({
        id: `acc-${x}`,
        label: `Account ${x.toUpperCase()}`,
        config_dir: `/Users/me/.claude-${x}`,
      })),
      claude_active_account: null,
    },
    check_claude_cli_installed: {
      installed: true,
      version: '2.1.352',
      path: '/usr/local/bin/claude',
      supports_auth_command: true,
    },
    check_claude_cli_auth: { authenticated: true, error: null },
  },
})

/** A host that remembers a claimed reminder, also over a page reload. */
async function withHost(page: Page) {
  await page.addInitScript(logins => {
    const w = window as unknown as {
      __JEAN_E2E_MOCK__: {
        invokeHandlers: Record<
          string,
          (args?: Record<string, unknown>) => unknown
        >
      }
    }
    const handlers = w.__JEAN_E2E_MOCK__.invokeHandlers
    const current = () =>
      logins.map(l => ({
        ...l,
        due: localStorage.getItem(`claimed-${l.accountId}`) ? null : l.due,
      }))
    handlers.get_claude_logins = current
    handlers.claim_claude_login_reminder = args => {
      const login = current().find(l => l.accountId === args?.accountId)
      if (!login?.due) return null
      localStorage.setItem(`claimed-${login.accountId}`, '1')
      return login
    }
  }, logins)
  await page.reload()
  await expect(page.getByText('Test Project')).toBeVisible({ timeout: 60_000 })
}

const reminder = (page: Page) =>
  page.locator('[data-sonner-toast]', { hasText: /Claude login/ })

test('each account row shows the end of its login', async ({ mockPage }) => {
  await withHost(mockPage)
  await mockPage.keyboard.press(`${MOD}+,`)
  await mockPage
    .getByRole('dialog')
    .getByRole('button', { name: 'Claude Claude', exact: true })
    .click()

  const row = (id: string) => mockPage.getByTestId(`claude-account-${id}`)
  await expect(row('root')).toContainText(/Ends in 4 days \(.+\)/)
  await expect(row('acc-b')).toContainText(/Ends in 12 days \(.+\)/)
  await expect(row('acc-c')).toContainText('Expired')
  await expect(row('acc-c')).not.toContainText(/logged in/i)
  await expect(
    row('acc-c').getByRole('button', { name: 'Login' })
  ).toBeVisible()
  await expect(row('acc-d')).toContainText('Logged in')
  await expect(row('acc-d')).not.toContainText(/Ends|Expired/)

  await row('root').scrollIntoViewIfNeeded()
  await capture(mockPage, 'claude-accounts', 'login-end-rows')
})

test('the usage view shows the login of each account', async ({ mockPage }) => {
  await withHost(mockPage)
  await mockPage.getByTestId('toggle-left-sidebar').first().click()
  const badge = mockPage.getByTestId('titlebar-usage')
  await expect(badge.getByTestId('titlebar-usage-login')).toBeVisible()
  await badge.click()

  const line = (id: string) => mockPage.getByTestId(`claude-usage-login-${id}`)
  await expect(line('root')).toContainText(/Login ends in 4 days \(.+\)/)
  await expect(line('acc-b')).toContainText(/Login ends in 12 days \(.+\)/)
  await expect(line('acc-b').getByRole('button')).toHaveCount(0)
  await expect(
    line('root').getByRole('button', { name: 'Re-login' })
  ).toBeVisible()
  // The line closes the entry, below the usage.
  await expect(
    mockPage.getByTestId('claude-usage-account-root').locator('> :last-child')
  ).toHaveAttribute('data-testid', 'claude-usage-login-root')
  await expect(line('acc-c')).toContainText('Login expired')
  await expect(line('acc-d')).toHaveCount(0)
  await capture(mockPage, null, 'login-end-usage')

  await line('acc-c').getByRole('button', { name: 'Log in' }).click()
  await expect(mockPage.getByText('Claude CLI Login')).toBeVisible()
})

test('the reminder shows once and goes away after a login', async ({
  mockPage,
  emitEvent,
}) => {
  await withHost(mockPage)
  const toast = reminder(mockPage)
  await expect(toast).toHaveCount(1)
  await expect(toast).toContainText('Claude login ends in 4 days')
  await expect(toast).toContainText('Account A')
  if (captureDir) {
    await mockPage.waitForLoadState('networkidle')
    await expect(mockPage.locator('.animate-spin')).toHaveCount(0)
  }
  await capture(mockPage, null, 'login-end-reminder')

  // A login on any client: the host tells every client.
  await emitEvent(
    'claude-login:updated',
    logins.map(l => ({ ...l, endsAt: now + 25 * DAY, stage: null, due: null }))
  )
  await expect(toast).toHaveCount(0)

  // A restart does not repeat it.
  const asked = mockPage.waitForFunction(() =>
    localStorage.getItem('claimed-root')
  )
  await mockPage.reload()
  await asked
  await expect(mockPage.getByText('Test Project')).toBeVisible()
  await mockPage.waitForTimeout(2000)
  await expect(toast).toHaveCount(0)
})

test('Re-login opens the login of that account with its address', async ({
  mockPage,
}) => {
  await withHost(mockPage)
  await reminder(mockPage).getByRole('button', { name: 'Re-login' }).click()
  await expect(mockPage.getByText('Claude CLI Login')).toBeVisible()
  const modal = await mockPage.evaluate(async () => {
    const { useUIStore } = await import(
      /* @vite-ignore */ '/src/store/ui-store.ts'
    )
    const s = useUIStore.getState()
    return [s.cliLoginModalCommand, ...(s.cliLoginModalCommandArgs ?? [])]
  })
  expect(modal).toEqual([
    '/usr/local/bin/claude',
    'auth',
    'login',
    '--email',
    'root@example.com',
  ])
})
