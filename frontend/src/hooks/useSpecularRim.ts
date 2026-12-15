import { useEffect } from 'react'

export interface UseSpecularRimOptions {
  /** 是否启用高光边线追随监听（默认 true）。 */
  enabled?: boolean
  /** 匹配的卡片选择器（默认 '.specular-card'）。 */
  selector?: string
}

interface RimController {
  selector: string
  refCount: number
  active: boolean
  listenersAttached: boolean
  rafId: number
  pendingTarget: Element | null
  pendingScrollRefresh: boolean
  lastX: number | null
  lastY: number | null
  reducedMotionQuery?: MediaQueryList
  coarsePointerQuery?: MediaQueryList
  onPointerMove: (event: PointerEvent) => void
  onScroll: () => void
  syncCapabilities: () => void
}

const controllers = new Map<string, RimController>()

function cancelControllerFrame(ctrl: RimController) {
  if (ctrl.rafId !== 0) {
    window.cancelAnimationFrame(ctrl.rafId)
    ctrl.rafId = 0
  }
  ctrl.pendingTarget = null
  ctrl.pendingScrollRefresh = false
}

function detachPointerListeners(ctrl: RimController) {
  if (!ctrl.listenersAttached) return
  document.removeEventListener('pointermove', ctrl.onPointerMove)
  window.removeEventListener('scroll', ctrl.onScroll, { capture: true })
  ctrl.listenersAttached = false
  cancelControllerFrame(ctrl)
}

function attachPointerListeners(ctrl: RimController) {
  if (ctrl.listenersAttached || !ctrl.active) return
  document.addEventListener('pointermove', ctrl.onPointerMove, { passive: true })
  window.addEventListener('scroll', ctrl.onScroll, { passive: true, capture: true })
  ctrl.listenersAttached = true
}

function updateAncestorCards(
  startEl: Element | null,
  selector: string,
  clientX: number,
  clientY: number,
) {
  let card = startEl?.closest<HTMLElement>(selector) ?? null
  while (card) {
    if (card.isConnected) {
      const rect = card.getBoundingClientRect()
      const x = clientX - rect.left
      const y = clientY - rect.top
      card.style.setProperty('--cx', `${x.toFixed(1)}px`)
      card.style.setProperty('--cy', `${y.toFixed(1)}px`)
    }
    card = card.parentElement?.closest<HTMLElement>(selector) ?? null
  }
}

function acquireController(selector: string): RimController {
  const existing = controllers.get(selector)
  if (existing) {
    existing.refCount += 1
    return existing
  }

  const reducedMotionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const coarsePointerQuery = window.matchMedia?.('(pointer: coarse)')

  const ctrl: RimController = {
    selector,
    refCount: 1,
    active: !(reducedMotionQuery?.matches || coarsePointerQuery?.matches),
    listenersAttached: false,
    rafId: 0,
    pendingTarget: null,
    pendingScrollRefresh: false,
    lastX: null,
    lastY: null,
    reducedMotionQuery,
    coarsePointerQuery,
    onPointerMove: () => undefined,
    onScroll: () => undefined,
    syncCapabilities: () => undefined,
  }

  const flush = () => {
    ctrl.rafId = 0
    const fromScroll = ctrl.pendingScrollRefresh
    const cachedTarget = ctrl.pendingTarget
    ctrl.pendingScrollRefresh = false
    ctrl.pendingTarget = null
    if (!ctrl.active || ctrl.lastX === null || ctrl.lastY === null) return

    const target = fromScroll
      ? document.elementFromPoint?.(ctrl.lastX, ctrl.lastY) ?? null
      : cachedTarget
    if (!target || !target.isConnected) return
    updateAncestorCards(target, ctrl.selector, ctrl.lastX, ctrl.lastY)
  }

  const scheduleFlush = () => {
    if (ctrl.rafId === 0) {
      ctrl.rafId = window.requestAnimationFrame(flush)
    }
  }

  ctrl.onPointerMove = (event: PointerEvent) => {
    if (!ctrl.active || event.pointerType === 'touch') return
    ctrl.lastX = event.clientX
    ctrl.lastY = event.clientY
    const target = event.target
    if (!(target instanceof Element)) return
    if (!target.closest(ctrl.selector)) return
    ctrl.pendingTarget = target
    ctrl.pendingScrollRefresh = false
    scheduleFlush()
  }

  ctrl.onScroll = () => {
    if (!ctrl.active || ctrl.lastX === null || ctrl.lastY === null) return
    ctrl.pendingScrollRefresh = true
    scheduleFlush()
  }

  ctrl.syncCapabilities = () => {
    const nextActive = !(
      ctrl.reducedMotionQuery?.matches || ctrl.coarsePointerQuery?.matches
    )
    ctrl.active = nextActive
    if (nextActive) {
      attachPointerListeners(ctrl)
    } else {
      detachPointerListeners(ctrl)
    }
  }

  reducedMotionQuery?.addEventListener?.('change', ctrl.syncCapabilities)
  coarsePointerQuery?.addEventListener?.('change', ctrl.syncCapabilities)
  attachPointerListeners(ctrl)

  controllers.set(selector, ctrl)
  return ctrl
}

function releaseController(selector: string) {
  const ctrl = controllers.get(selector)
  if (!ctrl) return
  ctrl.refCount -= 1
  if (ctrl.refCount > 0) return

  detachPointerListeners(ctrl)
  ctrl.reducedMotionQuery?.removeEventListener?.('change', ctrl.syncCapabilities)
  ctrl.coarsePointerQuery?.removeEventListener?.('change', ctrl.syncCapabilities)
  controllers.delete(selector)
}

/**
 * 零重渲染的高光边线追随钩子（按 selector 维护模块级引用计数单例）：
 * 在 document 上挂载单个委托 pointermove 与被动捕获 scroll 监听，通过 requestAnimationFrame 节流，
 * 同步更新指针下所有匹配 `.specular-card` 祖先卡片的 `--cx` / `--cy` 坐标。
 * 当用户开启「减少动态效果」或使用粗指针（触控屏）时自动停用并卸载监听。
 */
export function useSpecularRim(options?: UseSpecularRimOptions): void {
  const enabled = options?.enabled ?? true
  const selector = options?.selector ?? '.specular-card'

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') {
      return
    }
    acquireController(selector)
    return () => {
      releaseController(selector)
    }
  }, [enabled, selector])
}

export default useSpecularRim
