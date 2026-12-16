import { useCallback, useEffect, useState, type ComponentProps } from 'react'
import { Server } from 'lucide-react'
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
import {
  LOCAL_CONNECTION_ID,
  getActiveConnectionId,
  isConnectionWindow,
  useRemoteConnections,
  type ConnectionLinkPrefill,
} from '@/lib/remote-connections'
import { DISMISS_TRANSIENT_UI_EVENT } from '@/lib/dismiss-transient-ui'
import {
  ConnectionEditor,
  type ConnectionEditorResult,
  type ConnectionEditorTarget,
} from '@/components/remote/ConnectionEditor'
import {
  SERVER_FILTER_MIN,
  ServerFilterInput,
  ServerList,
} from '@/components/projects/SidebarServersSection'
import { useServerEntries } from '@/lib/instance-info'
import { cn } from '@/lib/utils'
import {
  activateConnection,
  showConnectionsInMainWindow,
} from '@/lib/connection-windows'
import { openServerView } from '@/lib/servers-view'

export type { InstallRemoteResult } from './ConnectionEditor'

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
  const native = isNativeApp()
  // A connection window shows only its own server. Managing the list belongs
  // to the main window.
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
  const [query, setQuery] = useState('')
  const serverCount = useServerEntries().length
  const showFilter = !connectionWindow && serverCount > SERVER_FILTER_MIN

  const close = useCallback(() => {
    setOpen(false)
    setEditor(null)
    setAddOnly(false)
    setQuery('')
  }, [])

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
        // From a splitkick://connect link: fill in "Add server", never save.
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
      setEditor(connection ? { kind: 'edit', connection } : null)
    }
    window.addEventListener('open-remote-connections', handleOpen)
    return () =>
      window.removeEventListener('open-remote-connections', handleOpen)
  }, [connections])

  // Close when remote connection recovery dismisses transient UI (#623).
  useEffect(() => {
    window.addEventListener(DISMISS_TRANSIENT_UI_EVENT, close)
    return () => window.removeEventListener(DISMISS_TRANSIENT_UI_EVENT, close)
  }, [close])

  const handleEditorDone = (result: ConnectionEditorResult) => {
    if (result.kind === 'reloading') return
    if (result.kind === 'added' || addOnly) close()
    else setEditor(null)
  }

  const showError = (cause: unknown) =>
    setError(cause instanceof Error ? cause.message : String(cause))

  /** A row connects: it opens or focuses the window of that server. The
   * server of this window (the only row in a connection window, and in Web
   * Access) just closes the dialog. */
  const connect = async (id: string) => {
    setError(null)
    if (!native || id === activeId) {
      close()
      return
    }
    try {
      await activateConnection(id, reloadApp)
      close()
    } catch (connectError) {
      showError(connectError)
    }
  }

  /** The row's button: the server's view in the Servers tab; in a connection
   * window (no Servers tab there), the edit form of this window's connection. */
  const openDetails = (id: string) => {
    if (connectionWindow) {
      if (thisConnection)
        setEditor({ kind: 'edit', connection: thisConnection })
      return
    }
    openServerView(id)
    close()
  }

  const manageServers = async () => {
    setError(null)
    try {
      if (connectionWindow) await showConnectionsInMainWindow()
      else openServerView(activeId)
      close()
    } catch (focusError) {
      showError(focusError)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (next) setOpen(true)
        else close()
      }}
    >
      {showTrigger && (
        <DialogTrigger asChild>
          <ServerButton remoteActive={remoteActive} />
        </DialogTrigger>
      )}
      {/* Above RemoteConnectionRecovery (z-100) so Edit connection works while offline. */}
      <DialogContent
        className={cn(
          'sm:max-w-md z-[110] max-h-[90vh]',
          // A form scrolls as a whole; the list scrolls between a pinned
          // title and a pinned Manage Servers button (#187).
          editor ? 'overflow-y-auto' : 'flex flex-col overflow-hidden'
        )}
        overlayClassName="z-[110]"
        onEscapeKeyDown={event => {
          // Escape clears the filter first, then closes the dialog.
          if (!editor && query) {
            event.preventDefault()
            setQuery('')
          }
        }}
      >
        <DialogHeader className="shrink-0">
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
            onCancel={() => (addOnly ? close() : setEditor(null))}
          />
        ) : (
          <>
            {showFilter && (
              <ServerFilterInput
                value={query}
                onChange={setQuery}
                className="shrink-0"
              />
            )}
            {/* The rows of the sidebar's Servers tab (#187). */}
            <div
              className="-mx-2 min-h-0 flex-1 overflow-y-auto"
              data-testid="connections-dialog-list"
            >
              <ServerList
                selectedId={null}
                onlyId={connectionWindow ? activeId : undefined}
                onOpen={id => void connect(id)}
                onDetails={openDetails}
                query={query}
              />
            </div>
            {error && (
              <p className="shrink-0 text-sm text-destructive">{error}</p>
            )}
            <Button
              type="button"
              variant="outline"
              className="w-full shrink-0"
              onClick={() => void manageServers()}
            >
              <Server className="mr-2 size-4" />
              Manage Servers
            </Button>
          </>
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
