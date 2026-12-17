import { useCallback, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  ArrowUpCircle,
  Info,
  Monitor,
  Plus,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { Input } from '@/components/ui/input'
import { useIsMobile } from '@/hooks/use-mobile'
import { isNativeApp } from '@/lib/environment'
import {
  effectiveInstanceStyle,
  serverWarnings,
  useServerEntries,
  useServerProbes,
  type ServerEntry,
} from '@/lib/instance-info'
import { getActiveConnectionId } from '@/lib/remote-connections'
import {
  formatJeanVersionLabel,
  getLocalJeanVersion,
  type RemoteInstanceStyle,
  type RemoteServerInfo,
} from '@/lib/remote-version'
import {
  runRemoteServerUpdate,
  serverUpdateOffer,
  useRemoteUpdateStore,
  useServerUpdateChecks,
  type ServerUpdateOffer,
} from '@/lib/remote-server-update'
import { openAddServer, openServerView } from '@/lib/servers-view'
import { cn } from '@/lib/utils'
import { useUIStore } from '@/store/ui-store'
import {
  ServerConnectButton,
  connectActionFor,
  useOpenConnectionWindows,
  type ConnectAction,
} from '@/components/servers/ServerConnectButton'
import { ServerTile, type ServerStatus } from '@/components/servers/ServerTile'
import {
  ServerUpdateButton,
  canRunUpdate,
  serverUpdateLine,
  useRemoteUpdateState,
} from '@/components/servers/ServerUpdateControl'
import {
  SIDEBAR_PROJECT_ROW_PADDING,
  SIDEBAR_ROW_SELECTED,
  SIDEBAR_ROW_SHAPE,
} from './sidebar-row-styles'

const ROW_IDLE =
  'text-muted-foreground hover:bg-accent/50 hover:text-foreground'

/**
 * The sidebar's Servers tab: Local and every saved remote connection (desktop
 * app), or just this server (Web Access). A click shows the server's setup,
 * services and accounts in the main area (`ServerDetailView`); Connect or
 * Show opens or focuses the server's window. "Add server" opens the add form
 * in a dialog.
 *
 * A row has two lines: the name, and the address. A warning takes the place
 * of the address; the tooltip has the address, the version and every warning.
 */
export function SidebarServersSection() {
  const activeServerId = useUIStore(state => state.activeServerId)
  const isMobile = useIsMobile()
  const serverCount = useServerEntries().length
  const [query, setQuery] = useState('')

  const closeOnPhone = useCallback(() => {
    if (isMobile) useUIStore.getState().setLeftSidebarVisible(false)
  }, [isMobile])

  const handleOpen = useCallback(
    (id: string) => {
      openServerView(id)
      closeOnPhone()
    },
    [closeOnPhone]
  )

  return (
    <div className="py-1" data-testid="sidebar-servers-section">
      {serverCount > SERVER_FILTER_MIN && (
        <ServerFilterInput
          value={query}
          onChange={setQuery}
          className="mx-2 mb-1"
        />
      )}
      <ServerList
        selectedId={activeServerId}
        onOpen={handleOpen}
        query={query}
      />
      {isNativeApp() && (
        <button
          type="button"
          onClick={() => {
            openAddServer()
            closeOnPhone()
          }}
          data-testid="sidebar-servers-add"
          className={cn(
            'mt-1 flex cursor-pointer items-center gap-1.5 py-1.5 text-left text-sm transition-colors duration-150',
            SIDEBAR_ROW_SHAPE,
            SIDEBAR_PROJECT_ROW_PADDING,
            ROW_IDLE
          )}
        >
          <Plus className="size-3.5 shrink-0" aria-hidden="true" />
          Add server
        </button>
      )}
    </div>
  )
}

/** From this many servers on, the list gets a filter field. */
export const SERVER_FILTER_MIN = 8

/** Filter field above a server list: name, address or group. Escape clears
 * it; with nothing to clear, Escape goes on (closes a dialog). */
export function ServerFilterInput({
  value,
  onChange,
  className,
}: {
  value: string
  onChange: (value: string) => void
  className?: string
}) {
  return (
    <div className={cn('relative min-w-0', className)}>
      <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={value}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape' && value) {
            event.preventDefault()
            event.stopPropagation()
            onChange('')
          }
        }}
        placeholder="Filter servers"
        aria-label="Filter servers"
        data-testid="server-filter"
        className="h-7 pl-7 pr-7 text-xs md:text-xs"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear server filter"
          className="absolute right-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent-foreground/10 hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  )
}

/** Does a server match the filter text (name, address or group)? */
export function serverMatches(
  query: string,
  entry: Pick<ServerEntry, 'name' | 'url'>,
  group: string | null
): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return [entry.name, entry.url, group].some(
    value => value?.toLowerCase().includes(needle) ?? false
  )
}

/**
 * The server rows, in group sections: the Servers tab and the Server
 * connections dialog of the footer button (#187).
 */
export function ServerList({
  selectedId,
  onOpen,
  onDetails,
  onlyId,
  query = '',
}: {
  selectedId: string | null
  onOpen: (id: string) => void
  /** Set: the row's button opens the server's details (the dialog, where a
   * row click connects) instead of Connect/Show. */
  onDetails?: (id: string) => void
  /** Show only this server (a connection window's dialog). */
  onlyId?: string
  /** Filter text (`serverMatches`). */
  query?: string
}) {
  const allEntries = useServerEntries()
  const entries = onlyId
    ? allEntries.filter(entry => entry.id === onlyId)
    : allEntries
  const probes = useServerProbes(entries)
  const checks = useServerUpdateChecks(
    entries,
    probes.map(probe => !!probe.data && !probe.isError)
  )
  const activeConnectionId = getActiveConnectionId()
  const openIds = useOpenConnectionWindows()

  // Local stays on top: it has no group, and ungrouped entries come first.
  const sections = groupServerEntries(
    entries
      .map((entry, index) => {
        const probe = probes[index]
        const style = effectiveInstanceStyle(entry, probe?.data)
        return {
          entry,
          offer: serverUpdateOffer(entry, checks[index]?.data),
          probe: {
            data: probe?.data,
            isError: probe?.isError ?? false,
            error: probe?.error,
          },
          style,
          group: style?.group ?? null,
        }
      })
      .filter(item => serverMatches(query, item.entry, item.group))
  )

  if (sections.length === 0) {
    if (!query.trim()) return null
    return (
      <div
        className="px-3 py-2 text-xs text-muted-foreground/70"
        data-testid="server-filter-empty"
      >
        No matching servers
      </div>
    )
  }

  return (
    <>
      {!onlyId && (
        <UpdateAllButton
          items={sections.flatMap(section => section.items)}
          className="mx-2 mb-1"
        />
      )}
      {sections.map(section => (
        <div key={section.group ?? ''} data-testid="sidebar-servers-group">
          {section.group && (
            <div className="truncate px-3 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {section.group}
            </div>
          )}
          {section.items.map(({ entry, probe, style, offer }) => (
            <SidebarServerRow
              key={entry.id}
              entry={entry}
              probe={probe}
              offer={offer}
              style={style}
              windowState={
                isNativeApp()
                  ? connectActionFor(entry.id, activeConnectionId, openIds)
                  : null
              }
              selected={entry.id === selectedId}
              onOpen={onOpen}
              onDetails={onDetails}
            />
          ))}
        </div>
      ))}
    </>
  )
}

/** From this many outdated servers on, the list offers to update them all. */
export const UPDATE_ALL_MIN = 2

/**
 * "Update all outdated": runs the same update as each row's button, for
 * every server that can update now. Each row shows its own progress.
 */
function UpdateAllButton({
  items,
  className,
}: {
  items: { entry: ServerEntry; offer: ServerUpdateOffer | null }[]
  className?: string
}) {
  const queryClient = useQueryClient()
  const states = useRemoteUpdateStore(state => state.states)
  const ready = items.filter(
    item =>
      item.offer &&
      states[item.entry.id]?.phase !== 'ready' &&
      !item.offer.readyToRestart &&
      canRunUpdate(item.offer, states[item.entry.id])
  )
  if (ready.length < UPDATE_ALL_MIN) return null
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        for (const item of ready) {
          void runRemoteServerUpdate(item.entry, item.offer, queryClient)
        }
      }}
      className={cn('h-7 w-[calc(100%-1rem)] text-xs', className)}
      data-testid="servers-update-all"
    >
      <ArrowUpCircle className="size-3.5" />
      Update all outdated ({ready.length})
    </Button>
  )
}

interface ServerProbe {
  data: RemoteServerInfo | undefined
  isError: boolean
  error?: unknown
}

/** "Splitkick app · 1.6.6" or "Splitkick server · 1.0.3", as in Splitkick Go. */
export function hostLabel(info: {
  appVersion: string | null
  serverVersion?: string | null
}): string {
  const server = !!info.serverVersion
  const version = info.serverVersion || info.appVersion
  const name = server ? 'Splitkick server' : 'Splitkick app'
  return version ? `${name} · ${version.replace(/^v/, '')}` : name
}

/**
 * Sections in list order: entries without a group first, then one section
 * per group in the order its first entry appears (as in Splitkick Go).
 */
export function groupServerEntries<T extends { group: string | null }>(
  items: T[]
): { group: string | null; items: T[] }[] {
  const sections: { group: string | null; items: T[] }[] = []
  for (const item of items) {
    const section = sections.find(s => s.group === item.group)
    if (section) section.items.push(item)
    else sections.push({ group: item.group, items: [item] })
  }
  return sections.sort(
    (a, b) => Number(a.group !== null) - Number(b.group !== null)
  )
}

function SidebarServerRow({
  entry,
  probe,
  offer,
  style,
  windowState,
  selected,
  onOpen,
  onDetails,
}: {
  entry: ServerEntry
  probe: ServerProbe
  offer: ServerUpdateOffer | null
  style: RemoteInstanceStyle | null
  /** Which window shows this server; null in Web Access (no windows). */
  windowState: ConnectAction | null
  selected: boolean
  onOpen: (id: string) => void
  onDetails?: (id: string) => void
}) {
  const remote = entry.connection !== null
  const status: ServerStatus = !remote
    ? 'ok'
    : probe.isError
      ? 'error'
      : probe.data
        ? 'ok'
        : 'loading'
  const host = !remote
    ? isNativeApp()
      ? hostLabel({ appVersion: getLocalJeanVersion() })
      : formatJeanVersionLabel(getLocalJeanVersion())
    : probe.data
      ? hostLabel(probe.data)
      : null
  const warnings = serverWarnings(entry, probe)
  const warning = warnings[0]
  const address = entry.url ? displayUrl(entry.url) : null
  const updateState = useRemoteUpdateState(entry.id)
  const update = serverUpdateLine(offer, updateState)

  return (
    <div
      data-testid={`sidebar-server-row-${entry.id}`}
      data-state={status}
      className={cn(
        'group relative flex items-center gap-1 transition-colors duration-150',
        SIDEBAR_ROW_SHAPE,
        selected ? SIDEBAR_ROW_SELECTED : ROW_IDLE
      )}
    >
      <button
        type="button"
        onClick={() => onOpen(entry.id)}
        aria-current={selected ? 'page' : undefined}
        title={[
          entry.url,
          host,
          ...warnings.map(item => item.message),
          update?.text,
        ]
          .filter(Boolean)
          .join('\n')}
        className={cn(
          'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-1.5 text-left',
          SIDEBAR_PROJECT_ROW_PADDING
        )}
      >
        <ServerTile
          name={entry.name}
          color={style?.color}
          icon={style?.icon}
          glyph={remote ? undefined : <Monitor className="size-4" />}
          status={status}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span
              className={cn(
                'truncate text-sm font-medium',
                selected ? 'text-foreground' : 'text-foreground/90'
              )}
            >
              {entry.name}
            </span>
            {(windowState === 'this-window' || windowState === 'show') && (
              <span
                className="shrink-0 text-[11px] text-muted-foreground"
                data-testid={`sidebar-server-window-${entry.id}`}
              >
                {windowState === 'show' ? 'Open' : 'This window'}
              </span>
            )}
          </span>
          {update && (updateState || !warning) ? (
            <span
              data-testid={`sidebar-server-update-${entry.id}`}
              data-tone={update.tone}
              className={cn(
                'truncate text-xs',
                update.tone === 'error' && 'text-destructive',
                update.tone === 'warn' && 'text-amber-600 dark:text-amber-400',
                update.tone === 'ok' && 'text-green-600 dark:text-green-400',
                update.tone === 'info' && 'text-muted-foreground'
              )}
            >
              {update.text}
            </span>
          ) : warning ? (
            <span
              data-testid={`sidebar-server-warning-${entry.id}`}
              data-kind={warning.kind}
              className={cn(
                'flex min-w-0 items-center gap-1 text-xs',
                warning.kind === 'unreachable'
                  ? 'text-destructive'
                  : 'text-amber-600 dark:text-amber-400'
              )}
            >
              <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{warning.label}</span>
              {warnings.length > 1 && (
                <span className="shrink-0">+{warnings.length - 1}</span>
              )}
            </span>
          ) : (
            <span className="truncate text-xs text-muted-foreground">
              {address ?? host}
            </span>
          )}
        </span>
      </button>
      <ServerUpdateButton entry={entry} offer={offer} compact />
      {onDetails ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={`Details of ${entry.name}`}
              onClick={() => onDetails(entry.id)}
              className="mr-1 size-7 shrink-0"
              data-testid={`server-details-${entry.id}`}
            >
              <Info className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Server details</TooltipContent>
        </Tooltip>
      ) : (
        <ServerConnectButton
          serverId={entry.id}
          name={entry.name}
          compact
          className="mr-1 shrink-0"
        />
      )}
    </div>
  )
}

/** The URL without its scheme; the full URL is in the tooltip. */
function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}
