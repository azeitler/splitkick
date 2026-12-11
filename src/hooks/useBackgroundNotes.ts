import { useEffect } from 'react'
import { showResumedNote, type BackgroundResume } from '@/lib/background-notes'
import { isNativeApp } from '@/lib/environment'
import { logger } from '@/lib/logger'
import { isConnectionWindow } from '@/lib/remote-connections'
import { invoke } from '@/lib/transport'

/**
 * A main window that loads after the app ran with no window tells the shell
 * it is back, and shows which scheduled runs ended meanwhile
 * (`take_background_resume`, src-tauri/src/background.rs).
 */
export function useBackgroundNotes(): void {
  useEffect(() => {
    if (!isNativeApp() || isConnectionWindow()) return
    let disposed = false
    invoke<BackgroundResume>('take_background_resume')
      .then(resume => {
        if (!disposed) showResumedNote(resume)
      })
      .catch(error => {
        logger.warn('Failed to read the background state', { error })
      })
    return () => {
      disposed = true
    }
  }, [])
}
