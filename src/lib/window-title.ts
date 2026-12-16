/** Separator between title segments (U+203A). */
const SEPARATOR = ' › '

/**
 * Prefix of the main window while other app windows are open. The Servers
 * tab names the main window's backend "Local", and each connection window
 * puts its server name in the same place, so the Window menu reads
 * "Local › …", "Build server › …".
 */
export const MAIN_WINDOW_MARKER = 'Local'

/** What the main area shows, in the order `MainWindowContent` picks it. */
export type WindowView =
  /** A worktree's chat. Names may be missing while the data loads. */
  | {
      kind: 'worktree'
      projectName?: string | null
      worktreeName?: string | null
      branch?: string | null
      sessionName?: string | null
    }
  /** A project's canvas. */
  | { kind: 'project'; projectName?: string | null }
  /** An app-level page: Graphs, Servers, Reports, Archived and so on, with
   *  the open item's name when there is one. */
  | { kind: 'page'; section: string; name?: string | null }
  /** Home, or the tab whose panel shows next to it. */
  | { kind: 'home'; panel?: string | null }

export interface WindowTitleParts {
  /** First segment of app-level views, and the title when nothing is named. */
  productName: string
  view: WindowView
  /** Mobile shows only the project name, to fit the compact title bar. */
  isMobile: boolean
  /** Active remote connection name; null or undefined while the backend is local. */
  remoteName?: string | null
  /** This is the main window and other app windows are open. */
  markMain?: boolean
}

function viewSegments(view: WindowView, isMobile: boolean): string[] {
  switch (view.kind) {
    case 'worktree': {
      if (!view.projectName || !view.worktreeName) {
        return view.projectName ? [view.projectName] : []
      }
      if (isMobile) return [view.projectName]
      const branchSuffix =
        view.branch && view.branch !== view.worktreeName
          ? ` (${view.branch})`
          : ''
      return [
        view.projectName,
        `${view.worktreeName}${branchSuffix}`,
        ...(view.sessionName ? [view.sessionName] : []),
      ]
    }
    case 'project':
      // Mobile shows the project as a modal over its tabs; keep the app name.
      return view.projectName && !isMobile ? [view.projectName] : []
    case 'page':
      if (isMobile) return []
      return view.name ? [view.section, view.name] : [view.section]
    case 'home':
      if (isMobile) return []
      return [view.panel || 'Home']
  }
}

/**
 * Build the window title: `Instance › View`.
 *
 * - The view part names what the main area shows: `Project › Worktree
 *   (branch) › Session`, `Project`, `Servers › Build server`, `Home`.
 * - A connection window puts its remote name in front, so you always see
 *   which machine you drive. The main window puts {@link MAIN_WINDOW_MARKER}
 *   there, but only while another app window is open.
 * - Otherwise app-level views (Home, pages) start with the product name, and
 *   project views start with the project.
 */
export function formatWindowTitle({
  productName,
  view,
  isMobile,
  remoteName,
  markMain = false,
}: WindowTitleParts): string {
  const segments = viewSegments(view, isMobile)
  const prefix = remoteName || (markMain ? MAIN_WINDOW_MARKER : null)
  const appLevel = view.kind === 'home' || view.kind === 'page'

  if (prefix) return [prefix, ...segments].join(SEPARATOR)
  if (segments.length === 0) return productName
  return (appLevel ? [productName, ...segments] : segments).join(SEPARATOR)
}
