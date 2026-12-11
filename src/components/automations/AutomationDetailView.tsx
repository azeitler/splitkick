import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import {
  ChevronLeft,
  Loader2,
  Pause,
  Pencil,
  Play,
  Repeat,
  Trash2,
  Zap,
} from 'lucide-react'
import { useNow } from '@/hooks/useNow'
import { useIsMobile } from '@/hooks/use-mobile'
import { confirmDeleteAutomation } from '@/lib/destructive-confirms'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  ToolbarContent,
  useHasWindowToolbar,
} from '@/components/toolbar/toolbar-slots'
import { ToolbarPaletteSearch } from '@/components/toolbar/ToolbarSearchField'
import { formatMessageTimestamp, formatRelativeTime } from '@/lib/relative-time'
import { navigateToSession } from '@/lib/navigate-to-session'
import { NEW_AUTOMATION_ID, openAutomationView } from '@/lib/automations-view'
import {
  automationsQueryKeys,
  createAutomation,
  deleteAutomation,
  runAutomation,
  setAutomationEnabled,
  updateAutomation,
  useAutomations,
} from '@/services/automations'
import { useAllSessions } from '@/services/chat'
import { useProjects, useWorktrees } from '@/services/projects'
import { useUIStore } from '@/store/ui-store'
import type { Automation, AutomationInput } from '@/types/automations'
import {
  sessionPlaces,
  type SessionPlace,
} from '@/components/schedules/ScheduleRuns'
import { AutomationEditor } from './AutomationEditor'
import { AutomationRunList } from './AutomationRuns'
import { RunAutomationDialog } from './RunAutomationDialog'
import {
  automationNextText,
  automationSettingsText,
  automationTriggerText,
  automationWorktreeText,
} from './automation-format'

/**
 * Start one run and say where it went. A new-worktree run waits for git,
 * so the toast shows progress until the session exists.
 */
export async function startAutomationRun(
  automation: Automation,
  params: Record<string, string>
): Promise<void> {
  const toastId = toast.loading(`Starting ${automation.name}`)
  try {
    const started = await runAutomation(automation.id, params)
    toast.success(`${automation.name} is running`, {
      id: toastId,
      description: 'In a new session.',
      action: {
        label: 'Open',
        onClick: () =>
          navigateToSession({
            projectId: started.project_id,
            worktreeId: started.worktree_id,
            sessionId: started.session_id,
          }),
      },
    })
  } catch (err) {
    toast.error(`Could not start ${automation.name}: ${err}`, { id: toastId })
  }
}

/**
 * One automation in the main area (#175), opened from the sidebar's
 * Automations tab: its settings and actions, then its runs, each with its
 * session and state. `NEW_AUTOMATION_ID` shows the form for a new one.
 */
export function AutomationDetailView({
  automationId,
}: {
  automationId: string
}) {
  const hasToolbar = useHasWindowToolbar()
  const isMobile = useIsMobile()
  const queryClient = useQueryClient()
  const { data: automations, isLoading } = useAutomations()
  const { data: sessions } = useAllSessions()
  const { data: projects } = useProjects()
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [asking, setAsking] = useState(false)
  const now = useNow()
  const places = useMemo(() => sessionPlaces(sessions), [sessions])
  const isNew = automationId === NEW_AUTOMATION_ID
  const automation = automations?.find(a => a.id === automationId)
  const { data: worktrees } = useWorktrees(
    automation?.target.project_id ?? null
  )

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: automationsQueryKeys.all }),
    [queryClient]
  )

  const act = useCallback(
    async (action: () => Promise<unknown>, failure: string) => {
      setBusy(true)
      try {
        await action()
        await refresh()
      } catch (err) {
        toast.error(`${failure}: ${err}`)
      } finally {
        setBusy(false)
      }
    },
    [refresh]
  )

  const openSession = useCallback(
    (place: SessionPlace) =>
      navigateToSession({
        projectId: place.projectId,
        worktreeId: place.worktreeId,
        sessionId: place.session.id,
      }),
    []
  )

  const close = () => useUIStore.getState().setActiveAutomationId(null)

  const toolbar = hasToolbar ? (
    <ToolbarContent
      title="Automations"
      subtitle={isNew ? 'New automation' : automation?.name}
      search={<ToolbarPaletteSearch />}
    />
  ) : null
  const back = isMobile ? (
    <div className="flex shrink-0 px-3 pt-2">
      <Button type="button" variant="ghost" size="sm" onClick={close}>
        <ChevronLeft className="size-4" aria-hidden="true" />
        Back
      </Button>
    </div>
  ) : null

  const page = (title: string, content: ReactNode) => (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      data-testid="automation-detail"
    >
      {toolbar}
      {back}
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
        {title && <h1 className="text-lg font-semibold">{title}</h1>}
        {content}
      </div>
    </div>
  )

  if (isNew) {
    return page(
      'New automation',
      <AutomationEditor
        onCancel={close}
        onSave={async (input: AutomationInput) => {
          const created = await createAutomation(input)
          await refresh()
          openAutomationView(created.id)
        }}
      />
    )
  }

  if (!automation) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
        data-testid="automation-detail"
      >
        {toolbar}
        {back}
        <Zap className="size-8" aria-hidden="true" />
        <p data-testid="automation-detail-missing">
          {isLoading ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              Loading automation
            </span>
          ) : (
            'This automation no longer exists.'
          )}
        </p>
      </div>
    )
  }

  if (editing) {
    return page(
      `Edit ${automation.name}`,
      <AutomationEditor
        automation={automation}
        onCancel={() => setEditing(false)}
        onSave={async input => {
          await updateAutomation(automation.id, input)
          await refresh()
          setEditing(false)
        }}
      />
    )
  }

  const repeats = automation.trigger.kind === 'cron'
  const paused = repeats && !automation.enabled
  const next = automationNextText(automation, now)
  const settings = automationSettingsText(automation)
  const project = projects?.find(p => p.id === automation.target.project_id)
  const worktree = automation.target.worktree
  const worktreeName =
    worktree.kind === 'worktree'
      ? worktrees?.find(w => w.id === worktree.worktree_id)?.name
      : undefined

  const runNow = () => {
    if (automation.params.length > 0) {
      setAsking(true)
    } else {
      void startAutomationRun(automation, {})
    }
  }

  return page(
    '',
    <>
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {repeats ? (
                <Repeat className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <Zap className="size-4 shrink-0 text-muted-foreground" />
              )}
              <h1 className="min-w-0 truncate text-lg font-semibold">
                {automation.name}
              </h1>
              {automation.origin === 'agent' && (
                <Badge variant="muted">Agent</Badge>
              )}
              {paused && <Badge variant="outline">Paused</Badge>}
              {automation.template?.executionMode === 'yolo' && (
                <Badge variant="outline">Yolo</Badge>
              )}
            </div>
            {automation.description && (
              <p className="text-sm text-muted-foreground">
                {automation.description}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              disabled={busy}
              onClick={runNow}
              data-testid="automation-run-now"
            >
              <Play />
              Run now
            </Button>
            {repeats && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  act(
                    () => setAutomationEnabled(automation.id, paused),
                    paused ? 'Failed to resume' : 'Failed to pause'
                  )
                }
              >
                {paused ? <Play /> : <Pause />}
                {paused ? 'Resume' : 'Pause'}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              <Pencil />
              Edit
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              aria-label="Delete"
              onClick={async () => {
                if (!(await confirmDeleteAutomation(automation.name))) return
                await act(async () => {
                  await deleteAutomation(automation.id)
                  close()
                }, 'Failed to delete')
              }}
            >
              <Trash2 />
            </Button>
          </div>
        </div>
        <p
          className="whitespace-pre-wrap rounded-lg border border-border bg-muted/40 p-3 font-mono text-sm"
          data-testid="automation-detail-prompt"
        >
          {automation.prompt}
        </p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Runs in</dt>
          <dd className="min-w-0">
            {project?.name ?? 'Unknown project'} ›{' '}
            {automationWorktreeText(automation, worktreeName)} › a new session
            each run
          </dd>
          <dt className="text-muted-foreground">Params</dt>
          <dd>
            {automation.params.length === 0
              ? 'None'
              : automation.params
                  .map(p =>
                    p.default !== undefined
                      ? `${p.name} (default: ${p.default})`
                      : p.name
                  )
                  .join(', ')}
          </dd>
          <dt className="text-muted-foreground">Repeat</dt>
          <dd>{automationTriggerText(automation)}</dd>
          {next && (
            <>
              <dt className="text-muted-foreground">Next</dt>
              <dd>{next}</dd>
            </>
          )}
          <dt className="text-muted-foreground">Settings</dt>
          <dd>{settings ?? 'The defaults for a new session'}</dd>
          <dt className="text-muted-foreground">Created</dt>
          <dd>
            {formatRelativeTime(automation.created_at_unix, now)} (
            {formatMessageTimestamp(automation.created_at_unix, now)})
          </dd>
        </dl>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">
          Runs
          {automation.history.length > 0 && (
            <span className="ml-1.5 font-normal text-muted-foreground">
              {automation.history.length}
            </span>
          )}
        </h2>
        <AutomationRunList
          key={automation.id}
          automation={automation}
          places={places}
          now={now}
          onOpenSession={openSession}
        />
      </section>
      {asking && (
        <RunAutomationDialog
          automation={automation}
          open
          onOpenChange={open => {
            if (!open) setAsking(false)
          }}
          onRun={params => {
            setAsking(false)
            void startAutomationRun(automation, params)
          }}
        />
      )}
    </>
  )
}
