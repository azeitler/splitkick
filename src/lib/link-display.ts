/**
 * A link as a menu shows it: short, with the important end kept.
 *
 * `folder` is the part a narrow row may cut ("…"); `name` (the file, the
 * last folder, or the host) stays readable. `full` is the whole link, for
 * the hover title and for copying.
 */
export interface LinkDisplay {
  full: string
  folder: string
  name: string
}

/** Split after the last `/` that is not the trailing one. */
function splitLast(value: string): { folder: string; name: string } {
  const trailing = value.endsWith('/') && value.length > 1
  const body = trailing ? value.slice(0, -1) : value
  const index = body.lastIndexOf('/')
  if (index < 0) return { folder: '', name: value }
  return {
    folder: body.slice(0, index + 1),
    name: body.slice(index + 1) + (trailing ? '/' : ''),
  }
}

/**
 * A web link without its `https://` and without a lone trailing `/`:
 * `https://example.com/docs/a.html?x=1` reads `example.com/docs/` +
 * `a.html?x=1`.
 */
export function describeWebLink(url: string): LinkDisplay {
  let short = url.replace(/^https?:\/\//i, '').replace(/^www\./i, '')
  if (/^[^/]+\/$/.test(short)) short = short.slice(0, -1)
  return { full: url, ...splitLast(short) }
}

/**
 * A local path. Inside `root` (the project folder) it reads relative to it,
 * so `/Users/me/repo/#Outbox/2026 Offer/Mail.md` shows `#Outbox/2026 Offer/`
 * + `Mail.md`. Outside it, the home folder reads as `~` when `home` is known.
 */
export function describeLocalPath(
  path: string,
  {
    root,
    home,
    isDir,
  }: { root?: string | null; home?: string | null; isDir?: boolean } = {}
): LinkDisplay {
  let short = path
  const base = root?.replace(/[\\/]+$/, '')
  const homeBase = home?.replace(/[\\/]+$/, '')
  if (base && short.startsWith(`${base}/`)) {
    short = short.slice(base.length + 1)
  } else if (
    homeBase &&
    (short === homeBase || short.startsWith(`${homeBase}/`))
  ) {
    short = `~${short.slice(homeBase.length)}`
  }
  if (isDir && !short.endsWith('/')) short = `${short}/`
  return { full: path, ...splitLast(short) }
}
