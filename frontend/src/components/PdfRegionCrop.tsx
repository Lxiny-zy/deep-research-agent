import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { getPageBitmap } from '../lib/pdfPageBitmap'
import { AppIcon } from './AppIcon'

export interface PdfRegionCropProps {
  doc: PDFDocumentProxy | null
  page: number
  box: [number, number, number, number]
  kind: 'formula' | 'figure' | 'table'
  fallbackText?: string
  /** Optional scale boost for modal inspection. */
  zoom?: number
  onInspect?: () => void
}

const CROP_RESIZE_DEBOUNCE_MS = 150

export default function PdfRegionCrop({
  doc,
  page,
  box,
  kind,
  fallbackText,
  zoom = 1,
  onInspect,
}: PdfRegionCropProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  const [containerWidth, setContainerWidth] = useState(0)
  const [rendered, setRendered] = useState(false)
  const [failed, setFailed] = useState(false)
  const [displaySize, setDisplaySize] = useState<{ width: number; height: number } | null>(null)
  const [x0, y0, x1, y1] = box

  useEffect(() => {
    const element = hostRef.current
    if (!element) return
    let resizeTimer: number | undefined
    const measure = () => {
      if (element.closest('[data-resizing]')) return
      const next = Math.max(0, Math.floor(element.clientWidth))
      setContainerWidth((prev) => (prev === 0 || Math.abs(prev - next) > 4 ? next : prev))
    }
    const scheduleMeasure = () => {
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(measure, CROP_RESIZE_DEBOUNCE_MS)
    }
    measure()
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scheduleMeasure)
    resizeObserver?.observe(element)

    const layoutHost = element.closest('.reader-layout')
    const mutationObserver =
      layoutHost && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            if (!layoutHost.hasAttribute('data-resizing')) {
              scheduleMeasure()
            }
          })
        : null
    if (layoutHost && mutationObserver) {
      mutationObserver.observe(layoutHost, {
        attributes: true,
        attributeFilter: ['data-resizing'],
      })
    }

    let intersectionObserver: IntersectionObserver | null = null
    if (typeof IntersectionObserver !== 'undefined') {
      intersectionObserver = new IntersectionObserver(
        (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
        { root: element.closest('.bilingual-scroll'), rootMargin: '420px 0px' },
      )
      intersectionObserver.observe(element)
    }
    return () => {
      window.clearTimeout(resizeTimer)
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
      intersectionObserver?.disconnect()
    }
  }, [])

  useEffect(() => {
    const target = canvasRef.current
    if (!doc || !target || !visible) {
      if (target && !visible) {
        target.width = 0
        target.height = 0
      }
      return
    }
    let cancelled = false
    setFailed(false)

    // Uniform page-level raster scale shared across all formulas, figures, and tables on the same page.
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 2)
    const sharedPageScale = Math.min(4, (zoom > 1 ? 2.4 : 1.5) * dpr)

    void getPageBitmap(doc, page, sharedPageScale)
      .then((entry) => {
        if (cancelled) return
        const sx = Math.max(0, Math.floor(x0 * entry.width))
        const sy = Math.max(0, Math.floor(y0 * entry.height))
        const sw = Math.max(1, Math.min(entry.width - sx, Math.ceil((x1 - x0) * entry.width)))
        const sh = Math.max(1, Math.min(entry.height - sy, Math.ceil((y1 - y0) * entry.height)))

        const rawW = Math.max(12, (x1 - x0) * entry.baseWidth)
        const rawH = Math.max(10, (y1 - y0) * entry.baseHeight)
        const maxW = containerWidth > 40 ? containerWidth : zoom > 1 ? 820 : 460
        // Formulas from two-column papers benefit from slight magnification for legibility;
        // figures and tables fit comfortably to the column width without blurring rasters.
        const maxNativeScale = (kind === 'formula' ? 1.45 : 1.18) * zoom
        const cssScale = Math.min(maxW / rawW, maxNativeScale)
        const cropW = Math.max(12, Math.round(rawW * cssScale))
        const cropH = Math.max(10, Math.round(rawH * cssScale))

        target.width = sw
        target.height = sh
        const display = target.getContext('2d')
        if (!display) throw new Error('无法绘制裁图画布')
        display.fillStyle = '#ffffff'
        display.fillRect(0, 0, sw, sh)
        display.drawImage(entry.canvas, sx, sy, sw, sh, 0, 0, sw, sh)
        setDisplaySize({ width: cropW, height: cropH })
        setRendered(true)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })

    return () => {
      cancelled = true
    }
  }, [doc, page, x0, y0, x1, y1, kind, zoom, visible, containerWidth])

  const kindLabel = kind === 'formula' ? '公式原貌' : kind === 'table' ? '原版表格' : '原版图表'

  return (
    <div ref={hostRef} className={`pdf-crop-frame is-${kind}`}>
      {doc && !failed ? (
        <div className="pdf-crop-stage">
          <canvas
            ref={canvasRef}
            className={`pdf-crop-canvas ${rendered ? 'is-ready' : ''}`}
            style={
              displaySize
                ? { width: `${displaySize.width}px`, maxWidth: '100%', height: 'auto' }
                : undefined
            }
            role="img"
            aria-label={`第 ${page} 页${kindLabel}`}
          />
          {!rendered && (
            <span className="pdf-crop-placeholder" role="status">
              <AppIcon name="loader" size={13} className="spin" aria-hidden="true" />
              正在裁取原页{kindLabel}…
            </span>
          )}
          {onInspect && rendered && (
            <button
              type="button"
              className="btn btn-ghost btn-xs icon-button pdf-crop-zoom"
              onClick={(event) => {
                event.stopPropagation()
                onInspect()
              }}
              aria-label={`放大查看${kindLabel}`}
              title="放大查看"
            >
              <AppIcon name="zoom-in" size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <div className="pdf-crop-fallback">
          {fallbackText ? (
            <pre className="pdf-crop-fallback-text">{fallbackText}</pre>
          ) : (
            <span className="hint">原版{kindLabel}（加载 PDF 后自动高清嵌入）</span>
          )}
        </div>
      )}
    </div>
  )
}
