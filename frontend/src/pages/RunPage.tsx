import '../styles/views/run-stage.css'
import { Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom'
import { ApiError, getDeliverables, reviseRunContent } from '../api/client'
import DagView from '../components/DagView'
import EventTimeline from '../components/EventTimeline'
import IntentPanel from '../components/IntentPanel'
import OrchestrationPipeline from '../components/OrchestrationPipeline'
import ReportActions from '../components/ReportActions'
import DeferredReportView from '../components/DeferredReportView'
import {
  PreloadablePrintableReport as PrintableReport,
  preloadReportRenderers,
} from '../components/reportRenderers'
import StatsBar from '../components/StatsBar'
import ModelReasoningPanel from '../components/ModelReasoningPanel'
import RoleBindingSummary from '../components/RoleBindingSummary'
import StatusBadge from '../components/StatusBadge'
import TagEditor from '../components/TagEditor'
import { useToast } from '../components/ToastProvider'
import FileTree from '../components/FileTree'
import RunNarrative from '../components/RunNarrative'
import StepRail from '../components/StepRail'
import RunTaskSummary from '../components/RunTaskSummary'
import ResearchSpectrum from '../components/ResearchSpectrum'
import ObservationDeck from '../components/ObservationDeck'
import RunSectionNav from '../components/RunSectionNav'
import RunNextStep, { type ReviseMode } from '../components/RunNextStep'
import { revealIssue } from '../lib/locateIssue'
import { prefetchPage } from '../lib/routeModules'
import WorkflowStatePanel from '../components/WorkflowStatePanel'
import {
  AcceptancePanel,
  DeliverablesPanel,
  preloadRunFinishedPanels,
  ReadingMapPanel,
} from '../components/runFinishedPanels'
import { useDeliverables, useNarrative, useRunTemplate, useWorkspace } from '../hooks/useWorkbench'
import { AppIcon } from '../components/AppIcon'
import { useResearchStream, type StreamStatus } from '../hooks/useResearchStream'
import { useCancelRun, useResumeRun, useRunDetail, useRunDocument } from '../hooks/useRuns'
import { useReaderOptics, type ReaderDensity } from '../hooks/useReaderOptics'
import { seedQaDraft } from '../hooks/useQaDraft'
import { countBlockedSources, flattenFindings, reportEvidenceToFindings } from '../lib/evidence'
import { runIncludesHsiTables } from '../lib/hsiTables'
import { displayReportTitle } from '../lib/reportTitle'
import { deriveResearchProgress } from '../lib/runProgress'
import { isTerminalRunStatus } from '../lib/runStatus'
import { deriveThoughtLines } from '../lib/thoughtLines'
import { finalProseReview } from '../lib/workbench'
import type { ActiveCitationInfo } from '../components/ReportView'
import type { GateResult, ReportDocument, ResearchEvent, RunDetail, RunStatus } from '../types'

function splitIssues(issues: string[]): { hard: string[]; advice: string[] } {
  const advice = issues.filter((issue) => issue.startsWith('（建议）'))
  return {
    hard: issues.filter((issue) => !issue.startsWith('（建议）')),
    advice: advice.map((issue) => issue.replace(/^（建议）/, '')),
  }
}

function isAdvisoryOnlyGate(gate: GateResult): boolean {
  if (gate.status !== 'warn') return false
  if ((gate.flagged?.length ?? 0) > 0 || (gate.unverified?.length ?? 0) > 0) return false
  if (gate.blocking_issues != null) return gate.blocking_issues.length === 0
  const legacy = splitIssues(gate.issues)
  return legacy.hard.length === 0 && (gate.advisories?.length ?? legacy.advice.length) > 0
}

interface ReportTocHeading {
  id: string
  level: 2 | 3
  text: string
  sectionNum: string
  citationCount: number
  conflictCount: number
}

const DENSITY_CYCLE: readonly ReaderDensity[] = ['compact', 'standard', 'relaxed']
const DENSITY_LABEL: Record<ReaderDensity, string> = {
  compact: '紧凑 14.5px',
  standard: '标准 15.5px',
  relaxed: '舒朗 17px',
}

function formatVerdictElapsed(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0.0s'
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`
}

function deriveLiveSubStatus(
  events: readonly ResearchEvent[],
  workflow?: RunDetail['workflow'] | null,
): { tone: 'caution' | 'active'; label: string } | null {
  for (let idx = events.length - 1; idx >= Math.max(0, events.length - 12); idx -= 1) {
    const ev = events[idx]
    const msg = (ev.message || '').trim()
    const kind = typeof ev.data?.kind === 'string' ? ev.data.kind : ''
    if (
      kind === 'provider_busy' ||
      kind === 'model_queue' ||
      /限流|退避|429|排队等待|并发队列/.test(msg)
    ) {
      return {
        tone: 'caution',
        label: msg ? msg.slice(0, 42) : '模型限流退避或并发队列等待中',
      }
    }
    const reworkMatch = /第\s*\d+\s*轮.*?(?:返工|修订|核验|补证)/.exec(msg)
    if (reworkMatch) {
      return { tone: 'active', label: reworkMatch[0] }
    }
    if (/核验修订|局部修订|定向修订|逐段核验|双源互证/.test(msg)) {
      return { tone: 'active', label: msg.slice(0, 36) }
    }
  }
  if (workflow?.current_phase === 'revision') {
    return { tone: 'active', label: '核验后定向修订中' }
  }
  return null
}

/** 任务结束后才出现的面板在分包到达前的占位，告诉读者这里还有内容 */
function FinishedPanelFallback({ label }: { label: string }) {
  return (
    <section className="panel run-panels-loading" role="status">
      <AppIcon name="loader" size={15} className="spin" aria-hidden="true" />
      <span>正在载入{label}…</span>
    </section>
  )
}

/**
 * 触发 HSI 领域表的意图名单。
 *
 * 这份名单是 `deep_research/intent/routing.py` 里 `_WORKFLOW_BY_INTENT` 的副本，
 * 属于已知的重复。之所以还留着：它只是**旧数据的回退路径**。新的 run 由后端在任务
 * 模板信息里给出领域档案（`domain_profile: 'hsi'`）；更早一批 run 会在
 * `execution_policy.workflow` 或 `orchestration.workflow_name` 上带出 `hsi_review`。
 * 这些信号优先级更高（见下方 runIncludesHsiTables）。只有它们都没有的历史 run 才会
 * 落到这份名单上，所以它漂移的代价有界——不是"新意图会漏判"，而是"某个历史 run
 * 的表可能不出现"。
 */
/**
 * 恢复是否仍未生效（即"这份快照还是恢复前那一份"）。
 *
 * 判据两条，任一成立即视为已生效：
 *   1. attempt 超过发起恢复时的基线——后端 prepare_resume 在返回 202 之前就 +1；
 *   2. status 已离开 error——worker 模式走 requeue_failed_run，它只把 status
 *      改成 running 而不动 attempt，所以这一条不能省。
 *
 * 只看 status 是不够的：恢复后的新尝试若立刻再次失败，status 会停回 error，
 * 与恢复前无从区分，判据就永远解不开，页面会卡在"运行中"并无限轮询。
 *
 * 定义在组件外，是为了让轮询回调与渲染共用同一份判据——写成组件内的派生值，
 * 轮询闭包引用它会落进 TDZ。
 */
function resumePending(
  baseline: number | null,
  status: string | undefined,
  attempt: number | null | undefined,
): boolean {
  if (baseline == null) return false
  if (attempt != null && attempt > baseline) return false
  if (status != null && status !== 'error') return false
  return true
}

const PROCESS_STATUS: Record<string, string> = {
  pending: '排队中',
  running: '运行中',
  cancelling: '取消中',
  done: '已完成',
  needs_review: '待复核',
  error: '出错',
  cancelled: '已取消',
}

const INTENT_TIER_LABEL: Record<string, string> = {
  rule: '规则直达',
  model: '本地判别',
  llm: '深度研判',
  fallback: '标准路由',
}

export default function RunPage() {
  const { id } = useParams<{ id: string }>()
  // 外壳不再按路径整页重挂载；切到另一任务（派生、修订）时重置页内状态
  return <RunWorkspace key={id ?? ''} id={id} />
}

function RunWorkspace({ id }: { id?: string }) {
  const access = useOutletContext<{ role: string } | null>()
  const canBuildDelivery = access?.role === 'admin' || access?.role === 'researcher'
  const canMutate = access?.role !== 'reader'
  const navigate = useNavigate()
  const toast = useToast()
  const reviseAbortRef = useRef<AbortController | null>(null)
  useEffect(() => () => reviseAbortRef.current?.abort(), [])
  // 打印预览：在屏幕上按 A4 版心呈现打印布局，替换掉交互视图。
  const [printPreview, setPrintPreview] = useState(false)
  const [printMounted, setPrintMounted] = useState(false)
  const [diagnosticsOpened, setDiagnosticsOpened] = useState(false)
  const [telemetryOpenOverride, setTelemetryOpenOverride] = useState<boolean | null>(null)
  const [leftTabChoice, setLeftTabChoice] = useState<'toc' | 'steps' | null>(null)
  const [tocHeadings, setTocHeadings] = useState<ReportTocHeading[]>([])
  const [activeTocId, setActiveTocId] = useState<string>('')
  const [evidenceRailHost, setEvidenceRailHost] = useState<HTMLDivElement | null>(null)
  const [activeCitation, setActiveCitation] = useState<ActiveCitationInfo | null>(null)
  const [rightTabChoice, setRightTabChoice] = useState<'evidence' | 'artifacts' | null>(null)
  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [rightCollapsed, setRightCollapsed] = useState(false)
  const [rightWide, setRightWide] = useState(false)
  const [focusReading, setFocusReading] = useState(false)
  const [readingProgress, setReadingProgress] = useState(0)
  const [conflictNodeCount, setConflictNodeCount] = useState(0)
  const [isNarrowRail, setIsNarrowRail] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth < 1180 : false,
  )
  const workbenchRef = useRef<HTMLDivElement | null>(null)
  const conflictCursorRef = useRef(-1)
  const leftTabBaseId = useId()
  const rightTabBaseId = useId()
  const { readingDensity, selectReadingDensity } = useReaderOptics({ projectToRoot: false })

  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    if (root.dataset.readingDensity !== readingDensity) {
      root.dataset.readingDensity = readingDensity
    }
    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => {
      const next = root.dataset.readingDensity
      if (
        (next === 'compact' || next === 'standard' || next === 'relaxed') &&
        next !== readingDensity
      ) {
        selectReadingDensity(next)
      }
    })
    observer.observe(root, { attributes: true, attributeFilter: ['data-reading-density'] })
    return () => observer.disconnect()
  }, [readingDensity, selectReadingDensity])

  const cycleReadingDensity = useCallback(() => {
    const idx = DENSITY_CYCLE.indexOf(readingDensity)
    const next = DENSITY_CYCLE[(idx + 1) % DENSITY_CYCLE.length]
    selectReadingDensity(next)
  }, [readingDensity, selectReadingDensity])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const mql = window.matchMedia?.('(max-width: 1179px)')
    const syncViewport = () => {
      if (mql && mql.media === '(max-width: 1179px)') {
        setIsNarrowRail(mql.matches)
      } else if (window.innerWidth > 0) {
        setIsNarrowRail(window.innerWidth < 1180)
      }
    }
    syncViewport()
    mql?.addEventListener?.('change', syncViewport)
    window.addEventListener('resize', syncViewport)
    return () => {
      mql?.removeEventListener?.('change', syncViewport)
      window.removeEventListener('resize', syncViewport)
    }
  }, [])

  const handleActiveCitationChange = useCallback((next: ActiveCitationInfo | null) => {
    setActiveCitation(next)
    setRightTabChoice(next != null ? 'evidence' : null)
    if (next != null) {
      setRightCollapsed(false)
    }
  }, [])

  useEffect(() => {
    void preloadReportRenderers().catch(() => undefined)
    if (import.meta.env.MODE === 'test') return
    const timer = window.setTimeout(
      () => void preloadRunFinishedPanels().catch(() => undefined),
      800,
    )
    return () => window.clearTimeout(timer)
  }, [])

  useEffect(() => {
    const handleBeforePrint = () => {
      // Ctrl+P 无法等待；打印版式通常已随页面预取，未到达时先补取，下次打印即可用
      if (!PrintableReport.isLoaded()) void PrintableReport.preload().catch(() => undefined)
      flushSync(() => setPrintMounted(true))
    }
    window.addEventListener('beforeprint', handleBeforePrint)
    return () => {
      window.removeEventListener('beforeprint', handleBeforePrint)
    }
  }, [])
  const [reviseBusy, setReviseBusy] = useState<ReviseMode | null>(null)
  const [reviseError, setReviseError] = useState<string | null>(null)
  const [streamRestartToken, setStreamRestartToken] = useState(0)
  // 恢复发起时的 attempt 基线；null＝当前没有在等恢复生效。
  // 存基线而不是存布尔，是因为"恢复是否已生效"只能靠 attempt 变化判定：
  // 一次立刻再失败的恢复会让 status 停在 error，与恢复前无从区分。
  const [resumeBaseline, setResumeBaseline] = useState<number | null>(null)
  const streamStatusRef = useRef<StreamStatus>('idle')
  const cancel = useCancelRun(id)
  const resume = useResumeRun(id)
  // 详情（query / 已落库报告 / 最多 2000 条事件）很重，SSE 正常推送时不重复轮询；
  // 收到终态事件或断线后再按 4 秒兜底轮询，直到 DB 状态本身到达终态才停止。
  // Keep syncing until the persisted run reaches a terminal state. The stream can
  // report an error before the orchestrator has written that state to the database.
  const detail = useRunDetail(id, {
    refetchInterval: (q) => {
      const s = q.state.data?.status
      const finished = isTerminalRunStatus(s)
      // 等恢复生效期间要继续轮询，哪怕 DB 状态本身已是终态——那个终态正是
      // 我们在等着被新一次尝试覆盖的旧值。
      const waiting = resumePending(resumeBaseline, s, q.state.data?.orchestration?.attempt)
      const streamStatus = streamStatusRef.current
      if (streamStatus === 'idle') return false
      if (streamStatus === 'streaming') return waiting ? 4000 : false
      return !finished || waiting ? 4000 : false
    },
  })

  const dbStatus = detail.data?.status
  const persistedTerminal = isTerminalRunStatus(dbStatus)
  const resuming = resumePending(resumeBaseline, dbStatus, detail.data?.orchestration?.attempt)
  // worker 模式恢复仅将 status 改为 running 而不递增 attempt；一旦服务端确认脱离旧 error，
  // 立即清空 resumeBaseline，防止恢复后的二次失败重新触发 resuming=true 造成无限轮询并隐藏恢复按钮。
  useEffect(() => {
    if (resumeBaseline !== null && !resuming) {
      setResumeBaseline(null)
    }
  }, [resumeBaseline, resuming])
  // A resume starts a new attempt while the cached detail still contains the
  // previous error. Treat that snapshot as stale until the server reports the
  // new attempt, otherwise the page would keep showing a terminal error and
  // disable the live stream that was just restarted.
  const dbFinished = persistedTerminal && !resuming
  const stream = useResearchStream(id ?? null, streamRestartToken, { skipReasoning: dbFinished })
  streamStatusRef.current = stream.status
  const refetchDetail = detail.refetch
  const persistedIntent = detail.data?.intent
  const executionPolicy = persistedIntent?.execution_policy
  const runTemplate = useRunTemplate(id)
  // 后端信号优先：领域档案 / execution_policy / workflow_name / 任务模板是本次运行真正走的
  // 编排。intent 名单只兜住上述信号都缺失的历史开放研究 run（见 HSI_INTENTS 的注释）。
  const includeHsiTables = runIncludesHsiTables(
    persistedIntent,
    executionPolicy?.workflow ?? detail.data?.orchestration?.workflow_name,
    runTemplate.data?.template.key,
    runTemplate.data?.domain_profile,
  )
  // The structured document is fetched only after persistence reaches a
  // terminal state. Streaming and the legacy detail payload remain the
  // immediate source while a run is active or when this optional endpoint
  // is unavailable.
  // 固定表开关取决于模板信息里的领域档案：等那次请求有了结论再取文档。否则会先按
  // 「不附表」取一份，档案到达后再换一份，其间验收与导览拿到的版本和开关对不上。
  const structuredDocument = useRunDocument(id, {
    enabled: dbFinished && !runTemplate.isPending,
    includeHsiTables,
  })
  const deliverables = useDeliverables(
    id,
    dbFinished && Boolean(detail.data?.report),
    detail.data?.completion?.content_version,
  )
  // 结构化文档「读取失败」与「尚未就绪」分开处理：失败时说明原因并给重试，不让导出、
  // 阅读导览和人工验收悄悄消失。
  const documentFailed = dbFinished && !structuredDocument.data && Boolean(structuredDocument.isError)
  const refetchDocument = structuredDocument.refetch
  const retryDocument = useCallback(() => {
    void refetchDocument()
  }, [refetchDocument])
  const togglePrintPreview = useCallback(() => setPrintPreview((value) => !value), [])
  const handleBeforePrint = useCallback(() => {
    if (PrintableReport.isLoaded()) {
      flushSync(() => setPrintMounted(true))
      return
    }
    return PrintableReport.preload().then(() => {
      flushSync(() => setPrintMounted(true))
    })
  }, [])
  const narrative = useNarrative(id, !dbFinished)
  const workspace = useWorkspace(id, !dbFinished)
  const refetchNarrative = narrative.refetch
  const retryNarrative = useCallback(() => {
    void refetchNarrative()
  }, [refetchNarrative])
  const refetchWorkspace = workspace.refetch
  const retryWorkspace = useCallback(() => {
    void refetchWorkspace()
  }, [refetchWorkspace])

  useEffect(() => {
    // 终态事件或断线时立刻拉一次详情，之后的兜底轮询由 refetchInterval 接管。
    if (stream.status !== 'disconnected' && !isTerminalRunStatus(stream.status)) return
    void refetchDetail()
  }, [refetchDetail, stream.status])

  const query = displayReportTitle(detail.data?.query ?? '')
  const status: RunStatus = dbFinished
    ? (dbStatus as RunStatus)
    : isTerminalRunStatus(stream.status)
      ? stream.status
      : (detail.data?.status ?? 'running')
  // Once the stream has ended, any persisted report is the authoritative complete copy.
  const documentMarkdown = useMemo(
    () =>
      structuredDocument.data?.blocks
        .filter(
          (block): block is Extract<ReportDocument['blocks'][number], { kind: 'prose' }> =>
            block.kind === 'prose',
        )
        .map((block) => block.markdown.trim())
        .filter(Boolean)
        .join('\n\n') || '',
    [structuredDocument.data],
  )
  const persistedMarkdown = detail.data?.report?.markdown || ''
  const preferPersistedReport =
    Boolean(documentMarkdown || persistedMarkdown) &&
    (dbFinished || stream.status === 'disconnected' || isTerminalRunStatus(stream.status))
  const markdown = preferPersistedReport
    ? documentMarkdown || persistedMarkdown
    : stream.reportMarkdown || persistedMarkdown
  const streaming = stream.status === 'streaming' && !dbFinished
  const liveActive =
    (stream.status === 'streaming' || stream.status === 'disconnected') && !dbFinished
  const connectionStatus = isTerminalRunStatus(status) ? status : stream.status
  const progress = useMemo(
    () =>
      deriveResearchProgress({
        execution: detail.data?.orchestration,
        events: stream.events,
        runStatus: status,
      }),
    [detail.data?.orchestration, stream.events, status],
  )
  // 证据链数据：findings 来自详情（流式阶段可能为空，ReportView 会优雅降级）；
  // 来源拦截数解析事件流里的 source policy 审计事件（直播与历史回放都带）。
  const detailResults = detail.data?.results
  const evidenceFindings = useMemo(() => {
    const records = structuredDocument.data?.evidence
    // The structured endpoint is authoritative once it contains persisted
    // evidence. Older runs may legitimately return no records, so retain the
    // detail payload as a compatibility fallback in that case.
    return records && records.length > 0
      ? reportEvidenceToFindings(records)
      : flattenFindings(detailResults)
  }, [detailResults, structuredDocument.data?.evidence])
  const citations = useMemo(() => {
    const references = structuredDocument.data?.references
    if (references && references.length > 0) {
      return [...references].sort((a, b) => a.index - b.index).map((reference) => reference.url)
    }
    return detail.data?.report?.citations ?? []
  }, [detail.data?.report?.citations, structuredDocument.data?.references])
  const tableOptions = useMemo(
    () =>
      structuredDocument.data?.blocks
        .filter(
          (block): block is Extract<ReportDocument['blocks'][number], { kind: 'table' }> =>
            block.kind === 'table',
        )
        .map((table) => ({ id: table.id, label: table.title || table.id })) ?? [],
    [structuredDocument.data],
  )
  const blockedSources = useMemo(() => {
    const structuredBlocked = structuredDocument.data?.overview.blocked_sources
    return structuredBlocked != null ? structuredBlocked : countBlockedSources(stream.events)
  }, [stream.events, structuredDocument.data?.overview.blocked_sources])

  // 追问绑定原任务，使用保存的来源和发现；具体材料可用性由问答入口检查。
  const runDetail = detail.data
  const canFollowUp =
    canMutate && (status === 'done' || status === 'needs_review') && Boolean(runDetail?.query)
  const canCancel = canMutate && Boolean(id) && (status === 'pending' || status === 'running')
  const canResume = Boolean(
    canMutate &&
      id &&
      status === 'error' &&
      !resuming &&
      detail.data?.orchestration?.checkpoint &&
      Object.keys(detail.data.orchestration.checkpoint).length > 0,
  )

  function askFollowUp() {
    if (!runDetail) return
    navigate(`/qa?${new URLSearchParams({ run: runDetail.id }).toString()}`)
  }

  const askFollowUpSelection = useCallback(
    (excerpt: string) => {
      if (!runDetail) return
      const prompt = `请针对报告中的这段表述核查原文依据与边界条件：\n「${excerpt}」`
      seedQaDraft(`new:${runDetail.id}`, prompt)
      navigate(`/qa?${new URLSearchParams({ run: runDetail.id }).toString()}`, {
        state: { freshQa: true, initialDraft: prompt },
      })
    },
    [navigate, runDetail],
  )

  // 修订与补充研究都另建任务、不改动当前任务；版本冲突时刷新交付登记，按钮随新版本可用。
  async function reviseRun(mode: ReviseMode) {
    const registry = deliverables.data
    const offer = mode === 'research' ? registry?.research_continuation : registry?.content_revision
    if (!id || !offer?.available || registry?.can_retry === false || reviseBusy) return
    reviseAbortRef.current?.abort()
    const controller = new AbortController()
    reviseAbortRef.current = controller
    setReviseBusy(mode)
    setReviseError(null)
    try {
      const next = await reviseRunContent(id, offer.source_version, mode, controller.signal)
      if (!controller.signal.aborted) {
        navigate(`/runs/${encodeURIComponent(next.run_id)}`)
      }
    } catch (cause) {
      if (controller.signal.aborted) return
      setReviseError(
        cause instanceof Error
          ? cause.message
          : mode === 'research'
            ? '继续研究失败'
            : '继续修订失败',
      )
      if (cause instanceof ApiError && cause.status === 409) {
        try {
          const refreshed = await getDeliverables(id, controller.signal, undefined, undefined, true)
          if (!controller.signal.aborted) deliverables.setRegistry(refreshed)
        } catch {
          /* 保留原错误。 */
        }
      }
    } finally {
      if (reviseAbortRef.current === controller) reviseAbortRef.current = null
      if (!controller.signal.aborted) setReviseBusy(null)
    }
  }

  function locateIssue(excerpt: string) {
    return revealIssue(workbenchRef.current?.querySelector('.run-report-card') ?? null, excerpt)
  }

  function jumpToPanel(selector: string) {
    const panel = workbenchRef.current?.querySelector<HTMLElement>(selector)
    if (!panel) return
    panel.scrollIntoView({ block: 'start' })
    if (!panel.hasAttribute('tabindex')) panel.setAttribute('tabindex', '-1')
    panel.focus({ preventScroll: true })
  }

  function showDeliverables() {
    jumpToPanel('.run-deliverables')
  }

  // 幻灯片与思维导图没有首页入口，只能从这里的结果继续生成：页头给一个直达交付物区
  // 那组动作的入口。能否生成、生成哪几种都以服务端的 derivation 为准。
  const derivation = deliverables.data?.derivation
  const canDerive =
    !printPreview &&
    deliverables.data?.can_retry !== false &&
    Boolean(derivation?.available && derivation.targets.length > 0)

  function showDerivation() {
    const entry = workbenchRef.current?.querySelector<HTMLElement>('[data-run-derivation]')
    if (!entry) return
    entry.scrollIntoView?.({ block: 'center' })
    entry.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
  }

  function readReport() {
    const report = workbenchRef.current?.querySelector<HTMLElement>('.run-report-card')
    if (!report) return
    const nav = workbenchRef.current?.querySelector<HTMLElement>('.run-section-nav')
    const offset = nav ? nav.getBoundingClientRect().height + (parseFloat(getComputedStyle(nav).top) || 0) : 100
    window.scrollTo({ top: window.scrollY + report.getBoundingClientRect().top - offset - 16, behavior: 'auto' })
    if (!report.hasAttribute('tabindex')) report.setAttribute('tabindex', '-1')
    report.focus({ preventScroll: true })
  }

  function resumeRun() {
    if (!id) return
    // 基线在发起前定格。onSuccess 时 detail 可能已经被 invalidate 后刷新过，
    // 那时读到的 attempt 已经是新值，拿它当基线就永远等不到"超过基线"。
    const baseline = detail.data?.orchestration?.attempt ?? 0
    resume.mutate(undefined, {
      onSuccess: () => {
        setResumeBaseline(baseline)
        setPrintPreview(false)
        setStreamRestartToken((value) => value + 1)
        void refetchDetail()
        toast.show({ tone: 'info', title: '已从检查点恢复运行' })
      },
    })
  }

  const quality = useMemo(
    () =>
      deliverables.data
        ? {
            status: deliverables.data.status,
            passed: deliverables.data.gates.filter(
              (gate) => gate.status === 'pass' || isAdvisoryOnlyGate(gate),
            ).length,
            total: deliverables.data.gates.length,
          }
        : null,
    [deliverables.data],
  )
  const liveStats = useMemo(
    () => ({ elapsed: stream.elapsed, tokens: stream.tokens, findings: stream.findings }),
    [stream.elapsed, stream.tokens, stream.findings],
  )
  const reviewIssues = useMemo(() => {
    const streamedCompletion = [...stream.events]
      .reverse()
      .find((event) => event.stage === 'ORCHESTRATOR' && event.type === 'needs_review')
      ?.data?.completion
    const completion = (dbFinished ? detail.data?.completion : null) ?? streamedCompletion
    if (!completion || typeof completion !== 'object' || !('issues' in completion)) return []
    return Array.isArray(completion.issues)
      ? [...new Set(completion.issues.filter((issue): issue is string => typeof issue === 'string' && !!issue.trim()))]
      : []
  }, [dbFinished, detail.data?.completion, stream.events])
  // 完成记录中的待核条目独立于当前版本的交付文件可用性。
  const flaggedItems = useMemo(() => {
    const streamedCompletion = [...stream.events]
      .reverse()
      .find(
        (event) =>
          event.stage === 'ORCHESTRATOR' && (event.type === 'done' || event.type === 'needs_review'),
      )
      ?.data?.completion
    const completion = (dbFinished ? detail.data?.completion : null) ?? streamedCompletion
    if (!completion || typeof completion !== 'object' || !('flagged' in completion)) return []
    const flagged: unknown = completion.flagged
    if (!Array.isArray(flagged)) return []
    return [...new Set(flagged.flatMap((item: unknown) => {
      const issue = item && typeof item === 'object' && 'issue' in item ? item.issue : null
      return typeof issue === 'string' && issue.trim() ? [issue] : []
    }))]
  }, [dbFinished, detail.data?.completion, stream.events])
  const createdAt = detail.data?.created_at
    ? new Date(detail.data.created_at).toLocaleString('zh-CN', { hour12: false })
    : ''
  // 本题之谱：子问题是线，逐字核验的证据决定亮暗；运行中随事件流实时变化
  const runFinished = isTerminalRunStatus(status)
  const thoughtLines = useMemo(
    () => deriveThoughtLines(stream.events, detail.data, runFinished),
    [detail.data, runFinished, stream.events],
  )
  const conflictedCount = useMemo(
    () =>
      evidenceFindings.filter(
        (item) =>
          item.verification?.consistency_status === 'conflicted' ||
          item.verification?.corroboration_status === 'disputed',
      ).length,
    [evidenceFindings],
  )
  const lineage = useMemo(() => {
    const info = runTemplate.data
    if (!info) return null
    if (info.revision_source?.parent_run_id) {
      return { parentId: info.revision_source.parent_run_id, label: '修订稿' }
    }
    if (info.continuation_source?.parent_run_id) {
      return { parentId: info.continuation_source.parent_run_id, label: '补充研究' }
    }
    if (info.derived_source?.parent_run_id) {
      return { parentId: info.derived_source.parent_run_id, label: '派生产物' }
    }
    return null
  }, [runTemplate.data])

  useLayoutEffect(() => {
    if (streaming || printPreview) {
      setTocHeadings([])
      setActiveTocId('')
      setConflictNodeCount(0)
      conflictCursorRef.current = -1
      return
    }
    const card = workbenchRef.current?.querySelector('.run-report-card')
    if (!card) {
      setTocHeadings([])
      setConflictNodeCount(0)
      return
    }
    const scanHeadings = () => {
      const nodes = card.querySelectorAll<HTMLElement>(
        '.markdown-content h2, .markdown-content h3, .structured-document-preview h2, .structured-document-preview h3, .cite-ref:not(.inert)',
      )
      const next: ReportTocHeading[] = []
      let h2Count = 0
      let h3Count = 0
      let totalConflicts = 0
      for (const node of nodes) {
        if (node.closest('.report-references')) continue
        if (node.closest('.structured-chart-data')) continue
        if (node.classList.contains('cite-ref')) {
          const isConflict = node.classList.contains('is-conflict')
          if (isConflict) totalConflicts += 1
          if (!node.closest('.structured-document-preview')) {
            const current = next[next.length - 1]
            if (current) {
              current.citationCount += 1
              if (isConflict) current.conflictCount += 1
            }
          }
          continue
        }
        const text = (node.textContent ?? '').replace(/\[(\d+(?:,\s*\d+)*)\]/g, '').trim()
        if (!text || /^参考(文献|来源)$/.test(text) || text === '结构化报告') continue
        const level: 2 | 3 = node.tagName === 'H3' ? 3 : 2
        if (level === 2) {
          h2Count += 1
          h3Count = 0
        } else {
          h3Count += 1
        }
        const sectionNum =
          level === 2
            ? String(h2Count).padStart(2, '0')
            : `${Math.max(1, h2Count)}.${h3Count}`
        const headingId = `report-sec-${next.length}`
        if (node.id !== headingId) node.id = headingId
        next.push({ id: headingId, level, text, sectionNum, citationCount: 0, conflictCount: 0 })
      }
      setConflictNodeCount((prev) => (prev === totalConflicts ? prev : totalConflicts))
      setTocHeadings((prev) => {
        if (
          prev.length === next.length &&
          prev.every(
            (item, i) =>
              item.id === next[i].id &&
              item.level === next[i].level &&
              item.text === next[i].text &&
              item.sectionNum === next[i].sectionNum &&
              item.citationCount === next[i].citationCount &&
              item.conflictCount === next[i].conflictCount,
          )
        ) {
          return prev
        }
        return next
      })
    }
    scanHeadings()
    if (typeof MutationObserver !== 'function') return
    const observer = new MutationObserver(scanHeadings)
    observer.observe(card, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [markdown, streaming, structuredDocument.data, printPreview])

  useEffect(() => {
    if (tocHeadings.length === 0) {
      setActiveTocId('')
      return
    }
    setActiveTocId((prev) =>
      tocHeadings.some((item) => item.id === prev) ? prev : tocHeadings[0].id,
    )
    if (typeof IntersectionObserver !== 'function') return
    const visible = new Set<string>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target.id)
          else visible.delete(entry.target.id)
        }
        const firstVisible = tocHeadings.find((item) => visible.has(item.id))
        if (firstVisible) {
          setActiveTocId(firstVisible.id)
          return
        }
        let fallbackId = tocHeadings[0].id
        for (const item of tocHeadings) {
          const el = document.getElementById(item.id)
          if (el && el.getBoundingClientRect().top <= 136) {
            fallbackId = item.id
          }
        }
        setActiveTocId(fallbackId)
      },
      { rootMargin: '-84px 0px -65% 0px', threshold: 0 },
    )
    for (const item of tocHeadings) {
      const el = document.getElementById(item.id)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [tocHeadings])

  const jumpToTocHeading = useCallback((headingId: string) => {
    const target = document.getElementById(headingId)
    if (!target) return
    setActiveTocId(headingId)
    const top = window.scrollY + target.getBoundingClientRect().top - 84
    const reduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    window.scrollTo({ top: Math.max(0, top), behavior: reduced ? 'auto' : 'smooth' })
  }, [])

  const prevDbFinishedRef = useRef(dbFinished)
  if (prevDbFinishedRef.current !== dbFinished) {
    prevDbFinishedRef.current = dbFinished
    if (telemetryOpenOverride !== null) {
      setTelemetryOpenOverride(null)
    }
  }
  const telemetryOpen = telemetryOpenOverride ?? !dbFinished
  const activeWorkflowState = detail.data?.workflow ?? detail.data?.completion?.workflow
  const liveSubStatus = useMemo(
    () => (liveActive ? deriveLiveSubStatus(stream.events, activeWorkflowState) : null),
    [activeWorkflowState, liveActive, stream.events],
  )
  const verifiedCountMetric =
    citations.length > 0
      ? { count: citations.length, label: '篇核验文献' }
      : { count: evidenceFindings.length || stream.findings, label: '条核验发现' }
  const displayElapsed = dbFinished
    ? (stream.stats?.elapsed ?? detail.data?.elapsed ?? stream.elapsed)
    : stream.elapsed || (detail.data?.elapsed ?? 0)

  const hasConflicts = conflictNodeCount > 0 || conflictedCount > 0

  const jumpToConflict = useCallback(
    (direction: 1 | -1) => {
      const card = workbenchRef.current?.querySelector('.run-report-card')
      if (!card) return
      const reduced =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      const nodes = Array.from(
        card.querySelectorAll<HTMLButtonElement>('.cite-ref.is-conflict'),
      ).filter(
        (node) => !node.closest('.report-references') && !node.closest('.structured-chart-data'),
      )
      if (nodes.length > 0) {
        const nextIdx =
          conflictCursorRef.current < 0
            ? direction > 0
              ? 0
              : nodes.length - 1
            : (conflictCursorRef.current + direction + nodes.length) % nodes.length
        conflictCursorRef.current = nextIdx
        const target = nodes[nextIdx]
        target.scrollIntoView?.({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
        target.classList.add('is-located-flash')
        window.setTimeout(() => target.classList.remove('is-located-flash'), 1200)
        target.click()
        return
      }
      if (conflictedCount > 0) {
        const overview = card.querySelector<HTMLElement>('.evidence-overview')
        overview?.scrollIntoView?.({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
      }
    },
    [conflictedCount],
  )

  useEffect(() => {
    if (!focusReading || printPreview) {
      setReadingProgress(0)
      return
    }
    let rafId = 0
    const updateProgress = () => {
      rafId = 0
      const card = workbenchRef.current?.querySelector<HTMLElement>('.run-report-card')
      if (!card) return
      const rect = card.getBoundingClientRect()
      const total = Math.max(1, rect.height - window.innerHeight * 0.65)
      const passed = Math.max(0, -rect.top + 88)
      setReadingProgress(Math.max(0, Math.min(100, Math.round((passed / total) * 100))))
    }
    const onScroll = () => {
      if (rafId === 0) rafId = window.requestAnimationFrame(updateProgress)
    }
    updateProgress()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (rafId !== 0) window.cancelAnimationFrame(rafId)
    }
  }, [focusReading, printPreview])

  useEffect(() => {
    if (printPreview || !markdown || streaming) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (
        document.querySelector(
          '[aria-modal="true"], .ui-select-popover, .run-export-menu[open], .dock-recent[open], .cite-loupe, .selection-bubble',
        )
      ) {
        return
      }
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.key === ']' && hasConflicts) {
        event.preventDefault()
        jumpToConflict(1)
      } else if (event.key === '[' && hasConflicts) {
        event.preventDefault()
        jumpToConflict(-1)
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault()
        setFocusReading((value) => !value)
      } else if (event.key === 'Escape' && focusReading && activeCitation == null) {
        setFocusReading(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [printPreview, markdown, streaming, hasConflicts, jumpToConflict, focusReading, activeCitation])

  const effectiveLeftCollapsed = !isNarrowRail && leftCollapsed
  const effectiveRightCollapsed = !isNarrowRail && rightCollapsed
  const hasStepLoadError = Boolean(narrative.isError || workspace.isError)
  const effectiveLeftTab: 'toc' | 'steps' =
    tocHeadings.length === 0
      ? 'steps'
      : (leftTabChoice ?? (hasStepLoadError || liveActive ? 'steps' : 'toc'))
  const effectiveRightTab: 'evidence' | 'artifacts' = isNarrowRail
    ? 'artifacts'
    : (rightTabChoice ?? (activeCitation != null ? 'evidence' : 'artifacts'))
  const hasStructuredPanels = Boolean(id && dbFinished && structuredDocument.data?.content_version)
  const hasDeliverablesPanel = Boolean(id && dbFinished && detail.data?.report)

  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404
    return (
      <section className="panel run-missing" role="alert">
        <span className="empty-state-icon" aria-hidden="true">
          <AppIcon name="circle-x" size={24} />
        </span>
        <h1 className="empty-state-title">{notFound ? '任务不存在' : '加载任务详情失败'}</h1>
        <p className="hint">
          {notFound
            ? '运行不存在或已被删除，请回历史页确认。'
            : `加载运行详情失败：${detail.error instanceof Error ? detail.error.message : '未知错误'}`}
        </p>
        <div className="run-missing-actions">
          {!notFound && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={detail.isFetching}
              onClick={() => void detail.refetch()}
            >
              <AppIcon
                name={detail.isFetching ? 'loader' : 'refresh'}
                size={15}
                className={detail.isFetching ? 'spin' : undefined}
                aria-hidden="true"
              />
              {detail.isFetching ? '正在重试…' : '重试'}
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={() => navigate('/history')}>
            返回任务记录
          </button>
        </div>
      </section>
    )
  }

  return (
    <div
      className={`run-page run-workbench${liveActive ? ' is-live' : ''}${focusReading && !printPreview ? ' is-focus-reading' : ''}`}
      ref={workbenchRef}
    >
      {focusReading && !printPreview && (
        <div className="run-reading-progress" aria-hidden="true">
          <span style={{ transform: `scaleX(${readingProgress / 100})` }} />
        </div>
      )}
      <header className={`run-head${canFollowUp ? ' has-followup' : ''}`}>
        <div className="run-head-main">
          <div className="run-head-meta">
            <StatusBadge status={status} />
            {id && (
              <span className="run-serial-stamp" aria-hidden="true">
                #{id.slice(0, 8)}
              </span>
            )}
            {lineage && (
              <Link
                className="stamp stamp-active run-lineage-link"
                to={`/runs/${encodeURIComponent(lineage.parentId)}`}
                title={`点击返回母任务 #${lineage.parentId.slice(0, 8)}`}
              >
                <AppIcon name="undo" size={12} aria-hidden="true" />
                源自母任务 #{lineage.parentId.slice(0, 8)}（{lineage.label}）
              </Link>
            )}
            {runTemplate.data?.template && (
              <span className="run-head-type">
                <AppIcon name="file" size={13} aria-hidden="true" />
                {runTemplate.data.template.title}
              </span>
            )}
            {persistedIntent?.tier && (
              <span className="run-head-tier" aria-hidden="true">
                {INTENT_TIER_LABEL[persistedIntent.tier] ?? '标准路由'}
              </span>
            )}
            {createdAt && (
              <span className="run-head-time">
                <AppIcon name="clock" size={13} aria-hidden="true" />
                {createdAt}
              </span>
            )}
          </div>
          <h1 className="run-q">{query || '加载中…'}</h1>
          {id && <TagEditor runId={id} tags={detail.data?.tags ?? []} readOnly={!canMutate} />}
          {stream.status === 'disconnected' && !dbFinished && (
            <span className="run-head-note" role="status">
              <AppIcon name="refresh" size={13} aria-hidden="true" />
              实时连接已断开，正在轮询获取进度…
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setStreamRestartToken((v) => v + 1)}
              >
                重新连接
              </button>
            </span>
          )}
          {resume.isError && !resuming && (
            <span className="error-text small" role="alert">
              恢复失败：{resume.error instanceof Error ? resume.error.message : '未知错误'}
            </span>
          )}
        </div>
        <div className="run-head-actions">
          {id && runTemplate.data?.template.input_kind === 'paper' && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => navigate(`/runs/${encodeURIComponent(id)}/read`)}
              onPointerEnter={() => prefetchPage('reader')}
              onFocus={() => prefetchPage('reader')}
            >
              <AppIcon name="book" size={14} aria-hidden="true" />
              对照原文阅读
            </button>
          )}
          {canResume && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={resumeRun}
              disabled={resume.isPending}
            >
              <AppIcon name="refresh" size={14} aria-hidden="true" />
              {resume.isPending ? '恢复中' : '恢复运行'}
            </button>
          )}
          {(canCancel || status === 'cancelling') && (
            <button
              type="button"
              className="btn btn-sm danger"
              disabled={cancel.isPending || status === 'cancelling'}
              onClick={() =>
                cancel.mutate(undefined, {
                  onSuccess: () => toast.show({ tone: 'info', title: '已请求取消运行' }),
                  onError: (err) =>
                    toast.show({
                      tone: 'error',
                      title: '取消运行失败',
                      detail: err instanceof Error ? err.message : '请稍后重试',
                    }),
                })
              }
            >
              <AppIcon name="stop" size={14} aria-hidden="true" />
              {status === 'cancelling' || cancel.isPending ? '取消中' : '取消运行'}
            </button>
          )}
          {canDerive && (
            <button type="button" className="btn btn-sm" onClick={showDerivation}>
              <AppIcon name="branch" size={14} aria-hidden="true" />
              用本结果继续
            </button>
          )}
          {canFollowUp && (
            <button
              type="button"
              className={`btn ${status === 'needs_review' ? 'btn-secondary' : 'btn-primary'} btn-sm run-followup`}
              onClick={askFollowUp}
            >
              <AppIcon name="chat" size={14} aria-hidden="true" />
              继续追问
            </button>
          )}
        </div>
      </header>

      {!printPreview && (
        <div className="run-verdict-ruler" role="region" aria-label="审定与运行摘要">
          <div className="run-verdict-metrics">
            <span className={`run-verdict-state is-${status}`}>
              <i className="run-verdict-dot" aria-hidden="true" />
              <strong>
                {liveActive
                  ? progress.currentLabel || '正在执行研究'
                  : status === 'done'
                    ? '已完成审定'
                    : (PROCESS_STATUS[status] ?? status)}
              </strong>
            </span>
            {liveSubStatus && (
              <>
                <span className="run-verdict-sep" aria-hidden="true" />
                <span
                  className={`stamp ${liveSubStatus.tone === 'caution' ? 'stamp-caution' : 'stamp-active'} run-live-substatus`}
                  role="status"
                >
                  {liveSubStatus.label}
                </span>
              </>
            )}
            <span className="run-verdict-sep" aria-hidden="true" />
            <span className="run-verdict-cell">
              <b>{verifiedCountMetric.count}</b> {verifiedCountMetric.label}
            </span>
            {quality && (
              <>
                <span className="run-verdict-sep" aria-hidden="true" />
                <span className="run-verdict-cell">
                  <b>
                    {quality.passed}/{quality.total}
                  </b>{' '}
                  质量门通过
                </span>
              </>
            )}
            <span className="run-verdict-sep" aria-hidden="true" />
            <span className="run-verdict-cell">
              耗时 <b>{formatVerdictElapsed(displayElapsed)}</b>
            </span>
            {thoughtLines.length > 0 && (
              <>
                <span className="run-verdict-sep" aria-hidden="true" />
                <span className="run-engraving-ticks" aria-hidden="true">
                  {thoughtLines.slice(0, 12).map((line, index) => (
                    <i key={index} className={`is-${line.state}`} />
                  ))}
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm run-telemetry-toggle"
            aria-expanded={telemetryOpen}
            onClick={() => setTelemetryOpenOverride(!telemetryOpen)}
          >
            <span>{telemetryOpen ? '收起运行遥测' : '运行遥测'}</span>
            <AppIcon
              name={telemetryOpen ? 'chevron-down' : 'chevron-right'}
              size={14}
              aria-hidden="true"
            />
          </button>
        </div>
      )}

      {!printPreview && <RunSectionNav scope={workbenchRef} />}

      {status === 'cancelling' && detail.data?.status_notice && (
        <div className="run-validation-note is-warning" role="status">
          <AppIcon name="alert" size={16} aria-hidden="true" />
          <p>{detail.data.status_notice}</p>
        </div>
      )}

      <RunNextStep
        status={status}
        workflow={activeWorkflowState}
        issues={reviewIssues}
        flagged={flaggedItems}
        registry={deliverables.data}
        busy={reviseBusy}
        error={reviseError}
        onRevise={(mode) => void reviseRun(mode)}
        onLocate={printPreview ? undefined : locateIssue}
        onShowDeliverables={printPreview || deliverables.historical ? undefined : showDeliverables}
        onReadReport={printPreview || !markdown ? undefined : readReport}
      />

      {!printPreview && (
        <div className="run-dossier">
          <RunTaskSummary info={runTemplate.data} />
          <WorkflowStatePanel state={activeWorkflowState} />
        </div>
      )}

      {!printPreview && telemetryOpen && (
        <div className="run-telemetry-drawer">
          <div className="run-telemetry-bay">
            <StatsBar
              stats={stream.stats}
              detail={detail.data ?? null}
              progress={progress}
              live={liveStats}
              liveActive={liveActive}
              connectionStatus={connectionStatus}
              tokensEstimated={stream.tokensEstimated}
              quality={quality}
            />
            {id && (
              <ObservationDeck
                key={id}
                events={stream.events}
                live={liveActive}
                statusText={PROCESS_STATUS[status] ?? status}
                loading={!liveActive && (stream.status === 'idle' || stream.status === 'streaming')}
                incomplete={!liveActive && stream.status === 'disconnected'}
              />
            )}
            <ResearchSpectrum
              lines={thoughtLines}
              live={liveActive}
              conflictedCount={conflictedCount}
            />
          </div>

          {liveActive && (
            <div className="run-dossier">
              <RoleBindingSummary key={`roles-${id}`} events={stream.events} />
              <ModelReasoningPanel events={stream.events} live />
            </div>
          )}
        </div>
      )}

      {/* 打印预览独占阅读区域，屏幕中的运行活动由打印样式隐藏。 */}
      <div
        className={`run-columns run-workbench-grid${printPreview ? ' is-print-preview' : ''}${focusReading && !printPreview ? ' is-focus-reading' : ''}${effectiveLeftCollapsed && !focusReading ? ' is-left-collapsed' : ''}${effectiveRightCollapsed && !focusReading ? ' is-right-collapsed' : ''}${rightWide && !effectiveRightCollapsed && !focusReading ? ' is-right-wide' : ''}`}
      >
        {/* 左栏：报告生成后默认呈现章节目录 TOC，一键可切回执行脉络 */}
        <aside
          className={`run-left-pane${effectiveLeftCollapsed ? ' is-collapsed' : ''}`}
          aria-label="运行步骤与进展"
        >
          <div className="run-pane-head">
            {!effectiveLeftCollapsed &&
              (tocHeadings.length > 0 ? (
                <div
                  className="segmented segmented-sm run-left-tabs"
                  role="tablist"
                  aria-label="左栏视图"
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                    event.preventDefault()
                    const next = effectiveLeftTab === 'toc' ? 'steps' : 'toc'
                    setLeftTabChoice(next)
                    document.getElementById(`${leftTabBaseId}-tab-${next}`)?.focus()
                  }}
                >
                  <button
                    id={`${leftTabBaseId}-tab-toc`}
                    type="button"
                    role="tab"
                    className={effectiveLeftTab === 'toc' ? 'is-active' : undefined}
                    aria-selected={effectiveLeftTab === 'toc'}
                    aria-controls={`${leftTabBaseId}-panel-toc`}
                    tabIndex={effectiveLeftTab === 'toc' ? 0 : -1}
                    onClick={() => setLeftTabChoice('toc')}
                  >
                    专著章节
                  </button>
                  <button
                    id={`${leftTabBaseId}-tab-steps`}
                    type="button"
                    role="tab"
                    className={effectiveLeftTab === 'steps' ? 'is-active' : undefined}
                    aria-selected={effectiveLeftTab === 'steps'}
                    aria-controls={`${leftTabBaseId}-panel-steps`}
                    tabIndex={effectiveLeftTab === 'steps' ? 0 : -1}
                    onClick={() => setLeftTabChoice('steps')}
                  >
                    执行脉络
                  </button>
                </div>
              ) : (
                <span className="run-pane-label">执行脉络</span>
              ))}
            {!isNarrowRail && (
              <button
                type="button"
                className="btn btn-ghost btn-sm icon-button run-pane-toggle"
                aria-label={leftCollapsed ? '展开目录' : '收起目录'}
                title={leftCollapsed ? '展开目录' : '收起目录'}
                onClick={() => setLeftCollapsed((value) => !value)}
              >
                <AppIcon
                  name={leftCollapsed ? 'panel-open' : 'panel-close'}
                  size={14}
                  aria-hidden="true"
                />
              </button>
            )}
          </div>

          <div className="run-pane-body" hidden={effectiveLeftCollapsed}>
            {tocHeadings.length > 0 && (
              <div
                id={`${leftTabBaseId}-panel-toc`}
                role="tabpanel"
                aria-labelledby={`${leftTabBaseId}-tab-toc`}
                hidden={effectiveLeftTab !== 'toc'}
              >
                <nav className="run-toc-rail" aria-label="专著章节目录">
                  <ol className="run-toc-list">
                    {tocHeadings.map((heading) => (
                      <li
                        key={heading.id}
                        className={`run-toc-entry is-h${heading.level}${activeTocId === heading.id ? ' is-active' : ''}`}
                      >
                        <button
                          type="button"
                          className={`run-toc-link${activeTocId === heading.id ? ' is-active' : ''}`}
                          onClick={() => jumpToTocHeading(heading.id)}
                        >
                          <span className="run-toc-num" aria-hidden="true">
                            {heading.sectionNum}
                          </span>
                          <span className="run-toc-text">{heading.text}</span>
                          {(heading.conflictCount > 0 || heading.citationCount > 0) && (
                            <span
                              className={`run-toc-dot ${heading.conflictCount > 0 ? 'is-conflict' : 'is-verified'}`}
                              aria-hidden="true"
                              title={
                                heading.conflictCount > 0
                                  ? `${heading.conflictCount} 处来源分歧`
                                  : `${heading.citationCount} 处核验引用`
                              }
                            />
                          )}
                        </button>
                      </li>
                    ))}
                  </ol>
                </nav>
                {hasConflicts && (
                  <div className="run-toc-tools">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm run-conflict-jump"
                      onClick={() => jumpToConflict(1)}
                      title="循环定位存在分歧的引用（快捷键 [ / ]）"
                    >
                      <AppIcon name="alert" size={13} aria-hidden="true" />
                      <span>跳至下一冲突</span>
                      <span className="run-conflict-count tabular">
                        {conflictNodeCount || conflictedCount}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <div
              id={`${leftTabBaseId}-panel-steps`}
              role={tocHeadings.length > 0 ? 'tabpanel' : undefined}
              aria-labelledby={tocHeadings.length > 0 ? `${leftTabBaseId}-tab-steps` : undefined}
              className="run-left-steps-panel"
              hidden={effectiveLeftTab !== 'steps'}
            >
              <RunNarrative
                narrative={narrative.data}
                error={narrative.isError ? narrative.error : undefined}
                onRetry={retryNarrative}
                retrying={Boolean(narrative.isFetching)}
              />
              {narrative.data ? (
                <details className="run-step-details">
                  <summary>执行明细</summary>
                  <StepRail
                    workspace={workspace.data}
                    error={workspace.isError ? workspace.error : undefined}
                    onRetry={retryWorkspace}
                    retrying={Boolean(workspace.isFetching)}
                  />
                </details>
              ) : (
                <StepRail
                  workspace={workspace.data}
                  error={workspace.isError ? workspace.error : undefined}
                  onRetry={retryWorkspace}
                  retrying={Boolean(workspace.isFetching)}
                />
              )}
            </div>
          </div>
        </aside>
        <div
          className={`report-panel run-report-column${liveActive ? ' is-streaming' : ''}${printPreview ? ' is-print-preview' : ''}`}
        >
          <div className="run-report-stage">
            <section
              className="panel manuscript-folio specular-card run-report-card anim-reveal"
              tabIndex={-1}
              aria-labelledby="run-report-title"
            >
            <div className="run-report-toolbar">
              <h2 className="panel-title" id="run-report-title">
                <AppIcon name="book" size={16} aria-hidden="true" />
                研究报告
                {liveActive && <span className="badge info">生成中</span>}
              </h2>
              <div className="report-panel-tools">
                <ReportActions
                  markdown={markdown}
                  query={query}
                  runId={id}
                  includeHsiTables={includeHsiTables}
                  tableOptions={tableOptions}
                  documentReady={Boolean(structuredDocument.data)}
                  documentError={documentFailed ? structuredDocument.error : undefined}
                  onRetryDocument={retryDocument}
                  documentRetrying={Boolean(structuredDocument.isFetching)}
                  contentVersion={
                    preferPersistedReport && documentMarkdown
                      ? structuredDocument.data?.content_version
                      : undefined
                  }
                  supportFailed={
                    structuredDocument.data?.final_validation?.support_status === 'fail' ||
                    finalProseReview(detail.data)?.status === 'fail'
                  }
                  supportBlocked={
                    structuredDocument.data?.final_validation?.blocking_issues?.length === 0 &&
                    !structuredDocument.data.final_validation.fallback
                      ? false
                      : undefined
                  }
                  previewing={printPreview}
                  streaming={streaming}
                  deliverablesRegistry={deliverables.data}
                  onTogglePreview={togglePrintPreview}
                  onBeforePrint={handleBeforePrint}
                />
              </div>
            </div>
            {printPreview ? (
              <Suspense
                fallback={
                  <p className="muted small" role="status">
                    正在准备打印版式…
                  </p>
                }
              >
                <PrintableReport
                  markdown={markdown}
                  query={query}
                  runId={id}
                  findings={evidenceFindings}
                  citations={citations}
                  blockedSources={blockedSources}
                  createdAt={detail.data?.created_at}
                  preview
                  title={structuredDocument.data?.title}
                  document={structuredDocument.data}
                  supportFailed={finalProseReview(detail.data)?.status === 'fail'}
                />
              </Suspense>
            ) : (
              <>
                {!streaming &&
                  structuredDocument.data?.final_validation?.scope === 'source_processing' && (
                    <div className="run-validation-note" role="alert" aria-label="材料处理未完成">
                      <AppIcon name="shield" size={14} aria-hidden="true" />
                      <div>
                        <p>
                          部分检索或材料抽取未完成，本次没有生成正式交付。已有来源和结果已保留。
                        </p>
                        <ul>
                          {(structuredDocument.data.final_validation.issues ?? []).map(
                            (issue, index) => (
                              <li key={index}>{issue}</li>
                            ),
                          )}
                        </ul>
                      </div>
                    </div>
                  )}
                {!streaming &&
                  structuredDocument.data?.final_validation?.scope === 'citation_and_numbers' && (
                    <p className="run-validation-note" role="status">
                      <AppIcon name="shield" size={14} aria-hidden="true" />
                      <span>
                        {structuredDocument.data.final_validation.fallback
                          ? '正文未通过引用或数值检查，已替换为核验素材摘要。'
                          : '已检查正文的引用与数值一致性。'}
                        证据标签仅反映素材状态，不代表逐段语义审核。
                      </span>
                    </p>
                  )}
                <DeferredReportView
                  markdown={markdown}
                  streaming={streaming}
                  isLive={liveActive}
                  findings={evidenceFindings}
                  citations={citations}
                  blockedSources={blockedSources}
                  finalReview={finalProseReview(detail.data)}
                  bibliography={structuredDocument.data?.bibliography}
                  document={structuredDocument.data}
                  evidencePortalTarget={
                    !isNarrowRail && !printPreview && !focusReading ? evidenceRailHost : null
                  }
                  onActiveCitationChange={handleActiveCitationChange}
                  onAskSelection={canFollowUp ? askFollowUpSelection : undefined}
                />
              </>
            )}
            </section>
            {!printPreview && Boolean(markdown) && !streaming && (
              <div
                className="run-floating-dock liquid-pill bubble-pop"
                role="toolbar"
                aria-label="阅读与核验控制条"
              >
                <button
                  type="button"
                  className="run-dock-btn"
                  onClick={cycleReadingDensity}
                  title="切换阅读字号与行距（紧凑 / 标准 / 舒朗）"
                >
                  <span className="run-dock-aa" aria-hidden="true">
                    Aa
                  </span>
                  <span>{DENSITY_LABEL[readingDensity]}</span>
                </button>
                <span className="run-dock-sep" aria-hidden="true" />
                <button
                  type="button"
                  className={`run-dock-btn${focusReading ? ' is-active' : ''}`}
                  aria-pressed={focusReading}
                  onClick={() => setFocusReading((value) => !value)}
                  title="切换沉浸精读模式（快捷键 F）"
                >
                  <AppIcon name={focusReading ? 'eye-off' : 'book'} size={13} aria-hidden="true" />
                  <span>沉浸精读</span>
                </button>
                {hasConflicts && (
                  <>
                    <span className="run-dock-sep" aria-hidden="true" />
                    <button
                      type="button"
                      className="run-dock-btn is-conflict"
                      onClick={() => jumpToConflict(1)}
                      title="跳至下一处存在分歧的引用（快捷键 [ / ]）"
                    >
                      <AppIcon name="alert" size={13} aria-hidden="true" />
                      <span>跳至冲突</span>
                      <span className="run-conflict-count tabular">
                        {conflictNodeCount || conflictedCount}
                      </span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
          {!printPreview && (
            <>
              {id && documentFailed && (
                <section
                  className="panel run-document-error"
                  role="alert"
                  aria-label="结构化报告读取失败"
                >
                  <AppIcon name="circle-x" size={16} aria-hidden="true" />
                  <div>
                    <p>
                      结构化报告读取失败：
                      {structuredDocument.error instanceof Error
                        ? structuredDocument.error.message
                        : '请求未完成'}
                      。
                    </p>
                    <p className="hint">
                      阅读导览与人工验收需要它，读取成功后会出现；上方正文已按保存的版本显示。
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={Boolean(structuredDocument.isFetching)}
                    aria-busy={Boolean(structuredDocument.isFetching)}
                    onClick={retryDocument}
                  >
                    <AppIcon
                      name={structuredDocument.isFetching ? 'loader' : 'refresh'}
                      size={14}
                      className={structuredDocument.isFetching ? 'spin' : ''}
                      aria-hidden="true"
                    />
                    重试
                  </button>
                </section>
              )}
              {id && dbFinished && structuredDocument.data?.content_version && (
                <Suspense fallback={<FinishedPanelFallback label="阅读导览" />}>
                  <ReadingMapPanel
                    runId={id}
                    documentVersion={structuredDocument.data.content_version}
                    includeHsiTables={includeHsiTables}
                    onRefreshVersion={() => {
                      void structuredDocument.refetch()
                    }}
                    onLocate={(anchor, unitId) =>
                      navigate(`/runs/${encodeURIComponent(id)}/read`, {
                        state: {
                          readingAnchor: {
                            runId: id,
                            documentVersion: structuredDocument.data!.content_version,
                            includeHsiTables,
                            unitId,
                            anchor: {
                              document_id: anchor.document_id,
                              pdf_available: anchor.pdf_available,
                              quote: anchor.quote,
                              quote_truncated: anchor.quote_truncated,
                              quote_redacted: anchor.quote_redacted,
                            },
                          },
                        },
                      })
                    }
                  />
                </Suspense>
              )}
              {id && dbFinished && structuredDocument.data?.content_version && (
                <Suspense fallback={<FinishedPanelFallback label="人工验收" />}>
                  <AcceptancePanel
                    key={`acceptance-${id}`}
                    runId={id}
                    documentVersion={structuredDocument.data.content_version}
                    deliveryVersion={deliverables.data?.content_version}
                    includeHsiTables={includeHsiTables}
                    onRefreshVersion={() => {
                      void structuredDocument.refetch()
                    }}
                  />
                </Suspense>
              )}
              {id && dbFinished && detail.data?.report && (
                <Suspense fallback={<FinishedPanelFallback label="交付物" />}>
                  <DeliverablesPanel
                    key={`deliverables-${id}`}
                    runId={id}
                    registry={deliverables.data}
                    historicalRegistry={deliverables.historical}
                    sourceVersion={structuredDocument.data?.source_version}
                    loading={deliverables.isLoading}
                    error={deliverables.error}
                    onReload={() => void deliverables.refetch()}
                    onUpdated={canBuildDelivery ? deliverables.setRegistry : undefined}
                    onRevisionCreated={canBuildDelivery ? (runId) => navigate(`/runs/${encodeURIComponent(runId)}`) : undefined}
                    // 本身就是派生产物的任务（幻灯片、导图）不解释「为什么不能继续生成」。
                    explainDerivation={
                      !runTemplate.isPending && runTemplate.data?.template.entry !== 'derived'
                    }
                  />
                </Suspense>
              )}
            </>
          )}
          {!printPreview && (
            <>
              {/* 按需挂载打印 DOM：屏幕上默认不挂载以减少首屏与交互期开销，
                  Ctrl+P（beforeprint）与「打印」按钮触发前同步挂载。 */}
              {printMounted && !streaming && Boolean(markdown) && (
                <Suspense fallback={null}>
                  <PrintableReport
                    markdown={markdown}
                    query={query}
                    runId={id}
                    findings={evidenceFindings}
                    citations={citations}
                    blockedSources={blockedSources}
                    createdAt={detail.data?.created_at}
                    document={structuredDocument.data}
                    title={structuredDocument.data?.title}
                    supportFailed={finalProseReview(detail.data)?.status === 'fail'}
                  />
                </Suspense>
              )}
            </>
          )}
        </div>
        {/* 右栏：原位引文对勘席 + 产物文件与事件流（宽屏点 [n] 原位切换，零版心横跳） */}
        {!printPreview && (
          <aside
            className={`run-right-pane${effectiveRightCollapsed ? ' is-collapsed' : ''}${rightWide ? ' is-wide' : ''}`}
            aria-label="产物与活动"
          >
            <div className="run-pane-head">
              {!effectiveRightCollapsed && !isNarrowRail && (
                <div
                  className="segmented segmented-sm run-right-tabs"
                  role="tablist"
                  aria-label="右栏视图"
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                    event.preventDefault()
                    const next = effectiveRightTab === 'evidence' ? 'artifacts' : 'evidence'
                    setRightTabChoice(next)
                    document.getElementById(`${rightTabBaseId}-tab-${next}`)?.focus()
                  }}
                >
                  <button
                    id={`${rightTabBaseId}-tab-evidence`}
                    type="button"
                    role="tab"
                    className={effectiveRightTab === 'evidence' ? 'is-active' : undefined}
                    aria-selected={effectiveRightTab === 'evidence'}
                    aria-controls={`${rightTabBaseId}-panel-evidence`}
                    tabIndex={effectiveRightTab === 'evidence' ? 0 : -1}
                    onClick={() => setRightTabChoice('evidence')}
                  >
                    {activeCitation != null ? `对勘 [${activeCitation.display}]` : '对勘'}
                  </button>
                  <button
                    id={`${rightTabBaseId}-tab-artifacts`}
                    type="button"
                    role="tab"
                    className={effectiveRightTab === 'artifacts' ? 'is-active' : undefined}
                    aria-selected={effectiveRightTab === 'artifacts'}
                    aria-controls={`${rightTabBaseId}-panel-artifacts`}
                    tabIndex={effectiveRightTab === 'artifacts' ? 0 : -1}
                    onClick={() => setRightTabChoice('artifacts')}
                  >
                    产物与活动
                  </button>
                </div>
              )}
              {!isNarrowRail && (
                <div className="run-pane-controls">
                  {!effectiveRightCollapsed && (
                    <button
                      type="button"
                      className={`btn btn-ghost btn-sm icon-button run-pane-width${rightWide ? ' is-active' : ''}`}
                      aria-pressed={rightWide}
                      aria-label={rightWide ? '切换标准宽度（320px）' : '切换宽幅对勘（420px）'}
                      title={rightWide ? '标准宽度（320px）' : '宽幅对勘（420px）'}
                      onClick={() => setRightWide((value) => !value)}
                    >
                      <AppIcon name="arrow-left-right" size={14} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm icon-button run-pane-toggle"
                    aria-label={rightCollapsed ? '展开对勘席' : '收起对勘席'}
                    title={rightCollapsed ? '展开对勘席' : '收起对勘席'}
                    onClick={() => setRightCollapsed((value) => !value)}
                  >
                    <AppIcon
                      name={rightCollapsed ? 'panel-open' : 'panel-close'}
                      size={14}
                      aria-hidden="true"
                    />
                  </button>
                </div>
              )}
            </div>
            <div className="run-pane-body" hidden={effectiveRightCollapsed}>
              <div
                id={`${rightTabBaseId}-panel-evidence`}
                role={isNarrowRail ? undefined : 'tabpanel'}
                aria-labelledby={isNarrowRail ? undefined : `${rightTabBaseId}-tab-evidence`}
                hidden={effectiveRightTab !== 'evidence'}
              >
                <div
                  ref={setEvidenceRailHost}
                  className="run-evidence-rail-host"
                  hidden={effectiveRightTab !== 'evidence'}
                />
                {effectiveRightTab === 'evidence' && activeCitation == null && (
                  <div className="run-evidence-placeholder">
                    <AppIcon name="file-search" size={18} aria-hidden="true" />
                    <p>单击正文中的 [n] 引用角标，在此原位对勘原文摘录与交叉印证。</p>
                  </div>
                )}
              </div>
              <div
                id={`${rightTabBaseId}-panel-artifacts`}
                role={isNarrowRail ? undefined : 'tabpanel'}
                aria-labelledby={isNarrowRail ? undefined : `${rightTabBaseId}-tab-artifacts`}
                className="run-right-artifacts-panel"
                hidden={effectiveRightTab !== 'artifacts'}
              >
                {dbFinished && (hasStructuredPanels || hasDeliverablesPanel) && (
                  <div className="run-right-jumps" aria-label="工作区快捷跳转">
                    <span className="run-right-jumps-label">下方工作区</span>
                    <div className="run-right-jumps-row">
                      {hasStructuredPanels && (
                        <>
                          <button
                            type="button"
                            className="run-jump-chip"
                            onClick={() => jumpToPanel('.reading-map')}
                          >
                            阅读导览
                          </button>
                          <button
                            type="button"
                            className="run-jump-chip"
                            onClick={() => jumpToPanel('.acceptance-panel')}
                          >
                            人工验收
                          </button>
                        </>
                      )}
                      {hasDeliverablesPanel && (
                        <button
                          type="button"
                          className="run-jump-chip"
                          onClick={showDeliverables}
                        >
                          交付物
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {id && (
                  <FileTree
                    runId={id}
                    workspace={workspace.data}
                    error={workspace.isError ? workspace.error : undefined}
                    onRetry={retryWorkspace}
                    retrying={Boolean(workspace.isFetching)}
                  />
                )}
                <details className="panel run-timeline-panel" open={liveActive}>
                  <summary className="run-collapsible-head">
                    <span className="panel-title">
                      <AppIcon name="activity" size={15} aria-hidden="true" />
                      实时活动
                    </span>
                    <AppIcon name="chevron-down" size={15} aria-hidden="true" />
                  </summary>
                  <EventTimeline events={stream.events} streaming={streaming} />
                </details>
                {stream.dag && (
                  <section className="panel run-dag-panel">
                    <h3 className="panel-title">子问题依赖</h3>
                    <DagView dag={stream.dag} />
                  </section>
                )}
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* 意图判定与编排流水线属于诊断信息：默认折叠，放在页面底部 */}
      {!printPreview && (
        <details
          className="panel run-diagnostics"
          onToggle={(event) => {
            if (event.currentTarget.open && !diagnosticsOpened) setDiagnosticsOpened(true)
          }}
        >
          <summary className="run-collapsible-head">
            <span className="panel-title">
              <AppIcon name="gauge" size={15} aria-hidden="true" />
              诊断详情
            </span>
            <span className="hint">诊断信息，用于排查路由与编排</span>
            <AppIcon name="chevron-down" size={15} aria-hidden="true" />
          </summary>
          {diagnosticsOpened && (
            <div className="run-diagnostics-body">
              <IntentPanel intent={detail.data?.intent ?? null} />
              <OrchestrationPipeline
                execution={detail.data?.orchestration}
                events={stream.events}
                runStatus={status}
              />
            </div>
          )}
        </details>
      )}
    </div>
  )
}
