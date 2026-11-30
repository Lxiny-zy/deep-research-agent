import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { AppIcon } from './AppIcon'
import { isPrimaryTemplate } from '../lib/templateEntry'
import { formatLabel, templateIcon } from '../lib/workbench'
import type { TaskTemplate } from '../types'

interface Props {
  templates: TaskTemplate[]
  value: string
  disabled?: boolean
  onChange: (key: string) => void
}

/**
 * 悬浮星轨模式胶囊栏（Floating Mode Orbit Capsule Rail）：
 * 居中半透玻璃胶囊轨承载可直接新建的科研任务，选中态升起为高光瓷白/蓝宝石胶囊键帽；
 * 窄屏支持无损横向滑动并自动将键盘选中项滚入视口。
 *
 * 只列出入口层级为 primary 的模板：从结果继续生成的（derived）和已停用入口的（retired）
 * 模板不在这里出现。层级由服务端数据决定，改回 primary 即恢复显示。
 */
export default function TaskTemplatePicker({
  templates: allTemplates,
  value,
  disabled,
  onChange,
}: Props) {
  const templates = useMemo(() => allTemplates.filter(isPrimaryTemplate), [allTemplates])
  const active = templates.find((template) => template.key === value) ?? templates[0]
  const gridRef = useRef<HTMLDivElement>(null)
  const hintId = useId()
  const [overflowing, setOverflowing] = useState(false)

  useEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    let disposed = false
    const measure = () => {
      if (!disposed) setOverflowing(grid.scrollWidth - grid.clientWidth > 48)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(grid)
    window.addEventListener('resize', measure)
    void document.fonts?.ready.then(measure)
    return () => {
      disposed = true
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [templates])

  useEffect(() => {
    const grid = gridRef.current
    const selected = grid?.querySelector<HTMLElement>('.is-selected')
    if (!grid || !selected) return
    const parent = grid.getBoundingClientRect()
    const item = selected.getBoundingClientRect()
    const left =
      item.left < parent.left
        ? item.left - parent.left - 6
        : item.right > parent.right
          ? item.right - parent.right + 6
          : 0
    if (left) grid.scrollBy({ left, behavior: 'auto' })
  }, [value, templates])

  if (templates.length === 0) return null
  return (
    <fieldset className="task-picker" disabled={disabled}>
      <legend className="visually-hidden">科研任务</legend>
      <div
        ref={gridRef}
        className="task-grid"
        role="radiogroup"
        aria-label="科研任务"
        aria-describedby={overflowing ? hintId : undefined}
      >
        {templates.map((template) => {
          const checked = template.key === value
          return (
            <label
              key={template.key}
              className={'task-card' + (checked ? ' is-selected' : '')}
              data-template={template.key}
              title={template.tagline}
            >
              <input
                type="radio"
                name="task-template"
                value={template.key}
                checked={checked}
                onChange={() => onChange(template.key)}
                className="visually-hidden"
              />
              <span className="task-card-icon" aria-hidden="true">
                <AppIcon name={templateIcon(template.icon)} size={15} strokeWidth={1.7} />
              </span>
              <span className="task-card-text">
                <strong className="task-card-title">{template.title}</strong>
              </span>
            </label>
          )
        })}
      </div>
      {overflowing && (
        <p className="task-scroll-hint" id={hintId}>
          左右滑动查看更多任务 <span aria-hidden="true">↔</span>
        </p>
      )}
      {active && (
        <p className="task-picker-detail" aria-live="polite">
          <span className="task-card-tagline">{active.tagline}</span>
          <span className="task-card-formats" aria-label="交付格式">
            {active.deliverables.map((format) => (
              <span key={format} className="task-card-format">
                {formatLabel(format)}
              </span>
            ))}
          </span>
        </p>
      )}
    </fieldset>
  )
}
