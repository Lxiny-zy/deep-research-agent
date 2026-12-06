import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { AppIcon } from './AppIcon'

interface Props {
  /** 悬浮 / 聚焦时显示的详细说明 */
  text: ReactNode
  /** 图标按钮的可读名称，默认「说明」 */
  label?: string
  /** 让外层字段通过 aria-describedby 引用说明文本 */
  id?: string
}

/**
 * 字段说明气泡：鼠标悬浮、键盘聚焦或点击图标时显示。
 *
 * 说明文本始终渲染在 DOM 里（视觉隐藏），因此读屏软件经 aria-describedby 能读到，
 * 触屏用户点一下图标即可展开；点外部或按 Esc 收起，并按视口左右边缘自动对齐避免裁切。
 */
export default function InfoTip({ text, label = '说明', id }: Props) {
  const generated = useId()
  const tipId = id ?? `tip-${generated}`
  const wrapRef = useRef<HTMLSpanElement>(null)
  const [pinned, setPinned] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [align, setAlign] = useState<'center' | 'start' | 'end'>('center')

  const updateAlign = () => {
    const rect = wrapRef.current?.getBoundingClientRect()
    if (!rect || typeof window === 'undefined') return
    if (rect.left < 170) setAlign('start')
    else if (window.innerWidth - rect.right < 170) setAlign('end')
    else setAlign('center')
  }

  useEffect(() => {
    if (!pinned) return
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && event.target instanceof Node && !wrapRef.current.contains(event.target)) {
        setPinned(false)
        setDismissed(true)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPinned(false)
        setDismissed(true)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [pinned])

  return (
    <span
      ref={wrapRef}
      className={'info-tip' + (pinned ? ' is-open' : '') + (dismissed ? ' is-dismissed' : '')}
      data-align={align === 'center' ? undefined : align}
      onMouseEnter={() => {
        setDismissed(false)
        updateAlign()
      }}
      onMouseLeave={() => {
        setPinned(false)
        setDismissed(false)
      }}
      onFocus={() => {
        setDismissed(false)
        updateAlign()
      }}
      onBlur={(event) => {
        if (!wrapRef.current?.contains(event.relatedTarget as Node | null)) {
          setPinned(false)
          setDismissed(false)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          setPinned(false)
          setDismissed(true)
        }
      }}
    >
      <button
        type="button"
        className="info-tip-trigger"
        aria-label={label}
        aria-describedby={tipId}
        aria-expanded={pinned}
        onClick={(event) => {
          event.preventDefault()
          updateAlign()
          setPinned((open) => {
            const next = !open
            setDismissed(!next)
            return next
          })
        }}
      >
        <AppIcon name="help" size={13} aria-hidden="true" />
      </button>
      <span role="tooltip" id={tipId} className="info-tip-bubble">
        {text}
      </span>
    </span>
  )
}
