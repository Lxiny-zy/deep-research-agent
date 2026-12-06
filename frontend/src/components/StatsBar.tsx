import { memo, useEffect, useRef, useState } from 'react'
import type { ResearchProgress } from '../lib/runProgress'
import type { RunDetail, RunStats } from '../types'
import { AppIcon } from './AppIcon'

interface LiveStats {
  elapsed: number
  tokens: number
  findings: number
}

function useAnimatedNumber(target: number, duration = 480): number {
  const [value, setValue] = useState(target)
  const current = useRef(target)

  useEffect(() => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduceMotion || duration <= 0) {
      current.current = target
      setValue(target)
      return
    }
    const start = current.current
    const delta = target - start
    if (Math.abs(delta) < 0.001) return
    const startedAt = performance.now()
    let frame = 0
    const animate = (now: number) => {
      const t = Math.min(1, (now - startedAt) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      const next = start + delta * eased
      current.current = next
      setValue(next)
      if (t < 1) frame = requestAnimationFrame(animate)
    }
    frame = requestAnimationFrame(animate)
    return () => cancelAnimationFrame(frame)
  }, [duration, target])

  return value
}

function useChangePulse(value: number, enabled: boolean): boolean {
  const previous = useRef(value)
  const [pulsing, setPulsing] = useState(false)
  useEffect(() => {
    if (!enabled || value === previous.current) {
      previous.current = value
      return
    }
    previous.current = value
    setPulsing(true)
    const timer = window.setTimeout(() => setPulsing(false), 520)
    return () => window.clearTimeout(timer)
  }, [enabled, value])
  return pulsing
}

function formatElapsed(value: number): string {
  if (value < 60) return `${value.toFixed(1)} 秒`
  const minutes = Math.floor(value / 60)
  const seconds = Math.floor(value % 60)
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

const numberFormat = new Intl.NumberFormat('zh-CN')

function LiveMetric({
  icon,
  code,
  label,
  value,
  note,
  pulsing,
  tone,
}: {
  icon: React.ReactNode
  code: string
  label: string
  value: string
  note: string
  pulsing: boolean
  tone?: 'success' | 'warning' | 'danger'
}) {
  return (
    <div className={`live-metric${pulsing ? ' is-updating' : ''}${tone ? ` is-${tone}` : ''}`}>
      <span className="live-metric-icon">{icon}</span>
      <span className="live-metric-copy">
        <span className="live-metric-head">
          <span className="live-metric-label">{label}</span>
          <span className="live-metric-code" aria-hidden="true">
            {code}
          </span>
        </span>
        <strong className="live-metric-value">{value}</strong>
        <span className="live-metric-note">{note}</span>
      </span>
    </div>
  )
}

/** 交付质量结论（交付物登记完成后才有） */
export interface QualityVerdict {
  status: 'pass' | 'warn' | 'fail'
  passed: number
  total: number
}

const VERDICT: Record<
  QualityVerdict['status'],
  { label: string; tone: 'success' | 'warning' | 'danger' }
> = {
  pass: { label: '验收通过', tone: 'success' },
  warn: { label: '部分完成', tone: 'warning' },
  fail: { label: '未通过', tone: 'danger' },
}

const ElapsedMetric = memo(function ElapsedMetric({
  liveElapsed,
  finalElapsed,
  liveActive,
}: {
  liveElapsed: number
  finalElapsed: number
  liveActive: boolean
}) {
  const anchor = useRef({ base: liveElapsed, at: Date.now() })
  const [clock, setClock] = useState(() => Date.now())

  useEffect(() => {
    const now = Date.now()
    anchor.current = { base: liveElapsed, at: now }
    setClock(now)
  }, [liveElapsed])

  useEffect(() => {
    if (!liveActive) return
    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      setClock(Date.now())
    }
    const id = window.setInterval(tick, 250)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') setClock(Date.now())
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [liveActive])

  const value = liveActive
    ? Math.max(0, anchor.current.base + Math.max(0, clock - anchor.current.at) / 1000)
    : Math.max(0, finalElapsed)

  return (
    <LiveMetric
      icon={<AppIcon name="clock" size={16} aria-hidden="true" />}
      code="§ 01"
      label="已耗时"
      value={formatElapsed(value)}
      note={liveActive ? '持续计时中' : '本次运行总耗时'}
      pulsing={liveActive}
    />
  )
})

function StatsBar({
  stats,
  detail,
  progress,
  live = null,
  liveActive = false,
  connectionStatus = 'idle',
  tokensEstimated = false,
  paused = false,
  quality,
}: {
  stats: RunStats | null
  detail: RunDetail | null
  progress: ResearchProgress
  live?: LiveStats | null
  liveActive?: boolean
  connectionStatus?:
    | 'idle'
    | 'streaming'
    | 'disconnected'
    | 'done'
    | 'needs_review'
    | 'error'
    | 'cancelled'
  tokensEstimated?: boolean
  paused?: boolean
  quality?: QualityVerdict | null
}) {
  const liveElapsed = live?.elapsed ?? 0
  const finalElapsed = stats?.elapsed ?? detail?.elapsed ?? 0
  const tokenTarget =
    stats?.total_tokens ?? (liveActive ? (live?.tokens ?? 0) : (detail?.total_tokens ?? 0))
  const sources = stats?.sources ?? detail?.report?.citations.length
  const findingTarget = sources ?? live?.findings ?? 0
  const isEstimate = stats?.tokens_estimated ?? tokensEstimated

  const tokens = useAnimatedNumber(Math.max(0, tokenTarget), 620)
  const findings = useAnimatedNumber(Math.max(0, findingTarget), 460)
  const animatedProgress = useAnimatedNumber(progress.percent, 720)

  const tokenPulse = useChangePulse(tokenTarget, liveActive)
  const findingPulse = useChangePulse(findingTarget, liveActive)
  const progressPulse = useChangePulse(progress.percent, liveActive)

  const connectionLabel = paused
    ? '演示已暂停'
    : connectionStatus === 'needs_review'
      ? '待复核'
      : connectionStatus === 'cancelled'
        ? '运行已取消'
        : connectionStatus === 'error'
          ? '运行已停止'
          : connectionStatus === 'disconnected'
            ? '连接恢复中'
            : liveActive
              ? '实时同步'
              : progress.percent >= 100
                ? '统计已确认'
                : '等待运行'

  const verdict = quality ? VERDICT[quality.status] : null
  const showProgress = !progress.terminal || progress.percent >= 100

  return (
    <section
      className={`research-live-overview${liveActive ? ' is-live' : ''}${progress.terminal ? ' is-terminal' : ''}`}
      aria-label="研究实时统计"
    >
      <div className={`research-progress-summary${progressPulse ? ' is-updating' : ''}`}>
        <div className="research-progress-topline">
          <div className="research-progress-context">
            <span>{progress.currentLabel}</span>
            <small>
              {progress.total > 0
                ? `${progress.completed} / ${progress.total} 个阶段已处理`
                : progress.terminal
                  ? '本次运行已结束'
                  : '正在确认工作流阶段'}
              {progress.estimated && ' · 阶段估算'}
            </small>
          </div>
          <div className="research-progress-side">
            <span className={`live-sync-state ${connectionStatus}`}>
              <i aria-hidden />
              {connectionLabel}
            </span>
            {showProgress && <strong className="research-progress-value">
              {Math.round(animatedProgress)}
              <small>%</small>
            </strong>}
          </div>
        </div>

        {showProgress && <div
          className="research-progress-track"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(animatedProgress)}
          aria-label="研究总体进度"
        >
          <span
            style={{ transform: `scaleX(${Math.max(0, Math.min(100, animatedProgress)) / 100})` }}
          />
        </div>}
      </div>

      <div className="live-metrics">
        <ElapsedMetric
          liveElapsed={liveElapsed}
          finalElapsed={finalElapsed}
          liveActive={liveActive}
        />
        <LiveMetric
          icon={<AppIcon name="braces" size={16} aria-hidden="true" />}
          code="§ 02"
          label="Token 消耗"
          value={`${isEstimate ? '约 ' : ''}${numberFormat.format(Math.round(tokens))}`}
          note={isEstimate ? '流式阶段含估算值' : liveActive ? '随模型调用累计' : '最终累计用量'}
          pulsing={tokenPulse}
        />
        <LiveMetric
          icon={<AppIcon name="scan-search" size={16} aria-hidden="true" />}
          code="§ 03"
          label={sources != null ? '引用来源' : '研究发现'}
          value={numberFormat.format(Math.round(findings))}
          note={sources != null ? '报告引用的有效来源' : '随检索结果动态增加'}
          pulsing={findingPulse}
        />
        {quality !== undefined && (
          <LiveMetric
            icon={<AppIcon name="shield" size={16} aria-hidden="true" />}
            code="§ 04"
            label="质量验收"
            value={verdict ? verdict.label : '待验收'}
            note={
              quality ? `${quality.passed} / ${quality.total} 项验收门通过` : '交付物生成后给出结论'
            }
            pulsing={false}
            tone={verdict?.tone}
          />
        )}
      </div>
    </section>
  )
}

export default memo(StatsBar)
