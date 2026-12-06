import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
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

const MAX_BITMAP_PIXELS = 2_600_000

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
    const measure = () => {
      const next = Math.max(0, Math.floor(element.clientWidth))
      setContainerWidth((prev) => (prev === 0 || Math.abs(prev - next) > 4 ? next : prev))
    }
    measure()
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    resizeObserver?.observe(element)
    let intersectionObserver: IntersectionObserver | null = null
    if (typeof IntersectionObserver !== 'undefined') {
      intersectionObserver = new IntersectionObserver(
        (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
        { rootMargin: '420px 0px' },
      )
      intersectionObserver.observe(element)
    }
    return () => {
      resizeObserver?.disconnect()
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
    let task: { cancel: () => void; promise: Promise<void> } | null = null
    setFailed(false)

    void doc
      .getPage(page)
      .then(async (pdfPage: PDFPageProxy) => {
        if (cancelled) return
        const base = pdfPage.getViewport({ scale: 1 })
        const rawW = Math.max(12, (x1 - x0) * base.width)
        const maxW = containerWidth > 40 ? containerWidth : zoom > 1 ? 820 : 460
        // Formulas from two-column papers benefit from slight magnification for legibility;
        // figures and tables fit comfortably to the column width without blurring rasters.
        const maxNativeScale = (kind === 'formula' ? 1.45 : 1.18) * zoom
        const cssScale = Math.min(maxW / rawW, maxNativeScale)
        const viewport = pdfPage.getViewport({ scale: cssScale })
        const cropX = x0 * viewport.width
        const cropY = y0 * viewport.height
        const cropW = Math.max(12, (x1 - x0) * viewport.width)
        const cropH = Math.max(10, (y1 - y0) * viewport.height)

        const dpr = Math.min(
          Math.max(window.devicePixelRatio || 1, 1.5),
          2.5,
          Math.sqrt(MAX_BITMAP_PIXELS / Math.max(1, cropW * cropH)),
        )
        const bitmap = document.createElement('canvas')
        bitmap.width = Math.max(1, Math.round(cropW * dpr))
        bitmap.height = Math.max(1, Math.round(cropH * dpr))
        const ctx = bitmap.getContext('2d')
        if (!ctx) throw new Error('无法创建裁图画布')
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, bitmap.width, bitmap.height)

        const rendering = pdfPage.render({
          canvas: bitmap,
          canvasContext: ctx,
          viewport,
          transform: [dpr, 0, 0, dpr, -cropX * dpr, -cropY * dpr],
        })
        task = rendering
        try {
          await rendering.promise
          if (cancelled) return
          target.width = bitmap.width
          target.height = bitmap.height
          const display = target.getContext('2d')
          if (!display) throw new Error('无法绘制裁图画布')
          display.drawImage(bitmap, 0, 0)
          setDisplaySize({ width: Math.round(cropW), height: Math.round(cropH) })
          setRendered(true)
        } finally {
          bitmap.width = 0
          bitmap.height = 0
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })

    return () => {
      cancelled = true
      task?.cancel()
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
              className="pdf-crop-zoom-btn"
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
