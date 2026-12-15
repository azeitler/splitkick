import { afterEach, describe, expect, it, vi } from 'vitest'
import { useUIStore } from '@/store/ui-store'
import { openAddServer } from './servers-view'

describe('openAddServer', () => {
  const listener = vi.fn()
  afterEach(() => {
    window.removeEventListener('open-remote-connections', listener)
    listener.mockReset()
  })

  it('opens the add dialog and leaves the main area as it is (#187)', () => {
    window.addEventListener('open-remote-connections', listener)
    useUIStore.setState({ activeServerId: null })

    openAddServer()
    openAddServer({ name: 'Mac 2', url: 'http://mac-2:3456', token: 't' })

    const details = listener.mock.calls.map(
      ([event]) => (event as CustomEvent).detail
    )
    expect(details).toEqual([
      { add: true },
      { prefill: { name: 'Mac 2', url: 'http://mac-2:3456', token: 't' } },
    ])
    expect(useUIStore.getState().activeServerId).toBeNull()
  })
})
