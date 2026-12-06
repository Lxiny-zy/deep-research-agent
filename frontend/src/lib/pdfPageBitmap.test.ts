import type { PDFDocumentProxy } from 'pdfjs-dist'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearPageBitmaps,
  getPageBitmap,
  MAX_CACHED_PAGES,
  MAX_PAGE_BITMAP_PIXELS,
} from './pdfPageBitmap'

function mockCanvasContext() {
  const ctx = {
    fillStyle: '',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx)
  return ctx
}

function makeFakeDoc(opts?: { width?: number; height?: number }) {
  const width = opts?.width ?? 600
  const height = opts?.height ?? 800
  const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }))
  const cleanup = vi.fn()
  const getPage = vi.fn(async () => ({
    getViewport: ({ scale }: { scale: number }) => ({
      width: width * scale,
      height: height * scale,
    }),
    render,
    cleanup,
  }))
  const doc = { numPages: 12, getPage } as unknown as PDFDocumentProxy
  return { doc, getPage, render, cleanup }
}

beforeEach(() => {
  vi.restoreAllMocks()
  mockCanvasContext()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('pdfPageBitmap', () => {
  it('deduplicates 8 concurrent requests for the same page and scale into a single page.render call', async () => {
    const { doc, render, cleanup } = makeFakeDoc()

    const results = await Promise.all(
      Array.from({ length: 8 }, () => getPageBitmap(doc, 1, 2)),
    )

    expect(render).toHaveBeenCalledTimes(1)
    expect(cleanup).toHaveBeenCalledTimes(1)
    for (const entry of results) {
      expect(entry).toBe(results[0])
      expect(entry.width).toBe(1200)
      expect(entry.height).toBe(1600)
    }

    // Subsequent call for the same page + scale also hits cache without re-rendering
    const cached = await getPageBitmap(doc, 1, 2)
    expect(cached).toBe(results[0])
    expect(render).toHaveBeenCalledTimes(1)
  })

  it('evicts the least recently used page bitmap beyond 6 pages and zeroes its canvas', async () => {
    const { doc, render } = makeFakeDoc()
    const entries = []
    for (let page = 1; page <= MAX_CACHED_PAGES; page += 1) {
      entries.push(await getPageBitmap(doc, page, 1.5))
    }
    expect(render).toHaveBeenCalledTimes(MAX_CACHED_PAGES)

    // Touch page 1 so page 2 becomes the oldest
    await getPageBitmap(doc, 1, 1.5)
    expect(render).toHaveBeenCalledTimes(MAX_CACHED_PAGES)

    // Load page 7 -> evicts page 2 (zeroes its canvas) while keeping page 1
    await getPageBitmap(doc, 7, 1.5)
    expect(render).toHaveBeenCalledTimes(MAX_CACHED_PAGES + 1)
    expect(entries[1].canvas.width).toBe(0)
    expect(entries[1].canvas.height).toBe(0)
    expect(entries[0].canvas.width).toBeGreaterThan(0)

    // Requesting page 2 again re-renders it
    await getPageBitmap(doc, 2, 1.5)
    expect(render).toHaveBeenCalledTimes(MAX_CACHED_PAGES + 2)
  })

  it('clamps oversized page bitmaps within the 16MP pixel cap', async () => {
    const { doc } = makeFakeDoc({ width: 3000, height: 3000 })
    const entry = await getPageBitmap(doc, 1, 3)

    expect(entry.width * entry.height).toBeLessThanOrEqual(MAX_PAGE_BITMAP_PIXELS + 8192)
    expect(entry.scale).toBeLessThan(3)
  })

  it('clears failed renders from cache so retries succeed and supports explicit clearPageBitmaps', async () => {
    const { doc, render } = makeFakeDoc()
    render.mockImplementationOnce(() => ({
      promise: Promise.reject(new Error('transient render failure')),
      cancel: vi.fn(),
    }))

    await expect(getPageBitmap(doc, 1, 2)).rejects.toThrow('transient render failure')

    const entry = await getPageBitmap(doc, 1, 2)
    expect(render).toHaveBeenCalledTimes(2)
    expect(entry.canvas.width).toBe(1200)

    clearPageBitmaps(doc)
    expect(entry.canvas.width).toBe(0)
    expect(entry.canvas.height).toBe(0)

    await getPageBitmap(doc, 1, 2)
    expect(render).toHaveBeenCalledTimes(3)
  })
})
