import { useCallback, useMemo, useState } from 'react'
import { Check, ChevronDown, Plus } from 'lucide-react'
import {
  SessionShortcutRows,
  type SessionShortcut,
} from '@/components/chat/SessionShortcutRows'
import { NewSessionButtonMenuContent } from '@/components/chat/NewSessionButtonMenu'
import {
  statusConfig,
  type SessionCardData,
  type StatusGroup,
} from '@/components/chat/session-card-utils'
import { getSessionActivityTimestamp } from '@/components/projects/worktree-sort-utils'
import {
  ScheduledRunGroupHeader,
  ScheduledRunsGroup,
} from '@/components/projects/ScheduledRunsGroup'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { StatusIndicator } from '@/components/ui/status-indicator'
import {
  isScheduledRunSession,
  splitScheduledRuns,
} from '@/lib/scheduled-run-sessions'
import { cn } from '@/lib/utils'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore } from '@/store/ui-store'
import { isBaseSession, type Worktree } from '@/types/projects'

/** One worktree of the canvas, in the canvas' order and grouping. */
export interface MobileWorktreeSection {
  worktree: Worktree
  /** The sessions in status-group order. */
  cards: SessionCardData[]
  /** The same sessions grouped by status (`groupCardsByStatus`). */
  groups: StatusGroup[]
  isPending?: boolean
}

/** The switcher shows a filter field above this many worktrees. */
export const WORKTREE_FILTER_THRESHOLD = 6

/** Groups whose state the worktree's dot shows; settled groups read as idle,
 *  as the sidebar's worktree dot does. */
const DOT_GROUPS: ReadonlySet<StatusGroup['key']> = new Set([
  'waiting',
  'inProgress',
  'review',
])

function latestActivity(section: MobileWorktreeSection): number {
  return section.cards.reduce(
    (latest, card) =>
      Math.max(latest, getSessionActivityTimestamp(card.session)),
    0
  )
}

/**
 * The worktree a project opens on, on the phone.
 *
 * 1. The worktree of the project's last opened session
 *    (`lastOpenedPerProject`). Opening a session and the switcher write it,
 *    and the desktop canvas restores the same worktree.
 * 2. Else the worktree with the newest session activity.
 * 3. Else the base worktree, else the first one.
 */
export function pickMobileWorktreeId(
  sections: MobileWorktreeSection[],
  lastOpenedWorktreeId: string | null
): string | null {
  if (
    lastOpenedWorktreeId &&
    sections.some(section => section.worktree.id === lastOpenedWorktreeId)
  ) {
    return lastOpenedWorktreeId
  }
  let newest: MobileWorktreeSection | null = null
  let newestAt = 0
  for (const section of sections) {
    const at = latestActivity(section)
    if (at > newestAt) {
      newest = section
      newestAt = at
    }
  }
  if (newest) return newest.worktree.id
  const base = sections.find(section => isBaseSession(section.worktree))
  return (base ?? sections[0])?.worktree.id ?? null
}

/**
 * The active worktree of the phone's project view, and the switch to another.
 *
 * A switch writes the same state as a selection on the desktop canvas
 * (`selectWorktree`, the worktree path) and `lastOpenedPerProject`, which is
 * persisted. A worktree without sessions cannot go there (the entry names a
 * session), so a pick of one is kept locally until the next real open.
 */
export function useMobileActiveWorktree(
  projectId: string,
  sections: MobileWorktreeSection[]
) {
  const lastOpenedWorktreeId = useChatStore(
    state => state.lastOpenedPerProject[projectId]?.worktreeId ?? null
  )
  // Only a worktree without sessions is picked locally; every other switch
  // goes through `lastOpenedPerProject`. A session opened anywhere in the
  // project (it changes the entry) ends the local pick.
  const [pickedId, setPickedId] = useState<string | null>(null)
  const [seenLastOpened, setSeenLastOpened] = useState(lastOpenedWorktreeId)
  if (seenLastOpened !== lastOpenedWorktreeId) {
    setSeenLastOpened(lastOpenedWorktreeId)
    setPickedId(null)
  }

  const ready = useMemo(
    () => sections.filter(section => !section.isPending),
    [sections]
  )
  const activeId =
    pickedId && ready.some(section => section.worktree.id === pickedId)
      ? pickedId
      : pickMobileWorktreeId(ready, lastOpenedWorktreeId)
  const active = ready.find(section => section.worktree.id === activeId) ?? null

  const select = useCallback(
    (section: MobileWorktreeSection) => {
      const { worktree } = section
      useProjectsStore.getState().selectWorktree(worktree.id)
      const chat = useChatStore.getState()
      chat.registerWorktreePath(worktree.id, worktree.path)
      const sessionId =
        chat.activeSessionIds[worktree.id] ?? section.cards[0]?.session.id
      if (sessionId) {
        chat.setLastOpenedForProject(projectId, worktree.id, sessionId)
      }
      setPickedId(sessionId ? null : worktree.id)
    },
    [projectId]
  )

  return { active, ready, select }
}

function WorktreeDot({ section }: { section: MobileWorktreeSection }) {
  const top = section.groups.find(group => DOT_GROUPS.has(group.key))
  const config = statusConfig[top?.cards[0]?.status ?? 'idle']
  return (
    <StatusIndicator
      status={config.indicatorStatus}
      variant={config.indicatorVariant}
      label={config.label}
      className="size-2 shrink-0"
    />
  )
}

function sessionCountLabel(count: number): string {
  return `${count} session${count === 1 ? '' : 's'}`
}

function matchesFilter(worktree: Worktree, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return (
    worktree.name.toLowerCase().includes(q) ||
    worktree.branch.toLowerCase().includes(q)
  )
}

/**
 * The Worktrees segment of a project on the phone: a header card for the
 * active worktree, a dropdown under it to switch, and that worktree's sessions
 * in the desktop's status groups.
 */
export function MobileWorktreeView({
  projectId,
  sections,
  active,
  onSelect,
  canCreateWorktree,
  onOpenSession,
}: {
  projectId: string
  /** The ready worktrees, in the canvas order (base first). */
  sections: MobileWorktreeSection[]
  active: MobileWorktreeSection
  onSelect: (section: MobileWorktreeSection) => void
  /** False for a plain project, which has no worktrees (#93). */
  canCreateWorktree: boolean
  onOpenSession: (worktree: Worktree, sessionId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const showFilter = sections.length > WORKTREE_FILTER_THRESHOLD
  const listed = showFilter
    ? sections.filter(section => matchesFilter(section.worktree, query))
    : sections
  const { worktree } = active

  const handleOpenChange = useCallback((next: boolean) => {
    setOpen(next)
    if (!next) setQuery('')
  }, [])

  return (
    <div className="flex flex-col" data-testid="mobile-worktree-view">
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-testid="mobile-worktree-header"
            data-worktree-id={worktree.id}
            aria-label={`Worktree ${worktree.name}, switch worktree`}
            className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-border/60 bg-muted/30 px-4 py-2.5 text-left active:bg-muted/60"
          >
            <WorktreeDot section={active} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-base font-semibold">
                {worktree.name}
              </span>
              <span className="truncate font-mono text-xs text-muted-foreground">
                {worktree.branch} · {sessionCountLabel(active.cards.length)}
              </span>
            </span>
            <ChevronDown
              className={cn(
                'size-4 shrink-0 text-muted-foreground transition-transform',
                open && 'rotate-180'
              )}
              aria-hidden="true"
            />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          // Typing in the filter must not move focus to the first option.
          onOpenAutoFocus={event => event.preventDefault()}
          data-testid="mobile-worktree-switcher"
          className="w-[var(--radix-popover-trigger-width)] overflow-hidden rounded-xl p-0"
        >
          {showFilter && (
            <div className="border-b border-border/60 p-2">
              <Input
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="Filter worktrees"
                aria-label="Filter worktrees"
                name="worktree-filter"
                className="h-11"
              />
            </div>
          )}
          <div
            role="listbox"
            aria-label="Worktrees"
            className="max-h-[55dvh] overflow-y-auto"
          >
            {listed.map(section => {
              const selected = section.worktree.id === worktree.id
              const isBase = isBaseSession(section.worktree)
              return (
                <button
                  key={section.worktree.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-testid={`mobile-worktree-option-${section.worktree.id}`}
                  onClick={() => {
                    if (!selected) onSelect(section)
                    handleOpenChange(false)
                  }}
                  className={cn(
                    'flex min-h-14 w-full items-center gap-3 border-b border-border/40 px-3 py-2 text-left last:border-b-0 active:bg-muted/60',
                    selected && 'bg-muted/40'
                  )}
                >
                  <span className="flex w-4 shrink-0 justify-center text-primary">
                    {selected && (
                      <Check className="size-4" aria-hidden="true" />
                    )}
                  </span>
                  <WorktreeDot section={section} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium">
                      {section.worktree.name}
                    </span>
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {section.worktree.branch}
                      {isBase && ' · base'}
                    </span>
                  </span>
                  <span
                    className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground"
                    aria-label={sessionCountLabel(section.cards.length)}
                  >
                    {section.cards.length}
                  </span>
                </button>
              )
            })}
            {listed.length === 0 && (
              <p className="px-4 py-3 text-sm text-muted-foreground">
                No worktrees match
              </p>
            )}
          </div>
          {canCreateWorktree && (
            <button
              type="button"
              data-testid="mobile-worktree-new"
              onClick={() => {
                handleOpenChange(false)
                useProjectsStore.getState().selectProject(projectId)
                useUIStore.getState().setNewWorktreeModalOpen(true)
              }}
              className="flex min-h-12 w-full items-center justify-center gap-1.5 border-t border-border/60 text-sm font-medium text-primary active:bg-muted/60"
            >
              <Plus className="size-4" aria-hidden="true" />
              New worktree
            </button>
          )}
        </PopoverContent>
      </Popover>

      <MobileWorktreeSessions
        projectId={projectId}
        section={active}
        onOpen={sessionId => onOpenSession(worktree, sessionId)}
      />
    </div>
  )
}

/**
 * The sessions of the active worktree, at once: the desktop's status groups
 * (`groupCardsByStatus`, empty groups left out), then the collapsed
 * "Scheduled runs" group (#174).
 */
function MobileWorktreeSessions({
  projectId,
  section,
  onOpen,
}: {
  projectId: string
  section: MobileWorktreeSection
  onOpen: (sessionId: string) => void
}) {
  const { worktree } = section
  const toShortcut = (card: SessionCardData): SessionShortcut => ({
    sessionId: card.session.id,
    projectId,
    worktreeId: worktree.id,
    worktreePath: worktree.path,
    session: card.session,
    card,
    context: '',
    activityAt: getSessionActivityTimestamp(card.session),
  })
  const groups = section.groups
    .map(group => ({
      ...group,
      cards: group.cards.filter(card => !isScheduledRunSession(card.session)),
    }))
    .filter(group => group.cards.length > 0)
  const { runs } = splitScheduledRuns(section.cards)

  if (section.cards.length === 0) {
    return (
      <p
        className="px-2 py-8 text-center text-sm text-muted-foreground"
        data-testid="mobile-worktree-no-sessions"
      >
        No sessions
      </p>
    )
  }

  return (
    <div className="pt-1" data-testid={`worktree-sessions-${worktree.id}`}>
      {groups.map(group => (
        <section
          key={group.key}
          aria-label={group.title}
          data-testid={`mobile-session-group-${group.key}`}
        >
          <h3 className="flex items-center gap-2 px-2 pt-4 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            <StatusIndicator
              status={statusConfig[group.indicatorStatus].indicatorStatus}
              className="size-1.5 shrink-0"
            />
            <span className="flex-1">{group.title}</span>
            <span className="tabular-nums">{group.cards.length}</span>
          </h3>
          <div className="[&>button]:min-h-11">
            <SessionShortcutRows
              shortcuts={group.cards.map(toShortcut)}
              variant="canvas"
              layout="line"
              onOpen={shortcut => onOpen(shortcut.sessionId)}
            />
          </div>
        </section>
      ))}
      <ScheduledRunsGroup
        worktreeId={worktree.id}
        runs={runs}
        className="mt-3 min-h-11 px-2"
      >
        {runGroups =>
          runGroups.map(group => (
            <div key={group.scheduleId} className="[&>button]:min-h-11">
              <ScheduledRunGroupHeader group={group} className="px-2 pt-1" />
              <SessionShortcutRows
                shortcuts={group.cards.map(toShortcut)}
                variant="canvas"
                layout="line"
                onOpen={shortcut => onOpen(shortcut.sessionId)}
              />
            </div>
          ))
        }
      </ScheduledRunsGroup>
    </div>
  )
}

/**
 * "New session" under the phone's session list, always in view. A click opens
 * the new-session picker for the active worktree, as the canvas' ⌘T does; a
 * long press offers "New Session with Role…" (#109).
 */
export function MobileNewSessionBar({ worktree }: { worktree: Worktree }) {
  const openPicker = (intent: 'picker' | 'agent') =>
    useUIStore.getState().openNewSessionModeModal({
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      origin: 'canvas',
      intent,
    })

  return (
    <div
      className="shrink-0 border-t border-border/30 bg-background px-4 pt-3 pb-[max(0.75rem,var(--safe-area-bottom))]"
      data-testid="mobile-new-session-bar"
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <Button
            type="button"
            size="lg"
            className="h-12 w-full gap-2 rounded-xl text-base"
            data-testid="mobile-new-session"
            onClick={() => openPicker('picker')}
          >
            <Plus className="size-5" aria-hidden="true" />
            New session
          </Button>
        </ContextMenuTrigger>
        <NewSessionButtonMenuContent
          onNewAgentSession={() => openPicker('agent')}
        />
      </ContextMenu>
    </div>
  )
}
