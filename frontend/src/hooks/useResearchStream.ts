import { useEffect, useRef, useState } from 'react'
import { streamRun } from '../api/client'
import { appendResearchEvent } from '../lib/researchEvents'
import { isTerminalRunStatus } from '../lib/runStatus'
import type { DagData, Report, ResearchEvent, RunStats, TerminalRunStatus } from '../types'

// disconnected：连接中断但运行未到终态——由 RunPage 的详情轮询接管兜底
export type StreamStatus = 'idle' | 'streaming' | 'disconnected' | TerminalRunStatus

export interface ResearchStreamState {
  events: ResearchEvent[] // 活动及按调用合并的思考内容，分别交给对应视图
  reportMarkdown: string // token.delta 累加 / report 事件覆盖
  status: StreamStatus
  stats: RunStats | null
  dag: DagData | null
  elapsed: number // 直播耗时下界（已收到事件里的最大 elapsed）
  tokens: number // 直播累计 token（最新事件携带）
  tokensEstimated: boolean // Token 是否包含实时估算值
  findings: number // 直播累计发现数（finding 事件 data.count 之和）
}

export interface UseResearchStreamOptions {
  /** 历史已落库任务跳过长思考流（reasoning_delta）回放与拼接，释放内存与主线程 */
  skipReasoning?: boolean
}

const BATCH_FLUSH_MS = 60

const INITIAL: ResearchStreamState = {
  events: [],
  reportMarkdown: '',
  status: 'idle',
  stats: null,
  dag: null,
  elapsed: 0,
  tokens: 0,
  tokensEstimated: false,
  findings: 0,
}

// 只有 ORCHESTRATOR 的终态事件才结束运行；
// RESEARCHER 等阶段的 error 是被隔离的单点失败，运行仍在继续。
export function isTerminal(ev: ResearchEvent): boolean {
  return ev.stage === 'ORCHESTRATOR' && isTerminalRunStatus(ev.type)
}

/** 判断事件是否仅携带模型思考增量（无 DAG、模型调用元数据或来源审计负载） */
export function isPureReasoningEvent(ev: ResearchEvent): boolean {
  if (ev.type !== 'info') return false
  const data = ev.data
  if (!data || typeof data.reasoning_delta !== 'string') return false
  return (
    !data.dag &&
    !data.source_policy &&
    !data.model_call &&
    !data.model_queue &&
    !data.llm_usage &&
    !data.role_binding
  )
}

function stripReasoningEvent(ev: ResearchEvent): ResearchEvent | null {
  if (isPureReasoningEvent(ev)) return null
  if (ev.data && typeof ev.data.reasoning_delta === 'string') {
    const nextData = { ...ev.data }
    delete nextData.reasoning_delta
    return { ...ev, data: nextData }
  }
  return ev
}

// 纯归并函数：把一个 SSE 事件并入当前状态（便于单测）。
export function reduceStream(prev: ResearchStreamState, ev: ResearchEvent): ResearchStreamState {
  // A replay buffer can contain events after the orchestrator terminal event.
  // Once terminal, never let stale trailing events overwrite the final state.
  if (isTerminalRunStatus(prev.status)) {
    return prev
  }
  // 直播统计：耗时取已见最大值（单调），token 取事件携带的累计值（缺省沿用旧值）。
  // 含 token 事件——合成阶段 token 增量持续到达，可让耗时平滑推进。
  const base: ResearchStreamState = {
    ...prev,
    elapsed: Math.max(prev.elapsed, ev.elapsed ?? 0),
    tokens: ev.tokens ?? prev.tokens,
    tokensEstimated: ev.tokens_estimated ?? prev.tokensEstimated,
  }
  const events =
    ev.type === 'token' || ev.type === 'report' ? base.events : appendResearchEvent(base.events, ev)
  switch (ev.type) {
    case 'token': {
      const delta = (ev.data as { delta?: string } | null)?.delta ?? ''
      return {
        ...base,
        reportMarkdown: ev.data?.replace === true ? delta : base.reportMarkdown + delta,
      }
    }
    case 'report': {
      const report = ev.data as unknown as Report | null
      return report?.markdown ? { ...base, reportMarkdown: report.markdown } : base
    }
    case 'finding': {
      const count = (ev.data as { count?: number } | null)?.count ?? 0
      return { ...base, findings: base.findings + count, events }
    }
    case 'done':
    case 'needs_review':
      if (!isTerminal(ev)) {
        return { ...base, events }
      }
      return {
        ...base,
        status: ev.type,
        stats: (ev.data as unknown as RunStats | null) ?? base.stats,
        events,
      }
    case 'error':
      if (!isTerminal(ev)) {
        // 非致命的单点失败：只进时间线，不终止整次运行的展示
        return { ...base, events }
      }
      return { ...base, status: 'error', events }
    case 'cancelled':
      if (!isTerminal(ev)) {
        return { ...base, events }
      }
      return { ...base, status: 'cancelled', events }
    case 'info': {
      const dag = (ev.data as { dag?: DagData } | null)?.dag
      return { ...base, dag: dag ?? base.dag, events }
    }
    default:
      // start / round → 时间线
      return { ...base, events }
  }
}

/**
 * 订阅某次研究的 SSE 事件流。后端 /api/runs/{id}/stream 自动二选一：
 * 进行中实时推送，已结束则从库回放（回放也包含 done/error 事件）。
 *
 * 连接中断时携带 Last-Event-ID 有界重连；多次失败后由详情轮询兜底。
 */
export function useResearchStream(
  runId: string | null,
  restartToken = 0,
  options?: UseResearchStreamOptions,
): ResearchStreamState {
  const skipReasoning = Boolean(options?.skipReasoning)
  const skipReasoningRef = useRef(skipReasoning)
  skipReasoningRef.current = skipReasoning
  const [state, setState] = useState<ResearchStreamState>(INITIAL)

  useEffect(() => {
    if (!skipReasoning) return
    setState((prev) => {
      const hasReasoning = prev.events.some(
        (event) => typeof event.data?.reasoning_delta === 'string',
      )
      if (!hasReasoning) return prev
      const nextEvents: ResearchEvent[] = []
      for (const event of prev.events) {
        const stripped = stripReasoningEvent(event)
        if (stripped) nextEvents.push(stripped)
      }
      return { ...prev, events: nextEvents }
    })
  }, [skipReasoning])

  useEffect(() => {
    if (!runId) {
      setState(INITIAL)
      return
    }
    setState({ ...INITIAL, status: 'streaming' })
    const controller = new AbortController()
    let disposed = false
    let terminal = false
    let lastEventId: string | undefined
    let pendingEvents: ResearchEvent[] = []
    let tokenParts: string[] = []
    let tokenEvent: ResearchEvent | null = null
    let batchTimer: ReturnType<typeof setTimeout> | undefined

    const pushBufferedTokens = () => {
      if (!tokenEvent) return
      pendingEvents.push({
        ...tokenEvent,
        data: { ...tokenEvent.data, delta: tokenParts.join('') },
      })
      tokenEvent = null
      tokenParts = []
    }

    const flushPending = () => {
      clearTimeout(batchTimer)
      batchTimer = undefined
      pushBufferedTokens()
      if (disposed || pendingEvents.length === 0) return
      const batch = pendingEvents
      pendingEvents = []
      if (skipReasoningRef.current) {
        const filtered: ResearchEvent[] = []
        for (const item of batch) {
          const stripped = stripReasoningEvent(item)
          if (stripped) filtered.push(stripped)
        }
        if (filtered.length === 0) return
        setState((prev) => filtered.reduce(reduceStream, prev))
        return
      }
      setState((prev) => batch.reduce(reduceStream, prev))
    }

    const onMessage = (data: string, eventId?: string) => {
      // streamRun may dispatch several already-buffered SSE events
      // synchronously. Abort stops future reads, but not callbacks already
      // queued in the current buffer.
      if (disposed || terminal) return
      let ev: ResearchEvent
      try {
        ev = JSON.parse(data) as ResearchEvent
      } catch {
        return
      }
      if (eventId) lastEventId = eventId
      if (skipReasoningRef.current) {
        const stripped = stripReasoningEvent(ev)
        if (!stripped) return
        ev = stripped
      }
      if (ev.type === 'token') {
        if (ev.data?.replace === true) {
          pushBufferedTokens()
          pendingEvents.push(ev)
          batchTimer ??= setTimeout(flushPending, BATCH_FLUSH_MS)
          return
        }
        tokenParts.push((ev.data as { delta?: string } | null)?.delta ?? '')
        tokenEvent = ev
        batchTimer ??= setTimeout(flushPending, BATCH_FLUSH_MS)
        return
      }
      pushBufferedTokens()
      pendingEvents.push(ev)
      if (isTerminal(ev)) {
        flushPending()
        terminal = true
        controller.abort()
        return
      }
      batchTimer ??= setTimeout(flushPending, BATCH_FLUSH_MS)
    }

    void (async () => {
      const maxReconnects = 5
      for (let retry = 0; retry <= maxReconnects && !disposed && !terminal; retry += 1) {
        try {
          await streamRun(runId, onMessage, controller.signal, lastEventId)
          flushPending()
        } catch (error: unknown) {
          flushPending()
          if (
            disposed ||
            terminal ||
            (error instanceof DOMException && error.name === 'AbortError')
          ) {
            return
          }
        }
        if (disposed || terminal) return
        if (retry === maxReconnects) break
        await new Promise((resolve) => window.setTimeout(resolve, Math.min(4000, 250 * 2 ** retry)))
      }
      if (!disposed && !terminal) {
        flushPending()
        setState((prev) =>
          prev.status === 'streaming' ? { ...prev, status: 'disconnected' } : prev,
        )
      }
    })()

    return () => {
      disposed = true
      clearTimeout(batchTimer)
      controller.abort()
    }
  }, [restartToken, runId])

  return state
}
