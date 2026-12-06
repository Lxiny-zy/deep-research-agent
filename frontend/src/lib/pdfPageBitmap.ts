import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'

export const MAX_CACHED_PAGES = 6
export const MAX_PAGE_BITMAP_PIXELS = 16_000_000
export const MAX_PAGE_BITMAP_EDGE = 8192

export interface PageBitmapEntry {
  canvas: HTMLCanvasElement
  width: number
  height: number
  baseWidth: number
  baseHeight: number
  scale: number
}

interface CacheRecord {
  promise: Promise<PageBitmapEntry>
  entry?: PageBitmapEntry
  page?: PDFPageProxy
}

const docCache = new WeakMap<PDFDocumentProxy, Map<string, CacheRecord>>()

function getDocMap(doc: PDFDocumentProxy): Map<string, CacheRecord> {
  let map = docCache.get(doc)
  if (!map) {
    map = new Map()
    docCache.set(doc, map)
  }
  return map
}

function cacheKey(page: number, scale: number): string {
  // Quantize to 2 decimal places so equivalent scale requests share one bitmap.
  return `${page}@${Math.round(scale * 100) / 100}`
}

function disposeRecord(record: CacheRecord): void {
  if (record.entry) {
    record.entry.canvas.width = 0
    record.entry.canvas.height = 0
    record.entry = undefined
  }
  if (record.page) {
    record.page.cleanup?.()
    record.page = undefined
  }
}

/**
 * Rasterize a PDF page once into an offscreen canvas and share it across all
 * PdfRegionCrop blocks on the same page. Deduplicates concurrent calls via the
 * cached Promise, bounds memory to 16MP / 8192px edge and 6 pages LRU per doc,
 * and cleans up PDF.js page resources on completion/eviction.
 */
export function getPageBitmap(
  doc: PDFDocumentProxy,
  page: number,
  requestedScale: number,
): Promise<PageBitmapEntry> {
  const safeScale = Math.max(0.5, Math.min(4, requestedScale))
  const map = getDocMap(doc)
  const key = cacheKey(page, safeScale)
  const existing = map.get(key)
  if (existing) {
    // Refresh LRU order
    map.delete(key)
    map.set(key, existing)
    return existing.promise
  }

  const record: CacheRecord = {
    promise: Promise.resolve() as unknown as Promise<PageBitmapEntry>,
  }

  const promise = doc
    .getPage(page)
    .then(async (pdfPage: PDFPageProxy) => {
      record.page = pdfPage
      const base = pdfPage.getViewport({ scale: 1 })
      const baseWidth = Math.max(1, base.width)
      const baseHeight = Math.max(1, base.height)

      const maxScaleByPixels = Math.sqrt(MAX_PAGE_BITMAP_PIXELS / (baseWidth * baseHeight))
      const maxScaleByEdge = MAX_PAGE_BITMAP_EDGE / Math.max(baseWidth, baseHeight)
      const effectiveScale = Math.max(0.25, Math.min(safeScale, maxScaleByPixels, maxScaleByEdge))
      const viewport = pdfPage.getViewport({ scale: effectiveScale })

      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(viewport.width))
      canvas.height = Math.max(1, Math.round(viewport.height))
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('无法创建页面光栅化画布')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)

      const rendering = pdfPage.render({
        canvas,
        canvasContext: ctx,
        viewport,
      })
      try {
        await rendering.promise
      } catch (err) {
        canvas.width = 0
        canvas.height = 0
        throw err
      } finally {
        pdfPage.cleanup?.()
        record.page = undefined
      }

      const entry: PageBitmapEntry = {
        canvas,
        width: canvas.width,
        height: canvas.height,
        baseWidth,
        baseHeight,
        scale: effectiveScale,
      }
      record.entry = entry
      return entry
    })
    .catch((err) => {
      if (map.get(key) === record) {
        map.delete(key)
      }
      disposeRecord(record)
      throw err
    })

  record.promise = promise
  map.set(key, record)

  while (map.size > MAX_CACHED_PAGES) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined || oldestKey === key) break
    const oldest = map.get(oldestKey)
    map.delete(oldestKey)
    if (oldest) disposeRecord(oldest)
  }

  return promise
}

/** Release all cached offscreen page bitmaps for a PDF document. */
export function clearPageBitmaps(doc: PDFDocumentProxy): void {
  const map = docCache.get(doc)
  if (!map) return
  for (const record of map.values()) {
    disposeRecord(record)
  }
  map.clear()
  docCache.delete(doc)
}
