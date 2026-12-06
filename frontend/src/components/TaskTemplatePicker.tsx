import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
 * 精密游标模式胶囊栏（Precision Vernier Mode Rail）：
 * 实色凹槽轨（Z1）承托可直接新建的科研任务，选中态由 GPU 合成层滑块平滑跟随移动；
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
  const [indicator, setIndicator] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  })
  const hasMeasuredRef = useRef(false)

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

  useLayoutEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    let disposed = false
    const syncIndicator = () => {
      if (disposed) return
      const selected = grid.querySelector<HTMLElement>('.task-card.is-selected')
      if (!selected || selected.offsetWidth <= 0) {
        setIndicator((prev) => (prev.width === 0 ? prev : { left: 0, width: 0, ready: false }))
        return
      }
      const nextLeft = selected.offsetLeft
      const nextWidth = selected.offsetWidth
      const ready = hasMeasuredRef.current
      hasMeasuredRef.current = true
      setIndicator((prev) =>
        prev.left === nextLeft && prev.width === nextWidth && prev.ready === ready
          ? prev
          : { left: nextLeft, width: nextWidth, ready },
      )
    }
    syncIndicator()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncIndicator)
    observer?.observe(grid)
    void document.fonts?.ready.then(syncIndicator)
    return () => {
      disposed = true
      observer?.disconnect()
    }
  }, [value, templates])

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
  const hasIndicator = indicator.width > 0

  return (
    <fieldset className="task-picker" disabled={disabled}>
      <legend className="visually-hidden">科研任务</legend>
      <div
        ref={gridRef}
        className={`task-grid vernier-bar${hasIndicator ? ' has-indicator' : ''}`}
        role="radiogroup"
        aria-label="科研任务"
        aria-describedby={overflowing ? hintId : undefined}
      >
        {hasIndicator && (
          <span
            className={`task-grid-indicator${indicator.ready ? ' is-animated' : ''}`}
            aria-hidden="true"
            style={{
              transform: `translate3d(${indicator.left}px, 0, 0)`,
              width: `${indicator.width}px`,
            }}
          />
        )}
        {templates.map((template, index) => {
          const checked = template.key === value
          return (
            <label
              key={template.key}
              className={'task-card vernier-tab' + (checked ? ' is-selected is-active' : '')}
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
              <span className="vernier-head">
                <span className="vernier-idx" aria-hidden="true">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <span className="task-card-icon" aria-hidden="true">
                  <AppIcon name={templateIcon(template.icon)} size={14} strokeWidth={1.65} />
                </span>
                <strong className="task-card-title vernier-title">{template.title}</strong>
              </span>
              {template.tagline && (
                <span className="vernier-desc" aria-hidden="true">
                  {template.tagline}
                </span>
              )}
            </label>
          )
        })}
      </div>
      {overflowing && (
        <p className="task-scroll-hint" id={hintId}>
          左右滑动查看更多任务 <AppIcon name="arrow-left-right" size={12} aria-hidden="true" />
        </p>
      )}
      {active && (
        <p className="task-picker-detail" aria-live="polite">
          <span className="task-card-tagline">{active.tagline}</span>
          <span className="task-card-formats" aria-label="交付格式">
            {active.deliverables.map((format) => (
              <span key={format} className="stamp task-card-format">
                {formatLabel(format)}
              </span>
            ))}
          </span>
        </p>
      )}
    </fieldset>
  )
}
