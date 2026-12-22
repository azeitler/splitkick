/**
 * Sparkle, the macOS updater of released builds (`src-tauri/src/sparkle.rs`).
 *
 * Where it runs, it does the automatic check, "Check for Updates…" and the
 * host update for Web Access, with its own windows. The Tauri updater must
 * then stay quiet, or the same version would be offered twice. Windows, Linux
 * and builds without Sparkle keep the Tauri updater.
 */

import { isNativeApp } from '@/lib/environment'
import { logger } from '@/lib/logger'
import { invoke, listenLocal } from '@/lib/transport'
import { flushUIStateBeforeTeardown } from '@/lib/ui-state-teardown'

let active: Promise<boolean> | null = null

/** Whether Sparkle updates this app; it cannot change while the app runs. */
export function nativeUpdaterActive(): Promise<boolean> {
  if (!isNativeApp()) return Promise.resolve(false)
  active ??= invoke<boolean>('native_updater_active')
    .then(value => value === true)
    .catch(() => false)
  return active
}

/** Before Sparkle restarts the app, write the pending UI state. */
export function listenForNativeRelaunch(): Promise<() => void> {
  return listenLocal('native-update:prepare-relaunch', () => {
    void flushUIStateBeforeTeardown()
      .catch(error => {
        logger.warn('Failed to save the UI state before the update', { error })
      })
      .then(() => invoke('native_update_prepared'))
  })
}
