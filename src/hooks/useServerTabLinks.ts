import { useEffect } from 'react'
import {
  CONNECTION_LINK_EVENT,
  OPEN_CONNECTIONS_EVENT,
} from '@/lib/connection-windows'
import { isNativeApp } from '@/lib/environment'
import {
  getActiveConnectionId,
  isConnectionWindow,
  parseConnectionLink,
} from '@/lib/remote-connections'
import { openAddServer, openServerView } from '@/lib/servers-view'
import { invoke, listenMenu } from '@/lib/transport'

/**
 * Route the desktop shell's connection events to the Servers tab (main
 * window only):
 * - `connections:open` (menu item, "Manage all connections" in a connection
 *   window) shows the tab on this window's connection;
 * - a `splitkick://connect` link waits in the shell until this window takes
 *   it (on mount, the link started the app, and on each new link) and fills
 *   in "Add server". Nothing is saved until the user saves.
 */
export function useServerTabLinks(): void {
  useEffect(() => {
    if (!isNativeApp() || isConnectionWindow()) return
    let disposed = false
    const unlistens: (() => void)[] = []
    const keep = (fn: () => void) => {
      if (disposed) fn()
      else unlistens.push(fn)
    }
    const takeLink = async () => {
      const link = await invoke<string | null>('take_pending_connection_link')
      const prefill = link ? parseConnectionLink(link) : null
      if (!prefill || disposed) return
      openAddServer(prefill)
    }
    void listenMenu(OPEN_CONNECTIONS_EVENT, () =>
      openServerView(getActiveConnectionId())
    ).then(keep)
    void listenMenu(CONNECTION_LINK_EVENT, () => void takeLink()).then(keep)
    void takeLink().catch(() => undefined)
    return () => {
      disposed = true
      unlistens.forEach(fn => fn())
    }
  }, [])
}
