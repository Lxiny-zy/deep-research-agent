import { useRef } from 'react'
import { AppIcon } from './AppIcon'

export default function ReaderDockBar({ open, onOpen, share, onShare, options, onOptions, reference, onUnpin }: {
  open: boolean
  onOpen: (open: boolean) => void
  share: number | null
  onShare: (percent: number | null) => void
  options: boolean
  onOptions: () => void
  reference: string
  onUnpin?: () => void
}) {
  const drag = useRef<{ y: number; initial: number; available: number } | null>(null)
  const clamp = (n: number) => Math.max(28, Math.min(72, Math.round(n)))
  return (
    <>
      {open && (
        <div role="separator" aria-orientation="horizontal" aria-label="调整对话高度"
          aria-controls="reader-question-history" aria-valuemin={28} aria-valuemax={72}
          aria-valuenow={share ?? (window.matchMedia?.('(max-width: 960px)').matches ? 48 : 36)}
          tabIndex={0} className="reader-dock-grip"
          onPointerDown={event => {
            if (event.button !== 0) return
            const dock = event.currentTarget.closest('.reader-ai-dock')
            const host = event.currentTarget.closest('.reader-layout')
            if (!dock || !host || !host.clientHeight) return
            drag.current = { y: event.clientY, initial: dock.getBoundingClientRect().height, available: host.clientHeight }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={event => {
            const start = drag.current
            if (start) onShare(clamp(100 * (start.initial + start.y - event.clientY) / start.available))
          }}
          onLostPointerCapture={() => { drag.current = null }}
          onKeyDown={event => {
            const value = Number(event.currentTarget.getAttribute('aria-valuenow'))
            const next = { ArrowUp: value + 5, ArrowDown: value - 5, Home: 28, End: 72 }[event.key]
            if (next === undefined) return
            event.preventDefault()
            onShare(clamp(next))
          }} />
      )}
      <div className="reader-dock-bar">
        <span className="reader-kicker"><AppIcon name="chat" size={13} aria-hidden="true" /> 问 AI</span>
        <span className="reader-dock-reference" title={reference}>参考：{reference}</span>
        {onUnpin && <button type="button" className="reader-back" onClick={onUnpin}>清除选段</button>}
        <span className="reader-dock-tools">
          <button type="button" className="reader-back" aria-expanded={options} aria-label="问答选项"
            title="问答选项：本轮参考、核验和对话历史" onClick={onOptions}>
            <AppIcon name="settings" size={14} aria-hidden="true" />
          </button>
          {open && <button type="button" className="reader-back" onClick={() => onShare((share ?? 36) >= 60 ? null : 68)}>
            {(share ?? 36) >= 60 ? '还原高度' : '放大对话'}
          </button>}
          <button type="button" className="reader-back" id="reader-dock-toggle" aria-expanded={open}
            aria-controls="reader-question-history" onClick={() => onOpen(!open)}>{open ? '收起对话' : '展开对话'}</button>
        </span>
      </div>
    </>
  )
}
