import { Maximize, Minus, Minimize, Server, Square, X } from 'lucide-react'

import type { AppCommand } from './types'
import { isNativeApp } from '@/lib/environment'
import { requestAppQuit } from '@/lib/window-close'
import { getActiveConnectionId } from '@/lib/remote-connections'
import { openServerView } from '@/lib/servers-view'

const getAppWindow = async () => {
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  return getCurrentWindow()
}

export const windowCommands: AppCommand[] = [
  {
    id: 'open-servers',
    label: 'Open Servers',
    description: 'Server connections: setup, services and accounts',
    keywords: ['server', 'connections', 'remote', 'instance'],
    icon: Server,
    group: 'window',
    execute: () => {
      openServerView(isNativeApp() ? getActiveConnectionId() : 'local')
    },
  },
  {
    id: 'window-close',
    label: 'Close Window',
    icon: X,
    group: 'window',
    execute: async () => {
      if (!isNativeApp()) return
      // Use destroy-based quit so Windows doesn't silently ignore close() when
      // an async onCloseRequested handler is registered (loading or otherwise).
      await requestAppQuit()
    },
  },
  {
    id: 'window-minimize',
    label: 'Minimize Window',
    icon: Minus,
    group: 'window',
    execute: async () => {
      if (!isNativeApp()) return
      const appWindow = await getAppWindow()
      await appWindow.minimize()
    },
  },
  {
    id: 'window-fullscreen',
    label: 'Enter Fullscreen',
    icon: Maximize,
    group: 'window',
    execute: async () => {
      if (!isNativeApp()) return
      const appWindow = await getAppWindow()
      await appWindow.setFullscreen(true)
    },
  },
  {
    id: 'window-exit-fullscreen',
    label: 'Exit Fullscreen',
    icon: Minimize,
    group: 'window',
    execute: async () => {
      if (!isNativeApp()) return
      const appWindow = await getAppWindow()
      await appWindow.setFullscreen(false)
    },
  },
  {
    id: 'window-toggle-maximize',
    label: 'Toggle Maximize',
    icon: Square,
    group: 'window',
    execute: async () => {
      if (!isNativeApp()) return
      const appWindow = await getAppWindow()
      await appWindow.toggleMaximize()
    },
  },
]
