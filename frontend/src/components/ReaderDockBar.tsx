import { useRef } from 'react'
import { AppIcon } from './AppIcon'

export default function ReaderDockBar({
  open,
  onOpen,
  share,
  onShare,
  options,
  onOptions,
  reference,
  scopeLabel,
}: {
  open: boolean
  onOpen: (open: boolean) => void
  share: number | null
  onShare: (percent: number | null) => void
  options: boolean
  onOptions: () => void
  reference: string
  scopeLabel?: string
}) {
  const drag = useRef<{
    y: number
    initial: number
    available: number
    last: number
    host: HTMLElement
  } | null>(null)
  const clamp = (n: number) => Math.max(28, Math.min(72, Math.round(n)))

  return (
    <>
      {open && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="调整对话高度"
          aria-controls="reader-question-history"
          aria-valuemin={28}
          aria-valuemax={72}
          aria-valuenow={
            share ?? (window.matchMedia?.('(max-width: 960px)').matches ? 48 : 36)
          }
          tabIndex={0}
          className="reader-dock-grip"
          onPointerDown={(event) => {
            if (event.button !== 0) return
            const dock = event.currentTarget.closest('.reader-ai-dock')
            const host = event.currentTarget.closest<HTMLElement>('.reader-layout')
            if (!dock || !host || !host.clientHeight) return
            const initialShare =
              share ?? (window.matchMedia?.('(max-width: 960px)').matches ? 48 : 36)
            drag.current = {
              y: event.clientY,
              initial: dock.getBoundingClientRect().height,
              available: host.clientHeight,
              last: initialShare,
              host,
            }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const start = drag.current
            if (!start) return
            const next = clamp((100 * (start.initial + start.y - event.clientY)) / start.available)
            if (next !== start.last) {
              start.last = next
              start.host.style.setProperty('--reader-dock-size', `${next}%`)
            }
          }}
          onPointerUp={() => {
            const start = drag.current
            if (!start) return
            drag.current = null
            onShare(start.last)
          }}
          onLostPointerCapture={() => {
            const start = drag.current
            if (!start) return
            drag.current = null
            onShare(start.last)
          }}
          onKeyDown={(event) => {
            const value = Number(event.currentTarget.getAttribute('aria-valuenow'))
            const next = { ArrowUp: value + 5, ArrowDown: value - 5, Home: 28, End: 72 }[event.key]
            if (next === undefined) return
            event.preventDefault()
            onShare(clamp(next))
          }}
        />
      )}
      <div className="reader-dock-bar">
        <span className="reader-kicker">
          <AppIcon name="chat" size={13} aria-hidden="true" /> 页边问答
        </span>
        <span className="reader-dock-reference" title={reference}>
          参考：{reference}
        </span>
        {scopeLabel && (
          <span className="reader-dock-scope-tag" title={`当前模式与范围：${scopeLabel}`}>
            {scopeLabel}
          </span>
        )}
        <span className="reader-dock-tools">
          <button
            type="button"
            className="btn btn-ghost btn-xs icon-button"
            aria-expanded={options}
            aria-label="问答选项"
            aria-pressed={options}
            title="问答选项：本轮参考、核验和对话历史"
            onClick={onOptions}
          >
            <AppIcon name="settings" size={14} aria-hidden="true" />
          </button>
          {open && (
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => onShare((share ?? 36) >= 60 ? null : 68)}
            >
              {(share ?? 36) >= 60 ? '还原高度' : '放大对话'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            id="reader-dock-toggle"
            aria-expanded={open}
            aria-controls="reader-question-history"
            onClick={() => onOpen(!open)}
          >
            {open ? '收起对话' : '展开对话'}
          </button>
        </span>
      </div>
    </>
  )
}
