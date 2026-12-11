import { TriangleAlert } from 'lucide-react'
import { atsBlocksUrl } from '@/lib/ats'

/**
 * Warns at the URL field when macOS will block the URL (issue #166). It does
 * not block Save: the user may know better.
 */
export function AtsHttpWarning({ url }: { url: string }) {
  if (!atsBlocksUrl(url)) return null
  return (
    <p
      role="alert"
      className="flex gap-1.5 text-xs text-amber-600 dark:text-amber-400"
    >
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
      <span>
        macOS blocks unencrypted HTTP to domain names, so this connection will
        fail in the app. Use HTTPS instead: for example, run{' '}
        <code>tailscale serve --bg 3460</code> on the host and connect to{' '}
        <code>https://&lt;host&gt;.&lt;tailnet&gt;.ts.net</code>.
      </span>
    </p>
  )
}
