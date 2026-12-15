import { useEffect } from 'react'

export interface UseSpecularRimOptions {
  /** 是否启用高光边线追随监听（默认 true）。 */
  enabled?: boolean
  /** 匹配的卡片选择器（默认 '.specular-card'）。 */
  selector?: string
}

/**
 * 零重渲染的高光边线追随钩子：
 * 在 document 上挂载单个委托 pointermove 监听，通过 requestAnimationFrame 节流，
 * 仅在指针停留在 `.specular-card` 及其后代时更新该卡片的 `--cx` / `--cy` 坐标。
 * 当用户开启「减少动态效果」或使用粗指针（触控屏）时自动停用。
 */
export function useSpecularRim(options?: UseSpecularRimOptions): void {
  const enabled = options?.enabled ?? true
  const selector = options?.selector ?? '.specular-card'

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') {
      return
    }

    const reducedMotionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const coarsePointerQuery = window.matchMedia?.('(pointer: coarse)')

    let active = !(reducedMotionQuery?.matches || coarsePointerQuery?.matches)
    let rafId = 0
    let pendingCard: HTMLElement | null = null
    let pendingX = 0
    let pendingY = 0

    const cancelPendingFrame = () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId)
        rafId = 0
      }
      pendingCard = null
    }

    const flush = () => {
      rafId = 0
      const card = pendingCard
      pendingCard = null
      if (!active || !card || !card.isConnected) return
      const rect = card.getBoundingClientRect()
      const x = pendingX - rect.left
      const y = pendingY - rect.top
      card.style.setProperty('--cx', `${x.toFixed(1)}px`)
      card.style.setProperty('--cy', `${y.toFixed(1)}px`)
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!active || event.pointerType === 'touch') return
      const target = event.target
      if (!(target instanceof Element)) return
      const card = target.closest<HTMLElement>(selector)
      if (!card) return
      pendingCard = card
      pendingX = event.clientX
      pendingY = event.clientY
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(flush)
      }
    }

    const syncCapabilities = () => {
      active = !(reducedMotionQuery?.matches || coarsePointerQuery?.matches)
      if (!active) {
        cancelPendingFrame()
      }
    }

    document.addEventListener('pointermove', onPointerMove, { passive: true })
    reducedMotionQuery?.addEventListener?.('change', syncCapabilities)
    coarsePointerQuery?.addEventListener?.('change', syncCapabilities)

    return () => {
      document.removeEventListener('pointermove', onPointerMove)
      reducedMotionQuery?.removeEventListener?.('change', syncCapabilities)
      coarsePointerQuery?.removeEventListener?.('change', syncCapabilities)
      cancelPendingFrame()
    }
  }, [enabled, selector])
}

export default useSpecularRim
