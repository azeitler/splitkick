import { PRODUCT_NAME } from '@/lib/build-info'
import { isClientLinux, isWindows } from '@/lib/platform'
import type { CloseWindowAction } from '@/types/preferences'

/**
 * Settings > General "When I close the window". The app can keep running with
 * no window only when there is a way back: the Dock on macOS, the tray icon on
 * Windows. Linux has neither (src-tauri/src/tray_stub.rs).
 */
export function closeWindowAvailable(showInMenuBar: boolean): boolean {
  if (isClientLinux) return false
  if (isWindows) return showInMenuBar
  return true
}

/**
 * The choice the select shows. Unset follows the schedules: keep running
 * while one is enabled, else quit (`stays_in_background` in
 * src-tauri/src/quit_policy.rs).
 */
export function effectiveCloseWindowAction(
  preference: CloseWindowAction | null,
  schedulesEnabled: boolean
): CloseWindowAction {
  return preference ?? (schedulesEnabled ? 'background' : 'quit')
}

export function closeWindowDescription(showInMenuBar: boolean): string {
  if (isClientLinux) {
    return `Not available on Linux: there is no menu bar icon to come back from, so ${PRODUCT_NAME} quits when the window closes.`
  }
  if (isWindows && !showInMenuBar) {
    return 'Needs "Show in menu bar": the tray icon is the way back to the window.'
  }
  return 'In the background, schedules run, and web access and MCP stay available. Open the window again from the Dock or the menu bar. Default: keep running while a schedule is enabled.'
}
