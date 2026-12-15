import { useEffect, useRef } from 'react'
import {
  PULSE_MS,
  POINTER_REACH,
  drawIntro,
  hitTestSphere,
  introGraph,
  introLayout,
  nextPromotion,
  verifiedCount,
  type IntroPulse,
} from '../lib/introRender'

/** 画面出现多久后开始自动核验（毫秒），以及相邻两次自动核验的间隔 */
const AUTO_AFTER = 2600
const AUTO_EVERY = 2400
/** 自动核验上限比例：保留一部分空心待核节点，供访客亲手点按体验 */
const AUTO_CEILING = 0.82

/**
 * 欢迎扉页三维球面光学对勘星盘画布（原生 60/120fps 合成渲染）：
 * - 解除人工帧率节流，使用与刷新率无关的指数弹簧物理，高刷屏同样跟手；
 * - 支持直接按住拖拽旋转三维星盘（含角动量惯性与俯仰弹性回正）；
 * - 悬停可点按的待核星点切换指针光标，点按即沿测地弧发射光子核验脉冲；
 * - 随左侧三栏方法论悬停/选中实时平滑切换光学构型；
 * - 掀幕离场时立即让出主线程与 GPU，确保 60/120fps 纯合成层掀页零掉帧。
 */
export default function IntroPlate({
  hot,
  leaving,
  reveal = true,
  dark,
  focus = null,
  pillar = null,
  pulseSignal = 0,
  onCount,
}: {
  hot: boolean
  leaving: boolean
  reveal?: boolean
  dark: boolean
  focus?: { x: number; y: number } | null
  pillar?: 0 | 1 | 2 | null
  pulseSignal?: number
  onCount?: (verified: number, total: number) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const redrawRef = useRef<(() => void) | null>(null)
  const state = useRef({ hot, leaving, reveal, dark, focus, pillar, pulseSignal, onCount })
  state.current = { hot, leaving, reveal, dark, focus, pillar, pulseSignal, onCount }

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    let ctx: CanvasRenderingContext2D | null = null
    try {
      ctx = canvas.getContext('2d')
    } catch {
      ctx = null
    }
    if (!ctx) return
    const context = ctx
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let reduced = motion?.matches ?? false
    const graph = introGraph()
    const promoted = new Map<number, number>()
    let pulses: IntroPulse[] = []
    let pointer: { x: number; y: number } | null = null
    let tiltX = 0
    let tiltY = 0
    let spinY = 0
    let spinX = 0
    let velY = 0
    let velX = 0
    let dragging = false
    let dragPointerId: number | null = null
    let dragLast: { x: number; y: number; time: number } | null = null
    let dragMoved = 0
    const pillarWeights: [number, number, number] = [0, 0, 0]

    let width = 0
    let height = 0
    let frame = 0
    let born = -1
    let prevTime = -1
    let now = 0
    let energy = 0
    let leaveAt = -1
    let autoAt = AUTO_AFTER
    let lastPulseSignal = state.current.pulseSignal
    let cachedRect: DOMRect | null = null

    const report = () =>
      state.current.onCount?.(verifiedCount(graph, promoted), graph.nodes.length)
    const launch = (prefer = -1) => {
      const busy = new Set(pulses.map((pulse) => pulse.to))
      const next = nextPromotion(graph, promoted, busy, prefer)
      if (!next) return false
      pulses.push({ ...next, start: now })
      return true
    }

    const findTargetNode = (at: { x: number; y: number }) => {
      const { points } = introLayout(
        width,
        height,
        graph,
        reduced ? 1e6 : now,
        tiltX,
        tiltY,
        energy,
        spinY,
        spinX,
        pillarWeights,
      )
      let best = -1
      let distance = POINTER_REACH * 0.45
      points.forEach((p, i) => {
        if (graph.nodes[i].verified || promoted.has(i)) return
        const d = Math.hypot(p.x - at.x, p.y - at.y)
        if (d < distance) {
          distance = d
          best = i
        }
      })
      return best
    }

    const updateCursor = (pt: { x: number; y: number } | null) => {
      if (reduced || !pt || state.current.leaving) {
        canvas.classList.remove('is-targeting', 'is-grabbable', 'is-dragging')
        return
      }
      if (dragging) {
        canvas.classList.add('is-dragging')
        canvas.classList.remove('is-targeting', 'is-grabbable')
        return
      }
      canvas.classList.remove('is-dragging')
      const hit = findTargetNode(pt)
      if (hit >= 0) {
        canvas.classList.add('is-targeting')
        canvas.classList.remove('is-grabbable')
      } else if (hitTestSphere(width, height, pt.x, pt.y)) {
        canvas.classList.add('is-grabbable')
        canvas.classList.remove('is-targeting')
      } else {
        canvas.classList.remove('is-targeting', 'is-grabbable')
      }
    }

    const render = (time: number) => {
      const s = state.current
      if (born < 0) born = time
      const dt = prevTime < 0 ? 0.016 : Math.min(0.05, Math.max(0.001, (time - prevTime) / 1000))
      prevTime = time
      now = time - born

      const smooth = (rate: number) => 1 - Math.exp(-dt * rate)
      energy += ((s.hot ? 1 : 0) - energy) * smooth(7.5)

      for (let i = 0; i < 3; i += 1) {
        const target = s.pillar === i ? 1 : 0
        pillarWeights[i] += (target - pillarWeights[i]) * smooth(7.2)
      }

      if (s.leaving && leaveAt < 0) leaveAt = time
      if (!s.leaving) leaveAt = -1
      // 仅在访客登录遮罩（reveal=false）时执行球面内聚；正式掀幕时保持完整构图直接 GPU 上掀
      const gathering = s.leaving && !s.reveal
      const t = !gathering || leaveAt < 0 ? 0 : Math.min(1, (time - leaveAt) / 360)
      const gather = t * t * (3 - 2 * t)

      // 惯性旋转与俯仰微弹性回正
      if (!dragging && !reduced) {
        spinY += velY * dt
        spinX = Math.max(-0.85, Math.min(0.85, spinX + velX * dt))
        const damp = Math.exp(-dt * 3.4)
        velY *= damp
        velX *= damp
        if (Math.abs(velY) < 0.002) velY = 0
        if (Math.abs(velX) < 0.002) velX = 0
        // 俯仰角松手后温和回正，保持水平旋转停留在用户所调角度
        spinX += (0 - spinX) * smooth(1.6)
      }

      // 弹簧阻尼视差平滑插值
      const targetTiltX =
        pointer && width > 0 && !s.leaving && !dragging
          ? ((pointer.x - width * 0.65) / width) * 1.05
          : 0
      const targetTiltY =
        pointer && height > 0 && !s.leaving && !dragging
          ? ((pointer.y - height * 0.5) / height) * 0.9
          : 0
      tiltX += (targetTiltX - tiltX) * smooth(5.8)
      tiltY += (targetTiltY - tiltY) * smooth(5.8)

      if (!reduced && !s.leaving) {
        if (s.pulseSignal !== lastPulseSignal) {
          lastPulseSignal = s.pulseSignal
          if (launch()) autoAt = now + AUTO_EVERY
        }
        const arrived = pulses.filter((pulse) => now - pulse.start >= PULSE_MS)
        if (arrived.length) {
          for (const pulse of arrived) promoted.set(pulse.to, pulse.start + PULSE_MS)
          pulses = pulses.filter((pulse) => now - pulse.start < PULSE_MS)
          report()
        }
        if (
          now >= autoAt &&
          verifiedCount(graph, promoted) / graph.nodes.length < AUTO_CEILING
        ) {
          autoAt = now + AUTO_EVERY
          launch()
        }
      }

      drawIntro(context, {
        width,
        height,
        elapsed: reduced ? 1e6 : now,
        energy: reduced ? 0 : energy,
        gather: reduced ? 0 : gather,
        dark: s.dark,
        graph,
        pointer: reduced || dragging ? null : pointer,
        tiltX: reduced ? 0 : tiltX,
        tiltY: reduced ? 0 : tiltY,
        spinY: reduced ? 0 : spinY,
        spinX: reduced ? 0 : spinX,
        pillarWeights: reduced ? [0, 0, 0] : pillarWeights,
        focus: s.focus,
        promoted,
        pulses,
      })
    }

    const loop = (time: number) => {
      render(time)
      // 正式掀幕期间立即暂停画布逐帧重绘，把全部 GPU 预算交给合成层掀页动画
      if (state.current.leaving && state.current.reveal) {
        frame = 0
        return
      }
      frame = requestAnimationFrame(loop)
    }

    const start = () => {
      cancelAnimationFrame(frame)
      prevTime = -1
      if (reduced) render(0)
      else if (!document.hidden) frame = requestAnimationFrame(loop)
    }
    redrawRef.current = () => {
      if (reduced) render(0)
    }
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      width = canvas.clientWidth
      height = canvas.clientHeight
      cachedRect = canvas.getBoundingClientRect()
      canvas.width = Math.max(1, Math.floor(width * dpr))
      canvas.height = Math.max(1, Math.floor(height * dpr))
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      if (reduced) render(0)
    }
    const onMotion = () => {
      reduced = motion?.matches ?? false
      start()
    }
    const local = (event: PointerEvent) => {
      const rect = cachedRect ?? canvas.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const onDown = (event: PointerEvent) => {
      if (reduced || state.current.leaving || event.button !== 0) return
      if (event.target instanceof Element && event.target.closest('button, a, input, [role="button"]')) return
      const pt = local(event)
      const hitNode = findTargetNode(pt)
      const insideSphere = hitTestSphere(width, height, pt.x, pt.y)
      if (insideSphere || hitNode >= 0) {
        dragging = true
        dragPointerId = event.pointerId
        dragLast = { x: pt.x, y: pt.y, time: performance.now() }
        dragMoved = 0
        velY = 0
        velX = 0
        updateCursor(pt)
      }
    }
    const onMove = (event: PointerEvent) => {
      const pt = event.pointerType === 'touch' && !dragging ? null : local(event)
      pointer = pt
      if (dragging && dragPointerId === event.pointerId && dragLast && pt) {
        const dx = pt.x - dragLast.x
        const dy = pt.y - dragLast.y
        dragMoved += Math.hypot(dx, dy)
        const scale = Math.max(180, Math.min(width, height) * 0.44)
        const dSpinY = (dx / scale) * 1.45
        const dSpinX = (dy / scale) * 1.25
        spinY += dSpinY
        spinX = Math.max(-0.85, Math.min(0.85, spinX + dSpinX))
        const ts = performance.now()
        const step = Math.max(0.008, (ts - dragLast.time) / 1000)
        velY = velY * 0.45 + (dSpinY / step) * 0.55
        velX = velX * 0.45 + (dSpinX / step) * 0.55
        dragLast = { x: pt.x, y: pt.y, time: ts }
      }
      updateCursor(pt)
    }
    const endDrag = (event: PointerEvent) => {
      if (!dragging || dragPointerId !== event.pointerId) return
      const pt = local(event)
      const wasTap = dragMoved < 6
      dragging = false
      dragPointerId = null
      dragLast = null
      if (wasTap) {
        velY = 0
        velX = 0
        const best = findTargetNode(pt)
        if (best >= 0 && launch(best)) autoAt = now + AUTO_EVERY
      }
      updateCursor(pointer)
    }
    const onLeave = () => {
      pointer = null
      if (!dragging) updateCursor(null)
    }

    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
    observer?.observe(canvas)
    resize()
    start()
    report()
    motion?.addEventListener?.('change', onMotion)
    document.addEventListener('visibilitychange', start)
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('pointermove', onMove, { passive: true })
    window.addEventListener('pointerup', endDrag)
    window.addEventListener('pointercancel', endDrag)
    document.documentElement.addEventListener('pointerleave', onLeave)
    return () => {
      redrawRef.current = null
      cancelAnimationFrame(frame)
      observer?.disconnect()
      document.removeEventListener('visibilitychange', start)
      motion?.removeEventListener?.('change', onMotion)
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', endDrag)
      window.removeEventListener('pointercancel', endDrag)
      document.documentElement.removeEventListener('pointerleave', onLeave)
    }
  }, [])

  useEffect(() => {
    redrawRef.current?.()
  }, [dark, pillar])

  return <canvas ref={ref} className="intro-plate" aria-hidden="true" />
}
