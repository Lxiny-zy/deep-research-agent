import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { AppIcon } from './AppIcon'
import { Select } from './Select'
import { useReaderOptics, type ReaderOpticsState } from '../hooks/useReaderOptics'
import PdfViewer, {
  type PdfInteractiveBlock,
  type PdfPageLocation,
  type PdfRegionHighlight,
} from './PdfViewer'
import ReaderTranslationPane from './ReaderTranslationPane'
import PanelErrorBoundary from './PanelErrorBoundary'
import ThemeSwitch from './ThemeSwitch'
import '../styles/views/reader-focus.css'

const SPLIT_STORAGE_KEY = 'sr_reader_split_pct'
const DEFAULT_SPLIT_PCT = 54

function isNarrowReaderViewport(): boolean {
  if (typeof window === 'undefined') return false
  if (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 960px)').matches) {
    return true
  }
  return window.innerWidth <= 960
}

function clampSplit(value: number): number {
  return Math.max(38, Math.min(72, Math.round(value)))
}

function readStoredSplit(): number | null {
  try {
    const raw = localStorage.getItem(SPLIT_STORAGE_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? clampSplit(parsed) : null
  } catch {
    return null
  }
}

function writeStoredSplit(value: number | null): void {
  try {
    if (value === null) localStorage.removeItem(SPLIT_STORAGE_KEY)
    else localStorage.setItem(SPLIT_STORAGE_KEY, String(clampSplit(value)))
  } catch {
    /* Storage restricted */
  }
}

/** A standalone dual-pane PDF & visual-fidelity bilingual reader; opening it does not create a research run. */
function ShellOpticsTrigger({ optics }: { optics: ReaderOpticsState }) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent | MouseEvent) => {
      const target = event.target as Node | null
      if (target && wrapRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div className="bilingual-optics-anchor" ref={wrapRef}>
      <button
        type="button"
        className={`reader-tab${open || optics.paperTheme === 'sepia' || optics.pdfSoftGlare ? ' is-active' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="阅读设置：界面主题与 PDF 柔光"
        onClick={() => setOpen((prev) => !prev)}
      >
        <AppIcon name="eye" size={14} aria-hidden="true" />
        阅读设置
      </button>
      {open && (
        <div
          className="bilingual-optics-popover"
          role="dialog"
          aria-label="阅读设置"
        >
          <div className="bilingual-optics-head">
            <span>阅读设置</span>
          </div>
          <div className="bilingual-optics-group">
            <span className="bilingual-optics-label">界面主题</span>
            <ThemeSwitch
              className="bilingual-theme-switch"
              ariaLabel="界面主题"
              theme={optics.paperTheme}
              onChange={optics.selectPaperTheme}
            />
          </div>
          <div className="bilingual-optics-toggles">
            <button
              type="button"
              role="switch"
              aria-checked={optics.pdfSoftGlare}
              className="btn btn-ghost bilingual-optics-switch-row"
              onClick={optics.toggleSoftGlare}
            >
              <span>
                <strong>PDF 原页柔光</strong>
                <small>降低原版 PDF 页面亮度，缓解明暗反差</small>
              </span>
              <span
                className={`bilingual-rect-switch ${optics.pdfSoftGlare ? 'is-on' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default function UploadedPdfReader({
  documentId,
  documents,
  deepReadError,
  onBack,
  onSelect,
  onStartDeepRead,
}: {
  documentId: string
  documents: { id: string; filename: string }[]
  deepReadError?: string | null
  onBack: () => void
  onSelect: (id: string) => void
  onStartDeepRead?: (id: string) => void | Promise<unknown>
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [])
  const unique = Array.from(new Map(documents.map((doc) => [doc.id, doc])).values())
  const name = unique.find((doc) => doc.id === documentId)?.filename

  const [showTranslation, setShowTranslation] = useState(true)
  const optics = useReaderOptics()
  const [splitPct, setSplitPct] = useState<number | null>(readStoredSplit)
  const splitDragRef = useRef<{
    startX: number
    initialPct: number
    width: number
    lastPct: number
    host: HTMLElement
  } | null>(null)
  const [mobileView, setMobileView] = useState<'pdf' | 'translation'>('pdf')
  const [goToPage, setGoToPage] = useState<{ page: number; token: number } | null>(null)
  const goToPageTokenRef = useRef(0)
  const [transferring, setTransferring] = useState(false)
  const transferringRef = useRef(false)
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null)
  const [pageLocation, setPageLocation] = useState<PdfPageLocation | null>(null)
  const [locationError, setLocationError] = useState<string | null>(null)
  const [hoverRegion, setHoverRegion] = useState<PdfRegionHighlight | null>(null)
  const [pinRegion, setPinRegion] = useState<PdfRegionHighlight | null>(null)
  const [interactiveBoxes, setInteractiveBoxes] = useState<{
    page: number
    blocks: PdfInteractiveBlock[]
  } | null>(null)
  const [externalHoverIndex, setExternalHoverIndex] = useState<number | null>(null)
  const [externalPin, setExternalPin] = useState<{
    page: number
    index: number
    token: number
  } | null>(null)
  const pinTokenRef = useRef(0)
  const prevDocumentIdRef = useRef(documentId)

  useEffect(() => {
    if (prevDocumentIdRef.current === documentId) return
    prevDocumentIdRef.current = documentId
    setPageLocation(null)
    setGoToPage(null)
    setLocationError(null)
    setHoverRegion(null)
    setPinRegion(null)
    setInteractiveBoxes(null)
    setExternalHoverIndex(null)
    setExternalPin(null)
  }, [documentId])

  useEffect(() => {
    const onCredentialsCleared = () => {
      setHoverRegion(null)
      setPinRegion(null)
      setInteractiveBoxes(null)
      setExternalHoverIndex(null)
      setExternalPin(null)
    }
    window.addEventListener('dr:credentials-cleared', onCredentialsCleared)
    return () => window.removeEventListener('dr:credentials-cleared', onCredentialsCleared)
  }, [])

  const handleBoxSelect = useCallback(
    (index: number) => {
      if (!pageLocation) return
      pinTokenRef.current += 1
      setExternalPin({ page: pageLocation.page, index, token: pinTokenRef.current })
    },
    [pageLocation],
  )

  const handlePinRegion = useCallback(
    (region: PdfRegionHighlight, intent?: { reveal: boolean }) => {
      setHoverRegion(null)
      setPinRegion(region)
      if (intent?.reveal && isNarrowReaderViewport()) {
        setMobileView('pdf')
      }
    },
    [],
  )

  const handleRequestPage = useCallback(
    (page: number) => {
      if (!pageLocation) return
      const clamped = Math.max(1, Math.min(pageLocation.total, page))
      if (clamped === pageLocation.page) return
      setPageLocation({ ...pageLocation, page: clamped })
      goToPageTokenRef.current += 1
      setGoToPage({ page: clamped, token: goToPageTokenRef.current })
    },
    [pageLocation],
  )

  const handleTransferToDeepRead = useCallback(() => {
    if (transferringRef.current) return
    if (onStartDeepRead) {
      const result = onStartDeepRead(documentId)
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        transferringRef.current = true
        setTransferring(true)
        void (result as Promise<unknown>).finally(() => {
          transferringRef.current = false
          setTransferring(false)
        })
      }
      return
    }
    onBack()
    window.setTimeout(() => {
      document.getElementById('query')?.focus()
    }, 60)
  }, [onStartDeepRead, documentId, onBack])

  const activeRegion =
    hoverRegion &&
    !(
      pinRegion &&
      pinRegion.page === hoverRegion.page &&
      pinRegion.box.every((val, idx) => val === hoverRegion.box[idx])
    )
      ? hoverRegion
      : pinRegion

  const currentSplit = splitPct ?? DEFAULT_SPLIT_PCT

  return (
    <section className="upload-reader" aria-labelledby="upload-reader-title">
      <header className="reader-tabs upload-reader-header">
        <button type="button" className="reader-back" onClick={onBack}>
          <AppIcon name="arrow-left" size={14} aria-hidden="true" /> 返回论文精读
        </button>
        <h1 ref={heading} tabIndex={-1} className="reader-title" id="upload-reader-title">
          PDF 阅读器
        </h1>
        {unique.length > 1 ? (
          <Select
            className="upload-reader-doc-select"
            size="sm"
            aria-label="选择对照阅读的 PDF"
            value={documentId}
            onChange={(event) => onSelect(event.target.value)}
          >
            {unique.map((doc) => (
              <option key={doc.id} value={doc.id}>
                {doc.filename}
              </option>
            ))}
          </Select>
        ) : (
          name && <span className="hint">{name}</span>
        )}
        <div className="upload-reader-header-actions">
          {showTranslation && (
            <div className="segmented segmented-sm reader-mobile-switch" role="group" aria-label="移动端视图切换">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-pressed={mobileView === 'pdf'}
                onClick={() => setMobileView('pdf')}
              >
                原版 PDF
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-pressed={mobileView === 'translation'}
                onClick={() => setMobileView('translation')}
              >
                对照译文
              </button>
            </div>
          )}
          <button
            type="button"
            className={`reader-tab${showTranslation ? ' is-active' : ''}`}
            onClick={() => setShowTranslation((prev) => !prev)}
            title={showTranslation ? '收起对照译文专注原版 PDF' : '展开双栏对照译文'}
          >
            <AppIcon
              name={showTranslation ? 'panel-close' : 'panel-open'}
              size={14}
              aria-hidden="true"
            />
            {showTranslation ? '收起译文' : '对照译文'}
          </button>
          {!showTranslation && <ShellOpticsTrigger optics={optics} />}
          <button
            type="button"
            className="btn btn-primary btn-xs upload-reader-deep-btn"
            disabled={transferring}
            onClick={handleTransferToDeepRead}
            title="携当前已上传 PDF 转入文献精读立项与问答工作台"
          >
            <span>{transferring ? '正在创建精读任务…' : '转入深度精读与问答'}</span>
            <AppIcon
              name={transferring ? 'loader' : 'arrow-right'}
              size={13}
              className={transferring ? 'spin' : ''}
              aria-hidden="true"
            />
          </button>
        </div>
      </header>
      {deepReadError && (
        <div className="alert error" role="alert">
          <AppIcon name="circle-x" size={14} aria-hidden="true" />
          <span>{deepReadError}</span>
        </div>
      )}
      <div
        className={`reader-layout${showTranslation ? ' is-bilingual has-split-spine' : ''}`}
        data-mobile-view={showTranslation ? mobileView : undefined}
        style={
          showTranslation && splitPct !== null
            ? ({ '--reader-split-left': `${splitPct}%` } as CSSProperties)
            : undefined
        }
      >
        <section className="reader-pane" aria-label="PDF 原文">
          <div className="reader-pane-body is-light-table">
            <PanelErrorBoundary label="PDF 阅读器">
              <PdfViewer
                key={documentId}
                runId={null}
                documentId={documentId}
                goToPage={goToPage}
                onPageLocation={setPageLocation}
                onPageLocationError={setLocationError}
                onDocumentLoaded={setPdfDoc}
                activeRegion={showTranslation ? activeRegion : null}
                interactiveBoxes={showTranslation ? interactiveBoxes : null}
                onBoxHover={showTranslation ? setExternalHoverIndex : undefined}
                onBoxSelect={showTranslation ? handleBoxSelect : undefined}
                enableWordLookup
              />
            </PanelErrorBoundary>
          </div>
        </section>

        {showTranslation && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整原文与译文宽度比例"
            aria-valuemin={38}
            aria-valuemax={72}
            aria-valuenow={currentSplit}
            tabIndex={0}
            title="拖拽调整左右栏宽（双击复位默认比例）"
            className="reader-split-divider"
            onDoubleClick={() => {
              setSplitPct(null)
              writeStoredSplit(null)
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              const host = event.currentTarget.closest<HTMLElement>('.reader-layout')
              if (!host || !host.clientWidth) return
              const leftPane = host.querySelector<HTMLElement>('.reader-pane')
              const initialPct = leftPane
                ? clampSplit((100 * leftPane.getBoundingClientRect().width) / host.clientWidth)
                : currentSplit
              splitDragRef.current = {
                startX: event.clientX,
                initialPct,
                width: host.clientWidth,
                lastPct: initialPct,
                host,
              }
              host.dataset.resizing = 'true'
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={(event) => {
              const drag = splitDragRef.current
              if (!drag) return
              const deltaPct = (100 * (event.clientX - drag.startX)) / drag.width
              const next = clampSplit(drag.initialPct + deltaPct)
              if (next !== drag.lastPct) {
                drag.lastPct = next
                drag.host.style.setProperty('--reader-split-left', `${next}%`)
              }
            }}
            onPointerUp={() => {
              const drag = splitDragRef.current
              if (!drag) return
              splitDragRef.current = null
              delete drag.host.dataset.resizing
              setSplitPct(drag.lastPct)
              writeStoredSplit(drag.lastPct)
            }}
            onLostPointerCapture={() => {
              const drag = splitDragRef.current
              if (!drag) return
              splitDragRef.current = null
              delete drag.host.dataset.resizing
              setSplitPct(drag.lastPct)
              writeStoredSplit(drag.lastPct)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === '0') {
                event.preventDefault()
                setSplitPct(null)
                writeStoredSplit(null)
                return
              }
              const next = {
                ArrowLeft: currentSplit - 3,
                ArrowRight: currentSplit + 3,
                Home: 38,
                End: 72,
              }[event.key]
              if (next === undefined) return
              event.preventDefault()
              const clamped = clampSplit(next)
              setSplitPct(clamped)
              writeStoredSplit(clamped)
            }}
          >
            <span className="reader-split-grip" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}

        {showTranslation && (
          <section className="reader-chat" aria-label="原文对照翻译">
            <ReaderTranslationPane
              key={documentId}
              runId={null}
              documentId={documentId}
              pdfDoc={pdfDoc}
              pageLocation={pageLocation}
              locationError={locationError}
              canTranslate
              optics={optics}
              externalHoverIndex={externalHoverIndex}
              externalPin={externalPin}
              onBlockHover={setHoverRegion}
              onBlockPin={handlePinRegion}
              onPageBlocksChange={setInteractiveBoxes}
              onRequestPage={handleRequestPage}
            />
          </section>
        )}
      </div>
    </section>
  )
}
