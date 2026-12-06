import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { ApiError, translateReaderPage } from '../api/client'
import { useFocusTrap } from '../hooks/useFocusTrap'
import {
  useReaderOptics,
  type ReaderDensity,
  type ReaderOpticsState,
  type ReaderPaperTheme,
} from '../hooks/useReaderOptics'
import { useWholePaperTranslation } from '../hooks/useWholePaperTranslation'
import {
  countDocumentTranslations,
  getAutoFollow,
  getCacheSnapshotVersion,
  getTranslation,
  hasTranslation,
  peekTranslation,
  putTranslation,
  setAutoFollowForDocument,
  subscribe,
  translationKey,
} from '../lib/readerTranslationCache'
import type { ReaderTranslatedBlock } from '../types'
import { AppIcon } from './AppIcon'
import { OpticalMark } from './OpticalMark'
import PdfRegionCrop from './PdfRegionCrop'
import ThemeSwitch from './ThemeSwitch'
import type { PdfInteractiveBlock, PdfPageLocation, PdfRegionHighlight } from './PdfViewer'
import '../styles/views/reader-bilingual.css'

export type { ReaderPaperTheme, ReaderDensity }

export interface ReaderTranslationPaneProps {
  runId: string | null
  documentId: string
  pdfDoc: PDFDocumentProxy | null
  pageLocation: PdfPageLocation | null
  locationError?: string | null
  canTranslate: boolean
  optics?: ReaderOpticsState
  externalHoverIndex?: number | null
  externalPin?: { page: number; index: number; token: number } | null
  onBlockHover?: (region: PdfRegionHighlight | null) => void
  onBlockPin?: (region: PdfRegionHighlight, intent: { reveal: boolean }) => void
  onPageBlocksChange?: (payload: { page: number; blocks: PdfInteractiveBlock[] } | null) => void
  onAskBlock?: (
    block: ReaderTranslatedBlock,
    page: number,
    layoutDigest?: string,
    selected?: string,
  ) => void
  onRequestPage?: (page: number) => void
}

type BlockSelectionState =
  | { kind: 'valid'; key: string; blockIndex: number; text: string }
  | { kind: 'error'; key: string; message: string }

const MAX_SELECTED_TRANSLATION = 1000
const TRANSLATION_TEXT_SELECTOR =
  '.bilingual-zh[data-block-index], .bilingual-caption[data-block-index], .bilingual-heading[data-block-index]'

function nodeToElement(node: Node | null): Element | null {
  if (!node) return null
  return node instanceof Element ? node : node.parentElement
}

function LightboxDialog({
  inspectBlock,
  pdfDoc,
  onClose,
}: {
  inspectBlock: { page: number; block: ReaderTranslatedBlock }
  pdfDoc: PDFDocumentProxy | null
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef, onClose)
  const badge = kindMeta(inspectBlock.block.kind).badge

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="bilingual-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`放大查看第 ${inspectBlock.page} 页${badge}`}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="bilingual-lightbox-card">
        <header className="bilingual-lightbox-head">
          <span>
            第 {inspectBlock.page} 页 · {badge}原页放大检视
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-xs icon-button"
            aria-label="关闭放大检视"
            onClick={onClose}
          >
            <AppIcon name="x" size={14} aria-hidden="true" />
          </button>
        </header>
        <div className="bilingual-lightbox-body">
          <PdfRegionCrop
            doc={pdfDoc}
            page={inspectBlock.page}
            box={inspectBlock.block.box}
            kind={inspectBlock.block.kind as 'formula' | 'figure' | 'table'}
            fallbackText={inspectBlock.block.text}
            zoom={2}
          />
        </div>
      </div>
    </div>
  )
}

interface PageErrorInfo {
  message: string
  retryable: boolean
  retryAt?: number
  autoPaused?: boolean
}

const AUTO_FOLLOW_DEBOUNCE_MS = 1500

const NON_RETRYABLE_STATUSES = new Set([401, 403, 404, 409, 422])
const NON_RETRYABLE_CODES = new Set([
  'translation_no_text',
  'translation_broken_text',
  'translation_page_limit',
  'translation_pdf_locked',
  'translation_page_range',
  'reader_translation_capacity',
])

function isTranslationErrorRetryable(reason: unknown): boolean {
  if (reason instanceof ApiError) {
    if (reason.retryable === false) return false
    if (NON_RETRYABLE_STATUSES.has(reason.status)) return false
    if (reason.code && NON_RETRYABLE_CODES.has(reason.code)) return false
    return true
  }
  if (reason && typeof reason === 'object') {
    const err = reason as { retryable?: unknown; status?: unknown; code?: unknown }
    if (err.retryable === false) return false
    if (typeof err.status === 'number' && NON_RETRYABLE_STATUSES.has(err.status)) return false
    if (typeof err.code === 'string' && NON_RETRYABLE_CODES.has(err.code)) return false
  }
  return true
}

function extractRetryAfterSeconds(reason: unknown): number | undefined {
  if (reason instanceof ApiError) {
    const value = reason.retryAfterSeconds
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : undefined
  }
  if (reason && typeof reason === 'object') {
    const value = (reason as { retryAfterSeconds?: unknown }).retryAfterSeconds
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : undefined
  }
  return undefined
}

function extractStatus(reason: unknown): number | undefined {
  if (reason instanceof ApiError) return reason.status
  if (reason && typeof reason === 'object') {
    const value = (reason as { status?: unknown }).status
    return typeof value === 'number' ? value : undefined
  }
  return undefined
}

function kindMeta(kind: ReaderTranslatedBlock['kind']): { badge: string; note: string } {
  switch (kind) {
    case 'formula':
      return { badge: '公式', note: '原页矢量保真' }
    case 'figure':
      return { badge: '图表', note: '原页高清裁图' }
    case 'table':
      return { badge: '表格', note: '原页版式保真' }
    case 'caption':
      return { badge: '图注 / 表注', note: '对照译文' }
    case 'reference':
      return { badge: '参考文献', note: '保留原文' }
    case 'heading':
      return { badge: '小节标题', note: '' }
    default:
      return { badge: '正文', note: '' }
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.isContentEditable
}

function fallbackCopyText(text: string): boolean {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', 'true')
  textarea.style.position = 'fixed'
  textarea.style.top = '0'
  textarea.style.left = '0'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  document.body.appendChild(textarea)
  try {
    textarea.select()
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea.remove()
    active?.focus({ preventScroll: true })
  }
}

export default function ReaderTranslationPane({
  runId,
  documentId,
  pdfDoc,
  pageLocation,
  locationError,
  canTranslate,
  optics: externalOptics,
  externalHoverIndex = null,
  externalPin = null,
  onBlockHover,
  onBlockPin,
  onPageBlocksChange,
  onAskBlock,
  onRequestPage,
}: ReaderTranslationPaneProps) {
  useSyncExternalStore(subscribe, getCacheSnapshotVersion, getCacheSnapshotVersion)
  const blockIdPrefix = useId()

  const localOptics = useReaderOptics({ projectToRoot: !externalOptics })
  const optics = externalOptics ?? localOptics
  const {
    paperTheme,
    readingDensity,
    pdfSoftGlare,
    focusSpotlight,
    selectPaperTheme,
    selectReadingDensity,
    toggleSoftGlare,
  } = optics

  const [displayMode, setDisplayMode] = useState<'zh' | 'bilingual'>('zh')
  const autoFollow = getAutoFollow(runId, documentId)
  const updateAutoFollow = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === 'function' ? next(getAutoFollow(runId, documentId)) : next
      setAutoFollowForDocument(runId, documentId, resolved)
    },
    [runId, documentId],
  )

  const [inflight, setInflight] = useState<{ key: string; page: number } | null>(null)
  const inflightRef = useRef<{ key: string; page: number } | null>(null)
  const [cancelledNotice, setCancelledNotice] = useState<string | null>(null)
  const [pageErrors, setPageErrors] = useState<ReadonlyMap<string, PageErrorInfo>>(() => new Map())
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [pinned, setPinned] = useState<{ key: string; index: number } | null>(null)
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null)
  const [inspectBlock, setInspectBlock] = useState<{
    page: number
    block: ReaderTranslatedBlock
  } | null>(null)
  const [opticsOpen, setOpticsOpen] = useState(false)
  const [selectionState, setSelectionState] = useState<BlockSelectionState | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)
  const sheetRef = useRef<HTMLElement>(null)
  const opticsWrapRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const pendingAutoTargetRef = useRef<PdfPageLocation | null>(null)
  const wholePaperRunningRef = useRef(false)
  const pinTokenRef = useRef(0)
  const blockNodesRef = useRef(new Map<number, HTMLElement | null>())
  const copyTimerRef = useRef<number | undefined>(undefined)

  const sourceSha = pageLocation?.sourceSha256 ?? null
  const currentKey = pageLocation
    ? translationKey(runId, documentId, pageLocation.sourceSha256, pageLocation.page)
    : null
  const currentTranslation = currentKey ? peekTranslation(currentKey) : null
  const currentError = currentKey ? (pageErrors.get(currentKey) ?? null) : null
  const translatedPageCount = countDocumentTranslations(runId, documentId, sourceSha)

  const wholePaperRequest = useCallback(
    (page: number, signal: AbortSignal) => {
      if (!sourceSha) {
        return Promise.reject(new Error('原文页码尚未就绪。'))
      }
      return translateReaderPage(
        runId,
        documentId,
        {
          page,
          source_sha256: sourceSha,
          force: false,
        },
        signal,
      )
    },
    [runId, documentId, sourceSha],
  )

  const handleWholePaperPageError = useCallback(
    (page: number, error: unknown, message: string) => {
      if (!sourceSha) return
      const key = translationKey(runId, documentId, sourceSha, page)
      const retryAfter = extractRetryAfterSeconds(error)
      const retryAt = retryAfter ? Date.now() + retryAfter * 1000 : undefined
      setPageErrors((prev) => {
        const next = new Map(prev)
        next.set(key, {
          message,
          retryable: isTranslationErrorRetryable(error),
          retryAt,
        })
        return next
      })
      if (retryAt) setNowMs(Date.now())
    },
    [runId, documentId, sourceSha],
  )

  const wholePaper = useWholePaperTranslation({
    runId,
    documentId,
    location: pageLocation,
    locationError,
    enabled: canTranslate,
    isExternalBusy: () => inflightRef.current !== null,
    request: wholePaperRequest,
    onPageError: handleWholePaperPageError,
  })
  wholePaperRunningRef.current = wholePaper.running

  const isLoading = Boolean(
    currentKey &&
      (inflight?.key === currentKey ||
        (wholePaper.view?.phase === 'running' && wholePaper.view.page === pageLocation?.page)),
  )
  const otherPageInflight = Boolean(inflight && inflight.key !== currentKey)

  const retryAt = currentError?.retryAt
  const retryRemainingSeconds =
    retryAt && retryAt > nowMs ? Math.max(0, Math.ceil((retryAt - nowMs) / 1000)) : 0

  useEffect(() => {
    if (!retryAt || retryAt <= Date.now()) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => {
      const currentNow = Date.now()
      setNowMs(currentNow)
      if (currentNow >= retryAt) {
        window.clearInterval(timer)
      }
    }, 250)
    return () => window.clearInterval(timer)
  }, [retryAt])

  useEffect(() => {
    if (currentKey) {
      getTranslation(currentKey)
    }
  }, [currentKey])

  useLayoutEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0
    }
  }, [currentKey])

  // Close optical popover on outside pointerdown or Escape.
  useEffect(() => {
    if (!opticsOpen) return
    const onPointerDown = (event: PointerEvent | MouseEvent) => {
      const target = event.target as Node | null
      if (target && opticsWrapRef.current?.contains(target)) return
      setOpticsOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpticsOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [opticsOpen])

  const cancelInflight = useCallback((options?: { announce?: boolean }) => {
    const active = inflightRef.current
    abortRef.current?.abort()
    abortRef.current = null
    inflightRef.current = null
    pendingAutoTargetRef.current = null
    setInflight(null)
    if (options?.announce && active) {
      setCancelledNotice(
        `已取消第 ${active.page} 页翻译等待（若服务端已在处理，稍后再次点击可直接复用缓存）。`,
      )
    }
  }, [])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  // Reset transient UI state when switching documents.
  useEffect(() => {
    cancelInflight({ announce: false })
    setCancelledNotice(null)
    setPageErrors(new Map())
    setPinned(null)
    setInspectBlock(null)
    setSelectionState(null)
    onBlockHover?.(null)
  }, [runId, documentId, cancelInflight, onBlockHover])

  // Drop in-flight requests and transient UI state when workspace credentials clear.
  useEffect(() => {
    const onCredentialsCleared = () => {
      cancelInflight({ announce: false })
      setCancelledNotice(null)
      setPageErrors(new Map())
      setPinned(null)
      setInspectBlock(null)
      setSelectionState(null)
      onBlockHover?.(null)
    }
    window.addEventListener('dr:credentials-cleared', onCredentialsCleared)
    return () => window.removeEventListener('dr:credentials-cleared', onCredentialsCleared)
  }, [cancelInflight, onBlockHover])

  // Clear sentence selection when page or display mode changes.
  useEffect(() => {
    setSelectionState(null)
  }, [currentKey, displayMode])

  // Track exact DOM selection inside the translation sheet without interfering with PDF lookup.
  useEffect(() => {
    if (!currentTranslation || !currentKey) {
      setSelectionState(null)
      return
    }
    const handleSelectionChange = () => {
      const sheet = sheetRef.current
      if (!sheet) return
      const sel = window.getSelection?.()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        setSelectionState(null)
        return
      }
      const range = sel.getRangeAt(0)
      const startInside = sheet.contains(range.startContainer)
      const endInside = sheet.contains(range.endContainer)
      if (!startInside && !endInside) {
        setSelectionState(null)
        return
      }
      const text = sel.toString().trim()
      if (!text) {
        setSelectionState(null)
        return
      }
      const startEl = nodeToElement(range.startContainer)
      const endEl = nodeToElement(range.endContainer)
      const startArticle = startEl?.closest<HTMLElement>('article[data-block-index]')
      const endArticle = endEl?.closest<HTMLElement>('article[data-block-index]')
      if (!startInside || !endInside || !startArticle || !endArticle || startArticle !== endArticle) {
        setSelectionState({
          kind: 'error',
          key: currentKey,
          message: '请在同一段译文内选择要提问的句子。',
        })
        return
      }
      if (startEl?.closest('.bilingual-original') || endEl?.closest('.bilingual-original')) {
        setSelectionState(null)
        return
      }
      const startText = startEl?.closest<HTMLElement>(TRANSLATION_TEXT_SELECTOR)
      const endText = endEl?.closest<HTMLElement>(TRANSLATION_TEXT_SELECTOR)
      const matchedText = startText ?? endText
      if (!matchedText || (startText && endText && startText !== endText)) {
        setSelectionState(null)
        return
      }
      const blockIndex = Number(matchedText.dataset.blockIndex)
      if (!Number.isFinite(blockIndex)) {
        setSelectionState(null)
        return
      }
      if (Array.from(text).length > MAX_SELECTED_TRANSLATION) {
        setSelectionState({
          kind: 'error',
          key: currentKey,
          message: '选中的译文超过 1000 字，请缩短选区后再提问，或直接点击段落「提问」。',
        })
        return
      }
      setSelectionState({
        kind: 'valid',
        key: currentKey,
        blockIndex,
        text,
      })
    }
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => document.removeEventListener('selectionchange', handleSelectionChange)
  }, [currentTranslation, currentKey])

  // Publish current page's interactive bounding boxes to PdfViewer for left -> right linking.
  useEffect(() => {
    if (!currentTranslation || !pageLocation || currentTranslation.page !== pageLocation.page) {
      onPageBlocksChange?.(null)
      return
    }
    onPageBlocksChange?.({
      page: currentTranslation.page,
      blocks: currentTranslation.blocks.map((block) => ({
        index: block.index,
        box: block.box,
      })),
    })
  }, [currentTranslation, pageLocation, onPageBlocksChange])

  const scrollToBlockNode = useCallback((blockIndex: number) => {
    const node = blockNodesRef.current.get(blockIndex)
    if (node) {
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      node.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'instant' : 'smooth' })
    }
  }, [])

  // Sync external pin from clicking a region in the left PDF.
  useEffect(() => {
    if (!externalPin || !currentKey || !pageLocation || externalPin.page !== pageLocation.page)
      return
    setPinned({ key: currentKey, index: externalPin.index })
    scrollToBlockNode(externalPin.index)
  }, [externalPin, currentKey, pageLocation, scrollToBlockNode])

  const pinBlock = useCallback(
    (block: ReaderTranslatedBlock, reveal = false) => {
      if (!pageLocation || !currentKey) return
      setPinned({ key: currentKey, index: block.index })
      pinTokenRef.current += 1
      onBlockPin?.(
        {
          page: pageLocation.page,
          box: block.box,
          mode: 'pin',
          token: pinTokenRef.current,
        },
        { reveal },
      )
    },
    [pageLocation, currentKey, onBlockPin],
  )

  const handleToggleFocusSpotlight = useCallback(() => {
    const next = optics.toggleFocusSpotlight()
    if (
      next &&
      currentTranslation &&
      currentTranslation.blocks.length > 0 &&
      (!pinned || pinned.key !== currentKey)
    ) {
      pinBlock(currentTranslation.blocks[0], false)
    }
  }, [optics, currentTranslation, currentKey, pinned, pinBlock])

  // J / K keyboard block stepping across current translated page.
  useEffect(() => {
    if (!currentTranslation || currentTranslation.blocks.length === 0 || inspectBlock) return
    const blocks = currentTranslation.blocks
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
      if (isEditableElement(event.target)) return
      if (
        event.target instanceof Element &&
        event.target.closest('button, a, [role="radio"], [role="switch"]')
      ) {
        return
      }
      if (event.key !== 'j' && event.key !== 'J' && event.key !== 'k' && event.key !== 'K') return

      event.preventDefault()
      const currentPos =
        pinned?.key === currentKey ? blocks.findIndex((b) => b.index === pinned.index) : -1
      const delta = event.key === 'j' || event.key === 'J' ? 1 : -1
      const nextPos =
        currentPos < 0
          ? 0
          : Math.max(0, Math.min(blocks.length - 1, currentPos + delta))
      const target = blocks[nextPos]
      if (target) {
        pinBlock(target, false)
        scrollToBlockNode(target.index)
        blockNodesRef.current.get(target.index)?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [currentTranslation, currentKey, pinned, inspectBlock, pinBlock, scrollToBlockNode])

  const requestTranslation = useCallback(
    async (target: PdfPageLocation, options?: { force?: boolean; fromAuto?: boolean }) => {
      if (!canTranslate || wholePaperRunningRef.current) return
      const key = translationKey(runId, documentId, target.sourceSha256, target.page)
      if (!options?.force && hasTranslation(key)) return
      // Never silently abort another page's in-flight request; keep at most one request active.
      if (inflightRef.current !== null) return

      const controller = new AbortController()
      abortRef.current = controller
      const flight = { key, page: target.page }
      inflightRef.current = flight
      setInflight(flight)
      setCancelledNotice(null)
      setPageErrors((prev) => {
        if (!prev.has(key)) return prev
        const next = new Map(prev)
        next.delete(key)
        return next
      })

      try {
        const result = await translateReaderPage(
          runId,
          documentId,
          {
            page: target.page,
            source_sha256: target.sourceSha256,
            force: Boolean(options?.force),
          },
          controller.signal,
        )
        if (controller.signal.aborted) return
        if (
          !result ||
          result.page !== target.page ||
          result.source_sha256 !== target.sourceSha256 ||
          !Array.isArray(result.blocks)
        ) {
          throw new Error('返回的译文与这份原文的页码或版本不符，未显示。')
        }
        putTranslation(key, result)
      } catch (reason) {
        if (controller.signal.aborted) return
        if (reason instanceof DOMException && reason.name === 'AbortError') return
        const retryAfter = extractRetryAfterSeconds(reason)
        const status = extractStatus(reason)
        const retryable = isTranslationErrorRetryable(reason)
        const message =
          reason instanceof Error && reason.message
            ? reason.message
            : '整页对照翻译失败，请稍后重试。'
        // Pause auto-follow on rate limiting or server-side unavailability so we never loop.
        const autoPaused = Boolean(
          options?.fromAuto && (status === 429 || status === 503 || status === 403),
        )
        if (autoPaused) {
          updateAutoFollow(false)
        }
        const retryAtValue = retryAfter ? Date.now() + retryAfter * 1000 : undefined
        setPageErrors((prev) => {
          const next = new Map(prev)
          next.set(key, {
            message,
            retryable,
            retryAt: retryAtValue,
            autoPaused,
          })
          return next
        })
        if (retryAtValue) setNowMs(Date.now())
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null
          if (inflightRef.current === flight) {
            inflightRef.current = null
          }
          setInflight((active) => (active?.key === key ? null : active))
        }
      }
    },
    [canTranslate, runId, documentId, updateAutoFollow],
  )

  // Clear queued auto-follow page whenever user moves to a different page or turns auto-follow off.
  useEffect(() => {
    pendingAutoTargetRef.current = null
  }, [currentKey, autoFollow])

  // Opt-in auto-follow: require 1500ms stable dwell; if busy, queue only the latest stable page.
  useEffect(() => {
    if (!autoFollow || !canTranslate || !pageLocation || !currentKey || wholePaper.running) return
    if (hasTranslation(currentKey) || pageErrors.has(currentKey)) return
    if (inflight?.key === currentKey) return
    const timer = window.setTimeout(() => {
      if (wholePaperRunningRef.current) return
      if (inflightRef.current !== null) {
        pendingAutoTargetRef.current = pageLocation
        return
      }
      void requestTranslation(pageLocation, { fromAuto: true })
    }, AUTO_FOLLOW_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [
    autoFollow,
    canTranslate,
    pageLocation,
    currentKey,
    inflight?.key,
    wholePaper.running,
    pageErrors,
    requestTranslation,
  ])

  // Drain the latest queued auto-follow page once the in-flight request completes.
  useEffect(() => {
    if (inflight !== null || wholePaper.running || !autoFollow || !canTranslate) return
    const queued = pendingAutoTargetRef.current
    if (!queued) return
    pendingAutoTargetRef.current = null
    const queuedKey = translationKey(runId, documentId, queued.sourceSha256, queued.page)
    if (queuedKey !== currentKey) return
    if (hasTranslation(queuedKey) || pageErrors.has(queuedKey)) return
    void requestTranslation(queued, { fromAuto: true })
  }, [
    inflight,
    wholePaper.running,
    autoFollow,
    canTranslate,
    runId,
    documentId,
    currentKey,
    pageErrors,
    requestTranslation,
  ])

  const hasTwoColumns = useMemo(() => {
    if (!currentTranslation) return false
    const cols = new Set(currentTranslation.blocks.map((block) => block.column))
    return cols.has('left') && cols.has('right')
  }, [currentTranslation])

  const handleCopy = useCallback(async (block: ReaderTranslatedBlock) => {
    const text = block.translated || block.text
    if (!text) return
    let copied = false
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text)
        copied = true
      } catch {
        copied = fallbackCopyText(text)
      }
    } else {
      copied = fallbackCopyText(text)
    }
    if (copied) {
      setCopiedIndex(block.index)
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopiedIndex(null), 1500)
    }
  }, [])

  const hoverBlock = useCallback(
    (block: ReaderTranslatedBlock | null) => {
      if (!pageLocation) return
      if (!block) {
        onBlockHover?.(null)
        return
      }
      onBlockHover?.({
        page: pageLocation.page,
        box: block.box,
        mode: 'hover',
      })
    },
    [pageLocation, onBlockHover],
  )

  const blockStats = useMemo(() => {
    if (!currentTranslation) return null
    let visual = 0
    let translated = 0
    for (const block of currentTranslation.blocks) {
      if (block.kind === 'formula' || block.kind === 'figure' || block.kind === 'table') {
        visual += 1
      } else if (block.translated) {
        translated += 1
      }
    }
    return { visual, translated }
  }, [currentTranslation])

  // Spotlight dimming is driven only by a pinned block (left PDF hover only adds is-linked-hover).
  const activeSpotlightOnSheet =
    focusSpotlight && Boolean(pinned && pinned.key === currentKey)

  const singlePageBusy = Boolean(inflight) || wholePaper.running
  const batchProgressPct =
    wholePaper.view && wholePaper.view.total > 0
      ? Math.min(100, Math.round((wholePaper.translatedCount / wholePaper.view.total) * 100))
      : 0

  return (
    <div
      className="bilingual-pane"
      aria-label="原文对照翻译"
      data-reading-density={readingDensity}
      data-pdf-soft-glare={pdfSoftGlare ? 'true' : undefined}
      data-focus-spotlight={focusSpotlight ? 'true' : undefined}
    >
      <div className="bilingual-bar">
        <div className="bilingual-bar-meta">
          {pageLocation && onRequestPage ? (
            <div className="bilingual-page-nav" role="group" aria-label="译文翻页">
              <button
                type="button"
                className="btn btn-ghost btn-xs icon-button"
                aria-label="上一页"
                title="上一页"
                disabled={pageLocation.page <= 1}
                onClick={() => onRequestPage(Math.max(1, pageLocation.page - 1))}
              >
                <AppIcon name="arrow-left" size={12} aria-hidden="true" />
              </button>
              <span className="bilingual-page-pill">
                第 {pageLocation.page} / {pageLocation.total} 页
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-xs icon-button"
                aria-label="下一页"
                title="下一页"
                disabled={pageLocation.page >= pageLocation.total}
                onClick={() => onRequestPage(Math.min(pageLocation.total, pageLocation.page + 1))}
              >
                <AppIcon name="arrow-right" size={12} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <span className="bilingual-page-pill">
              {pageLocation ? `第 ${pageLocation.page} / ${pageLocation.total} 页` : '等待原文定位'}
            </span>
          )}
          {otherPageInflight && inflight && (
            <span className="bilingual-status-tag is-inflight">第 {inflight.page} 页翻译中…</span>
          )}
          {currentTranslation?.cached && <span className="bilingual-status-tag">已缓存</span>}
          {blockStats && blockStats.visual > 0 && (
            <span className="bilingual-status-tag is-visual">
              保真嵌入 {blockStats.visual} 处公式/图表
            </span>
          )}
        </div>

        <div className="bilingual-bar-actions">
          {currentTranslation && (
            <div className="segmented segmented-sm" role="group" aria-label="译文显示模式">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-pressed={displayMode === 'zh'}
                onClick={() => setDisplayMode('zh')}
              >
                纯译文
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-pressed={displayMode === 'bilingual'}
                onClick={() => setDisplayMode('bilingual')}
              >
                双语
              </button>
            </div>
          )}

          {canTranslate && (
            <button
              type="button"
              className="btn btn-secondary btn-sm bilingual-tool-btn"
              aria-pressed={autoFollow}
              disabled={!pageLocation || wholePaper.running}
              title="开启后翻页停留约 1.5 秒将自动翻译当前页（默认关闭，仅在需要时触发模型调用）"
              onClick={() => updateAutoFollow((prev) => !prev)}
            >
              <AppIcon name="route" size={12} aria-hidden="true" />
              自动跟页
            </button>
          )}

          {canTranslate &&
            (wholePaper.running ? (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={wholePaper.pause}
                >
                  暂停
                </button>
                <button type="button" className="btn btn-ghost btn-xs" onClick={wholePaper.stop}>
                  停止
                </button>
              </>
            ) : wholePaper.view && wholePaper.view.phase !== 'done' ? (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={Boolean(inflight)}
                  onClick={() => {
                    setCancelledNotice(null)
                    wholePaper.resume()
                  }}
                >
                  继续
                </button>
                <button type="button" className="btn btn-ghost btn-xs" onClick={wholePaper.stop}>
                  停止
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={!pageLocation || Boolean(locationError) || Boolean(inflight)}
                title="从本页起逐页翻译整篇，已译的页不再请求"
                onClick={() => {
                  setCancelledNotice(null)
                  wholePaper.start()
                }}
              >
                翻译全文
              </button>
            ))}

          {/* Reading settings trigger */}
          <div className="bilingual-optics-anchor" ref={opticsWrapRef}>
            <button
              type="button"
              className={`btn btn-secondary btn-sm bilingual-tool-btn${opticsOpen || paperTheme === 'sepia' || focusSpotlight ? ' is-active' : ''}`}
              aria-expanded={opticsOpen}
              aria-haspopup="dialog"
              title="阅读设置：界面主题、字号行距、PDF 柔光与段落聚焦"
              onClick={() => setOpticsOpen((prev) => !prev)}
            >
              <AppIcon name="eye" size={12} aria-hidden="true" />
              阅读设置
            </button>

            {opticsOpen && (
              <div
                className="bilingual-optics-popover"
                role="dialog"
                aria-label="阅读设置"
              >
                <div className="bilingual-optics-head">
                  <span>阅读设置</span>
                  <span className="bilingual-optics-meta">J / K 逐段导读</span>
                </div>

                <div className="bilingual-optics-group">
                  <span className="bilingual-optics-label">界面主题</span>
                  <ThemeSwitch
                    className="bilingual-theme-switch"
                    ariaLabel="界面主题"
                    theme={paperTheme}
                    onChange={selectPaperTheme}
                  />
                </div>

                <div className="bilingual-optics-group">
                  <span className="bilingual-optics-label">字号与行距密度</span>
                  <div
                    className="segmented segmented-sm bilingual-density-switch"
                    role="radiogroup"
                    aria-label="字号与行距密度"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={readingDensity === 'compact'}
                      className={`btn btn-ghost btn-sm${readingDensity === 'compact' ? ' is-active' : ''}`}
                      onClick={() => selectReadingDensity('compact')}
                    >
                      紧凑审校
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={readingDensity === 'standard'}
                      className={`btn btn-ghost btn-sm${readingDensity === 'standard' ? ' is-active' : ''}`}
                      onClick={() => selectReadingDensity('standard')}
                    >
                      标准
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={readingDensity === 'relaxed'}
                      className={`btn btn-ghost btn-sm${readingDensity === 'relaxed' ? ' is-active' : ''}`}
                      onClick={() => selectReadingDensity('relaxed')}
                    >
                      舒朗长读
                    </button>
                  </div>
                </div>

                <div className="bilingual-optics-toggles">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={pdfSoftGlare}
                    className="btn btn-ghost bilingual-optics-switch-row"
                    onClick={toggleSoftGlare}
                  >
                    <span>
                      <strong>PDF 原页柔光</strong>
                      <small>降低原版 PDF 页面亮度，缓解明暗反差</small>
                    </span>
                    <span
                      className={`bilingual-rect-switch ${pdfSoftGlare ? 'is-on' : ''}`}
                      aria-hidden="true"
                    />
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={focusSpotlight}
                    className="btn btn-ghost bilingual-optics-switch-row"
                    onClick={handleToggleFocusSpotlight}
                  >
                    <span>
                      <strong>淡化其他段落</strong>
                      <small>突出当前阅读段落，减少周围干扰</small>
                    </span>
                    <span
                      className={`bilingual-rect-switch ${focusSpotlight ? 'is-on' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </div>
            )}
          </div>

          {inflight?.key === currentKey ? (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => cancelInflight({ announce: true })}
            >
              取消
            </button>
          ) : currentTranslation ? (
            canTranslate &&
            pageLocation && (
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                disabled={singlePageBusy}
                onClick={() => void requestTranslation(pageLocation, { force: true })}
                title="强制重新解析并翻译本页"
              >
                <AppIcon name="refresh" size={12} aria-hidden="true" />
                重译
              </button>
            )
          ) : (
            currentError &&
            currentError.retryable &&
            canTranslate &&
            pageLocation && (
              <button
                type="button"
                className="btn btn-primary btn-xs"
                disabled={singlePageBusy || retryRemainingSeconds > 0}
                onClick={() => void requestTranslation(pageLocation)}
              >
                <AppIcon name="refresh" size={12} aria-hidden="true" />
                {retryRemainingSeconds > 0
                  ? `${retryRemainingSeconds}s 后可重试`
                  : `重试第 ${pageLocation.page} 页`}
              </button>
            )
          )}
        </div>
      </div>

      {wholePaper.view && (
        <div className="bilingual-batch-bar">
          <div
            className="bilingual-batch-progress"
            role="progressbar"
            aria-label="翻译全文进度"
            aria-valuemin={0}
            aria-valuemax={wholePaper.view.total}
            aria-valuenow={wholePaper.translatedCount}
          >
            <div
              className="bilingual-batch-progress-fill"
              style={{ width: `${batchProgressPct}%` }}
            />
          </div>
          <p className="hint bilingual-batch-status" role="status">
            {wholePaper.progressText}
          </p>
        </div>
      )}

      <div className="bilingual-scroll" ref={scrollRef}>
        {otherPageInflight && inflight && (
          <p role="status" className="hint bilingual-inflight-notice">
            <span>第 {inflight.page} 页正在翻译，完成后即可翻译本页。</span>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => cancelInflight({ announce: true })}
            >
              取消第 {inflight.page} 页
            </button>
          </p>
        )}

        {cancelledNotice && !inflight && !wholePaper.running && (
          <p role="status" className="hint bilingual-inflight-notice">
            <span>{cancelledNotice}</span>
          </p>
        )}

        {selectionState?.kind === 'error' && selectionState.key === currentKey && (
          <p role="status" className="hint bilingual-inflight-notice bilingual-selection-notice">
            <span>{selectionState.message}</span>
          </p>
        )}

        {!pageLocation ? (
          <div className="bilingual-empty">
            <div className="bilingual-empty-mark" aria-hidden="true">
              <OpticalMark variant="glyph" size={24} />
            </div>
            {locationError ? (
              <>
                <h2 className="bilingual-empty-title">暂无法核对原版 PDF</h2>
                <p className="bilingual-empty-desc">{locationError}</p>
              </>
            ) : (
              <>
                <h2 className="bilingual-empty-title">正在同步原文页码</h2>
                <p className="bilingual-empty-desc">
                  原版 PDF 加载完成后，即可按页生成公式与图表原貌保真的对照译文。
                </p>
              </>
            )}
          </div>
        ) : isLoading ? (
          <div className="bilingual-skeleton" role="status" aria-live="polite">
            <div className="bilingual-skeleton-head">
              <AppIcon name="loader" size={14} className="spin" aria-hidden="true" />
              <span>正在提取第 {pageLocation.page} 页版面结构并翻译正文…</span>
            </div>
            <div className="bilingual-skel-line is-heading" />
            <div className="bilingual-skel-line is-full" />
            <div className="bilingual-skel-line is-wide" />
            <div className="bilingual-skel-line is-mid" />
            <div className="bilingual-skel-plate" />
            <div className="bilingual-skel-line is-full" />
            <div className="bilingual-skel-line is-wide" />
          </div>
        ) : currentError ? (
          <div className="bilingual-empty">
            <div className="alert error bilingual-error-card" role="alert">
              <div className="bilingual-error-body">
                <AppIcon name="alert" size={15} aria-hidden="true" />
                <div>
                  <strong>第 {pageLocation.page} 页翻译未完成</strong>
                  {currentError.retryable ? (
                    <p>{currentError.message}</p>
                  ) : (
                    <p>本页无法翻译：{currentError.message}</p>
                  )}
                  {currentError.autoPaused && (
                    <p className="hint" role="status">
                      已暂停自动跟页。
                    </p>
                  )}
                </div>
              </div>
              {canTranslate && currentError.retryable && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={singlePageBusy || retryRemainingSeconds > 0}
                  onClick={() => void requestTranslation(pageLocation)}
                >
                  {retryRemainingSeconds > 0 ? `${retryRemainingSeconds}s 后可重试` : '重新尝试'}
                </button>
              )}
            </div>
          </div>
        ) : !currentTranslation ? (
          wholePaper.running ? (
            <div className="bilingual-compact-prompt">
              <div className="bilingual-compact-info">
                <span className="bilingual-compact-kicker">第 {pageLocation.page} 页排队中</span>
                <span className="hint">正在按顺序翻译全文，本页译好后会显示在这里。</span>
              </div>
            </div>
          ) : translatedPageCount > 0 ? (
            /* Compact inline bar once user has translated >= 1 page — no repetitive big promo card */
            <div className="bilingual-compact-prompt">
              <div className="bilingual-compact-info">
                <span className="bilingual-compact-kicker">
                  第 {pageLocation.page} 页尚未翻译
                </span>
                <span className="hint">
                  已缓存 {translatedPageCount} 页译文，按需点击生成本页版面保真译文。
                </span>
              </div>
              {canTranslate && (
                <div className="bilingual-compact-actions">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoFollow}
                    disabled={wholePaper.running}
                    className={`btn btn-ghost btn-sm${autoFollow ? ' is-active' : ''}`}
                    onClick={() => updateAutoFollow((prev) => !prev)}
                  >
                    翻页自动跟译
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={singlePageBusy}
                    onClick={() => void requestTranslation(pageLocation)}
                  >
                    <AppIcon name="sparkles" size={14} aria-hidden="true" />
                    翻译第 {pageLocation.page} 页
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="bilingual-empty">
              <div className="bilingual-empty-card">
                <div className="bilingual-empty-mark" aria-hidden="true">
                  <OpticalMark variant="glyph" size={24} />
                </div>
                <span className="bilingual-empty-kicker">
                  第 {pageLocation.page} 页 · 版面对照
                </span>
                <h2 className="bilingual-empty-title">
                  第 {pageLocation.page} 页 · 版面保真对照译文
                </h2>
                <p className="bilingual-empty-desc">
                  按当前页原生排版逐段翻译正文与图注，自动识别并原样裁图嵌入公式、实验曲线与表格，点击任意译段即可在左侧原文高亮定位。
                </p>
                <ul className="bilingual-feature-list">
                  <li>
                    <AppIcon name="scan-search" size={13} aria-hidden="true" />
                    <span>公式 / 图表 2× 原页矢量裁图，绝不破坏符号</span>
                  </li>
                  <li>
                    <AppIcon name="target" size={13} aria-hidden="true" />
                    <span>左右坐标框双向悬停、点击与 J/K 键平滑联动定位</span>
                  </li>
                  <li>
                    <AppIcon name="book" size={13} aria-hidden="true" />
                    <span>可切换纯译文或中英对照，支持暖色纸面</span>
                  </li>
                </ul>
                {canTranslate ? (
                  <div className="bilingual-empty-cta">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={singlePageBusy}
                      onClick={() => void requestTranslation(pageLocation)}
                    >
                      <AppIcon name="sparkles" size={15} aria-hidden="true" />
                      翻译第 {pageLocation.page} 页
                    </button>
                    <span className="hint">仅在您点击时调用翻译模型；划词可随时离线查词。</span>
                  </div>
                ) : (
                  <p className="hint">当前为只读权限，暂不可发起整页翻译。</p>
                )}
              </div>
            </div>
          )
        ) : (
          <article
            ref={sheetRef}
            className={`bilingual-sheet${activeSpotlightOnSheet ? ' is-spotlight-active' : ''}`}
            aria-label={`第 ${currentTranslation.page} 页对照译文`}
          >
            {currentTranslation.blocks.map((block, idx) => {
              const prev = idx > 0 ? currentTranslation.blocks[idx - 1] : null
              const showColDivider =
                hasTwoColumns && prev?.column === 'left' && block.column === 'right'
              const isPinned = pinned?.key === currentKey && pinned.index === block.index
              const isExternalHover = externalHoverIndex === block.index
              const isVisual =
                block.kind === 'formula' || block.kind === 'figure' || block.kind === 'table'
              const meta = kindMeta(block.kind)
              const textId = `${blockIdPrefix}-block-${currentTranslation.page}-${block.index}`
              const selectedQuote =
                !isVisual &&
                selectionState?.kind === 'valid' &&
                selectionState.key === currentKey &&
                selectionState.blockIndex === block.index
                  ? selectionState.text
                  : null

              return (
                <div key={`${currentKey}-${block.index}`} className="bilingual-block-wrap">
                  {showColDivider && (
                    <div className="bilingual-col-divider" aria-hidden="true">
                      <span>{block.column === 'left' ? '左栏' : '右栏'}</span>
                    </div>
                  )}

                  <article
                    ref={(el) => {
                      blockNodesRef.current.set(block.index, el)
                    }}
                    className={[
                      'bilingual-block',
                      `is-${block.kind}`,
                      isPinned ? 'is-pinned' : '',
                      isExternalHover ? 'is-linked-hover' : '',
                      selectedQuote ? 'has-selection' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    tabIndex={-1}
                    aria-labelledby={textId}
                    data-block-index={block.index}
                    onMouseEnter={() => hoverBlock(block)}
                    onMouseLeave={() => hoverBlock(null)}
                    onClick={() => {
                      const selection =
                        typeof window !== 'undefined' ? window.getSelection?.() : null
                      if (
                        selection &&
                        !selection.isCollapsed &&
                        selection.toString().trim().length > 0
                      ) {
                        return
                      }
                      pinBlock(block, false)
                    }}
                  >
                    {isVisual ? (
                      <div className="bilingual-plate">
                        <div className="bilingual-plate-head">
                          <span id={textId} className="bilingual-plate-title">
                            <span className="bilingual-plate-badge">{meta.badge}</span>
                            <span className="bilingual-plate-note">{meta.note}</span>
                          </span>
                          <div
                            className="bilingual-plate-actions"
                            onClick={(event) => event.stopPropagation()}
                            onKeyDown={(event) => event.stopPropagation()}
                          >
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              title="在左侧原文高亮定位"
                              onClick={() => pinBlock(block, true)}
                            >
                              <AppIcon name="target" size={11} aria-hidden="true" />
                              定位
                            </button>
                            {onAskBlock && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-xs"
                                title="引用这段到提问框"
                                onClick={() =>
                                  onAskBlock(
                                    block,
                                    currentTranslation.page,
                                    currentTranslation.layout_digest,
                                  )
                                }
                              >
                                <AppIcon name="chat" size={11} aria-hidden="true" />
                                提问
                              </button>
                            )}
                          </div>
                        </div>
                        <PdfRegionCrop
                          doc={pdfDoc}
                          page={currentTranslation.page}
                          box={block.box}
                          kind={block.kind as 'formula' | 'figure' | 'table'}
                          fallbackText={block.text}
                          onInspect={() =>
                            setInspectBlock({ page: currentTranslation.page, block })
                          }
                        />
                      </div>
                    ) : block.kind === 'heading' ? (
                      <div className="bilingual-heading-block">
                        <h3
                          id={textId}
                          className="bilingual-heading"
                          data-block-index={block.index}
                          lang="zh"
                        >
                          {block.translated || block.text}
                        </h3>
                        {displayMode === 'bilingual' && block.translated && block.text && (
                          <p className="bilingual-original is-heading-orig" lang="en">
                            {block.text}
                          </p>
                        )}
                      </div>
                    ) : block.kind === 'caption' ? (
                      <div className="bilingual-caption-block">
                        <p
                          id={textId}
                          className="bilingual-caption"
                          data-block-index={block.index}
                          lang="zh"
                        >
                          {block.translated || block.text}
                        </p>
                        {displayMode === 'bilingual' && block.translated && block.text && (
                          <p className="bilingual-original" lang="en">
                            {block.text}
                          </p>
                        )}
                      </div>
                    ) : block.kind === 'reference' ? (
                      <div className="bilingual-reference-block">
                        <span className="bilingual-ref-tag">REF</span>
                        <p id={textId} className="bilingual-reference-text" lang="en">
                          {block.text}
                        </p>
                      </div>
                    ) : (
                      <div className="bilingual-prose-block">
                        <p
                          id={textId}
                          className="bilingual-zh"
                          data-block-index={block.index}
                          lang="zh"
                        >
                          {block.translated || block.text}
                        </p>
                        {displayMode === 'bilingual' && block.translated && block.text && (
                          <p className="bilingual-original" lang="en">
                            {block.text}
                          </p>
                        )}
                      </div>
                    )}

                    {!isVisual && (
                      <div
                        className="bilingual-block-tools"
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => event.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          title="在左侧原文高亮定位"
                          onClick={() => pinBlock(block, true)}
                        >
                          <AppIcon name="target" size={11} aria-hidden="true" />
                          定位
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          title="复制本段译文"
                          onClick={() => void handleCopy(block)}
                        >
                          <AppIcon
                            name={copiedIndex === block.index ? 'check' : 'copy'}
                            size={11}
                            aria-hidden="true"
                          />
                          {copiedIndex === block.index ? '已复制' : '复制'}
                        </button>
                        {onAskBlock && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            title={
                              selectedQuote
                                ? '引用当前划选的句子到提问框'
                                : '引用这段到提问框'
                            }
                            onPointerDown={(event) => {
                              if (selectedQuote) event.preventDefault()
                            }}
                            onClick={() => {
                              if (selectedQuote) {
                                onAskBlock(
                                  block,
                                  currentTranslation.page,
                                  currentTranslation.layout_digest,
                                  selectedQuote,
                                )
                              } else {
                                onAskBlock(
                                  block,
                                  currentTranslation.page,
                                  currentTranslation.layout_digest,
                                )
                              }
                            }}
                          >
                            <AppIcon name="chat" size={11} aria-hidden="true" />
                            {selectedQuote ? '问选句' : '提问'}
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                </div>
              )
            })}
          </article>
        )}
      </div>

      {inspectBlock && (
        <LightboxDialog
          inspectBlock={inspectBlock}
          pdfDoc={pdfDoc}
          onClose={() => setInspectBlock(null)}
        />
      )}
    </div>
  )
}
