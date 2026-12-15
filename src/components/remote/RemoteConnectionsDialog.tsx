import { confirmAction } from '@/components/ui/confirm-dialog'
import { useCallback, useEffect, useState, type ComponentProps } from 'react'
import {
  Check,
  Loader2,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  Server,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { isNativeApp } from '@/lib/environment'
import { reloadApp as reloadWebApp } from '@/lib/web-reload-log'
import { cn } from '@/lib/utils'
import {
  LOCAL_CONNECTION_ID,
  getActiveConnectionId,
  isConnectionWindow,
  markConnectionSwitch,
  removeRemoteConnection,
  useRemoteConnections,
  type ConnectionLinkPrefill,
  type RemoteConnection,
} from '@/lib/remote-connections'
import { DISMISS_TRANSIENT_UI_EVENT } from '@/lib/dismiss-transient-ui'
import {
  ConnectionEditor,
  type ConnectionEditorResult,
  type ConnectionEditorTarget,
} from '@/components/remote/ConnectionEditor'
import {
  checkRemoteVersionCompatibility,
  fetchRemoteServerInfo,
  formatJeanVersionLabel,
  formatRemoteServerLabel,
  getLocalJeanVersion,
} from '@/lib/remote-version'
import {
  activateConnection,
  closeConnectionWindow,
  listConnectionWindows,
  showConnectionsInMainWindow,
} from '@/lib/connection-windows'

export type { InstallRemoteResult } from './ConnectionEditor'

type VersionState =
  | { status: 'loading' }
  | { status: 'ready'; version: string | null; serverVersion: string | null }
  | { status: 'error'; message: string }

export function RemoteConnectionsDialog({
  reloadApp = () => reloadWebApp('connection-switch'),
  showTrigger = true,
}: {
  reloadApp?: () => void
  /**
   * False mounts only the dialog, opened by the `open-remote-connections`
   * event: the connection-recovery screen replaces the app (and the sidebar
   * button), so it mounts its own copy for "Edit connection".
   */
  showTrigger?: boolean
}) {
  const connections = useRemoteConnections()
  // The connection this window drives. On the desktop this is `local` in the
  // main window and the pinned remote in a connection window.
  const activeId = getActiveConnectionId()
  const remoteActive = activeId !== LOCAL_CONNECTION_ID
  // Connections that already have a window. A row is "open" when any window
  // shows it, which is what the user sees on screen.
  const [openIds, setOpenIds] = useState<string[]>([])
  const localVersion = getLocalJeanVersion()
  const native = isNativeApp()
  // A connection window shows only its own server. Managing the list (open
  // other windows, add, delete) belongs to the main window.
  const connectionWindow = native && isConnectionWindow()
  const thisConnection = connectionWindow
    ? connections.find(connection => connection.id === activeId)
    : undefined
  const [open, setOpen] = useState(false)
  const [editor, setEditor] = useState<ConnectionEditorTarget | null>(null)
  // Opened only to add a server ("Add server", a connect link): Cancel
  // closes the dialog instead of showing the list.
  const [addOnly, setAddOnly] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [connectingId, setConnectingId] = useState<string | null>(null)
  const [versions, setVersions] = useState<Record<string, VersionState>>({})
  const connectionIds = connections.map(connection => connection.id).join('|')

  const refreshVersions = useCallback(async (items: RemoteConnection[]) => {
    if (items.length === 0) {
      setVersions(current => (Object.keys(current).length === 0 ? current : {}))
      return
    }

    setVersions(current => {
      const next: Record<string, VersionState> = {}
      let changed = false
      for (const connection of items) {
        const existing = current[connection.id]
        next[connection.id] = existing ?? { status: 'loading' }
        if (!existing || existing.status !== next[connection.id]?.status) {
          changed = true
        }
      }
      for (const id of Object.keys(current)) {
        if (!(id in next)) changed = true
      }
      return changed ? next : current
    })

    const results = await Promise.all(
      items.map(async connection => {
        try {
          const info = await fetchRemoteServerInfo(
            connection.url,
            connection.token
          )
          return [
            connection.id,
            {
              status: 'ready' as const,
              version: info.appVersion,
              serverVersion: info.serverVersion,
            },
          ] as const
        } catch (probeError) {
          return [
            connection.id,
            {
              status: 'error' as const,
              message:
                probeError instanceof Error
                  ? probeError.message
                  : String(probeError),
            },
          ] as const
        }
      })
    )

    setVersions(Object.fromEntries(results))
  }, [])

  const refreshOpenWindows = useCallback(async () => {
    try {
      setOpenIds(await listConnectionWindows())
    } catch {
      // Web Access has no windows, and a failed lookup only costs a marker.
    }
  }, [])

  useEffect(() => {
    // Only the desktop shell has windows to report.
    if (!open || !native) return
    void refreshOpenWindows()
  }, [open, native, refreshOpenWindows])

  useEffect(() => {
    if (!open || editor) return
    void refreshVersions(
      connectionWindow
        ? connections.filter(connection => connection.id === activeId)
        : connections
    )
    // connectionIds captures membership changes without depending on array identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editor, connectionIds, connectionWindow, refreshVersions])

  useEffect(() => {
    const handleOpen = (event: Event) => {
      setOpen(true)
      setError(null)
      setAddOnly(false)
      const detail = (
        event as CustomEvent<{
          id?: string
          add?: boolean
          prefill?: ConnectionLinkPrefill
        }>
      ).detail
      if (detail?.prefill) {
        // From a splitkick://connect link: fill in "Add remote", never save.
        setEditor({ kind: 'new', prefill: detail.prefill })
        setAddOnly(true)
        return
      }
      if (detail?.add) {
        setEditor({ kind: 'new' })
        setAddOnly(true)
        return
      }
      const connection = connections.find(item => item.id === detail?.id)
      if (connection) setEditor({ kind: 'edit', connection })
    }
    window.addEventListener('open-remote-connections', handleOpen)
    return () =>
      window.removeEventListener('open-remote-connections', handleOpen)
  }, [connections])

  // Close when remote connection recovery dismisses transient UI (#623).
  useEffect(() => {
    const handleDismiss = () => {
      setOpen(false)
      setEditor(null)
    }
    window.addEventListener(DISMISS_TRANSIENT_UI_EVENT, handleDismiss)
    return () =>
      window.removeEventListener(DISMISS_TRANSIENT_UI_EVENT, handleDismiss)
  }, [])

  const beginAdd = () => {
    setError(null)
    setEditor({ kind: 'new' })
  }

  const beginEdit = (connection: RemoteConnection) => {
    setError(null)
    setEditor({ kind: 'edit', connection })
  }

  const handleEditorDone = (result: ConnectionEditorResult) => {
    if (result.kind === 'reloading') return
    setEditor(null)
    if (result.kind === 'added') {
      setOpen(false)
      setAddOnly(false)
      return
    }
    // Probe after save so the list shows the new version promptly.
    void refreshVersions(
      connections.map(item =>
        item.id === result.connection.id ? result.connection : item
      )
    )
    void refreshOpenWindows()
  }

  const switchTo = async (id: string) => {
    if (connectingId) return
    if (id === LOCAL_CONNECTION_ID && activeId === LOCAL_CONNECTION_ID) return
    if (id !== LOCAL_CONNECTION_ID && !connections.some(item => item.id === id))
      return

    setConnectingId(id)
    setError(null)
    try {
      // On the desktop this opens or focuses the connection's own window, so
      // there is nothing to probe first — the new window reports a version
      // mismatch itself once its transport connects. Web Access still swaps
      // the connection in place and reloads.
      await activateConnection(id, reloadApp)
      setOpen(false)
    } catch (switchError) {
      setError(
        switchError instanceof Error ? switchError.message : String(switchError)
      )
    } finally {
      setConnectingId(null)
    }
  }

  const handleDelete = async (id: string) => {
    const name =
      connections.find(item => item.id === id)?.name ?? 'this connection'
    const confirmed = await confirmAction({
      title: `Delete remote connection “${name}”?`,
      description:
        'The saved address and access token are deleted from this device. You need the token again to reconnect.',
      confirmLabel: 'Delete',
    })
    if (!confirmed) return
    const wasActive = id === activeId
    try {
      await removeRemoteConnection(id)
    } catch (deleteError) {
      setError(
        deleteError instanceof Error ? deleteError.message : String(deleteError)
      )
      return
    }
    if (native) {
      // Close the window the deleted connection had, if any. Its boot guard
      // would close it on the next reload anyway; do it now so no window is
      // left pointing at a connection the user removed.
      void closeConnectionWindow(id).then(() => void refreshOpenWindows())
    }
    if (wasActive && !native) {
      markConnectionSwitch()
      reloadApp()
    }
  }

  const manageAllConnections = async () => {
    setError(null)
    try {
      await showConnectionsInMainWindow()
      setOpen(false)
    } catch (focusError) {
      setError(
        focusError instanceof Error ? focusError.message : String(focusError)
      )
    }
  }

  const versionLabelFor = (id: string) => {
    const versionState = versions[id]
    return versionState?.status === 'ready'
      ? formatRemoteServerLabel({
          appVersion: versionState.version,
          serverVersion: versionState.serverVersion,
        })
      : versionState?.status === 'error'
        ? 'unreachable'
        : 'checking…'
  }

  const versionMismatchFor = (id: string) => {
    const versionState = versions[id]
    return (
      versionState?.status === 'ready' &&
      !checkRemoteVersionCompatibility(versionState.version).compatible
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        setOpen(next)
        if (!next) setAddOnly(false)
      }}
    >
      {showTrigger && (
        <DialogTrigger asChild>
          <ServerButton remoteActive={remoteActive} />
        </DialogTrigger>
      )}
      {/* Above RemoteConnectionRecovery (z-100) so Edit connection works while offline. */}
      <DialogContent
        className="sm:max-w-md z-[110] max-h-[90vh] overflow-y-auto"
        overlayClassName="z-[110]"
      >
        <DialogHeader>
          <DialogTitle>
            {addOnly ? 'Add server' : 'Server connections'}
          </DialogTitle>
          <DialogDescription>
            {addOnly
              ? 'Connect this client to a remote Web Access server.'
              : connectionWindow
                ? `This window is connected to ${thisConnection?.name ?? 'a remote server'}.`
                : 'Connect this client to Local or a remote Web Access server.'}
          </DialogDescription>
        </DialogHeader>

        {editor ? (
          <ConnectionEditor
            // A new splitkick://connect link refills the form.
            key={
              editor.kind === 'edit'
                ? editor.connection.id
                : JSON.stringify(editor.prefill ?? null)
            }
            target={editor}
            reloadApp={reloadApp}
            onDone={handleEditorDone}
            onCancel={() => {
              setEditor(null)
              if (addOnly) {
                setOpen(false)
                setAddOnly(false)
              }
            }}
          />
        ) : connectionWindow ? (
          <div className="space-y-2">
            {thisConnection && (
              <ConnectionRow
                name={thisConnection.name}
                detail={thisConnection.url}
                versionLabel={versionLabelFor(thisConnection.id)}
                versionWarning={versionMismatchFor(thisConnection.id)}
                active
                onSelect={() => undefined}
                onEdit={() => beginEdit(thisConnection)}
              />
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button
              type="button"
              variant="outline"
              className="mt-2 w-full"
              onClick={() => void manageAllConnections()}
            >
              <Server className="mr-2 size-4" />
              Manage all connections
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            <ConnectionRow
              name="Local"
              detail="This computer"
              versionLabel={formatJeanVersionLabel(localVersion)}
              active={activeId === LOCAL_CONNECTION_ID}
              connecting={connectingId === LOCAL_CONNECTION_ID}
              onSelect={() => void switchTo(LOCAL_CONNECTION_ID)}
            />
            {connections.map(connection => {
              return (
                <ConnectionRow
                  key={connection.id}
                  name={connection.name}
                  detail={connection.url}
                  versionLabel={versionLabelFor(connection.id)}
                  versionWarning={versionMismatchFor(connection.id)}
                  tokenAuth={connection.token.trim() !== ''}
                  active={
                    activeId === connection.id ||
                    openIds.includes(connection.id)
                  }
                  connecting={connectingId === connection.id}
                  onSelect={() => void switchTo(connection.id)}
                  onEdit={() => beginEdit(connection)}
                  onDelete={() => void handleDelete(connection.id)}
                />
              )
            })}
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button
              type="button"
              variant="outline"
              className="mt-2 w-full"
              onClick={beginAdd}
            >
              <Plus className="mr-2 size-4" />
              Add remote
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** The sidebar footer's button: opens the dialog that `MainWindow` mounts. */
export function RemoteConnectionsTrigger() {
  const remoteActive = getActiveConnectionId() !== LOCAL_CONNECTION_ID
  return (
    <ServerButton
      remoteActive={remoteActive}
      onClick={() =>
        window.dispatchEvent(new CustomEvent('open-remote-connections'))
      }
    />
  )
}

function ServerButton({
  remoteActive,
  ...props
}: { remoteActive: boolean } & ComponentProps<typeof Button>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label="Server connections"
          variant="ghost"
          size="icon"
          className="relative h-6 w-6 rounded-none text-foreground/70 hover:text-foreground"
          {...props}
        >
          <Server className="size-3.5" />
          {remoteActive && (
            <span className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-green-500" />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent>Server connections</TooltipContent>
    </Tooltip>
  )
}

/** A button that selects its connection row; the row shows the feedback. */
const ROW_SELECT_BUTTON =
  'flex cursor-pointer items-center text-left outline-none focus-visible:outline-none disabled:cursor-default disabled:opacity-60'

/** Lock after a remote's name: does the connection send an access token? */
function TokenAuthIcon({ tokenAuth }: { tokenAuth: boolean }) {
  const Icon = tokenAuth ? Lock : LockOpen
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={tokenAuth ? 'Uses an access token' : 'No access token'}
          className="inline-flex shrink-0"
        >
          <Icon
            className={cn(
              'size-3',
              tokenAuth
                ? 'text-muted-foreground'
                : 'text-amber-600 dark:text-amber-400'
            )}
          />
        </span>
      </TooltipTrigger>
      {/* Above this dialog (z-110), which sits above the recovery screen. */}
      <TooltipContent side="top" className="z-[120] max-w-64">
        {tokenAuth
          ? 'Uses an access token. The server accepts only clients that send this token.'
          : 'No access token. Anyone who can reach this address can use the server. Turn on "Require access token" in Web Access on that machine, then add the token here.'}
      </TooltipContent>
    </Tooltip>
  )
}

function ConnectionRow({
  name,
  detail,
  versionLabel,
  versionWarning,
  tokenAuth,
  active,
  connecting,
  onSelect,
  onEdit,
  onDelete,
}: {
  name: string
  detail: string
  versionLabel: string
  versionWarning?: boolean
  /** Remote rows: whether the connection sends an access token. Not shown
   * for the local row. */
  tokenAuth?: boolean
  active: boolean
  connecting?: boolean
  onSelect: () => void
  onEdit?: () => void
  onDelete?: () => void
}) {
  const hasActions = Boolean(onEdit || onDelete)

  return (
    // The whole row reacts to its two select buttons (name, address). Edit and
    // Delete keep their own hover, so they do not light up the row.
    <div
      data-connection-row=""
      data-active={active}
      className={cn(
        'rounded-md border p-2 transition-colors',
        'has-[[data-row-select]:hover]:bg-foreground/5',
        'has-[[data-row-select]:active]:bg-foreground/10',
        'has-[[data-row-select]:focus-visible]:ring-2 has-[[data-row-select]:focus-visible]:ring-ring/50',
        active && 'border-foreground/20 bg-foreground/[0.04]'
      )}
    >
      {/* Top row: name + version always share full width so versions align */}
      <button
        type="button"
        data-row-select=""
        className={cn(ROW_SELECT_BUTTON, 'w-full gap-2 text-sm font-medium')}
        onClick={onSelect}
        disabled={connecting}
      >
        <span
          className={`size-2 shrink-0 rounded-full ${active ? 'bg-green-500' : 'bg-muted-foreground/35'}`}
        />
        {name}
        {tokenAuth !== undefined && <TokenAuthIcon tokenAuth={tokenAuth} />}
        {active && <Check className="size-3.5 shrink-0 text-green-500" />}
        {connecting && (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        )}
        <span
          className={`ml-auto shrink-0 text-xs font-normal ${
            versionWarning
              ? 'text-amber-600 dark:text-amber-400'
              : 'text-muted-foreground'
          }`}
          title={
            versionWarning ? 'Remote version differs from this app' : undefined
          }
        >
          {versionLabel}
          {versionWarning ? ' · mismatch' : ''}
        </span>
      </button>
      {/* Second row: detail URL + edit/delete actions */}
      <div className="ml-4 flex items-center gap-1">
        <button
          type="button"
          data-row-select=""
          className={cn(
            ROW_SELECT_BUTTON,
            'block min-w-0 flex-1 truncate text-xs text-muted-foreground'
          )}
          onClick={onSelect}
          disabled={connecting}
        >
          {detail}
        </button>
        {hasActions && (
          <div className="flex shrink-0 items-center gap-0.5">
            {onEdit && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label={`Edit ${name}`}
                onClick={onEdit}
                disabled={connecting}
              >
                <Pencil className="size-3.5" />
              </Button>
            )}
            {onDelete && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 text-destructive"
                aria-label={`Delete ${name}`}
                onClick={onDelete}
                disabled={connecting}
              >
                <Trash2 className="size-3.5" />
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
