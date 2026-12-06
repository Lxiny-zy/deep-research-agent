import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { ApiError, translateReaderPage } from '../api/client'
import type { ReaderPageTranslation, ReaderTranslatedBlock } from '../types'
import { AppIcon } from './AppIcon'
import { OpticalMark } from './OpticalMark'
import PdfRegionCrop from './PdfRegionCrop'
import type { PdfInteractiveBlock, PdfPageLocation, PdfRegionHighlight } from './PdfViewer'
import '../styles/views/reader-bilingual.css'

export type ReaderPaperTheme = 'light' | 'sepia' | 'dark'
export type ReaderDensity = 'compact' | 'standard' | 'relaxed'

export interface ReaderTranslationPaneProps {
  runId: string | null
  documentId: string
  pdfDoc: PDFDocumentProxy | null
  pageLocation: PdfPageLocation | null
  locationError?: string | null
  canTranslate: boolean
  externalHoverIndex?: number | null
  externalPin?: { page: number; index: number; token: number } | null
  onBlockHover?: (region: PdfRegionHighlight | null) => void
  onBlockPin?: (region: PdfRegionHighlight) => void
  onPageBlocksChange?: (payload: { page: number; blocks: PdfInteractiveBlock[] } | null) => void
  onAskBlock?: (block: ReaderTranslatedBlock, page: number, layoutDigest?: string) => void
}

const MAX_CLIENT_CACHE = 40
const AUTO_FOLLOW_DEBOUNCE_MS = 450
const THEME_STORAGE_KEY = 'sr_theme'
const DENSITY_STORAGE_KEY = 'sr_reading_density'
const GLARE_STORAGE_KEY = 'sr_pdf_soft_glare'
const SPOTLIGHT_STORAGE_KEY = 'sr_reader_spotlight'

function readStoredString(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStoredString(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* Storage unavailable in restricted privacy modes */
  }
}

function initialPaperTheme(): ReaderPaperTheme {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.theme
    if (attr === 'light' || attr === 'sepia' || attr === 'dark') return attr
  }
  const stored = readStoredString(THEME_STORAGE_KEY)
  if (stored === 'light' || stored === 'sepia' || stored === 'dark') return stored
  return 'light'
}

function initialReadingDensity(): ReaderDensity {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.readingDensity
    if (attr === 'compact' || attr === 'standard' || attr === 'relaxed') return attr
  }
  const stored = readStoredString(DENSITY_STORAGE_KEY)
  if (stored === 'compact' || stored === 'standard' || stored === 'relaxed') return stored
  return 'standard'
}

function initialSoftGlare(theme: ReaderPaperTheme): boolean {
  const stored = readStoredString(GLARE_STORAGE_KEY)
  if (stored === 'true') return true
  if (stored === 'false') return false
  return theme === 'sepia'
}

function initialSpotlight(): boolean {
  return readStoredString(SPOTLIGHT_STORAGE_KEY) === 'true'
}

function cacheKeyOf(sourceSha256: string, page: number): string {
  return `${sourceSha256}:${page}`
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

export default function ReaderTranslationPane({
  runId,
  documentId,
  pdfDoc,
  pageLocation,
  locationError,
  canTranslate,
  externalHoverIndex = null,
  externalPin = null,
  onBlockHover,
  onBlockPin,
  onPageBlocksChange,
  onAskBlock,
}: ReaderTranslationPaneProps) {
  const [cache, setCache] = useState<Map<string, ReaderPageTranslation>>(() => new Map())
  const cacheRef = useRef(cache)
  cacheRef.current = cache

  const [displayMode, setDisplayMode] = useState<'zh' | 'bilingual'>('zh')
  const [autoFollow, setAutoFollow] = useState(false)
  const [loadingKey, setLoadingKey] = useState<string | null>(null)
  const [errorState, setErrorState] = useState<{
    key: string
    message: string
    retryAfter?: number
  } | null>(null)
  const [pinned, setPinned] = useState<{ key: string; index: number } | null>(null)
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null)
  const [inspectBlock, setInspectBlock] = useState<{
    page: number
    block: ReaderTranslatedBlock
  } | null>(null)

  // Optical & anti-fatigue reading controls
  const [opticsOpen, setOpticsOpen] = useState(false)
  const [paperTheme, setPaperTheme] = useState<ReaderPaperTheme>(initialPaperTheme)
  const [readingDensity, setReadingDensity] = useState<ReaderDensity>(initialReadingDensity)
  const [pdfSoftGlare, setPdfSoftGlare] = useState<boolean>(() =>
    initialSoftGlare(initialPaperTheme()),
  )
  const [focusSpotlight, setFocusSpotlight] = useState<boolean>(initialSpotlight)

  const opticsWrapRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const pinTokenRef = useRef(0)
  const blockNodesRef = useRef(new Map<number, HTMLElement | null>())
  const copyTimerRef = useRef<number | undefined>(undefined)

  const currentKey = pageLocation ? cacheKeyOf(pageLocation.sourceSha256, pageLocation.page) : null
  const currentTranslation = currentKey ? (cache.get(currentKey) ?? null) : null
  const isLoading = Boolean(currentKey && loadingKey === currentKey)
  const currentError = currentKey && errorState?.key === currentKey ? errorState : null
  const translatedPageCount = cache.size

  // Keep local optical theme/density synchronized with global Masthead changes.
  const paperThemeRef = useRef(paperTheme)
  paperThemeRef.current = paperTheme
  const readingDensityRef = useRef(readingDensity)
  readingDensityRef.current = readingDensity
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const root = document.documentElement
    const observer = new MutationObserver(() => {
      const nextTheme = root.dataset.theme
      if (
        (nextTheme === 'light' || nextTheme === 'sepia' || nextTheme === 'dark') &&
        nextTheme !== paperThemeRef.current
      ) {
        setPaperTheme(nextTheme)
      }
      const nextDensity = root.dataset.readingDensity
      if (
        (nextDensity === 'compact' || nextDensity === 'standard' || nextDensity === 'relaxed') &&
        nextDensity !== readingDensityRef.current
      ) {
        setReadingDensity(nextDensity)
      }
    })
    observer.observe(root, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-reading-density'],
    })
    return () => observer.disconnect()
  }, [])

  // Project PDF soft-glare & reading density onto root while Reader is mounted.
  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    root.dataset.readingDensity = readingDensity
    if (pdfSoftGlare) {
      root.dataset.pdfSoftGlare = 'true'
    } else {
      delete root.dataset.pdfSoftGlare
    }
    return () => {
      delete root.dataset.pdfSoftGlare
    }
  }, [pdfSoftGlare, readingDensity])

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

  const selectPaperTheme = useCallback((next: ReaderPaperTheme) => {
    setPaperTheme(next)
    writeStoredString(THEME_STORAGE_KEY, next)
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = next
    }
    if (next === 'sepia' && readStoredString(GLARE_STORAGE_KEY) === null) {
      setPdfSoftGlare(true)
    }
  }, [])

  const selectReadingDensity = useCallback((next: ReaderDensity) => {
    setReadingDensity(next)
    writeStoredString(DENSITY_STORAGE_KEY, next)
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.readingDensity = next
    }
  }, [])

  const toggleSoftGlare = useCallback(() => {
    setPdfSoftGlare((prev) => {
      const next = !prev
      writeStoredString(GLARE_STORAGE_KEY, String(next))
      return next
    })
  }, [])

  const cancelInflight = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setLoadingKey(null)
  }, [])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  // Reset transient UI state when switching documents.
  useEffect(() => {
    cancelInflight()
    setErrorState(null)
    setPinned(null)
    setInspectBlock(null)
    onBlockHover?.(null)
  }, [runId, documentId, cancelInflight, onBlockHover])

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

  // Close lightbox on Escape.
  useEffect(() => {
    if (!inspectBlock) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setInspectBlock(null)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [inspectBlock])

  const pinBlock = useCallback(
    (block: ReaderTranslatedBlock) => {
      if (!pageLocation || !currentKey) return
      setPinned({ key: currentKey, index: block.index })
      pinTokenRef.current += 1
      onBlockPin?.({
        page: pageLocation.page,
        box: block.box,
        mode: 'pin',
        token: pinTokenRef.current,
      })
    },
    [pageLocation, currentKey, onBlockPin],
  )

  const toggleFocusSpotlight = useCallback(() => {
    setFocusSpotlight((prev) => {
      const next = !prev
      writeStoredString(SPOTLIGHT_STORAGE_KEY, String(next))
      if (
        next &&
        currentTranslation &&
        currentTranslation.blocks.length > 0 &&
        (!pinned || pinned.key !== currentKey)
      ) {
        pinBlock(currentTranslation.blocks[0])
      }
      return next
    })
  }, [currentTranslation, currentKey, pinned, pinBlock])

  // J / K keyboard block stepping across current translated page.
  useEffect(() => {
    if (!currentTranslation || currentTranslation.blocks.length === 0 || inspectBlock) return
    const blocks = currentTranslation.blocks
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
      if (isEditableElement(event.target)) return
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
        pinBlock(target)
        scrollToBlockNode(target.index)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [currentTranslation, currentKey, pinned, inspectBlock, pinBlock, scrollToBlockNode])

  const requestTranslation = useCallback(
    async (target: PdfPageLocation, options?: { force?: boolean; fromAuto?: boolean }) => {
      if (!canTranslate) return
      const key = cacheKeyOf(target.sourceSha256, target.page)
      if (!options?.force && cacheRef.current.has(key)) return

      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      setLoadingKey(key)
      setErrorState(null)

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
        setCache((previous) => {
          const next = new Map(previous)
          next.delete(key)
          next.set(key, result)
          while (next.size > MAX_CLIENT_CACHE) {
            const oldest = next.keys().next().value
            if (oldest !== undefined) next.delete(oldest)
            else break
          }
          return next
        })
      } catch (reason) {
        if (controller.signal.aborted) return
        if (reason instanceof DOMException && reason.name === 'AbortError') return
        const retryAfter = reason instanceof ApiError ? reason.retryAfterSeconds : undefined
        const status = reason instanceof ApiError ? reason.status : undefined
        const message =
          reason instanceof Error && reason.message
            ? reason.message
            : '整页对照翻译失败，请稍后重试。'
        // Pause auto-follow on rate limiting or server-side unavailability so we never loop.
        if (options?.fromAuto && (status === 429 || status === 503 || status === 403)) {
          setAutoFollow(false)
        }
        setErrorState({ key, message, retryAfter })
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null
          setLoadingKey((active) => (active === key ? null : active))
        }
      }
    },
    [canTranslate, runId, documentId],
  )

  // Opt-in auto-follow: debounced translation when user scrolls to an untranslated page.
  useEffect(() => {
    if (!autoFollow || !canTranslate || !pageLocation || !currentKey) return
    if (cacheRef.current.has(currentKey) || loadingKey === currentKey) return
    if (errorState?.key === currentKey) return
    const timer = window.setTimeout(() => {
      void requestTranslation(pageLocation, { fromAuto: true })
    }, AUTO_FOLLOW_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [autoFollow, canTranslate, pageLocation, currentKey, loadingKey, errorState, requestTranslation])

  const hasTwoColumns = useMemo(() => {
    if (!currentTranslation) return false
    const cols = new Set(currentTranslation.blocks.map((block) => block.column))
    return cols.has('left') && cols.has('right')
  }, [currentTranslation])

  const handleCopy = useCallback(async (block: ReaderTranslatedBlock) => {
    const text = block.translated || block.text
    if (!text) return
    try {
      await navigator.clipboard?.writeText(text)
      setCopiedIndex(block.index)
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopiedIndex(null), 1500)
    } catch {
      /* Clipboard can be restricted in non-HTTPS contexts. */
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

  const activeSpotlightOnSheet =
    focusSpotlight &&
    Boolean(
      (pinned && pinned.key === currentKey) ||
        (externalHoverIndex !== null && externalHoverIndex !== undefined),
    )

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
          <span className="bilingual-page-pill">
            {pageLocation ? `第 ${pageLocation.page} / ${pageLocation.total} 页` : '等待原文定位'}
          </span>
          {currentTranslation?.cached && <span className="bilingual-status-tag">已缓存</span>}
          {blockStats && blockStats.visual > 0 && (
            <span className="bilingual-status-tag is-visual">
              保真嵌入 {blockStats.visual} 处公式/图表
            </span>
          )}
        </div>

        <div className="bilingual-bar-actions">
          {currentTranslation && (
            <div className="bilingual-mode-switch" role="group" aria-label="译文显示模式">
              <button
                type="button"
                className={`bilingual-mode-btn ${displayMode === 'zh' ? 'is-active' : ''}`}
                aria-pressed={displayMode === 'zh'}
                onClick={() => setDisplayMode('zh')}
              >
                纯译文
              </button>
              <button
                type="button"
                className={`bilingual-mode-btn ${displayMode === 'bilingual' ? 'is-active' : ''}`}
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
              className={`bilingual-toggle-btn ${autoFollow ? 'is-active' : ''}`}
              aria-pressed={autoFollow}
              disabled={!pageLocation}
              title="开启后翻页时将自动翻译当前页（默认关闭，仅在需要时触发模型调用）"
              onClick={() => setAutoFollow((prev) => !prev)}
            >
              <AppIcon name="route" size={12} aria-hidden="true" />
              自动跟页
            </button>
          )}

          {/* Optical Comfort & Anti-Fatigue Trigger */}
          <div className="bilingual-optics-anchor" ref={opticsWrapRef}>
            <button
              type="button"
              className={`bilingual-toggle-btn is-optics ${opticsOpen || paperTheme === 'sepia' || focusSpotlight ? 'is-active' : ''}`}
              aria-expanded={opticsOpen}
              aria-haspopup="dialog"
              title="阅读光学：纸墨色温、舒朗行距、PDF 柔光消眩光与段落聚光"
              onClick={() => setOpticsOpen((prev) => !prev)}
            >
              <AppIcon name="eye" size={12} aria-hidden="true" />
              阅读光学
            </button>

            {opticsOpen && (
              <div
                className="bilingual-optics-popover"
                role="dialog"
                aria-label="阅读光学与抗疲劳设置"
              >
                <div className="bilingual-optics-head">
                  <span>阅读光学与长时抗疲劳设置</span>
                  <span className="bilingual-optics-meta">J / K 逐段导读</span>
                </div>

                <div className="bilingual-optics-group">
                  <span className="bilingual-optics-label">纸墨色温（散光防重影调校）</span>
                  <div className="bilingual-theme-grid" role="radiogroup" aria-label="纸墨色温">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={paperTheme === 'light'}
                      className={`bilingual-swatch-btn is-light ${paperTheme === 'light' ? 'is-selected' : ''}`}
                      onClick={() => selectPaperTheme('light')}
                    >
                      <span className="bilingual-swatch-dot is-light" aria-hidden="true" />
                      宣石亮色
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={paperTheme === 'sepia'}
                      className={`bilingual-swatch-btn is-sepia ${paperTheme === 'sepia' ? 'is-selected' : ''}`}
                      onClick={() => selectPaperTheme('sepia')}
                    >
                      <span className="bilingual-swatch-dot is-sepia" aria-hidden="true" />
                      暖羊皮护眼
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={paperTheme === 'dark'}
                      className={`bilingual-swatch-btn is-dark ${paperTheme === 'dark' ? 'is-selected' : ''}`}
                      onClick={() => selectPaperTheme('dark')}
                    >
                      <span className="bilingual-swatch-dot is-dark" aria-hidden="true" />
                      黑曜暗室
                    </button>
                  </div>
                </div>

                <div className="bilingual-optics-group">
                  <span className="bilingual-optics-label">字号与行距密度</span>
                  <div className="bilingual-mode-switch is-full" role="radiogroup" aria-label="字号与行距密度">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={readingDensity === 'compact'}
                      className={`bilingual-mode-btn ${readingDensity === 'compact' ? 'is-active' : ''}`}
                      onClick={() => selectReadingDensity('compact')}
                    >
                      紧凑审校
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={readingDensity === 'standard'}
                      className={`bilingual-mode-btn ${readingDensity === 'standard' ? 'is-active' : ''}`}
                      onClick={() => selectReadingDensity('standard')}
                    >
                      标准
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={readingDensity === 'relaxed'}
                      className={`bilingual-mode-btn ${readingDensity === 'relaxed' ? 'is-active' : ''}`}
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
                    className="bilingual-optics-switch-row"
                    onClick={toggleSoftGlare}
                  >
                    <span>
                      <strong>PDF 原页柔光消眩光</strong>
                      <small>消除左白灯泡与右栏明度断崖</small>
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
                    className="bilingual-optics-switch-row"
                    onClick={toggleFocusSpotlight}
                  >
                    <span>
                      <strong>当前对勘段聚光降噪</strong>
                      <small>弱化非焦点段落防长时串行</small>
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

          {isLoading ? (
            <button type="button" className="btn btn-secondary btn-xs" onClick={cancelInflight}>
              取消
            </button>
          ) : currentTranslation ? (
            canTranslate &&
            pageLocation && (
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => void requestTranslation(pageLocation, { force: true })}
                title="重新解析并翻译本页"
              >
                <AppIcon name="refresh" size={12} aria-hidden="true" />
                重译
              </button>
            )
          ) : (
            currentError &&
            canTranslate &&
            pageLocation && (
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={() => void requestTranslation(pageLocation, { force: true })}
              >
                <AppIcon name="refresh" size={12} aria-hidden="true" />
                重试第 {pageLocation.page} 页
              </button>
            )
          )}
        </div>
      </div>

      <div className="bilingual-scroll">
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
                  <p>{currentError.message}</p>
                  {currentError.retryAfter && (
                    <p className="hint">建议等待约 {currentError.retryAfter} 秒后重试。</p>
                  )}
                </div>
              </div>
              {canTranslate && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void requestTranslation(pageLocation, { force: true })}
                >
                  重新尝试
                </button>
              )}
            </div>
          </div>
        ) : !currentTranslation ? (
          translatedPageCount > 0 ? (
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
                    className={`bilingual-toggle-btn ${autoFollow ? 'is-active' : ''}`}
                    onClick={() => setAutoFollow((prev) => !prev)}
                  >
                    翻页自动跟译
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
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
                  PAGE {String(pageLocation.page).padStart(2, '0')} · VISUAL FIDELITY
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
                    <span>支持纯译文 / 双语对照及暖羊皮散光护眼聚光模式</span>
                  </li>
                </ul>
                {canTranslate ? (
                  <div className="bilingual-empty-cta">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void requestTranslation(pageLocation)}
                    >
                      <AppIcon name="sparkles" size={15} aria-hidden="true" />
                      翻译第 {pageLocation.page} 页
                    </button>
                    <span className="hint">仅在您点击时调用翻译模型；划词可随时离线查词。</span>
                  </div>
                ) : (
                  <p className="hint">
                    当前为只读权限，可自由阅读原版 PDF 与离线划词，暂不可发起整页翻译。
                  </p>
                )}
              </div>
            </div>
          )
        ) : (
          <article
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

              return (
                <div key={`${currentKey}-${block.index}`} className="bilingual-block-wrap">
                  {showColDivider && (
                    <div className="bilingual-col-divider" aria-hidden="true">
                      <span>{block.column === 'left' ? '左栏' : '右栏'}</span>
                    </div>
                  )}

                  <div
                    ref={(el) => {
                      blockNodesRef.current.set(block.index, el)
                    }}
                    className={[
                      'bilingual-block',
                      `is-${block.kind}`,
                      isPinned ? 'is-pinned' : '',
                      isExternalHover ? 'is-linked-hover' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onMouseEnter={() => hoverBlock(block)}
                    onMouseLeave={() => hoverBlock(null)}
                    onClick={() => pinBlock(block)}
                    role="button"
                    tabIndex={0}
                    aria-label={`定位第 ${currentTranslation.page} 页${meta.badge}块 ${block.index + 1}`}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        pinBlock(block)
                      }
                    }}
                  >
                    {isVisual ? (
                      <div className="bilingual-plate">
                        <div className="bilingual-plate-head">
                          <span className="bilingual-plate-badge">{meta.badge}</span>
                          <span className="bilingual-plate-note">{meta.note}</span>
                          <div
                            className="bilingual-plate-actions"
                            onClick={(event) => event.stopPropagation()}
                          >
                            <button
                              type="button"
                              className="bilingual-tool-btn"
                              title="在左侧原文高亮定位"
                              onClick={() => pinBlock(block)}
                            >
                              <AppIcon name="target" size={11} aria-hidden="true" />
                              定位
                            </button>
                            {onAskBlock && (
                              <button
                                type="button"
                                className="bilingual-tool-btn"
                                title="作为选段晶片引用至下方问答，不覆盖草稿"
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
                        <h3 className="bilingual-heading" lang="zh">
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
                        <p className="bilingual-caption" lang="zh">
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
                        <p className="bilingual-reference-text" lang="en">
                          {block.text}
                        </p>
                      </div>
                    ) : (
                      <div className="bilingual-prose-block">
                        <p className="bilingual-zh" lang="zh">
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
                      >
                        <button
                          type="button"
                          className="bilingual-tool-btn"
                          title="在左侧原文高亮定位"
                          onClick={() => pinBlock(block)}
                        >
                          <AppIcon name="target" size={11} aria-hidden="true" />
                          定位
                        </button>
                        <button
                          type="button"
                          className="bilingual-tool-btn"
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
                            className="bilingual-tool-btn"
                            title="作为选段晶片引用至下方问答，不覆盖草稿"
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
                    )}
                  </div>
                </div>
              )
            })}
          </article>
        )}
      </div>

      {inspectBlock && (
        <div
          className="bilingual-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`放大查看第 ${inspectBlock.page} 页${kindMeta(inspectBlock.block.kind).badge}`}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setInspectBlock(null)
          }}
        >
          <div className="bilingual-lightbox-card">
            <header className="bilingual-lightbox-head">
              <span>
                第 {inspectBlock.page} 页 · {kindMeta(inspectBlock.block.kind).badge}原页放大检视
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-xs icon-button"
                aria-label="关闭放大检视"
                onClick={() => setInspectBlock(null)}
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
      )}
    </div>
  )
}
