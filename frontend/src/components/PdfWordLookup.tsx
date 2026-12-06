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

function computeAnchorPlacement(range: Range, scrollerEl: HTMLDivElement | null): AnchorPlacement | null {
  if (!scrollerEl || typeof range.getBoundingClientRect !== 'function') return null
  const host = scrollerEl.closest<HTMLElement>('.pdf-viewer') ?? scrollerEl
  const hostRect = host.getBoundingClientRect()
  const selRect = range.getBoundingClientRect()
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
}: {
  scroller: RefObject<HTMLDivElement>
  allowModelExplain?: boolean
  currentPage?: number | null
}) {
  const cardRef = useRef<HTMLElement>(null)
  const [selection, setSelection] = useState<SelectedText | null>(null)
  const [pinned, setPinned] = useState(false)
  const pinnedRef = useRef(false)
  pinnedRef.current = pinned
  const selectionRef = useRef<SelectedText | null>(null)
  selectionRef.current = selection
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

  const dismissLookup = useCallback(() => {
    abortExplain()
    setPinned(false)
    setSelection(null)
  }, [abortExplain])

  useEffect(() => () => abortExplain(), [abortExplain])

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
      }
    }

    document.addEventListener('selectionchange', changed)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDownOutside)
    scrollerEl?.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      document.removeEventListener('selectionchange', changed)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDownOutside)
      scrollerEl?.removeEventListener('scroll', onScroll)
    }
  }, [scroller, abortExplain, dismissLookup])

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
