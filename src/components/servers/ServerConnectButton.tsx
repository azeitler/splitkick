import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AppWindow, Plug } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  activateConnection,
  listConnectionWindows,
} from '@/lib/connection-windows'
import { isNativeApp } from '@/lib/environment'
import {
  LOCAL_CONNECTION_ID,
  getActiveConnectionId,
} from '@/lib/remote-connections'
import { cn } from '@/lib/utils'

export const connectionWindowsKey = ['connection-windows'] as const

/**
 * Connections that have a window open (desktop app). The shell sends no
 * event when a window closes, so the list is read again on focus and every
 * few seconds (a local IPC call).
 */
export function useOpenConnectionWindows(): string[] {
  const { data } = useQuery({
    queryKey: connectionWindowsKey,
    queryFn: listConnectionWindows,
    enabled: isNativeApp(),
    refetchInterval: 3000,
    refetchOnWindowFocus: true,
  })
  return data ?? []
}

export type ConnectAction = 'this-window' | 'show' | 'connect'

/**
 * What the Connect button does for a server:
 * - `this-window`: this window shows it already (no button);
 * - `show`: another window shows it (Local is the main window, always open);
 * - `connect`: no window shows it yet.
 */
export function connectActionFor(
  serverId: string,
  activeId: string,
  openIds: string[]
): ConnectAction {
  if (serverId === activeId) return 'this-window'
  if (serverId === LOCAL_CONNECTION_ID || openIds.includes(serverId))
    return 'show'
  return 'connect'
}

/**
 * Connect to a server (open its window) or Show it (focus the window that
 * shows it). Desktop app only: Web Access has one server and no windows.
 * `compact` is the sidebar row's icon button; the default is the toolbar's.
 */
export function ServerConnectButton({
  serverId,
  name,
  compact = false,
  className,
}: {
  serverId: string
  name: string
  compact?: boolean
  className?: string
}) {
  const openIds = useOpenConnectionWindows()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  if (!isNativeApp()) return null
  const action = connectActionFor(serverId, getActiveConnectionId(), openIds)
  if (action === 'this-window') return null

  const label = action === 'show' ? 'Show' : 'Connect'
  const hint =
    action === 'show'
      ? `Show the window of ${name}`
      : `Connect to ${name} in a new window`
  const Icon = action === 'show' ? AppWindow : Plug

  const handleClick = async () => {
    setBusy(true)
    try {
      await activateConnection(serverId)
    } catch (error) {
      toast.error(
        `Could not open ${name}: ${error instanceof Error ? error.message : String(error)}`
      )
    } finally {
      setBusy(false)
      void queryClient.invalidateQueries({ queryKey: connectionWindowsKey })
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={compact ? 'ghost' : 'outline'}
          size={compact ? 'icon' : 'sm'}
          aria-label={compact ? `${label} ${name}` : undefined}
          disabled={busy}
          onClick={event => {
            event.stopPropagation()
            void handleClick()
          }}
          className={cn(compact && 'size-6', className)}
          data-testid={`server-connect-${serverId}`}
          data-action={action}
        >
          <Icon className={compact ? 'size-3.5' : undefined} />
          {!compact && label}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}
