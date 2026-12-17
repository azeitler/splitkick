import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerEntry } from '@/lib/instance-info'
import type { ServerUpdateStatus } from '@/hooks/useServerUpdateCheck'
import {
  CANNOT_SELF_UPDATE,
  isUpdateBusy,
  runRemoteServerUpdate,
  serverUpdateOffer,
  updateStateLabel,
  useRemoteUpdateStore,
  type UpdateRunDeps,
} from './remote-server-update'

const remote: ServerEntry = {
  id: 'r1',
  name: 'Acme box',
  url: 'https://box.example',
  connection: {
    id: 'r1',
    name: 'Acme box',
    url: 'https://box.example',
    token: 't',
  } as ServerEntry['connection'],
}
const local: ServerEntry = { id: 'local', name: 'Local', url: null, connection: null }

function status(patch: Partial<ServerUpdateStatus> = {}): ServerUpdateStatus {
  return {
    updateAvailable: true,
    currentVersion: '1.7.4',
    latestVersion: '1.7.6',
    notes: null,
    canUpdate: true,
    reason: null,
    channel: 'server',
    hostInstall: { phase: 'idle' },
    ...patch,
  }
}

describe('serverUpdateOffer', () => {
  it('offers an update the server reports', () => {
    expect(serverUpdateOffer(remote, status())).toEqual({
      latestVersion: '1.7.6',
      currentVersion: '1.7.4',
      canUpdate: true,
      reason: null,
      channel: 'server',
      readyToRestart: false,
    })
  })

  it('never offers one for Local', () => {
    expect(serverUpdateOffer(local, status())).toBeNull()
  })

  it('has no offer without a check or when current', () => {
    expect(serverUpdateOffer(remote, undefined)).toBeNull()
    expect(
      serverUpdateOffer(remote, status({ updateAvailable: false }))
    ).toBeNull()
  })

  it('carries the reason when the host cannot update', () => {
    expect(
      serverUpdateOffer(
        remote,
        status({ canUpdate: false, reason: 'Runs in a container' })
      )?.reason
    ).toBe('Runs in a container')
    expect(
      serverUpdateOffer(remote, status({ canUpdate: false }))?.reason
    ).toBe(CANNOT_SELF_UPDATE)
  })

  it('drops the info reason of a desktop host that can update', () => {
    const offer = serverUpdateOffer(
      remote,
      status({
        channel: 'desktop',
        reason: 'Install runs on the host',
        hostInstall: { phase: 'ready' },
      })
    )
    expect(offer?.reason).toBeNull()
    expect(offer?.readyToRestart).toBe(true)
  })
})

describe('updateStateLabel', () => {
  it('names every phase', () => {
    expect(updateStateLabel({ phase: 'updating', version: '1.7.6' })).toBe(
      'Updating to 1.7.6…'
    )
    expect(updateStateLabel({ phase: 'restarting', version: '1.7.6' })).toBe(
      'Restarting…'
    )
    expect(updateStateLabel({ phase: 'updated', version: '1.7.6' })).toBe(
      'Updated to 1.7.6'
    )
    expect(updateStateLabel({ phase: 'ready', version: '1.7.6' })).toBe(
      '1.7.6 installed · restart to apply'
    )
    expect(
      updateStateLabel({ phase: 'error', version: null, message: 'Busy' })
    ).toBe('Update failed: Busy')
  })

  it('treats only running phases as busy', () => {
    expect(isUpdateBusy({ phase: 'installing', version: null })).toBe(true)
    expect(isUpdateBusy({ phase: 'ready', version: null })).toBe(false)
    expect(isUpdateBusy(undefined)).toBe(false)
  })
})

function fakeDeps(
  answers: Record<string, unknown[]>,
  probes: (string | Error)[]
): UpdateRunDeps & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    invoke: async <T>(_target: unknown, command: string) => {
      calls.push(command)
      const next = answers[command]?.shift()
      if (next instanceof Error) throw next
      return next as T
    },
    probe: async () => {
      const next = probes.length > 1 ? probes.shift() : probes[0]
      if (next instanceof Error) throw next
      return {
        ok: true,
        appVersion: next as string,
        serverVersion: null,
        webBuildId: null,
        instanceName: null,
        instance: null,
      }
    },
    sleep: vi.fn(async () => undefined),
  }
}

const offer = { latestVersion: '1.7.6', readyToRestart: false }
const states = () => useRemoteUpdateStore.getState().states

describe('runRemoteServerUpdate', () => {
  beforeEach(() => useRemoteUpdateStore.setState({ states: {} }))

  it('headless: applies, waits for the restart, ends on the new version', async () => {
    const deps = fakeDeps(
      {
        apply_server_update: [
          { success: true, version: '1.7.6', message: '', restartScheduled: true },
        ],
      },
      ['1.7.4', new Error('down'), '1.7.4', '1.7.6']
    )
    const result = await runRemoteServerUpdate(remote, offer, null, deps)
    expect(result).toEqual({ phase: 'updated', version: '1.7.6' })
    expect(states().r1).toEqual(result)
    expect(deps.calls).toEqual(['apply_server_update'])
  })

  it('desktop: follows the host install until it is ready', async () => {
    const deps = fakeDeps(
      {
        apply_server_update: [
          { success: true, version: '1.7.6', message: 'requested', restartScheduled: false },
        ],
        check_server_update: [
          { updateAvailable: true, latestVersion: '1.7.6', hostInstall: { phase: 'downloading' } },
          { updateAvailable: true, latestVersion: '1.7.6', hostInstall: { phase: 'ready', version: '1.7.6' } },
        ],
      },
      ['1.7.4']
    )
    const result = await runRemoteServerUpdate(remote, offer, null, deps)
    expect(result).toEqual({ phase: 'ready', version: '1.7.6' })

    // The second press relaunches the host, as the title-bar badge does.
    const restart = fakeDeps(
      {
        apply_server_update: [
          { success: true, version: '1.7.6', message: 'Restarting', restartScheduled: true },
        ],
      },
      ['1.7.4', '1.7.6']
    )
    const after = await runRemoteServerUpdate(remote, offer, null, restart)
    expect(after).toEqual({ phase: 'updated', version: '1.7.6' })
  })

  it('desktop: reports a failed host install with its reason', async () => {
    const deps = fakeDeps(
      {
        apply_server_update: [
          { success: true, version: '1.7.6', message: '', restartScheduled: false },
        ],
        check_server_update: [
          { updateAvailable: true, hostInstall: { phase: 'failed', message: 'Signature' } },
        ],
      },
      ['1.7.4']
    )
    const result = await runRemoteServerUpdate(remote, offer, null, deps)
    expect(result.phase).toBe('error')
    expect(result.message).toBe('Signature')
  })

  it('shows the refusal of a busy host (running sessions)', async () => {
    const deps = fakeDeps(
      {
        apply_server_update: [
          new Error('Cannot update the host Splitkick while 1 session is running on it. Stop them first.'),
        ],
      },
      ['1.7.4']
    )
    const result = await runRemoteServerUpdate(remote, offer, null, deps)
    expect(result).toEqual({
      phase: 'error',
      version: '1.7.6',
      message:
        'Cannot update the host Splitkick while 1 session is running on it. Stop them first.',
    })
  })

  it('ends as updated when the host is already current', async () => {
    const deps = fakeDeps(
      {
        apply_server_update: [
          { success: true, version: '1.7.6', message: 'Already running the latest version', restartScheduled: false },
        ],
      },
      ['1.7.6']
    )
    expect(await runRemoteServerUpdate(remote, offer, null, deps)).toEqual({
      phase: 'updated',
      version: '1.7.6',
    })
  })

  it('refuses Local', async () => {
    const deps = fakeDeps({}, ['1.7.4'])
    const result = await runRemoteServerUpdate(local, offer, null, deps)
    expect(result.phase).toBe('error')
    expect(deps.calls).toEqual([])
  })
})
