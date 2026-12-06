import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { explainReaderTerm } from '../api/client'
import { lookupReaderEntry, selectedTerm, type ReaderWordEntry } from '../lib/readerWordLookup'
import type { ReaderTermExplanation } from '../types'
import { AppIcon } from './AppIcon'

interface SelectedText {
  term: string
  context: string
  id: string
  anchor: AnchorPlacement | null
}

interface AnchorPlacement {
  left: number
  top?: number
  bottom?: number
  width: number
  placement: 'below' | 'above'
}

interface RectLike {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

interface NormalizedPageAnchor {
  pageEl: HTMLElement
  nx0: number
  ny0: number
  nx1: number
  ny1: number
}

function computeAnchorPlacementFromRect(
  selRect: RectLike,
  scrollerEl: HTMLDivElement | null,
): AnchorPlacement | null {
  if (!scrollerEl) return null
  const host = scrollerEl.closest<HTMLElement>('.pdf-viewer') ?? scrollerEl
  const hostRect = host.getBoundingClientRect()
  if (
    hostRect.width <= 0 ||
    hostRect.height <= 0 ||
    (selRect.width <= 0 && selRect.height <= 0)
  ) {
    return null
  }

  const cardWidth = Math.min(336, Math.max(220, hostRect.width - 24))
  const rawLeft = selRect.left - hostRect.left + selRect.width / 2 - cardWidth / 2
  const left = Math.round(Math.max(12, Math.min(rawLeft, hostRect.width - cardWidth - 12)))

  const spaceBelow = hostRect.bottom - selRect.bottom
  const spaceAbove = selRect.top - hostRect.top
  const placeAbove = spaceBelow < 152 && spaceAbove > spaceBelow

  if (placeAbove) {
    const bottom = Math.round(
      Math.max(12, Math.min(hostRect.height - 48, hostRect.bottom - selRect.top + 8)),
    )
    return { left, bottom, width: cardWidth, placement: 'above' }
  }

  const top = Math.round(
    Math.max(44, Math.min(hostRect.height - 72, selRect.bottom - hostRect.top + 8)),
  )
  return { left, top, width: cardWidth, placement: 'below' }
}

function computeAnchorPlacement(range: Range, scrollerEl: HTMLDivElement | null): AnchorPlacement | null {
  if (!scrollerEl || typeof range.getBoundingClientRect !== 'function') return null
  return computeAnchorPlacementFromRect(range.getBoundingClientRect(), scrollerEl)
}

function captureNormalizedPageAnchor(range: Range, layer: Element): NormalizedPageAnchor | null {
  const pageEl = layer.closest<HTMLElement>('.pdf-page')
  if (!pageEl || typeof range.getBoundingClientRect !== 'function') return null
  const pageRect = pageEl.getBoundingClientRect()
  const selRect = range.getBoundingClientRect()
  if (
    pageRect.width <= 0 ||
    pageRect.height <= 0 ||
    (selRect.width <= 0 && selRect.height <= 0)
  ) {
    return null
  }
  return {
    pageEl,
    nx0: (selRect.left - pageRect.left) / pageRect.width,
    ny0: (selRect.top - pageRect.top) / pageRect.height,
    nx1: (selRect.right - pageRect.left) / pageRect.width,
    ny1: (selRect.bottom - pageRect.top) / pageRect.height,
  }
}

function rectFromNormalizedPageAnchor(anchor: NormalizedPageAnchor): RectLike | null {
  if (!anchor.pageEl.isConnected) return null
  const pageRect = anchor.pageEl.getBoundingClientRect()
  if (pageRect.width <= 0 || pageRect.height <= 0) return null
  const left = pageRect.left + anchor.nx0 * pageRect.width
  const top = pageRect.top + anchor.ny0 * pageRect.height
  const right = pageRect.left + anchor.nx1 * pageRect.width
  const bottom = pageRect.top + anchor.ny1 * pageRect.height
  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  }
}

function cloneMeasurableRange(range: Range): Range {
  const cloned = range.cloneRange()
  if (typeof cloned.getBoundingClientRect === 'function') {
    const rect = cloned.getBoundingClientRect()
    if (rect.width > 0 || rect.height > 0) return cloned
  }
  return range
}

function sameAnchor(a: AnchorPlacement | null, b: AnchorPlacement | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.left === b.left &&
    a.top === b.top &&
    a.bottom === b.bottom &&
    a.width === b.width &&
    a.placement === b.placement
  )
}

function contextForSelection(selection: Selection, layer: Element): string {
  const text = layer.textContent ?? ''
  if (!text) return selection.toString().trim().slice(0, 1600)

  const range = selection.getRangeAt(0)
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
  let offset = 0
  let start: number | null = null
  let end: number | null = null
  while (walker.nextNode()) {
    const node = walker.currentNode
    const length = node.textContent?.length ?? 0
    if (node === range.startContainer) start = offset + range.startOffset
    if (node === range.endContainer) end = offset + range.endOffset
    offset += length
  }

  const selected = selection.toString().trim()
  if (start === null || end === null) {
    const found = text.toLowerCase().indexOf(selected.toLowerCase())
    start = found < 0 ? 0 : found
    end = start + selected.length
  }

  const left = text.slice(0, start)
  const right = text.slice(end)
  const leftStops = [...left.matchAll(/[.!?。！？](?:[”’'"\])]*)\s+/g)]
  const rightStop = /[.!?。！？](?:[”’'"\])]*)(?:\s|$)/.exec(right)
  let from = leftStops.length
    ? (leftStops.at(-1)?.index ?? 0) + (leftStops.at(-1)?.[0].length ?? 0)
    : Math.max(0, start - 500)
  let to = rightStop ? end + rightStop.index + rightStop[0].length : Math.min(text.length, end + 500)
  if (to - from > 1600) {
    from = Math.max(from, start - 700)
    to = Math.min(to, end + 700)
  }
  return text.slice(from, to).replace(/\s+/g, ' ').trim().slice(0, 1600) || selected.slice(0, 1600)
}

export default function PdfWordLookup({
  scroller,
  allowModelExplain = true,
  currentPage = null,
  scale,
}: {
  scroller: RefObject<HTMLDivElement>
  allowModelExplain?: boolean
  currentPage?: number | null
  scale?: number
}) {
  const cardRef = useRef<HTMLElement>(null)
  const [selection, setSelection] = useState<SelectedText | null>(null)
  const [pinned, setPinned] = useState(false)
  const pinnedRef = useRef(false)
  pinnedRef.current = pinned
  const selectionRef = useRef<SelectedText | null>(null)
  selectionRef.current = selection
  const savedRangeRef = useRef<Range | null>(null)
  const normalizedAnchorRef = useRef<NormalizedPageAnchor | null>(null)
  const reanchorRafRef = useRef<number | null>(null)
  const initialScrollTopRef = useRef(0)
  const explainAbortRef = useRef<AbortController | null>(null)
  const explainSeqRef = useRef(0)
  const [result, setResult] = useState<{
    word: string
    entry: ReaderWordEntry | null
    failed?: boolean
  } | null>(null)
  const [explanation, setExplanation] = useState<{
    id: string
    data?: ReaderTermExplanation
    error?: string
    pending?: boolean
  } | null>(null)

  const abortExplain = useCallback(() => {
    explainAbortRef.current?.abort()
    explainAbortRef.current = null
  }, [])

  const cancelPendingReanchor = useCallback(() => {
    if (reanchorRafRef.current !== null) {
      window.cancelAnimationFrame(reanchorRafRef.current)
      reanchorRafRef.current = null
    }
  }, [])

  const dismissLookup = useCallback(() => {
    cancelPendingReanchor()
    abortExplain()
    savedRangeRef.current = null
    normalizedAnchorRef.current = null
    setPinned(false)
    setSelection(null)
  }, [abortExplain, cancelPendingReanchor])

  const scheduleReanchor = useCallback(() => {
    if (!selectionRef.current) return
    if (reanchorRafRef.current !== null) return
    reanchorRafRef.current = window.requestAnimationFrame(() => {
      reanchorRafRef.current = null
      const active = selectionRef.current
      const scrollerEl = scroller.current
      if (!active || !scrollerEl) return

      let nextAnchor: AnchorPlacement | null = null
      const domSel = window.getSelection()
      if (domSel && !domSel.isCollapsed && domSel.rangeCount > 0) {
        const anchorEl =
          domSel.anchorNode instanceof Element
            ? domSel.anchorNode
            : domSel.anchorNode?.parentElement
        const layer = anchorEl?.closest('.pdf-selectable-text')
        if (layer && scrollerEl.contains(layer)) {
          const liveRange = domSel.getRangeAt(0)
          nextAnchor = computeAnchorPlacement(liveRange, scrollerEl)
          if (nextAnchor) {
            savedRangeRef.current = cloneMeasurableRange(liveRange)
            const norm = captureNormalizedPageAnchor(liveRange, layer)
            if (norm) normalizedAnchorRef.current = norm
          }
        }
      }

      if (!nextAnchor && savedRangeRef.current && !savedRangeRef.current.collapsed) {
        const node = savedRangeRef.current.startContainer
        const anchorEl = node instanceof Element ? node : node.parentElement
        const layer = anchorEl?.closest('.pdf-selectable-text')
        if (layer && node.isConnected && scrollerEl.contains(layer)) {
          nextAnchor = computeAnchorPlacement(savedRangeRef.current, scrollerEl)
        }
      }

      if (!nextAnchor && normalizedAnchorRef.current) {
        const rect = rectFromNormalizedPageAnchor(normalizedAnchorRef.current)
        if (rect) {
          nextAnchor = computeAnchorPlacementFromRect(rect, scrollerEl)
        }
      }

      if (!nextAnchor) return
      setSelection((prev) => {
        if (!prev || prev.id !== active.id || sameAnchor(prev.anchor, nextAnchor)) return prev
        return { ...prev, anchor: nextAnchor }
      })
    })
  }, [scroller])

  useEffect(
    () => () => {
      cancelPendingReanchor()
      abortExplain()
    },
    [abortExplain, cancelPendingReanchor],
  )

  // Re-anchor card when PDF zoom scale changes.
  const prevScaleRef = useRef<number | undefined>(scale)
  useEffect(() => {
    if (prevScaleRef.current !== undefined && scale !== undefined && prevScaleRef.current !== scale) {
      scheduleReanchor()
    }
    prevScaleRef.current = scale
  }, [scale, scheduleReanchor])

  // Auto-dismiss when turning to a different PDF page.
  const prevPageRef = useRef<number | null>(currentPage)
  useEffect(() => {
    if (prevPageRef.current !== null && currentPage !== null && prevPageRef.current !== currentPage) {
      if (selectionRef.current) {
        dismissLookup()
      }
    }
    prevPageRef.current = currentPage
  }, [currentPage, dismissLookup])

  useEffect(() => {
    function changed() {
      const selected = window.getSelection()
      const anchorEl =
        selected?.anchorNode instanceof Element
          ? selected.anchorNode
          : selected?.anchorNode?.parentElement
      const layer = anchorEl?.closest('.pdf-selectable-text')
      if (
        !layer ||
        !selected ||
        selected.isCollapsed ||
        selected.rangeCount === 0 ||
        !scroller.current?.contains(layer) ||
        !layer.contains(selected.focusNode)
      ) {
        if (!pinnedRef.current) {
          abortExplain()
          setSelection(null)
        }
        return
      }
      const term = selectedTerm(selected.toString())
      if (!term) {
        if (!pinnedRef.current) {
          abortExplain()
          setSelection(null)
        }
        return
      }
      const range = selected.getRangeAt(0)
      savedRangeRef.current = cloneMeasurableRange(range)
      normalizedAnchorRef.current = captureNormalizedPageAnchor(range, layer)
      const context = contextForSelection(selected, layer)
      const anchor = computeAnchorPlacement(range, scroller.current)
      const id = `${term}\0${context}`
      if (selectionRef.current?.id !== id) {
        abortExplain()
        setPinned(false)
        initialScrollTopRef.current = scroller.current?.scrollTop ?? 0
        setSelection({ term, context, id, anchor })
      } else if (anchor) {
        setSelection((prev) => (prev ? { ...prev, anchor } : prev))
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && selectionRef.current) {
        event.stopPropagation()
        dismissLookup()
      }
    }

    const onPointerDownOutside = (event: PointerEvent | MouseEvent) => {
      if (!selectionRef.current) return
      const target = event.target as Node | null
      if (target && cardRef.current?.contains(target)) return
      if (pinnedRef.current) {
        dismissLookup()
      }
    }

    const scrollerEl = scroller.current
    const onScroll = () => {
      if (!selectionRef.current || !scrollerEl) return
      if (Math.abs(scrollerEl.scrollTop - initialScrollTopRef.current) > 120) {
        dismissLookup()
      } else {
        scheduleReanchor()
      }
    }

    const host = scrollerEl?.closest<HTMLElement>('.pdf-viewer') ?? scrollerEl
    const resizeObserver =
      host && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (selectionRef.current) scheduleReanchor()
          })
        : null
    if (host && resizeObserver) resizeObserver.observe(host)

    document.addEventListener('selectionchange', changed)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDownOutside)
    scrollerEl?.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      resizeObserver?.disconnect()
      document.removeEventListener('selectionchange', changed)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDownOutside)
      scrollerEl?.removeEventListener('scroll', onScroll)
    }
  }, [scroller, abortExplain, dismissLookup, scheduleReanchor])

  const selectedWord = selection?.term
  useEffect(() => {
    if (!selectedWord) return
    let live = true
    void lookupReaderEntry(selectedWord).then(
      (entry) => {
        if (live) setResult({ word: selectedWord, entry })
      },
      () => {
        if (live) setResult({ word: selectedWord, entry: null, failed: true })
      },
    )
    return () => {
      live = false
    }
  }, [selectedWord])

  async function explain() {
    if (!selection || !allowModelExplain) return
    const current = selection
    abortExplain()
    const controller = new AbortController()
    explainAbortRef.current = controller
    const seq = ++explainSeqRef.current
    setPinned(true)
    setExplanation({ id: current.id, pending: true })
    try {
      const data = await explainReaderTerm(
        { term: current.term, context: current.context },
        controller.signal,
      )
      if (controller.signal.aborted || explainSeqRef.current !== seq) return
      setExplanation({ id: current.id, data })
    } catch (error) {
      if (controller.signal.aborted || explainSeqRef.current !== seq) return
      if (error instanceof DOMException && error.name === 'AbortError') return
      setExplanation({
        id: current.id,
        error: error instanceof Error ? error.message : '翻译请求失败，请稍后重试。',
      })
    } finally {
      if (explainAbortRef.current === controller) explainAbortRef.current = null
    }
  }

  if (!selection) return null
  const current = result?.word === selection.term ? result : null
  const headword =
    current?.entry && current.entry.headword.toLowerCase() !== selection.term.toLowerCase()
      ? current.entry.headword
      : null
  const translated = explanation?.id === selection.id ? explanation : null

  const anchorStyle: CSSProperties | undefined = selection.anchor
    ? {
        left: selection.anchor.left,
        right: 'auto',
        width: selection.anchor.width,
        ...(selection.anchor.top !== undefined
          ? { top: selection.anchor.top, bottom: 'auto' }
          : { top: 'auto', bottom: selection.anchor.bottom }),
      }
    : undefined

  return (
    <aside
      ref={cardRef}
      className={`pdf-word-lookup${selection.anchor ? ` is-anchored is-${selection.anchor.placement}` : ''}`}
      style={anchorStyle}
      aria-label="本地查词"
      role="status"
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => event.preventDefault()}
    >
      <div className="pdf-word-lookup-head">
        <div className="pdf-word-lookup-entry">
          <strong className="pdf-word-lookup-term" lang="en">
            {selection.term}
          </strong>
          {headword && (
            <span className="pdf-word-lookup-lemma" lang="en">
              （{headword}）
            </span>
          )}{' '}
          <span className="pdf-word-lookup-def">
            {!current
              ? '正在本地查词…'
              : current.failed
                ? '本地词表暂不可用。'
                : current.entry
                  ? current.entry.text
                  : '本地词表未收录。'}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-xs icon-button"
          aria-label="关闭查词提示"
          title="关闭（Esc）"
          onClick={dismissLookup}
        >
          <AppIcon name="x" size={13} aria-hidden="true" />
        </button>
      </div>
      {current && allowModelExplain && (
        <div className="pdf-word-lookup-actions">
          <button
            className="btn btn-secondary btn-xs"
            type="button"
            onClick={() => void explain()}
            disabled={translated?.pending}
            aria-busy={translated?.pending}
          >
            {translated?.pending
              ? '正在按上下文翻译…'
              : current.entry
                ? '按语境译本句'
                : '用翻译模型解释本句'}
          </button>
          {translated?.error && <span className="error-text">{translated.error}</span>}
          {translated?.data && (
            <div className="pdf-word-lookup-context">
              <strong>
                {translated.data.pos} · {translated.data.gloss}
              </strong>
              <span lang="zh">{translated.data.sentence}</span>
            </div>
          )}
        </div>
      )}
    </aside>
  )
}
