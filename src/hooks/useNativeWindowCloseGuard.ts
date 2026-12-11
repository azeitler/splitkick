import { useEffect } from 'react'
import { isNativeApp } from '@/lib/environment'
import { logger } from '@/lib/logger'
import { isConnectionWindow } from '@/lib/remote-connections'

/**
 * Register a production-only close handler that always finishes quit via
 * `destroy()`. Must live at App root so it stays active during preloading
 * overlays (when MainWindow is unmounted) and while reconnecting to a server.
 *
 * Windows can silently ignore `close()` when an async `onCloseRequested`
 * handler is registered — preventDefault() synchronously, then destroy().
 */
export function useNativeWindowCloseGuard(): void {
  useEffect(() => {
    // Dev mode allows immediate quit without confirmation.
    if (import.meta.env.DEV) return
    if (!isNativeApp()) return
    // A connection window only shows a remote server. Its sessions keep
    // running there after the window closes, so there is nothing to confirm —
    // and the quit path would take the whole application down.
    if (isConnectionWindow()) return

    let unlisten: (() => void) | null = null
    let cleaned = false

    // Skip async setup entirely on the cheap guard path (DEV/non-native already
    // returned above). Only import/register when we still need the handler.
    void (async () => {
      if (cleaned) return

      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window')
        // Always register, then tear down immediately if unmounted during await
        // (avoids an early-return path that would leave the import unused).
        const fn = await getCurrentWindow().onCloseRequested(async event => {
          // MUST be synchronous — preventDefault after await is unreliable.
          event.preventDefault()

          try {
            const { checkQuitInterruptsSessions, destroyAppWindow } =
              await import('@/lib/window-close')
            const interrupts = await checkQuitInterruptsSessions()
            if (interrupts) {
              window.dispatchEvent(
                new CustomEvent('quit-confirmation-requested')
              )
              return
            }
            await destroyAppWindow()
          } catch (error) {
            logger.error('Failed to handle close request', { error })
            try {
              const { destroyAppWindow } = await import('@/lib/window-close')
              await destroyAppWindow()
            } catch (destroyError) {
              logger.error('Failed to destroy window after close error', {
                error: destroyError,
              })
            }
          }
        })

        if (cleaned) {
          fn()
          return
        }
        unlisten = fn
      } catch (error) {
        logger.error('Failed to setup close listener', { error })
      }
    })()

    return () => {
      cleaned = true
      unlisten?.()
    }
  }, [])
}
