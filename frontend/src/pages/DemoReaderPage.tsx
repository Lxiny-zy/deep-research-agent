import '../styles/views/showcase.css'
import '../styles/views/reader-focus.css'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { Link, useParams } from 'react-router-dom'
import { AppIcon } from '../components/AppIcon'
import DemoMasthead from '../components/DemoMasthead'
import { OpticalMark } from '../components/OpticalMark'
import PanelErrorBoundary from '../components/PanelErrorBoundary'
import type {
  PdfInteractiveBlock,
  PdfPageLocation,
  PdfRegionHighlight,
} from '../components/PdfViewer'
import ReaderTranslationPane from '../components/ReaderTranslationPane'
import { useReaderOptics } from '../hooks/useReaderOptics'
import { useSpecularRim } from '../hooks/useSpecularRim'
import {
  FALLBACK_DEMO_CATALOG,
  fetchDemoBilingual,
  fetchDemoCatalog,
  hasDemoBilingualSandbox,
  type DemoBilingualHotspot,
  type DemoBilingualManifest,
  type DemoCatalog,
} from '../lib/demoShowcase'
import { putTranslation, translationKey } from '../lib/readerTranslationCache'

const PdfViewer = lazy(() => import('../components/PdfViewer'))

const SPLIT_STORAGE_KEY = 'sr_reader_split_pct'
const DEFAULT_SPLIT_PCT = 54
const DEFAULT_DOCUMENT_ID = 'demo-dauhst-2205-10102v3'
const DEFAULT_PDF_URL = '/demo/dauhst-excerpt.pdf'
const DEFAULT_SOURCE_SHA256 =
  '83d3ae4bc5e6ae4a6a875491beb2d698636bc7564cdb0b205a27783e3f1b600e'

const DEFAULT_HOTSPOTS: readonly DemoBilingualHotspot[] = [
  {
    id: 'fig1-psnr-flops',
    label: '① p.1 性能-参数总览图 (原 p.1 Fig.1)',
    page: 1,
    originalPage: 1,
    blockIndex: 10,
  },
  {
    id: 'fig2-dauf-hqs',
    label: '② p.2 退化感知展开管线与 HQS 公式 (原 p.3)',
    page: 2,
    originalPage: 3,
    blockIndex: 0,
  },
  {
    id: 'tab1-kaist-benchmark',
    label: '③ p.4 KAIST 10 场景定量三线表 (原 p.6 Tab.1)',
    page: 4,
    originalPage: 6,
    blockIndex: 0,
  },
]

function isNarrowReaderViewport(): boolean {
  if (typeof window === 'undefined') return false
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(max-width: 960px)').matches
  ) {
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

function seedBilingualCache(manifest: DemoBilingualManifest): void {
  for (const page of manifest.pages) {
    putTranslation(
      translationKey(null, manifest.documentId, page.source_sha256, page.page),
      page,
    )
  }
}

export default function DemoReaderPage() {
  const { slug = 'dauhst-reading' } = useParams<{ slug: string }>()
  useSpecularRim({ enabled: true })

  const [catalog, setCatalog] = useState<DemoCatalog>(FALLBACK_DEMO_CATALOG)
  const [manifest, setManifest] = useState<DemoBilingualManifest | null>(null)
  const manifestRef = useRef<DemoBilingualManifest | null>(null)
  manifestRef.current = manifest
  const [bilingualReady, setBilingualReady] = useState(false)
  const [manifestError, setManifestError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  const optics = useReaderOptics()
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
  const [goToPage, setGoToPage] = useState<{ page: number; token: number } | null>(null)
  const goToPageTokenRef = useRef(0)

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
  const hotspotLockRef = useRef<{ targetPage: number; until: number } | null>(null)
  const pendingHotspotRef = useRef<DemoBilingualHotspot | null>(null)

  const supported = hasDemoBilingualSandbox(slug)

  const meta = useMemo(
    () =>
      catalog.items.find((it) => it.slug === slug) ??
      FALLBACK_DEMO_CATALOG.items.find((it) => it.slug === slug) ??
      null,
    [catalog.items, slug],
  )

  useEffect(() => {
    let cancelled = false
    fetchDemoCatalog()
      .then((cat) => {
        if (!cancelled && cat?.items?.length) setCatalog(cat)
      })
      .catch(() => {
        // Fallback catalog is sufficient
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Re-seed translation cache automatically if guest boot getConfig() 401 triggers dr:credentials-cleared
  useEffect(() => {
    const reseed = () => {
      if (manifestRef.current) {
        seedBilingualCache(manifestRef.current)
      }
    }
    window.addEventListener('dr:credentials-cleared', reseed)
    return () => window.removeEventListener('dr:credentials-cleared', reseed)
  }, [])

  useEffect(() => {
    if (!supported) return
    let cancelled = false
    setManifestError(null)
    setBilingualReady(false)

    fetchDemoBilingual(slug)
      .then((loaded) => {
        if (cancelled) return
        manifestRef.current = loaded
        seedBilingualCache(loaded)
        setManifest(loaded)
        setBilingualReady(true)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setManifestError(err instanceof Error ? err.message : '双语对勘数据加载失败')
      })

    return () => {
      cancelled = true
    }
  }, [slug, supported, attempt])

  const handlePageLocation = useCallback((next: PdfPageLocation | null) => {
    if (!next) {
      setPageLocation(null)
      return
    }
    const lock = hotspotLockRef.current
    if (lock && Date.now() < lock.until && next.page !== lock.targetPage) {
      return
    }
    if (lock && next.page === lock.targetPage) {
      hotspotLockRef.current = null
    }
    setPageLocation(next)
  }, [])

  const applyHotspotJump = useCallback(
    (hotspot: DemoBilingualHotspot, activeManifest: DemoBilingualManifest) => {
      const pageData = activeManifest.pages.find((p) => p.page === hotspot.page)
      const block = pageData?.blocks.find((b) => b.index === hotspot.blockIndex)
      const total = pageLocation?.total ?? activeManifest.totalPages
      const sha = pageLocation?.sourceSha256 ?? activeManifest.sourceSha256

      hotspotLockRef.current = {
        targetPage: hotspot.page,
        until: Date.now() + 750,
      }
      setShowTranslation(true)
      setHoverRegion(null)
      setPageLocation({ page: hotspot.page, total, sourceSha256: sha })

      goToPageTokenRef.current += 1
      setGoToPage({ page: hotspot.page, token: goToPageTokenRef.current })

      if (block) {
        pinTokenRef.current += 1
        const token = pinTokenRef.current
        setPinRegion({
          page: hotspot.page,
          box: block.box,
          mode: 'pin',
          token,
        })
        setExternalPin({
          page: hotspot.page,
          index: block.index,
          token,
        })
      }
    },
    [pageLocation?.sourceSha256, pageLocation?.total],
  )

  const handleHotspotClick = useCallback(
    (hotspot: DemoBilingualHotspot) => {
      if (!manifest) {
        pendingHotspotRef.current = hotspot
        return
      }
      applyHotspotJump(hotspot, manifest)
    },
    [manifest, applyHotspotJump],
  )

  useEffect(() => {
    if (manifest && bilingualReady && pendingHotspotRef.current) {
      const queued = pendingHotspotRef.current
      pendingHotspotRef.current = null
      applyHotspotJump(queued, manifest)
    }
  }, [manifest, bilingualReady, applyHotspotJump])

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
      hotspotLockRef.current = {
        targetPage: clamped,
        until: Date.now() + 600,
      }
      setPageLocation({ ...pageLocation, page: clamped })
      goToPageTokenRef.current += 1
      setGoToPage({ page: clamped, token: goToPageTokenRef.current })
    },
    [pageLocation],
  )

  if (!supported) {
    return (
      <div className="demo-page">
        <DemoMasthead
          items={catalog.items}
          currentSlug={meta ? slug : undefined}
          backTo={meta ? `/demo/${slug}` : '/demo'}
          backLabel={meta ? '返回精读报告' : '返回旗舰展厅'}
          templateItem={meta}
        />
        <section className="empty-state specular-card" role="region" aria-label="双语 PDF 对勘沙盒导引">
          <div className="empty-state-icon">
            <AppIcon name="book" size={20} aria-hidden="true" />
          </div>
          <strong className="empty-state-title">该课题暂未附带原版 PDF 双语沙盒</strong>
          <p>
            当前公开免登录原版矢量 PDF 双语裁图对勘沙盒基于 NeurIPS 2022 经典论文{' '}
            <strong>DAUHST (arXiv:2205.10102v3)</strong> 构建，支持 2× 矢量公式/三线表原貌裁图与双向坐标同步。
          </p>
          <div className="empty-state-actions row gap-sm">
            <Link to="/demo/dauhst-reading/read" className="btn btn-primary">
              <AppIcon name="scan-search" size={14} aria-hidden="true" />
              <span>体验 DAUHST 双语 PDF 对勘沙盒</span>
            </Link>
            <Link to={meta ? `/demo/${slug}` : '/demo'} className="btn btn-secondary">
              <AppIcon name="arrow-left" size={14} aria-hidden="true" />
              <span>{meta ? '返回当前课题精读报告' : '返回旗舰展厅'}</span>
            </Link>
          </div>
        </section>
      </div>
    )
  }

  const documentId = manifest?.documentId ?? DEFAULT_DOCUMENT_ID
  const pdfUrl = manifest?.pdfUrl ?? DEFAULT_PDF_URL
  const sourceSha256 = manifest?.sourceSha256 ?? DEFAULT_SOURCE_SHA256
  const hotspots = manifest?.hotspots ?? DEFAULT_HOTSPOTS
  const paperUrl = manifest?.paperUrl ?? 'https://arxiv.org/abs/2205.10102'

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
    <div className="demo-page is-demo-reader">
      <DemoMasthead
        items={catalog.items}
        currentSlug={slug}
        backTo={`/demo/${slug}`}
        backLabel="返回精读报告"
        templateItem={meta}
      />

      <div
        className="demo-hotspot-bar liquid-pill"
        role="region"
        aria-label="开卷双语对勘热区"
      >
        <div className="demo-hotspot-lead">
          <span className="demo-hotspot-badge">开卷双语对勘热区</span>
          <span>
            左栏划选英文术语即享 0-Token 离线学术词典 · 悬停/点击或按 J/K 双向同步高亮 · 原文来自{' '}
            <a href={paperUrl} target="_blank" rel="noreferrer" className="inline-link">
              arXiv:2205.10102v3
            </a>
          </span>
        </div>
        <div className="demo-hotspot-actions">
          {hotspots.map((hotspot, idx) => (
            <button
              key={hotspot.id}
              type="button"
              className={`demo-hotspot-pill${idx === 0 ? ' is-corroborated' : ''}`}
              onClick={() => handleHotspotClick(hotspot)}
            >
              {hotspot.label}
            </button>
          ))}
        </div>
      </div>

      {manifestError && (
        <div className="alert error row between" role="alert">
          <div className="row gap-sm">
            <AppIcon name="circle-x" size={14} aria-hidden="true" />
            <span>双语对勘快照加载异常（{manifestError}）</span>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setAttempt((n) => n + 1)}
          >
            <AppIcon name="refresh" size={13} aria-hidden="true" />
            <span>重试装载</span>
          </button>
        </div>
      )}

      <section
        className="upload-reader demo-bilingual-reader"
        aria-labelledby="demo-bilingual-reader-title"
      >
        <header className="reader-tabs upload-reader-header">
          <span className="reader-bench-kicker" aria-hidden="true">
            <OpticalMark variant="glyph" size={14} />
            双语原页对勘
          </span>
          <h1 className="reader-title" id="demo-bilingual-reader-title">
            {manifest?.title ?? 'DAUHST (NeurIPS 2022 · arXiv:2205.10102v3) 精选 4 页原版矢量对勘节选'}
          </h1>
          <span className="hint">原论文 p.1 / p.3 / p.4 / p.6 矢量节选</span>

          <div className="upload-reader-header-actions">
            {showTranslation && (
              <div
                className="segmented segmented-sm reader-mobile-switch"
                role="group"
                aria-label="移动端视图切换"
              >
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
            <Link
              to={`/demo/${slug}`}
              className="btn btn-secondary btn-xs upload-reader-deep-btn"
            >
              <AppIcon name="book" size={13} aria-hidden="true" />
              <span>查看精读报告</span>
            </Link>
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
              <PanelErrorBoundary label="公开示范 PDF 阅读器">
                <Suspense
                  fallback={
                    <p className="pdf-loading" role="status">
                      <AppIcon name="loader" size={15} className="spin" aria-hidden="true" />
                      正在初始化原版 PDF 渲染引擎…
                    </p>
                  }
                >
                  <PdfViewer
                    key={documentId}
                    runId={null}
                    documentId={documentId}
                    staticPdfUrl={pdfUrl}
                    staticSourceSha256={sourceSha256}
                    goToPage={goToPage}
                    onPageLocation={handlePageLocation}
                    onPageLocationError={setLocationError}
                    onDocumentLoaded={setPdfDoc}
                    activeRegion={showTranslation ? activeRegion : null}
                    interactiveBoxes={showTranslation ? interactiveBoxes : null}
                    onBoxHover={showTranslation ? setExternalHoverIndex : undefined}
                    onBoxSelect={showTranslation ? handleBoxSelect : undefined}
                    enableWordLookup
                    allowModelExplain={false}
                  />
                </Suspense>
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
                pageLocation={bilingualReady ? pageLocation : null}
                locationError={locationError}
                canTranslate={false}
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
    </div>
  )
}
