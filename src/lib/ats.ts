import { isNativeApp } from './environment'
import { isClientMacOS } from './platform'

/**
 * macOS App Transport Security (ATS) blocks cleartext HTTP from the app's
 * WKWebView to full domain names. It does not apply to IP addresses,
 * unqualified host names and `.local` names (issue #166). The Rust side
 * (reqwest) has no ATS, so a backend check can pass while the window fails.
 * https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity
 */
export function isAtsBlockedHttpUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:') return false
  // URL lowercases the host and keeps IPv6 literals in brackets.
  const host = parsed.hostname
  if (host.startsWith('[')) return false
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false
  if (host === 'localhost' || host.endsWith('.local')) return false
  return host.includes('.')
}

/** The rule above, only where ATS applies: the native macOS app. */
export function atsBlocksUrl(url: string): boolean {
  return isNativeApp() && isClientMacOS && isAtsBlockedHttpUrl(url)
}

export const ATS_HTTP_WARNING =
  'macOS blocks unencrypted HTTP to domain names, so this connection will fail in the app. Use HTTPS instead: for example, run "tailscale serve --bg 3460" on the host and connect to https://<host>.<tailnet>.ts.net.'
