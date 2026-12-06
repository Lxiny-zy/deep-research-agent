import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ResearchEvent } from '../types'
import { AppIcon } from './AppIcon'
import { modelCallLabel, modelCalls, type ModelCallRecord } from '../lib/modelCalls'
import { useReasoningFrames } from '../hooks/useReasoningFrames'

const RECENT_CHARS = 12_000

interface ReasoningSegment {
  id: string
  index: number
  roleLabel: string | null
  text: string
}

function sliceRecentSegments(
  segments: ReasoningSegment[],
  fullText: boolean,
): { visibleSegments: ReasoningSegment[]; foldedChars: number } {
  const totalLength = segments.reduce((sum, seg) => sum + seg.text.length, 0)
  if (fullText || totalLength <= RECENT_CHARS) {
    return { visibleSegments: segments, foldedChars: 0 }
  }
  let remaining = RECENT_CHARS
  const tail: ReasoningSegment[] = []
  let kept = 0
  for (let i = segments.length - 1; i >= 0 && remaining > 0; i -= 1) {
    const seg = segments[i]
    if (seg.text.length <= remaining) {
      tail.push(seg)
      remaining -= seg.text.length
      kept += seg.text.length
    } else {
      let start = seg.text.length - remaining
      if (start > 0 && /[\uDC00-\uDFFF]/.test(seg.text[start])) start -= 1
      const sliced = seg.text.slice(start)
      tail.push({ ...seg, text: sliced })
      kept += sliced.length
      remaining = 0
    }
  }
  tail.reverse()
  return {
    visibleSegments: tail,
    foldedChars: Math.max(0, totalLength - kept),
  }
}

function formatTotalDuration(durationMs: number): string | null {
  if (durationMs <= 0) return null
  const seconds = durationMs / 1000
  const formatted =
    seconds >= 10 ? `${Math.round(seconds)}` : seconds.toFixed(1).replace(/\.0$/, '')
  return `（用时 ${formatted} 秒）`
}

/**
 * DeepSeek 网页版风格轻量思维链：
 * - 无外框卡片、无底色套娃、不统计或展示模型请求台账（ModelCallSummary）
 * - 顶部仅保留紧凑胶囊开关（思考中 / 已深度思考），正文以左侧竖向引线缩进连续呈现
 */
function ModelReasoningPanel({ events, live = false }: { events: ResearchEvent[]; live?: boolean }) {
  const frames = useReasoningFrames(events, live)
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [expanded, setExpanded] = useState<boolean>()
  const [fullText, setFullText] = useState(false)
  const [paused, setPaused] = useState<{
    segments: ReasoningSegment[]
    totalLength: number
  } | null>(null)
  const open = expanded ?? live

  const { calls, completed, lifecycle, hasWaitingQueue } = useMemo(() => {
    const callsMap = new Map<string, { model: string; parts: string[] }>()
    const completedSet = new Set<string>()
    const summaryEvents = frames.filter(
      (event) => event.data?.model_call || event.data?.model_queue || event.data?.llm_usage,
    )
    const lifecycleRecords = modelCalls(summaryEvents)
    const recordMap = new Map<string, ModelCallRecord>()
    for (const call of lifecycleRecords) {
      recordMap.set(call.call_id, call)
      if (call.status !== 'started') completedSet.add(call.call_id)
    }

    const waitingQueues = new Set<string>()
    for (const event of summaryEvents) {
      const queue = event.data?.model_queue
      if (queue && typeof queue === 'object' && 'call_id' in queue && typeof queue.call_id === 'string') {
        const status = 'status' in queue ? queue.status : null
        if (status === 'waiting') waitingQueues.add(queue.call_id)
        else waitingQueues.delete(queue.call_id)
      }
    }

    for (const event of frames) {
      const data = event.data
      const usage = data?.llm_usage
      if (
        usage &&
        typeof usage === 'object' &&
        'call_id' in usage &&
        typeof usage.call_id === 'string'
      ) {
        completedSet.add(usage.call_id)
        waitingQueues.delete(usage.call_id)
      }
      if (typeof data?.reasoning_delta !== 'string' || typeof data.call_id !== 'string') continue
      const fallbackModel = recordMap.get(data.call_id)?.model ?? ''
      const entry = callsMap.get(data.call_id) ?? {
        model: String(data.model || fallbackModel),
        parts: [],
      }
      if (!entry.model && (data.model || fallbackModel)) {
        entry.model = String(data.model || fallbackModel)
      }
      entry.parts.push(data.reasoning_delta)
      callsMap.set(data.call_id, entry)
    }

    const list = [...callsMap].map(([id, call], index) => {
      const record = recordMap.get(id)
      const roleLabel =
        record && (record.role || record.operation || record.schema)
          ? modelCallLabel(record)
          : null
      return {
        id,
        model: call.model,
        text: call.parts.join(''),
        index,
        record,
        roleLabel,
      }
    })

    return {
      calls: list,
      completed: completedSet,
      lifecycle: lifecycleRecords,
      hasWaitingQueue: waitingQueues.size > 0,
    }
  }, [frames])

  const known = useMemo(
    () => new Map(lifecycle.map((call) => [call.call_id, call.status])),
    [lifecycle],
  )
  const isActive = (id: string, index: number) =>
    live &&
    !completed.has(id) &&
    (known.get(id) === 'started' || (!known.has(id) && index === calls.length - 1))

  const anyActive = calls.some((call) => isActive(call.id, call.index))

  const liveSegments: ReasoningSegment[] = useMemo(
    () =>
      calls.map((call) => ({
        id: call.id,
        index: call.index,
        roleLabel: call.roleLabel,
        text: call.text,
      })),
    [calls],
  )
  const liveTotalChars = useMemo(
    () => liveSegments.reduce((sum, seg) => sum + seg.text.length, 0),
    [liveSegments],
  )

  const effectivePaused =
    paused && paused.totalLength <= liveTotalChars ? paused : null
  const sourceSegments = effectivePaused ? effectivePaused.segments : liveSegments
  const { visibleSegments, foldedChars } = useMemo(
    () => sliceRecentSegments(sourceSegments, fullText),
    [sourceSegments, fullText],
  )

  const lastVisibleText = visibleSegments[visibleSegments.length - 1]?.text ?? ''

  useLayoutEffect(() => {
    const element = scroller.current
    if (open && following.current && element && element.clientHeight > 0) {
      element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight)
    }
  }, [open, visibleSegments.length, foldedChars, lastVisibleText])

  if (calls.length === 0) {
    if (!live) return null
    const startedCall = [...lifecycle]
      .reverse()
      .find((call) => call.status === 'started' && !completed.has(call.call_id))
    if (!startedCall && !hasWaitingQueue) return null
    const startedRole =
      startedCall && (startedCall.role || startedCall.operation || startedCall.schema)
        ? modelCallLabel(startedCall)
        : null
    const prepLabel = startedRole
      ? `思考准备中 · ${startedRole.startsWith('正在') ? startedRole : `正在${startedRole}`}…`
      : hasWaitingQueue
        ? '思考准备中 · 等待队列调度…'
        : '思考准备中…'
    return (
      <div className="deepseek-cot-prep" role="status" data-live="true">
        <AppIcon name="brain" size={14} className="deepseek-cot-icon is-pulsing" aria-hidden="true" />
        <span>{prepLabel}</span>
      </div>
    )
  }

  const activeCall = anyActive
    ? [...calls].reverse().find((call) => isActive(call.id, call.index))
    : undefined
  const totalDurationMs = lifecycle.reduce(
    (sum, item) => sum + (typeof item.duration_ms === 'number' && item.duration_ms > 0 ? item.duration_ms : 0),
    0,
  )
  const headerMeta = anyActive
    ? activeCall?.roleLabel
      ? activeCall.roleLabel.startsWith('正在')
        ? `${activeCall.roleLabel}…`
        : `正在${activeCall.roleLabel}…`
      : null
    : formatTotalDuration(totalDurationMs)

  const resume = () => {
    following.current = true
    setPaused(null)
    const element = scroller.current
    if (element) element.scrollTop = element.scrollHeight
  }

  const hasToolbar =
    foldedChars > 0 || liveTotalChars > RECENT_CHARS || fullText || effectivePaused !== null

  return (
    <details
      className="model-reasoning-panel deepseek-cot"
      open={open}
      data-live={live}
      data-active={anyActive ? 'true' : 'false'}
    >
      <summary
        className="deepseek-cot-toggle"
        onClick={(event) => {
          event.preventDefault()
          setExpanded(!open)
        }}
      >
        <AppIcon
          name="brain"
          size={14}
          className={`deepseek-cot-icon${anyActive ? ' is-pulsing' : ''}`}
          aria-hidden="true"
        />
        <span className="deepseek-cot-label">{anyActive ? '思考中' : '已深度思考'}</span>
        {headerMeta && <span className="deepseek-cot-meta">{headerMeta}</span>}
        <AppIcon
          name="chevron-down"
          size={13}
          className="deepseek-cot-chevron"
          aria-hidden="true"
        />
      </summary>

      {open && (
        <div className="deepseek-cot-body">
          {hasToolbar && (
            <div className="model-reasoning-toolbar">
              {foldedChars > 0 && (
                <span>显示最近片段，前面 {foldedChars.toLocaleString()} 个字符已折叠</span>
              )}
              {(liveTotalChars > RECENT_CHARS || fullText) && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    following.current = false
                    setPaused({ segments: liveSegments, totalLength: liveTotalChars })
                    setFullText((value) => !value)
                    if (scroller.current) scroller.current.scrollTop = 0
                  }}
                >
                  {fullText ? '仅查看最近片段' : '查看全部内容'}
                </button>
              )}
              {effectivePaused !== null && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={resume}>
                  {anyActive ? '跟随最新内容' : '回到最新内容'}
                </button>
              )}
              {effectivePaused !== null && effectivePaused.totalLength !== liveTotalChars && (
                <span className="reasoning-new-pill">有新内容</span>
              )}
            </div>
          )}

          <div
            ref={scroller}
            className="model-reasoning-text"
            tabIndex={0}
            aria-label="思考过程内容"
            onScroll={(event) => {
              const element = event.currentTarget
              const atBottom = element.scrollHeight - element.clientHeight - element.scrollTop <= 24
              following.current = atBottom
              // Freeze the view while reading earlier text. A sliding tail must
              // not remove the very sentence the user is reading, and live→done
              // must not suddenly fold the panel under the reader's eyes.
              if (!atBottom) {
                setExpanded((current) => current ?? true)
                setPaused((current) =>
                  current ?? { segments: liveSegments, totalLength: liveTotalChars },
                )
              } else {
                setPaused(null)
              }
            }}
          >
            {visibleSegments.map((seg, idx) => (
              <div key={seg.id} className="deepseek-cot-segment">
                {(calls.length > 1 || Boolean(seg.roleLabel)) && (
                  <span className="deepseek-cot-step">
                    · {seg.roleLabel ?? `步骤 ${seg.index + 1}`}
                  </span>
                )}
                <span className="deepseek-cot-chunk">{seg.text}</span>
                {idx === visibleSegments.length - 1 && anyActive && effectivePaused === null && (
                  <span className="reasoning-stream-caret" aria-hidden="true" />
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </details>
  )
}

export default memo(ModelReasoningPanel)
