import { useEffect, useRef } from 'react'
import {
  PULSE_MS,
  POINTER_REACH,
  drawIntro,
  introGraph,
  introLayout,
  nextPromotion,
  verifiedCount,
  type IntroPulse,
} from '../lib/introRender'

/** 画面出现多久后开始自动核验（毫秒），以及相邻两次自动核验的间隔 */
const AUTO_AFTER = 2900
const AUTO_EVERY = 2200
/** 自动核验到这个比例为止：保留一部分空心待核星点，维持实证对勘张力 */
const AUTO_CEILING = 0.86

/**
 * 欢迎扉页的三维天球浑仪与色散引文干涉画布（见 lib/introRender）：
 * - 三道倾角浑仪轨道环（前后半球景深遮挡 + 巡天流珠）、120 分度游标外圈与夫琅禾费谱线环依次显影；
 * - 指针移动时触发柔和天球视差与邻近星点准直对焦，点按空心待核星点即可发射光子核验脉冲将其点亮；
 * - `onCount` 实时回报「已核验 / 总文献」，驱动顶部遥测胶囊与右下博物馆标本铭牌；
 * - `hot` 悬停快门时增强色散棱镜光扇与汇聚束，`leaving` 离场时在约 0.45 秒内向快门中心收束。
 */
export default function IntroPlate({
  hot,
  leaving,
  dark,
  onCount,
}: {
  hot: boolean
  leaving: boolean
  dark: boolean
  onCount?: (verified: number, total: number) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const state = useRef({ hot, leaving, dark, onCount })
  state.current = { hot, leaving, dark, onCount }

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
    let width = 0
    let height = 0
    let frame = 0
    let born = -1
    let now = 0
    let energy = 0
    let leaveAt = -1
    let autoAt = AUTO_AFTER

    const report = () =>
      state.current.onCount?.(verifiedCount(graph, promoted), graph.nodes.length)
    const launch = (prefer = -1) => {
      const busy = new Set(pulses.map((pulse) => pulse.to))
      const next = nextPromotion(graph, promoted, busy, prefer)
      if (!next) return false
      pulses.push({ ...next, start: now })
      return true
    }

    const render = (time: number) => {
      const s = state.current
      if (born < 0) born = time
      now = time - born
      energy += ((s.hot ? 1 : 0) - energy) * 0.085
      if (s.leaving && leaveAt < 0) leaveAt = time
      if (!s.leaving) leaveAt = -1
      const t = leaveAt < 0 ? 0 : Math.min(1, (time - leaveAt) / 450)
      const gather = t * t * (3 - 2 * t)

      if (!reduced) {
        const arrived = pulses.filter((pulse) => now - pulse.start >= PULSE_MS)
        if (arrived.length) {
          for (const pulse of arrived) promoted.set(pulse.to, pulse.start + PULSE_MS)
          pulses = pulses.filter((pulse) => now - pulse.start < PULSE_MS)
          report()
        }
        if (
          now >= autoAt &&
          leaveAt < 0 &&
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
        pointer: reduced ? null : pointer,
        promoted,
        pulses,
      })
    }
    const loop = (time: number) => {
      render(time)
      frame = requestAnimationFrame(loop)
    }
    const start = () => {
      cancelAnimationFrame(frame)
      if (reduced) render(0)
      else if (!document.hidden) frame = requestAnimationFrame(loop)
    }
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      width = canvas.clientWidth
      height = canvas.clientHeight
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
      const rect = canvas.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const onMove = (event: PointerEvent) => {
      pointer = event.pointerType === 'touch' ? null : local(event)
    }
    const onLeave = () => {
      pointer = null
    }
    const onDown = (event: PointerEvent) => {
      if (reduced || state.current.leaving) return
      if (event.target instanceof Element && event.target.closest('button, a, input')) return
      const at = local(event)
      const { points } = introLayout(width, height, graph)
      let best = -1
      let distance = POINTER_REACH * 0.52
      points.forEach((p, i) => {
        if (graph.nodes[i].verified || promoted.has(i)) return
        const d = Math.hypot(p.x - at.x, p.y - at.y)
        if (d < distance) {
          distance = d
          best = i
        }
      })
      if (best >= 0 && launch(best)) autoAt = now + AUTO_EVERY
    }

    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
    observer?.observe(canvas)
    resize()
    start()
    report()
    motion?.addEventListener?.('change', onMotion)
    document.addEventListener('visibilitychange', start)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerdown', onDown)
    document.documentElement.addEventListener('pointerleave', onLeave)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      document.removeEventListener('visibilitychange', start)
      motion?.removeEventListener?.('change', onMotion)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerdown', onDown)
      document.documentElement.removeEventListener('pointerleave', onLeave)
    }
  }, [])

  return <canvas ref={ref} className="intro-plate" aria-hidden="true" />
}
