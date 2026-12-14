/**
 * The connections of this page to its backend, counted (#182).
 *
 * While the WebSocket is down, the client misses the events of the host. Each
 * loaded session records the connection it was loaded on
 * (`Session.loaded_in_connection`): a lower number than the current one means
 * that the chat may miss newer messages.
 *
 * Only the WebSocket transport writes here, so for the local desktop app the
 * count stays 0.
 */
import { useSyncExternalStore } from 'react'

/**
 * The server sends a heartbeat every 20 s. A longer silence means that the
 * page slept (locked phone, background tab) and the connection was gone
 * before the page noticed it.
 */
const SILENCE_MS = 25_000

interface ConnectionState {
  /** 0 = never connected, 2 and up = connected again after a drop. */
  count: number
  /** When the current connection opened (ms). */
  openedAt: number
  /** Since when the client misses events because of the last drop (ms). */
  lostAt: number
}

let state: ConnectionState = { count: 0, openedAt: 0, lostAt: 0 }
const listeners = new Set<() => void>()

function update(next: Partial<ConnectionState>) {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

export function noteConnectionOpened(): void {
  update({ count: state.count + 1, openedAt: Date.now() })
}

export function noteConnectionLost(lastMessageAt: number): void {
  const now = Date.now()
  update({ lostAt: now - lastMessageAt > SILENCE_MS ? lastMessageAt : now })
}

export function getConnection(): ConnectionState {
  return state
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useConnection(): ConnectionState {
  return useSyncExternalStore(subscribe, getConnection)
}
