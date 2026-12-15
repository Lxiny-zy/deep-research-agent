import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { listRuns } from '../api/client'
import { recentEntry } from '../lib/recentEntry'
import { prefetchPath } from '../lib/routeModules'
import type { RunSummary } from '../types'
import { AppIcon } from './AppIcon'

export interface DynamicResearchIslandProps {
  enabled: boolean
}

const PROGRESS_SEGMENTS = 8

const RECENT_STATUS: Record<string, string> = {
  pending: '排队中',
  running: '进行中',
  cancelling: '取消中',
  done: '已完成',
  needs_review: '待复核',
  error: '出错',
  cancelled: '已取消',
}

function recentDate(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getMonth() + 1}/${date.getDate()}`
}

function formatElapsed(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return ''
  if (seconds < 60) return `${Math.round(seconds)}s`
  const mins = Math.floor(seconds / 60)
  const secs = Math.round(seconds % 60)
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
}

function activeProgressSegments(run: RunSummary): number {
  if (Array.isArray(run.spectrum) && run.spectrum.length > 0) {
    const touched = run.spectrum.filter((count) => count >= 0).length
    const ratio = touched / run.spectrum.length
    return Math.min(PROGRESS_SEGMENTS - 1, Math.max(1, Math.round(ratio * (PROGRESS_SEGMENTS - 1))))
  }
  if (typeof run.elapsed === 'number' && run.elapsed > 0) {
    return Math.min(PROGRESS_SEGMENTS - 2, Math.max(2, Math.floor(run.elapsed / 25) + 2))
  }
  return 3
}

/** 36px 同色液态玻璃研究灵动岛：空闲预取近期任务，实时呈现后台活跃核验进度与快捷跳转。 */
export function DynamicResearchIsland({ enabled }: DynamicResearchIslandProps) {
  const location = useLocation()
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const [opened, setOpened] = useState(false)
  const [idleReady, setIdleReady] = useState(false)

  const closeIsland = useCallback(() => {
    if (detailsRef.current) detailsRef.current.open = false
    setOpened(false)
  }, [])

  // 进入工作台后在空闲时静默预取近期任务，以实时展示后台活跃任务数，同时不阻塞首屏挂载
  useEffect(() => {
    if (!enabled || idleReady) return
    const timer = window.setTimeout(() => {
      setIdleReady(true)
    }, 320)
    return () => window.clearTimeout(timer)
  }, [enabled, idleReady])

  const recent = useQuery({
    queryKey: ['runs', { limit: 6, sidebar: true }],
    queryFn: ({ signal }) => listRuns({ limit: 6 }, signal),
    enabled: enabled && (opened || idleReady),
    staleTime: 15_000,
    refetchInterval: (query) => {
      const list = Array.isArray(query.state.data) ? query.state.data : []
      return list.some(
        (item) =>
          item.status === 'running' ||
          item.status === 'pending' ||
          item.status === 'cancelling',
      )
        ? 10_000
        : false
    },
  })

  const items = Array.isArray(recent.data) ? recent.data : []
  const runningItems = items.filter((item) => item.status === 'running')
  const runningCount = runningItems.length
  const activeRun = runningItems[0] ?? null
  const listItems = activeRun ? items.filter((item) => item.id !== activeRun.id) : items

  useEffect(() => {
    closeIsland()
  }, [location.pathname, closeIsland])

  useEffect(() => {
    const onClosePopovers = () => closeIsland()
    window.addEventListener('dr:close-popovers', onClosePopovers)
    return () => window.removeEventListener('dr:close-popovers', onClosePopovers)
  }, [closeIsland])

  useEffect(() => {
    if (!opened) return
    const onPointerDown = (event: PointerEvent) => {
      const node = detailsRef.current
      if (!node?.open) return
      if (event.target instanceof Node && !node.contains(event.target)) {
        closeIsland()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && detailsRef.current?.open) {
        if (document.querySelector('[aria-modal="true"]')) return
        event.preventDefault()
        closeIsland()
        detailsRef.current.querySelector<HTMLElement>('summary')?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [opened, closeIsland])

  const rootClassName = [
    'dock-recent',
    'glass-island',
    'liquid-pill',
    runningCount > 0 ? 'is-running' : '',
    opened ? 'is-open' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const activeEntry = activeRun ? recentEntry(activeRun.query) : null
  const filledSegments = activeRun ? activeProgressSegments(activeRun) : 0
  const activeMetaParts = activeRun
    ? [activeEntry?.source, formatElapsed(activeRun.elapsed), recentDate(activeRun.created_at)].filter(
        Boolean,
      )
    : []

  return (
    <details
      className={rootClassName}
      ref={detailsRef}
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary className="dock-pill-btn dock-recent-trigger glass-island-trigger" title="最近研究任务">
        {runningCount > 0 ? (
          <>
            <svg
              className="glass-island-ring"
              width="15"
              height="15"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <circle
                className="glass-island-ring-track"
                cx="8"
                cy="8"
                r="5.75"
                stroke="currentColor"
                strokeOpacity="0.16"
                strokeWidth="2"
              />
              <circle
                className="glass-island-ring-arc ring-spin"
                cx="8"
                cy="8"
                r="5.75"
                stroke="var(--accent)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeDasharray="13 24"
              />
            </svg>
            <span className="dock-running-label">核验中</span>
            <span className="dock-running-count" aria-hidden="true">
              {runningCount}
            </span>
            <span className="sr-only">（{runningCount} 项进行中）</span>
          </>
        ) : (
          <>
            <AppIcon name="clock" size={14} strokeWidth={1.7} aria-hidden="true" />
            <span>最近</span>
            <AppIcon
              name="chevron-down"
              size={12}
              strokeWidth={1.8}
              className={`glass-island-chevron${opened ? ' is-open' : ''}`}
              aria-hidden="true"
            />
          </>
        )}
      </summary>

      <div className="dock-recent-menu glass-island-panel liquid-pill">
        <div className="dock-recent-head">
          <span>最近研究任务</span>
          <Link
            to="/history"
            className="dock-recent-all"
            onClick={closeIsland}
            onPointerEnter={() => prefetchPath('/history')}
            onFocus={() => prefetchPath('/history')}
          >
            全部记录
          </Link>
        </div>

        {activeRun && activeEntry && (
          <div
            className={`glass-island-active${
              location.pathname === `/runs/${activeRun.id}` ? ' is-current' : ''
            }`}
          >
            <div className="glass-island-active-head">
              <span className="glass-island-live-badge">
                <i className="dock-live-dot" aria-hidden="true" />
                <span>实时核验中</span>
              </span>
              <Link
                to={`/runs/${activeRun.id}`}
                className="glass-island-jump"
                onClick={closeIsland}
                onPointerEnter={() => prefetchPath(`/runs/${activeRun.id}`)}
                onFocus={() => prefetchPath(`/runs/${activeRun.id}`)}
              >
                <span>查看进展</span>
                <AppIcon name="chevron-right" size={12} strokeWidth={1.9} aria-hidden="true" />
              </Link>
            </div>

            <p className="glass-island-active-title" title={activeRun.query}>
              {activeEntry.title}
            </p>

            <div
              className="glass-island-track"
              role="progressbar"
              aria-label="当前任务进展"
              aria-valuemin={0}
              aria-valuemax={PROGRESS_SEGMENTS}
              aria-valuenow={filledSegments}
            >
              {Array.from({ length: PROGRESS_SEGMENTS }, (_, index) => {
                const stateClass =
                  index < filledSegments
                    ? 'is-filled'
                    : index === filledSegments
                      ? 'is-active'
                      : ''
                return (
                  <span
                    key={index}
                    className={`glass-island-seg${stateClass ? ` ${stateClass}` : ''}`}
                    aria-hidden="true"
                  />
                )
              })}
            </div>

            {(activeMetaParts.length > 0 || runningCount > 1) && (
              <div className="glass-island-active-meta">
                {activeMetaParts.length > 0 && <span>{activeMetaParts.join(' · ')}</span>}
                {runningCount > 1 && <span>另有 {runningCount - 1} 项进行中</span>}
              </div>
            )}
          </div>
        )}

        <div className="sidebar-recent">
          {items.length === 0 && (
            <span className="sidebar-recent-empty">
              {recent.isLoading ? '加载中…' : '暂无近期任务'}
            </span>
          )}
          {listItems.map((run) => {
            const entry = recentEntry(run.query)
            const dateLabel = recentDate(run.created_at)
            return (
              <NavLink
                key={run.id}
                to={`/runs/${run.id}`}
                title={run.query}
                className={location.pathname === `/runs/${run.id}` ? 'active' : ''}
                onClick={closeIsland}
                onPointerEnter={() => prefetchPath(`/runs/${run.id}`)}
                onFocus={() => prefetchPath(`/runs/${run.id}`)}
              >
                <span className="sidebar-recent-title">{entry.title}</span>
                <span className="sidebar-recent-meta">
                  <i className={`sidebar-recent-dot is-${run.status}`} aria-hidden="true" />
                  <span>{RECENT_STATUS[run.status] ?? run.status}</span>
                  {entry.source && <> · {entry.source}</>}
                  {dateLabel && <> · {dateLabel}</>}
                </span>
              </NavLink>
            )
          })}
        </div>
      </div>
    </details>
  )
}

export default DynamicResearchIsland
