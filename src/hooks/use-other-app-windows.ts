import { useEffect, useState } from 'react'
import { listConnectionWindows } from '@/lib/connection-windows'
import { isNativeApp } from '@/lib/environment'
import {
  CONNECTION_WINDOW_LABEL_PREFIX,
  isConnectionWindow,
} from '@/lib/remote-connections'

/** Tauri's own event when any window was built (payload `{ label }`). */
const WINDOW_CREATED_EVENT = 'tauri://window-created'
/** Sent to `main` by `lib.rs` when a window was destroyed (payload: label).
 *  Tauri's `tauri://destroyed` only reaches the closed window itself. */
export const APP_WINDOW_DESTROYED_EVENT = 'app-window:destroyed'

/**
 * Whether a connection window is open besides `main`. `closedLabel` drops a
 * window that is going away but may still be listed while its destroy event
 * runs. The app has no other kind of window, so this is the full count.
 */
export function hasOtherAppWindows(
  connectionIds: string[],
  closedLabel?: string | null
): boolean {
  return connectionIds.some(
    id => `${CONNECTION_WINDOW_LABEL_PREFIX}${id}` !== closedLabel
  )
}

/**
 * In the main window of the desktop app: whether another app window is open.
 * Live, from window-created and window-destroyed events. Always false in a
 * connection window and in a browser.
 */
export function useOtherAppWindows(): boolean {
  const [others, setOthers] = useState(false)

  useEffect(() => {
    if (!isNativeApp() || isConnectionWindow()) return

    let cancelled = false
    const refresh = (closedLabel?: string | null) => {
      listConnectionWindows()
        .then(ids => {
          if (!cancelled) setOthers(hasOtherAppWindows(ids, closedLabel))
        })
        .catch(() => {
          // A title marker is cosmetic; keep the last value.
        })
    }

    const unlisteners: (() => void)[] = []
    void import('@tauri-apps/api/event')
      .then(async ({ listen }) => {
        const created = await listen(WINDOW_CREATED_EVENT, () => refresh())
        const destroyed = await listen<string>(
          APP_WINDOW_DESTROYED_EVENT,
          event => refresh(event.payload)
        )
        if (cancelled) {
          created()
          destroyed()
          return
        }
        unlisteners.push(created, destroyed)
      })
      .catch(() => {
        // Without events the first count still applies.
      })
    refresh()

    return () => {
      cancelled = true
      for (const unlisten of unlisteners) unlisten()
    }
  }, [])

  return others
}
