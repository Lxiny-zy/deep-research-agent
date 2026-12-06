import { memo, useId, useMemo, useState, type CSSProperties } from 'react'
import type { ResearchEvent } from '../types'
import { PHASE_LABEL, buildReplay, clock, linesBefore, readAt } from '../lib/runReplay'
import { AppIcon } from './AppIcon'

/** A compact record of the run. Readings come from the selected event time. */
function ObservationDeck({
  events,
  statusText,
  live,
  loading = false,
  incomplete = false,
}: {
  events: readonly ResearchEvent[]
  statusText: string
  live: boolean
  loading?: boolean
  incomplete?: boolean
}) {
  const [pinned, setPinned] = useState<number | null>(null)
  const [expanded, setExpanded] = useState(false)
  const replay = useMemo(() => buildReplay(events), [events])
  const titleId = useId()
  const recordsId = useId()
  if (loading || incomplete) {
    return (
      <section className="deck deck-pending" aria-label="研究过程">
        <AppIcon name={loading ? 'clock' : 'alert'} size={16} aria-hidden="true" />
        <span>{loading ? '正在载入研究过程…' : '过程记录未完整载入，请刷新后查看。'}</span>
        <span className="deck-outcome">{statusText}</span>
      </section>
    )
  }
  if (!replay) return null
  const cursor =
    pinned == null ? replay.duration : Math.max(replay.from, Math.min(pinned, replay.duration))
  const reading = expanded ? readAt(replay, cursor) : null
  const lines = expanded ? linesBefore(replay, cursor, 4) : []
  const range = Math.max(replay.duration - replay.from, 0.001)
  const selectTime = (time: number) => {
    setPinned(time)
    setExpanded(true)
  }
  return (
    <section className={`deck${live ? ' is-live' : ''}`} aria-labelledby={titleId}>
      <header className="deck-head">
        <div className="deck-heading">
          <AppIcon name="route" size={15} aria-hidden="true" />
          <h2 id={titleId}>研究过程</h2>
          <span className="deck-outcome">{live ? '进行中' : statusText}</span>
        </div>
        <div className="deck-mini-track" aria-hidden="true">
          {replay.phases.map((segment, index) => {
            const active =
              cursor >= segment.from &&
              (cursor < segment.to || (index === replay.phases.length - 1 && cursor === segment.to))
            return (
              <span
                key={`${segment.phase}-${index}`}
                className={`deck-mini-seg is-${segment.phase}${active ? ' is-current' : ''}`}
                style={
                  {
                    '--phase-weight': Math.max(0.08, (segment.to - segment.from) / range),
                  } as CSSProperties
                }
              />
            )
          })}
        </div>
        <div className="deck-overview">
          <span>
            <b>{clock(replay.duration)}</b> 已记录
          </span>
          <button
            className="btn btn-ghost btn-sm deck-toggle"
            type="button"
            aria-expanded={expanded}
            aria-controls={recordsId}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? '收起过程' : '展开过程'}
            <AppIcon name="chevron-down" size={14} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div id={recordsId} hidden={!expanded} className="deck-content">
        {expanded && reading && (
          <>
            <ol className="deck-route" aria-label="按事件顺序记录的阶段">
              {replay.phases.map((segment, index) => {
                const active =
                  cursor >= segment.from &&
                  (cursor < segment.to || (index === replay.phases.length - 1 && cursor === segment.to))
                return (
                  <li
                    key={`${segment.phase}-${index}`}
                    style={
                      {
                        '--phase-weight': Math.max(0.08, (segment.to - segment.from) / range),
                      } as CSSProperties
                    }
                  >
                    <button
                      type="button"
                      className={`btn btn-ghost deck-phase is-${segment.phase}${active ? ' is-current' : ''}`}
                      aria-pressed={active}
                      onClick={() => selectTime(segment.from)}
                      aria-label={`${PHASE_LABEL[segment.phase]}，${clock(segment.from)} 起，记录跨度 ${clock(segment.to - segment.from)}`}
                    >
                      <span className="deck-phase-name">
                        <i>{String(index + 1).padStart(2, '0')}</i>
                        {PHASE_LABEL[segment.phase]}
                      </span>
                      <span className="deck-phase-time">
                        {clock(segment.to - segment.from)}
                        <small>{clock(segment.from)} 起</small>
                      </span>
                      <span className="deck-phase-line" aria-hidden="true" />
                    </button>
                  </li>
                )
              })}
            </ol>
            <div className="deck-details">
              <div className="deck-position">
                <span>
                  <b>{clock(cursor)}</b> · {PHASE_LABEL[reading.phase]}
                </span>
                <span className="deck-usage">
                  {reading.tokens == null
                    ? '该时刻暂无用量记录'
                    : `${reading.estimated ? '约 ' : ''}${reading.tokens.toLocaleString('en-US')} token · 当时累计`}
                </span>
                {pinned != null && (
                  <button className="btn btn-ghost btn-sm deck-toggle" type="button" onClick={() => setPinned(null)}>
                    {live ? '跟随最新' : '回到末尾'}
                  </button>
                )}
              </div>
              <input
                className="deck-scrubber"
                type="range"
                min={replay.from}
                max={replay.duration}
                step="any"
                value={cursor}
                aria-label="研究过程时间轴"
                aria-valuetext={`${clock(cursor)}，${PHASE_LABEL[reading.phase]}`}
                onChange={(event) => setPinned(Number(event.target.value))}
              />
            <ol className="deck-log" aria-label="所选时刻之前的最近记录">
              {lines.length === 0 && <li className="is-empty">这个时刻之前没有保留的过程记录。</li>}
              {lines.map((line, index) => (
                <li key={`${line.at}-${index}`} className={`is-${line.kind}`}>
                  <time>{clock(line.at)}</time>
                  <span>{line.message}</span>
                </li>
              ))}
            </ol>
          </div>
          </>
        )}
        <p className="deck-note">
          {replay.partial ? `当前保留的记录从 ${clock(replay.from)} 开始。` : ''}
          阶段按记录顺序划分，跨度包含等待；并行步骤不单独计时。
        </p>
      </div>
    </section>
  )
}

export default memo(ObservationDeck)
