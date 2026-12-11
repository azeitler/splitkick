import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  ChevronLeft,
  Monitor,
  Pencil,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { confirmAction } from '@/components/ui/confirm-dialog'
import {
  ToolbarContent,
  useHasWindowToolbar,
} from '@/components/toolbar/toolbar-slots'
import { ToolbarPaletteSearch } from '@/components/toolbar/ToolbarSearchField'
import { useIsMobile } from '@/hooks/use-mobile'
import { useNow } from '@/hooks/useNow'
import { closeConnectionWindow } from '@/lib/connection-windows'
import { isNativeApp } from '@/lib/environment'
import {
  instanceInfoKey,
  isOutdatedServerError,
  serverProbeKey,
  useInstanceInfo,
  useServerEntries,
  useServerProbe,
  type InstanceInfo,
} from '@/lib/instance-info'
import { formatRelativeTime } from '@/lib/relative-time'
import {
  getActiveConnectionId,
  LOCAL_CONNECTION_ID,
  removeRemoteConnection,
} from '@/lib/remote-connections'
import {
  checkRemoteVersionCompatibility,
  formatJeanVersionLabel,
  getLocalJeanVersion,
} from '@/lib/remote-version'
import { NEW_SERVER_ID, openServerView } from '@/lib/servers-view'
import { reloadApp as reloadWebApp } from '@/lib/web-reload-log'
import { ConnectionEditor } from '@/components/remote/ConnectionEditor'
import { ServerTile } from './ServerTile'
import {
  ServerConnectButton,
  connectionWindowsKey,
} from './ServerConnectButton'
import { cn } from '@/lib/utils'
import { useUIStore } from '@/store/ui-store'

const RUN_MODE_LABEL: Record<InstanceInfo['runtime']['runMode'], string> = {
  desktop: 'Desktop app',
  headless: 'Headless server',
  'headless-systemd': 'Headless server (systemd service)',
}

/** "3m ago (11.12.2026, 14:02:10)". */
function timeAgoWithDate(unixSecs: number, now: number): string {
  return `${formatRelativeTime(unixSecs, now)} (${new Date(unixSecs * 1000).toLocaleString()})`
}

/** "3d 4h", "2h 5m", "4m". */
export function formatUptime(startedAt: number, now: number): string {
  const total = Math.max(0, Math.floor(now / 1000) - startedAt)
  const days = Math.floor(total / 86_400)
  const hours = Math.floor((total % 86_400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * One server in the main area (sidebar Servers tab): identity, runtime,
 * AI CLIs with their accounts, GitHub/Linear, MCP servers and host tools.
 * The server collects the details once; Refresh collects them again.
 */
export function ServerDetailView({ serverId }: { serverId: string }) {
  return serverId === NEW_SERVER_ID ? (
    <AddServerView />
  ) : (
    <ServerInfoView serverId={serverId} />
  )
}

function useBackButton() {
  const isMobile = useIsMobile()
  return isMobile ? (
    <div className="flex shrink-0 px-3 pt-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => useUIStore.getState().setActiveServerId(null)}
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        Back
      </Button>
    </div>
  ) : null
}

const reloadForConnectionSwitch = () => reloadWebApp('connection-switch')

/** The Servers tab's "Add server" form (desktop app). */
function AddServerView() {
  const hasToolbar = useHasWindowToolbar()
  const back = useBackButton()
  const prefill = useUIStore(state => state.serverAddPrefill)
  const queryClient = useQueryClient()

  const close = (nextId: string | null) => {
    useUIStore.getState().setServerAddPrefill(null)
    if (nextId) openServerView(nextId)
    else useUIStore.getState().setActiveServerId(null)
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      data-testid="server-add"
    >
      {hasToolbar && (
        <ToolbarContent
          title="Servers"
          subtitle="Add server"
          search={<ToolbarPaletteSearch />}
        />
      )}
      {back}
      <div className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4 sm:p-6">
        <h1 className="text-lg font-semibold">Add server</h1>
        <ConnectionEditor
          // A new splitkick://connect link refills the form.
          key={prefill ? JSON.stringify(prefill) : 'empty'}
          target={{ kind: 'new', prefill: prefill ?? undefined }}
          reloadApp={reloadForConnectionSwitch}
          onCancel={() => close(null)}
          onDone={result => {
            void queryClient.invalidateQueries({
              queryKey: connectionWindowsKey,
            })
            if (result.kind === 'added') close(result.id)
          }}
        />
      </div>
    </div>
  )
}

function ServerInfoView({ serverId }: { serverId: string }) {
  const entries = useServerEntries()
  const entry = entries.find(item => item.id === serverId)
  const hasToolbar = useHasWindowToolbar()
  const now = useNow()
  const probe = useServerProbe(entry)
  const { query, refresh } = useInstanceInfo(entry)
  const [editing, setEditing] = useState(false)
  const queryClient = useQueryClient()
  const native = isNativeApp()

  const toolbar = hasToolbar ? (
    <ToolbarContent
      title="Servers"
      subtitle={editing ? `Edit ${entry?.name ?? ''}` : entry?.name}
      actions={
        entry ? (
          <ServerConnectButton serverId={entry.id} name={entry.name} />
        ) : undefined
      }
      search={<ToolbarPaletteSearch />}
    />
  ) : null
  const back = useBackButton()

  if (!entry) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
        data-testid="server-detail"
      >
        {toolbar}
        {back}
        <Server className="size-8" aria-hidden="true" />
        <p data-testid="server-detail-missing">
          This server connection no longer exists.
        </p>
      </div>
    )
  }

  const info = query.data
  const remote = entry.connection !== null
  const unreachable = remote && probe.isError
  const remoteAppVersion = remote
    ? (probe.data?.appVersion ?? info?.identity.appVersion ?? null)
    : null
  const compatibility = remote
    ? checkRemoteVersionCompatibility(remoteAppVersion)
    : null
  const isActive = native && getActiveConnectionId() === entry.id

  if (editing && entry.connection) {
    return (
      <div
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        data-testid="server-edit"
      >
        {toolbar}
        {back}
        <div className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4 sm:p-6">
          <h1 className="text-lg font-semibold">Edit {entry.name}</h1>
          <ConnectionEditor
            target={{ kind: 'edit', connection: entry.connection }}
            reloadApp={reloadForConnectionSwitch}
            onCancel={() => setEditing(false)}
            onDone={result => {
              if (result.kind === 'reloading') return
              setEditing(false)
              // A new URL or token: ask the server again.
              void queryClient.invalidateQueries({
                queryKey: serverProbeKey(entry.id),
              })
              void queryClient.invalidateQueries({
                queryKey: instanceInfoKey(entry.id),
              })
              void queryClient.invalidateQueries({
                queryKey: connectionWindowsKey,
              })
            }}
          />
        </div>
      </div>
    )
  }

  const handleRemove = async () => {
    const confirmed = await confirmAction({
      title: `Delete remote connection “${entry.name}”?`,
      description:
        'The saved address and access token are deleted from this device. You need the token again to reconnect.',
      confirmLabel: 'Delete',
    })
    if (!confirmed) return
    try {
      await removeRemoteConnection(entry.id)
      void closeConnectionWindow(entry.id)
      openServerView(LOCAL_CONNECTION_ID)
    } catch (error) {
      toast.error(`Could not delete the connection: ${errorText(error)}`)
    }
  }

  const handleRefresh = () => {
    void probe.refetch()
    refresh.mutate(undefined, {
      onError: error => toast.error(`Refresh failed: ${errorText(error)}`),
    })
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      data-testid="server-detail"
    >
      {toolbar}
      {back}
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
        <section className="flex flex-wrap items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <ServerTile
                name={entry.name}
                color={probe.data?.instance?.color}
                icon={probe.data?.instance?.icon}
                glyph={remote ? undefined : <Monitor className="size-4" />}
                status={
                  unreachable
                    ? 'error'
                    : remote && !probe.data
                      ? 'loading'
                      : 'ok'
                }
                className="mr-1"
              />
              <h1 className="min-w-0 truncate text-lg font-semibold">
                {entry.name}
              </h1>
              {isActive && <Badge variant="muted">Active</Badge>}
              {unreachable ? (
                <Badge variant="destructive">Unreachable</Badge>
              ) : (
                <Badge variant="outline">Reachable</Badge>
              )}
            </div>
            {entry.url && (
              <p className="truncate text-xs text-muted-foreground">
                {entry.url}
              </p>
            )}
            {info && (
              <p
                className="text-xs text-muted-foreground"
                data-testid="server-detail-collected"
              >
                Collected {timeAgoWithDate(info.collectedAt, now)}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={refresh.isPending || unreachable}
              onClick={handleRefresh}
              data-testid="server-detail-refresh"
            >
              <RefreshCw className={cn(refresh.isPending && 'animate-spin')} />
              Refresh
            </Button>
            {!hasToolbar && (
              <ServerConnectButton serverId={entry.id} name={entry.name} />
            )}
            {native && remote && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setEditing(true)}
                  data-testid="server-detail-edit"
                >
                  <Pencil />
                  Edit
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleRemove()}
                  data-testid="server-detail-delete"
                >
                  <Trash2 />
                  Delete
                </Button>
              </>
            )}
          </div>
        </section>

        {unreachable && (
          <Notice testId="server-detail-unreachable">
            {errorText(probe.error)}
          </Notice>
        )}
        {compatibility && !compatibility.compatible && (
          <Notice testId="server-detail-version-mismatch">
            {compatibility.message}
          </Notice>
        )}

        <Section title="Identity">
          <Row label="Instance name" value={info?.identity.instanceName} />
          <Row
            label="App version"
            value={formatJeanVersionLabel(
              remote
                ? remoteAppVersion
                : (info?.identity.appVersion ?? getLocalJeanVersion())
            )}
          />
          {(info?.identity.serverVersion ?? probe.data?.serverVersion) && (
            <Row
              label="Server version"
              value={formatJeanVersionLabel(
                info?.identity.serverVersion ??
                  probe.data?.serverVersion ??
                  null
              )}
            />
          )}
          {remote && (
            <Row
              label="This app"
              value={formatJeanVersionLabel(getLocalJeanVersion())}
            />
          )}
        </Section>

        {query.isLoading && !unreachable && (
          <p className="text-sm text-muted-foreground">
            Collecting details… The first time can take a few seconds.
          </p>
        )}
        {query.isError &&
          (isOutdatedServerError(query.error) ? (
            <Notice testId="server-detail-outdated">
              This server is too old to report its setup. Update it to see the
              details.
            </Notice>
          ) : (
            !unreachable && (
              <Notice testId="server-detail-error">
                {errorText(query.error)}
              </Notice>
            )
          ))}

        {info && <InstanceDetails info={info} now={now} />}
      </div>
    </div>
  )
}

function InstanceDetails({ info, now }: { info: InstanceInfo; now: number }) {
  const { runtime } = info
  const web = runtime.webAccess
  const tailscale = runtime.tailscale
  return (
    <>
      <Section title="Runtime">
        <Row
          label="Operating system"
          value={[runtime.osName, runtime.osVersion].filter(Boolean).join(' ')}
        />
        <Row label="Architecture" value={runtime.arch} />
        <Row label="Host name" value={runtime.hostname} />
        <Row label="Runs as user" value={runtime.user} />
        <Row label="Data folder" value={runtime.dataDir} mono />
        <Row
          label="Uptime"
          value={`${formatUptime(runtime.startedAt, now)} (since ${new Date(runtime.startedAt * 1000).toLocaleString()})`}
        />
        <Row label="Runs as" value={RUN_MODE_LABEL[runtime.runMode]} />
        <Row
          label="Web Access"
          value={
            web.running
              ? `${web.bindHost ?? '?'}:${web.port ?? '?'}${web.localhostOnly ? ' (this machine only)' : ''}${web.tokenRequired === false ? ', no access token' : ', access token required'}`
              : 'Off'
          }
        />
        {tailscale && (
          <Row
            label="Tailscale"
            value={
              tailscale.error
                ? `Error: ${tailscale.error}`
                : !tailscale.running
                  ? (tailscale.state ?? 'Not running')
                  : tailscale.serveUrls.length > 0
                    ? `tailscale serve: ${tailscale.serveUrls.join(', ')}${tailscale.funnel ? ' (Funnel, public)' : ''}`
                    : `Connected as ${tailscale.dnsName ?? '?'}, no serve for Splitkick`
            }
          />
        )}
      </Section>

      <Section title="AI CLIs">
        <div className="overflow-x-auto">
          <table
            className="w-full text-sm"
            data-testid="server-detail-backends"
          >
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1 pr-3 font-normal">CLI</th>
                <th className="py-1 pr-3 font-normal">Version</th>
                <th className="py-1 pr-3 font-normal">Source</th>
                <th className="py-1 pr-3 font-normal">Login</th>
                <th className="py-1 font-normal">Account</th>
              </tr>
            </thead>
            <tbody>
              {info.backends.map(b => (
                <tr
                  key={b.id}
                  className={cn(
                    'border-t border-border/50',
                    !b.installed && 'text-muted-foreground'
                  )}
                >
                  <td className="py-1 pr-3">{b.label}</td>
                  <td className="py-1 pr-3">
                    {b.installed ? (b.version ?? 'installed') : 'not installed'}
                  </td>
                  <td className="py-1 pr-3">
                    {b.installed ? sourceLabel(b.source) : '–'}
                  </td>
                  <td className="py-1 pr-3" title={b.error ?? undefined}>
                    {b.authenticated == null
                      ? '–'
                      : b.authenticated
                        ? 'Logged in'
                        : 'Not logged in'}
                  </td>
                  <td className="py-1">{b.account ?? '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {info.claudeAccounts.length > 1 && (
          <div className="mt-2 flex flex-col gap-0.5 text-sm">
            <span className="text-xs text-muted-foreground">
              Claude accounts
            </span>
            {info.claudeAccounts.map(a => (
              <span key={a.id}>
                {a.label}
                {a.email ? ` – ${a.email}` : ''}
                {a.active && (
                  <Badge variant="muted" className="ml-1.5">
                    Active
                  </Badge>
                )}
              </span>
            ))}
          </div>
        )}
      </Section>

      <Section title="Services">
        <Row
          label="GitHub CLI"
          value={
            !info.github.installed
              ? 'Not installed'
              : `${info.github.version ?? 'installed'} (${sourceLabel(info.github.source)}) · ${
                  info.github.authenticated
                    ? `logged in${info.github.login ? ` as ${info.github.login}` : ''}`
                    : `not logged in${info.github.error ? `: ${info.github.error}` : ''}`
                }`
          }
        />
        <Row
          label="Linear"
          value={
            !info.linear.keyConfigured
              ? 'No API key set'
              : info.linear.viewer
                ? `API key of ${info.linear.viewer}`
                : `API key set${info.linear.error ? ` (${info.linear.error})` : ''}`
          }
        />
        <Row
          label="MCP servers"
          value={
            info.mcpServers.length === 0
              ? 'None'
              : info.mcpServers
                  .map(
                    s =>
                      `${s.name} (${s.backend}, ${s.scope}${s.disabled ? ', off' : ''})`
                  )
                  .join(', ')
          }
        />
      </Section>

      <Section title="Host tools">
        <Row label="git" value={info.prerequisites.gitVersion ?? 'missing'} />
        <Row label="node" value={info.prerequisites.nodeVersion ?? 'missing'} />
        <Row label="npm" value={info.prerequisites.npmVersion ?? 'missing'} />
        <Row
          label="Git identity"
          value={
            info.gitIdentity.name || info.gitIdentity.email
              ? `${info.gitIdentity.name ?? '?'} <${info.gitIdentity.email ?? '?'}>`
              : 'Not set'
          }
        />
      </Section>
    </>
  )
}

function sourceLabel(source: string | null): string {
  if (source === 'jean') return 'Splitkick-managed'
  if (source === 'path') return 'PATH'
  return '–'
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="text-sm font-medium">{title}</h2>
      <div className="flex flex-col gap-1 rounded-md border border-border/60 p-3">
        {children}
      </div>
    </section>
  )
}

function Row({
  label,
  value,
  mono,
}: {
  label: string
  value: string | null | undefined
  mono?: boolean
}) {
  return (
    <div className="flex gap-3 text-sm">
      <span className="w-36 shrink-0 text-muted-foreground">{label}</span>
      <span className={cn('min-w-0 break-words', mono && 'font-mono text-xs')}>
        {value || '–'}
      </span>
    </div>
  )
}

function Notice({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <div
      className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
      data-testid={testId}
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
      <span>{children}</span>
    </div>
  )
}
