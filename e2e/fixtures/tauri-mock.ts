/**
 * Playwright test fixture that injects E2E mock transport.
 * Usage: import { test, expect } from '../fixtures/tauri-mock'
 */

import { test as base, expect, type Locator, type Page } from '@playwright/test'
import { defaultResponses } from './invoke-handlers'

interface TauriMockFixtures {
  /** Page with Tauri mocks injected. Navigates to '/' automatically. */
  mockPage: Page
  /** Override specific command responses for this test. */
  responseOverrides: Record<string, unknown>
  /** Emit a backend event to the app (simulates Rust → React events). */
  emitEvent: (event: string, payload: unknown) => Promise<void>
}

export const test = base.extend<TauriMockFixtures>({
  // Default: no overrides. Tests can set this via test.use({})
  responseOverrides: [{}, { option: true }],

  mockPage: async ({ page, responseOverrides }, use) => {
    const responses = { ...defaultResponses, ...responseOverrides }

    // Keys explicitly overridden — these take precedence over dynamic handlers
    const overrideKeys = Object.keys(responseOverrides)

    await page.addInitScript(
      ({
        responseMap,
        overrideKeys,
      }: {
        responseMap: Record<string, unknown>
        overrideKeys: string[]
      }) => {
        const overrideSet = new Set(overrideKeys)

        // In-memory session store for stateful handlers
        const sessionStore: Record<
          string,
          {
            sessions: Array<Record<string, unknown>>
            active_session_id: string | null
          }
        > = {}
        const worktreeStore: Array<Record<string, unknown>> = Array.isArray(
          responseMap.list_worktrees
        )
          ? structuredClone(responseMap.list_worktrees)
          : []

        function getWorktreeStore(worktreeId: string) {
          if (!sessionStore[worktreeId]) {
            const seededWorktree = worktreeStore.find(
              worktree => worktree.id === worktreeId
            )
            const seededSessions = Array.isArray(seededWorktree?.sessions)
              ? structuredClone(
                  seededWorktree.sessions as Record<string, unknown>[]
                )
              : []
            sessionStore[worktreeId] = {
              sessions: seededSessions,
              active_session_id:
                typeof seededSessions[0]?.id === 'string'
                  ? seededSessions[0].id
                  : null,
            }
          }
          return sessionStore[worktreeId]
        }

        // Commands that need dynamic responses based on args
        const dynamicHandlers: Record<
          string,
          (args?: Record<string, unknown>) => unknown
        > = {
          get_sessions: args => {
            const wid = (args?.worktreeId as string) ?? 'unknown'
            const store = getWorktreeStore(wid)
            return {
              worktree_id: wid,
              sessions: store.sessions,
              active_session_id: store.active_session_id,
              version: 2,
            }
          },
          list_worktrees: args => {
            const projectId = args?.projectId as string | undefined
            return structuredClone(
              worktreeStore
                .filter(
                  worktree =>
                    projectId == null || worktree.project_id === projectId
                )
                .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
            )
          },
          reorder_worktrees: args => {
            const orderedIds = Array.isArray(args?.worktreeIds)
              ? (args.worktreeIds as string[])
              : []
            const orderById = new Map(
              orderedIds.map((worktreeId, index) => [worktreeId, index + 1])
            )

            for (const worktree of worktreeStore) {
              if (typeof worktree.id !== 'string') continue
              const nextOrder = orderById.get(worktree.id)
              if (nextOrder != null) {
                worktree.order = nextOrder
              }
            }

            return null
          },
          create_session: args => {
            const wid = (args?.worktreeId as string) ?? 'unknown'
            const store = getWorktreeStore(wid)
            // Like the backend (#109): an agent fills name, backend, model,
            // permission and serves.
            const prefs = responseMap.load_preferences as
              | { role_profiles?: Array<Record<string, unknown>> }
              | undefined
            const agent = args?.roleId
              ? prefs?.role_profiles?.find(a => a.id === args.roleId)
              : undefined
            const name =
              (args?.name as string) ||
              (agent?.name as string | undefined) ||
              `Session ${store.sessions.length + 1}`
            const session = {
              id: `session-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              name,
              order: store.sessions.length,
              created_at: Date.now() / 1000,
              messages: [],
              ...(agent && {
                role_id: agent.id,
                graph_permission:
                  (args?.graphPermission as string) ?? agent.permission,
                backend: agent.backend ?? undefined,
                selected_model: agent.model ?? undefined,
                serves:
                  (args?.serves as string[] | undefined) ??
                  (agent.default_serves ? [agent.default_serves] : []),
              }),
            }
            store.sessions.unshift(session)
            store.active_session_id = session.id
            return session
          },
          rename_session: args => {
            const wid = (args?.worktreeId as string) ?? 'unknown'
            const store = getWorktreeStore(wid)
            const session = store.sessions.find(s => s.id === args?.sessionId)
            if (session) {
              session.name = args?.newName as string
            }
            return null
          },
          set_active_session: args => {
            const wid = (args?.worktreeId as string) ?? 'unknown'
            const store = getWorktreeStore(wid)
            store.active_session_id = (args?.sessionId as string) ?? null
            return null
          },
          set_session_model: args => {
            const wid = (args?.worktreeId as string) ?? 'unknown'
            const store = getWorktreeStore(wid)
            const session = store.sessions.find(s => s.id === args?.sessionId)
            if (session) {
              session.selected_model = args?.model as string
            }
            return null
          },
          get_session: args => {
            const wid = (args?.worktreeId as string) ?? 'unknown'
            const store = getWorktreeStore(wid)
            const session = store.sessions.find(s => s.id === args?.sessionId)
            return session
              ? structuredClone(session)
              : {
                  id: args?.sessionId ?? 'unknown',
                  name: 'Session',
                  order: 0,
                  created_at: Date.now() / 1000,
                  messages: [],
                }
          },
          send_chat_message: args => {
            // Return a mock assistant ChatMessage
            // Actual streaming is handled via emitEvent
            return {
              id: `msg-${Date.now()}`,
              session_id: args?.sessionId ?? 'unknown',
              role: 'assistant',
              content: 'Mock response',
              content_blocks: [{ type: 'text', text: 'Mock response' }],
              timestamp: Math.floor(Date.now() / 1000),
              cost_usd: 0.001,
              duration_ms: 500,
              model: 'sonnet',
              tool_calls: [],
              cancelled: false,
            }
          },
        }

        const handlers: Record<string, (args?: any) => unknown> = {}

        for (const [cmd, data] of Object.entries(responseMap)) {
          // Keep worktree list overrides stateful so reorder_worktrees can update
          // the same in-memory data during tests.
          if (cmd === 'list_worktrees' || cmd === 'reorder_worktrees') {
            handlers[cmd] = dynamicHandlers[cmd]
          } else if (
            data &&
            typeof data === 'object' &&
            '__byAccountId' in (data as Record<string, unknown>)
          ) {
            // Per Claude account responses (#90): `{ __byAccountId: { root, <id> } }`
            const byAccount = (
              data as { __byAccountId: Record<string, unknown> }
            ).__byAccountId
            handlers[cmd] = args => {
              const value = byAccount[args?.accountId ?? 'root'] ?? null
              // `{ __error: '…' }` makes this account's call fail.
              if (value && typeof value === 'object' && '__error' in value) {
                throw new Error(String((value as { __error: unknown }).__error))
              }
              return structuredClone(value)
            }
          } else if (overrideSet.has(cmd)) {
            // If explicitly overridden, use static response (override wins over dynamic)
            handlers[cmd] = () => structuredClone(data)
          } else if (dynamicHandlers[cmd]) {
            handlers[cmd] = dynamicHandlers[cmd]
          } else {
            handlers[cmd] = () => structuredClone(data)
          }
        }

        // Also add dynamic handlers that aren't in the response map
        for (const [cmd, handler] of Object.entries(dynamicHandlers)) {
          if (!handlers[cmd]) {
            handlers[cmd] = handler
          }
        }

        ;(window as any).__JEAN_E2E_MOCK__ = {
          invokeHandlers: handlers,
          eventEmitter: new EventTarget(),
        }
      },
      { responseMap: responses, overrideKeys }
    )

    // Web Access prefers this browser's own view (localStorage) over the
    // host's ui_state (#72). The first load below saves one (project open, no
    // worktree). A spec that seeds `load_ui_state` and navigates again then
    // got that saved view instead, whenever the first load got far enough to
    // save it (load-dependent, issue #148). Every load starts without it.
    await page.addInitScript(() => {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('jean:web-device-view:')) {
          localStorage.removeItem(key)
        }
      }
    })

    await page.goto('/')
    await use(page)
  },

  emitEvent: async ({ mockPage }, use) => {
    const emitFn = async (event: string, payload: unknown) => {
      await mockPage.evaluate(
        ({ event, payload }) => {
          const emitter = (window as any).__JEAN_E2E_MOCK__?.eventEmitter
          if (emitter) {
            emitter.dispatchEvent(new CustomEvent(event, { detail: payload }))
          }
        },
        { event, payload }
      )
    }
    await use(emitFn)
  },
})

export { expect }

/**
 * The app's "mod" key in these tests. The harness runs the web client, and the
 * web client maps mod to Control even on macOS (see isModKeyEvent); only the
 * native macOS app maps it to Command.
 */
export const MOD = 'Control'

/** The mock app is Web Access; a stub Tauri IPC makes it the desktop app.
 *  Calls still go to the e2e mock handlers. */
export async function asDesktopApp(page: Page) {
  await page.addInitScript(() => {
    let next = 1
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).__TAURI_INTERNALS__ = {
      invoke: () => Promise.resolve(null),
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
  })
  await page.reload()
  // The desktop app greets with the onboarding tour; close it.
  const skip = page.getByRole('button', { name: /^Skip/ })
  const shown = await skip
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false)
  if (shown) await skip.click()
}

/**
 * Load a lazy part of the app (`/src/...`) before a test opens it.
 *
 * The app loads such code on first use: one chunk in a build, but often more
 * than 100 module requests on the dev server these tests run on. With several
 * workers that alone takes seconds, so a check right after the click or
 * shortcut measured the dev server and not the app.
 */
export async function loadLazyCode(page: Page, module: string): Promise<void> {
  await page.evaluate(async url => {
    await import(url)
  }, module)
}

/** Open Settings with its shortcut. */
export async function openSettings(page: Page): Promise<Locator> {
  await expect(page.getByText('Test Project')).toBeVisible({ timeout: 5000 })
  await loadLazyCode(page, '/src/components/preferences/PreferencesDialog.tsx')
  await page.keyboard.press(`${MOD}+,`)
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible({ timeout: 3000 })
  return dialog
}

/** The left sidebar. Worktree names also appear on the canvas, so scope to it. */
export function sidebar(page: Page): Locator {
  return page.getByTestId('projects-sidebar')
}

/**
 * Show the sidebar panel (the vertical navigation's panel). On Home the panel
 * is closed and a click on the Projects item opens it; with the sidebar
 * hidden, the toggle shows it.
 */
export async function ensureSidebarOpen(page: Page): Promise<void> {
  const panel = page.getByTestId('projects-sidebar')
  if (await panel.isVisible().catch(() => false)) return
  const projects = page.getByTestId('vertical-nav-projects').first()
  if (!(await projects.isVisible().catch(() => false))) {
    await page.keyboard.press(`${MOD}+b`)
  }
  if (!(await panel.isVisible().catch(() => false))) {
    await projects.click()
  }
  await expect(panel).toBeVisible({ timeout: 3000 })
}

/** Pick a sidebar tab in the vertical navigation. */
export async function openSidebarTab(page: Page, tab: string): Promise<void> {
  const item = page.getByTestId(`vertical-nav-${tab}`).first()
  await item.click()
  await expect(item).toHaveAttribute('aria-current', 'page')
}

/**
 * Open a worktree's session modal from its sidebar row.
 *
 * A worktree click keeps the project canvas and opens the session modal over
 * it; there is no separate chat view any more.
 */
export async function activateWorktree(
  page: Page,
  worktreeName: string
): Promise<void> {
  await ensureSidebarOpen(page)
  await sidebar(page).getByText(worktreeName, { exact: true }).click()
  await expect(page.getByTestId('session-chat-modal-swipe')).toBeVisible({
    timeout: 3000,
  })
}

/**
 * Create a Jean Chat session in the open session modal and wait for its tab.
 *
 * New session opens a picker (chat, terminal, AI backends); Jean Chat is the
 * default choice.
 */
export async function createChatSession(page: Page): Promise<Locator> {
  const before = await page.locator('[data-session-id]').count()
  // The tab bar's + button, or the empty state's button before any session.
  await page.getByRole('button', { name: 'New session' }).first().click()
  await page.getByRole('button', { name: /^\S+ Chat / }).click()
  const tabs = page.locator('[data-session-id]')
  await expect(tabs).toHaveCount(before + 1, { timeout: 3000 })
  return tabs
}
