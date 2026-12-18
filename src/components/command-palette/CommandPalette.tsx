import { useEffect, useState, useCallback, useMemo } from 'react'
import { useUIStore } from '@/store/ui-store'
import { useCommandContext } from '@/hooks/use-command-context'
import { usePreferences } from '@/services/preferences'
import { useProjects, useAppDataDir } from '@/services/projects'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { isVisibleProject } from '@/types/projects'
import {
  useAllSessions,
  useSessionMessageSearch,
  useRemoteSessionSearch,
  MIN_SESSION_SEARCH_LEN,
} from '@/services/chat'
import { convertFileSrc, convertProjectFileSrc } from '@/lib/transport'
import { cn } from '@/lib/utils'
import { formatRelativeTime } from '@/lib/relative-time'
import { navigateToProject, navigateToSession } from '@/lib/navigate-to-session'
import { openReportView } from '@/lib/reports-view'
import { useReports } from '@/services/reports'
import { REPORT_KIND_ICON } from '@/components/reports/report-kind-icon'
import { getSessionStatus } from '@/components/unread/unread-utils'
import { getBackendIcon } from '@/components/ui/backend-label'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useIsMobile } from '@/hooks/use-mobile'
import { Kbd } from '@/components/ui/kbd'
import { Button } from '@/components/ui/button'
import { SetupBackupDialog } from '@/components/preferences/SetupBackupDialog'
import { buildSessionCommands, type SessionCommand } from './session-commands'
import { HighlightedText } from './highlight-matches'
import { SessionMarkGlyphs } from './SessionMarkGlyphs'
import {
  PINNED_KEYWORD,
  findExactConnections,
  findPinnedProjects,
  paletteFilter,
} from './pinned-results'
import { getAllCommands, executeCommand } from '@/lib/commands'
import { formatShortcutDisplay } from '@/types/keybindings'
import type { SessionSearchHit } from '@/types/chat'
import {
  Monitor,
  Server,
  Loader2,
  MessageSquareText,
  Laptop,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  LOCAL_CONNECTION_ID,
  getActiveConnectionId,
  getRemoteConnections,
  useRemoteConnections,
} from '@/lib/remote-connections'
import { activateConnection } from '@/lib/connection-windows'
import { reloadApp as reloadWebApp } from '@/lib/web-reload-log'
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
} from '@/components/ui/command'

type PaletteMode = 'quick' | 'sessions' | 'projects' | 'search' | 'devices'

const MODES: { id: PaletteMode; label: string }[] = [
  { id: 'quick', label: 'Quick' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'projects', label: 'Projects' },
  { id: 'search', label: 'Search messages' },
  { id: 'devices', label: 'Other devices' },
]

/** Both run a backend search, in parallel, and show their counts as pills. */
const isSearchMode = (mode: PaletteMode) =>
  mode === 'search' || mode === 'devices'

const PLACEHOLDERS: Record<PaletteMode, string> = {
  quick: 'Type a command or search...',
  sessions: 'Search sessions...',
  projects: 'Search projects...',
  search: 'Search across all session messages...',
  devices: 'Search sessions on your other devices...',
}

/** No cap on the dedicated Sessions tab — the whole point is to see them all. */
const ALL_SESSIONS_LIMIT = Number.POSITIVE_INFINITY

interface ProjectCommand {
  id: string
  label: string
  description?: string
  avatarUrl: string | null
  avatarFallback: string
  group: string
  keywords: string[]
  execute: () => void
}

interface ConnectionCommand {
  id: string
  connectionId: string
  label: string
  description: string
  local: boolean
  keywords: string[]
}

export function CommandPalette({
  reloadApp = () => reloadWebApp('palette'),
}: {
  reloadApp?: () => void
} = {}) {
  const commandPaletteOpen = useUIStore(state => state.commandPaletteOpen)
  const setCommandPaletteOpen = useUIStore(state => state.setCommandPaletteOpen)
  const sessionChatModalWorktreeId = useUIStore(
    state => state.sessionChatModalWorktreeId
  )
  const { data: preferences } = usePreferences()
  const commandContext = useCommandContext(preferences)
  const [search, setSearch] = useState('')
  // 'quick' filters loaded data instantly. 'search' runs a debounced backend
  // scan over message content, which is why it is a separate mode and not
  // another group in the same list.
  const [mode, setMode] = useState<PaletteMode>('quick')
  const isMobile = useIsMobile()
  const remoteConnections = useRemoteConnections()
  const activeConnectionId = getActiveConnectionId()

  // Fetch projects for dynamic commands
  const { data: projects = [] } = useProjects()
  const { data: appDataDir } = useAppDataDir()

  // Sessions across every project. The ['all-sessions'] cache is already kept
  // warm app-wide by the unread bell, so this dedupes onto the same key.
  const { data: allSessions } = useAllSessions(commandPaletteOpen)
  const sessionLabels = useChatStore(state => state.sessionLabels)
  // Reports (#176): listed while the user types, matched by title and tags.
  const { data: reports = [] } = useReports(commandPaletteOpen)

  // The session already on screen (inline chat, or the canvas session modal)
  const activeSessionId = useChatStore(state => {
    const worktreeId = state.activeWorktreeId ?? sessionChatModalWorktreeId
    return worktreeId ? (state.activeSessionIds[worktreeId] ?? null) : null
  })

  // Get project access timestamps for recency sorting
  const projectAccessTimestamps = useProjectsStore(
    state => state.projectAccessTimestamps
  )
  const selectedProjectId = useProjectsStore(state => state.selectedProjectId)

  const connectionCommands = useMemo((): ConnectionCommand[] => {
    const connections: ConnectionCommand[] = [
      {
        id: `switch-connection-${LOCAL_CONNECTION_ID}`,
        connectionId: LOCAL_CONNECTION_ID,
        label: 'Localhost',
        description: 'This device',
        local: true,
        keywords: ['connection', 'switch', 'local', 'localhost', 'device'],
      },
      ...remoteConnections.map(connection => ({
        id: `switch-connection-${connection.id}`,
        connectionId: connection.id,
        label: connection.name,
        description: connection.url,
        local: false,
        keywords: [
          'connection',
          'switch',
          'remote',
          connection.name.toLowerCase(),
          connection.url.toLowerCase(),
        ],
      })),
    ]

    return connections.filter(
      connection => connection.connectionId !== activeConnectionId
    )
  }, [activeConnectionId, remoteConnections])

  // Every keystroke would otherwise walk the run logs on disk.
  const debouncedQuery = useDebouncedValue(search, 250)
  // The searches run on every tab, so each tab's pill shows its real count
  // and Quick can list the message matches. Before, they ran only on the two
  // search tabs: Quick said "No results found." and the pill said 0 for text
  // that the messages do hold.
  const searching = commandPaletteOpen
  const { data: searchData, isFetching: isSearching } = useSessionMessageSearch(
    debouncedQuery,
    searching
  )
  const searchHits = searchData?.hits ?? []
  // Sessions from other devices' backups. Info only: they are not on this
  // device, so selecting one only says where it is.
  const backupEnabled = !!preferences?.session_backup_dir
  const [setupBackupOpen, setSetupBackupOpen] = useState(false)
  const { data: remoteSearchData, isFetching: isSearchingRemote } =
    useRemoteSessionSearch(debouncedQuery, searching && backupEnabled)
  const remoteHits = remoteSearchData?.hits ?? []
  const queryLongEnough = search.trim().length >= MIN_SESSION_SEARCH_LEN
  const tabResult: Partial<
    Record<PaletteMode, { count: number; truncated: boolean; busy: boolean }>
  > = queryLongEnough
    ? {
        search: {
          count: searchHits.length,
          truncated: !!searchData?.truncated,
          busy: isSearching,
        },
        ...(backupEnabled && {
          devices: {
            count: remoteHits.length,
            truncated: !!remoteSearchData?.truncated,
            busy: isSearchingRemote,
          },
        }),
      }
    : {}
  const highlightQuery = debouncedQuery.trim()

  // Sessions lead the palette: jumping back to a session is the most common
  // reason to open it, so an empty query still lists the most recent ones.
  const sessionCommands = useMemo(
    () =>
      buildSessionCommands({
        entries: allSessions?.entries ?? [],
        sessionLabels,
        query: search,
        excludeSessionId: activeSessionId,
      }),
    [allSessions, sessionLabels, search, activeSessionId]
  )

  // The Sessions tab lists every session, newest activity first, and leaves the
  // filtering to cmdk over the same haystack the Quick tab matches against.
  const allSessionCommands = useMemo(
    () =>
      mode === 'sessions'
        ? buildSessionCommands({
            entries: allSessions?.entries ?? [],
            sessionLabels,
            query: '',
            recentLimit: ALL_SESSIONS_LIMIT,
          })
        : [],
    [mode, allSessions, sessionLabels]
  )

  // Create dynamic project commands (sorted by last-accessed, most recent first).
  // Every project is listed, but the current one sorts last: the top of a switch
  // list should be where you would go, not where you already are.
  const projectCommands = useMemo((): ProjectCommand[] => {
    return projects
      .filter(p => !p.is_folder && isVisibleProject(p))
      .sort((a, b) => {
        if (a.id === selectedProjectId) return 1
        if (b.id === selectedProjectId) return -1
        const aTime = projectAccessTimestamps[a.id] ?? 0
        const bTime = projectAccessTimestamps[b.id] ?? 0
        return bTime - aTime
      })
      .map(project => ({
        id: `goto-project-${project.id}`,
        label: project.name,
        description: project.id === selectedProjectId ? 'Current' : 'Open',
        avatarUrl:
          project.avatar_path && appDataDir
            ? convertFileSrc(`${appDataDir}/${project.avatar_path}`)
            : project.default_avatar_path
              ? convertProjectFileSrc(project.default_avatar_path)
              : null,
        avatarFallback: project.name[0]?.toUpperCase() ?? '?',
        group: 'projects',
        keywords: ['project', 'switch', 'open', project.name.toLowerCase()],
        // Switching projects is usually a return to where you were, so the
        // last session there opens too; the canvas shows when there is none.
        // The Projects tab shows, so the revealed row can be seen (#60).
        execute: () =>
          navigateToProject(project.id, {
            openLastSession: true,
            showProjectsTab: true,
          }),
      }))
  }, [projects, appDataDir, projectAccessTimestamps, selectedProjectId])

  // Quick only: projects whose name equals or starts with the query jump above
  // every other result, so a project's first letters then Enter is the fastest
  // way to switch.
  const pinnedProjects = useMemo(
    () => (mode === 'quick' ? findPinnedProjects(projectCommands, search) : []),
    [mode, projectCommands, search]
  )

  // Quick only: a connection whose name equals the query goes to the very
  // top, so its name then Enter switches to it.
  const pinnedConnections = useMemo(
    () =>
      mode === 'quick' ? findExactConnections(connectionCommands, search) : [],
    [mode, connectionCommands, search]
  )
  const otherConnections = useMemo(() => {
    const pinned = new Set(pinnedConnections.map(command => command.id))
    return connectionCommands.filter(command => !pinned.has(command.id))
  }, [connectionCommands, pinnedConnections])

  // Get all available commands (memoized to prevent re-filtering on every render)
  const commandGroups = useMemo(() => {
    const staticCommands = getAllCommands(commandContext, search)

    // Filter project commands by search
    const searchLower = search.toLowerCase().trim()
    // A pinned project already sits at the top; listing it again here would
    // show the same row twice, and cmdk marks rows sharing a value as selected
    // together.
    const pinnedIds = new Set(pinnedProjects.map(cmd => cmd.id))
    const filteredProjectCommands = (
      searchLower
        ? projectCommands.filter(
            cmd =>
              cmd.label.toLowerCase().includes(searchLower) ||
              cmd.keywords.some(kw => kw.includes(searchLower))
          )
        : projectCommands
    ).filter(cmd => !pinnedIds.has(cmd.id))

    // Group static commands
    const staticGroups = staticCommands.reduce(
      (acc, command) => {
        const group = command.group || 'other'
        if (!acc[group]) acc[group] = []
        acc[group].push(command)
        return acc
      },
      {} as Record<string, typeof staticCommands>
    )

    return { staticGroups, projectCommands: filteredProjectCommands }
  }, [commandContext, search, projectCommands, pinnedProjects])

  // Handle command execution
  const handleCommandSelect = useCallback(
    async (commandId: string) => {
      setCommandPaletteOpen(false)
      setSearch('') // Clear search when closing

      // Check connection shortcuts before project and static commands
      const connectionCmd = connectionCommands.find(
        command => command.id === commandId
      )
      if (connectionCmd) {
        if (
          connectionCmd.connectionId !== LOCAL_CONNECTION_ID &&
          !getRemoteConnections().some(
            item => item.id === connectionCmd.connectionId
          )
        ) {
          commandContext.showToast('Remote connection not found.', 'error')
          return
        }
        // On the desktop this opens or focuses the connection's own window.
        // Web Access swaps the connection in place and reloads.
        try {
          await activateConnection(connectionCmd.connectionId, reloadApp)
        } catch (error) {
          commandContext.showToast(
            error instanceof Error ? error.message : String(error),
            'error'
          )
        }
        return
      }

      const result = await executeCommand(commandId, commandContext)

      if (!result.success && result.error) {
        commandContext.showToast(result.error, 'error')
      }
    },
    [commandContext, connectionCommands, reloadApp, setCommandPaletteOpen]
  )

  // Session and project rows are rendered by more than one tab, so they close
  // the palette themselves rather than being looked up by id in one list.
  const handleReportSelect = useCallback(
    (reportId: string) => {
      setCommandPaletteOpen(false)
      setSearch('')
      openReportView(reportId)
    },
    [setCommandPaletteOpen]
  )

  const handleSessionSelect = useCallback(
    (cmd: SessionCommand) => {
      setCommandPaletteOpen(false)
      setSearch('')
      navigateToSession(
        {
          projectId: cmd.projectId,
          worktreeId: cmd.worktreeId,
          sessionId: cmd.session.id,
        },
        // The tab stays when it lists the session; else Projects shows it.
        { showProjectsTab: true, keepTabThatListsSession: true }
      )
    },
    [setCommandPaletteOpen]
  )

  const handleProjectSelect = useCallback(
    (cmd: ProjectCommand) => {
      setCommandPaletteOpen(false)
      setSearch('')
      cmd.execute()
    },
    [setCommandPaletteOpen]
  )

  const handleSearchHitSelect = useCallback(
    (hit: SessionSearchHit) => {
      setCommandPaletteOpen(false)
      setSearch('')
      navigateToSession(
        {
          projectId: hit.project_id,
          worktreeId: hit.worktree_id,
          sessionId: hit.session_id,
        },
        // The tab stays when it lists the session; else Projects shows it.
        { showProjectsTab: true, keepTabThatListsSession: true }
      )
    },
    [setCommandPaletteOpen]
  )

  const handleRemoteHitSelect = useCallback((hit: SessionSearchHit) => {
    toast.info(`“${hit.session_name}” is on ${hit.device_name}`, {
      description: 'Open it on that device.',
    })
  }, [])

  // Tab cycles the mode, Shift+Tab cycles back. Jean already reads Tab as
  // "cycle a mode" in the chat input, and inside a dialog it would otherwise
  // only move focus.
  const handleInputKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key !== 'Tab' || event.metaKey || event.ctrlKey || event.altKey) {
      return
    }
    event.preventDefault()
    setMode(current => {
      const index = MODES.findIndex(item => item.id === current)
      const step = event.shiftKey ? MODES.length - 1 : 1
      return MODES[(index + step) % MODES.length]?.id ?? 'quick'
    })
  }, [])

  // Handle dialog open/close with search clearing
  const handleOpenChange = useCallback(
    (open: boolean) => {
      setCommandPaletteOpen(open)
      if (!open) {
        setSearch('') // Clear search when closing
        setMode('quick')
      }
    },
    [setCommandPaletteOpen]
  )

  // Keyboard shortcut handler
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        // A blocking dialog (the first session backup) must stay on top.
        if (document.querySelector('[data-blocking-dialog]')) return
        setCommandPaletteOpen(!commandPaletteOpen)
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [commandPaletteOpen, setCommandPaletteOpen])

  // The rows of the message matches. Quick shows them below its own results:
  // `forceMount` keeps them out of cmdk's filter, which knows only the names.
  const renderMessageHits = (forceMount = false) =>
    searchHits.map(hit => (
      <CommandItem
        key={hit.session_id}
        value={hit.session_id}
        forceMount={forceMount}
        onSelect={() => handleSearchHitSelect(hit)}
        className="items-start"
      >
        <MessageSquareText className="mt-0.5 size-4 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <HighlightedText
              text={hit.session_name}
              query={highlightQuery}
              className="truncate leading-snug"
            />
            <SessionMarkGlyphs
              sessionId={hit.session_id}
              sessionName={hit.session_name}
              projectId={hit.project_id}
            />
          </span>
          <HighlightedText
            text={hit.snippet}
            query={highlightQuery}
            className="truncate text-xs leading-snug text-muted-foreground"
          />
          <span className="truncate text-[11px] leading-snug text-muted-foreground/70">
            {hit.project_name} · {hit.worktree_name}
            {hit.match_count > 1 && ` · ${hit.match_count} matches`}
          </span>
        </div>
        <span className="ml-2 shrink-0 self-center text-xs text-muted-foreground">
          {formatRelativeTime(hit.updated_at)}
        </span>
      </CommandItem>
    ))

  return (
    <>
      <CommandDialog
        open={commandPaletteOpen}
        onOpenChange={handleOpenChange}
        title="Command Palette"
        description="Type a command or search..."
        // Phone: below the status bar or notch, and between the side insets
        // of a turned phone.
        className="top-[max(1rem,calc(var(--safe-area-top)_+_0.5rem))] max-w-[calc(100%_-_2rem_-_var(--safe-area-left)_-_var(--safe-area-right))] translate-y-0 sm:top-[max(10vh,calc(var(--safe-area-top)_+_0.5rem))] sm:max-w-[min(42rem,calc(100%_-_2rem_-_var(--safe-area-left)_-_var(--safe-area-right)))]"
        disablePointerSelection
        // The search tabs go to the backend; every other tab filters loaded data.
        shouldFilter={!isSearchMode(mode)}
        filter={paletteFilter}
        // Up on the first row wraps to the last one (and Down back to the top)
        loop
      >
        <CommandInput
          placeholder={PLACEHOLDERS[mode]}
          value={search}
          onValueChange={setSearch}
          onKeyDown={handleInputKeyDown}
        />

        <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1.5">
          {MODES.map(item => {
            const result = tabResult[item.id]
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setMode(item.id)}
                className={cn(
                  'shrink-0 rounded-md px-3 py-2 md:px-2 md:py-1 text-xs transition-colors',
                  // Room for the result-count pill.
                  'inline-flex items-center gap-1.5',
                  mode === item.id
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:bg-accent/50'
                )}
              >
                {item.label}
                {result && (
                  <span
                    data-testid={`palette-pill-${item.id}`}
                    className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-muted px-1 text-[10px] tabular-nums text-muted-foreground"
                  >
                    {result.busy ? (
                      <Loader2 className="size-2.5 animate-spin" />
                    ) : (
                      `${result.count}${result.truncated ? '+' : ''}`
                    )}
                  </span>
                )}
              </button>
            )
          })}
          {!isMobile && (
            <Kbd
              className="ml-auto h-4 px-1 text-[10px] opacity-70"
              title="Switch mode"
            >
              Tab
            </Kbd>
          )}
        </div>
        {/* Phone: the list ends above the home indicator, and above the soft
            keyboard (--app-height is the visible height in web access). The
            11.5rem are the input, the two tab rows and the margins; a wide
            screen (a turned phone too) has one tab row and its top offset. */}
        <CommandList className="max-h-[calc(var(--app-height,100dvh)_-_var(--safe-area-top)_-_var(--safe-area-bottom)_-_11.5rem)] sm:max-h-[min(640px,65dvh,calc(var(--app-height,100dvh)_-_10vh_-_var(--safe-area-top)_-_var(--safe-area-bottom)_-_8rem))]">
          {mode === 'quick' && !(queryLongEnough && searchHits.length > 0) && (
            <CommandEmpty>
              {queryLongEnough && isSearching ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  Searching messages
                </span>
              ) : (
                'No results found.'
              )}
            </CommandEmpty>
          )}
          {mode === 'sessions' && (
            <CommandEmpty>
              {search.trim()
                ? `No sessions match “${search.trim()}”.`
                : 'No sessions yet.'}
            </CommandEmpty>
          )}
          {mode === 'projects' && (
            <CommandEmpty>
              {search.trim()
                ? `No projects match “${search.trim()}”.`
                : 'No projects yet.'}
            </CommandEmpty>
          )}

          {mode === 'search' && (
            <>
              {search.trim().length < MIN_SESSION_SEARCH_LEN ? (
                <div className="py-6 text-center text-sm text-muted-foreground">
                  Type at least {MIN_SESSION_SEARCH_LEN} characters to search
                  message content.
                </div>
              ) : searchHits.length === 0 && !isSearching ? (
                <div className="py-6 text-center text-sm text-muted-foreground">
                  No messages match “{search.trim()}”.
                </div>
              ) : (
                <>
                  {searchHits.length > 0 && (
                    <CommandGroup
                      heading={
                        searchData?.truncated
                          ? `Messages (first ${searchHits.length})`
                          : 'Messages'
                      }
                    >
                      {renderMessageHits()}
                    </CommandGroup>
                  )}
                </>
              )}
            </>
          )}

          {mode === 'devices' && (
            <>
              {!backupEnabled ? (
                <div className="mx-3 my-4 flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-6 text-center">
                  <Laptop className="size-6 text-muted-foreground" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium">
                      Search your other devices
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Each device backs up its sessions into one synced folder
                      (iCloud Drive, Syncthing, Nextcloud, Dropbox). Then every
                      device can search them all.
                    </p>
                  </div>
                  <Button
                    onClick={() => {
                      setCommandPaletteOpen(false)
                      setSetupBackupOpen(true)
                    }}
                  >
                    Setup Backup
                  </Button>
                </div>
              ) : search.trim().length < MIN_SESSION_SEARCH_LEN ? (
                <div className="py-6 text-center text-sm text-muted-foreground">
                  Type at least {MIN_SESSION_SEARCH_LEN} characters to search
                  your other devices.
                </div>
              ) : remoteHits.length === 0 && !isSearchingRemote ? (
                <div className="py-6 text-center text-sm text-muted-foreground">
                  No sessions on other devices match “{search.trim()}”.
                </div>
              ) : (
                <>
                  {remoteHits.length > 0 && (
                    <CommandGroup
                      heading={
                        remoteSearchData?.truncated
                          ? `Other devices (first ${remoteHits.length})`
                          : 'Other devices'
                      }
                    >
                      {remoteHits.map(hit => (
                        <CommandItem
                          key={`${hit.instance_id}:${hit.session_id}`}
                          value={`remote:${hit.instance_id}:${hit.session_id}`}
                          onSelect={() => handleRemoteHitSelect(hit)}
                          className="items-start"
                        >
                          <Laptop className="mt-0.5 size-4 shrink-0" />
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <HighlightedText
                              text={hit.session_name}
                              query={highlightQuery}
                              className="truncate leading-snug"
                            />
                            {hit.snippet && (
                              <HighlightedText
                                text={hit.snippet}
                                query={highlightQuery}
                                className="truncate text-xs leading-snug text-muted-foreground"
                              />
                            )}
                            <span className="truncate text-[11px] leading-snug text-muted-foreground/70">
                              {hit.device_name} · {hit.project_name}
                              {hit.worktree_name && ` · ${hit.worktree_name}`}
                              {hit.match_count > 1 &&
                                ` · ${hit.match_count} matches`}
                            </span>
                          </div>
                          <span className="ml-2 shrink-0 self-center text-xs text-muted-foreground">
                            {formatRelativeTime(hit.updated_at)}
                          </span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  )}
                </>
              )}
            </>
          )}

          {/* A connection named exactly like the query outranks everything */}
          {mode === 'quick' && pinnedConnections.length > 0 && (
            <CommandGroup heading="Go to Connection">
              {pinnedConnections.map(command =>
                renderConnectionRow(command, handleCommandSelect, {
                  pinned: true,
                })
              )}
            </CommandGroup>
          )}

          {/* Exact or prefix project matches outrank everything while typing */}
          {mode === 'quick' && pinnedProjects.length > 0 && (
            <CommandGroup heading="Go to Project">
              {pinnedProjects.map(cmd =>
                renderProjectRow(cmd, handleProjectSelect, { pinned: true })
              )}
            </CommandGroup>
          )}

          {/* Sessions lead: with no query these are the most recent ones */}
          {mode === 'quick' && sessionCommands.length > 0 && (
            <CommandGroup
              heading={search.trim() ? 'Sessions' : 'Recent Sessions'}
            >
              {sessionCommands.map(cmd =>
                renderSessionRow(cmd, handleSessionSelect)
              )}
            </CommandGroup>
          )}

          {/* The whole list, uncapped and unmixed with commands */}
          {mode === 'sessions' && (
            <CommandGroup heading="Sessions">
              {allSessionCommands.map(cmd =>
                renderSessionRow(cmd, handleSessionSelect)
              )}
            </CommandGroup>
          )}

          {mode === 'projects' && (
            <CommandGroup heading="Projects">
              {projectCommands.map(cmd =>
                renderProjectRow(cmd, handleProjectSelect)
              )}
            </CommandGroup>
          )}

          {/* Projects follow, so CMD+K -> down-arrow still reaches them fast */}
          {mode === 'quick' && commandGroups.projectCommands.length > 0 && (
            <CommandGroup heading="Projects">
              {commandGroups.projectCommands.map(cmd =>
                renderProjectRow(cmd, handleProjectSelect)
              )}
            </CommandGroup>
          )}

          {mode === 'quick' && otherConnections.length > 0 && (
            <CommandGroup heading="Connections">
              {otherConnections.map(command =>
                renderConnectionRow(command, handleCommandSelect)
              )}
            </CommandGroup>
          )}

          {mode === 'quick' && search.trim() && reports.length > 0 && (
            <CommandGroup heading="Reports" data-testid="palette-reports">
              {reports.map(report => {
                const Icon = REPORT_KIND_ICON[report.kind]
                return (
                  <CommandItem
                    key={report.id}
                    value={`report ${report.title} ${report.tags.join(' ')} ${report.id}`}
                    onSelect={() => handleReportSelect(report.id)}
                    className="items-start"
                  >
                    <Icon className="mt-0.5 size-4 shrink-0" />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate leading-snug">
                        {report.title}
                      </span>
                      <span className="truncate text-xs leading-snug text-muted-foreground">
                        Report · v{report.versions.at(-1)?.version ?? 1}
                        {report.tags.length
                          ? ` · ${report.tags.join(', ')}`
                          : ''}
                      </span>
                    </div>
                  </CommandItem>
                )
              })}
            </CommandGroup>
          )}

          {/* Static command groups */}
          {mode === 'quick' &&
            Object.entries(commandGroups.staticGroups).map(
              ([groupName, groupCommands]) => (
                <CommandGroup
                  key={groupName}
                  heading={getGroupLabel(groupName)}
                >
                  {groupCommands.map(command => (
                    <CommandItem
                      key={command.id}
                      value={`${command.id} ${command.label} ${command.description ?? ''} ${command.keywords?.join(' ') ?? ''}`}
                      onSelect={() => handleCommandSelect(command.id)}
                      className="items-start"
                    >
                      {command.icon && (
                        <command.icon className="mt-0.5 size-4 shrink-0" />
                      )}
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate leading-snug">
                          {command.label}
                        </span>
                        {command.description && (
                          <span className="text-xs leading-snug text-muted-foreground">
                            {command.description}
                          </span>
                        )}
                      </div>
                      {command.shortcut && (
                        <CommandShortcut className="self-center">
                          {formatShortcutDisplay(command.shortcut)}
                        </CommandShortcut>
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              )
            )}

          {mode === 'quick' && queryLongEnough && searchHits.length > 0 && (
            <CommandGroup
              forceMount
              heading={
                searchData?.truncated
                  ? `In messages (first ${searchHits.length})`
                  : 'In messages'
              }
              data-testid="palette-quick-messages"
            >
              {renderMessageHits(true)}
            </CommandGroup>
          )}
        </CommandList>
      </CommandDialog>
      {/* Outside the palette, so it stays open after the palette closes. */}
      <SetupBackupDialog
        open={setupBackupOpen}
        onOpenChange={setSetupBackupOpen}
      />
    </>
  )
}

/**
 * One session row, shared by the Quick tab and the Sessions tab.
 *
 * A plain render helper rather than a component: the backend icon is resolved
 * per row, and resolving a component inside a component body is exactly what
 * "no components during render" forbids.
 */
function renderSessionRow(
  cmd: SessionCommand,
  onSelect: (cmd: SessionCommand) => void
) {
  const BackendIcon = getBackendIcon(cmd.session.backend ?? 'claude')
  const status = getSessionStatus(cmd.session)
  const StatusIcon = status?.icon
  const activityAt = cmd.session.last_message_at ?? cmd.session.updated_at

  return (
    <CommandItem
      key={cmd.id}
      value={cmd.searchValue}
      onSelect={() => onSelect(cmd)}
      className="items-start"
    >
      <BackendIcon className="mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate leading-snug">{cmd.label}</span>
          <SessionMarkGlyphs
            sessionId={cmd.session.id}
            sessionName={cmd.label}
            projectId={cmd.projectId}
          />
        </span>
        <span className="truncate text-xs leading-snug text-muted-foreground">
          {cmd.description}
        </span>
      </div>
      <div className="ml-2 flex shrink-0 items-center gap-1.5 self-center">
        {StatusIcon && (
          <StatusIcon
            className={cn('size-3.5', status?.className)}
            aria-label={status?.label}
          />
        )}
        {activityAt ? (
          <span className="text-xs text-muted-foreground">
            {formatRelativeTime(activityAt)}
          </span>
        ) : null}
      </div>
    </CommandItem>
  )
}

/**
 * One project row, shared by the Quick tab and the Projects tab.
 *
 * `pinned` tags the row so `paletteFilter` scores it at the top, which is what
 * keeps the "Go to Project" group first once cmdk starts sorting by score.
 */
function renderProjectRow(
  cmd: ProjectCommand,
  onSelect: (cmd: ProjectCommand) => void,
  { pinned = false }: { pinned?: boolean } = {}
) {
  return (
    <CommandItem
      key={cmd.id}
      value={`${cmd.label} ${cmd.description ?? ''} ${cmd.keywords.join(' ')}`}
      keywords={pinned ? [PINNED_KEYWORD] : undefined}
      onSelect={() => onSelect(cmd)}
      className="items-start"
    >
      {cmd.avatarUrl ? (
        <img
          src={cmd.avatarUrl}
          alt={cmd.label}
          className="mt-0.5 size-4 shrink-0 rounded object-cover"
        />
      ) : (
        <div className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded bg-muted-foreground/20">
          <span className="text-[10px] font-medium uppercase">
            {cmd.avatarFallback}
          </span>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate leading-snug">{cmd.label}</span>
        {cmd.description && (
          <span className="text-xs leading-snug text-muted-foreground">
            {cmd.description}
          </span>
        )}
      </div>
    </CommandItem>
  )
}

// Helper function to get readable group labels
function getGroupLabel(groupName: string): string {
  switch (groupName) {
    case 'navigation':
      return 'Navigation'
    case 'settings':
      return 'Settings'
    case 'window':
      return 'Window'
    case 'notification':
      return 'Notifications'
    case 'github':
      return 'GitHub'
    case 'sessions':
      return 'Session Actions'
    case 'other':
      return 'Other'
    default:
      return groupName.charAt(0).toUpperCase() + groupName.slice(1)
  }
}

function renderConnectionRow(
  command: ConnectionCommand,
  onSelect: (id: string) => void,
  { pinned = false }: { pinned?: boolean } = {}
) {
  return (
    <CommandItem
      key={command.id}
      keywords={pinned ? [PINNED_KEYWORD] : undefined}
      value={`${command.label} ${command.description} ${command.keywords.join(' ')}`}
      onSelect={() => onSelect(command.id)}
      className="items-start"
    >
      {command.local ? (
        <Monitor className="mt-0.5 size-4 shrink-0" />
      ) : (
        <Server className="mt-0.5 size-4 shrink-0" />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate leading-snug">{command.label}</span>
        <span className="truncate text-xs leading-snug text-muted-foreground">
          {command.description}
        </span>
      </div>
    </CommandItem>
  )
}

export default CommandPalette
