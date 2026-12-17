import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'

export interface PdfPageLocation {
  /** Physical PDF page, 1-based (not a printed page label). */
  page: number
  total: number
  sourceSha256: string
}

const digests = new WeakMap<PDFDocumentProxy, Promise<string>>()

function sourceDigest(pdf: PDFDocumentProxy, subtle: SubtleCrypto): Promise<string> {
  const cached = digests.get(pdf)
  if (cached) return cached
  const pending = (async () => {
    // PDF.js owns the transferred input buffer. Read its original bytes rather
    // than refetching the URL or hashing extracted text / PDF metadata.
    const bytes = await pdf.getData()
    const input =
      bytes.buffer instanceof ArrayBuffer
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : Uint8Array.from(bytes)
    const hash = await subtle.digest('SHA-256', input)
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
  })()
  digests.set(pdf, pending)
  void pending.catch(() => digests.delete(pdf))
  return pending
}

/** Find the page at the viewport centre (nearest page in a gap), without
 * walking long papers on scroll. A collapsed original has no new position. */
function pageInView(scroller: HTMLElement, pages: (HTMLElement | null)[], total: number) {
  const box = scroller.getBoundingClientRect()
  if (!box.width || !box.height || !total || !pages[total - 1]) return null
  if (scroller.scrollTop <= 0) return 1
  if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) return total
  const middle = box.top + box.height / 2
  let low = 0
  let high = total - 1
  while (low < high) {
    const index = Math.floor((low + high) / 2)
    const rect = pages[index]?.getBoundingClientRect()
    if (!rect) return null
    if (rect.bottom < middle) low = index + 1
    else high = index
  }
  const top = pages[low]?.getBoundingClientRect().top
  if (low && top !== undefined && middle < top) {
    const previousEnd = pages[low - 1]?.getBoundingClientRect().bottom
    if (previousEnd !== undefined && middle - previousEnd <= top - middle) return low
  }
  return low + 1
}

export function usePdfPageLocation(
  pdf: PDFDocumentProxy | null,
  loadError: string | null,
  container: RefObject<HTMLDivElement>,
  pageRefs: RefObject<(HTMLDivElement | null)[]>,
  onLocation?: (value: PdfPageLocation | null) => void,
  onError?: (message: string | null) => void,
  fallbackSha256?: string,
) {
  const enabled = Boolean(onLocation)
  const callbacks = useRef({ onLocation, onError })
  useLayoutEffect(() => {
    callbacks.current = { onLocation, onError }
  }, [onLocation, onError])

  useLayoutEffect(() => {
    if (!enabled) return
    callbacks.current.onLocation?.(null)
    callbacks.current.onError?.(loadError)
    const scroller = container.current
    const pages = pageRefs.current
    if (!pdf || loadError || !scroller || !pages) return
    const subtle = globalThis.crypto?.subtle
    if (!subtle && !fallbackSha256) {
      callbacks.current.onError?.(
        '当前浏览器无法核对原版 PDF，请使用 HTTPS 或 localhost 打开后再进行页范围问答。',
      )
      return
    }

    let active = true
    let hash: string | undefined = subtle ? undefined : fallbackSha256
    let current: number | null = null
    let reported: number | null = null
    let frame: number | undefined
    const measure = () => {
      frame = undefined
      if (!active) return
      current = pageInView(scroller, pages, pdf.numPages) ?? current
      if (current !== null && current !== reported && hash) {
        reported = current
        callbacks.current.onLocation?.({ page: current, total: pdf.numPages, sourceSha256: hash })
      }
    }
    const schedule = () => {
      if (frame === undefined && active) frame = window.requestAnimationFrame(measure)
    }
    // Capture the visible page even while its digest is pending; on narrow
    // screens the user may then ask about the exact visible page.
    measure()
    scroller.addEventListener('scroll', schedule, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    observer?.observe(scroller)
    // Real page dimensions can arrive lazily, shifting all following pages.
    if (observer) for (const page of pages) if (page) observer.observe(page)
    if (subtle) {
      void sourceDigest(pdf, subtle).then(
        (result) => {
          if (!active) return
          hash = result
          // No second animation frame needed to publish a ready digest.
          if (frame !== undefined) window.cancelAnimationFrame(frame)
          measure()
        },
        () => {
          if (active) callbacks.current.onError?.('无法核对原版 PDF，可切换到精读报告再返回原文，重新校验。')
        },
      )
    }
    return () => {
      active = false
      if (frame !== undefined) window.cancelAnimationFrame(frame)
      observer?.disconnect()
      scroller.removeEventListener('scroll', schedule)
    }
  }, [enabled, pdf, loadError, container, pageRefs, fallbackSha256])
}
