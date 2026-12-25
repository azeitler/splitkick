import type { Page } from '@playwright/test'
import { test, expect, activateWorktree } from '../fixtures/tauri-mock'
import {
  createProject,
  createSession,
  createWorktree,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * A session with schedules: they stay visible while the chat scrolls (#124),
 * and Edit changes the run settings of a schedule (#121). Sample data only.
 */

const now = Math.floor(Date.now() / 1000)
const project = createProject({ name: 'Acme' })
const session = createSession({ name: 'Nightly report', order: 0 })
const sid = session.id as string

Object.assign(session, {
  backend: 'claude',
  selected_model: 'claude-opus-4-8[1m]',
  selected_execution_mode: 'build',
  last_opened_at: now - 900,
  last_run_status: 'completed',
  messages: Array.from({ length: 10 }, (_, n) => [
    {
      id: `${sid}-u${n}`,
      session_id: sid,
      role: 'user',
      content: `Sample question ${n + 1}`,
      timestamp: now - 1000 + n * 10,
      tool_calls: [],
    },
    {
      id: `${sid}-a${n}`,
      session_id: sid,
      role: 'assistant',
      content: `Sample answer ${n + 1}\n\n- One entry\n- Another entry\n- A last entry`,
      timestamp: now - 995 + n * 10,
      tool_calls: [],
    },
  ]).flat(),
})
const worktree = createWorktree(project.id, {
  name: 'nightly-report',
  path: '/tmp/e2e-schedule-session/.worktrees/nightly-report',
  sessions: [session],
})

const schedules = [
  {
    id: 'nightly',
    origin: 'user',
    name: 'Nightly check',
    enabled: true,
    target: 'session',
    session_id: sid,
    worktree_id: worktree.id,
    prompt: 'Run the checks and report what failed since the last run',
    reason: '',
    fire_at_unix: now + 7200,
    created_at_unix: now - 86_400,
    recurrence: { cron: '0 2 * * *', tz: 'UTC' },
    template: {
      backend: 'claude',
      model: 'claude-opus-4-8[1m]',
      executionMode: 'build',
      enabledMcpServers: ['tracker', 'old-server'],
    },
    last_run_unix: now - 3600,
    last_outcome: 'queued',
  },
]

const overrides = {
  list_projects: [project],
  list_worktrees: [worktree],
  list_all_sessions: {
    entries: [
      {
        project_id: project.id,
        project_name: project.name,
        worktree_id: worktree.id,
        worktree_name: worktree.name,
        worktree_path: worktree.path,
        sessions: [session],
      },
    ],
  },
  list_schedules: schedules,
  get_mcp_servers: ['tracker', 'docs'].map(name => ({
    name,
    config: { command: name },
    scope: 'user',
    disabled: false,
    backend: 'claude',
  })),
  load_preferences: { ...mockPreferences, zoom_level: 100 },
  load_ui_state: {
    ...mockUIState,
    active_project_id: project.id,
    expanded_project_ids: [project.id],
  },
}
test.use({ responseOverrides: overrides })

async function shot(page: Page, name: string) {
  const dir = process.env.SCHEDULE_SHOT_DIR
  if (!dir) return
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  const prefix = process.env.SCHEDULE_SHOT_PREFIX ?? 'schedule'
  await page.screenshot({ path: `${dir}/${prefix}-${name}-${stamp}.png` })
}

const hideDevtools = (page: Page) =>
  page.addStyleTag({
    content: '.tsqd-parent-container { display: none !important; }',
  })

async function openChat(page: Page) {
  await hideDevtools(page)
  if ((page.viewportSize()?.width ?? 0) < 600) {
    await page.getByRole('tab', { name: 'History' }).click()
    await page
      .getByTestId('mobile-history-sessions')
      .getByRole('button', { name: /Nightly report/ })
      .click()
  } else {
    await activateWorktree(page, 'nightly-report')
    await page.locator(`[data-session-id="${sid}"]`).first().click()
  }
  await expect(page.getByText('Sample answer 10').last()).toBeVisible()
}

/**
 * Open the schedule in the main area and click Edit. The phone layout has no
 * way to the Scheduled view, so at phone width the page keeps the desktop
 * layout: that checks the dialog itself at 390 px.
 */
async function openEdit(page: Page) {
  if ((page.viewportSize()?.width ?? 0) < 600) {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'innerWidth', { get: () => 1280 })
    })
    await page.reload()
  }
  await hideDevtools(page)
  await page.evaluate(async () => {
    const mock = (window as any).__JEAN_E2E_MOCK__
    mock.updateScheduleCalls = []
    mock.invokeHandlers.update_schedule = (args: unknown) => {
      mock.updateScheduleCalls.push(args)
      return null
    }
    const { useUIStore } = await import('/src/store/ui-store.ts' as string)
    const { useProjectsStore } = await import(
      '/src/store/projects-store.ts' as string
    )
    useProjectsStore.getState().selectProject(null)
    useUIStore.getState().setActiveScheduleId('nightly')
  })
  await page
    .getByTestId('schedule-detail')
    .getByRole('button', { name: 'Edit' })
    // At phone width the open sidebar covers the page.
    .evaluate((el: HTMLElement) => el.click())
  return page.getByRole('dialog', { name: 'Edit schedule' })
}

const DEVICES = {
  desktop: { viewport: { width: 1280, height: 860 } },
  phone: {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    responseOverrides: {
      ...overrides,
      load_ui_state: { ...mockUIState, active_project_id: null },
    },
  },
}

for (const [device, use] of Object.entries(DEVICES)) {
  test.describe(device, () => {
    test.use(use)

    test('the schedule stays visible at the end of a long chat', async ({
      mockPage: page,
    }) => {
      await openChat(page)
      await page.waitForTimeout(600)
      await shot(page, `banner-${device}`)
      await expect(
        page.getByRole('button', { name: 'Cancel schedule' })
      ).toBeInViewport()
    })

    test('Edit shows and changes the run settings', async ({
      mockPage: page,
    }) => {
      const dialog = await openEdit(page)
      const servers = dialog.getByRole('button', { name: 'MCP servers' })
      await expect(servers).toHaveText('tracker, old-server')
      await expect(dialog).toContainText('Not found: old-server')
      await servers.scrollIntoViewIfNeeded()
      await page.waitForTimeout(400)
      await shot(page, `edit-${device}`)

      await servers.click()
      await page.getByRole('menuitemcheckbox', { name: /old-server/ }).click()
      await page.getByRole('menuitemcheckbox', { name: /docs/ }).click()
      await shot(page, `edit-mcp-${device}`)
      await page.keyboard.press('Escape')
      await expect(servers).toHaveText('tracker, docs')

      // The composer's model picker works inside the dialog.
      const model = dialog.getByRole('button', {
        name: 'Choose backend and model',
      })
      await expect(model).toContainText('Opus 4.8')
      await model.click()
      const picker = page.locator('[data-slot="popover-content"]')
      await expect(picker).toBeVisible()
      await page.waitForTimeout(400)
      await shot(page, `edit-model-${device}`)
      const list = picker.locator('[data-slot="command-list"]')
      await list.hover()
      await page.mouse.wheel(0, 200)
      await expect
        .poll(() => list.evaluate(el => el.scrollTop))
        .toBeGreaterThan(0)
      await picker
        .getByRole('option', { name: /Sonnet/ })
        .first()
        .click()
      await expect(model).toContainText('Sonnet')

      await dialog.getByRole('button', { name: 'Build' }).click()
      await page.getByRole('menuitemradio', { name: /Yolo/ }).click()
      await dialog.getByRole('button', { name: 'Save' }).click()
      const confirm = page.getByRole('alertdialog')
      await expect(confirm).toContainText('Run unattended in Yolo mode?')
      await page.waitForTimeout(400)
      await shot(page, `edit-yolo-${device}`)
      await confirm.getByRole('button', { name: 'Save in Yolo mode' }).click()
      await expect(dialog).toHaveCount(0)

      const calls = await page.evaluate(
        () => (window as any).__JEAN_E2E_MOCK__.updateScheduleCalls
      )
      expect(calls).toHaveLength(1)
      expect(calls[0]).toMatchObject({
        scheduleId: 'nightly',
        settings: {
          backend: 'claude',
          model: expect.stringContaining('sonnet'),
          executionMode: 'yolo',
          enabledMcpServers: ['tracker', 'docs'],
        },
      })
    })
  })
}
