import type { Page } from '@playwright/test'
import {
  test,
  expect,
  asDesktopApp,
  ensureSidebarOpen,
} from '../fixtures/tauri-mock'
import {
  createProject,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * The Projects sort and folder icons and colors (#186). Sample data only.
 */

const zeta = createProject({
  name: 'Zeta Clients',
  path: '',
  is_folder: true,
  order: 0,
})
const alpha = createProject({
  name: 'Alpha Labs',
  path: '',
  is_folder: true,
  order: 1,
  icon: 'rocket',
  color: '#22C55E',
})
const acme = createProject({
  name: 'Acme Web',
  path: '/tmp/e2e-sort/acme-web',
  parent_id: zeta.id,
  order: 0,
})
const lab = createProject({
  name: 'Lab notes',
  path: '/tmp/e2e-sort/lab-notes',
  parent_id: alpha.id,
  order: 0,
})
const tools = createProject({
  name: 'Tools',
  path: '/tmp/e2e-sort/tools',
  order: 2,
})
const mobile = createProject({
  name: 'Mobile app',
  path: '/tmp/e2e-sort/mobile-app',
  order: 3,
})
const projects = [zeta, alpha, acme, lab, tools, mobile]

const overrides = (uiState: Record<string, unknown> = {}) => ({
  list_projects: projects,
  list_worktrees: [],
  load_preferences: {
    ...mockPreferences,
    zoom_level: 100,
    has_seen_feature_tour: true,
  },
  load_ui_state: {
    ...mockUIState,
    active_project_id: null,
    expanded_project_ids: [],
    expanded_folder_ids: [],
    sidebar_tab: 'projects',
    ...uiState,
  },
})

const shotDir = process.env.PROJECTS_SORT_SCREENSHOT_DIR
const shotStamp = process.env.PROJECTS_SORT_SCREENSHOT_STAMP ?? 'shot'

async function shot(page: Page, name: string) {
  if (shotDir) {
    // Let menus finish their open animation.
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${shotDir}/${name}-${shotStamp}.png` })
  }
}

/**
 * A stateful projects backend in the page: `set_folder_style` changes the
 * served list the way the Rust command does. UI-state writes are recorded in
 * `window.__uiWrites`. Installed after the last page load.
 */
async function serveBackend(page: Page) {
  await page.evaluate(seed => {
    type Handler = (args?: Record<string, unknown>) => unknown
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any
    const handlers: Record<string, Handler> = w.__JEAN_E2E_MOCK__.invokeHandlers
    const items: Record<string, unknown>[] = structuredClone(seed)
    const uiWrites: Record<string, unknown>[] = []
    const styleWrites: Record<string, unknown>[] = []
    w.__uiWrites = uiWrites
    w.__styleWrites = styleWrites
    handlers.list_projects = () => structuredClone(items)
    handlers.set_folder_style = args => {
      styleWrites.push(args ?? {})
      const folder = items.find(p => p.id === args?.folderId)
      if (!folder) throw new Error('Folder not found')
      folder.icon = args?.icon ?? undefined
      folder.color =
        typeof args?.color === 'string' ? args.color.toUpperCase() : undefined
      return structuredClone(folder)
    }
    const save = handlers.save_ui_state
    handlers.save_ui_state = args => {
      uiWrites.push(
        (args?.uiState ?? args?.ui_state) as Record<string, unknown>
      )
      return save?.(args)
    }
  }, projects)
}

/** Names of the root rows of the tree, top to bottom. */
async function rootRows(page: Page): Promise<string[]> {
  const ids = await page
    .getByTestId('sidebar-tree-items')
    .locator('[data-testid^="folder-row-"], [data-testid^="project-row-"]')
    .evaluateAll(rows =>
      rows
        .filter(row => !row.closest('.sidebar-sticky-folder-children'))
        .map(row =>
          (row.getAttribute('data-testid') ?? '').replace(
            /^(folder|project)-row-/,
            ''
          )
        )
    )
  return ids.map(id => projects.find(p => p.id === id)?.name ?? id)
}

const lastUiWrite = (page: Page) =>
  page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => ((window as any).__uiWrites ?? []).at(-1) ?? null
  )

async function openTree(page: Page) {
  await serveBackend(page)
  await ensureSidebarOpen(page)
  await expect(page.getByTestId(`folder-row-${zeta.id}`)).toBeVisible({
    timeout: 5000,
  })
}

test.describe('Projects sort (#186)', () => {
  test.use({
    viewport: { width: 1280, height: 720 },
    responseOverrides: overrides(),
  })

  test('starts in the manual order and sorts by name both ways', async ({
    mockPage,
  }) => {
    await openTree(mockPage)
    expect(await rootRows(mockPage)).toEqual([
      'Zeta Clients',
      'Alpha Labs',
      'Tools',
      'Mobile app',
    ])

    const trigger = mockPage.getByTestId('projects-sort-trigger')
    await expect(trigger).toHaveAccessibleName('Sort projects')
    await trigger.click()
    await expect(
      mockPage.getByRole('menuitemradio', { name: 'Manual' })
    ).toHaveAttribute('aria-checked', 'true')
    await mockPage.getByRole('menuitemradio', { name: 'Name' }).click()

    // Folders stay first; each group A → Z.
    await expect
      .poll(() => rootRows(mockPage))
      .toEqual(['Alpha Labs', 'Zeta Clients', 'Mobile app', 'Tools'])
    await expect(trigger).toHaveAccessibleName('Sort projects: Name, A → Z')
    await expect
      .poll(() => lastUiWrite(mockPage))
      .toMatchObject({ projects_sort: 'name', projects_sort_direction: 'asc' })

    await expect(mockPage.getByRole('menu')).toHaveCount(0)
    await trigger.click()
    await expect(
      mockPage.getByRole('menuitemradio', { name: 'Z → A' })
    ).toBeVisible()
    await mockPage.getByRole('menuitemradio', { name: 'Z → A' }).hover()
    await shot(mockPage, 'projects-sort-menu')
    await mockPage.getByRole('menuitemradio', { name: 'Z → A' }).click()
    await expect
      .poll(() => rootRows(mockPage))
      .toEqual(['Zeta Clients', 'Alpha Labs', 'Tools', 'Mobile app'])

    // Back to manual: the drag order, and no sort key written.
    await expect(mockPage.getByRole('menu')).toHaveCount(0)
    await trigger.click()
    await mockPage.getByRole('menuitemradio', { name: 'Manual' }).click()
    await expect
      .poll(() => rootRows(mockPage))
      .toEqual(['Zeta Clients', 'Alpha Labs', 'Tools', 'Mobile app'])
    await expect
      .poll(() => lastUiWrite(mockPage))
      .toMatchObject({ projects_sort: null })
  })
})

test.describe('Projects sort after a restart (#186)', () => {
  test.use({
    viewport: { width: 1280, height: 720 },
    responseOverrides: overrides({
      projects_sort: 'name',
      projects_sort_direction: 'desc',
    }),
  })

  test('restores the saved sort', async ({ mockPage }) => {
    await openTree(mockPage)
    await expect
      .poll(() => rootRows(mockPage))
      .toEqual(['Zeta Clients', 'Alpha Labs', 'Tools', 'Mobile app'])
    await expect(
      mockPage.getByTestId('projects-sort-trigger')
    ).toHaveAccessibleName('Sort projects: Name, Z → A')
  })
})

test.describe('Folder icon and color (#186)', () => {
  test.use({
    viewport: { width: 1280, height: 720 },
    responseOverrides: overrides(),
  })

  async function styleFolder(page: Page, capture = false) {
    await openTree(page)
    const row = page.getByTestId(`folder-row-${zeta.id}`)
    const glyph = row.getByTestId('folder-glyph')
    // Unset: the plain folder, as before.
    await expect(glyph).not.toHaveAttribute('data-color')
    await expect(glyph.locator('svg.lucide-folder')).toHaveCount(1)
    // A styled folder shows its icon in its color.
    const styled = page
      .getByTestId(`folder-row-${alpha.id}`)
      .getByTestId('folder-glyph')
    await expect(styled).toHaveAttribute('data-color', '#22C55E')
    // The Lucide icons load lazily; a cold dev server takes a while.
    await expect(styled.locator('svg.lucide-rocket')).toHaveCount(1, {
      timeout: 15_000,
    })

    await row.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Icon and Color…' }).click()
    const dialog = page.getByTestId('folder-style-dialog')
    await expect(dialog).toBeVisible()

    await dialog.getByRole('radio', { name: 'Blue' }).click()
    await expect(glyph).toHaveAttribute('data-color', '#3B82F6')

    await dialog.getByRole('button', { name: 'Icon' }).click()
    await page
      .getByRole('button', { name: 'building-2' })
      .first()
      .click({ timeout: 15_000 })
    await expect(glyph).toHaveAttribute('data-icon', 'building-2')
    await expect(glyph.locator('svg.lucide-building-2')).toHaveCount(1)
    await expect
      .poll(() =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        page.evaluate(() => (window as any).__styleWrites.at(-1))
      )
      .toEqual({ folderId: zeta.id, icon: 'building-2', color: '#3B82F6' })
    if (capture) await shot(page, 'folder-style-dialog')

    // The picker closes on the click. Radix drops its layer in an effect
    // cleanup, after the DOM is gone; until then the picker is still the top
    // layer and the dialog ignores Escape. The same cleanups move the focus
    // back to the picker's button, so wait for that.
    await expect(dialog.getByRole('button', { name: 'Icon' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    return glyph
  }

  test('sets an icon and a color from the folder menu in web access', async ({
    mockPage,
  }) => {
    await styleFolder(mockPage, true)
    await shot(mockPage, 'folder-icon-color')
  })

  test('sets an icon and a color in the desktop app', async ({ mockPage }) => {
    await asDesktopApp(mockPage)
    await styleFolder(mockPage)
  })
})

test.describe('Projects sort and folder style on a phone (#186)', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    responseOverrides: overrides(),
  })

  test('sorts the Home projects and shows folder icons', async ({
    mockPage,
  }) => {
    await mockPage.addStyleTag({
      content: '.tsqd-parent-container { display: none !important; }',
    })
    await mockPage.getByTestId('mobile-home-segment-projects').click()
    const list = mockPage.getByTestId('mobile-home-projects')
    const headings = list.locator('h3')
    await expect(headings).toHaveCount(3)
    await expect(headings.nth(0)).toContainText('Zeta Clients')

    const styled = mockPage
      .getByTestId(`mobile-project-group-${alpha.id}`)
      .getByTestId('folder-glyph')
    await expect(styled).toHaveAttribute('data-color', '#22C55E')

    await mockPage.getByTestId('projects-sort-trigger').click()
    await mockPage.getByRole('menuitemradio', { name: 'Name' }).click()
    await expect(headings.nth(0)).toContainText('Alpha Labs')
    await expect(headings.nth(1)).toContainText('Zeta Clients')
    await expect(
      mockPage
        .getByTestId('mobile-project-group-root')
        .getByRole('button')
        .first()
    ).toContainText('Mobile app')
    await shot(mockPage, 'projects-sort-phone')
  })
})
