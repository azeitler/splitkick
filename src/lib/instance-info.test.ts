import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildServerEntries,
  fetchInstanceInfo,
  isOutdatedServerError,
  localServerEntry,
  type ServerEntry,
} from './instance-info'

const mocks = vi.hoisted(() => ({
  native: true,
  invoke: vi.fn(),
  invokeLocalCore: vi.fn(),
  remoteInvoke: vi.fn(),
}))

vi.mock('@/lib/environment', () => ({ isNativeApp: () => mocks.native }))
vi.mock('@/lib/transport', () => ({
  invoke: mocks.invoke,
  invokeLocalCore: mocks.invokeLocalCore,
}))
vi.mock('@/lib/remote-invoke', () => ({ remoteInvoke: mocks.remoteInvoke }))

const remote = {
  id: 'r1',
  name: 'Acme box',
  url: 'https://box.tail1234.ts.net',
  token: 'secret',
}

describe('instance-info', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.native = true
  })

  it('lists Local and the remotes in the desktop app, only this server in Web Access', () => {
    expect(buildServerEntries([remote], true).map(e => e.name)).toEqual([
      'Local',
      'Acme box',
    ])
    const web = buildServerEntries([remote], false)
    expect(web).toHaveLength(1)
    expect(web[0]?.name).toBe('This server')
  })

  it('asks this machine for Local in the desktop app, also when a remote is active', async () => {
    await fetchInstanceInfo(localServerEntry(true), false)
    expect(mocks.invokeLocalCore).toHaveBeenCalledWith('get_instance_info', {
      refresh: false,
    })
    expect(mocks.invoke).not.toHaveBeenCalled()
  })

  it('uses the normal transport in Web Access', async () => {
    mocks.native = false
    await fetchInstanceInfo(localServerEntry(false), true)
    expect(mocks.invoke).toHaveBeenCalledWith('get_instance_info', {
      refresh: true,
    })
  })

  it('posts to the remote for a saved connection', async () => {
    const entry = buildServerEntries([remote], true)[1] as ServerEntry
    await fetchInstanceInfo(entry, true)
    expect(mocks.remoteInvoke).toHaveBeenCalledWith(
      remote,
      'get_instance_info',
      { refresh: true },
      { timeoutMs: 60_000 }
    )
  })

  it('recognizes a server that is too old for the command', () => {
    expect(
      isOutdatedServerError(new Error('Unknown command: get_instance_info'))
    ).toBe(true)
    expect(
      isOutdatedServerError(
        new Error('Update Splitkick on Acme: it is too old for this action.')
      )
    ).toBe(true)
    expect(isOutdatedServerError(new Error('timed out'))).toBe(false)
  })
})
