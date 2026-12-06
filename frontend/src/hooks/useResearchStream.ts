import { useEffect, useRef, useState } from 'react'
import { ApiError, streamRun } from '../api/client'
import { appendResearchEvent } from '../lib/researchEvents'
import { isTerminalRunStatus } from '../lib/runStatus'
import type { DagData, Report, ResearchEvent, RunStats, TerminalRunStatus } from '../types'

// disconnected：连接暂断但运行未到终态——后台按上限 15s 指数退避持续自愈重连，同时激活详情轮询兜底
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
  findings: number // 直播累计核验发现数（优先读取 finding 事件 data.verified_count ?? data.count）
}

export interface UseResearchStreamOptions {
  /** 历史已落库任务跳过长思考流（reasoning_delta）回放与拼接，释放内存与主线程 */
  skipReasoning?: boolean
}

const BATCH_FLUSH_MS = 60
const MAX_BACKOFF_MS = 15_000
const DISCONNECTED_BANNER_THRESHOLD = 3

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
    status: prev.status === 'disconnected' ? 'streaming' : prev.status,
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
      const payload = ev.data as { verified_count?: number; count?: number } | null
      const raw = payload?.verified_count ?? payload?.count ?? 0
      const count = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, raw) : 0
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
 * 活跃运行期连接中断时携带 Last-Event-ID 按上限 15s 的指数退避持续重连，
 * 短暂网络切换或切片让出不再永久断流；高频思考与正文增量在窗口内合并以消除重绘闪烁。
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

    const coalesceBatch = (items: ResearchEvent[]): ResearchEvent[] => {
      if (items.length <= 1) return items
      const out: ResearchEvent[] = []
      const reasoningIndex = new Map<string, number>()
      for (const item of items) {
        const data = item.data
        if (
          item.type === 'info' &&
          typeof data?.reasoning_delta === 'string' &&
          typeof data.call_id === 'string'
        ) {
          const key = `${item.stage}\0${data.call_id}`
          const existingIdx = reasoningIndex.get(key)
          if (existingIdx !== undefined) {
            const existing = out[existingIdx]
            out[existingIdx] = {
              ...existing,
              elapsed: Math.max(existing.elapsed ?? 0, item.elapsed ?? 0),
              tokens: item.tokens ?? existing.tokens,
              tokens_estimated: item.tokens_estimated ?? existing.tokens_estimated,
              data: {
                ...existing.data,
                ...data,
                reasoning_delta: String(existing.data?.reasoning_delta ?? '') + data.reasoning_delta,
              },
            }
            continue
          }
          reasoningIndex.set(key, out.length)
        } else if (item.type === 'token' && data?.replace !== true && out.length > 0) {
          const prevItem = out[out.length - 1]
          if (prevItem.type === 'token' && prevItem.data?.replace !== true) {
            out[out.length - 1] = {
              ...prevItem,
              elapsed: Math.max(prevItem.elapsed ?? 0, item.elapsed ?? 0),
              tokens: item.tokens ?? prevItem.tokens,
              tokens_estimated: item.tokens_estimated ?? prevItem.tokens_estimated,
              data: {
                ...prevItem.data,
                delta:
                  String((prevItem.data as { delta?: string } | null)?.delta ?? '') +
                  String((data as { delta?: string } | null)?.delta ?? ''),
              },
            }
            continue
          }
        }
        out.push(item)
      }
      return out
    }

    const applyBatch = (items: ResearchEvent[]) => {
      setState((prev) => {
        const next = items.reduce(reduceStream, prev)
        if (
          next.events === prev.events &&
          next.reportMarkdown === prev.reportMarkdown &&
          next.status === prev.status &&
          next.stats === prev.stats &&
          next.dag === prev.dag &&
          next.elapsed === prev.elapsed &&
          next.tokens === prev.tokens &&
          next.tokensEstimated === prev.tokensEstimated &&
          next.findings === prev.findings
        ) {
          return prev
        }
        return next
      })
    }

    const flushPending = () => {
      clearTimeout(batchTimer)
      batchTimer = undefined
      pushBufferedTokens()
      if (disposed || pendingEvents.length === 0) return
      const batch = coalesceBatch(pendingEvents)
      pendingEvents = []
      if (skipReasoningRef.current) {
        const filtered: ResearchEvent[] = []
        for (const item of batch) {
          const stripped = stripReasoningEvent(item)
          if (stripped) filtered.push(stripped)
        }
        if (filtered.length === 0) return
        applyBatch(filtered)
        return
      }
      applyBatch(batch)
    }

    let receivedInAttempt = false
    let backoffTimer: ReturnType<typeof setTimeout> | undefined

    const onMessage = (data: string, eventId?: string) => {
      // streamRun may dispatch several already-buffered SSE events
      // synchronously. Abort stops future reads, but not callbacks already
      // queued in the current buffer.
      if (disposed || terminal) return
      receivedInAttempt = true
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
      // 纯思考增量到达时不打断正在缓冲的正文 token 拼接，交由同一节流窗口平滑合并。
      if (!isPureReasoningEvent(ev)) {
        pushBufferedTokens()
      }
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
      let retry = 0
      while (!disposed && !terminal && !skipReasoningRef.current) {
        receivedInAttempt = false
        let retryAfterMs: number | undefined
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
          if (error instanceof ApiError) {
            if (error.status === 401) {
              setState((prev) =>
                prev.status === 'streaming' ? { ...prev, status: 'disconnected' } : prev,
              )
              await new Promise<void>((resolve) => {
                const done = () => {
                  window.removeEventListener('dr:credentials-changed', done)
                  controller.signal.removeEventListener('abort', done)
                  resolve()
                }
                if (controller.signal.aborted) {
                  resolve()
                  return
                }
                window.addEventListener('dr:credentials-changed', done, { once: true })
                controller.signal.addEventListener('abort', done, { once: true })
              })
              if (disposed || terminal) return
              retry = 0
              setState((prev) =>
                prev.status === 'disconnected' ? { ...prev, status: 'streaming' } : prev,
              )
              continue
            }
            if (
              error.status >= 400 &&
              error.status < 500 &&
              error.status !== 408 &&
              error.status !== 429
            ) {
              break
            }
            if (error.retryAfterSeconds && error.retryAfterSeconds > 0) {
              retryAfterMs = Math.min(MAX_BACKOFF_MS, error.retryAfterSeconds * 1000)
            }
          }
        }
        if (disposed || terminal) return
        // 历史已完结任务（skipReasoning=true）只回放一次，不在无终态事件时死循环重连。
        if (skipReasoningRef.current) break
        if (receivedInAttempt) {
          retry = 0
          setState((prev) =>
            prev.status === 'disconnected' ? { ...prev, status: 'streaming' } : prev,
          )
        } else {
          retry += 1
          if (retry >= DISCONNECTED_BANNER_THRESHOLD) {
            setState((prev) =>
              prev.status === 'streaming' ? { ...prev, status: 'disconnected' } : prev,
            )
          }
        }
        const computedDelay = Math.min(
          MAX_BACKOFF_MS,
          250 * 2 ** Math.min(10, Math.max(0, retry - 1)),
        )
        const waitMs = retryAfterMs !== undefined ? Math.max(computedDelay, retryAfterMs) : computedDelay
        await new Promise<void>((resolve) => {
          const onAbort = () => {
            if (backoffTimer !== undefined) clearTimeout(backoffTimer)
            backoffTimer = undefined
            resolve()
          }
          if (controller.signal.aborted) {
            resolve()
            return
          }
          controller.signal.addEventListener('abort', onAbort, { once: true })
          backoffTimer = setTimeout(() => {
            backoffTimer = undefined
            controller.signal.removeEventListener('abort', onAbort)
            resolve()
          }, waitMs)
        })
      }
      // 当初始挂载时 skipReasoning 已为 true，仍允许首轮从仓储回放完结事件。
      if (!disposed && !terminal && skipReasoningRef.current && lastEventId === undefined) {
        try {
          await streamRun(runId, onMessage, controller.signal, lastEventId)
          flushPending()
        } catch {
          flushPending()
        }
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
      if (backoffTimer !== undefined) clearTimeout(backoffTimer)
      controller.abort()
    }
  }, [restartToken, runId])

  return state
}
