import { useQueryClient } from '@tanstack/react-query'
import { ArrowUpCircle, Loader2, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import type { ServerEntry } from '@/lib/instance-info'
import {
  isUpdateBusy,
  runRemoteServerUpdate,
  updateStateLabel,
  useRemoteUpdateStore,
  type RemoteUpdateState,
  type ServerUpdateOffer,
} from '@/lib/remote-server-update'
import { cn } from '@/lib/utils'

export function useRemoteUpdateState(
  id: string
): RemoteUpdateState | undefined {
  return useRemoteUpdateStore(state => state.states[id])
}

/** Restart rather than install: the host already has the new version. */
function wantsRestart(
  offer: ServerUpdateOffer | null,
  state: RemoteUpdateState | undefined
): boolean {
  return state?.phase === 'ready' || (!state && !!offer?.readyToRestart)
}

/** Can the button run now? A finished update hides it. */
export function canRunUpdate(
  offer: ServerUpdateOffer | null,
  state: RemoteUpdateState | undefined
): boolean {
  if (state?.phase === 'ready') return true
  if (isUpdateBusy(state) || state?.phase === 'updated') return false
  return !!offer?.canUpdate
}

/**
 * Update (or restart) one remote from the server list. `compact`: the icon
 * button of a list row; else the button of the details page.
 */
export function ServerUpdateButton({
  entry,
  offer,
  compact = false,
  className,
}: {
  entry: ServerEntry
  offer: ServerUpdateOffer | null
  compact?: boolean
  className?: string
}) {
  const queryClient = useQueryClient()
  const state = useRemoteUpdateState(entry.id)
  const busy = isUpdateBusy(state)

  if (!busy && !canRunUpdate(offer, state)) return null

  const restart = wantsRestart(offer, state)
  const label = busy
    ? updateStateLabel(state as RemoteUpdateState)
    : restart
      ? `Restart ${entry.name} to apply the update`
      : `Update ${entry.name} to ${offer?.latestVersion ?? state?.version ?? 'the latest version'}`
  const Icon = busy ? Loader2 : restart ? RotateCw : ArrowUpCircle
  const run = () => void runRemoteServerUpdate(entry, offer, queryClient)

  if (compact) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={label}
            disabled={busy}
            onClick={run}
            className={cn('size-7 shrink-0', className)}
            data-testid={`server-update-${entry.id}`}
            data-phase={state?.phase ?? 'offer'}
          >
            <Icon className={cn('size-3.5', busy && 'animate-spin')} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    )
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={busy}
      onClick={run}
      className={className}
      data-testid={`server-update-${entry.id}`}
      data-phase={state?.phase ?? 'offer'}
    >
      <Icon className={cn(busy && 'animate-spin')} />
      {busy ? 'Updating…' : restart ? 'Restart' : 'Update'}
    </Button>
  )
}

/**
 * The line a row or the details page shows for an update: the progress or
 * result of a run, else the offer (or why the host cannot update). Null when
 * there is nothing to say.
 */
export function serverUpdateLine(
  offer: ServerUpdateOffer | null,
  state: RemoteUpdateState | undefined
): { text: string; tone: 'info' | 'warn' | 'error' | 'ok' } | null {
  if (state) {
    return {
      text: updateStateLabel(state),
      tone:
        state.phase === 'error'
          ? 'error'
          : state.phase === 'updated'
            ? 'ok'
            : 'info',
    }
  }
  if (!offer) return null
  if (offer.readyToRestart) {
    return {
      text: updateStateLabel({ phase: 'ready', version: offer.latestVersion }),
      tone: 'info',
    }
  }
  return offer.canUpdate
    ? { text: `Update ${offer.latestVersion} available`, tone: 'info' }
    : {
        text: `Update ${offer.latestVersion} available · ${offer.reason}`,
        tone: 'warn',
      }
}
