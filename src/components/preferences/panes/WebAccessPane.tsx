import { PRODUCT_NAME } from '@/lib/build-info'
import { confirmAction } from '@/components/ui/confirm-dialog'
import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Copy,
  Link2,
  Eye,
  EyeOff,
  ExternalLink,
  KeyRound,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from '@/components/ui/tooltip'
import { usePreferences, usePatchPreferences } from '@/services/preferences'
import type { AppPreferences } from '@/types/preferences'
import { invoke } from '@/lib/transport'
import { toast } from 'sonner'
import { openExternal } from '@/lib/platform'
import { copyToClipboard } from '@/lib/clipboard'
import { connectionLink } from '@/lib/remote-connections'
import { SettingsSection } from '../SettingsSection'
import { WebAccessDeviceSection } from './WebAccessDeviceSection'
import { ConnectionQrButton } from './ConnectionQrButton'
import { InstanceColorSwatches } from './InstanceColorSwatches'
import { useIsMobile } from '@/hooks/use-mobile'
import { isLocalBackend } from '@/lib/environment'

const LOOPBACK_BIND_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])
const WILDCARD_BIND_HOSTS = new Set(['0.0.0.0', '::'])

function getConfiguredBindHost(
  preferences: AppPreferences | undefined
): string {
  const explicit = preferences?.http_server_bind_host?.trim()
  if (explicit) return explicit
  return (preferences?.http_server_localhost_only ?? true)
    ? '127.0.0.1'
    : '0.0.0.0'
}

function isLoopbackBindHost(host: string | null | undefined): boolean {
  return host != null && LOOPBACK_BIND_HOSTS.has(host.trim().toLowerCase())
}

function isWildcardBindHost(host: string | null | undefined): boolean {
  return host != null && WILDCARD_BIND_HOSTS.has(host.trim().toLowerCase())
}

function getUrlHostname(url: string | null | undefined): string | null {
  if (!url) return null

  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase()
  } catch {
    return null
  }
}

function hasUsableBoundUrl(url: string | null | undefined): boolean {
  const hostname = getUrlHostname(url)
  return hostname != null && !isWildcardBindHost(hostname)
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const InlineField: React.FC<{
  label: string
  description?: React.ReactNode
  children: React.ReactNode
}> = ({ label, description, children }) => (
  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
    <div className="space-y-0.5 sm:w-56 sm:shrink-0 lg:w-72">
      <Label className="text-sm text-foreground">{label}</Label>
      {description && (
        <div className="text-xs text-muted-foreground">{description}</div>
      )}
    </div>
    {children}
  </div>
)

interface ServerStatus {
  running: boolean
  port: number | null
  url: string | null
  token: string | null
  bind_host?: string | null
  localhost_only: boolean | null
}

/** `get_tailscale_info` (jean-core `http_server/tailscale.rs`, #151). */
export interface TailscaleServe {
  url: string
  proxyTarget: string
  servesSplitkick: boolean
  funnel: boolean
}

export interface TailscaleInfo {
  installed: boolean
  running: boolean
  /** `BackendState` (`Running`, `Stopped`, `NeedsLogin`, ...); null when unread. */
  state: string | null
  /** Short reason when the CLI call failed (timeout, exit code, not JSON). */
  error: string | null
  /** Text the CLI printed next to the JSON, e.g. a version warning. */
  warning: string | null
  tailnetName: string | null
  magicDnsEnabled: boolean
  dnsName: string | null
  ips: string[]
  serves: TailscaleServe[]
  port: number
}

const AccessUrlRow: React.FC<{
  url: string
  onOpen: (url: string) => void
  onCopy: (url: string) => void
  onCopyConnectionLink?: (url: string) => void
  /** Connection link for the QR code button; no button when absent (#150). */
  qrLink?: string
  /** Where the URL comes from (e.g. "Tailscale"), shown above it with `hint`. */
  label?: string
  hint?: string
}> = ({ url, onOpen, onCopy, onCopyConnectionLink, qrLink, label, hint }) => {
  const row = (
    <div className="flex items-center gap-2">
      <Input
        type="text"
        className="w-64 font-mono text-base md:text-xs"
        value={url}
        readOnly
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon" onClick={() => onOpen(url)}>
            <ExternalLink className="h-4 w-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Open in browser</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon" onClick={() => onCopy(url)}>
            <Copy className="h-4 w-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Copy URL</TooltipContent>
      </Tooltip>
      {onCopyConnectionLink && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Copy connection link"
              onClick={() => onCopyConnectionLink(url)}
            >
              <Link2 className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            Copy connection link for another {PRODUCT_NAME}
          </TooltipContent>
        </Tooltip>
      )}
      {qrLink && <ConnectionQrButton url={url} link={qrLink} />}
    </div>
  )
  if (!label) return row
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">
          {label}
        </span>
        {hint && <span>{hint}</span>}
      </div>
      {row}
    </div>
  )
}

async function copyText(text: string, message: string) {
  try {
    await copyToClipboard(text)
    toast.success(message)
  } catch (error) {
    toast.error(getErrorMessage(error))
  }
}

/** Why Tailscale shows no connection: a CLI failure or the backend state. */
function tailscaleNotRunningMessage(info: TailscaleInfo): string {
  if (info.error) return `Could not read Tailscale status: ${info.error}`
  switch (info.state) {
    case 'Stopped':
      return 'Tailscale is stopped. Connect it in the Tailscale app.'
    case 'NeedsLogin':
      return 'Tailscale needs login. Log in with the Tailscale app.'
    case 'NeedsMachineAuth':
      return 'Tailscale waits until a tailnet admin approves this machine.'
    case 'Starting':
      return 'Tailscale is starting.'
    default:
      return info.state
        ? `Tailscale is installed but not connected (state ${info.state}).`
        : 'Tailscale is installed but not connected.'
  }
}

/** The `tailscale serve` command for this port, with a copy button. */
const ServeCommand: React.FC<{ port: number }> = ({ port }) => {
  const command = `tailscale serve --bg ${port}`
  return (
    <div className="flex items-center gap-2">
      <code className="rounded bg-muted px-2 py-1 font-mono text-xs">
        {command}
      </code>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Copy serve command"
            onClick={() => copyText(command, 'Command copied')}
          >
            <Copy className="h-4 w-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Copy command</TooltipContent>
      </Tooltip>
    </div>
  )
}

const TailscaleSection: React.FC<{ info: TailscaleInfo }> = ({ info }) => {
  const serve = info.serves.find(s => s.servesSplitkick)

  return (
    <SettingsSection
      title="Tailscale"
      anchorId="pref-web-access-section-tailscale"
    >
      <div className="space-y-4">
        {!info.running ? (
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">
              {tailscaleNotRunningMessage(info)}
            </p>
            {info.error && (
              <p className="text-xs text-muted-foreground">
                Check that the Tailscale app is open, then run{' '}
                <code className="text-foreground">tailscale status</code> in a
                terminal. The app log has the details.
              </p>
            )}
          </div>
        ) : (
          <>
            <InlineField
              label="MagicDNS name"
              description={
                info.tailnetName ? `Tailnet ${info.tailnetName}` : undefined
              }
            >
              <div className="flex flex-col gap-1">
                {info.dnsName && (
                  <div className="flex items-center gap-2">
                    <Input
                      type="text"
                      className="w-64 font-mono text-base md:text-xs"
                      value={info.dnsName}
                      readOnly
                    />
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="Copy MagicDNS name"
                          onClick={() =>
                            copyText(info.dnsName ?? '', 'Name copied')
                          }
                        >
                          <Copy className="h-4 w-4" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>Copy name</TooltipContent>
                    </Tooltip>
                  </div>
                )}
                {!info.magicDnsEnabled && (
                  <div className="text-xs text-muted-foreground">
                    MagicDNS is off in this tailnet. Use the Tailscale IP
                    {info.ips[0] ? ` (${info.ips[0]})` : ''} instead.
                  </div>
                )}
              </div>
            </InlineField>

            <InlineField
              label="tailscale serve"
              description="HTTPS on your tailnet, with a valid certificate"
            >
              {serve ? (
                <div className="flex items-center gap-1.5">
                  <div className="h-2 w-2 rounded-full bg-green-500" />
                  <span className="text-xs text-muted-foreground">
                    Served via tailscale serve at{' '}
                    <code className="text-foreground">{serve.url}</code>
                  </span>
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">
                    Not served. To get an HTTPS URL, run this in a terminal:
                  </span>
                  <ServeCommand port={info.port} />
                </div>
              )}
            </InlineField>

            {serve?.funnel && (
              <div className="flex items-start gap-3 rounded-md border border-amber-500/50 bg-amber-500/10 p-3">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
                <div className="text-sm text-amber-600 dark:text-amber-400">
                  <strong>Public on the internet:</strong> Tailscale Funnel is
                  on for {serve.url}. Anyone can reach {PRODUCT_NAME} there, not
                  only your tailnet. Keep the access token on, or turn Funnel
                  off with <code>tailscale funnel reset</code>.
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </SettingsSection>
  )
}

/** `get_onepassword_status` (jean-core `onepassword.rs`). */
interface OnePasswordStatus {
  installed: boolean
}

/** One access URL for the 1Password item; the token is added in Rust. */
export interface OnePasswordItemUrl {
  label: string
  href: string
}

/** The Tailscale IP tailnet peers reach the server on, or null. */
function tailnetIp(
  bindHost: string,
  tailscale: TailscaleInfo | undefined
): string | null {
  if (!tailscale?.running) return null
  const host = bindHost.trim().toLowerCase()
  const ip = isWildcardBindHost(host)
    ? tailscale.ips.find(ip => !ip.includes(':'))
    : tailscale.ips.find(ip => ip.toLowerCase() === host)
  if (!ip) return null
  return ip.includes(':') ? `[${ip}]` : ip
}

/**
 * The URLs other devices can use, best first: the first one is the item's
 * main URL and goes into the connect links (#190). Order: the
 * `tailscale serve` HTTPS URL, the MagicDNS name, the Tailscale IP, then
 * the bound URL (not loopback). The Tailscale addresses need a server bound
 * to all addresses or to a Tailscale IP.
 */
export function onePasswordItemUrls({
  boundUrl,
  bindHost,
  port,
  tailscaleServeUrl,
  tailscale,
}: {
  boundUrl: string | null
  bindHost: string
  port: number | null
  tailscaleServeUrl: string | null
  tailscale: TailscaleInfo | undefined
}): OnePasswordItemUrl[] {
  const urls: OnePasswordItemUrl[] = []
  const add = (label: string, href: string | null) => {
    if (href && !urls.some(url => url.href === href)) {
      urls.push({ label, href })
    }
  }
  add('Tailscale', tailscaleServeUrl)
  const ip = port != null ? tailnetIp(bindHost, tailscale) : null
  if (ip) {
    if (tailscale?.magicDnsEnabled && tailscale.dnsName) {
      add('Tailscale MagicDNS', `http://${tailscale.dnsName}:${port}`)
    }
    add('Tailscale IP', `http://${ip}:${port}`)
  }
  add('Web Access', boundUrl)
  return urls
}

/** `save_web_access_to_onepassword` (#190). */
export interface OnePasswordSaveResult {
  title: string
  updated: boolean
  /** Sign-in address of the account written to. */
  account?: string | null
  vault?: string | null
  /** Other items for this server that were left as they are. */
  otherMatches?: number
}

/** Toast text after a save: what was written, and where. */
export function onePasswordSaveMessage(result: OnePasswordSaveResult): {
  title: string
  description: string | undefined
} {
  const title = result.updated
    ? `Updated “${result.title}” in 1Password`
    : `Added “${result.title}” to 1Password`
  const place = [result.account, result.vault].filter(Boolean).join(' › ')
  const lines = place ? [`In ${place}.`] : []
  const others = result.otherMatches ?? 0
  if (others > 0) {
    lines.push(
      others === 1
        ? '1 other item for this server was left as it is.'
        : `${others} other items for this server were left as they are.`
    )
  }
  return { title, description: lines.join(' ') || undefined }
}

/** Why the main address is not a `tailscale serve` URL, or null. */
const TailscaleAddressNote: React.FC<{
  tailscale: TailscaleInfo | undefined
}> = ({ tailscale }) => {
  if (!tailscale) return null
  if (!tailscale.installed) return <span>Tailscale is not installed.</span>
  if (!tailscale.running)
    return <span>{tailscaleNotRunningMessage(tailscale)}</span>
  if (tailscale.serves.some(serve => serve.servesSplitkick)) return null
  return (
    <>
      <span>tailscale serve is off. For an HTTPS main address, run:</span>
      <ServeCommand port={tailscale.port} />
    </>
  )
}

const OnePasswordButton: React.FC<{
  urls: OnePasswordItemUrl[]
  tailscale: TailscaleInfo | undefined
}> = ({ urls, tailscale }) => {
  const [saving, setSaving] = useState(false)
  const handleClick = useCallback(async () => {
    setSaving(true)
    const toastId = toast.loading('Saving to 1Password', {
      description: 'Approve the 1Password prompt if it shows.',
    })
    try {
      const result = await invoke<OnePasswordSaveResult>(
        'save_web_access_to_onepassword',
        { urls }
      )
      const message = onePasswordSaveMessage(result)
      toast.success(message.title, {
        id: toastId,
        description: message.description,
      })
    } catch (error) {
      toast.error('Could not save to 1Password', {
        id: toastId,
        description: getErrorMessage(error),
      })
    } finally {
      setSaving(false)
    }
  }, [urls])

  return (
    <InlineField
      label="1Password"
      description="Save the access URLs and the token as a 1Password login item"
    >
      <div className="flex flex-col gap-1">
        <Button
          variant="outline"
          className="w-fit"
          onClick={() => void handleClick()}
          disabled={saving || urls.length === 0}
        >
          <KeyRound className="h-4 w-4" />
          Add to 1Password
        </Button>
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          {urls[0] ? (
            <span>
              Main address:{' '}
              <code className="text-foreground">{urls[0].href}</code>
            </span>
          ) : (
            <span>
              Bind to an address other devices can reach, or serve it with
              Tailscale, to get a URL to save.
            </span>
          )}
          <TailscaleAddressNote tailscale={tailscale} />
        </div>
      </div>
    </InlineField>
  )
}

const INSTANCE_GROUP_MAX_LENGTH = 40

// Lazy: the picker imports every Lucide icon and the Lucide tags.
const InstanceIconPicker = lazy(() => import('./InstanceIconPicker'))

/** A text preference saved on blur or Enter; empty saves `null`. */
const InstanceTextField: React.FC<{
  label: string
  description: string
  value: string | null
  placeholder: string | undefined
  maxLength?: number
  onSave: (value: string | null) => void
}> = ({ label, description, value, placeholder, maxLength, onSave }) => {
  const [draft, setDraft] = useState<string | null>(null)
  const save = () => {
    if (draft == null) return
    const next = draft.trim() || null
    if (next !== (value ?? null)) onSave(next)
    setDraft(null)
  }
  return (
    <InlineField label={label} description={description}>
      <Input
        type="text"
        aria-label={label}
        className="w-64"
        value={draft ?? value ?? ''}
        placeholder={placeholder}
        maxLength={maxLength}
        onChange={event => setDraft(event.target.value)}
        onBlur={save}
        onKeyDown={event => {
          if (event.key === 'Enter') save()
        }}
      />
    </InlineField>
  )
}

const InstanceColorField: React.FC<{
  value: string | null
  onSave: (color: string | null) => void
}> = ({ value, onSave }) => (
  <InlineField
    label="Color"
    description="Helps you tell this instance apart in other apps."
  >
    <InstanceColorSwatches value={value} onSave={onSave} />
  </InlineField>
)

interface BindHostOption {
  host: string
  label: string
}

export const WebAccessPane: React.FC = () => {
  // A phone gets only this device's section: the server switches below can
  // cut the phone off from the server it is using (#72).
  const isMobile = useIsMobile()
  if (isMobile) return <WebAccessDeviceSection />
  return <WebAccessServerPane />
}

const WebAccessServerPane: React.FC = () => {
  const { data: preferences } = usePreferences()
  const patchPreferences = usePatchPreferences()
  const [serverStatus, setServerStatus] = useState<ServerStatus | null>(null)
  const [bindHostOptions, setBindHostOptions] = useState<BindHostOption[]>([])
  const [tokenVisible, setTokenVisible] = useState(false)
  const [isToggling, setIsToggling] = useState(false)
  const [bindHostInput, setBindHostInput] = useState(() =>
    getConfiguredBindHost(preferences)
  )

  // Poll server status
  const refreshStatus = useCallback(async () => {
    try {
      const status = await invoke<ServerStatus>('get_http_server_status')
      setServerStatus(status)
    } catch {
      // Ignore errors
    }
  }, [])

  useEffect(() => {
    refreshStatus()
    const interval = setInterval(refreshStatus, 3000)
    return () => clearInterval(interval)
  }, [refreshStatus])

  useEffect(() => {
    let cancelled = false
    const loadBindHostOptions = async () => {
      try {
        const options = await invoke<BindHostOption[]>(
          'list_http_bind_host_options'
        )
        if (!cancelled) setBindHostOptions(options)
      } catch {
        // Ignore failures and leave manual input available
      }
    }

    void loadBindHostOptions()
    return () => {
      cancelled = true
    }
  }, [])

  const handleToggleServer = useCallback(async () => {
    if (!preferences) return
    setIsToggling(true)
    try {
      if (serverStatus?.running) {
        await invoke('stop_http_server')
        toast.success('HTTP server stopped')
      } else {
        await invoke('start_http_server')
        toast.success('HTTP server started')
      }
      await refreshStatus()
    } catch (error) {
      toast.error(`Failed: ${error}`)
    } finally {
      setIsToggling(false)
    }
  }, [preferences, serverStatus?.running, refreshStatus])

  const [portInput, setPortInput] = useState(
    String(preferences?.http_server_port ?? 3456)
  )

  // Sync local state when preferences load/change externally
  useEffect(() => {
    if (preferences?.http_server_port != null) {
      setPortInput(String(preferences.http_server_port))
    }
  }, [preferences?.http_server_port])

  useEffect(() => {
    setBindHostInput(getConfiguredBindHost(preferences))
  }, [
    preferences?.http_server_bind_host,
    preferences?.http_server_localhost_only,
  ])

  const handlePortBlur = useCallback(() => {
    const port = parseInt(portInput, 10)
    if (!isNaN(port) && port >= 1024 && port <= 65535) {
      patchPreferences.mutate({ http_server_port: port })
    } else {
      // Reset to current preference value on invalid input
      setPortInput(String(preferences?.http_server_port ?? 3456))
    }
  }, [portInput, patchPreferences, preferences])

  const handleRegenerateToken = useCallback(async () => {
    const confirmed = await confirmAction({
      title: 'Regenerate the Web Access token?',
      description:
        'The old token stops working at once: every paired browser and device must sign in again with the new token.',
      confirmLabel: 'Regenerate',
    })
    if (!confirmed) return
    try {
      const newToken = await invoke<string>('regenerate_http_token')
      patchPreferences.mutate({ http_server_token: newToken })
      await refreshStatus()
      toast.success('Token regenerated')
    } catch (error) {
      toast.error(`Failed to regenerate token: ${error}`)
    }
  }, [patchPreferences, refreshStatus])

  const tokenRequired = preferences?.http_server_token_required ?? true

  // One name for this instance everywhere: Web Access links, the name other
  // apps take when they add this server, and the session backup.
  const { data: defaultInstanceName } = useQuery({
    queryKey: ['default-device-name'],
    queryFn: () => invoke<string>('get_default_device_name'),
    staleTime: Infinity,
  })
  const instanceName =
    preferences?.session_backup_device_name?.trim() ||
    defaultInstanceName ||
    undefined
  const instanceColor = preferences?.web_access_instance_color ?? null
  const instanceGroup = preferences?.web_access_instance_group ?? null
  const instanceIcon = preferences?.web_access_instance_icon ?? null
  const linkInstance = {
    color: instanceColor,
    group: instanceGroup,
    icon: instanceIcon,
  }

  // Native local app only: `op` runs on the backend host, and the user must
  // sit there to approve its prompt. Never offered in Web Access or for a
  // remote connection.
  const canUseOnePassword = isLocalBackend()
  const { data: onePassword } = useQuery({
    queryKey: ['onepassword-status'],
    queryFn: () => invoke<OnePasswordStatus>('get_onepassword_status'),
    enabled: canUseOnePassword,
    staleTime: 60_000,
  })

  // Key on server state so starting/stopping the server or changing the port
  // re-matches the serve entries against the right port.
  const { data: tailscale } = useQuery({
    queryKey: [
      'tailscale-info',
      serverStatus?.running ?? false,
      serverStatus?.port ?? null,
      preferences?.http_server_port ?? null,
    ],
    queryFn: () => invoke<TailscaleInfo>('get_tailscale_info'),
    enabled: serverStatus !== null,
    staleTime: 30_000,
  })
  const tailscaleServe = tailscale?.serves.find(s => s.servesSplitkick)

  const handleOpenUrl = useCallback(
    (url: string) => {
      openExternal(
        tokenRequired && serverStatus?.token
          ? `${url}?token=${serverStatus.token}`
          : url
      )
    },
    [serverStatus?.token, tokenRequired]
  )

  const handleCopyUrl = useCallback(
    async (url: string) => {
      const fullUrl =
        tokenRequired && serverStatus?.token
          ? `${url}?token=${serverStatus.token}`
          : url
      try {
        await copyToClipboard(fullUrl)
        toast.success('URL copied to clipboard')
      } catch (error) {
        toast.error(getErrorMessage(error))
      }
    },
    [serverStatus?.token, tokenRequired]
  )

  const linkToken = tokenRequired ? (serverStatus?.token ?? '') : ''

  const handleCopyConnectionLink = useCallback(
    async (url: string) => {
      try {
        await copyToClipboard(
          connectionLink(url, linkToken, instanceName, {
            color: instanceColor,
            group: instanceGroup,
            icon: instanceIcon,
          })
        )
        toast.success('Connection link copied', {
          description: `Open it on another computer to add this server in ${PRODUCT_NAME}.`,
        })
      } catch (error) {
        toast.error(getErrorMessage(error))
      }
    },
    [linkToken, instanceName, instanceColor, instanceGroup, instanceIcon]
  )

  const validateBindHost = useCallback(async (host: string) => {
    const trimmed = host.trim()
    if (!trimmed) {
      throw new Error('Bind address cannot be empty')
    }

    return invoke<string>('validate_http_bind_host', { host: trimmed })
  }, [])

  const applyBindHost = useCallback(
    async (nextHost: string) => {
      if (!preferences) return

      const currentBindHost = getConfiguredBindHost(preferences)
      let validatedHost: string

      try {
        validatedHost = await validateBindHost(nextHost)
      } catch (error) {
        setBindHostInput(currentBindHost)
        toast.error(getErrorMessage(error))
        return
      }

      if (validatedHost === currentBindHost) {
        setBindHostInput(validatedHost)
        return
      }

      setBindHostInput(validatedHost)
      try {
        await patchPreferences.mutateAsync({
          http_server_bind_host: validatedHost,
          http_server_localhost_only: isLoopbackBindHost(validatedHost),
        })
      } catch (error) {
        setBindHostInput(currentBindHost)
        toast.error(`Failed to save bind address: ${error}`)
        return
      }

      if (serverStatus?.running) {
        setIsToggling(true)
        try {
          await invoke('stop_http_server')
          await new Promise(resolve => setTimeout(resolve, 100))
          await invoke('start_http_server')
          toast.success('Server restarted with new binding')
        } catch (error) {
          toast.error(
            `Bind address was saved, but the server failed to restart: ${getErrorMessage(error)}`
          )
        } finally {
          await refreshStatus()
          setIsToggling(false)
        }
      }
    },
    [
      patchPreferences,
      preferences,
      refreshStatus,
      serverStatus?.running,
      validateBindHost,
    ]
  )

  const handleBindHostBlur = useCallback(() => {
    void applyBindHost(bindHostInput)
  }, [applyBindHost, bindHostInput])

  const handleBindHostOptionSelect = useCallback(
    (host: string) => {
      setBindHostInput(host)
      void applyBindHost(host)
    },
    [applyBindHost]
  )

  const handleCopyToken = useCallback(async () => {
    const token = serverStatus?.token ?? preferences?.http_server_token
    if (!token) return
    try {
      await copyToClipboard(token)
      toast.success('Token copied to clipboard')
    } catch (error) {
      toast.error(getErrorMessage(error))
    }
  }, [serverStatus, preferences?.http_server_token])

  const handleTokenRequiredChange = useCallback(
    async (checked: boolean) => {
      patchPreferences.mutate({ http_server_token_required: checked })

      // Restart server if currently running to apply the change
      if (serverStatus?.running) {
        setIsToggling(true)
        try {
          await invoke('stop_http_server')
          await new Promise(resolve => setTimeout(resolve, 100))
          await invoke('start_http_server')
          await refreshStatus()
          toast.success('Server restarted with new authentication setting')
        } catch (error) {
          toast.error(`Failed to restart server: ${error}`)
        } finally {
          setIsToggling(false)
        }
      }
    },
    [patchPreferences, serverStatus?.running, refreshStatus]
  )

  const activeBindHost =
    serverStatus?.bind_host ?? getConfiguredBindHost(preferences)
  const boundUrl = serverStatus?.url ?? null
  const selectedBindHostOption = bindHostOptions.some(
    option => option.host === bindHostInput.trim()
  )
    ? bindHostInput.trim()
    : undefined
  const showLocalhostUrl =
    isLoopbackBindHost(activeBindHost) || isWildcardBindHost(activeBindHost)
  const showBoundUrl =
    hasUsableBoundUrl(boundUrl) && !isLoopbackBindHost(activeBindHost)

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        Enable HTTP server to access {PRODUCT_NAME} from a web browser on your
        local network. All commands are routed over WebSocket with token
        authentication.
      </p>

      <SettingsSection title="Server" anchorId="pref-web-access-section-server">
        <div className="space-y-4">
          <InstanceTextField
            label="Instance Name"
            description={`The name other ${PRODUCT_NAME} apps and devices see. Empty uses the computer name.`}
            value={preferences?.session_backup_device_name ?? null}
            placeholder={defaultInstanceName}
            onSave={name =>
              patchPreferences.mutate({ session_backup_device_name: name })
            }
          />

          <InstanceColorField
            value={instanceColor}
            onSave={color =>
              patchPreferences.mutate({ web_access_instance_color: color })
            }
          />

          <InlineField
            label="Icon"
            description="Shown for this instance in other apps. None uses the first letter of the name."
          >
            <Suspense
              fallback={
                <div className="h-9 w-64 rounded-md border border-input" />
              }
            >
              <InstanceIconPicker
                value={instanceIcon}
                color={instanceColor}
                onSave={icon =>
                  patchPreferences.mutate({ web_access_instance_icon: icon })
                }
              />
            </Suspense>
          </InlineField>

          <InstanceTextField
            label="Group"
            description={`Sorts this instance into a group in other ${PRODUCT_NAME} apps.`}
            value={instanceGroup}
            placeholder="for example Home, Office, Servers"
            maxLength={INSTANCE_GROUP_MAX_LENGTH}
            onSave={group =>
              patchPreferences.mutate({ web_access_instance_group: group })
            }
          />

          <InlineField
            label="Enable HTTP server"
            description="Start an HTTP + WebSocket server for browser access"
          >
            <div className="flex items-center gap-3">
              <Switch
                checked={serverStatus?.running ?? false}
                onCheckedChange={handleToggleServer}
                disabled={isToggling}
              />
              <div className="flex items-center gap-1.5">
                <div
                  className={`h-2 w-2 rounded-full ${
                    serverStatus?.running
                      ? 'bg-green-500'
                      : 'bg-muted-foreground/40'
                  }`}
                />
                <span className="text-xs text-muted-foreground">
                  {serverStatus?.running ? 'Running' : 'Stopped'}
                </span>
              </div>
            </div>
          </InlineField>

          <InlineField
            label="Port"
            description="Port number for the HTTP server (1024-65535)"
          >
            <Input
              type="number"
              min={1024}
              max={65535}
              className="w-28"
              value={portInput}
              onChange={e => setPortInput(e.target.value)}
              onBlur={handlePortBlur}
              disabled={serverStatus?.running}
            />
          </InlineField>

          <InlineField
            label="Auto-start"
            description={`Start the HTTP server automatically when ${PRODUCT_NAME} launches`}
          >
            <Switch
              checked={preferences?.http_server_auto_start ?? false}
              onCheckedChange={checked => {
                patchPreferences.mutate({ http_server_auto_start: checked })
              }}
            />
          </InlineField>

          <InlineField
            label="Bind address"
            description="Use localhost, 0.0.0.0, or a specific IP such as your Tailscale address"
          >
            <div className="flex flex-col gap-2">
              <Input
                type="text"
                className="w-64 font-mono text-base md:text-xs"
                value={bindHostInput}
                onChange={e => setBindHostInput(e.target.value)}
                onBlur={() => void handleBindHostBlur()}
                disabled={isToggling}
                placeholder="127.0.0.1"
              />
              {bindHostOptions.length > 0 && (
                <Select
                  onValueChange={handleBindHostOptionSelect}
                  value={selectedBindHostOption}
                >
                  <SelectTrigger className="w-64" disabled={isToggling}>
                    <SelectValue placeholder="Use detected address" />
                  </SelectTrigger>
                  <SelectContent>
                    {bindHostOptions.map(option => (
                      <SelectItem key={option.host} value={option.host}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </InlineField>
        </div>
      </SettingsSection>

      <SettingsSection
        title="Authentication"
        anchorId="pref-web-access-section-authentication"
      >
        <div className="space-y-4">
          <InlineField
            label="Require access token"
            description="Require token authentication for web access"
          >
            <Switch
              checked={preferences?.http_server_token_required ?? true}
              onCheckedChange={handleTokenRequiredChange}
              disabled={isToggling}
            />
          </InlineField>

          {!tokenRequired && (
            <div className="flex items-start gap-3 rounded-md border border-amber-500/50 bg-amber-500/10 p-3">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
              <div className="text-sm text-amber-600 dark:text-amber-400">
                <strong>Security Warning:</strong> Anyone on your network can
                access {PRODUCT_NAME} without authentication. Only disable this
                on trusted networks.
              </div>
            </div>
          )}

          {tokenRequired && (
            <InlineField
              label="Access token"
              description="Token required to connect via browser"
            >
              <div className="flex items-center gap-2">
                <Input
                  type={tokenVisible ? 'text' : 'password'}
                  className="w-64 font-mono text-base md:text-xs"
                  value={
                    serverStatus?.token ?? preferences?.http_server_token ?? ''
                  }
                  readOnly
                />
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setTokenVisible(!tokenVisible)}
                >
                  {tokenVisible ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </Button>
                <Button variant="ghost" size="icon" onClick={handleCopyToken}>
                  <Copy className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={handleRegenerateToken}
                >
                  <RefreshCw className="h-4 w-4" />
                </Button>
              </div>
            </InlineField>
          )}

          {serverStatus?.running && serverStatus?.port && (
            <InlineField
              label="Access URLs"
              description={`Open in a browser to access ${PRODUCT_NAME}`}
            >
              <div className="flex flex-col gap-2">
                {!isLoopbackBindHost(activeBindHost) && (
                  <div className="flex items-start gap-3 rounded-md border border-border bg-muted/40 p-3">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    <div className="text-xs text-muted-foreground">
                      Browsers only treat{' '}
                      <code className="text-foreground">https://</code> and{' '}
                      <code className="text-foreground">http://localhost</code>{' '}
                      as secure contexts. On plain HTTP over a Tailscale IP or
                      MagicDNS name, clipboard copy and some other APIs can
                      fail. Prefer{' '}
                      <code className="text-foreground">tailscale serve</code>{' '}
                      (or any reverse proxy with TLS) in front of {PRODUCT_NAME}
                      , and keep token auth enabled.
                    </div>
                  </div>
                )}
                {showLocalhostUrl && (
                  <AccessUrlRow
                    url={`http://localhost:${serverStatus.port}`}
                    onOpen={handleOpenUrl}
                    onCopy={handleCopyUrl}
                  />
                )}
                {showBoundUrl && boundUrl && (
                  <AccessUrlRow
                    url={boundUrl}
                    onOpen={handleOpenUrl}
                    onCopy={handleCopyUrl}
                    onCopyConnectionLink={handleCopyConnectionLink}
                    qrLink={connectionLink(
                      boundUrl,
                      linkToken,
                      instanceName,
                      linkInstance
                    )}
                  />
                )}
                {tailscaleServe && (
                  <AccessUrlRow
                    url={tailscaleServe.url}
                    onOpen={handleOpenUrl}
                    onCopy={handleCopyUrl}
                    onCopyConnectionLink={handleCopyConnectionLink}
                    qrLink={connectionLink(
                      tailscaleServe.url,
                      linkToken,
                      instanceName,
                      linkInstance
                    )}
                    label="Tailscale"
                    hint={
                      tailscaleServe.funnel
                        ? 'HTTPS through Tailscale Funnel, open to the whole internet'
                        : 'HTTPS through tailscale serve, for devices in your tailnet'
                    }
                  />
                )}
              </div>
            </InlineField>
          )}

          {canUseOnePassword &&
            onePassword?.installed &&
            serverStatus?.running && (
              <OnePasswordButton
                urls={onePasswordItemUrls({
                  boundUrl: showBoundUrl ? boundUrl : null,
                  bindHost: activeBindHost,
                  port: serverStatus.port,
                  tailscaleServeUrl: tailscaleServe?.url ?? null,
                  tailscale,
                })}
                tailscale={tailscale}
              />
            )}
        </div>
      </SettingsSection>

      {tailscale?.installed && <TailscaleSection info={tailscale} />}

      <WebAccessDeviceSection />
    </div>
  )
}
