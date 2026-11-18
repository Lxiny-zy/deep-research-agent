import type { ResearchEvent } from '../types'
import { activityText, isActivityEvent } from './researchEvents'
import { isTerminalRunStatus } from './runStatus'

/** Intervals describe retained events, not concurrent worker durations. */
export type ReplayPhase = 'plan' | 'evidence' | 'draft' | 'deliver' | 'unknown'
export const PHASE_LABEL: Record<ReplayPhase, string> = {
  plan: '任务规划',
  evidence: '材料与取证',
  draft: '写作与核验',
  deliver: '生成交付',
  unknown: '过程记录',
}
const STAGE_PHASE: Record<string, ReplayPhase> = {
  INTENT: 'plan',
  PLANNER: 'plan',
  COORDINATOR: 'plan',
  RESEARCHER: 'evidence',
  REFLECTOR: 'evidence',
  SYNTHESIZER: 'draft',
  DELIVERY: 'deliver',
}
const ROLE_PHASE: Record<string, ReplayPhase> = {
  planner: 'plan',
  intent_router: 'plan',
  researcher: 'evidence',
  reflector: 'evidence',
  paper_intake: 'evidence',
  review_evidence_coverage: 'evidence',
  synthesizer: 'draft',
  research_writer: 'draft',
  survey_writer: 'draft',
  peer_reviewer: 'draft',
  paper_reader: 'draft',
  slide_writer: 'draft',
  mindmap_writer: 'draft',
}
export interface ReplayLine {
  at: number
  kind: 'finding' | 'error' | 'step'
  message: string
}
export interface ReplayReading {
  tokens: number | null
  estimated: boolean
  phase: ReplayPhase
}
export interface Replay {
  from: number
  duration: number
  partial: boolean
  phases: { phase: ReplayPhase; from: number; to: number }[]
  lines: ReplayLine[]
  series: ({ at: number } & ReplayReading)[]
}
function eventPhase(event: ResearchEvent): ReplayPhase | undefined {
  if (event.data?.event_name === 'step.started' && typeof event.data.agent === 'string')
    return ROLE_PHASE[event.data.agent]
  if (event.stage === 'ORCHESTRATOR' && event.type === 'start' && event.elapsed === 0) return 'plan'
  // LLM roles are intentionally not used: a verifier also runs during extraction.
  return STAGE_PHASE[event.stage]
}
export function buildReplay(events: readonly ResearchEvent[]): Replay | null {
  const seen = new Set<string>()
  const ordered = events
    .filter((event) => {
      if (!Number.isFinite(event.elapsed) || event.elapsed < 0) return false
      if (event.seq != null) {
        const key = `${event.attempt ?? 1}:${event.seq}`
        if (seen.has(key)) return false
        seen.add(key)
      }
      return true
    })
    .slice()
    .sort((a, b) => a.elapsed - b.elapsed)
  if (ordered.length < 2) return null
  const from = ordered[0].elapsed
  const duration = ordered[ordered.length - 1].elapsed
  if (duration <= from) return null
  const phases: Replay['phases'] = []
  const lines: ReplayLine[] = []
  const series: Replay['series'] = []
  let phase: ReplayPhase = eventPhase(ordered[0]) ?? 'unknown'
  let start = from
  let tokens: number | null = null
  let estimated = false
  for (const event of ordered) {
    // Recovery reruns intent admission; it does not rewind research to planning.
    const next =
      (event.stage === 'INTENT' || event.data?.agent === 'attachment_reader') &&
      phase !== 'plan' &&
      phase !== 'unknown'
        ? undefined
        : eventPhase(event)
    if (next && next !== phase) {
      if (event.elapsed > start) phases.push({ phase, from: start, to: event.elapsed })
      phase = next
      start = event.elapsed
    }
    if (typeof event.tokens === 'number' && Number.isFinite(event.tokens) && event.tokens >= 0) {
      // Final provider usage can be lower than an earlier streaming estimate.
      tokens = event.tokens
      estimated = event.tokens_estimated === true
    }
    series.push({ at: event.elapsed, tokens, estimated, phase })
    if (!isActivityEvent(event) || event.stage === 'LLM') continue
    if (event.data?.event_name === 'checkpoint.saved' || event.data?.catalog_role) continue
    const message =
      event.stage === 'ORCHESTRATOR' && isTerminalRunStatus(event.type)
        ? '本轮执行已结束，结果与待处理项见任务详情。'
        : activityText(event).replace(/\s+/g, ' ').trim()
    if (message && message !== '编排事件' && message !== lines.at(-1)?.message) {
      lines.push({
        at: event.elapsed,
        kind: event.type === 'error' ? 'error' : event.type === 'finding' ? 'finding' : 'step',
        message,
      })
    }
  }
  // Retain a zero-length final phase, e.g. delivery starting at the latest live event.
  phases.push({ phase, from: start, to: duration })
  return {
    from,
    duration,
    phases,
    lines,
    series,
    partial: !ordered.some(
      (e) => e.stage === 'ORCHESTRATOR' && e.type === 'start' && e.elapsed === 0,
    ),
  }
}
export function readAt(replay: Replay, t: number): ReplayReading {
  let low = 0
  let high = replay.series.length - 1
  let found = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (replay.series[middle].at <= t) {
      found = middle
      low = middle + 1
    } else high = middle - 1
  }
  return found < 0 ? { tokens: null, estimated: false, phase: 'unknown' } : replay.series[found]
}
export function linesBefore(replay: Replay, t: number, limit: number): ReplayLine[] {
  let end = replay.lines.length
  while (end > 0 && replay.lines[end - 1].at > t) end -= 1
  return replay.lines.slice(Math.max(0, end - limit), end)
}
export function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}
