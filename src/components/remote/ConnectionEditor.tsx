import { REMOTE_INSTALL_ENABLED } from '@/lib/remote-install'
import { PRODUCT_NAME } from '@/lib/build-info'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { HardDriveDownload, KeyRound, Link2, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { isNativeApp } from '@/lib/environment'
import { AtsHttpWarning } from '@/components/remote/AtsHttpWarning'
import {
  ConnectionStyleFields,
  type ServerStyleSource,
} from '@/components/remote/ConnectionStyleFields'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { rememberedInstanceStyle } from '@/lib/instance-info'
import { cn } from '@/lib/utils'
import {
  addRemoteConnection,
  getActiveConnectionId,
  markConnectionSwitch,
  parseOptionalSshPort,
  parseRemoteConnectionInput,
  updateRemoteConnection,
  withTokenFromUrl,
  type ConnectionLinkPrefill,
  type RemoteConnection,
} from '@/lib/remote-connections'
import {
  OnePasswordConnectionPicker,
  useOnePasswordImportAvailable,
  type OnePasswordPrefill,
} from '@/components/remote/OnePasswordConnectionPicker'
import {
  fetchRemoteServerInfo,
  isBlockingProbeError,
  warnRemoteVersionMismatch,
  type RemoteInstanceStyle,
} from '@/lib/remote-version'
import { invoke, listenLocal } from '@/lib/transport'
import {
  activateConnection,
  closeConnectionWindow,
  listConnectionWindows,
  openConnectionWindow,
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

export interface InstallRemoteResult {
  name: string
  url: string
  token: string
  alreadyInstalled: boolean
  installMode: string
  ready: boolean
  log: string
}

/** What the editor does: add a server (optionally prefilled from a
 * `splitkick://connect` link) or edit a saved connection. */
export type ConnectionEditorTarget =
  | { kind: 'new'; prefill?: ConnectionLinkPrefill }
  | { kind: 'edit'; connection: RemoteConnection }

/**
 * How the editor ended:
 * - `added`: saved and opened (its window, or Web Access switched to it);
 * - `updated`: saved; `connection` is the new value;
 * - `reloading`: the window shows this connection and reloads with it.
 */
export type ConnectionEditorResult =
  | { kind: 'added'; id: string }
  | { kind: 'updated'; connection: RemoteConnection }
  | { kind: 'reloading' }

function urlFormFor(target: ConnectionEditorTarget) {
  if (target.kind === 'new') {
    const { name = '', url = '', token = '' } = target.prefill ?? {}
    return { ...EMPTY_URL_FORM, name, url, token }
  }
  const { connection } = target
  return {
    name: connection.name,
    url: connection.url,
    token: connection.token,
    sshUser: connection.sshUser ?? '',
    sshHost: connection.sshHost ?? '',
    sshPort: String(connection.sshPort ?? 22),
  }
}

/** The URL and token to probe, or null while the URL is no valid URL. */
function probeTarget(url: string, token: string) {
  try {
    return parseRemoteConnectionInput(url, token)
  } catch {
    return null
  }
}

/**
 * The server's own group, color and icon for the form (#187): what the
 * server answers once URL and token are known, else the connect link's
 * values (new) or what the server reported last (edit).
 */
function useServerStyle(
  target: ConnectionEditorTarget,
  url: string,
  token: string,
  onePasswordStyle: RemoteInstanceStyle | null
) {
  const debounced = useDebouncedValue(probeTarget(url, token), 400)
  const probe = useQuery({
    queryKey: ['connection-form-probe', debounced?.url, debounced?.token],
    queryFn: () =>
      fetchRemoteServerInfo(
        (debounced as { url: string }).url,
        (debounced as { token: string }).token
      ),
    enabled: debounced !== null,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const linkStyle =
    target.kind === 'new' ? (target.prefill?.instance ?? null) : null
  const fallback: RemoteInstanceStyle | null =
    target.kind === 'new'
      ? (onePasswordStyle ?? linkStyle)
      : rememberedInstanceStyle(target.connection.id)
  const fallbackSource: ServerStyleSource = !fallback
    ? null
    : target.kind === 'edit'
      ? 'remembered'
      : onePasswordStyle
        ? 'onepassword'
        : 'link'
  const answered = probe.data !== undefined && !probe.isError
  return {
    style: answered ? (probe.data?.instance ?? null) : fallback,
    source: answered ? ('server' as const) : fallbackSource,
    status: probe.isError
      ? ('error' as const)
      : answered && !probe.isFetching
        ? ('ok' as const)
        : ('loading' as const),
  }
}

/** Footer row of the editor: Cancel and the submit button. */
function EditorFooter({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      {children}
    </div>
  )
}

/**
 * Add or edit a server connection: Install via SSH, Existing URL, or From
 * 1Password. Shown in the Servers tab's main area, and in the connection
 * dialog where the tab does not exist (phone, recovery screen).
 */
export function ConnectionEditor({
  target,
  reloadApp,
  onDone,
  onCancel,
}: {
  target: ConnectionEditorTarget
  reloadApp: () => void
  onDone: (result: ConnectionEditorResult) => void
  onCancel: () => void
}) {
  const native = isNativeApp()
  const isNew = target.kind === 'new'
  const editingId = target.kind === 'edit' ? target.connection.id : null
  const onePasswordAvailable = useOnePasswordImportAvailable()
  const addModes = availableAddModes(
    native && REMOTE_INSTALL_ENABLED,
    onePasswordAvailable
  )
  const [addMode, setAddMode] = useState<AddMode>(() =>
    isNew && !target.prefill && native && REMOTE_INSTALL_ENABLED
      ? 'install'
      : 'url'
  )
  const [form, setForm] = useState(() => urlFormFor(target))
  // Null: the server's group, color and icon apply (locked).
  const [styleOverride, setStyleOverride] =
    useState<RemoteInstanceStyle | null>(() =>
      target.kind === 'edit' ? (target.connection.styleOverride ?? null) : null
    )
  // Group, color and icon of the item "From 1Password" filled in (#189).
  const [onePasswordStyle, setOnePasswordStyle] =
    useState<RemoteInstanceStyle | null>(null)
  const serverStyle = useServerStyle(
    target,
    form.url,
    form.token,
    onePasswordStyle
  )
  const [installForm, setInstallForm] = useState(EMPTY_INSTALL_FORM)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  // "Filled in from 1Password" note above Save & Connect.
  const [notice, setNotice] = useState<string | null>(null)
  // The markup reads this name; it is busy while a save runs.
  const connectingId = saving ? (editingId ?? 'new') : null

  useEffect(() => {
    if (!installing || !native) return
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
  }, [installing, native])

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
    setOnePasswordStyle(prefill.instance)
    setAddMode('url')
    setError(null)
    setNotice(prefill.notice)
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
      styleOverride: styleOverride ?? undefined,
    }
  }

  /** Probe before a save that reconnects. False when the probe blocks it. */
  const probeAllows = async (url: string, token: string) => {
    try {
      const info = await fetchRemoteServerInfo(url, token)
      warnRemoteVersionMismatch(info.appVersion)
      return { ok: true as const, instanceName: info.instanceName }
    } catch (probeError) {
      // Still allow save/connect; transport/recovery handles auth/network.
      // Block only on failures that no retry can fix (bad token, or an SSO
      // login proxy the desktop app can never sign in to).
      if (isBlockingProbeError(probeError)) {
        setError((probeError as Error).message)
        return { ok: false as const }
      }
      return { ok: true as const, instanceName: null }
    }
  }

  const handleUrlSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setSaving(true)

    try {
      const input = connectionInputFromUrlForm()
      // Normalize URL/token (incl. token-from-query) before probing.
      const normalized = parseRemoteConnectionInput(input.url, input.token)

      if (!editingId) {
        const probe = await probeAllows(normalized.url, normalized.token)
        if (!probe.ok) return
        // An empty name takes the server's Instance Name.
        const connection = await addRemoteConnection({
          ...input,
          name: input.name.trim() || probe.instanceName || '',
        })
        await activateConnection(connection.id, reloadApp)
        onDone({ kind: 'added', id: connection.id })
        return
      }

      const activeId = getActiveConnectionId()
      const openIds = native ? await listConnectionWindows() : []
      const showing = editingId === activeId || openIds.includes(editingId)
      if (showing) {
        const probe = await probeAllows(normalized.url, normalized.token)
        if (!probe.ok) return
        const updated = await updateRemoteConnection(editingId, input)
        if (native && editingId !== activeId) {
          // Another window shows this connection with the old URL or token.
          // Rebuild it so it picks up the edit.
          await closeConnectionWindow(editingId)
          await openConnectionWindow(editingId)
          onDone({ kind: 'updated', connection: updated })
          return
        }
        markConnectionSwitch()
        reloadApp()
        onDone({ kind: 'reloading' })
        return
      }
      const updated = await updateRemoteConnection(editingId, input)
      onDone({ kind: 'updated', connection: updated })
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : String(submitError)
      )
    } finally {
      setSaving(false)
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
    setProgress('Starting remote install')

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
      setInstalling(false)
      setProgress(null)
      onDone({ kind: 'added', id: connection.id })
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

  return showInstallForm ? (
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
        Requires SSH key auth to the host (no password prompt). {PRODUCT_NAME}{' '}
        installs its server (the same version as this app) from the{' '}
        {PRODUCT_NAME} release, checks health/ready/auth, then adds the
        connection when everything is green. The server listens on plain HTTP on
        all interfaces. On a tailnet, connect by IP address, or run{' '}
        <code>tailscale serve --bg {installForm.jeanPort || 3460}</code> on the
        host and use its HTTPS address: plain HTTP sends the token unencrypted,
        and macOS blocks it to domain names.
      </p>
      {progress && (
        <div className="flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <Spinner className="mt-0.5 size-3.5 shrink-0" />
          <span>{progress}</span>
        </div>
      )}
      {error && (
        <p className="whitespace-pre-wrap text-sm text-destructive">{error}</p>
      )}
      <EditorFooter>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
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
      </EditorFooter>
    </form>
  ) : showOnePassword ? (
    <div className="space-y-4">
      <AddModeTabs modes={addModes} mode={addMode} onChange={changeAddMode} />
      <OnePasswordConnectionPicker onPick={fillFromOnePassword} />
      <EditorFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </EditorFooter>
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
          placeholder="https://splitkick.example.com/?token=..."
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
      <ConnectionStyleFields
        name={form.name}
        serverStyle={serverStyle.style}
        source={serverStyle.source}
        status={serverStyle.status}
        override={styleOverride}
        onChange={setStyleOverride}
        disabled={connectingId !== null}
      />
      <div className="space-y-2 rounded-md border p-3">
        <div>
          <p className="text-sm font-medium">SSH for editor (Zed)</p>
          <p className="text-xs text-muted-foreground">
            Used when Open in Editor runs against this remote. Defaults host to
            the Web Access hostname when left blank.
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
      <EditorFooter>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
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
      </EditorFooter>
    </form>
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
export function availableAddModes(
  install: boolean,
  onePassword: boolean
): AddMode[] {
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
