import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { AppIcon } from './AppIcon'
import PdfViewer, {
  type PdfInteractiveBlock,
  type PdfPageLocation,
  type PdfRegionHighlight,
} from './PdfViewer'
import ReaderTranslationPane from './ReaderTranslationPane'
import PanelErrorBoundary from './PanelErrorBoundary'
import '../styles/views/reader-focus.css'

const SPLIT_STORAGE_KEY = 'sr_reader_split_pct'
const DEFAULT_SPLIT_PCT = 54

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
export default function UploadedPdfReader({
  documentId,
  documents,
  onBack,
  onSelect,
  onStartDeepRead,
}: {
  documentId: string
  documents: { id: string; filename: string }[]
  onBack: () => void
  onSelect: (id: string) => void
  onStartDeepRead?: (id: string) => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [])
  const unique = Array.from(new Map(documents.map((doc) => [doc.id, doc])).values())
  const name = unique.find((doc) => doc.id === documentId)?.filename

  const [showTranslation, setShowTranslation] = useState(true)
  const [splitPct, setSplitPct] = useState<number | null>(readStoredSplit)
  const splitDragRef = useRef<{
    startX: number
    initialPct: number
    width: number
    lastPct: number
    host: HTMLElement
  } | null>(null)
  const [mobileView, setMobileView] = useState<'pdf' | 'translation'>('pdf')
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

  useEffect(() => {
    setPageLocation(null)
    setLocationError(null)
    setHoverRegion(null)
    setPinRegion(null)
    setInteractiveBoxes(null)
    setExternalHoverIndex(null)
    setExternalPin(null)
  }, [documentId])

  const handleBoxSelect = useCallback(
    (index: number) => {
      if (!pageLocation) return
      pinTokenRef.current += 1
      setExternalPin({ page: pageLocation.page, index, token: pinTokenRef.current })
    },
    [pageLocation],
  )

  const handlePinRegion = useCallback((region: PdfRegionHighlight) => {
    setHoverRegion(null)
    setPinRegion(region)
    if (typeof window !== 'undefined' && window.innerWidth <= 960) {
      setMobileView('pdf')
    }
  }, [])

  const handleTransferToDeepRead = useCallback(() => {
    if (onStartDeepRead) {
      onStartDeepRead(documentId)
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
          <select
            className="input"
            aria-label="选择对照阅读的 PDF"
            value={documentId}
            onChange={(event) => onSelect(event.target.value)}
          >
            {unique.map((doc) => (
              <option key={doc.id} value={doc.id}>
                {doc.filename}
              </option>
            ))}
          </select>
        ) : (
          name && <span className="hint">{name}</span>
        )}
        <div className="upload-reader-header-actions">
          {showTranslation && (
            <div className="reader-mobile-switch" role="group" aria-label="移动端视图切换">
              <button
                type="button"
                className={`reader-mobile-switch-btn${mobileView === 'pdf' ? ' is-active' : ''}`}
                aria-pressed={mobileView === 'pdf'}
                onClick={() => setMobileView('pdf')}
              >
                原版 PDF
              </button>
              <button
                type="button"
                className={`reader-mobile-switch-btn${mobileView === 'translation' ? ' is-active' : ''}`}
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
          <button
            type="button"
            className="btn btn-primary btn-xs upload-reader-deep-btn"
            onClick={handleTransferToDeepRead}
            title="携当前已上传 PDF 转入文献精读立项与问答工作台"
          >
            <span>转入深度精读与问答</span>
            <AppIcon name="arrow-right" size={13} aria-hidden="true" />
          </button>
        </div>
      </header>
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
              setSplitPct(drag.lastPct)
              writeStoredSplit(drag.lastPct)
            }}
            onLostPointerCapture={() => {
              const drag = splitDragRef.current
              if (!drag) return
              splitDragRef.current = null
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
              externalHoverIndex={externalHoverIndex}
              externalPin={externalPin}
              onBlockHover={setHoverRegion}
              onBlockPin={handlePinRegion}
              onPageBlocksChange={setInteractiveBoxes}
            />
          </section>
        )}
      </div>
    </section>
  )
}
