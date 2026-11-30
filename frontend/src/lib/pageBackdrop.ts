import { useEffect } from 'react'

/**
 * 全站底面：一层光学游标微刻度与纸张肌理，指针所到之处像阅读灯一样把底台照亮（见 surfaces.css）。
 * 使用独立合成层元素 `.backdrop-lamp` 仅更新 transform 与 opacity，避免触碰根元素 CSS 变量引发整树重算。
 * 触屏与「减少动态效果」下不跟随指针，只保留静态点阵。
 */
export function usePageBackdrop() {
  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    if (reduced) return

    const lamp = document.createElement('div')
    lamp.className = 'backdrop-lamp'
    lamp.setAttribute('aria-hidden', 'true')
    document.body.appendChild(lamp)

    const root = document.documentElement
    let frame = 0
    let x = 0
    let y = 0

    const apply = () => {
      frame = 0
      lamp.style.transform = `translate3d(${x - 340}px, ${y - 340}px, 0)`
      lamp.style.opacity = '1'
    }
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      x = event.clientX
      y = event.clientY
      if (!frame) frame = requestAnimationFrame(apply)
    }
    const onLeave = () => {
      if (frame) {
        cancelAnimationFrame(frame)
        frame = 0
      }
      lamp.style.opacity = '0'
    }

    window.addEventListener('pointermove', onMove, { passive: true })
    root.addEventListener('pointerleave', onLeave)

    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      root.removeEventListener('pointerleave', onLeave)
      lamp.remove()
    }
  }, [])
}
