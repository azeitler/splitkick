/**
 * Notes about time the user did not see (#119, background mode):
 *
 * - "Resumed from background": the app ran with no window, and a main window
 *   is back. Lists the scheduled runs that ended meanwhile.
 * - "Runs continued while closed": the app quit, detached agent runs kept
 *   going (macOS Dock: "Running in Background"), and the app started again.
 *
 * See docs/developer/background-running.md.
 */
import { toast } from 'sonner'
import { PRODUCT_NAME } from '@/lib/build-info'
import { logger } from '@/lib/logger'
import { navigateToSession } from '@/lib/navigate-to-session'
import { formatRelativeTime } from '@/lib/relative-time'
import { invoke } from '@/lib/transport'

/** A scheduled run that ended while the app was in the background. */
export interface ResumedRun {
  title: string
  projectId: string
  worktreeId: string
  sessionId: string
}

/** `take_background_resume` (src-tauri/src/background.rs). */
export interface BackgroundResume {
  /** Unix seconds the app went to the background; null = it did not. */
  since: number | null
  runs: ResumedRun[]
}

/** `take_closed_run_recovery` (jean-core chat/run_log.rs). */
export interface ClosedRun {
  sessionId: string
  sessionName: string
  worktreeId: string
  /** True = ended while the app was closed; false = still running. */
  finished: boolean
}

/** How many runs a note lists by name; the rest are counted. */
const LISTED_RUNS = 3

function runs(count: number): string {
  return count === 1 ? '1 scheduled run' : `${count} scheduled runs`
}

function plainRuns(count: number): string {
  return count === 1 ? '1 run' : `${count} runs`
}

/** Title of the resumed note, or null when no run ended (nothing to say). */
export function resumedTitle(resume: BackgroundResume): string | null {
  if (resume.since === null || resume.runs.length === 0) return null
  return `Resumed from background: ${runs(resume.runs.length)} finished while the window was closed`
}

/** "In the background since 2h ago (14:05)". */
export function sinceText(since: number, now = Date.now()): string {
  const at = new Date(since * 1000)
  const clock = at.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
  return `In the background since ${formatRelativeTime(since, now)} (${clock})`
}

/** Title of the closed-runs note, or null when no run continued. */
export function closedRunsTitle(closed: ClosedRun[]): string | null {
  if (closed.length === 0) return null
  return `${plainRuns(closed.length)} continued while ${PRODUCT_NAME} was closed`
}

export function closedRunsDetail(closed: ClosedRun[]): string {
  const finished = closed.filter(run => run.finished).length
  const running = closed.length - finished
  const parts: string[] = []
  if (finished > 0) parts.push(`${finished} finished`)
  if (running > 0) parts.push(`${running} still running`)
  return parts.join(', ')
}

function RunLinks({ items }: { items: { label: string; open: () => void }[] }) {
  const shown = items.slice(0, LISTED_RUNS)
  const more = items.length - shown.length
  return (
    <span className="flex flex-col items-start gap-0.5">
      {shown.map((item, index) => (
        <button
          key={index}
          type="button"
          className="max-w-full truncate text-left underline underline-offset-2 hover:text-foreground"
          onClick={item.open}
        >
          {item.label}
        </button>
      ))}
      {more > 0 && <span>and {more} more</span>}
    </span>
  )
}

export function showResumedNote(resume: BackgroundResume): void {
  const title = resumedTitle(resume)
  if (!title || resume.since === null) return
  logger.info('Resumed from background', { runs: resume.runs.length })
  toast.info(title, {
    duration: 20_000,
    description: (
      <span className="flex flex-col gap-1">
        <span>{sinceText(resume.since)}</span>
        <RunLinks
          items={resume.runs.map(run => ({
            label: run.title,
            open: () =>
              navigateToSession({
                projectId: run.projectId,
                worktreeId: run.worktreeId,
                sessionId: run.sessionId,
              }),
          }))}
        />
      </span>
    ),
  })
}

/** A closed run knows its worktree, not its project: look that up on click. */
async function openClosedRun(run: ClosedRun): Promise<void> {
  try {
    const worktree = await invoke<{ project_id: string }>('get_worktree', {
      worktreeId: run.worktreeId,
    })
    navigateToSession({
      projectId: worktree.project_id,
      worktreeId: run.worktreeId,
      sessionId: run.sessionId,
    })
  } catch (error) {
    toast.error(`Could not open the session: ${error}`)
  }
}

export function showClosedRunsNote(closed: ClosedRun[]): void {
  const title = closedRunsTitle(closed)
  if (!title) return
  logger.info('Runs continued while closed', { runs: closed.length })
  toast.info(title, {
    duration: 20_000,
    description: (
      <span className="flex flex-col gap-1">
        <span>{closedRunsDetail(closed)}</span>
        <RunLinks
          items={closed.map(run => ({
            label: `${run.sessionName || 'Session'}${run.finished ? '' : ' (running)'}`,
            open: () => void openClosedRun(run),
          }))}
        />
      </span>
    ),
  })
}
