import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import '../styles/views/dialogue.css'
import { groupSources } from '../lib/sourceLabel'
import { AppIcon } from '../components/AppIcon'
import { Select } from '../components/Select'
import { useConfirm } from '../components/ConfirmDialog'
import { OpticalMark } from '../components/OpticalMark'
import QaMessageView from '../components/QaMessage'
import QaStreamingAnswer from '../components/QaStreamingAnswer'
import { preloadQaAnswerBody } from '../components/qaAnswerBodyLoader'
import { useToast } from '../components/ToastProvider'
import { smoothScrollBehavior } from '../lib/motion'
import {
  deleteConversation,
  getConversation,
  getReader,
} from '../api/client'
import { useProjects } from '../hooks/useLibrary'
import { useThreadScroll } from '../hooks/useThreadScroll'
import { useConversations } from '../hooks/useConversations'
import { useQaStreamSession } from '../hooks/useQaStreamSession'
import {
  latestQaContinuation,
  pendingConversationId,
} from '../lib/qaRequest'
import { PAGE_META } from '../lib/pageMeta'
import { PAGE_VOICE } from '../lib/pageVoice'
import { safeHref } from '../lib/safeHref'
import type {
  QaEvidence,
  QaMessage,
  QaSourceOption,
} from '../types'

const STARTERS: {
  tag: string
  text: string
  sources?: QaSourceOption[]
}[] = [
  {
    tag: '文献检索',
    text: '检索近三年扩散模型用于蛋白质结构生成的代表性工作与评测基准',
    sources: ['web'],
  },
  {
    tag: '方法对比',
    text: '对比 Transformer 线性注意力与状态空间模型（Mamba）在长序列建模中的复杂度与归纳偏置差异',
  },
  {
    tag: '实验设计',
    text: '因果推断中双重差分（DID）需要满足哪些平行趋势检验与稳健性消融设计？',
  },
  {
    tag: '物理机制',
    text: '编码孔径快照光谱成像（CASSI）重建中常用的保真度与光谱评价指标有哪些？',
  },
]

/** 阅读提示与回答内的核验记录分工：这里说明如何使用和判断回答。 */
const STEPS = [
  { title: '核查原文出处', text: '点击正文引用编号，对照原始文献段落确认结论与实验前提。' },
  { title: '限定范围追问', text: '结合资料库或指定任务材料，围绕方法细节与基线差异连续深挖。' },
  { title: '甄别证据边界', text: '缺乏可靠文献支撑时，回答会明确交代局限，不做无依据外推。' },
]

function formatSessionStamp(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${month}.${day} ${hours}:${minutes}`
}

const MODE_LABEL = { verified: '循证核验', direct: '快速回答', mixed: '混合模式', unknown: '模式未记录' }

export default function QaPage() {
  const location = useLocation()
  const { id } = useParams<{ id?: string }>()
  const [params] = useSearchParams()
  const requestedRunId = id ? undefined : params.get('run') || undefined
  const locationState = location.state as { freshQa?: boolean; initialDraft?: string } | null
  const fresh = !id && locationState?.freshQa === true ? location.key : undefined
  const initialDraft =
    !id && typeof locationState?.initialDraft === 'string'
      ? locationState.initialDraft
      : undefined
  return (
    <QaWorkspace
      key={`${id ?? ''}/${requestedRunId ?? ''}/${fresh ?? ''}`}
      fresh={fresh}
      initialDraft={initialDraft}
      locationKey={location.key}
      id={id}
      requestedRunId={requestedRunId}
    />
  )
}

function QaWorkspace({
  id,
  requestedRunId,
  fresh,
  initialDraft,
  locationKey,
}: {
  id?: string
  requestedRunId?: string
  fresh?: string
  initialDraft?: string
  locationKey: string
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const toast = useToast()
  const [withLibrary, setWithLibrary] = useState(false)
  const [projectId, setProjectId] = useState('')
  const [withWeb, setWithWeb] = useState(false)
  const [strictVerification, setStrictVerification] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set())
  const [contextOpen, setContextOpen] = useState(false)
  const [highlightedSourceIndex, setHighlightedSourceIndex] = useState<number | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const sidebarCloseRef = useRef<HTMLButtonElement>(null)
  const sidebarToggleRef = useRef<HTMLButtonElement>(null)
  const sidebarReturnFocusRef = useRef<HTMLElement | null>(null)
  const contextCloseRef = useRef<HTMLButtonElement>(null)
  const contextTriggerRef = useRef<HTMLButtonElement>(null)
  const contextReturnFocusRef = useRef<HTMLElement | null>(null)
  const starterSourcesRef = useRef<QaSourceOption[]>([])
  // A fresh draft may reconnect only to the conversation created by that same history entry.
  const targetStorage = fresh ? `dr_pending_qa_draft_target:${fresh}` : null
  const [restoredTarget] = useState(() => {
    try { return targetStorage ? sessionStorage.getItem(targetStorage) : null } catch { return null }
  })
  const projects = useProjects()

  const conversation = useQuery({
    queryKey: ['qa-conversation', id],
    queryFn: ({ signal }) => getConversation(id as string, signal),
    enabled: Boolean(id),
    refetchInterval: (query) =>
      query.state.data?.messages.some((m) => ['pending', 'running'].includes(m.status))
        ? 5000
        : false,
  })
  const runId = id ? conversation.data?.run_id || undefined : requestedRunId
  const conversations = useConversations(runId, !id || Boolean(conversation.data))
  const taskScope = useQuery({
    queryKey: ['reader', runId],
    queryFn: ({ signal }) => getReader(runId as string, signal),
    enabled: Boolean(runId),
  })
  const canAsk = (!id || Boolean(conversation.data)) && (!runId || taskScope.data?.can_ask === true)
  const newConversationPath = runId
    ? `/qa?${new URLSearchParams({ run: runId }).toString()}`
    : '/qa'
  const scopeNotice = !runId
    ? ''
    : taskScope.isError
      ? `无法读取任务材料：${taskScope.error instanceof Error ? taskScope.error.message : '请求未完成'}。读取成功前暂不能提问，可点「重试」。`
      : !taskScope.data
        ? '正在读取任务材料…'
        : taskScope.data.can_ask
          ? ''
          : ['pending', 'running', 'cancelling'].includes(taskScope.data.status)
            ? '任务尚未完成，完成后可基于材料提问。'
            : '这次任务暂无可回查的原文材料，暂时不能提问。'

  const {
    draft,
    setDraft,
    pending,
    streamingAnswer,
    activity,
    activeRequestId,
    activeVerification,
    ask,
    stop,
    resumeRef,
    revisionRef,
    recoveryRef,
    targetRef,
    createdIdRef,
    cancelledByUser,
  } = useQaStreamSession({
    conversationId: id,
    draftKey: id ? `conversation:${id}` : `new:${requestedRunId ?? 'standalone'}${fresh ? ':' + fresh : ''}`,
    runId,
    messages: conversation.data?.messages,
    resolveScope: () => {
      const extraSources = starterSourcesRef.current
      starterSourcesRef.current = []
      const selectedSources = new Set<QaSourceOption>(extraSources)
      if (withLibrary) selectedSources.add('library')
      if (withWeb) selectedSources.add('web')
      const sources = [...selectedSources]
      return {
        sources,
        projectId: withLibrary ? projectId : undefined,
        answerMode: strictVerification && (runId || sources.length > 0) ? 'verified' : 'direct',
      }
    },
    onConversationCreated: target => {
      if (targetStorage) {
        try { sessionStorage.setItem(targetStorage, target) } catch { /* tab storage is optional */ }
      }
    },
    onSettledTarget: (target, { moveTo }) => {
      // The app remounts page content when the pathname changes. Keep the
      // first request and its error state visible until the answer is saved.
      if (!id) {
        moveTo(`conversation:${target}`)
        navigate(`/qa/${target}`, { replace: true })
      }
    },
  })

  const remove = useMutation({
    mutationFn: (target: string) => deleteConversation(target),
    onSuccess: async (_, target) => {
      await queryClient.invalidateQueries({ queryKey: ['qa-conversations'] })
      if (target === id) navigate(newConversationPath)
      toast.show({ tone: 'success', title: '已删除会话' })
    },
  })

  // 页面外壳先出现，正文渲染器在后台加载，提问前通常已就绪
  useEffect(() => {
    void preloadQaAnswerBody().catch(() => undefined)
  }, [])

  const seededDraftKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!initialDraft) return
    const seedKey = fresh ?? locationKey
    if (seededDraftKeyRef.current === seedKey) return
    seededDraftKeyRef.current = seedKey
    setDraft(initialDraft)
  }, [fresh, initialDraft, locationKey, setDraft])

  useEffect(() => {
    if (id || createdIdRef.current || ask.isPending) return
    const allowed = (conversations.data ?? []).map(item => item.id).filter(cid => !fresh || cid === restoredTarget)
    const pendingId = pendingConversationId(allowed)
    if (pendingId) navigate(`/qa/${pendingId}`, { replace: true })
  }, [id, fresh, restoredTarget, conversations.data, ask.isPending, navigate, createdIdRef])

  const messages = useMemo(
    () =>
      (conversation.data?.messages ?? []).filter(
        (m) => !activeRequestId || m.request_id !== activeRequestId,
      ),
    [conversation.data?.messages, activeRequestId],
  )
  const thread = useThreadScroll(
    id ?? 'new',
    `${messages.length}:${streamingAnswer.length}:${pending ?? ''}`,
  )

  function submit(text = draft, extraSources?: QaSourceOption[]) {
    const value = text.trim()
    if (!value || ask.isPending || !canAsk || (withLibrary && !projectId)) return
    if (extraSources?.includes('web') && !withWeb) setWithWeb(true)
    starterSourcesRef.current = extraSources ?? []
    setDraft('')
    thread.jumpToLatest()
    ask.mutate(value)
  }

  function fillStarter(starter: (typeof STARTERS)[number]) {
    setDraft(starter.text)
    if (starter.sources?.includes('web') && !withWeb) {
      setWithWeb(true)
    }
    requestAnimationFrame(() => {
      inputRef.current?.focus()
    })
  }

  const toggleTurnCollapse = useCallback((messageId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(messageId)) next.delete(messageId)
      else next.add(messageId)
      return next
    })
  }, [])

  const jumpToTurn = useCallback((position: number) => {
    setSidebarOpen(false)
    document
      .getElementById(`qa-turn-${position}`)
      ?.scrollIntoView?.({ behavior: smoothScrollBehavior(), block: 'start' })
  }, [])

  const empty = !id && messages.length === 0 && !pending
  const hasReferenceSource = Boolean(runId || withLibrary || withWeb)
  const verifiedSelected = strictVerification && hasReferenceSource

  useEffect(() => {
    if (!hasReferenceSource && strictVerification) setStrictVerification(false)
  }, [hasReferenceSource, strictVerification])

  useEffect(() => {
    if (!sidebarOpen) return
    const fallbackTrigger = sidebarToggleRef.current
    sidebarReturnFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : fallbackTrigger
    const frame = requestAnimationFrame(() => sidebarCloseRef.current?.focus())
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setSidebarOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    const narrow =
      typeof window !== 'undefined' ? window.matchMedia?.('(max-width: 760px)') : undefined
    const onViewport = (event: MediaQueryListEvent) => {
      if (!event.matches) setSidebarOpen(false)
    }
    narrow?.addEventListener?.('change', onViewport)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKeyDown)
      narrow?.removeEventListener?.('change', onViewport)
      const target = sidebarReturnFocusRef.current
      if (target?.isConnected) target.focus()
      else if (fallbackTrigger?.isConnected) fallbackTrigger.focus()
    }
  }, [sidebarOpen])

  useEffect(() => {
    if (!contextOpen) return
    const narrow =
      typeof window !== 'undefined' && Boolean(window.matchMedia?.('(max-width: 1280px)').matches)
    const fallbackTrigger = contextTriggerRef.current
    contextReturnFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : fallbackTrigger
    if (narrow) {
      requestAnimationFrame(() => contextCloseRef.current?.focus())
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setContextOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      if (narrow) {
        const target = contextReturnFocusRef.current
        if (target?.isConnected) target.focus()
        else if (fallbackTrigger?.isConnected) fallbackTrigger.focus()
      }
    }
  }, [contextOpen])

  // 本会话所有回答引用过的来源，按首次出现去重，并提取首条原文摘录供右栏边注展示
  const allEvidence = useMemo(() => messages.flatMap((message) => message.evidence), [messages])
  const sources = useMemo(
    () =>
      [...new Set(messages.flatMap((message) => message.citations))].map((url) => {
        const evidence = allEvidence.find((item) => item.source_url === url)
        return { url, label: evidence?.source_reference || evidence?.source_title || url }
      }),
    [messages, allEvidence],
  )
  const groupedSources = useMemo(() => groupSources(sources), [sources])
  const groupedSourcesRef = useRef(groupedSources)
  groupedSourcesRef.current = groupedSources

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
      const target = targetRef.current || id
      if (target && message.request_id) {
        stopMutate({ conversationId: target, requestId: message.request_id })
      }
    },
    [id, stopMutate, targetRef],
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

  const locateSource = useCallback((item: QaEvidence) => {
    const label = item.source_reference || item.source_title || item.source_url
    const rawTitle = (label.match(/^(.*?)（([^（）]*)）$/)?.[1] ?? label).trim() || label
    const matchIndex = groupedSourcesRef.current.findIndex(
      (group) =>
        group.url === item.source_url ||
        group.locations.some((loc) => loc.url === item.source_url) ||
        group.rawTitle === rawTitle,
    )
    setContextOpen(true)
    if (matchIndex >= 0) {
      setHighlightedSourceIndex(matchIndex)
      requestAnimationFrame(() => {
        document
          .getElementById(`qa-session-source-${matchIndex}`)
          ?.scrollIntoView?.({ behavior: smoothScrollBehavior(), block: 'nearest' })
      })
    }
  }, [])

  return (
    <div className="qa-layout">
      {sidebarOpen && (
        <div
          className="qa-sidebar-scrim"
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside
        id="qa-sidebar-panel"
        className={'qa-sidebar' + (sidebarOpen ? ' is-drawer-open' : '')}
        aria-label="问答会话"
      >
        <div className="qa-sidebar-head">
          <div className="qa-sidebar-head-top">
            <span className="qa-sidebar-kicker" aria-hidden="true">
              历史会话
            </span>
            {sidebarOpen && (
              <button
                ref={sidebarCloseRef}
                type="button"
                className="btn btn-ghost btn-sm icon-button qa-sidebar-close"
                aria-label="收起会话列表"
                onClick={() => setSidebarOpen(false)}
              >
                <AppIcon name="x" size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-block qa-new-session"
            onClick={() => {
              setSidebarOpen(false)
              navigate(newConversationPath, { state: { freshQa: true } })
            }}
          >
            <AppIcon name="plus" size={15} aria-hidden="true" /> 新会话
          </button>
        </div>

        <span className="qa-sidebar-title">会话目录</span>
        <ul className="qa-conversation-list">
          {(conversations.data ?? []).map((item) => {
            const isCurrent = item.id === id
            const mode = item.answer_mode_summary ?? 'unknown'
            const stamp = formatSessionStamp(item.updated_at || item.created_at)
            return (
              <li
                key={item.id}
                className={
                  (isCurrent ? 'is-active' : '') +
                  (isCurrent && messages.length > 0 ? ' has-outline' : '')
                }
              >
                <div className="qa-conversation-row">
                  <button
                    type="button"
                    className="qa-conversation-open"
                    onClick={() => {
                      setSidebarOpen(false)
                      navigate(`/qa/${item.id}`)
                    }}
                  >
                    <span className="qa-conversation-title">{item.title || '未命名会话'}</span>
                    <span className="qa-conversation-meta">
                      <span className={`qa-session-stamp is-${mode}`}>
                        {item.message_count ? MODE_LABEL[mode] : '尚无提问'}
                      </span>
                      <span>{item.message_count} 轮</span>
                      {stamp && (
                        <span className="qa-session-time" aria-hidden="true">
                          {stamp}
                        </span>
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm icon-button qa-conversation-delete"
                    aria-label={`删除会话 ${item.title}`}
                    title="删除会话"
                    disabled={
                      remove.isPending || (ask.isPending && item.id === (id || targetRef.current))
                    }
                    onClick={() => {
                      void confirm({
                        title: '删除会话？',
                        message: `删除会话「${item.title || '未命名会话'}」？此操作不可撤销。`,
                        confirmLabel: '确认删除',
                        tone: 'danger',
                      }).then((ok) => {
                        if (ok) remove.mutate(item.id)
                      })
                    }}
                  >
                    <AppIcon name="trash" size={13} aria-hidden="true" />
                  </button>
                </div>
                {isCurrent && messages.length > 0 && (
                  <ol className="qa-turn-outline" aria-label="本会话轮次速跳">
                    {messages.map((turnMsg) => {
                      const code = String(turnMsg.position + 1).padStart(2, '0')
                      const turnCollapsed = collapsedIds.has(turnMsg.id)
                      return (
                        <li key={turnMsg.id}>
                          <button
                            type="button"
                            className="qa-turn-anchor"
                            onClick={() => jumpToTurn(turnMsg.position)}
                          >
                            <span className="qa-turn-anchor-code">Q·{code}</span>
                            <span className="qa-turn-anchor-text">{turnMsg.query}</span>
                            <span className="qa-turn-anchor-state">
                              {turnCollapsed ? '已收合' : '展开中'}
                            </span>
                          </button>
                        </li>
                      )
                    })}
                  </ol>
                )}
              </li>
            )
          })}
          {conversations.isLoading && (
            <li className="qa-empty-list" role="status">
              正在加载会话…
            </li>
          )}
          {!conversations.isLoading &&
            !conversations.isError &&
            conversations.data.length === 0 && (
              <li className="qa-empty-list">还没有问答会话</li>
            )}
        </ul>
        {remove.isError && (
          <p className="error-text" role="alert">
            {remove.error instanceof Error ? remove.error.message : '删除失败，请重试。'}
          </p>
        )}
        {conversations.isError && <p role="alert">会话列表加载失败，请重试。</p>}
        {(conversations.hasNextPage || conversations.isError) && (
          <button
            className="btn btn-secondary btn-sm"
            disabled={conversations.isFetching}
            onClick={() =>
              void (conversations.isError
                ? conversations.refetch()
                : conversations.fetchNextPage())
            }
          >
            {conversations.isFetching
              ? '加载中…'
              : conversations.isError
                ? '重试'
                : '加载更早的会话'}
          </button>
        )}
      </aside>

      <section className={'qa-main' + (empty ? ' is-empty' : '')} aria-label="学术问答">
        <header className="qa-header anim-reveal">
          <div className="qa-header-main">
            <div className="qa-header-top-row">
              <button
                ref={sidebarToggleRef}
                type="button"
                className="btn btn-secondary btn-sm qa-sidebar-toggle"
                aria-expanded={sidebarOpen}
                aria-controls="qa-sidebar-panel"
                onClick={() => setSidebarOpen((open) => !open)}
              >
                <AppIcon name="panel-open" size={14} aria-hidden="true" />
                会话目录
              </button>
              <span className="qa-header-kicker" aria-hidden="true">
                {runId ? '§ 任务原文追问' : `§ ${PAGE_META.qa.section} · ${PAGE_META.qa.stage}`}
              </span>
            </div>
            <h1>{conversation.data?.title || (runId ? '任务追问' : '学术问答')}</h1>
            {runId ? (
              <p className="hint">
                基于本次任务的原文与已核验发现继续提问。{' '}
                <Link to={`/runs/${encodeURIComponent(runId)}`}>返回任务</Link>
              </p>
            ) : (
              <p className="hint">
                辨析学术概念、检索代表文献、对比方法机制，支持挂载资料库或联网来源多轮深挖。
              </p>
            )}
          </div>
          {messages.length > 0 && (
            <div className="qa-header-telemetry">
              <span className="qa-telemetry-pill" aria-hidden="true">
                {messages.length} 轮问答
              </span>
              {groupedSources.length > 0 && (
                <button
                  ref={contextTriggerRef}
                  type="button"
                  className="qa-telemetry-pill is-accent qa-context-toggle"
                  aria-expanded={contextOpen}
                  aria-controls="qa-context-panel"
                  onClick={() => setContextOpen((open) => !open)}
                >
                  {groupedSources.length} 篇引文
                </button>
              )}
            </div>
          )}
        </header>

        <div className="qa-thread-stage">
          <div
            className={'qa-thread' + (empty ? ' is-empty' : '')}
            ref={thread.threadRef}
            onScroll={thread.onScroll}
          >
            <div className="thread-content" ref={thread.contentRef}>
            {id && conversation.isLoading && <p role="status">正在加载对话…</p>}
            {id && conversation.isError && (
              <div className="alert error" role="alert">
                <p>
                  {conversation.error instanceof Error
                    ? conversation.error.message
                    : '对话加载失败'}
                </p>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void conversation.refetch()}
                >
                  重新加载对话
                </button>
              </div>
            )}
            {empty && !runId && (
              <div className="qa-welcome anim-reveal">
                <div className="qa-welcome-emblem" aria-hidden="true">
                  <OpticalMark size={38} active />
                </div>
                <span className="qa-welcome-kicker" aria-hidden="true">
                  循证学术研讨
                </span>
                <h2>{PAGE_VOICE.qa.verse}</h2>
                <p className="hint">
                  选择下方学术命题，或直接输入你的研究疑问；关键论断均附可回查的文献依据。
                </p>
              </div>
            )}
            {scopeNotice && (runId && taskScope.isError ? (
              <div className="alert error qa-scope-notice" role="alert">
                <AppIcon name="circle-x" size={15} aria-hidden="true" />
                <span>{scopeNotice}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  aria-label="重试读取任务材料"
                  disabled={taskScope.isFetching}
                  aria-busy={taskScope.isFetching}
                  onClick={() => void taskScope.refetch()}
                >
                  <AppIcon
                    name={taskScope.isFetching ? 'loader' : 'refresh'}
                    size={14}
                    className={taskScope.isFetching ? 'spin' : ''}
                    aria-hidden="true"
                  />
                  重试
                </button>
              </div>
            ) : (
              <p className="hint qa-scope-notice" role="status">
                {scopeNotice}
              </p>
            ))}
            {messages.map((message) => (
              <QaMessageView
                key={message.id}
                message={message}
                collapsed={collapsedIds.has(message.id)}
                onToggleCollapse={toggleTurnCollapse}
                onLocate={locateSource}
                continuationStatus={
                  latestQaContinuation(message.id, allMessages)?.status
                }
                onReconnect={handleReconnect}
                revisionPending={ask.isPending}
                onStop={handleStopMessage}
                stopping={stop.isPending}
                onResume={handleResumeMessage}
                onRevise={handleReviseMessage}
              />
            ))}
            {pending && (
              <article className="qa-turn qa-folio is-pending">
                <header className="qa-question">
                  <div className="qa-question-rubric">
                    <span className="qa-turn-badge is-q" aria-hidden="true">
                      Q·{String(messages.length + 1).padStart(2, '0')}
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
                          const target = targetRef.current || id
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
                </header>
                <QaStreamingAnswer
                  text={streamingAnswer}
                  activity={activity}
                  waiting={withLibrary || withWeb ? '正在检索所选资料…' : '正在生成回答…'}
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
        </div>

        <form
          className="qa-composer specular-card"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <label className="visually-hidden" htmlFor="qa-input">
            输入问题
          </label>
          <textarea
            ref={inputRef}
            id="qa-input"
            className="qa-input"
            rows={2}
            value={draft}
            disabled={!canAsk}
            placeholder={
              messages.length ? '继续追问，例如「第二篇的实验设置是什么？」' : '输入学术问题…'
            }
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
            maxLength={2000}
          />

          <div className="qa-capsule-dock">
            <fieldset className="qa-scope" aria-describedby="qa-scope-hint">
              <legend className="visually-hidden">本轮参考</legend>
              <div className="qa-scope-bar">
                <div className="qa-scope-options">
                  <span className="qa-scope-title" aria-hidden="true">
                    本轮参考
                  </span>
                  {runId && <span className="qa-scope-option is-locked">任务材料</span>}
                  <label className="qa-scope-toggle">
                    <input
                      className="visually-hidden"
                      type="checkbox"
                      checked={withLibrary}
                      disabled={ask.isPending}
                      onChange={(event) => setWithLibrary(event.target.checked)}
                    />
                    <span className="qa-scope-option">
                      <AppIcon name="library" size={14} aria-hidden="true" />
                      资料库
                      <AppIcon
                        name={withLibrary ? 'check' : 'plus'}
                        size={12}
                        className="qa-scope-indicator"
                        aria-hidden="true"
                      />
                    </span>
                  </label>
                  <label className="qa-scope-toggle">
                    <input
                      className="visually-hidden"
                      type="checkbox"
                      checked={withWeb}
                      disabled={ask.isPending}
                      onChange={(event) => setWithWeb(event.target.checked)}
                    />
                    <span className="qa-scope-option">
                      <AppIcon name="search" size={14} aria-hidden="true" />
                      联网检索
                      <AppIcon
                        name={withWeb ? 'check' : 'plus'}
                        size={12}
                        className="qa-scope-indicator"
                        aria-hidden="true"
                      />
                    </span>
                  </label>
                </div>

                <div className="qa-mode-switch segmented" role="group" aria-label="作答核验模式">
                  <button
                    type="button"
                    className={!verifiedSelected ? 'is-selected' : ''}
                    aria-pressed={!verifiedSelected}
                    disabled={ask.isPending}
                    onClick={() => setStrictVerification(false)}
                  >
                    快速回答
                  </button>
                  <button
                    type="button"
                    className={verifiedSelected ? 'is-selected' : ''}
                    aria-pressed={verifiedSelected}
                    disabled={ask.isPending}
                    title={
                      hasReferenceSource
                        ? '额外检查事实、公式和引用，可能增加多次模型请求与等待；默认关闭。'
                        : '点击后将自动勾选「联网检索」并开启循证核验。'
                    }
                    onClick={() => {
                      if (verifiedSelected) {
                        setStrictVerification(false)
                        return
                      }
                      if (!hasReferenceSource) {
                        setWithWeb(true)
                      }
                      setStrictVerification(true)
                    }}
                  >
                    循证核验
                  </button>
                </div>
              </div>

              {withLibrary && projects.isError && !projects.data && (
                <div className="alert error qa-scope-project-error" role="alert">
                  <AppIcon name="circle-x" size={15} aria-hidden="true" />
                  <span>
                    资料库项目列表加载失败
                    {projects.error instanceof Error ? `：${projects.error.message}` : ''}
                    。可重试，或取消勾选资料库后直接提问。
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    aria-label="重试加载项目"
                    disabled={projects.isFetching}
                    aria-busy={projects.isFetching}
                    onClick={() => void projects.refetch()}
                  >
                    <AppIcon
                      name={projects.isFetching ? 'loader' : 'refresh'}
                      size={14}
                      className={projects.isFetching ? 'spin' : ''}
                      aria-hidden="true"
                    />
                    重试
                  </button>
                </div>
              )}
              {withLibrary && !(projects.isError && !projects.data) && (
                <div className="qa-scope-project">
                  <label htmlFor="qa-scope-project">资料库项目</label>
                  <Select
                    id="qa-scope-project"
                    size="sm"
                    disabled={ask.isPending || !projects.data}
                    aria-label="选择资料库项目"
                    value={projectId}
                    onChange={(event) => setProjectId(event.target.value)}
                  >
                    <option value="">
                      {!projects.data
                        ? '正在加载项目…'
                        : projects.data.length
                          ? '选择项目'
                          : '还没有资料库项目'}
                    </option>
                    {(projects.data ?? []).map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
              <p id="qa-scope-hint" className="qa-scope-hint">
                {runId
                  ? '默认使用本次任务材料；可按需添加资料库或联网来源。'
                  : hasReferenceSource
                    ? '按需添加参考来源；已选来源支持开启「循证核验」。'
                    : '按需添加参考来源；未选择时使用模型自身知识回答（点选「循证核验」将自动开启联网检索）。'}
              </p>
            </fieldset>

            <div className="qa-composer-foot">
              <span className="hint">
                {withLibrary && !projectId
                  ? '勾选资料库后请选择项目'
                  : 'Enter 发送，Shift + Enter 换行'}
              </span>
              <button
                type="submit"
                className="btn btn-primary btn-sm qa-shutter-btn"
                disabled={ask.isPending || !canAsk || !draft.trim() || (withLibrary && !projectId)}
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

        {empty && !runId && (
          <div className="qa-starters anim-reveal" aria-label="示例问题">
            {STARTERS.map((starter, index) => (
              <button
                type="button"
                key={starter.text}
                className="qa-starter"
                onClick={() => fillStarter(starter)}
              >
                <span className="qa-starter-head">
                  <span className="qa-starter-index" aria-hidden="true">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className="qa-starter-tag">{starter.tag}</span>
                </span>
                <span className="qa-starter-text">{starter.text}</span>
                <span className="qa-starter-fill" aria-hidden="true">
                  填入草稿 <AppIcon name="corner-down-left" size={12} aria-hidden="true" />
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {contextOpen && (
        <div
          className="qa-context-scrim"
          aria-hidden="true"
          onClick={() => setContextOpen(false)}
        />
      )}
      <aside
        id="qa-context-panel"
        className={'qa-context' + (contextOpen ? ' is-open' : '')}
        aria-label="问答说明与引用"
      >
        <section className="qa-context-block">
          <div className="qa-context-head-row">
            <div className="qa-context-kicker" aria-hidden="true">
              § 引文边注
            </div>
            {contextOpen && (
              <button
                ref={contextCloseRef}
                type="button"
                className="btn btn-ghost btn-sm qa-context-close"
                onClick={() => setContextOpen(false)}
              >
                收起引文
              </button>
            )}
          </div>
          <h2 className="qa-context-title">
            本会话引用
            {groupedSources.length > 0 && (
              <span className="qa-context-count">{groupedSources.length}</span>
            )}
          </h2>
          {groupedSources.length ? (
            <ol className="qa-context-sources">
              {groupedSources.map((group, index) => {
                const groupUrls = new Set([
                  group.url,
                  ...group.locations.map((loc) => loc.url),
                ])
                const matchedItems = allEvidence.filter((ev) => groupUrls.has(ev.source_url))
                const primaryEvidence = matchedItems[0]
                const matchedQuote = matchedItems
                  .find((ev) => ev.evidence_quote.trim().length > 2)
                  ?.evidence_quote.trim()
                const snippet =
                  matchedQuote && matchedQuote.length > 130
                    ? `${matchedQuote.slice(0, 130)}…`
                    : matchedQuote
                const groupHref = safeHref(group.url)
                const isLibrarySource =
                  primaryEvidence?.origin === 'library' || group.url.includes('/sources/')
                const isTaskAttachment =
                  primaryEvidence?.origin === 'paper' ||
                  primaryEvidence?.origin === 'research' ||
                  group.url.includes('/attachments/')
                const isHighlighted = highlightedSourceIndex === index
                return (
                  <li
                    key={group.rawTitle}
                    id={`qa-session-source-${index}`}
                    className={isHighlighted ? 'is-highlighted' : undefined}
                  >
                    <span className="qa-context-ref-num" aria-hidden="true">
                      [{String(index + 1).padStart(2, '0')}]
                    </span>
                    <div className="qa-context-source">
                      {groupHref ? (
                        <a
                          className="qa-context-source-title"
                          href={groupHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={group.rawTitle}
                        >
                          {group.title}
                        </a>
                      ) : (
                        <span className="qa-context-source-title is-local" title={group.rawTitle}>
                          {group.title}
                        </span>
                      )}
                      {(group.locations.length > 0 || !groupHref) && (
                        <span className="qa-context-source-locations">
                          {!groupHref && isLibrarySource && (
                            <span className="qa-context-location-badge is-origin">资料库</span>
                          )}
                          {!groupHref && !isLibrarySource && isTaskAttachment && (
                            <span className="qa-context-location-badge is-origin">任务材料</span>
                          )}
                          {group.locations.map((location) => {
                            const locHref = safeHref(location.url)
                            return locHref ? (
                              <a
                                key={location.url}
                                href={locHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={location.detail}
                              >
                                {location.text}
                              </a>
                            ) : (
                              <span
                                key={location.url}
                                className="qa-context-location-badge"
                                title={location.detail}
                              >
                                {location.text}
                              </span>
                            )
                          })}
                          {!groupHref && runId && isTaskAttachment && (
                            <Link
                              className="qa-context-action-link"
                              to={`/runs/${encodeURIComponent(runId)}/read`}
                            >
                              在精读台打开
                            </Link>
                          )}
                          {!groupHref && isLibrarySource && (
                            <Link className="qa-context-action-link" to="/library">
                              在资料库查看
                            </Link>
                          )}
                        </span>
                      )}
                      {snippet && (
                        <blockquote className="qa-context-source-snippet">{snippet}</blockquote>
                      )}
                    </div>
                  </li>
                )
              })}
            </ol>
          ) : (
            <p className="hint">回答引用过的文献会汇总在这里，方便整体回看。</p>
          )}
        </section>

        <section className="qa-context-block">
          <div className="qa-context-kicker" aria-hidden="true">
            § 研读准则
          </div>
          <h2 className="qa-context-title">阅读提示</h2>
          <ol className="qa-context-steps">
            {STEPS.map((step) => (
              <li key={step.title}>
                <strong>{step.title}</strong>
                <span>{step.text}</span>
              </li>
            ))}
          </ol>
        </section>

        <p className="qa-context-motto" aria-hidden="true">
          每句回答交出底本，
          <br />
          未知之处坦诚留白。
        </p>
      </aside>
    </div>
  )
}
