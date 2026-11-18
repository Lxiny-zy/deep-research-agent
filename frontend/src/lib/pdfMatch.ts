/** Match complete quotations and retain offsets into the original PDF text items. */
export interface QuoteRange {
  /** Zero-based page/item indices; UTF-16 offsets for DOM Range. */
  page: number
  item: number
  start: number
  end: number
}

export interface QuoteMatch {
  page: number
  ranges: QuoteRange[]
}

interface MappedText {
  text: string
  starts: number[]
  ends: number[]
}

function normalizeMapped(raw: string): MappedText {
  const chars: string[] = []
  const starts: number[] = []
  const ends: number[] = []
  // Keep combining marks with their base character. Ligature expansions still
  // point to the original glyph; all offsets use the DOM's UTF-16 convention.
  for (const match of raw.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const value = match[0].normalize('NFKC').toLowerCase()
    for (const character of value) {
      if (/[\s\u00ad]/u.test(character)) continue
      const normalized = character
        .replace(/[‘’]/g, "'")
        .replace(/[“”]/g, '"')
        .replace(/−/g, '-')
      for (let unit = 0; unit < normalized.length; unit += 1) {
        chars.push(normalized[unit])
        starts.push(match.index)
        ends.push(match.index + match[0].length)
      }
    }
  }
  const text = chars.join('')
  const omitted = new Set<number>()
  // Backend scientific superscripts use ×10^6, while PDF.js supplies 10 and
  // the exponent as separate items. Preserve arbitrary mathematical exponents.
  for (const match of text.matchAll(
    /([+-]?(?:\d+(?:\.\d*)?|\.\d+)[×x*·]10)\^(?:\{[+-]?\d+\}|[+-]?\d+)/g,
  )) {
    for (let i = match.index + match[1].length; i < match.index + match[0].length; i += 1) {
      if ('^{}'.includes(text[i])) omitted.add(i)
    }
  }
  return {
    text: chars.filter((_, i) => !omitted.has(i)).join(''),
    starts: starts.filter((_, i) => !omitted.has(i)),
    ends: ends.filter((_, i) => !omitted.has(i)),
  }
}

export function normalizeForMatch(text: string): string {
  return normalizeMapped(text).text
}

interface IndexedItem extends MappedText {
  page: number
  item: number
  at: number
}

function indexDocument(pages: string[][]) {
  const items: IndexedItem[] = []
  const discretionaryHyphens = new Set<number>()
  let text = ''
  const flattened = pages.flatMap((page, pageIndex) =>
    page.map((raw, item) => ({ raw, page: pageIndex, item })),
  )
  flattened.forEach(({ raw, page, item }, index) => {
    const mapped = normalizeMapped(raw)
    // Only a hyphen at a text-item boundary can be skipped. At each boundary
    // the quote decides whether it is a compound word or a broken word.
    if (/\p{L}[-‐]$/u.test(mapped.text)) {
      let next = index + 1
      while (next < flattened.length && !flattened[next].raw.trim()) next += 1
      if (next < flattened.length && /^\p{L}/u.test(flattened[next].raw.trimStart())) {
        discretionaryHyphens.add(text.length + mapped.text.length - 1)
      }
    }
    items.push({ ...mapped, page, item, at: text.length })
    text += mapped.text
  })
  return { text, items, discretionaryHyphens }
}

function matchEnd(text: string, needle: string, at: number, hyphens: Set<number>): number | null {
  let index = 0
  while (index < needle.length && at < text.length) {
    if (text[at] === needle[index]) {
      index += 1
      at += 1
    } else if (hyphens.has(at)) {
      at += 1
    } else {
      return null
    }
  }
  return index === needle.length ? at : null
}

const LONG_QUOTE_THRESHOLD = 160
const MIN_CLAUSE_NORM_CHARS = 28
const MAX_CLUSTER_GAP_CHARS = 600

const PAGE_PATTERNS = [
  /第\s*(\d+)\s*(?:[-–—~至]\s*\d+\s*)?页/u,
  /\b(?:pages?|pp\.?)\s*(\d+)\b/i,
  /(?:^|[\s(,;:/])p\.\s*(\d+)\b/i,
  /(?:^|[\s(,;])p\s+(\d+)\b/i,
  /[#?&]page=(\d+)\b/i,
  /#p=?(\d+)\b/i,
]

/** Parse a 1-based page number from source locators, references, or URL fragments. */
export function parsePageHint(...hints: Array<string | null | undefined>): number | null {
  for (const raw of hints) {
    if (!raw) continue
    for (const pattern of PAGE_PATTERNS) {
      const match = pattern.exec(raw)
      if (!match) continue
      const page = Number.parseInt(match[1], 10)
      if (Number.isInteger(page) && page >= 1) return page
    }
  }
  return null
}

interface InternalMatch extends QuoteMatch {
  startAt: number
  endAt: number
  normLength: number
}

function collectExactMatches(
  indexed: ReturnType<typeof indexDocument>,
  rawQuote: string,
): InternalMatch[] {
  const needles = new Set([
    normalizeForMatch(rawQuote),
    normalizeForMatch(rawQuote.replace(/(\p{L})[-‐][ \t]*\r?\n\s*(?=\p{L})/gu, '$1')),
  ])
  needles.delete('')
  if (!needles.size) return []
  const matches = new Map<string, InternalMatch>()
  for (const needle of needles) {
    let at = indexed.text.indexOf(needle[0])
    while (at >= 0) {
      const stop = matchEnd(indexed.text, needle, at, indexed.discretionaryHyphens)
      if (stop !== null) {
        const ranges = indexed.items.flatMap((item): QuoteRange[] => {
          const from = Math.max(0, at - item.at)
          const to = Math.min(item.text.length, stop - item.at)
          if (from >= to) return []
          return [
            {
              page: item.page,
              item: item.item,
              start: item.starts[from],
              end: item.ends[to - 1],
            },
          ]
        })
        if (ranges.length) {
          matches.set(JSON.stringify(ranges), {
            page: ranges[0].page,
            ranges,
            startAt: at,
            endAt: stop,
            normLength: needle.length,
          })
        }
      }
      at = indexed.text.indexOf(needle[0], at + 1)
    }
  }
  return [...matches.values()]
}

function resolveUniqueMatch(
  candidates: InternalMatch[],
  preferredPage: number | null,
): InternalMatch | null {
  if (candidates.length === 1) return candidates[0]
  if (candidates.length > 1 && preferredPage !== null) {
    const onPreferred = candidates.filter((candidate) =>
      candidate.ranges.some((range) => range.page === preferredPage),
    )
    if (onPreferred.length === 1) return onPreferred[0]
  }
  return null
}

function mergeClusterRanges(matches: InternalMatch[]): QuoteRange[] {
  const merged: QuoteRange[] = []
  for (const match of matches) {
    for (const range of match.ranges) {
      const prev = merged[merged.length - 1]
      if (prev && prev.page === range.page && prev.item === range.item && prev.end >= range.start) {
        prev.end = Math.max(prev.end, range.end)
      } else {
        merged.push({ ...range })
      }
    }
  }
  return merged
}

function findLongQuoteAnchors(
  indexed: ReturnType<typeof indexDocument>,
  quote: string,
  preferredPage: number | null,
): QuoteMatch | null {
  const primarySegments = quote
    .split(/[\r\n]+|(?<=[。！？；.!?;])\s+/u)
    .map((segment) => segment.replace(/^(?:#+\s*|\d+[.)]\s*|[-*•]\s*)/, '').trim())
    .filter(Boolean)

  const anchorMatches: InternalMatch[] = []
  for (const segment of primarySegments) {
    const normLen = normalizeForMatch(segment).length
    if (normLen < MIN_CLAUSE_NORM_CHARS) continue
    const direct = resolveUniqueMatch(collectExactMatches(indexed, segment), preferredPage)
    if (direct) {
      anchorMatches.push(direct)
      continue
    }
    if (normLen > 80) {
      for (const clause of segment.split(/[，,：:;；]\s*/u)) {
        const trimmed = clause.trim()
        if (normalizeForMatch(trimmed).length < MIN_CLAUSE_NORM_CHARS) continue
        const subMatch = resolveUniqueMatch(collectExactMatches(indexed, trimmed), preferredPage)
        if (subMatch) anchorMatches.push(subMatch)
      }
    }
  }

  if (!anchorMatches.length) return null

  const clusters: InternalMatch[][] = []
  for (const match of anchorMatches) {
    let attached = false
    for (const cluster of clusters) {
      const tail = cluster[cluster.length - 1]
      const gap = match.startAt - tail.endAt
      if (gap >= 0 && gap <= MAX_CLUSTER_GAP_CHARS) {
        cluster.push(match)
        attached = true
        break
      }
    }
    if (!attached) clusters.push([match])
  }

  const preferredClusters =
    preferredPage !== null
      ? clusters.filter((cluster) =>
          cluster.some((item) => item.ranges.some((range) => range.page === preferredPage)),
        )
      : []
  const pool = preferredClusters.length > 0 ? preferredClusters : clusters
  let best = pool[0]
  let bestScore = best.reduce((sum, item) => sum + item.normLength, 0)
  for (const candidate of pool.slice(1)) {
    const score = candidate.reduce((sum, item) => sum + item.normLength, 0)
    if (score > bestScore) {
      best = candidate
      bestScore = score
    }
  }
  const ranges = mergeClusterRanges(best)
  return ranges.length ? { page: ranges[0].page, ranges } : null
}

/**
 * Match quotations in PDF text items.
 * - Full quotation match takes strict priority; `preferredPage` (0-based) breaks
 *   ties when the same sentence appears on multiple pages (e.g. abstract vs body).
 * - For long multi-sentence chunks (> 160 normalized chars, such as direct-mode
 *   passages spanning page headers/footers), falls back to distinctive >= 28-char
 *   sentence/clause anchors.
 */
export function findQuote(
  pages: string[][],
  quote: string,
  preferredPage?: number | null,
): QuoteMatch | null {
  const validPreferred =
    typeof preferredPage === 'number' &&
    Number.isInteger(preferredPage) &&
    preferredPage >= 0 &&
    preferredPage < pages.length
      ? preferredPage
      : null
  const indexed = indexDocument(pages)
  const exactCandidates = collectExactMatches(indexed, quote)
  if (exactCandidates.length > 0) {
    const resolved = resolveUniqueMatch(exactCandidates, validPreferred)
    return resolved ? { page: resolved.page, ranges: resolved.ranges } : null
  }
  if (normalizeForMatch(quote).length > LONG_QUOTE_THRESHOLD) {
    return findLongQuoteAnchors(indexed, quote, validPreferred)
  }
  return null
}
