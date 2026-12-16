import { describe, expect, it } from 'vitest'
import { hasOtherAppWindows } from './use-other-app-windows'

describe('hasOtherAppWindows', () => {
  it('is false with the main window alone', () => {
    expect(hasOtherAppWindows([])).toBe(false)
  })

  it('is true while a connection window is open', () => {
    expect(hasOtherAppWindows(['abc'])).toBe(true)
  })

  it('drops the window that is closing', () => {
    expect(hasOtherAppWindows(['abc'], 'remote-abc')).toBe(false)
    expect(hasOtherAppWindows(['abc', 'def'], 'remote-abc')).toBe(true)
  })
})
