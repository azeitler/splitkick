import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

async function load() {
  vi.resetModules()
  return import('./connection-state')
}

describe('connection state', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('counts the connections', async () => {
    const { getConnection, noteConnectionOpened } = await load()
    expect(getConnection().count).toBe(0)
    noteConnectionOpened()
    expect(getConnection()).toMatchObject({ count: 1, openedAt: 1_000_000 })
    noteConnectionOpened()
    expect(getConnection().count).toBe(2)
  })

  it('dates a drop in a live page to now', async () => {
    const { getConnection, noteConnectionLost } = await load()
    noteConnectionLost(1_000_000 - 20_000)
    expect(getConnection().lostAt).toBe(1_000_000)
  })

  // The page slept: the server sends a heartbeat every 20 s.
  it('dates a drop after a long silence to the last message', async () => {
    const { getConnection, noteConnectionLost } = await load()
    noteConnectionLost(1_000_000 - 600_000)
    expect(getConnection().lostAt).toBe(400_000)
  })
})
