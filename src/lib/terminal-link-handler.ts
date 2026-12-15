import type { ILinkHandler } from '@xterm/xterm'
import { openExternal } from '@/lib/platform'
import { logger } from '@/lib/logger'

/**
 * Opens OSC 8 hyperlinks (for example the sign-in URL of `claude` login).
 *
 * xterm's default handler asks with `window.confirm` and then calls
 * `window.open()`, which the desktop webview drops: the click did nothing.
 * Open the link like a plain URL instead, in the browser of this machine
 * (also in a window of a remote server, where the CLI runs elsewhere).
 * xterm passes only http(s) links here (`allowNonHttpProtocols` is unset).
 */
export const terminalLinkHandler: ILinkHandler = {
  activate: (_event, uri) => {
    openExternal(uri).catch(error => {
      logger.error(`[terminal] failed to open link: ${String(error)}`)
    })
  },
}
