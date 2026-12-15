/** Records each URL so tests can check what the app opened in the browser. */
export async function openUrl(url?: string) {
  const w = window as unknown as { __E2E_OPENED_URLS__?: string[] }
  if (typeof url === 'string') {
    w.__E2E_OPENED_URLS__ = [...(w.__E2E_OPENED_URLS__ ?? []), url]
  }
  return undefined
}
