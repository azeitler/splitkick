import { test, expect } from '../fixtures/tauri-mock'
import {
  mockPreferences,
  createProject,
  createSession,
  createWorktree,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * The Worktrees segment of a project on the phone: a header for the active
 * worktree, a dropdown under it to switch, the sessions in the desktop's
 * status groups, and "New session" always in view.
 *
 * Set MOBILE_SCREENSHOT_DIR to save screenshots of the three states.
 */

const now = Math.floor(Date.now() / 1000)
const minutesAgo = (minutes: number) => now - minutes * 60

const project = createProject({ name: 'Acme App' })

const base = createWorktree(project.id, {
  name: 'main',
  branch: 'main',
  session_type: 'base',
  path: '/tmp/e2e-test-project',
  sessions: [
    createSession({ name: 'Release notes', last_message_at: minutesAgo(600) }),
  ],
})

const checkoutNames = [
  'Plan the cart page',
  'Approve the shipping options plan',
  'Checkout copy update',
  'Price rounding fix',
  'Coupon field validation',
  'Payment form tests',
  'Address autocomplete',
  'Tax display per country',
  'Guest checkout flow',
  'Order summary layout',
  'Saved cards',
  'Gift message field',
  'Delivery date picker',
  'Express checkout button',
]
const checkoutSessions = checkoutNames.map((name, i) =>
  createSession({
    name,
    order: i,
    created_at: minutesAgo(2000 - i),
    last_message_at: minutesAgo(4 + i * 37),
    ...(i < 2
      ? { waiting_for_input: true, waiting_for_input_type: 'question' }
      : i < 4
        ? { status_override: 'review' }
        : i < 9
          ? { status_override: 'completed' }
          : {}),
  })
)
const checkout = createWorktree(project.id, {
  name: 'checkout-redesign',
  branch: 'feat/checkout',
  path: '/tmp/e2e-test-project/.worktrees/checkout-redesign',
  order: 1,
  sessions: checkoutSessions,
})

const login = createWorktree(project.id, {
  name: 'fix-login-timeout',
  branch: 'fix/login',
  path: '/tmp/e2e-test-project/.worktrees/fix-login-timeout',
  order: 2,
  sessions: [
    createSession({ name: 'Session timeout', last_message_at: minutesAgo(90) }),
  ],
})

const docs = createWorktree(project.id, {
  name: 'docs-update',
  branch: 'docs/api',
  path: '/tmp/e2e-test-project/.worktrees/docs-update',
  order: 3,
  sessions: [],
})

const worktrees = [base, checkout, login, docs]

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  responseOverrides: {
    list_projects: [project],
    list_worktrees: worktrees,
    get_ports: [],
    load_preferences: {
      ...mockPreferences,
      zoom_level: 100,
      mobile_zoom_level: 100,
    },
    list_all_sessions: {
      entries: worktrees.map(wt => ({
        project_id: project.id,
        project_name: project.name,
        worktree_id: wt.id,
        worktree_name: wt.name,
        worktree_path: wt.path,
        sessions: wt.sessions,
      })),
    },
    load_ui_state: { ...mockUIState, active_project_id: null },
  },
})

async function screenshot(
  page: import('@playwright/test').Page,
  name: string
): Promise<void> {
  const dir = process.env.MOBILE_SCREENSHOT_DIR
  if (!dir) return
  // Local time, to the second: every capture gets a new file name.
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  await page.screenshot({ path: `${dir}/${name}-${stamp}.png` })
}

async function openProject(page: import('@playwright/test').Page) {
  await page.getByTestId('mobile-home-segment-projects').click()
  await page
    .getByTestId('mobile-home-projects')
    .getByRole('button', { name: 'Acme App' })
    .click()
  return page.getByTestId('mobile-project-layer')
}

test.describe('Phone project view', () => {
  test.beforeEach(async ({ mockPage }) => {
    await mockPage.addStyleTag({
      content: '.tsqd-parent-container { display: none !important; }',
    })
  })

  test('opens on the most recently active worktree with grouped sessions', async ({
    mockPage,
  }) => {
    const layer = await openProject(mockPage)
    const header = layer.getByTestId('mobile-worktree-header')

    await expect(header).toContainText('checkout-redesign')
    await expect(header).toContainText('feat/checkout · 14 sessions')
    // The desktop's status groups, in its order.
    await expect(layer.getByRole('region')).toHaveCount(4)
    await expect(layer.getByRole('region').first()).toHaveAttribute(
      'aria-label',
      'Waiting'
    )
    await expect(
      layer.getByRole('tablist', { name: 'Worktree filters' })
    ).toHaveCount(0)

    // Rows are one line, but a phone touch target.
    const row = layer.getByRole('button', { name: /Plan the cart page/ })
    const box = await row.boundingBox()
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
    await expect(row).toContainText('4m')

    await screenshot(mockPage, 'mobile-worktree-header')
  })

  test('switches the worktree in the dropdown', async ({ mockPage }) => {
    const layer = await openProject(mockPage)
    await layer.getByTestId('mobile-worktree-header').click()

    const switcher = mockPage.getByTestId('mobile-worktree-switcher')
    const options = switcher.getByRole('option')
    await expect(options).toHaveCount(4)
    await expect(options.first()).toContainText('main · base')
    await expect(
      switcher.getByRole('option', { name: /checkout-redesign/ })
    ).toHaveAttribute('aria-selected', 'true')
    await expect(switcher.getByTestId('mobile-worktree-new')).toBeVisible()

    // Let the open animation end before the capture.
    await switcher.evaluate(el =>
      Promise.all(el.getAnimations().map(animation => animation.finished))
    )
    await screenshot(mockPage, 'mobile-worktree-switcher')

    await switcher.getByRole('option', { name: /fix-login-timeout/ }).click()
    await expect(switcher).toHaveCount(0)
    await expect(layer.getByTestId('mobile-worktree-header')).toContainText(
      'fix-login-timeout'
    )
    await expect(layer.getByText('Session timeout')).toBeVisible()

    await layer.getByTestId('mobile-worktree-header').click()
    await mockPage
      .getByTestId('mobile-worktree-switcher')
      .getByRole('option', { name: /docs-update/ })
      .click()
    await expect(layer.getByTestId('mobile-worktree-no-sessions')).toHaveText(
      'No sessions'
    )
    await expect(layer.getByTestId('mobile-new-session')).toBeVisible()
  })

  test('keeps New session in view while the list scrolls', async ({
    mockPage,
  }) => {
    const layer = await openProject(mockPage)
    const button = layer.getByTestId('mobile-new-session')
    await expect(button).toBeVisible()

    const last = layer.getByRole('button', { name: /Express checkout button/ })
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport()
    await expect(button).toBeInViewport()

    // The last row ends above the button.
    const rowBox = await last.boundingBox()
    const buttonBox = await button.boundingBox()
    expect((rowBox?.y ?? 0) + (rowBox?.height ?? 0)).toBeLessThanOrEqual(
      buttonBox?.y ?? 0
    )

    await screenshot(mockPage, 'mobile-worktree-scrolled')

    await button.click()
    await expect(mockPage.getByRole('dialog')).toBeVisible()
  })
})
