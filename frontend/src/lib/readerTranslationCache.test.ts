import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReaderPageTranslation } from '../types'
import {
  MAX_TRANSLATION_CACHE_ENTRIES,
  clearAll,
  countDocumentTranslations,
  getAutoFollow,
  getTranslation,
  hasTranslation,
  putTranslation,
  setAutoFollowForDocument,
  subscribe,
  translationKey,
} from './readerTranslationCache'

const SHA_A = 'a'.repeat(64)
const SHA_B = 'b'.repeat(64)

function makePage(page: number, sha = SHA_A): ReaderPageTranslation {
  return {
    page,
    total_pages: 100,
    source_sha256: sha,
    layout_digest: 'c'.repeat(64),
    cached: false,
    blocks: [
      {
        index: 0,
        kind: 'prose',
        column: 'full',
        box: [0.1, 0.1, 0.9, 0.2],
        text: `Page ${page}`,
        translated: `第 ${page} 页译文`,
        verbatim: false,
      },
    ],
  }
}

describe('readerTranslationCache', () => {
  beforeEach(() => {
    clearAll()
  })

  it('isolates keys and counts by runId, documentId, and source sha without prefix collisions', () => {
    putTranslation(translationKey('r1', 'doc-1', SHA_A, 1), makePage(1, SHA_A))
    putTranslation(translationKey('r1', 'doc-1', SHA_A, 2), makePage(2, SHA_A))
    putTranslation(translationKey('r1', 'doc-10', SHA_A, 1), makePage(1, SHA_A))
    putTranslation(translationKey('r2', 'doc-1', SHA_A, 1), makePage(1, SHA_A))
    putTranslation(translationKey(null, 'doc-1', SHA_A, 1), makePage(1, SHA_A))
    putTranslation(translationKey('r1', 'doc-1', SHA_B, 1), makePage(1, SHA_B))

    expect(countDocumentTranslations('r1', 'doc-1', SHA_A)).toBe(2)
    expect(countDocumentTranslations('r1', 'doc-10', SHA_A)).toBe(1)
    expect(countDocumentTranslations('r2', 'doc-1', SHA_A)).toBe(1)
    expect(countDocumentTranslations(null, 'doc-1', SHA_A)).toBe(1)
    expect(countDocumentTranslations('r1', 'doc-1', SHA_B)).toBe(1)
    expect(countDocumentTranslations('r1', 'doc-1')).toBe(3)
  })

  it('maintains LRU order up to MAX_TRANSLATION_CACHE_ENTRIES and refreshes on getTranslation', () => {
    for (let p = 1; p <= MAX_TRANSLATION_CACHE_ENTRIES; p += 1) {
      putTranslation(translationKey('r1', 'doc-1', SHA_A, p), makePage(p))
    }
    expect(hasTranslation(translationKey('r1', 'doc-1', SHA_A, 1))).toBe(true)

    // Touch page 1 so page 2 becomes the least-recently-used entry
    expect(getTranslation(translationKey('r1', 'doc-1', SHA_A, 1))?.page).toBe(1)

    // Inserting entry 81 evicts page 2 while keeping page 1
    putTranslation(
      translationKey('r1', 'doc-1', SHA_A, MAX_TRANSLATION_CACHE_ENTRIES + 1),
      makePage(MAX_TRANSLATION_CACHE_ENTRIES + 1),
    )
    expect(hasTranslation(translationKey('r1', 'doc-1', SHA_A, 1))).toBe(true)
    expect(hasTranslation(translationKey('r1', 'doc-1', SHA_A, 2))).toBe(false)
    expect(
      hasTranslation(translationKey('r1', 'doc-1', SHA_A, MAX_TRANSLATION_CACHE_ENTRIES + 1)),
    ).toBe(true)
  })

  it('stores auto-follow per document and wipes everything on dr:credentials-cleared', () => {
    const listener = vi.fn()
    const unsubscribe = subscribe(listener)

    putTranslation(translationKey('r1', 'doc-1', SHA_A, 1), makePage(1))
    setAutoFollowForDocument('r1', 'doc-1', true)

    expect(getAutoFollow('r1', 'doc-1')).toBe(true)
    expect(getAutoFollow('r1', 'doc-2')).toBe(false)
    expect(getAutoFollow('r2', 'doc-1')).toBe(false)
    expect(listener).toHaveBeenCalledTimes(2)

    window.dispatchEvent(new Event('dr:credentials-cleared'))

    expect(getTranslation(translationKey('r1', 'doc-1', SHA_A, 1))).toBeNull()
    expect(countDocumentTranslations('r1', 'doc-1', SHA_A)).toBe(0)
    expect(getAutoFollow('r1', 'doc-1')).toBe(false)
    expect(listener).toHaveBeenCalledTimes(3)

    unsubscribe()
  })
})
