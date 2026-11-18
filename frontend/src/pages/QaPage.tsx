import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { groupSources } from '../lib/sourceLabel'
import { AppIcon } from '../components/AppIcon'
import { OpticalMark } from '../components/OpticalMark'
import QaMessageView from '../components/QaMessage'
import QaStreamingAnswer from '../components/QaStreamingAnswer'
import {
  createConversation,
  deleteConversation,
  getConversation,
  getReader,
} from '../api/client'
import { useProjects } from '../hooks/useLibrary'
import { useThreadScroll } from '../hooks/useThreadScroll'
import { useQaDraft } from '../hooks/useQaDraft'
import { useConversations } from '../hooks/useConversations'
import {
  latestQaContinuation,
  pendingConversationId,
  pendingQaId,
  reconcileQaRequests,
  runQaRequest,
  savedQaScope,
  type QaScope,
} from '../lib/qaRequest'
import { appendQaActivity } from '../lib/qaActivity'
import { useCancelQaRequest } from '../hooks/useCancelQaRequest'
import { PAGE_VOICE } from '../lib/pageVoice'
import type {
  QaActivity,
  QaConversation,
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
  { title: '限定范围追问', text: '结合私有文献库或指定任务材料，围绕方法细节与基线差异连续深挖。' },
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

function safeHref(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim()
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    if (host === 'workspace.invalid' || host.endsWith('.invalid')) return null
    return trimmed
  } catch {
    return null
  }
}

function sessionModeStamp(
  item: QaConversation,
  activeMessages?: QaMessage[],
): { verified: boolean; label: '循证核验' | '直接解答' } {
  const list = activeMessages && activeMessages.length > 0 ? activeMessages : item.messages
  const verified = Boolean(
    list?.some(
      (msg) =>
        msg.request_payload?.answer_mode === 'verified' ||
        (!msg.request_payload?.answer_mode &&
          !msg.thoughts.some((thought) => thought.tool === 'direct_answer') &&
          msg.evidence.length > 0),
    ),
  )
  return { verified, label: verified ? '循证核验' : '直接解答' }
}

export default function QaPage() {
  const { id } = useParams<{ id?: string }>()
  const [params] = useSearchParams()
  const requestedRunId = id ? undefined : params.get('run') || undefined
  return (
    <QaWorkspace
      key={`${id ?? ''}/${requestedRunId ?? ''}`}
      id={id}
      requestedRunId={requestedRunId}
    />
  )
}

function QaWorkspace({ id, requestedRunId }: { id?: string; requestedRunId?: string }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { draft, setDraft, capture, restore, moveTo } = useQaDraft(
    id ? `conversation:${id}` : `new:${requestedRunId ?? 'standalone'}`,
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
  const [contextOpen, setContextOpen] = useState(false)
  const [highlightedSourceIndex, setHighlightedSourceIndex] = useState<number | null>(null)
  const starterSourcesRef = useRef<QaSourceOption[]>([])
  const createdId = useRef<string | undefined>(undefined)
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
      ? '无法读取任务材料，请刷新后重试。'
      : !taskScope.data
        ? '正在读取任务材料…'
        : taskScope.data.can_ask
          ? ''
          : ['pending', 'running', 'cancelling'].includes(taskScope.data.status)
            ? '任务尚未完成，完成后可基于材料提问。'
            : '这次任务暂无可回查的原文材料，暂时不能提问。'

  const ask = useMutation({
    mutationFn: async (text: string) => {
      const controller = new AbortController()
      connection.current = controller
      let target = id || createdId.current
      const resume = resumeRef.current
      resumeRef.current = null
      const revision = revisionRef.current
      revisionRef.current = null
      const recovery = recoveryRef.current
      recoveryRef.current = null
      if (!target) {
        const created = runId
          ? await createConversation(text.slice(0, 60), runId)
          : await createConversation(text.slice(0, 60))
        controller.signal.throwIfAborted()
        target = created.id
        createdId.current = created.id
      }
      targetRef.current = target
      const extraSources = starterSourcesRef.current
      starterSourcesRef.current = []
      const selectedSources = new Set<QaSourceOption>(extraSources)
      if (withLibrary) selectedSources.add('library')
      if (withWeb) selectedSources.add('web')
      const sources = [...selectedSources]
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
                answerMode:
                  strictVerification && (runId || sources.length > 0) ? 'verified' : 'direct',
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
      // A late failure belongs to the submitted request. Never overwrite a
      // newer question the user started typing while that request was live.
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
      // The app remounts page content when the pathname changes. Keep the
      // first request and its error state visible until the answer is saved.
      if (target && !id) {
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
    },
  })

  useEffect(() => {
    if (id || createdId.current || ask.isPending) return
    const pendingId = pendingConversationId((conversations.data ?? []).map((item) => item.id))
    if (pendingId) navigate(`/qa/${pendingId}`, { replace: true })
  }, [id, conversations.data, ask.isPending, navigate])

  const messages = (conversation.data?.messages ?? []).filter(
    (m) => !activeRequestId || m.request_id !== activeRequestId,
  )
  const asking = ask.isPending
  const mutateQuestion = ask.mutate
  useEffect(() => {
    if (id && conversation.data) reconcileQaRequests(id, conversation.data.messages)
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
  }, [id, conversation.data, asking, mutateQuestion])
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

  const empty = !id && messages.length === 0 && !pending
  const hasReferenceSource = Boolean(runId || withLibrary || withWeb)
  const verifiedSelected = strictVerification && hasReferenceSource

  // 本会话所有回答引用过的来源，按首次出现去重，并提取首条原文摘录供右栏边注展示
  const allEvidence = messages.flatMap((message) => message.evidence)
  const sources = [...new Set(messages.flatMap((message) => message.citations))].map((url) => {
    const evidence = allEvidence.find((item) => item.source_url === url)
    return { url, label: evidence?.source_reference || evidence?.source_title || url }
  })
  const groupedSources = groupSources(sources)

  function locateSource(item: QaEvidence) {
    const label = item.source_reference || item.source_title || item.source_url
    const rawTitle = (label.match(/^(.*?)（([^（）]*)）$/)?.[1] ?? label).trim() || label
    const matchIndex = groupedSources.findIndex(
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
          ?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
      })
    }
  }

  return (
    <div className="qa-layout">
      <aside className="qa-sidebar" aria-label="问答会话">
        <div className="qa-sidebar-head">
          <span className="qa-sidebar-kicker" aria-hidden="true">
            § 研讨卷宗
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-block qa-new-session"
            onClick={() => navigate(newConversationPath)}
          >
            <AppIcon name="plus" size={15} aria-hidden="true" /> 新会话
          </button>
        </div>

        <span className="qa-sidebar-title">历史会话</span>
        <ul className="qa-conversation-list">
          {(conversations.data ?? []).map((item) => {
            const isCurrent = item.id === id
            const modeStamp = sessionModeStamp(
              item,
              isCurrent ? conversation.data?.messages : undefined,
            )
            const stamp = formatSessionStamp(item.updated_at || item.created_at)
            return (
              <li key={item.id} className={isCurrent ? 'is-active' : ''}>
                <button
                  type="button"
                  className="qa-conversation-open"
                  onClick={() => navigate(`/qa/${item.id}`)}
                >
                  <span className="qa-conversation-title">{item.title || '未命名会话'}</span>
                  <span className="qa-conversation-meta">
                    <span
                      className={`qa-session-stamp ${modeStamp.verified ? 'is-verified' : 'is-direct'}`}
                      aria-hidden="true"
                    >
                      {modeStamp.label}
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
                    if (window.confirm(`删除会话“${item.title || '未命名会话'}”？此操作不可撤销。`))
                      remove.mutate(item.id)
                  }}
                >
                  <AppIcon name="trash" size={13} aria-hidden="true" />
                </button>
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
        <header className="qa-header">
          <div className="qa-header-main">
            <span className="qa-header-kicker" aria-hidden="true">
              {runId ? '§ 任务原文追问' : '§ 典藏学术研讨'}
            </span>
            <h1>{conversation.data?.title || (runId ? '任务追问' : '学术问答')}</h1>
            {runId ? (
              <p className="hint">
                基于本次任务的原文与已核验发现继续提问。{' '}
                <Link to={`/runs/${encodeURIComponent(runId)}`}>返回任务</Link>
              </p>
            ) : (
              <p className="hint">
                辨析学术概念、检索代表文献、对比方法机制，支持挂载知识库或联网来源多轮深挖。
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
              <div className="qa-welcome">
                <div className="qa-welcome-emblem" aria-hidden="true">
                  <OpticalMark size={38} active />
                </div>
                <span className="qa-welcome-kicker" aria-hidden="true">
                  § 02 · 循证学术研讨
                </span>
                <h2>{PAGE_VOICE.qa.verse}</h2>
                <p className="hint">
                  选择下方学术命题，或直接输入你的研究疑问；关键论断均附可回查的文献依据。
                </p>
              </div>
            )}
            {scopeNotice && (
              <p className="hint qa-scope-notice" role="status">
                {scopeNotice}
              </p>
            )}
            {messages.map((message) => (
              <QaMessageView
                key={message.id}
                message={message}
                onLocate={locateSource}
                continuationStatus={
                  latestQaContinuation(message.id, conversation.data?.messages ?? [])?.status
                }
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
                        const target = targetRef.current || id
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
                </div>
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

        <form
          className="qa-composer"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <label className="visually-hidden" htmlFor="qa-input">
            输入问题
          </label>
          <textarea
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
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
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
                      私有知识库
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
                  <label
                    className={`qa-mode-keycap${verifiedSelected ? ' is-selected' : ''}${!hasReferenceSource ? ' is-disabled' : ''}`}
                    title="额外检查事实、公式和引用，可能增加多次模型请求与等待；默认关闭。"
                  >
                    <input
                      className="visually-hidden"
                      type="checkbox"
                      aria-label="严格核验（较慢）"
                      checked={verifiedSelected}
                      disabled={ask.isPending || !hasReferenceSource}
                      onChange={(event) => setStrictVerification(event.target.checked)}
                    />
                    <span>循证核验</span>
                  </label>
                </div>
              </div>

              {withLibrary && (
                <div className="qa-scope-project">
                  <label htmlFor="qa-scope-project">知识库项目</label>
                  <select
                    id="qa-scope-project"
                    disabled={ask.isPending}
                    aria-label="选择知识库项目"
                    value={projectId}
                    onChange={(event) => setProjectId(event.target.value)}
                  >
                    <option value="">
                      {projects.data?.length ? '选择项目' : '还没有知识库项目'}
                    </option>
                    {(projects.data ?? []).map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <p id="qa-scope-hint" className="qa-scope-hint">
                {runId
                  ? '默认使用本次任务材料；可按需添加知识库或联网来源。'
                  : '按需添加参考来源；未选择时，使用模型自身知识回答。'}
              </p>
            </fieldset>

            <div className="qa-composer-foot">
              <span className="hint">
                {withLibrary && !projectId
                  ? '勾选知识库后请选择项目'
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
          <div className="qa-starters" aria-label="示例问题">
            {STARTERS.map((starter, index) => (
              <button
                type="button"
                key={starter.text}
                className="qa-starter"
                onClick={() => submit(starter.text, starter.sources)}
              >
                <span className="qa-starter-head">
                  <span className="qa-starter-index" aria-hidden="true">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className="qa-starter-tag">{starter.tag}</span>
                  <AppIcon name="arrow-up-right" size={14} aria-hidden="true" />
                </span>
                <span className="qa-starter-text">{starter.text}</span>
              </button>
            ))}
          </div>
        )}
      </section>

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
                            <span className="qa-context-location-badge is-origin">私有知识库</span>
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
