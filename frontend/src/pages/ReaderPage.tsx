import type { PDFDocumentProxy } from 'pdfjs-dist'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom'
import '../styles/views/dialogue.css'
import '../styles/views/reader-focus.css'
import { getConversation, getReader } from '../api/client'
import { AppIcon } from '../components/AppIcon'
import { Select } from '../components/Select'
import { OpticalMark } from '../components/OpticalMark'
import QaMessageView from '../components/QaMessage'
import QaStreamingAnswer from '../components/QaStreamingAnswer'
import DeferredReportView from '../components/DeferredReportView'
import ReaderTextView from '../components/ReaderTextView'
import ReaderDockBar from '../components/ReaderDockBar'
import ReaderTranslationPane from '../components/ReaderTranslationPane'
import PanelErrorBoundary from '../components/PanelErrorBoundary'
import ThemeSwitch from '../components/ThemeSwitch'
import { ReadingMapPanel } from '../components/runFinishedPanels'
import {
  canLocateReadingAnchor,
  readingNavigation,
  type ReadingNavigation,
} from '../api/readingMap'
import type {
  PdfHighlight,
  PdfInteractiveBlock,
  PdfPageLocation,
  PdfRegionHighlight,
} from '../components/PdfViewer'
import { useProjects } from '../hooks/useLibrary'
import { useReaderOptics, type ReaderOpticsState } from '../hooks/useReaderOptics'
import { useThreadScroll } from '../hooks/useThreadScroll'
import { useConversations } from '../hooks/useConversations'
import { useQaStreamSession } from '../hooks/useQaStreamSession'
import { useRunDetail, useRunDocument } from '../hooks/useRuns'
import { useRunTemplate } from '../hooks/useWorkbench'
import { flattenFindings, reportEvidenceToFindings } from '../lib/evidence'
import { runIncludesHsiTables } from '../lib/hsiTables'
import { parsePageHint } from '../lib/pdfMatch'
import { documentForEvidence } from '../lib/readerDocuments'
import { peekTranslation, translationKey } from '../lib/readerTranslationCache'
import { latestQaContinuation } from '../lib/qaRequest'
import { safeHref } from '../lib/safeHref'
import type {
  QaEvidence,
  QaMessage,
  QaSourceOption,
  ReaderQuestionContext,
  ReaderTranslatedBlock,
} from '../types'
import { PAGE_VOICE } from '../lib/pageVoice'
import { finalProseReview } from '../lib/workbench'

// PDF.js 体积较大，只在打开原文时加载
const PdfViewer = lazy(() => import('../components/PdfViewer'))

function readerReference(context: ReaderQuestionContext) {
  return `第 ${context.page} 页${context.paragraph_index != null ? ` · 段落 #${context.paragraph_index + 1}` : ''}`
}

const SPLIT_STORAGE_KEY = 'sr_reader_split_pct'
const DEFAULT_SPLIT_PCT = 54
const MAX_SELECTED_TRANSLATION = 1000 // 与 qa_reader_focus.ReaderQuestionContext 一致，按 Unicode 码点计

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

function formatBlockReference(kind: ReaderTranslatedBlock['kind'], ordinal: number): string {
  switch (kind) {
    case 'prose':
      return `正文第 ${ordinal} 段`
    case 'heading':
      return `标题第 ${ordinal} 节`
    case 'caption':
      return `图注第 ${ordinal} 条`
    case 'formula':
      return `公式 #${ordinal}`
    case 'figure':
      return `图表 #${ordinal}`
    case 'table':
      return `表格 #${ordinal}`
    case 'reference':
      return `参考文献 #${ordinal}`
  }
}

function isActive(status: string | undefined): boolean {
  return status === 'pending' || status === 'running' || status === 'cancelling'
}

function anchorPreferredPage(
  anchor: ReadingNavigation['anchor'] & { page_hint?: number | null; locator?: string },
): number | null {
  if (
    typeof anchor.page_hint === 'number' &&
    Number.isInteger(anchor.page_hint) &&
    anchor.page_hint >= 1
  ) {
    return anchor.page_hint
  }
  return parsePageHint(anchor.locator)
}

export default function ReaderPage() {
  const { id = '' } = useParams<{ id: string }>()
  return <ReaderWorkspace key={id} id={id} />
}

function ReaderShellOpticsControl({
  optics,
  pushRight,
}: {
  optics: ReaderOpticsState
  pushRight?: boolean
}) {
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
    <div
      className="bilingual-optics-anchor"
      ref={wrapRef}
      style={pushRight ? { marginLeft: 'auto' } : undefined}
    >
      <button
        type="button"
        className={`reader-tab${open || optics.pdfSoftGlare ? ' is-active' : ''}`}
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

function ReaderWorkspace({ id }: { id: string }) {
  const location = useLocation()
  const navigate = useNavigate()
  const access = useOutletContext<{ role: string } | null>()
  const navigation = readingNavigation(
    (location.state as { readingAnchor?: unknown } | null)?.readingAnchor,
  )
  const [navigatedHsiTables] = useState(navigation?.includeHsiTables ?? false)
  // 与任务页同一口径：任务带高光谱领域档案时，报告文档附固定对照表；
  // 其余情况沿用任务页跳转时带来的开关（直接打开本页的历史任务仍为不附表）。
  const runTemplate = useRunTemplate(id)
  const [mapInitialUnit] = useState(navigation?.unitId || '')
  const [mapOpened, setMapOpened] = useState(false)
  const [mapNotice, setMapNotice] = useState('')
  const reader = useQuery({
    queryKey: ['reader', id],
    queryFn: ({ signal }) => getReader(id, signal),
    enabled: Boolean(id),
    retry: false,
    refetchInterval: (query) => (isActive(query.state.data?.status) ? 5000 : false),
  })
  const running = isActive(reader.data?.status)
  const detail = useRunDetail(id, { refetchInterval: running ? 5000 : false })
  const includeHsiTables =
    runIncludesHsiTables(
      detail.data?.intent,
      detail.data?.orchestration?.workflow_name,
      runTemplate.data?.template?.key,
      runTemplate.data?.domain_profile,
    ) || navigatedHsiTables
  const reportDocument = useRunDocument(id, {
    // 等领域档案有了结论再取文档，免得先按「不附表」取到另一个版本。
    enabled: !running && Boolean(detail.data?.report) && !runTemplate.isPending,
    includeHsiTables,
  })
  const projects = useProjects()
  const conversations = useConversations(id, Boolean(id))
  // undefined：沿用最近一次会话；null：用户点了「新对话」，下一问再建
  const [chosen, setChosen] = useState<string | null | undefined>(undefined)
  const conversationId = chosen === undefined ? conversations.data?.[0]?.id : (chosen ?? undefined)
  useEffect(() => {
    // Keep the open thread stable when a background refresh changes ordering.
    if (chosen === undefined && conversations.data.length > 0) setChosen(conversations.data[0].id)
  }, [chosen, conversations.data])
  const conversation = useQuery({
    queryKey: ['qa-conversation', conversationId],
    queryFn: ({ signal }) => getConversation(conversationId as string, signal),
    enabled: Boolean(conversationId),
    refetchInterval: (query) =>
      query.state.data?.messages.some((m) => m.status === 'pending' || m.status === 'running')
        ? 5000
        : false,
  })

  const [withLibrary, setWithLibrary] = useState(false)
  const [projectId, setProjectId] = useState('')
  const [withWeb, setWithWeb] = useState(false)
  const [strictVerification, setStrictVerification] = useState(false)
  const [pane, setPane] = useState<'pdf' | 'report' | 'map'>('pdf')
  useEffect(() => {
    if (pane === 'map' && !reportDocument.data?.content_version) setPane('pdf')
  }, [pane, reportDocument.data?.content_version])
  const [documentId, setDocumentId] = useState<string>()
  const [highlight, setHighlight] = useState<PdfHighlight | null>(null)

  const {
    draft,
    setDraft,
    pending,
    streamingAnswer,
    activity,
    activeRequestId,
    activeVerification,
    activeReaderContext,
    ask,
    stop,
    resumeRef,
    revisionRef,
    recoveryRef,
    targetRef,
    cancelledByUser,
    resetSession,
  } = useQaStreamSession({
    conversationId,
    draftKey: conversationId ? `conversation:${conversationId}` : `new:${id}`,
    runId: id,
    messages: conversation.data?.messages,
    resolveScope: () => {
      const sources: QaSourceOption[] = []
      if (withLibrary) sources.push('library')
      if (withWeb) sources.push('web')
      return {
        sources,
        projectId: withLibrary ? projectId : undefined,
        answerMode: strictVerification ? 'verified' : 'direct',
      }
    },
    onConversationCreated: (target, { moveTo }) => {
      moveTo(`conversation:${target}`)
      setChosen(target)
    },
  })

  const documents = useMemo(() => reader.data?.documents ?? [], [reader.data?.documents])
  const current = useMemo(
    () =>
      documents.find((item) => item.id === documentId) ??
      documents.find((item) => item.pdf) ??
      documents[0],
    [documents, documentId],
  )
  const documentsRef = useRef(documents)
  documentsRef.current = documents
  const currentRef = useRef(current)
  currentRef.current = current
  const sourceId = current?.id
  const [missingPdf, setMissingPdf] = useState<string>()
  const useFrozenPassages = current?.kind === 'attachment' && current.pdf && missingPdf === sourceId
  const showPdf = current?.pdf && !useFrozenPassages
  const [visiblePage, setVisiblePage] = useState<{ id: string; location: PdfPageLocation } | null>(null)
  const pdfLocation = visiblePage && visiblePage.id === sourceId ? visiblePage.location : null
  const receivePage = useCallback((location: PdfPageLocation | null) => {
    if (sourceId && currentRef.current?.id === sourceId) setVisiblePage(location ? { id: sourceId, location } : null)
  }, [sourceId])
  const [pdfLocationError, setPdfLocationError] = useState<string | null>(null)
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null)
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
  const externalPinTokenRef = useRef(0)
  const [widePdf, setWidePdf] = useState(false)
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
  const [dockOpen, setDockOpen] = useState(false)
  const [dockShare, setDockShare] = useState<number | null>(null)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [wholePaper, setWholePaper] = useState(false)
  const [selectedPassage, setSelectedPassage] = useState<{
    document_id: string
    source_sha256: string
    page: number
    paragraph_index: number
    ordinal: number
    refLabel: string
    previewQuote?: string
    layout_sha256?: string
    selected_translation?: string
  } | null>(null)
  const questionInput = useRef<HTMLTextAreaElement>(null)
  const pdfFocus = Boolean(showPdf) && pane === 'pdf' && access?.role !== 'reader'
  const showBilingualPane = pdfFocus
  const showSplitSpine = pdfFocus && !widePdf
  const currentSplit = splitPct ?? DEFAULT_SPLIT_PCT
  const activeRegion =
    hoverRegion &&
    !(
      pinRegion &&
      pinRegion.page === hoverRegion.page &&
      pinRegion.box.every((val, idx) => val === hoverRegion.box[idx])
    )
      ? hoverRegion
      : pinRegion
  useEffect(() => {
    if (pdfFocus && (ask.isError || Boolean(pending))) setDockOpen(true)
  }, [pdfFocus, ask.isError, pending])
  const activePassage =
    pdfFocus && !wholePaper && selectedPassage && current && selectedPassage.document_id === current.id
      ? selectedPassage
      : null
  const pageContext: ReaderQuestionContext | null = pdfFocus && current && pdfLocation && !pdfLocationError
    ? { document_id: current.id, source_sha256: pdfLocation.sourceSha256, page: pdfLocation.page } : null
  const questionContext: ReaderQuestionContext | null = pdfFocus && !wholePaper
    ? activePassage
      ? {
          document_id: activePassage.document_id,
          source_sha256: activePassage.source_sha256,
          page: activePassage.page,
          paragraph_index: activePassage.paragraph_index,
          ...(activePassage.layout_sha256 ? { layout_sha256: activePassage.layout_sha256 } : {}),
          ...(activePassage.selected_translation
            ? { selected_translation: activePassage.selected_translation }
            : {}),
        }
      : pageContext
    : null
  const contextReady = !pdfFocus || wholePaper || Boolean(questionContext)
  const reference = activePassage
    ? `第 ${activePassage.page} 页 · ${activePassage.refLabel}`
    : questionContext
      ? readerReference(questionContext)
      : wholePaper || !pdfFocus
        ? '本论文'
        : '本页尚未定位'
  const scopeSummary = useMemo(() => {
    const parts = [strictVerification ? '循证核验' : '快速回答']
    if (withLibrary) parts.push('资料库')
    if (withWeb) parts.push('联网')
    return parts.join(' · ')
  }, [strictVerification, withLibrary, withWeb])
  const resetReaderReference = useCallback(() => {
    setWholePaper(false)
    setSelectedPassage(null)
    setVisiblePage(null)
    setGoToPage(null)
    setPdfLocationError(null)
    setHoverRegion(null)
    setPinRegion(null)
    setInteractiveBoxes(null)
    setExternalHoverIndex(null)
    setExternalPin(null)
  }, [])
  const showSavedPassages = useCallback(() => {
    if (!sourceId || currentRef.current?.id !== sourceId) return
    resetReaderReference()
    setMissingPdf(sourceId)
  }, [sourceId, resetReaderReference])
  const handleRequestPage = useCallback(
    (page: number) => {
      if (!sourceId || !pdfLocation) return
      const clamped = Math.max(1, Math.min(pdfLocation.total, page))
      if (clamped === pdfLocation.page) return
      setVisiblePage({
        id: sourceId,
        location: { ...pdfLocation, page: clamped },
      })
      goToPageTokenRef.current += 1
      setGoToPage({ page: clamped, token: goToPageTokenRef.current })
    },
    [sourceId, pdfLocation],
  )
  useEffect(() => {
    window.addEventListener('dr:credentials-cleared', resetReaderReference)
    return () => window.removeEventListener('dr:credentials-cleared', resetReaderReference)
  }, [resetReaderReference])
  const handlePdfBoxSelect = useCallback(
    (index: number) => {
      if (!pdfLocation) return
      externalPinTokenRef.current += 1
      setExternalPin({ page: pdfLocation.page, index, token: externalPinTokenRef.current })
    },
    [pdfLocation],
  )
  const handleTranslationPin = useCallback(
    (region: PdfRegionHighlight, intent?: { reveal: boolean }) => {
      setHoverRegion(null)
      setPinRegion(region)
      if (intent?.reveal && isNarrowReaderViewport()) {
        setMobileView('pdf')
      }
    },
    [],
  )
  const handleAskBlock = useCallback(
    (block: ReaderTranslatedBlock, page: number, layoutDigest?: string, selected?: string) => {
      const currentDoc = currentRef.current
      const sha = pdfLocation?.sourceSha256
      if (!currentDoc || !sha) return
      const cachedPage = peekTranslation(translationKey(id, currentDoc.id, sha, page))
      const ordinal = cachedPage
        ? Math.max(
            1,
            cachedPage.blocks.filter((b) => b.kind === block.kind && b.index <= block.index).length,
          )
        : 1
      const selectedTrimmed = selected?.trim() ?? ''
      const quote = selectedTrimmed || (block.translated?.trim() ?? '')
      const fits = quote.length > 0 && Array.from(quote).length <= MAX_SELECTED_TRANSLATION
      setWholePaper(false)
      setSelectedPassage({
        document_id: currentDoc.id,
        source_sha256: sha,
        page,
        paragraph_index: block.index,
        ordinal,
        refLabel: formatBlockReference(block.kind, ordinal),
        ...(quote ? { previewQuote: quote } : {}),
        ...(layoutDigest ? { layout_sha256: layoutDigest } : {}),
        ...(fits ? { selected_translation: quote } : {}),
      })
      setPinRegion({
        page,
        box: block.box,
        mode: 'pin',
        token: Date.now(),
      })
      window.setTimeout(() => questionInput.current?.focus({ preventScroll: true }), 40)
    },
    [id, pdfLocation?.sourceSha256],
  )
  const projectList = projects.data ?? []
  const libraryReady = !withLibrary || Boolean(projectId)
  const paperReady = reader.data?.status === 'done' || reader.data?.status === 'needs_review'
  const historyReady = conversationId
    ? Boolean(conversation.data) && !conversation.isError
    : !conversations.isError && !conversations.isLoading
  const canAsk = access?.role !== 'reader' && paperReady && reader.data?.can_ask === true && historyReady
  const consumedNavigation = useRef('')
  useEffect(() => {
    if (!navigation || consumedNavigation.current === location.key || !reader.data || !detail.data)
      return
    if (!reportDocument.data && !reportDocument.isError && detail.data.report) return
    consumedNavigation.current = location.key
    const target = reader.data.documents.find(
      (item) => item.id === navigation.anchor.document_id && item.pdf,
    )
    if (
      navigation.runId !== id ||
      navigation.documentVersion !== reportDocument.data?.content_version
    ) {
      setHighlight(null)
      setMapNotice('报告版本已变化，请重新选择当前版本的原文依据。')
    } else if (!target) {
      setHighlight(null)
      setMapNotice('这条依据没有可确认的原版 PDF，请查看来源记录。')
    } else {
      setDocumentId(target.id)
      setPane('pdf')
      setMapNotice('')
      const preferredPage = anchorPreferredPage(navigation.anchor)
      setHighlight((previous) => ({
        quote: navigation.anchor.quote,
        ...(preferredPage ? { preferredPage } : {}),
        token: (previous?.token ?? 0) + 1,
      }))
    }
    // Quotes stay out of URLs and are removed from navigation state after use.
    navigate(location.pathname + location.search, { replace: true, state: null })
  }, [
    navigation,
    location.key,
    location.pathname,
    location.search,
    reader.data,
    detail.data,
    reportDocument.data,
    reportDocument.isError,
    id,
    navigate,
  ])

  const messages = useMemo(
    () =>
      (conversation.data?.messages ?? []).filter(
        (m) => !activeRequestId || m.request_id !== activeRequestId,
      ),
    [conversation.data?.messages, activeRequestId],
  )
  const thread = useThreadScroll(
    conversationId ?? id,
    `${messages.length}:${streamingAnswer.length}:${pending ?? ''}`,
  )

  function submit() {
    const value = draft.trim()
    if (!value || ask.isPending || !libraryReady || !canAsk || !contextReady) return
    const frozenContext = questionContext
    setDockOpen(true)
    setOptionsOpen(false)
    setDraft('')
    setSelectedPassage(null)
    thread.jumpToLatest()
    ask.mutate(frozenContext ? { text: value, readerContext: frozenContext } : value)
  }

  const allMessages = useMemo(() => conversation.data?.messages ?? [], [conversation.data?.messages])
  const allMessagesRef = useRef(allMessages)
  allMessagesRef.current = allMessages
  const askPendingRef = useRef(ask.isPending)
  askPendingRef.current = ask.isPending
  const askMutate = ask.mutate
  const stopMutate = stop.mutate

  const handleReconnect = useCallback(
    (message: QaMessage) => {
      if (!askPendingRef.current) {
        resumeRef.current = message
        askMutate(message.query)
      }
    },
    [askMutate, resumeRef],
  )
  const handleStopMessage = useCallback(
    (message: QaMessage) => {
      const target = conversationId || targetRef.current
      if (target && message.request_id) {
        stopMutate({ conversationId: target, requestId: message.request_id })
      }
    },
    [conversationId, stopMutate, targetRef],
  )
  const handleResumeMessage = useCallback(
    (message: QaMessage) => {
      if (
        !askPendingRef.current &&
        message.recovery?.available &&
        !latestQaContinuation(message.id, allMessagesRef.current)
      ) {
        recoveryRef.current = message
        askMutate(message.request_payload?.query ?? message.query)
      }
    },
    [askMutate, recoveryRef],
  )
  const handleReviseMessage = useCallback(
    (message: QaMessage) => {
      if (!askPendingRef.current) {
        revisionRef.current = message
        askMutate(message.query)
      }
    },
    [askMutate, revisionRef],
  )

  const locate = useCallback((evidence: QaEvidence) => {
    const target =
      documentForEvidence(evidence.source_url, documentsRef.current) ?? currentRef.current
    if (target) setDocumentId(target.id)
    setPane('pdf')
    const preferredPage = parsePageHint(
      (evidence as { locator?: string }).locator,
      evidence.source_reference,
      evidence.source_title,
      evidence.source_url,
    )
    setHighlight((previous) => ({
      quote: evidence.evidence_quote,
      ...(preferredPage ? { preferredPage } : {}),
      token: (previous?.token ?? 0) + 1,
    }))
  }, [])

  const locateReading = useCallback((anchor: ReadingNavigation['anchor']) => {
    const target = documentsRef.current.find((item) => item.id === anchor.document_id && item.pdf)
    if (!target || !canLocateReadingAnchor(anchor)) {
      setHighlight(null)
      setMapNotice('这条依据不能可靠定位到原版 PDF，请查看来源记录。')
      return
    }
    setDocumentId(target.id)
    setPane('pdf')
    setMapNotice('')
    const preferredPage = anchorPreferredPage(anchor)
    setHighlight((previous) => ({
      quote: anchor.quote,
      ...(preferredPage ? { preferredPage } : {}),
      token: (previous?.token ?? 0) + 1,
    }))
  }, [])

  const report = detail.data?.report
  const evidenceFindings = useMemo(
    () =>
      reportDocument.data?.evidence?.length
        ? reportEvidenceToFindings(reportDocument.data.evidence)
        : flattenFindings(detail.data?.results),
    [reportDocument.data?.evidence, detail.data?.results],
  )
  const citations = useMemo(() => report?.citations ?? [], [report?.citations])

  if (reader.isError) {
    return (
      <section className="empty-state" role="alert">
        <h1 className="empty-state-title">无法打开论文精读视图</h1>
        <p className="hint">任务不存在，或你没有查看它的权限。</p>
        <Link className="btn btn-secondary" to="/history">
          返回任务记录
        </Link>
      </section>
    )
  }
  return (
    <div
      className={`reader-layout${showSplitSpine ? ' has-split-spine' : ''}`}
      data-pdf-focus={pdfFocus ? 'true' : undefined}
      data-dock-open={pdfFocus && dockOpen ? 'true' : undefined}
      data-wide-pdf={showBilingualPane && widePdf ? 'true' : undefined}
      data-mobile-view={showBilingualPane ? mobileView : undefined}
      style={{
        ...(pdfFocus && dockShare !== null ? { '--reader-dock-size': `${dockShare}%` } : {}),
        ...(showSplitSpine && splitPct !== null ? { '--reader-split-left': `${splitPct}%` } : {}),
      } as CSSProperties}
    >
      <section className="reader-pane" aria-label="原文与精读报告">
        <div
          className="reader-tabs"
          role="tablist"
          aria-label="原文与报告视图"
          onKeyDown={(event) => {
            if (
              !(event.target instanceof HTMLElement) ||
              event.target.getAttribute('role') !== 'tab'
            )
              return
            const tabs = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
            )
            const position = tabs.indexOf(event.target as HTMLButtonElement)
            let next = position
            if (event.key === 'ArrowRight') next = (position + 1) % tabs.length
            else if (event.key === 'ArrowLeft') next = (position + tabs.length - 1) % tabs.length
            else if (event.key === 'Home') next = 0
            else if (event.key === 'End') next = tabs.length - 1
            else return
            event.preventDefault()
            tabs[next]?.focus()
            tabs[next]?.click()
          }}
        >
          <span className="reader-bench-kicker" aria-hidden="true">
            <OpticalMark variant="glyph" size={14} />
            文献精读
          </span>
          <button
            type="button"
            role="tab"
            aria-selected={pane === 'pdf'}
            id="reader-tab-pdf"
            aria-controls="reader-panel-pdf"
            tabIndex={pane === 'pdf' ? 0 : -1}
            className={`reader-tab${pane === 'pdf' ? ' is-active' : ''}`}
            onClick={() => setPane('pdf')}
          >
            <AppIcon name="file" size={14} aria-hidden="true" />
            原文
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={pane === 'report'}
            id="reader-tab-report"
            aria-controls="reader-panel-report"
            tabIndex={pane === 'report' ? 0 : -1}
            className={`reader-tab${pane === 'report' ? ' is-active' : ''}`}
            onClick={() => { resetReaderReference(); setPane('report') }}
          >
            <AppIcon name="book" size={14} aria-hidden="true" />
            精读报告
          </button>
          {reportDocument.data?.content_version && (
            <button
              type="button"
              role="tab"
              aria-selected={pane === 'map'}
              id="reader-tab-map"
              aria-controls="reader-panel-map"
              tabIndex={pane === 'map' ? 0 : -1}
              className={`reader-tab reader-tab-map${pane === 'map' ? ' is-active' : ''}`}
              onClick={() => {
                resetReaderReference()
                setPane('map')
                setMapOpened(true)
                setHighlight(null)
                setMapNotice('')
              }}
            >
              <AppIcon name="scan-search" size={14} aria-hidden="true" />
              阅读导览
            </button>
          )}
          {pane === 'pdf' && documents.length > 1 && (
            <Select
              className="reader-doc-select"
              size="sm"
              aria-label="选择论文"
              value={current?.id ?? ''}
              onChange={(event) => {
                resetReaderReference()
                setDocumentId(event.target.value)
                setHighlight(null)
              }}
            >
              {documents.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </Select>
          )}
          {showBilingualPane && (
            <button
              type="button"
              className={`reader-tab reader-wide-toggle${widePdf ? ' is-active' : ''}`}
              style={documents.length <= 1 ? { marginLeft: 'auto' } : undefined}
              onClick={() => setWidePdf((value) => !value)}
              title={widePdf ? '恢复双栏对照视图' : '收起右侧译文，专注阅读原版 PDF（保留底部页边问答）'}
            >
              <AppIcon name={widePdf ? 'panel-open' : 'panel-close'} size={14} aria-hidden="true" />
              {widePdf ? '恢复对照' : '宽幅原文'}
            </button>
          )}
          {pane === 'pdf' && showPdf && (!showBilingualPane || widePdf) && (
            <ReaderShellOpticsControl
              optics={optics}
              pushRight={!showBilingualPane && documents.length <= 1}
            />
          )}
        </div>

        {mapNotice && (
          <p className="reader-note reader-map-banner hint" role="status">
            {mapNotice}
          </p>
        )}

        <div
          className="reader-pane-body is-light-table"
          role="tabpanel"
          hidden={pane !== 'pdf'}
          id="reader-panel-pdf"
          aria-labelledby="reader-tab-pdf"
          tabIndex={0}
        >
          {!current ? (
            <p className="reader-note hint">
              {reader.isLoading ? '正在读取任务…' : '这次任务没有可查看的论文。'}
            </p>
          ) : showPdf ? (
            <PanelErrorBoundary key={current.id} label="PDF 阅读器">
              <Suspense
                fallback={
                  <p className="pdf-loading" role="status">
                    <AppIcon name="loader" size={15} className="spin" aria-hidden="true" />
                    正在准备阅读器…
                  </p>
                }
              >
                <PdfViewer
                  key={current.id}
                  runId={id}
                  documentId={current.id}
                  onPdfUnavailable={current.kind === 'attachment' ? showSavedPassages : undefined}
                  highlight={highlight}
                  goToPage={showBilingualPane ? goToPage : null}
                  onPageLocation={showBilingualPane ? receivePage : undefined}
                  onPageLocationError={showBilingualPane ? setPdfLocationError : undefined}
                  onDocumentLoaded={showBilingualPane ? setPdfDoc : undefined}
                  activeRegion={showBilingualPane ? activeRegion : null}
                  interactiveBoxes={showBilingualPane ? interactiveBoxes : null}
                  onBoxHover={showBilingualPane ? setExternalHoverIndex : undefined}
                  onBoxSelect={showBilingualPane ? handlePdfBoxSelect : undefined}
                  enableWordLookup={Boolean(current?.pdf) && pane === 'pdf'}
                  allowModelExplain={access?.role !== 'reader'}
                />
              </Suspense>
            </PanelErrorBoundary>
          ) : id ? (
            <ReaderTextView
              key={current.id}
              runId={id}
              documentId={current.id}
              highlight={highlight}
              note={current.note}
              url={current.url}
              pdfUnavailable={useFrozenPassages}
            />
          ) : (
            <div className="reader-note">
              <p className="hint">{current.note || '这份论文没有可显示的原版 PDF。'}</p>
              {safeHref(current.url) && (
                <a
                  className="btn btn-secondary btn-sm"
                  href={safeHref(current.url)!}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <AppIcon name="external" size={14} aria-hidden="true" />
                  在原网站打开
                </a>
              )}
            </div>
          )}
        </div>

        <div
          className="reader-pane-body"
          role="tabpanel"
          hidden={pane !== 'report'}
          id="reader-panel-report"
          aria-labelledby="reader-tab-report"
          tabIndex={0}
        >
          {pane === 'report' &&
            (report?.markdown ? (
              <div className="reader-report">
                <DeferredReportView
                  bibliography={reportDocument.data?.bibliography}
                  markdown={report.markdown}
                  streaming={false}
                  findings={evidenceFindings}
                  citations={citations}
                  finalReview={finalProseReview(detail.data)}
                />
              </div>
            ) : (
              <p className="reader-note hint">
                {running ? '精读报告还在撰写，写好后会出现在这里。' : '这次任务没有生成精读报告。'}
              </p>
            ))}
        </div>

        <div
          className="reader-pane-body is-reading-map"
          role="tabpanel"
          hidden={pane !== 'map'}
          id="reader-panel-map"
          aria-labelledby="reader-tab-map"
          tabIndex={0}
        >
          {mapOpened && reportDocument.data?.content_version && (
            <Suspense
              fallback={
                <p className="reader-note hint" role="status">
                  <AppIcon name="loader" size={14} className="spin" aria-hidden="true" />
                  正在载入阅读导览…
                </p>
              }
            >
              <ReadingMapPanel
                runId={id}
                documentVersion={reportDocument.data.content_version}
                includeHsiTables={includeHsiTables}
                embedded
                active={pane === 'map'}
                initialUnitId={mapInitialUnit}
                onLocate={locateReading}
                onClearLocate={() => {
                  setHighlight(null)
                  setMapNotice('')
                }}
                onRefreshVersion={() => {
                  void reportDocument.refetch()
                }}
              />
            </Suspense>
          )}
        </div>
      </section>

      {showSplitSpine && (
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

      <section className="reader-chat" aria-label={pdfFocus ? '原文对照翻译与问答' : '论文对话'}>
        <div className="reader-context-surface">
        <header className="reader-head">
          <div className="reader-head-bar">
            <Link className="reader-back" to={`/runs/${encodeURIComponent(id)}`}>
              <AppIcon name="arrow-left" size={14} aria-hidden="true" />
              返回任务
            </Link>
            {showBilingualPane && (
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
            <span className="reader-kicker" aria-hidden="true">
              {showBilingualPane ? '§ 对照译注' : '§ 校勘批注'}
            </span>
          </div>
          <h1 className="reader-title">{current?.title || detail.data?.query || '论文精读'}</h1>
          <p className="reader-verse">{PAGE_VOICE.reader.verse}</p>
          {!showBilingualPane && <p className="hint">围绕当前论文提问，或按需加入资料库与联网来源。</p>}
        </header>
        {showBilingualPane && current && (
          <ReaderTranslationPane
            key={current.id}
            runId={id}
            documentId={current.id}
            pdfDoc={pdfDoc}
            pageLocation={pdfLocation}
            locationError={pdfLocationError}
            canTranslate={access?.role !== 'reader'}
            optics={optics}
            externalHoverIndex={externalHoverIndex}
            externalPin={externalPin}
            onBlockHover={setHoverRegion}
            onBlockPin={handleTranslationPin}
            onPageBlocksChange={setInteractiveBoxes}
            onAskBlock={canAsk ? handleAskBlock : undefined}
            onRequestPage={handleRequestPage}
          />
        )}
        </div>

        <section className="reader-ai-dock" aria-label="论文问答" onKeyDown={event => {
          if (event.key !== 'Escape' || !pdfFocus || (!dockOpen && !optionsOpen) || event.defaultPrevented) return
          event.preventDefault()
          setOptionsOpen(false)
          setDockOpen(false)
          questionInput.current?.focus({ preventScroll: true })
        }}>
          {pdfFocus && <ReaderDockBar open={dockOpen} onOpen={open => { setDockOpen(open); setOptionsOpen(false) }}
            share={dockShare} onShare={setDockShare} options={optionsOpen} onOptions={() => {
              setOptionsOpen(!optionsOpen)
              if (!optionsOpen) setDockOpen(true)
            }} reference={reference} scopeLabel={scopeSummary} />}

        <div className="reader-conversations" hidden={pdfFocus && !optionsOpen}>
          <label htmlFor="reader-conversation">论文对话</label>
          <Select
            id="reader-conversation"
            size="sm"
            value={conversationId ?? ''}
            disabled={ask.isPending || conversations.isLoading}
            onChange={(event) => {
              resetSession()
              setChosen(event.target.value || null)
            }}
          >
            <option value="">新对话</option>
            {conversationId && !conversations.data.some((item) => item.id === conversationId) && (
              <option value={conversationId}>{conversation.data?.title || '当前对话'}</option>
            )}
            {conversations.data.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title || '未命名对话'} · {item.message_count} 轮
              </option>
            ))}
          </Select>
          {conversations.hasNextPage && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={conversations.isFetchingNextPage}
              onClick={() => void conversations.fetchNextPage()}
            >
              {conversations.isFetchingNextPage ? '加载中…' : '更早对话'}
            </button>
          )}
        </div>

        <div className="reader-thread" id="reader-question-history" ref={thread.threadRef} onScroll={thread.onScroll} hidden={pdfFocus && !dockOpen}>
          <div className="thread-content" ref={thread.contentRef}>
            {conversation.isLoading && conversationId && <p role="status">正在加载对话…</p>}
            {(conversation.isError || conversations.isError) && (
              <div className="alert error" role="alert">
                <p>历史对话加载失败，请重新加载后继续。</p>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    if (conversationId) void conversation.refetch()
                    void conversations.refetch()
                  }}
                >
                  重新加载
                </button>
              </div>
            )}
            {messages.length === 0 &&
              !pending &&
              !conversation.isLoading &&
              !conversation.isError &&
              !conversations.isError && (
                <div className="reader-empty">
                  <div className="reader-empty-mark" aria-hidden="true">
                    <OpticalMark variant="glyph" size={22} />
                  </div>
                  <p className="hint">
                    可以问方法细节、实验设置、结论依据，比如「表 2 的对比基线是怎么选的？」
                  </p>
                </div>
              )}
            {messages.map((message) => (
              <QaMessageView
                key={message.id}
                message={message}
                readerReference={message.request_payload?.reader_context ? readerReference(message.request_payload.reader_context) : undefined}
                continuationStatus={
                  latestQaContinuation(message.id, allMessages)?.status
                }
                onLocate={locate}
                onReconnect={handleReconnect}
                revisionPending={ask.isPending}
                onStop={handleStopMessage}
                stopping={stop.isPending}
                onResume={handleResumeMessage}
                onRevise={handleReviseMessage}
              />
            ))}
            {pending && (
              <article className="qa-turn is-pending">
                <div className="qa-question">
                  <div className="qa-question-rubric">
                    <span className="qa-question-index" aria-hidden="true">
                      § 问 · {String(messages.length + 1).padStart(2, '0')}
                    </span>
                    <span
                      className={`qa-mode-stamp ${activeVerification ? 'is-verified' : 'is-direct'}`}
                      aria-hidden="true"
                    >
                      {activeVerification ? '循证核验' : '快速回答'}
                    </span>
                    {activeRequestId && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm qa-stop-btn"
                        disabled={stop.isPending}
                        onClick={() => {
                          const target = targetRef.current || conversationId
                          if (target)
                            stop.mutate({ conversationId: target, requestId: activeRequestId })
                        }}
                      >
                        <AppIcon name="stop" size={13} aria-hidden="true" />
                        {stop.isPending ? '正在停止…' : '停止本轮'}
                      </button>
                    )}
                  </div>
                  {activeReaderContext && <p className="reader-answer-reference">本轮参考：{readerReference(activeReaderContext)}</p>}
                  <p className="qa-question-text">{pending}</p>
                </div>
                <QaStreamingAnswer
                  text={streamingAnswer}
                  waiting={activeVerification ? '正在准备核验材料…' : '正在根据原文回答…'}
                  activity={activity}
                  requiresVerification={activeVerification}
                />
              </article>
            )}
            {stop.isError && (
              <p role="alert" className="error-text">
                {stop.error instanceof Error ? stop.error.message : '停止请求失败，请重试。'}
              </p>
            )}
            {ask.isError && !cancelledByUser.current && (
              <div className="alert error" role="alert">
                <AppIcon name="circle-x" size={14} aria-hidden="true" />
                {ask.error instanceof Error ? ask.error.message : '提问失败'}
              </div>
            )}
          </div>
        </div>
        {thread.showLatest && (!pdfFocus || dockOpen) && (
          <button
            type="button"
            className="btn btn-secondary btn-sm thread-latest"
            onClick={thread.jumpToLatest}
          >
            回到最新回答
          </button>
        )}

        <form
          className="reader-composer"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <label className="visually-hidden" htmlFor="reader-input">
            向这篇论文提问
          </label>
          {activePassage && (
            <div className="reader-selection-chip-bar">
              <span className="reader-selection-chip">
                <span className="reader-selection-chip-label">
                  引用：第 {activePassage.page} 页 · {activePassage.refLabel}
                </span>
                <button
                  type="button"
                  className="reader-selection-chip-remove"
                  aria-label="移除选段引用"
                  title="移除选段引用，恢复整页参考"
                  onClick={() => setSelectedPassage(null)}
                >
                  <AppIcon name="x" size={12} aria-hidden="true" />
                </button>
              </span>
              {activePassage.previewQuote && (
                <p className="reader-pinned-text" title={activePassage.previewQuote}>
                  「{activePassage.previewQuote}」
                </p>
              )}
            </div>
          )}
          <div className="reader-prompt-line">
          <textarea
            id="reader-input"
            ref={questionInput}
            className="qa-input"
            rows={pdfFocus ? 1 : 2}
            maxLength={2000}
            value={draft}
            disabled={!canAsk}
            placeholder="问这篇论文…"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                (!event.shiftKey || event.metaKey || event.ctrlKey) &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                submit()
              }
            }}
          />
          <button type="submit" className="btn btn-primary btn-sm qa-shutter-btn"
            disabled={ask.isPending || !draft.trim() || !libraryReady || !canAsk || !contextReady}>
            <AppIcon name={ask.isPending ? 'loader' : 'arrow-right'} size={15}
              className={ask.isPending ? 'spin' : ''} aria-hidden="true" />提问
          </button>
          </div>
          {pdfFocus && !contextReady && <p className="hint reader-context-status">
            {pdfLocationError ? '无法核对原页。' : '正在定位原页。'}
            <button type="button" className="reader-back" onClick={() => setWholePaper(true)}>改问整篇论文</button>
          </p>}
          <div className="reader-capsule-dock" hidden={pdfFocus && !optionsOpen}>
            <fieldset className="reader-scope">
              <legend>本轮参考</legend>
              <label className="reader-scope-item is-fixed">
                <input className="visually-hidden" type="checkbox" checked disabled />
                <span>本论文</span>
              </label>
              {pdfFocus && <label className={`reader-scope-item${wholePaper ? '' : ' is-checked'}`}>
                <input className="visually-hidden" type="checkbox" checked={!wholePaper}
                  disabled={ask.isPending} onChange={event => {
                    const nextWhole = !event.target.checked
                    setWholePaper(nextWhole)
                    if (nextWhole) setSelectedPassage(null)
                  }} />
                <span>引用当前页</span>
              </label>}
              <label className={`reader-scope-item${withLibrary ? ' is-checked' : ''}`}>
                <input
                  className="visually-hidden"
                  type="checkbox"
                  checked={withLibrary}
                  disabled={!canAsk || ask.isPending}
                  onChange={(event) => setWithLibrary(event.target.checked)}
                />
                <span>资料库</span>
              </label>
              {withLibrary &&
                (projects.isError ? (
                  <span className="reader-context-status" role="alert">
                    资料库项目加载失败。
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => void projects.refetch()}
                    >
                      重试
                    </button>
                  </span>
                ) : (
                  <Select
                    className="reader-scope-project"
                    size="sm"
                    aria-label="选择资料库项目"
                    value={projectId}
                    disabled={!canAsk || ask.isPending || projects.isLoading}
                    onChange={(event) => setProjectId(event.target.value)}
                  >
                    <option value="">
                      {projects.isLoading
                        ? '正在加载资料库项目…'
                        : projectList.length
                          ? '选择项目'
                          : '还没有资料库项目'}
                    </option>
                    {projectList.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </Select>
                ))}
              <label className={`reader-scope-item${withWeb ? ' is-checked' : ''}`}>
                <input
                  className="visually-hidden"
                  type="checkbox"
                  checked={withWeb}
                  disabled={!canAsk || ask.isPending}
                  onChange={(event) => setWithWeb(event.target.checked)}
                />
                <span>联网检索</span>
              </label>
              <label
                className={`reader-scope-item is-mode${strictVerification ? ' is-checked' : ''}`}
                title="额外检查事实、公式和引用，可能增加多次模型请求与等待；默认关闭。"
              >
                <input
                  className="visually-hidden"
                  type="checkbox"
                  aria-label="严格核验（较慢）"
                  checked={strictVerification}
                  disabled={!canAsk || ask.isPending}
                  onChange={(event) => setStrictVerification(event.target.checked)}
                />
                <span>循证核验</span>
              </label>
            </fieldset>
            <div className="qa-composer-foot">
              {canAsk && libraryReady && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    resetSession()
                    setChosen(null)
                  }}
                  disabled={!conversationId || ask.isPending || !canAsk}
                >
                  <AppIcon name="plus" size={14} aria-hidden="true" />
                  新对话
                </button>
              )}
            </div>
          </div>
          {!canAsk ? (
            <span className="hint reader-context-status" role={conversation.isError || conversations.isError ? 'alert' : undefined}>
              {access?.role === 'reader' ? (
                '当前身份只读'
              ) : conversation.isError || conversations.isError ? (
                <>
                  历史对话加载失败，请重试。
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => {
                      if (conversationId) void conversation.refetch()
                      void conversations.refetch()
                    }}
                  >
                    重新加载
                  </button>
                </>
              ) : !historyReady ? (
                '正在读取对话…'
              ) : running ? (
                '论文正在导入，完成后可提问'
              ) : paperReady ? (
                '没有可用的论文原文材料，暂时不可提问'
              ) : (
                '论文导入未完成，暂时不可提问'
              )}
            </span>
          ) : (
            !libraryReady && (
              <span className="hint reader-context-status">勾选了资料库，请先选一个项目</span>
            )
          )}
        </form>
        </section>
      </section>
    </div>
  )
}
