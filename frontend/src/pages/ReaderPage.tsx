import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { createConversation, getConversation, getReader } from '../api/client'
import { AppIcon } from '../components/AppIcon'
import { OpticalMark } from '../components/OpticalMark'
import QaMessageView from '../components/QaMessage'
import QaStreamingAnswer from '../components/QaStreamingAnswer'
import ReportView from '../components/ReportView'
import ReaderTextView from '../components/ReaderTextView'
import PanelErrorBoundary from '../components/PanelErrorBoundary'
import ReadingMapPanel from '../components/ReadingMapPanel'
import {
  canLocateReadingAnchor,
  readingNavigation,
  type ReadingNavigation,
} from '../api/readingMap'
import type { PdfHighlight } from '../components/PdfViewer'
import { useProjects } from '../hooks/useLibrary'
import { useThreadScroll } from '../hooks/useThreadScroll'
import { useQaDraft } from '../hooks/useQaDraft'
import { useConversations } from '../hooks/useConversations'
import { useRunDetail, useRunDocument } from '../hooks/useRuns'
import { flattenFindings, reportEvidenceToFindings } from '../lib/evidence'
import { parsePageHint } from '../lib/pdfMatch'
import { documentForEvidence } from '../lib/readerDocuments'
import {
  latestQaContinuation,
  pendingQaId,
  reconcileQaRequests,
  runQaRequest,
  savedQaScope,
  type QaScope,
} from '../lib/qaRequest'
import type { QaActivity, QaEvidence, QaMessage, QaSourceOption } from '../types'
import { appendQaActivity } from '../lib/qaActivity'
import { useCancelQaRequest } from '../hooks/useCancelQaRequest'
import { PAGE_VOICE } from '../lib/pageVoice'
import { finalProseReview } from '../lib/workbench'

// PDF.js 体积较大，只在打开原文时加载
const PdfViewer = lazy(() => import('../components/PdfViewer'))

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
  const location = useLocation()
  const navigate = useNavigate()
  const navigation = readingNavigation(
    (location.state as { readingAnchor?: unknown } | null)?.readingAnchor,
  )
  const [includeHsiTables] = useState(navigation?.includeHsiTables ?? false)
  const [mapInitialUnit] = useState(navigation?.unitId || '')
  const [mapOpened, setMapOpened] = useState(false)
  const [mapNotice, setMapNotice] = useState('')
  const queryClient = useQueryClient()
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
    enabled: !running && Boolean(detail.data?.report),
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

  const { draft, setDraft, capture, restore, moveTo } = useQaDraft(
    conversationId ? `conversation:${conversationId}` : `new:${id}`,
  )
  const [pending, setPending] = useState<string | null>(null)
  const [streamingAnswer, setStreamingAnswer] = useState('')
  const [activity, setActivity] = useState<QaActivity[]>([])
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null)
  const activeRequestRef = useRef<string | null>(null)
  const resumeRef = useRef<QaMessage | null>(null)
  const revisionRef = useRef<QaMessage | null>(null)
  const recoveryRef = useRef<QaMessage | null>(null)
  const cancelledByUser = useRef(false)
  const targetRef = useRef<string>()
  const attemptedResume = useRef(new Set<string>())
  const connection = useRef<AbortController | null>(null)
  const stop = useCancelQaRequest((message, requestId) => {
    if (message.status === 'cancelled' && requestId === activeRequestRef.current) {
      cancelledByUser.current = true
      connection.current?.abort()
    }
  })
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      connection.current?.abort()
    }
  }, [])
  const [withLibrary, setWithLibrary] = useState(false)
  const [projectId, setProjectId] = useState('')
  const [withWeb, setWithWeb] = useState(false)
  const [strictVerification, setStrictVerification] = useState(false)
  const [activeVerification, setActiveVerification] = useState(false)
  const [pane, setPane] = useState<'pdf' | 'report' | 'map'>('pdf')
  useEffect(() => {
    if (pane === 'map' && !reportDocument.data?.content_version) setPane('pdf')
  }, [pane, reportDocument.data?.content_version])
  const [documentId, setDocumentId] = useState<string>()
  const [highlight, setHighlight] = useState<PdfHighlight | null>(null)

  const documents = reader.data?.documents ?? []
  const current =
    documents.find((item) => item.id === documentId) ??
    documents.find((item) => item.pdf) ??
    documents[0]
  const projectList = projects.data ?? []
  const libraryReady = !withLibrary || Boolean(projectId)
  const paperReady = reader.data?.status === 'done' || reader.data?.status === 'needs_review'
  const historyReady = conversationId
    ? Boolean(conversation.data) && !conversation.isError
    : !conversations.isError && !conversations.isLoading
  const canAsk = paperReady && reader.data?.can_ask === true && historyReady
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

  const ask = useMutation({
    mutationFn: async (text: string) => {
      const controller = new AbortController()
      connection.current = controller
      let target = conversationId
      const resume = resumeRef.current
      resumeRef.current = null
      const revision = revisionRef.current
      revisionRef.current = null
      const recovery = recoveryRef.current
      recoveryRef.current = null
      if (!target) {
        target = (await createConversation(text.slice(0, 60), id)).id
        controller.signal.throwIfAborted()
        moveTo(`conversation:${target}`)
        setChosen(target)
      }
      targetRef.current = target
      const sources: QaSourceOption[] = []
      if (withLibrary) sources.push('library')
      if (withWeb) sources.push('web')
      const revisionMessageId = revision?.id ?? resume?.request_payload?.revision_message_id
      const scope: QaScope = recovery
        ? { ...savedQaScope(recovery), resumeMessageId: recovery.id }
        : resume
          ? savedQaScope(resume)
          : revisionMessageId
            ? { sources: [], projectId: undefined, revisionMessageId, answerMode: 'verified' }
            : {
                sources,
                projectId: withLibrary ? projectId : undefined,
                answerMode: strictVerification ? 'verified' : 'direct',
              }
      setActiveVerification(scope.answerMode === 'verified')
      const requestId = pendingQaId(target, text, scope, resume?.request_id ?? undefined)
      attemptedResume.current.add(requestId)
      activeRequestRef.current = requestId
      setActiveRequestId(requestId)
      await runQaRequest(
        target,
        text,
        scope,
        requestId,
        (delta) => setStreamingAnswer((current) => current + delta),
        (event) => {
          if (event.type === 'reset') setStreamingAnswer('')
          if (event.type === 'reset' && event.replay) setActivity([])
          setActivity((current) => appendQaActivity(current, event))
        },
        controller.signal,
      )
      return target
    },
    onMutate: (text) => {
      cancelledByUser.current = false
      setPending(text)
      setStreamingAnswer('')
      setActivity([])
      return capture()
    },
    onError: (_error, text, snapshot) => {
      if (mounted.current && !cancelledByUser.current) restore(text, snapshot)
    },
    onSettled: async (target) => {
      await queryClient.invalidateQueries({ queryKey: ['qa-conversations'] })
      if (target ?? targetRef.current)
        await queryClient.invalidateQueries({
          queryKey: ['qa-conversation', target ?? targetRef.current],
        })
      if (!mounted.current) return
      setPending(null)
      setActiveRequestId(null)
      activeRequestRef.current = null
      setStreamingAnswer('')
    },
  })

  const messages = (conversation.data?.messages ?? []).filter(
    (m) => !activeRequestId || m.request_id !== activeRequestId,
  )
  const asking = ask.isPending
  const mutateQuestion = ask.mutate
  useEffect(() => {
    if (conversationId && conversation.data)
      reconcileQaRequests(conversationId, conversation.data.messages)
    if (asking) return
    const unfinished = conversation.data?.messages.find(
      (m) =>
        m.request_id &&
        ['pending', 'running'].includes(m.status) &&
        !attemptedResume.current.has(m.request_id),
    )
    if (unfinished?.request_id) {
      attemptedResume.current.add(unfinished.request_id)
      resumeRef.current = unfinished
      mutateQuestion(unfinished.query)
    }
  }, [conversationId, conversation.data, asking, mutateQuestion])
  const thread = useThreadScroll(
    conversationId ?? id,
    `${messages.length}:${streamingAnswer.length}:${pending ?? ''}`,
  )

  function submit() {
    const value = draft.trim()
    if (!value || ask.isPending || !libraryReady || !canAsk) return
    setDraft('')
    thread.jumpToLatest()
    ask.mutate(value)
  }

  function locate(evidence: QaEvidence) {
    const target = documentForEvidence(evidence.source_url, documents) ?? current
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
  }

  function locateReading(anchor: ReadingNavigation['anchor']) {
    const target = documents.find((item) => item.id === anchor.document_id && item.pdf)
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
  }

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

  const report = detail.data?.report
  return (
    <div className="reader-layout">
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
            onClick={() => setPane('report')}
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
                  findings={
                    reportDocument.data?.evidence?.length
                      ? reportEvidenceToFindings(reportDocument.data.evidence)
                      : flattenFindings(detail.data?.results)
                  }
                  citations={report.citations ?? []}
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
              onLocate={(anchor) => locateReading(anchor)}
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

      <section className="reader-chat" aria-label="论文对话">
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
          <p className="hint">
            左侧对照 PDF 原文与引文定位，右侧围绕方法机制、实验设计与结论边界提问；默认仅依据当前论文作答，可按需叠加资料库或联网来源。
          </p>
        </header>

        <div className="reader-conversations">
          <label htmlFor="reader-conversation">论文对话</label>
          <select
            id="reader-conversation"
            className="input"
            value={conversationId ?? ''}
            disabled={ask.isPending || conversations.isLoading}
            onChange={(event) => {
              ask.reset()
              stop.reset()
              targetRef.current = undefined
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

        <div className="reader-thread" ref={thread.threadRef} onScroll={thread.onScroll}>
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
        {thread.showLatest && (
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
          <textarea
            id="reader-input"
            className="qa-input"
            rows={2}
            maxLength={2000}
            value={draft}
            disabled={!canAsk}
            placeholder="向这篇论文提问…"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                submit()
              }
            }}
          />
          <div className="reader-capsule-dock">
            <fieldset className="reader-scope">
              <legend>本轮参考</legend>
              <label className="reader-scope-item is-fixed">
                <input className="visually-hidden" type="checkbox" checked disabled />
                <span>本论文</span>
              </label>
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
              {!canAsk ? (
                <span className="hint">
                  {!historyReady
                    ? '正在读取对话，加载失败时请点击重新加载'
                    : running
                      ? '论文正在导入，完成后可提问'
                      : paperReady
                        ? '没有可用的论文原文材料，暂时不可提问'
                        : '论文导入未完成，暂时不可提问'}
                </span>
              ) : !libraryReady ? (
                <span className="hint">勾选了资料库，请先选一个项目</span>
              ) : (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    ask.reset()
                    stop.reset()
                    targetRef.current = undefined
                    setChosen(null)
                  }}
                  disabled={!conversationId || ask.isPending || !canAsk}
                >
                  <AppIcon name="plus" size={14} aria-hidden="true" />
                  新对话
                </button>
              )}
              <button
                type="submit"
                className="btn btn-primary btn-sm qa-shutter-btn"
                disabled={ask.isPending || !draft.trim() || !libraryReady || !canAsk}
              >
                <AppIcon
                  name={ask.isPending ? 'loader' : 'arrow-right'}
                  size={15}
                  className={ask.isPending ? 'spin' : ''}
                  aria-hidden="true"
                />
                提问
              </button>
            </div>
          </div>
        </form>
      </section>
    </div>
  )
}
