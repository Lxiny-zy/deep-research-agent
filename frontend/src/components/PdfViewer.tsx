import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import type { TextContent } from 'pdfjs-dist/types/src/display/api'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import '../styles/views/dialogue.css'
import { ApiError, fetchReaderPdf } from '../api/client'
import { findQuote, normalizeForMatch } from '../lib/pdfMatch'
import { quoteRects, type PdfRect as Rect } from '../lib/pdfHighlight'
import { clearPageBitmaps } from '../lib/pdfPageBitmap'
import {
  usePdfPageLocation,
  type PdfPageLocation,
} from '../hooks/usePdfPageLocation'
import { AppIcon } from './AppIcon'
import PdfSelectableText from './PdfSelectableText'
import PdfWordLookup from './PdfWordLookup'

export type { PdfPageLocation } from '../hooks/usePdfPageLocation'

GlobalWorkerOptions.workerSrc = workerUrl

// 中文论文常用 CID 字体，需要 cMap；构建时由 vite 插件复制到 /assets/pdfjs/
const ASSET_BASE = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/assets/pdfjs/'
const ZOOM_STEPS = [0.6, 0.8, 1, 1.25, 1.5, 2]
const TEXT_SCAN_BATCH_SIZE = 4
const EMPTY_RECTS: Rect[] = []
export const PDF_PARSE_TIMEOUT_MS = 45_000

interface PageSize {
  width: number
  height: number
}

interface TextRun {
  str: string
  transform: number[]
  width: number
}

export interface PdfHighlight {
  quote: string
  /** 1-based page hint parsed from source locator/reference when available. */
  preferredPage?: number | null
  /** 同一句引文再次点击也要重新定位，所以带一个递增序号 */
  token: number
}

export interface PdfRegionHighlight {
  page: number
  box: [number, number, number, number]
  mode: 'hover' | 'pin'
  token?: number
}

export interface PdfInteractiveBlock {
  index: number
  box: [number, number, number, number]
}

function hitTestBlock(
  blocks: PdfInteractiveBlock[] | null | undefined,
  nx: number,
  ny: number,
): number | null {
  if (!blocks || blocks.length === 0) return null
  let bestIndex: number | null = null
  let bestArea = Infinity
  for (const block of blocks) {
    const [x0, y0, x1, y1] = block.box
    if (nx >= x0 && nx <= x1 && ny >= y0 && ny <= y1) {
      const area = Math.max(0.0001, (x1 - x0) * (y1 - y0))
      if (area < bestArea) {
        bestArea = area
        bestIndex = block.index
      }
    }
  }
  return bestIndex
}

function textRuns(items: unknown[]): TextRun[] {
  return items.filter(
    (item): item is TextRun => typeof item === 'object' && item !== null && 'str' in item,
  )
}

const PdfPage = memo(function PdfPage({
  doc,
  number,
  size,
  scale,
  rects,
  highlightToken,
  selectable,
  syncRegion,
  interactiveBlocks,
  onBoxHover,
  onBoxSelect,
  registerPageRef,
}: {
  doc: PDFDocumentProxy
  number: number
  size: PageSize
  scale: number
  rects: Rect[]
  highlightToken?: number
  selectable: boolean
  syncRegion?: PdfRegionHighlight | null
  interactiveBlocks?: PdfInteractiveBlock[] | null
  onBoxHover?: (index: number | null) => void
  onBoxSelect?: (index: number) => void
  registerPageRef: (number: number, element: HTMLDivElement | null) => void
}) {
  const holder = useRef<HTMLDivElement | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const renderedPageRef = useRef<PDFPageProxy | null>(null)
  const hoveredBlockRef = useRef<number | null>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  const [actualSize, setActualSize] = useState<PageSize | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  const setHolderRef = useCallback(
    (element: HTMLDivElement | null) => {
      holder.current = element
      registerPageRef(number, element)
    },
    [number, registerPageRef],
  )

  useEffect(() => {
    const element = holder.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: '800px 0px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const target = canvas.current
    if (!target) return
    if (!visible) {
      // 远离视口的页释放位图与 PDF.js 页级缓存，长论文也不会占满内存
      target.width = 0
      target.height = 0
      renderedPageRef.current?.cleanup?.()
      renderedPageRef.current = null
      return
    }
    let cancelled = false
    setError(null)
    let task: { cancel: () => void; promise: Promise<void> } | null = null
    const timer = window.setTimeout(() => {
      cancelled = true
      task?.cancel()
      setError('这一页渲染超时，请重试')
    }, PDF_PARSE_TIMEOUT_MS)
    void doc
      .getPage(number)
      .then(async (page: PDFPageProxy) => {
        if (cancelled) return
        renderedPageRef.current = page
        const original = page.getViewport({ scale: 1 })
        setActualSize({ width: original.width, height: original.height })
        const viewport = page.getViewport({ scale })
        // Bound bitmap memory on high-DPI screens and oversized PDF pages.
        // CSS page dimensions and evidence coordinates remain unchanged.
        const ratio = Math.min(
          window.devicePixelRatio || 1, 2,
          Math.sqrt(4_000_000 / Math.max(1, viewport.width * viewport.height)),
          8192 / Math.max(1, viewport.width, viewport.height),
        )
        // Each attempt owns its rendering canvas. Cancelling PDF.js is async;
        // a zoom/visibility change must not start another render on a canvas
        // still owned by the preceding task.
        const bitmap = document.createElement('canvas')
        bitmap.width = Math.max(1, Math.floor(viewport.width * ratio))
        bitmap.height = Math.max(1, Math.floor(viewport.height * ratio))
        const context = bitmap.getContext('2d')
        if (!context) throw new Error('浏览器无法创建 PDF 画布')
        const rendering = page.render({
          canvas: bitmap,
          canvasContext: context,
          viewport,
          transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
        })
        task = rendering
        try {
          await rendering.promise
          if (cancelled) return
          target.width = bitmap.width
          target.height = bitmap.height
          const display = target.getContext('2d')
          if (!display) throw new Error('浏览器无法显示 PDF 画布')
          display.drawImage(bitmap, 0, 0)
        } finally {
          bitmap.width = 0
          bitmap.height = 0
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '这一页渲染失败')
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      task?.cancel()
    }
  }, [doc, number, scale, visible, attempt])

  const normalizedCoords = (clientX: number, clientY: number): [number, number] | null => {
    const rect = holder.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return null
    return [(clientX - rect.left) / rect.width, (clientY - rect.top) / rect.height]
  }

  return (
    <div
      ref={setHolderRef}
      className="pdf-page pdf-page-shell"
      style={{
        width: (actualSize ?? size).width * scale,
        height: (actualSize ?? size).height * scale,
      }}
      aria-label={`第 ${number} 页`}
      onPointerMove={
        interactiveBlocks && onBoxHover
          ? (event) => {
              const coords = normalizedCoords(event.clientX, event.clientY)
              const hit = coords ? hitTestBlock(interactiveBlocks, coords[0], coords[1]) : null
              if (hoveredBlockRef.current !== hit) {
                hoveredBlockRef.current = hit
                onBoxHover(hit)
              }
            }
          : undefined
      }
      onPointerLeave={
        interactiveBlocks && onBoxHover
          ? () => {
              if (hoveredBlockRef.current !== null) {
                hoveredBlockRef.current = null
                onBoxHover(null)
              }
            }
          : undefined
      }
      onClick={
        interactiveBlocks && onBoxSelect
          ? (event) => {
              // Never intercept drag-to-select text lookup.
              const selection = window.getSelection()
              if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
                return
              }
              const coords = normalizedCoords(event.clientX, event.clientY)
              if (!coords) return
              const hit = hitTestBlock(interactiveBlocks, coords[0], coords[1])
              if (hit !== null) onBoxSelect(hit)
            }
          : undefined
      }
    >
      <canvas ref={canvas} style={{ width: '100%', height: '100%' }} aria-hidden="true" />
      {visible && selectable && !error && <PdfSelectableText doc={doc} number={number} scale={scale} />}
      {error && (
        <div className="pdf-page-error" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn-secondary" onClick={() => setAttempt((value) => value + 1)}>
            重试这一页
          </button>
        </div>
      )}
      {syncRegion && (
        <span
          key={`sync-${syncRegion.mode}-${syncRegion.token ?? 0}`}
          className={`pdf-sync-box is-${syncRegion.mode}`}
          aria-hidden="true"
          style={{
            left: `${syncRegion.box[0] * 100}%`,
            top: `${syncRegion.box[1] * 100}%`,
            width: `${Math.max(0.01, syncRegion.box[2] - syncRegion.box[0]) * 100}%`,
            height: `${Math.max(0.01, syncRegion.box[3] - syncRegion.box[1]) * 100}%`,
          }}
        />
      )}
      {rects.map((rect, index) => (
        <span
          key={`${highlightToken ?? 0}-${index}`}
          className="pdf-highlight"
          style={{
            left: rect.x * scale,
            top: rect.y * scale,
            width: rect.width * scale,
            height: rect.height * scale,
          }}
        />
      ))}
    </div>
  )
})

async function fetchStaticPdfBytes(
  url: string,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number | null) => void,
): Promise<ArrayBuffer> {
  const res = await fetch(url, { signal })
  if (!res.ok) {
    throw new Error(`原版 PDF 加载失败 (HTTP ${res.status})`)
  }
  const totalHeader = res.headers?.get?.('content-length')
  const parsedTotal = totalHeader ? Number(totalHeader) : NaN
  const total = Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : null
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buffer = await res.arrayBuffer()
    onProgress(buffer.byteLength, total ?? buffer.byteLength)
    return buffer
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let loaded = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      loaded += value.byteLength
      onProgress(loaded, total)
    }
  }
  const merged = new Uint8Array(loaded)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged.buffer
}

export default function PdfViewer({
  runId,
  documentId,
  staticPdfUrl,
  staticSourceSha256,
  highlight,
  goToPage,
  onPageLocation,
  onPageLocationError,
  onDocumentLoaded,
  onPdfUnavailable,
  activeRegion,
  interactiveBoxes,
  onBoxHover,
  onBoxSelect,
  enableWordLookup = false,
  allowModelExplain = true,
}: {
  runId: string | null
  documentId: string
  staticPdfUrl?: string
  staticSourceSha256?: string
  highlight?: PdfHighlight | null
  goToPage?: { page: number; token: number } | null
  onPageLocation?: (value: PdfPageLocation | null) => void
  onPageLocationError?: (message: string | null) => void
  onDocumentLoaded?: (doc: PDFDocumentProxy | null) => void
  onPdfUnavailable?: () => void
  activeRegion?: PdfRegionHighlight | null
  interactiveBoxes?: { page: number; blocks: PdfInteractiveBlock[] } | null
  onBoxHover?: (index: number | null) => void
  onBoxSelect?: (index: number) => void
  enableWordLookup?: boolean
  allowModelExplain?: boolean
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const pageRefs = useRef<(HTMLDivElement | null)[]>([])
  const pendingGoToRef = useRef<{ page: number; token: number } | null>(null)
  const handledGoToTokenRef = useRef<number | null>(null)
  const texts = useRef(new Map<number, TextContent>())
  const [loaded, setLoaded] = useState<{
    runId: string | null
    documentId: string
    staticPdfUrl?: string
    attempt: number
    pdf: PDFDocumentProxy
  } | null>(null)
  const [sizes, setSizes] = useState<PageSize[]>([])
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState<number | 'fit'>('fit')
  const [width, setWidth] = useState(0)
  const [height, setHeight] = useState(0)
  const [marks, setMarks] = useState<Map<number, Rect[]> | null>(null)
  const [fallbackPage, setFallbackPage] = useState<number | null>(null)
  const centeredFallback = useRef<number | null>(null)
  const centeredMarks = useRef<Map<number, Rect[]> | null>(null)
  const [locateStatus, setLocateStatus] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [phase, setPhase] = useState<'download' | 'parse'>('download')
  const [download, setDownload] = useState({ loaded: 0, total: null as number | null })
  const doc =
    loaded?.runId === runId &&
    loaded.documentId === documentId &&
    loaded.staticPdfUrl === staticPdfUrl &&
    loaded.attempt === attempt
      ? loaded.pdf
      : null
  const [currentPage, setCurrentPage] = useState<number | null>(null)
  const locationCallback = useMemo(
    () =>
      onPageLocation
        ? (loc: PdfPageLocation | null) => {
            setCurrentPage(loc?.page ?? null)
            onPageLocation(loc)
          }
        : undefined,
    [onPageLocation],
  )
  usePdfPageLocation(
    doc,
    error,
    scroller,
    pageRefs,
    locationCallback,
    onPageLocationError,
    staticSourceSha256,
  )

  useEffect(() => {
    onDocumentLoaded?.(doc)
    return () => {
      if (doc) onDocumentLoaded?.(null)
    }
  }, [doc, onDocumentLoaded])

  useEffect(() => {
    const controller = new AbortController()
    let task: ReturnType<typeof getDocument> | null = null
    let parseTimer: ReturnType<typeof setTimeout> | undefined
    setLoaded(null)
    setSizes([])
    setError(null)
    setMarks(null)
    setLocateStatus('')
    setPhase('download')
    setDownload({ loaded: 0, total: null })
    pendingGoToRef.current = null
    handledGoToTokenRef.current = null
    texts.current = new Map()
    const onProgress = (loadedBytes: number, totalBytes: number | null) => {
      if (!controller.signal.aborted) setDownload({ loaded: loadedBytes, total: totalBytes })
    }
    const loadBytes = staticPdfUrl
      ? fetchStaticPdfBytes(staticPdfUrl, controller.signal, onProgress)
      : fetchReaderPdf(runId, documentId, controller.signal, onProgress)
    loadBytes
      .then((buffer) => {
        controller.signal.throwIfAborted()
        setPhase('parse')
        parseTimer = setTimeout(() => {
          setError('PDF 解析超时，原文已读取，请重新加载')
          controller.abort()
          void task?.destroy().catch(() => {})
        }, PDF_PARSE_TIMEOUT_MS)
        task = getDocument({
          // 6.x 已移除 eval 编译路径；不传 wasmUrl，CSP 也未放开 wasm，图像解码走 JS 回退
          data: new Uint8Array(buffer),
          cMapUrl: `${ASSET_BASE}cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${ASSET_BASE}standard_fonts/`,
          useWasm: false,
        })
        return task.promise
      })
      .then(async (pdf) => {
        // Show the first page immediately; remaining pages load in PdfPage
        // when approaching the viewport and then use their own dimensions.
        const viewport = (await pdf.getPage(1)).getViewport({ scale: 1 })
        const list = Array.from({ length: pdf.numPages }, () => ({
          width: viewport.width,
          height: viewport.height,
        }))
        if (controller.signal.aborted) return
        clearTimeout(parseTimer)
        setSizes(list)
        setLoaded({ runId, documentId, staticPdfUrl, attempt, pdf })
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        clearTimeout(parseTimer)
        if (
          !task && onPdfUnavailable && reason instanceof ApiError &&
          reason.status === 404 && reason.code === 'pdf_unavailable'
        ) {
          onPdfUnavailable()
          return
        }
        setError(reason instanceof Error ? reason.message : '原版 PDF 加载失败')
      })
    return () => {
      controller.abort()
      clearTimeout(parseTimer)
      void task?.promise.then((pdf) => clearPageBitmaps(pdf)).catch(() => {})
      void task?.destroy().catch(() => {})
    }
  }, [runId, documentId, staticPdfUrl, attempt, onPdfUnavailable])

  const flushPendingGoTo = useCallback((deferred: boolean): boolean => {
    const pending = pendingGoToRef.current
    if (!pending) return false
    const container = scroller.current
    if (!container) return false
    const containerRect = container.getBoundingClientRect()
    const visibleWidth = Math.max(container.clientWidth, containerRect.width || 0)
    const visibleHeight = Math.max(container.clientHeight, containerRect.height || 0)
    if (visibleWidth <= 0 || visibleHeight <= 0) return false
    const total = pageRefs.current.length
    if (total <= 0) return false
    const pageIndex = Math.max(0, Math.min(total - 1, pending.page - 1))
    const pageEl = pageRefs.current[pageIndex]
    if (!pageEl) return false
    const pageRect = pageEl.getBoundingClientRect()
    const pageTop = pageRect.top - containerRect.top + container.scrollTop
    const targetTop = Math.max(0, pageTop - 12)
    pendingGoToRef.current = null
    handledGoToTokenRef.current = pending.token
    container.scrollTo?.({
      top: targetTop,
      behavior:
        deferred || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth',
    })
    return true
  }, [])

  useEffect(() => {
    const element = scroller.current
    if (!element) return
    let timer: number | undefined
    // A hidden report/PDF tab or active split-pane drag must not reset fit zoom and rerender every page.
    const measure = () => {
      if (element.closest('[data-resizing]')) return
      if (element.clientWidth > 0) {
        const style = getComputedStyle(element)
        const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
        const nextWidth = Math.max(element.clientWidth - padding, 0)
        setWidth((prev) => (prev === 0 || Math.abs(prev - nextWidth) > 3 ? nextWidth : prev))
      }
      if (element.clientHeight > 0) setHeight(element.clientHeight)
    }
    const schedule = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(measure, 120)
    }
    const handleResize = () => {
      flushPendingGoTo(true)
      schedule()
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(handleResize)
    observer?.observe(element)

    const layoutHost = element.closest('.reader-layout')
    const mutationObserver =
      layoutHost && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            if (!layoutHost.hasAttribute('data-resizing')) {
              schedule()
            }
          })
        : null
    if (layoutHost && mutationObserver) {
      mutationObserver.observe(layoutHost, {
        attributes: true,
        attributeFilter: ['data-resizing'],
      })
    }

    return () => {
      observer?.disconnect()
      mutationObserver?.disconnect()
      window.clearTimeout(timer)
    }
  }, [flushPendingGoTo])

  const fitScale = sizes[0] && width ? Math.min(width / sizes[0].width, 2.5) : 1
  const scale = zoom === 'fit' ? fitScale : zoom

  const quote = highlight?.quote
  const preferredPage = highlight?.preferredPage
  const token = highlight?.token
  useEffect(() => {
    setMarks(null)
    setFallbackPage(null)
    centeredFallback.current = null
    setLocateStatus('')
    if (!doc || (!quote && !preferredPage)) return
    const controller = new AbortController()
    const { signal } = controller
    setLocateStatus('正在定位引文…')
    const timer = window.setTimeout(() => {
      setLocateStatus('引文定位超时，请重新点击定位')
      controller.abort()
    }, PDF_PARSE_TIMEOUT_MS)
    const textCache = texts.current
    void (async () => {
      const pages: string[][] = Array.from({ length: doc.numPages }, () => [])
      const measuredSizes: (PageSize | undefined)[] = Array.from(
        { length: doc.numPages },
        () => undefined,
      )
      const scannedTextPages = new Set<number>()

      const loadPage = async (number: number, withText: boolean) => {
        signal.throwIfAborted()
        const page = await doc.getPage(number)
        signal.throwIfAborted()
        if (!measuredSizes[number - 1]) {
          const viewport = page.getViewport({ scale: 1 })
          measuredSizes[number - 1] = { width: viewport.width, height: viewport.height }
        }
        if (withText && !scannedTextPages.has(number)) {
          if (!textCache.has(number)) {
            const content = await page.getTextContent()
            signal.throwIfAborted()
            textCache.set(number, content)
          }
          pages[number - 1] = textRuns(textCache.get(number)!.items).map((run) => run.str)
          scannedTextPages.add(number)
        }
      }

      const loadPagesInBatches = async (pageNumbers: number[], withText: boolean) => {
        for (let index = 0; index < pageNumbers.length; index += TEXT_SCAN_BATCH_SIZE) {
          signal.throwIfAborted()
          const batch = pageNumbers.slice(index, index + TEXT_SCAN_BATCH_SIZE)
          await Promise.all(batch.map((number) => loadPage(number, withText)))
        }
      }

      const ensureSizesThrough = async (maxPageNumber: number) => {
        const missingSizes: number[] = []
        const limit = Math.min(doc.numPages, Math.max(1, maxPageNumber))
        for (let number = 1; number <= limit; number += 1) {
          if (!measuredSizes[number - 1]) missingSizes.push(number)
        }
        if (missingSizes.length > 0) {
          await loadPagesInBatches(missingSizes, false)
        }
      }

      const preferredIndex =
        typeof preferredPage === 'number' &&
        Number.isInteger(preferredPage) &&
        preferredPage >= 1 &&
        preferredPage <= doc.numPages
          ? preferredPage - 1
          : null

      let match = null
      if (quote && preferredIndex !== null) {
        const windowCandidates = [preferredPage!, preferredPage! - 1, preferredPage! + 1].filter(
          (pageNumber, idx, arr) =>
            pageNumber >= 1 && pageNumber <= doc.numPages && arr.indexOf(pageNumber) === idx,
        )
        if (normalizeForMatch(quote).length <= 160) {
          await loadPage(preferredPage!, true)
          match = findQuote(pages, quote, preferredIndex)
        }
        if (!match) {
          const remainingWindow = windowCandidates.filter(
            (pageNumber) => !scannedTextPages.has(pageNumber),
          )
          if (remainingWindow.length > 0) {
            await loadPagesInBatches(remainingWindow, true)
          }
          match = findQuote(pages, quote, preferredIndex)
        }
      }

      if (!match && quote) {
        const remainingPages: number[] = []
        for (let number = 1; number <= doc.numPages; number += 1) {
          if (!scannedTextPages.has(number)) remainingPages.push(number)
        }
        await loadPagesInBatches(remainingPages, true)
        match = findQuote(pages, quote, preferredIndex)
      }

      if (match) {
        const maxMatchedPage = Math.max(...match.ranges.map((range) => range.page + 1))
        await ensureSizesThrough(maxMatchedPage)
      } else if (preferredIndex !== null) {
        await ensureSizesThrough(preferredIndex + 1)
      } else {
        await ensureSizesThrough(doc.numPages)
      }

      signal.throwIfAborted()
      // Offscreen pages initially use the first page's dimensions. Resolve all
      // preceding page sizes before measuring a distant quote's scroll offset.
      const defaultSize = measuredSizes[0] ?? { width: 600, height: 800 }
      setSizes((previous) =>
        Array.from(
          { length: doc.numPages },
          (_, index) => measuredSizes[index] ?? previous[index] ?? defaultSize,
        ),
      )
      if (!match) {
        if (preferredIndex !== null) {
          setFallbackPage(preferredIndex)
          setLocateStatus(`已跳转至引文所在第 ${preferredIndex + 1} 页`)
          return
        }
        setLocateStatus('未找到唯一的完整引文，无法准确定位')
        return
      }
      const located = new Map<number, Rect[]>()
      for (const pageIndex of new Set(match.ranges.map((range) => range.page))) {
        const pdfPage = await doc.getPage(pageIndex + 1)
        const rects = await quoteRects(
          pdfPage,
          textCache.get(pageIndex + 1)!,
          match.ranges.filter((range) => range.page === pageIndex),
          signal,
        )
        signal.throwIfAborted()
        located.set(pageIndex, rects)
      }
      setLocateStatus(
        `已定位完整引文 · 第 ${[...located.keys()].map((page) => page + 1).join('、')} 页`,
      )
      setMarks(located)
    })()
      .catch(() => {
        if (!signal.aborted) setLocateStatus('引文定位失败，请重新点击定位')
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [doc, quote, preferredPage, token])

  useLayoutEffect(() => {
    if (fallbackPage === null) return
    const page = pageRefs.current[fallbackPage]
    const container = scroller.current
    if (!page || !container) return
    const pageTop =
      page.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop
    container.scrollTo?.({
      top: Math.max(0, pageTop - 12),
      behavior:
        centeredFallback.current === fallbackPage ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth',
    })
    centeredFallback.current = fallbackPage
  }, [fallbackPage, scale, height, token])

  useLayoutEffect(() => {
    const first = marks?.entries().next().value
    if (!first) return
    const [pageIndex, rects] = first
    const page = pageRefs.current[pageIndex]
    const container = scroller.current
    if (!page || !container || !rects.length) return
    // React has now committed the measured page dimensions and highlights.
    // Center the beginning, not the midpoint of a long multi-column quote.
    const top = rects[0].y
    const bottom = top + rects[0].height
    const pageTop =
      page.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop
    container.scrollTo?.({
      top: Math.max(
        0,
        pageTop + ((top + bottom) / 2) * scale - container.clientHeight / 2,
      ),
      // Drawer transitions can change fit zoom over several frames. Correct
      // layout changes immediately instead of racing an earlier smooth scroll.
      behavior: centeredMarks.current === marks ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
    centeredMarks.current = marks
  }, [marks, scale, height])

  useLayoutEffect(() => {
    if (!goToPage) return
    if (handledGoToTokenRef.current !== goToPage.token) {
      pendingGoToRef.current = goToPage
    }
    flushPendingGoTo(false)
  }, [goToPage, sizes.length, width, height, flushPendingGoTo])

  const pinnedRegionToken = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    if (!activeRegion || activeRegion.mode !== 'pin') return
    if (activeRegion.token !== undefined && pinnedRegionToken.current === activeRegion.token) return
    const pageEl = pageRefs.current[activeRegion.page - 1]
    const container = scroller.current
    if (!pageEl || !container) return
    pinnedRegionToken.current = activeRegion.token
    const pageRect = pageEl.getBoundingClientRect()
    const containerRect = container.getBoundingClientRect()
    const pageTop = pageRect.top - containerRect.top + container.scrollTop
    const centerRatio = (activeRegion.box[1] + activeRegion.box[3]) / 2
    const targetTop = Math.max(0, pageTop + centerRatio * pageRect.height - container.clientHeight / 2)
    container.scrollTo?.({
      top: targetTop,
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }, [activeRegion])

  const pages = useMemo(() => sizes.map((size, index) => ({ size, number: index + 1 })), [sizes])
  const registerPageRef = useCallback((number: number, element: HTMLDivElement | null) => {
    pageRefs.current[number - 1] = element
  }, [])
  const zoomIn = () => setZoom(ZOOM_STEPS.find((step) => step > scale + 0.01) ?? scale)
  const zoomOut = () =>
    setZoom([...ZOOM_STEPS].reverse().find((step) => step < scale - 0.01) ?? scale)

  return (
    <div
      className="pdf-viewer"
      onKeyDown={(event) => {
        if (!doc || event.ctrlKey || event.metaKey || event.altKey) return
        const target = event.target
        if (target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
        if (event.key === '+' || event.key === '=') {
          event.preventDefault()
          zoomIn()
        } else if (event.key === '-') {
          event.preventDefault()
          zoomOut()
        } else if (event.key === '0') {
          event.preventDefault()
          setZoom('fit')
        }
      }}
    >
      <div className="pdf-toolbar" role="toolbar" aria-label="原文工具栏">
        <span className="pdf-toolbar-count">{doc ? `共 ${doc.numPages} 页` : '原版 PDF'}</span>
        {locateStatus && (
          <span className="pdf-toolbar-note" role="status">
            {locateStatus}
          </span>
        )}
        <div className="pdf-toolbar-zoom">
          <button
            type="button"
            className="btn btn-ghost btn-sm icon-button"
            onClick={zoomOut}
            aria-label="缩小"
            title="缩小"
            disabled={!doc || !ZOOM_STEPS.some(step => step < scale - 0.01)}
          >
            <AppIcon name="zoom-out" size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setZoom('fit')}
            title="适应宽度"
            disabled={!doc}
          >
            {zoom === 'fit' ? '适应宽度' : `${Math.round(scale * 100)}%`}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm icon-button"
            onClick={zoomIn}
            aria-label="放大"
            title="放大"
            disabled={!doc || !ZOOM_STEPS.some(step => step > scale + 0.01)}
          >
            <AppIcon name="zoom-in" size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
      {doc && enableWordLookup && (
        <PdfWordLookup
          scroller={scroller}
          allowModelExplain={allowModelExplain}
          currentPage={currentPage}
          scale={scale}
        />
      )}
      <div
        ref={scroller}
        className="pdf-scroller"
        tabIndex={0}
        role="region"
        aria-label="PDF 页面内容"
      >
        {error ? (
          <div className="alert error" role="alert">
            <AppIcon name="circle-x" size={14} aria-hidden="true" />
            {error}
            <button type="button" className="btn btn-secondary" onClick={() => setAttempt((value) => value + 1)}>
              重新加载
            </button>
          </div>
        ) : !doc ? (
          <p className="pdf-loading" role="status">
            <AppIcon name="loader" size={15} className="spin" aria-hidden="true" />
            {phase === 'parse' ? '正在解析原版 PDF…' : '正在读取原文…'}
            {phase === 'download' && download.loaded > 0 && (
              <span>
                {(download.loaded / 1048576).toFixed(1)} MB
                {download.total ? ` / ${(download.total / 1048576).toFixed(1)} MB` : ''}
              </span>
            )}
          </p>
        ) : (
          pages.map(({ size, number }) => (
            <PdfPage
              key={number}
              doc={doc}
              number={number}
              size={size}
              scale={scale}
              rects={marks?.get(number - 1) ?? EMPTY_RECTS}
              highlightToken={token}
              selectable={enableWordLookup}
              syncRegion={activeRegion?.page === number ? activeRegion : null}
              interactiveBlocks={interactiveBoxes?.page === number ? interactiveBoxes.blocks : null}
              onBoxHover={onBoxHover}
              onBoxSelect={onBoxSelect}
              registerPageRef={registerPageRef}
            />
          ))
        )}
      </div>
    </div>
  )
}
