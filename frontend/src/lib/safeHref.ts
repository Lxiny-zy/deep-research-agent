/**
 * Sanitize external link hrefs rendered from citations, library sources, and reports.
 * Only allows http/https URLs with a non-internal hostname and no embedded credentials.
 */
export function safeHref(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    const host = parsed.hostname.toLowerCase()
    if (host === 'workspace.invalid' || host.endsWith('.invalid')) return null
    if (parsed.username || parsed.password) return null
    return parsed.href
  } catch {
    return null
  }
}
