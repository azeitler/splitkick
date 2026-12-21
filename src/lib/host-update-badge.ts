/**
 * Label and tooltip for the host-update badge in the title bar.
 *
 * The badge is about the **host** a remote client is connected to, never about
 * this app — conflating the two made every remote session read "Update
 * available" as if the local app were out of date. The badge walks the
 * install phases on both channels; a desktop host cannot ask anyone to
 * restart it, so it stops on "Restart host".
 */

import { PRODUCT_NAME } from '@/lib/build-info'
import type { PendingServerUpdate } from '@/store/ui-store'

export interface HostUpdateBadge {
  label: string
  tooltip: string
  /** Install is running on the host — the control is disabled. */
  busy: boolean
}

/** Name for the thing being updated. */
export function hostUpdateLabel(
  channel: PendingServerUpdate['channel']
): string {
  return channel === 'desktop' ? 'the host app' : `the ${PRODUCT_NAME} server`
}

export function hostUpdateBadge(pending: PendingServerUpdate): HostUpdateBadge {
  const isDesktop = pending.channel === 'desktop'
  const target = hostUpdateLabel(pending.channel)
  const phase = pending.hostInstallPhase
  const busy =
    phase === 'requested' ||
    phase === 'downloading' ||
    phase === 'installing' ||
    phase === 'restarting'

  const label =
    phase === 'ready'
      ? 'Restart host'
      : phase === 'restarting'
        ? 'Restarting host…'
        : busy
          ? 'Updating host…'
          : phase === 'failed'
            ? 'Host update failed'
            : isDesktop
              ? 'Host update'
              : 'Server update'

  const tooltip = !pending.canUpdate
    ? `${target.charAt(0).toUpperCase()}${target.slice(1)} v${pending.latestVersion} available — ${pending.reason || 'manual update required'}`
    : phase === 'ready'
      ? `v${pending.latestVersion} is installed on the host. Restart it to apply.`
      : phase === 'restarting'
        ? `The host restarts into v${pending.latestVersion}…`
        : busy
          ? `Installing v${pending.latestVersion} on the host…`
          : phase === 'failed'
            ? `Host install failed — ${pending.hostInstallMessage || 'retry the update'}`
            : `Update ${target} to v${pending.latestVersion} (currently v${pending.currentVersion})`

  return { label, tooltip, busy }
}
