import { memo } from 'react'
import { AppIcon, type AppIconName } from './AppIcon'
import type { RunNarrative as Narrative } from '../types'

const STATUS_ICON: Record<string, AppIconName> = {
  done: 'check-circle',
  needs_review: 'alert',
  active: 'loader',
  error: 'circle-x',
  pending: 'circle-dashed',
}

/**
 * 人话进度：按「理解任务 → 检索核验 → 补洞 → 撰写 → 完成」分段，每段一两句结论。
 * 与下方的机器事件时间线互补——想知道「进行到哪了」看这里，想排查细节看时间线。
 */
function RunNarrative({
  narrative,
  error,
  onRetry,
  retrying = false,
}: {
  narrative: Narrative | undefined
  /** 进展读取失败；有旧数据时继续显示旧数据 */
  error?: unknown
  onRetry?: () => void
  retrying?: boolean
}) {
  if (!narrative && error) {
    return (
      <section className="panel run-narrative" aria-labelledby="run-narrative-title">
        <div className="panel-header">
          <div>
            <span className="panel-kicker">进展</span>
            <h2 className="panel-title" id="run-narrative-title">
              暂时读不到进展
            </h2>
          </div>
        </div>
        <div className="alert error run-panel-error" role="alert">
          <AppIcon name="circle-x" size={15} aria-hidden="true" />
          <span>
            进展读取失败：{error instanceof Error ? error.message : '请求未完成'}。报告与产物不受影响，可重试。
          </span>
          {onRetry && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-label="重试读取进展"
              disabled={retrying}
              aria-busy={retrying}
              onClick={onRetry}
            >
              <AppIcon
                name={retrying ? 'loader' : 'refresh'}
                size={14}
                className={retrying ? 'spin' : ''}
                aria-hidden="true"
              />
              重试
            </button>
          )}
        </div>
      </section>
    )
  }
  if (!narrative) return null
  return (
    <section className="panel run-narrative" aria-labelledby="run-narrative-title">
      <div className="panel-header">
        <div>
          <span className="panel-kicker">进展</span>
          <h2 className="panel-title" id="run-narrative-title">
            {narrative.headline}
          </h2>
        </div>
      </div>
      <ol className="narrative-steps">
        {narrative.sections.map((section) => (
          <li key={section.key} className={`narrative-step is-${section.status}`}>
            <AppIcon
              name={STATUS_ICON[section.status] ?? 'circle-dashed'}
              size={16}
              className={section.status === 'active' ? 'spin' : ''}
              aria-hidden="true"
            />
            <div>
              <strong>{section.title}</strong>
              {section.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

export default memo(RunNarrative)
