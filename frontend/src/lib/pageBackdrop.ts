import { useEffect } from 'react'

/**
 * 全站底面：一层光学游标微刻度与纸张肌理，指针所到之处像阅读灯一样把底台照亮（见 surfaces.css）。
 * 这里只负责把指针位置写进 --lamp-x / --lamp-y；每帧至多写一次。
 * 触屏与「减少动态效果」下不跟随指针，只保留静态点阵。
 */
export function usePageBackdrop() {
  useEffect(() => {
    const root = document.documentElement
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    let frame = 0
    let x = 0
    let y = 0
    const apply = () => {
      frame = 0
      root.style.setProperty('--lamp-x', `${x}px`)
      root.style.setProperty('--lamp-y', `${y}px`)
      root.dataset.lamp = 'on'
    }
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      x = event.clientX
      y = event.clientY
      if (!frame) frame = requestAnimationFrame(apply)
    }
    const onLeave = () => {
      delete root.dataset.lamp
    }
    if (!reduced) {
      window.addEventListener('pointermove', onMove, { passive: true })
      root.addEventListener('pointerleave', onLeave)
    }
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      root.removeEventListener('pointerleave', onLeave)
      delete root.dataset.lamp
      root.style.removeProperty('--lamp-x')
      root.style.removeProperty('--lamp-y')
    }
  }, [])
}
