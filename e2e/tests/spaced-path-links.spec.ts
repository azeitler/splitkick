import { test, expect, activateWorktree } from '../fixtures/tauri-mock'
import {
  createProject,
  createSession,
  createWorktree,
  mockPreferences,
  mockUIState,
} from '../fixtures/mock-data'

/**
 * Paths in inline code with spaces and dashes become links once the backend
 * finds them. An answer names a folder, then files inside it by short names;
 * the backend's search below the worktree finds those. Before, a ` - ` in a
 * name or a file name with spaces kept the code plain.
 */

const WORKTREE = '/tmp/e2e-spaced-links/.worktrees/notes'
const FOLDER = `${WORKTREE}/#Inbox/2026-12-07 Acme - Offer 42-A`
const FOLDERS = [`${WORKTREE}/#Inbox`, FOLDER]
const FILES = [
  `${FOLDER}/Mail to Acme.md`,
  `${FOLDER}/Attachments/Appendix 1 - Signed form.pdf`,
]

const REPLY = [
  'I am preparing the draft in `#Inbox/` now.',
  '',
  'The draft is in `#Inbox/2026-12-07 Acme - Offer 42-A/` and is ready.',
  '',
  '`Mail to Acme.md` (status DRAFT):',
  '',
  '`Attachments/Appendix 1 - Signed form.pdf` (one page).',
  '',
  'Not a path: `git commit -m notes/draft.md`, and `Mail to Acme` without an extension.',
].join('\n')

const project = createProject({ name: 'Notes' })
const session = createSession({ name: 'Draft', order: 0 })
const now = Math.floor(Date.now() / 1000)
session.messages = [
  {
    id: `${session.id}-m0`,
    session_id: session.id,
    role: 'user',
    content: 'Prepare the reply.',
    timestamp: now - 120,
    tool_calls: [],
  },
  {
    id: `${session.id}-m1`,
    session_id: session.id,
    role: 'assistant',
    content: REPLY,
    content_blocks: [{ type: 'text', text: REPLY }],
    timestamp: now - 60,
    tool_calls: [],
  },
]
const worktree = createWorktree(project.id, {
  name: 'notes',
  path: WORKTREE,
  sessions: [session],
})

test.use({
  viewport: { width: 1280, height: 800 },
  responseOverrides: {
    list_projects: [project],
    list_worktrees: [worktree],
    load_preferences: { ...mockPreferences, zoom_level: 100 },
    load_ui_state: {
      ...mockUIState,
      active_project_id: project.id,
      expanded_project_ids: [project.id],
    },
  },
})

test('names with spaces and dashes become links once found', async ({
  mockPage: page,
}) => {
  await page.evaluate(
    ({ folders, files, root }) => {
      const mock = (window as any).__JEAN_E2E_MOCK__
      const asked: string[] = ((window as any).__asked = [])
      // The real command: the candidates first, then a search below the
      // root for a path that ends with the reference.
      mock.invokeHandlers.resolve_file_reference = (args: {
        reference: string
        candidates: string[]
      }) => {
        asked.push(args.reference)
        const all = [...folders, ...files]
        const exact = args.candidates
          .map(c => c.replace(/\/$/, ''))
          .filter(c => all.includes(c))
        const tail = args.reference.replace(/\/$/, '')
        const found = exact.length
          ? exact
          : all.filter(p => p.startsWith(root) && p.endsWith(`/${tail}`))
        return {
          path: found[0] ?? null,
          candidates: found,
          searched: exact.length === 0,
          isDir: folders.includes(found[0] ?? ''),
        }
      }
    },
    { folders: FOLDERS, files: FILES, root: WORKTREE }
  )
  await page.evaluate(async () => {
    // Web Access on localhost, where the host may open the file manager.
    const env = await import('/src/lib/environment.ts')
    env.setNativeOpenAllowed(true)
    const mock = (window as any).__JEAN_E2E_MOCK__
    const opened: string[] = ((window as any).__opened = [])
    mock.invokeHandlers.open_path_in_default_app = (args: { path: string }) => {
      opened.push(args.path)
      return null
    }
  })

  await activateWorktree(page, 'notes')
  const modal = page.getByTestId('session-chat-modal-swipe')

  for (const name of [
    '#Inbox/',
    '#Inbox/2026-12-07 Acme - Offer 42-A/',
    'Mail to Acme.md',
    'Attachments/Appendix 1 - Signed form.pdf',
  ]) {
    await expect(modal.getByRole('link', { name, exact: true })).toBeVisible()
  }
  // A `#` at the start is part of the folder name, not a jump mark on the
  // page: the link is a folder link, and a click opens that folder.
  const inbox = modal.getByRole('link', { name: '#Inbox/', exact: true })
  await expect(inbox).toHaveAttribute('data-folder', '')
  await expect(inbox).not.toHaveAttribute('href', /^#/)
  const urlBefore = page.url()
  await inbox.click()
  await expect
    .poll(() => page.evaluate(() => (window as any).__opened as string[]))
    .toEqual([`${WORKTREE}/#Inbox`])
  expect(page.url()).toBe(urlBefore)

  // A command and words without an extension stay plain code, unasked.
  await expect(
    modal.getByRole('link', { name: 'git commit -m notes/draft.md' })
  ).toHaveCount(0)
  await expect(
    modal.getByRole('link', { name: 'Mail to Acme', exact: true })
  ).toHaveCount(0)
  const asked = await page.evaluate(() => (window as any).__asked as string[])
  expect(asked).not.toContain('git commit -m notes/draft.md')
  expect(asked).not.toContain('Mail to Acme')

  const dir = process.env.SPACED_LINKS_SHOT_DIR
  if (dir) {
    await modal.screenshot({
      path: `${dir}/spaced-path-links-${process.env.SPACED_LINKS_SHOT_STAMP}.png`,
    })
  }
})
