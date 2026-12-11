import { REMOTE_INSTALL_ENABLED } from '@/lib/remote-install'
import { confirmAction } from '@/components/ui/confirm-dialog'
import { PRODUCT_NAME } from '@/lib/build-info'
import {
  useCallback,
  useEffect,
  useState,
  type ComponentProps,
  type FormEvent,
} from 'react'
import {
  Check,
  HardDriveDownload,
  KeyRound,
  Link2,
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
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { isNativeApp } from '@/lib/environment'
import { AtsHttpWarning } from '@/components/remote/AtsHttpWarning'
import { reloadApp as reloadWebApp } from '@/lib/web-reload-log'
import { cn } from '@/lib/utils'
import {
  LOCAL_CONNECTION_ID,
  addRemoteConnection,
  getActiveConnectionId,
  isConnectionWindow,
  markConnectionSwitch,
  parseConnectionLink,
  parseOptionalSshPort,
  parseRemoteConnectionInput,
  withTokenFromUrl,
  removeRemoteConnection,
  updateRemoteConnection,
  useRemoteConnections,
  type ConnectionLinkPrefill,
  type RemoteConnection,
} from '@/lib/remote-connections'
import { DISMISS_TRANSIENT_UI_EVENT } from '@/lib/dismiss-transient-ui'
import {
  OnePasswordConnectionPicker,
  useOnePasswordImportAvailable,
  type OnePasswordPrefill,
} from '@/components/remote/OnePasswordConnectionPicker'
import {
  checkRemoteVersionCompatibility,
  fetchRemoteServerInfo,
  formatJeanVersionLabel,
  formatRemoteServerLabel,
  getLocalJeanVersion,
  isBlockingProbeError,
  warnRemoteVersionMismatch,
} from '@/lib/remote-version'
import { invoke, listenLocal, listenMenu } from '@/lib/transport'
import {
  activateConnection,
  closeConnectionWindow,
  listConnectionWindows,
  CONNECTION_LINK_EVENT,
  OPEN_CONNECTIONS_EVENT,
  openConnectionWindow,
  showConnectionsInMainWindow,
} from '@/lib/connection-windows'

const EMPTY_URL_FORM = {
  name: '',
  url: '',
  token: '',
  sshUser: '',
  sshHost: '',
  sshPort: '22',
}
const EMPTY_INSTALL_FORM = {
  name: '',
  user: '',
  host: '',
  sshPort: '22',
  jeanPort: '3460',
}

type AddMode = 'url' | 'install' | 'onepassword'
type EditorMode = null | 'new' | string

export interface InstallRemoteResult {
  name: string
  url: string
  token: string
  alreadyInstalled: boolean
  installMode: string
  ready: boolean
  log: string
}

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
  const [editingId, setEditingId] = useState<EditorMode>(null)
  const [addMode, setAddMode] = useState<AddMode>('url')
  const [form, setForm] = useState(EMPTY_URL_FORM)
  const [installForm, setInstallForm] = useState(EMPTY_INSTALL_FORM)
  const [error, setError] = useState<string | null>(null)
  const [connectingId, setConnectingId] = useState<string | null>(null)
  const [versions, setVersions] = useState<Record<string, VersionState>>({})
  const [installing, setInstalling] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  // "Filled in from 1Password" note above Save & Connect.
  const [notice, setNotice] = useState<string | null>(null)
  const onePasswordAvailable = useOnePasswordImportAvailable()
  const addModes = availableAddModes(
    native && REMOTE_INSTALL_ENABLED,
    onePasswordAvailable
  )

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
    if (!open || editingId) return
    void refreshVersions(
      connectionWindow
        ? connections.filter(connection => connection.id === activeId)
        : connections
    )
    // connectionIds captures membership changes without depending on array identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editingId, connectionIds, connectionWindow, refreshVersions])

  // "Manage all connections" in a connection window opens this dialog in main.
  useEffect(() => {
    if (!native || connectionWindow) return
    let disposed = false
    const unlistens: (() => void)[] = []
    const keep = (fn: () => void) => {
      if (disposed) fn()
      else unlistens.push(fn)
    }
    // A splitkick://connect link waits in the shell until this window takes it:
    // on mount (the link started the app) and on each new link.
    const takeLink = async () => {
      const link = await invoke<string | null>('take_pending_connection_link')
      const prefill = link ? parseConnectionLink(link) : null
      if (!prefill || disposed) return
      window.dispatchEvent(
        new CustomEvent('open-remote-connections', { detail: { prefill } })
      )
    }
    void listenMenu(OPEN_CONNECTIONS_EVENT, () => setOpen(true)).then(keep)
    void listenMenu(CONNECTION_LINK_EVENT, () => void takeLink()).then(keep)
    void takeLink().catch(() => undefined)
    return () => {
      disposed = true
      unlistens.forEach(fn => fn())
    }
  }, [native, connectionWindow])

  useEffect(() => {
    const handleOpen = (event: Event) => {
      setOpen(true)
      const detail = (
        event as CustomEvent<{ id?: string; prefill?: ConnectionLinkPrefill }>
      ).detail
      if (detail?.prefill) {
        // From a splitkick://connect link: fill in "Add remote", never save.
        setEditingId('new')
        setAddMode('url')
        setForm({ ...EMPTY_URL_FORM, ...detail.prefill })
        setNotice(null)
        setError(null)
        setProgress(null)
        setInstalling(false)
        return
      }
      const id = detail?.id
      const connection = connections.find(item => item.id === id)
      if (connection) {
        setEditingId(connection.id)
        setAddMode('url')
        setForm({
          name: connection.name,
          url: connection.url,
          token: connection.token,
          sshUser: connection.sshUser ?? '',
          sshHost: connection.sshHost ?? '',
          sshPort: String(connection.sshPort ?? 22),
        })
        setError(null)
        setProgress(null)
        setInstalling(false)
      }
    }
    window.addEventListener('open-remote-connections', handleOpen)
    return () =>
      window.removeEventListener('open-remote-connections', handleOpen)
  }, [connections])

  // Close when remote connection recovery dismisses transient UI (#623).
  useEffect(() => {
    const handleDismiss = () => {
      setOpen(false)
      setEditingId(null)
    }
    window.addEventListener(DISMISS_TRANSIENT_UI_EVENT, handleDismiss)
    return () =>
      window.removeEventListener(DISMISS_TRANSIENT_UI_EVENT, handleDismiss)
  }, [])

  useEffect(() => {
    if (!open || !installing || !native) return
    let disposed = false
    let unlisten: (() => void) | undefined

    void listenLocal<{ step: string; message: string }>(
      'remote-install:progress',
      event => {
        if (!disposed) setProgress(event.payload.message)
      }
    ).then(fn => {
      if (disposed) fn()
      else unlisten = fn
    })

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [open, installing, native])

  const beginAdd = () => {
    setNotice(null)
    setEditingId('new')
    setAddMode(native && REMOTE_INSTALL_ENABLED ? 'install' : 'url')
    setForm(EMPTY_URL_FORM)
    setInstallForm(EMPTY_INSTALL_FORM)
    setError(null)
    setProgress(null)
    setInstalling(false)
  }

  const beginEdit = (connection: RemoteConnection) => {
    setNotice(null)
    setEditingId(connection.id)
    setAddMode('url')
    setForm({
      name: connection.name,
      url: connection.url,
      token: connection.token,
      sshUser: connection.sshUser ?? '',
      sshHost: connection.sshHost ?? '',
      sshPort: String(connection.sshPort ?? 22),
    })
    setError(null)
    setProgress(null)
    setInstalling(false)
  }

  const connectionInputFromUrlForm = () => {
    const sshPort = parseOptionalSshPort(form.sshPort)
    return {
      name: form.name,
      url: form.url,
      token: form.token,
      sshUser: form.sshUser.trim() || undefined,
      sshHost: form.sshHost.trim() || undefined,
      sshPort,
    }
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

  const handleUrlSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setConnectingId(editingId === 'new' ? 'new' : editingId)

    try {
      const input = connectionInputFromUrlForm()
      // Normalize URL/token (incl. token-from-query) before probing.
      const normalized = parseRemoteConnectionInput(input.url, input.token)

      if (editingId === 'new') {
        let instanceName: string | null = null
        try {
          const info = await fetchRemoteServerInfo(
            normalized.url,
            normalized.token
          )
          warnRemoteVersionMismatch(info.appVersion)
          instanceName = info.instanceName
        } catch (probeError) {
          // Still allow save/connect; transport/recovery handles auth/network.
          // Block only on failures that no retry can fix (bad token, or an SSO
          // login proxy the desktop app can never sign in to).
          if (isBlockingProbeError(probeError)) {
            setError((probeError as Error).message)
            return
          }
        }
        // An empty name takes the server's Instance Name.
        const connection = await addRemoteConnection({
          ...input,
          name: input.name.trim() || instanceName || '',
        })
        await activateConnection(connection.id, reloadApp)
        setOpen(false)
        return
      }
      if (editingId) {
        const showing = editingId === activeId || openIds.includes(editingId)
        if (showing) {
          try {
            const info = await fetchRemoteServerInfo(
              normalized.url,
              normalized.token
            )
            warnRemoteVersionMismatch(info.appVersion)
          } catch (probeError) {
            // Allow reconnect; recovery screen handles hard failures.
            if (isBlockingProbeError(probeError)) {
              setError((probeError as Error).message)
              return
            }
          }
          await updateRemoteConnection(editingId, input)
          if (native && editingId !== activeId) {
            // Another window shows this connection with the old URL or token.
            // Rebuild it so it picks up the edit.
            await closeConnectionWindow(editingId)
            await openConnectionWindow(editingId)
            setEditingId(null)
            return
          }
          markConnectionSwitch()
          reloadApp()
          return
        }
        const updated = await updateRemoteConnection(editingId, input)
        // Probe after save so the list shows the new version promptly.
        void refreshVersions(
          connections.map(item => (item.id === editingId ? updated : item))
        )
        setEditingId(null)
      }
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : String(submitError)
      )
    } finally {
      setConnectingId(null)
    }
  }

  const handleInstallSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!native) {
      setError(
        `Remote install is only available in the native ${PRODUCT_NAME} app.`
      )
      return
    }

    const user = installForm.user.trim()
    const host = installForm.host.trim()
    if (!user || !host) {
      setError('SSH user and host/IP are required.')
      return
    }

    const sshPort = Number(installForm.sshPort || '22')
    const jeanPort = Number(installForm.jeanPort || '3460')
    if (
      !Number.isInteger(sshPort) ||
      sshPort < 1 ||
      sshPort > 65535 ||
      !Number.isInteger(jeanPort) ||
      jeanPort < 1 ||
      jeanPort > 65535
    ) {
      setError('SSH and server ports must be integers between 1 and 65535.')
      return
    }

    setError(null)
    setInstalling(true)
    setProgress('Starting remote install…')

    try {
      const result = await invoke<InstallRemoteResult>(
        'install_remote_jean_server',
        {
          name: installForm.name.trim() || null,
          user,
          host,
          sshPort,
          jeanPort,
          userInstall: null,
        }
      )

      if (!result.ready) {
        throw new Error('Remote Splitkick server did not report ready.')
      }

      const connection = await addRemoteConnection({
        name: result.name,
        url: result.url,
        token: result.token,
        sshUser: user,
        sshHost: host,
        sshPort,
      })
      await activateConnection(connection.id, reloadApp)
      setOpen(false)
    } catch (installError) {
      setError(
        installError instanceof Error
          ? installError.message
          : String(installError)
      )
      setInstalling(false)
      setProgress(null)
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

  const isNew = editingId === 'new'
  const showInstallForm = isNew && addMode === 'install'
  const showOnePassword =
    isNew && addMode === 'onepassword' && onePasswordAvailable

  const changeAddMode = (mode: AddMode) => {
    setAddMode(mode)
    setError(null)
    setNotice(null)
  }

  // Fill the Existing URL form; the user saves it with Save & Connect.
  const fillFromOnePassword = (prefill: OnePasswordPrefill) => {
    setForm({
      ...EMPTY_URL_FORM,
      name: prefill.name,
      url: prefill.url,
      token: prefill.token,
    })
    setAddMode('url')
    setError(null)
    setNotice(prefill.notice)
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {showTrigger && (
        <DialogTrigger asChild>
          <ServerButton remoteActive={remoteActive} />
        </DialogTrigger>
      )}
      {/* Above RemoteConnectionRecovery (z-100) so Edit connection works while offline. */}
      <DialogContent className="sm:max-w-md z-[110]" overlayClassName="z-[110]">
        <DialogHeader>
          <DialogTitle>Server connections</DialogTitle>
          <DialogDescription>
            {connectionWindow
              ? `This window is connected to ${thisConnection?.name ?? 'a remote server'}.`
              : 'Connect this client to Local or a remote Web Access server.'}
          </DialogDescription>
        </DialogHeader>

        {editingId ? (
          showInstallForm ? (
            <form className="space-y-4" onSubmit={handleInstallSubmit}>
              <AddModeTabs
                modes={addModes}
                mode={addMode}
                onChange={mode => {
                  if (installing) return
                  changeAddMode(mode)
                }}
                disabled={installing}
              />
              <div className="space-y-1.5">
                <Label htmlFor="remote-install-name">Name</Label>
                <Input
                  id="remote-install-name"
                  value={installForm.name}
                  onChange={event =>
                    setInstallForm(current => ({
                      ...current,
                      name: event.target.value,
                    }))
                  }
                  placeholder="Build server"
                  disabled={installing}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="remote-install-user">SSH user</Label>
                  <Input
                    id="remote-install-user"
                    value={installForm.user}
                    onChange={event =>
                      setInstallForm(current => ({
                        ...current,
                        user: event.target.value,
                      }))
                    }
                    placeholder="ubuntu"
                    required
                    disabled={installing}
                    autoComplete="username"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="remote-install-host">Host / IP</Label>
                  <Input
                    id="remote-install-host"
                    value={installForm.host}
                    onChange={event =>
                      setInstallForm(current => ({
                        ...current,
                        host: event.target.value,
                      }))
                    }
                    placeholder="192.168.1.50"
                    required
                    disabled={installing}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="remote-install-ssh-port">SSH port</Label>
                  <Input
                    id="remote-install-ssh-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={installForm.sshPort}
                    onChange={event =>
                      setInstallForm(current => ({
                        ...current,
                        sshPort: event.target.value,
                      }))
                    }
                    disabled={installing}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="remote-install-jean-port">Server port</Label>
                  <Input
                    id="remote-install-jean-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={installForm.jeanPort}
                    onChange={event =>
                      setInstallForm(current => ({
                        ...current,
                        jeanPort: event.target.value,
                      }))
                    }
                    disabled={installing}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Requires SSH key auth to the host (no password prompt).{' '}
                {PRODUCT_NAME} installs its server (the same version as this
                app) from the {PRODUCT_NAME} release, checks health/ready/auth,
                then adds the connection when everything is green. The server
                listens on plain HTTP on all interfaces. On a tailnet, connect
                by IP address, or run{' '}
                <code>tailscale serve --bg {installForm.jeanPort || 3460}</code>{' '}
                on the host and use its HTTPS address: plain HTTP sends the
                token unencrypted, and macOS blocks it to domain names.
              </p>
              {progress && (
                <div className="flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
                  <Spinner className="mt-0.5 size-3.5 shrink-0" />
                  <span>{progress}</span>
                </div>
              )}
              {error && (
                <p className="whitespace-pre-wrap text-sm text-destructive">
                  {error}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setEditingId(null)}
                  disabled={installing}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={installing}>
                  {installing ? (
                    <>
                      <Spinner className="mr-2 size-4" />
                      Installing…
                    </>
                  ) : (
                    <>
                      <HardDriveDownload className="mr-2 size-4" />
                      Install & Connect
                    </>
                  )}
                </Button>
              </DialogFooter>
            </form>
          ) : showOnePassword ? (
            <div className="space-y-4">
              <AddModeTabs
                modes={addModes}
                mode={addMode}
                onChange={changeAddMode}
              />
              <OnePasswordConnectionPicker onPick={fillFromOnePassword} />
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setEditingId(null)
                    setError(null)
                  }}
                >
                  Cancel
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <form className="space-y-4" onSubmit={handleUrlSubmit}>
              {isNew && (
                <AddModeTabs
                  modes={addModes}
                  mode={addMode}
                  onChange={changeAddMode}
                  disabled={connectingId !== null}
                />
              )}
              <div className="space-y-1.5">
                <Label htmlFor="remote-name">Name</Label>
                <Input
                  id="remote-name"
                  value={form.name}
                  onChange={event =>
                    setForm(current => ({
                      ...current,
                      name: event.target.value,
                    }))
                  }
                  placeholder="Build server"
                  disabled={connectingId !== null}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="remote-url">Web Access URL</Label>
                <Input
                  id="remote-url"
                  value={form.url}
                  onChange={event =>
                    setForm(current => ({
                      ...current,
                      ...withTokenFromUrl(event.target.value, current.token),
                    }))
                  }
                  placeholder="https://jean.example.com/?token=..."
                  required
                  disabled={connectingId !== null}
                />
                <AtsHttpWarning url={form.url} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="remote-token">Access token</Label>
                <Input
                  id="remote-token"
                  type="password"
                  value={form.token}
                  onChange={event =>
                    setForm(current => ({
                      ...current,
                      token: event.target.value,
                    }))
                  }
                  placeholder="Filled in from a URL with ?token="
                  disabled={connectingId !== null}
                />
              </div>
              <div className="space-y-2 rounded-md border p-3">
                <div>
                  <p className="text-sm font-medium">SSH for editor (Zed)</p>
                  <p className="text-xs text-muted-foreground">
                    Used when Open in Editor runs against this remote. Defaults
                    host to the Web Access hostname when left blank.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="remote-ssh-user">SSH user</Label>
                    <Input
                      id="remote-ssh-user"
                      value={form.sshUser}
                      onChange={event =>
                        setForm(current => ({
                          ...current,
                          sshUser: event.target.value,
                        }))
                      }
                      placeholder="ubuntu"
                      autoComplete="username"
                      disabled={connectingId !== null}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="remote-ssh-host">SSH host</Label>
                    <Input
                      id="remote-ssh-host"
                      value={form.sshHost}
                      onChange={event =>
                        setForm(current => ({
                          ...current,
                          sshHost: event.target.value,
                        }))
                      }
                      placeholder="Same as Web Access host"
                      disabled={connectingId !== null}
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="remote-ssh-port">SSH port</Label>
                  <Input
                    id="remote-ssh-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={form.sshPort}
                    onChange={event =>
                      setForm(current => ({
                        ...current,
                        sshPort: event.target.value,
                      }))
                    }
                    disabled={connectingId !== null}
                  />
                </div>
              </div>
              {notice && !error && (
                <p className="text-sm text-muted-foreground">{notice}</p>
              )}
              {error && <p className="text-sm text-destructive">{error}</p>}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setEditingId(null)
                    setError(null)
                  }}
                  disabled={connectingId !== null}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={connectingId !== null}>
                  {connectingId !== null && (
                    <Loader2 className="mr-2 size-4 animate-spin" />
                  )}
                  {isNew ? 'Save & Connect' : 'Save'}
                </Button>
              </DialogFooter>
            </form>
          )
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

/**
 * The sidebar's Server button. It only asks the dialog to open: the main
 * window mounts the dialog once (MainWindow), so a hidden sidebar does not
 * take the dialog, and the links that open it, away with it.
 */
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

const ADD_MODE_TABS: {
  id: AddMode
  label: string
  icon: typeof HardDriveDownload
}[] = [
  { id: 'install', label: 'Install via SSH', icon: HardDriveDownload },
  { id: 'url', label: 'Existing URL', icon: Link2 },
  { id: 'onepassword', label: 'From 1Password', icon: KeyRound },
]

/** The add methods this window offers; "Existing URL" always. */
function availableAddModes(install: boolean, onePassword: boolean): AddMode[] {
  return ADD_MODE_TABS.map(tab => tab.id).filter(
    id =>
      id === 'url' ||
      (id === 'install' && install) ||
      (id === 'onepassword' && onePassword)
  )
}

/** Shown only when there is more than one method to choose from. */
function AddModeTabs({
  modes,
  mode,
  onChange,
  disabled = false,
}: {
  modes: AddMode[]
  mode: AddMode
  onChange: (mode: AddMode) => void
  disabled?: boolean
}) {
  if (modes.length < 2) return null
  return (
    <div
      role="tablist"
      aria-label="Add connection method"
      className="flex border-b border-border"
    >
      {ADD_MODE_TABS.filter(tab => modes.includes(tab.id)).map(tab => {
        const selected = mode === tab.id
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            disabled={disabled}
            onClick={() => onChange(tab.id)}
            className={cn(
              'flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-sm font-medium transition-colors',
              'border-b-2 hover:bg-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              'disabled:pointer-events-none disabled:opacity-50',
              selected
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground'
            )}
          >
            <tab.icon className="size-3.5" />
            {tab.label}
          </button>
        )
      })}
    </div>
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
