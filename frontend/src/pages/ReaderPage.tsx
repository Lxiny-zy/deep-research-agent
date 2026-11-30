import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom'
import '../styles/views/dialogue.css'
import '../styles/views/reader-translation.css'
import '../styles/views/run-stage.css'
import { getConversation, getReader } from '../api/client'
import { AppIcon } from '../components/AppIcon'
import { OpticalMark } from '../components/OpticalMark'
import QaMessageView from '../components/QaMessage'
import QaStreamingAnswer from '../components/QaStreamingAnswer'
import ReportView from '../components/ReportView'
import ReaderTextView from '../components/ReaderTextView'
import ReaderTranslationPanel from '../components/ReaderTranslationPanel'
import ReaderDockBar from '../components/ReaderDockBar'
import PanelErrorBoundary from '../components/PanelErrorBoundary'
import ReadingMapPanel from '../components/ReadingMapPanel'
import {
  canLocateReadingAnchor,
  readingNavigation,
  type ReadingNavigation,
} from '../api/readingMap'
import type { PdfHighlight, PdfTranslationLocation } from '../components/PdfViewer'
import { useProjects } from '../hooks/useLibrary'
import { useThreadScroll } from '../hooks/useThreadScroll'
import { useConversations } from '../hooks/useConversations'
import { useQaStreamSession } from '../hooks/useQaStreamSession'
import { useRunDetail, useRunDocument } from '../hooks/useRuns'
import { useRunTemplate } from '../hooks/useWorkbench'
import { flattenFindings, reportEvidenceToFindings } from '../lib/evidence'
import { parsePageHint } from '../lib/pdfMatch'
import { documentForEvidence } from '../lib/readerDocuments'
import { latestQaContinuation } from '../lib/qaRequest'
import type { QaEvidence, QaSourceOption, ReaderQuestionContext } from '../types'
import { PAGE_VOICE } from '../lib/pageVoice'
import { finalProseReview } from '../lib/workbench'

// PDF.js 体积较大，只在打开原文时加载
const PdfViewer = lazy(() => import('../components/PdfViewer'))

function readerReference(context: ReaderQuestionContext) {
  return `第 ${context.page} 页${context.paragraph_index != null ? ` · 第 ${context.paragraph_index + 1} 段` : ''}`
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
  const includeHsiTables = runTemplate.data?.domain_profile === 'hsi' || navigatedHsiTables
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
  const [translationSide, setTranslationSide] = useState<'original' | 'translation'>('original')
  const sourceId = current?.id
  const [visiblePage, setVisiblePage] = useState<{ id: string; location: PdfTranslationLocation } | null>(null)
  const pdfLocation = visiblePage && visiblePage.id === sourceId ? visiblePage.location : null
  const receivePage = useCallback((location: PdfTranslationLocation | null) => {
    if (sourceId && currentRef.current?.id === sourceId) setVisiblePage(location ? { id: sourceId, location } : null)
  }, [sourceId])
  const [pdfLocationError, setPdfLocationError] = useState<string | null>(null)
  const [dockOpen, setDockOpen] = useState(false)
  const [dockShare, setDockShare] = useState<number | null>(null)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [wholePaper, setWholePaper] = useState(false)
  const [selection, setSelection] = useState<ReaderQuestionContext | null>(null)
  const questionInput = useRef<HTMLTextAreaElement>(null)
  const bilingual = Boolean(current?.pdf) && pane === 'pdf' && access?.role !== 'reader'
  const pageContext: ReaderQuestionContext | null = bilingual && current && pdfLocation && !pdfLocationError
    ? { document_id: current.id, source_sha256: pdfLocation.sourceSha256, page: pdfLocation.page } : null
  const pinned = selection && pageContext?.document_id === selection.document_id &&
    pageContext.source_sha256 === selection.source_sha256 ? selection : null
  const questionContext = bilingual && !wholePaper ? (pinned ?? pageContext) : null
  const contextReady = !bilingual || wholePaper || Boolean(questionContext)
  const reference = questionContext ? readerReference(questionContext) : wholePaper || !bilingual ? '本论文' : '本页尚未定位'
  function resetReaderReference() {
    setSelection(null)
    setWholePaper(false)
    setVisiblePage(null)
    setPdfLocationError(null)
  }
  useEffect(() => {
    window.addEventListener('dr:credentials-cleared', resetReaderReference)
    return () => window.removeEventListener('dr:credentials-cleared', resetReaderReference)
  }, [])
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
      setTranslationSide('original')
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
    setDockOpen(true)
    setOptionsOpen(false)
    setDraft('')
    setSelection(null)
    thread.jumpToLatest()
    ask.mutate(questionContext ? { text: value, readerContext: questionContext } : value)
  }

  function askAboutSelection(ctx: ReaderQuestionContext) {
    if (!pageContext || ctx.document_id !== pageContext.document_id || ctx.page !== pageContext.page ||
        ctx.source_sha256 !== pageContext.source_sha256) return
    setSelection(ctx)
    setWholePaper(false)
    questionInput.current?.focus({ preventScroll: true })
  }

  const locate = useCallback((evidence: QaEvidence) => {
    const target =
      documentForEvidence(evidence.source_url, documentsRef.current) ?? currentRef.current
    if (target) setDocumentId(target.id)
    setTranslationSide('original')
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
    setTranslationSide('original')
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
    <div className="reader-layout" data-translation-view={bilingual ? translationSide : undefined}
      data-dock-open={bilingual && dockOpen ? 'true' : undefined}
      style={bilingual && dockShare !== null ? { '--reader-dock-size': `${dockShare}%` } as CSSProperties : undefined}>
      {bilingual && (
        <div className="reader-translation-mobile" role="group" aria-label="对照阅读视图">
          {(['original', 'translation'] as const).map(side => (
            <button type="button" key={side} className={`reader-tab${translationSide === side ? ' is-active' : ''}`}
              aria-pressed={translationSide === side} onClick={() => setTranslationSide(side)}>
              {side === 'original' ? '查看原文' : '查看译文'}
            </button>
          ))}
        </div>
      )}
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
            文献对校台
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
            <select
              className="reader-doc-select input"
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
            </select>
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
          ) : current.pdf ? (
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
                  highlight={highlight}
                  onTranslationLocation={bilingual ? receivePage : undefined}
                  onTranslationLocationError={bilingual ? setPdfLocationError : undefined}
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
            />
          ) : (
            <div className="reader-note">
              <p className="hint">{current.note || '这份论文没有可显示的原版 PDF。'}</p>
              {current.url && (
                <a
                  className="btn btn-secondary btn-sm"
                  href={current.url}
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
                <ReportView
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
          )}
        </div>
      </section>

      <section className="reader-chat" aria-label={bilingual ? '译文与论文对话' : '论文对话'}>
        <div className="reader-translation-surface">
        <header className="reader-head">
          <div className="reader-head-bar">
            <Link className="reader-back" to={`/runs/${encodeURIComponent(id)}`}>
              <AppIcon name="arrow-left" size={14} aria-hidden="true" />
              返回任务
            </Link>
            <span className="reader-kicker" aria-hidden="true">
              § 校勘批注
            </span>
          </div>
          <h1 className="reader-title">{current?.title || detail.data?.query || '论文精读'}</h1>
          <p className="reader-verse">{PAGE_VOICE.reader.verse}</p>
          {!bilingual && <p className="hint">围绕当前论文提问，或按需加入资料库与联网来源。</p>}
        </header>

        <ReaderTranslationPanel active={bilingual} runId={id} documentId={current?.id}
          location={pdfLocation} locationError={pdfLocationError} onAskSelection={canAsk ? askAboutSelection : undefined} />
        </div>

        <section className="reader-ai-dock" aria-label="论文问答" onKeyDown={event => {
          if (event.key !== 'Escape' || !bilingual || (!dockOpen && !optionsOpen) || event.defaultPrevented) return
          event.preventDefault()
          setOptionsOpen(false)
          setDockOpen(false)
          questionInput.current?.focus({ preventScroll: true })
        }}>
          {bilingual && <ReaderDockBar open={dockOpen} onOpen={open => { setDockOpen(open); setOptionsOpen(false) }}
            share={dockShare} onShare={setDockShare} options={optionsOpen} onOptions={() => {
              setOptionsOpen(!optionsOpen)
              if (!optionsOpen) setDockOpen(true)
            }} reference={reference} onUnpin={pinned ? () => setSelection(null) : undefined} />}
          {bilingual && pinned?.selected_translation && <p className="reader-pinned-text" title={pinned.selected_translation}>「{pinned.selected_translation}」</p>}

        <div className="reader-conversations" hidden={bilingual && !optionsOpen}>
          <label htmlFor="reader-conversation">论文对话</label>
          <select
            id="reader-conversation"
            className="input"
            value={conversationId ?? ''}
            disabled={ask.isPending || conversations.isLoading}
            onChange={(event) => {
              resetSession()
              setSelection(null)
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
          </select>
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

        <div className="reader-thread" id="reader-question-history" ref={thread.threadRef} onScroll={thread.onScroll} hidden={bilingual && !dockOpen}>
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
                  latestQaContinuation(message.id, conversation.data?.messages ?? [])?.status
                }
                onLocate={locate}
                onReconnect={() => {
                  if (!ask.isPending) {
                    resumeRef.current = message
                    ask.mutate(message.query)
                  }
                }}
                revisionPending={ask.isPending}
                onStop={
                  message.request_id
                    ? () => {
                        const target = conversationId || targetRef.current
                        if (target)
                          stop.mutate({ conversationId: target, requestId: message.request_id! })
                      }
                    : undefined
                }
                stopping={stop.isPending}
                onResume={() => {
                  if (
                    !ask.isPending &&
                    message.recovery?.available &&
                    !latestQaContinuation(message.id, conversation.data?.messages ?? [])
                  ) {
                    recoveryRef.current = message
                    ask.mutate(message.request_payload?.query ?? message.query)
                  }
                }}
                onRevise={() => {
                  if (!ask.isPending) {
                    revisionRef.current = message
                    ask.mutate(message.query)
                  }
                }}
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
                      {activeVerification ? '循证核验' : '直接解答'}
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
        {thread.showLatest && (!bilingual || dockOpen) && (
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
          <div className="reader-prompt-line">
          <textarea
            id="reader-input"
            ref={questionInput}
            className="qa-input"
            rows={bilingual ? 1 : 2}
            maxLength={2000}
            value={draft}
            disabled={!canAsk}
            placeholder="问这篇论文…"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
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
          {bilingual && !contextReady && <p className="hint reader-context-status">
            {pdfLocationError ? '无法核对原页。' : '正在定位原页。'}
            <button type="button" className="reader-back" onClick={() => setWholePaper(true)}>改问整篇论文</button>
          </p>}
          <div className="reader-capsule-dock" hidden={bilingual && !optionsOpen}>
            <fieldset className="reader-scope">
              <legend>本轮参考</legend>
              <label className="reader-scope-item is-fixed">
                <input className="visually-hidden" type="checkbox" checked disabled />
                <span>本论文</span>
              </label>
              {bilingual && <label className={`reader-scope-item${wholePaper ? '' : ' is-checked'}`}>
                <input className="visually-hidden" type="checkbox" checked={!wholePaper}
                  disabled={ask.isPending} onChange={event => { setWholePaper(!event.target.checked); setSelection(null) }} />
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
              {withLibrary && (
                <select
                  className="reader-scope-project input"
                  aria-label="选择资料库项目"
                  value={projectId}
                  disabled={!canAsk || ask.isPending}
                  onChange={(event) => setProjectId(event.target.value)}
                >
                  <option value="">{projectList.length ? '选择项目' : '还没有资料库项目'}</option>
                  {projectList.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              )}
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
                  checked={strictVerification}
                  disabled={!canAsk || ask.isPending}
                  onChange={(event) => setStrictVerification(event.target.checked)}
                />
                <span>严格核验（较慢）</span>
              </label>
            </fieldset>
            <div className="qa-composer-foot">
              {canAsk && libraryReady && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    resetSession()
                    setSelection(null)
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
          {!canAsk ? <span className="hint reader-context-status">{access?.role === 'reader' ? '当前身份只读'
            : !historyReady ? '正在读取对话，加载失败时请点击重新加载'
            : running ? '论文正在导入，完成后可提问' : paperReady ? '没有可用的论文原文材料，暂时不可提问'
            : '论文导入未完成，暂时不可提问'}</span>
            : !libraryReady && <span className="hint reader-context-status">勾选了资料库，请先选一个项目</span>}
        </form>
        </section>
      </section>
    </div>
  )
}
