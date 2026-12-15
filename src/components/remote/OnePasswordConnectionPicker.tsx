/**
 * "From 1Password" in Remote Connections and in the onboarding: pick a
 * Splitkick item that "Add to 1Password" saved on another machine and fill
 * the Add connection form with it. Nothing is saved here; the user checks the
 * form and clicks Save & Connect.
 *
 * `op` runs on the backend's machine (jean-core `onepassword.rs`), so this is
 * offered only with a local backend: a remote window or a browser would read
 * someone else's 1Password. The token goes only into the form, never into a
 * toast or the log.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { KeyRound, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { isLocalBackend } from '@/lib/environment'
import type { RemoteInstanceStyle } from '@/lib/remote-version'
import { invoke } from '@/lib/transport'
import { cn } from '@/lib/utils'

/** `list_onepassword_connections`: no secrets. */
export interface OnePasswordConnectionItem {
  id: string
  title: string
  vault: string | null
}

/** `read_onepassword_connection`: primary URL first. */
export interface OnePasswordConnection {
  name: string
  urls: { label: string; href: string }[]
  token: string | null
  /** Group, color and icon from the item's connect link (#189), checked in
   * Rust; null for an older item without it. */
  instance?: RemoteInstanceStyle | null
}

/** What the picker puts into the Add connection form. */
export interface OnePasswordPrefill {
  name: string
  url: string
  token: string
  /** The server's group, color and icon from the item, shown locked in the
   * form until the server answers; null when the item has none. */
  instance: RemoteInstanceStyle | null
  /** A note for the form, e.g. that the item has no access token. */
  notice: string
}

const FILLED_NOTICE =
  'Filled in from 1Password. Check the values, then click Save & Connect.'
const NO_TOKEN_NOTICE =
  'Filled in from 1Password. The item has no access token: if the server needs one, paste it below.'

/** True when "From 1Password" can be offered: local backend and `op` found. */
export function useOnePasswordImportAvailable(): boolean {
  const local = isLocalBackend()
  const [installed, setInstalled] = useState(false)
  useEffect(() => {
    if (!local) return
    let disposed = false
    invoke<{ installed: boolean } | null>('get_onepassword_status')
      .then(status => {
        if (!disposed) setInstalled(Boolean(status?.installed))
      })
      .catch(() => undefined)
    return () => {
      disposed = true
    }
  }, [local])
  return local && installed
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function toPrefill(
  connection: OnePasswordConnection,
  url: string
): OnePasswordPrefill {
  return {
    name: connection.name,
    url,
    token: connection.token ?? '',
    // Rust checked the values and sends null for an item without them.
    instance: connection.instance ?? null,
    notice: connection.token ? FILLED_NOTICE : NO_TOKEN_NOTICE,
  }
}

export function OnePasswordConnectionPicker({
  onPick,
  disabled = false,
}: {
  onPick: (prefill: OnePasswordPrefill) => void
  disabled?: boolean
}) {
  const [items, setItems] = useState<OnePasswordConnectionItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [readingId, setReadingId] = useState<string | null>(null)
  // An item with several URLs: the user picks one before the form fills.
  const [choice, setChoice] = useState<{
    connection: OnePasswordConnection
    url: string
  } | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const loadItems = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const list = await invoke<OnePasswordConnectionItem[]>(
        'list_onepassword_connections'
      )
      if (mounted.current) setItems(list ?? [])
    } catch (listError) {
      if (mounted.current) setError(errorText(listError))
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadItems()
  }, [loadItems])

  const pickItem = async (item: OnePasswordConnectionItem) => {
    setReadingId(item.id)
    setError(null)
    try {
      const connection = await invoke<OnePasswordConnection>(
        'read_onepassword_connection',
        { itemId: item.id }
      )
      if (!mounted.current) return
      const first = connection.urls[0]?.href
      if (!first) {
        setError(`The 1Password item “${item.title}” has no URL.`)
      } else if (connection.urls.length > 1) {
        setChoice({ connection, url: first })
      } else {
        onPick(toPrefill(connection, first))
      }
    } catch (readError) {
      if (mounted.current) setError(errorText(readError))
    } finally {
      if (mounted.current) setReadingId(null)
    }
  }

  const busy = disabled || loading || readingId !== null

  if (choice) {
    return (
      <div className="space-y-3">
        <p className="text-sm">
          “{choice.connection.name}” has several URLs. Choose the one this
          computer can reach.
        </p>
        <div
          role="radiogroup"
          aria-label="Web Access URL from 1Password"
          className="space-y-1.5"
        >
          {choice.connection.urls.map((url, index) => (
            <label
              key={url.href}
              className={cn(
                'flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm',
                choice.url === url.href && 'border-foreground/30 bg-accent'
              )}
            >
              <input
                type="radio"
                name="onepassword-url"
                className="mt-1"
                checked={choice.url === url.href}
                onChange={() => setChoice({ ...choice, url: url.href })}
                disabled={disabled}
              />
              <span className="min-w-0">
                <span className="block font-medium">
                  {url.label}
                  {index === 0 && (
                    <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                      primary
                    </span>
                  )}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {url.href}
                </span>
              </span>
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => setChoice(null)}
            disabled={disabled}
          >
            Back
          </Button>
          <Button
            type="button"
            onClick={() => onPick(toPrefill(choice.connection, choice.url))}
            disabled={disabled}
          >
            Use this URL
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Reads the 1Password app on this computer. Pick an item that “Add to
        1Password” saved on the other machine. Approve the 1Password prompt if
        it shows.
      </p>
      {loading && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-3.5" />
          Loading 1Password items…
        </div>
      )}
      {items && items.length === 0 && !error && (
        <p className="text-sm">
          No 1Password items have the tag “splitkick”. On the other machine,
          open Settings → Web Access and click Add to 1Password.
        </p>
      )}
      {items && items.length > 0 && (
        <div className="space-y-1.5">
          {items.map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => void pickItem(item)}
              disabled={busy}
              className="flex w-full items-center gap-2 rounded-md border p-2 text-left text-sm hover:bg-accent disabled:opacity-60"
            >
              <KeyRound className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{item.title}</span>
                {item.vault && (
                  <span className="block truncate text-xs text-muted-foreground">
                    {item.vault}
                  </span>
                )}
              </span>
              {readingId === item.id && (
                <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
              )}
            </button>
          ))}
        </div>
      )}
      {error && (
        <div className="space-y-2">
          <p
            role="alert"
            className="whitespace-pre-wrap text-sm text-destructive"
          >
            {error}
          </p>
          {!items && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadItems()}
              disabled={busy}
            >
              Try again
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
