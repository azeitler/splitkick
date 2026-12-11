import { useCallback } from 'react'
import { KeyRound, Laptop, Monitor, Plus, Server } from 'lucide-react'
import { useIsMobile } from '@/hooks/use-mobile'
import { isNativeApp } from '@/lib/environment'
import {
  useServerEntries,
  useServerProbes,
  type ServerEntry,
} from '@/lib/instance-info'
import { getActiveConnectionId } from '@/lib/remote-connections'
import {
  formatJeanVersionLabel,
  getLocalJeanVersion,
  type RemoteServerInfo,
} from '@/lib/remote-version'
import {
  NEW_SERVER_ID,
  openAddServer,
  openServerView,
} from '@/lib/servers-view'
import { cn } from '@/lib/utils'
import { useUIStore } from '@/store/ui-store'
import { ServerConnectButton } from '@/components/servers/ServerConnectButton'
import { ServerTile, type ServerStatus } from '@/components/servers/ServerTile'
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
 * in the main area.
 */
export function SidebarServersSection() {
  const entries = useServerEntries()
  const probes = useServerProbes(entries)
  const activeServerId = useUIStore(state => state.activeServerId)
  const isMobile = useIsMobile()
  const activeConnectionId = getActiveConnectionId()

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

  const addSelected = activeServerId === NEW_SERVER_ID

  // Local stays on top: it has no group, and ungrouped entries come first.
  const sections = groupServerEntries(
    entries.map((entry, index) => {
      const probe = probes[index]
      return {
        entry,
        probe: { data: probe?.data, isError: probe?.isError ?? false },
        group: probe?.data?.instance?.group ?? null,
      }
    })
  )

  return (
    <div className="py-1" data-testid="sidebar-servers-section">
      {sections.map(section => (
        <div key={section.group ?? ''} data-testid="sidebar-servers-group">
          {section.group && (
            <div className="truncate px-3 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {section.group}
            </div>
          )}
          {section.items.map(({ entry, probe }) => (
            <SidebarServerRow
              key={entry.id}
              entry={entry}
              probe={probe}
              active={isNativeApp() && entry.id === activeConnectionId}
              selected={entry.id === activeServerId}
              onOpen={handleOpen}
            />
          ))}
        </div>
      ))}
      {isNativeApp() && (
        <button
          type="button"
          onClick={() => {
            openAddServer()
            closeOnPhone()
          }}
          aria-current={addSelected ? 'page' : undefined}
          data-testid="sidebar-servers-add"
          className={cn(
            'mt-1 flex cursor-pointer items-center gap-1.5 py-1.5 text-left text-sm transition-colors duration-150',
            SIDEBAR_ROW_SHAPE,
            SIDEBAR_PROJECT_ROW_PADDING,
            addSelected ? SIDEBAR_ROW_SELECTED : ROW_IDLE
          )}
        >
          <Plus className="size-3.5 shrink-0" aria-hidden="true" />
          Add server
        </button>
      )}
    </div>
  )
}

interface ServerProbe {
  data: RemoteServerInfo | undefined
  isError: boolean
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
  active,
  selected,
  onOpen,
}: {
  entry: ServerEntry
  probe: ServerProbe
  active: boolean
  selected: boolean
  onOpen: (id: string) => void
}) {
  const remote = entry.connection !== null
  const style = probe.data?.instance ?? null
  const status: ServerStatus = !remote
    ? 'ok'
    : probe.isError
      ? 'error'
      : probe.data
        ? 'ok'
        : 'loading'
  const native = isNativeApp()
  const host = !remote
    ? native
      ? hostLabel({ appVersion: getLocalJeanVersion() })
      : formatJeanVersionLabel(getLocalJeanVersion())
    : probe.data
      ? hostLabel(probe.data)
      : probe.isError
        ? 'Unreachable'
        : 'Checking…'
  const HostIcon =
    probe.data?.serverVersion || (!remote && !native) ? Server : Laptop
  const noToken = remote && !entry.connection?.token

  return (
    <div
      data-testid={`sidebar-server-row-${entry.id}`}
      data-state={status}
      className={cn(
        'group relative flex items-start gap-1 transition-colors duration-150',
        SIDEBAR_ROW_SHAPE,
        selected ? SIDEBAR_ROW_SELECTED : ROW_IDLE
      )}
    >
      <button
        type="button"
        onClick={() => onOpen(entry.id)}
        aria-current={selected ? 'page' : undefined}
        className={cn(
          'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2 text-left',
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
            {active && (
              <span className="shrink-0 text-[11px] text-muted-foreground">
                This window
              </span>
            )}
          </span>
          {entry.url && (
            <span
              className="truncate text-xs text-muted-foreground"
              title={entry.url}
            >
              {displayUrl(entry.url)}
            </span>
          )}
          <span
            className={cn(
              'flex min-w-0 items-center gap-1 text-[11px]',
              status === 'error' ? 'text-destructive' : 'text-muted-foreground'
            )}
          >
            <HostIcon className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{host}</span>
          </span>
          {noToken && (
            <span className="flex items-center gap-1 text-[11px] text-primary">
              <KeyRound className="size-3 shrink-0" aria-hidden="true" />
              No access token
            </span>
          )}
        </span>
      </button>
      <ServerConnectButton
        serverId={entry.id}
        name={entry.name}
        compact
        className="mr-1 mt-2 shrink-0"
      />
    </div>
  )
}

/** The URL without its scheme; the full URL is in the tooltip. */
function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}
