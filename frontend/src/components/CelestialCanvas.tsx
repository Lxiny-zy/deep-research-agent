import { useEffect, useRef } from 'react'

export type CelestialTopology =
  | 'autoResearch'
  | 'litReview'
  | 'peerReview'
  | 'paperRead'
  | 'dataAnalysis'
  | 'slides'
  | 'mindmap'

interface Props {
  /** 当前任务拓扑模式（随首页研究任务温和形变） */
  mode?: string
  /** 非首页路由采用静态低存在感测绘底图，专注阅读并消除后台 GPU 合成重采样 */
  ambient?: boolean
  /** 全屏遮挡态（如欢迎页）下暂停 rAF 绘制 */
  paused?: boolean
}

interface TopologyTarget {
  tiltX: number
  tiltY: number
  eccentricity: number
  ringCount: number
  rayCount: number
  spread: number
  pulseSpeed: number
  dualCenter: number
  lattice: number
}

const TOPOLOGIES: Record<CelestialTopology, TopologyTarget> = {
  autoResearch: {
    tiltX: 0.56,
    tiltY: -0.22,
    eccentricity: 1.24,
    ringCount: 4,
    rayCount: 12,
    spread: 1.04,
    pulseSpeed: 1.0,
    dualCenter: 0,
    lattice: 0,
  },
  litReview: {
    tiltX: 0.36,
    tiltY: 0.18,
    eccentricity: 1.52,
    ringCount: 5,
    rayCount: 16,
    spread: 1.12,
    pulseSpeed: 0.88,
    dualCenter: 0,
    lattice: 0,
  },
  peerReview: {
    tiltX: 0.72,
    tiltY: 0.0,
    eccentricity: 1.08,
    ringCount: 3,
    rayCount: 8,
    spread: 0.96,
    pulseSpeed: 1.08,
    dualCenter: 1,
    lattice: 0,
  },
  paperRead: {
    tiltX: 0.9,
    tiltY: 0.05,
    eccentricity: 1.02,
    ringCount: 4,
    rayCount: 8,
    spread: 0.88,
    pulseSpeed: 0.75,
    dualCenter: 0,
    lattice: 0,
  },
  dataAnalysis: {
    tiltX: 0.48,
    tiltY: -0.28,
    eccentricity: 1.28,
    ringCount: 3,
    rayCount: 10,
    spread: 1.0,
    pulseSpeed: 0.92,
    dualCenter: 0,
    lattice: 1,
  },
  slides: {
    tiltX: 0.64,
    tiltY: 0.26,
    eccentricity: 1.38,
    ringCount: 3,
    rayCount: 6,
    spread: 1.08,
    pulseSpeed: 0.82,
    dualCenter: 0,
    lattice: 0.65,
  },
  mindmap: {
    tiltX: 0.84,
    tiltY: -0.14,
    eccentricity: 1.12,
    ringCount: 4,
    rayCount: 16,
    spread: 1.14,
    pulseSpeed: 1.05,
    dualCenter: 0,
    lattice: 0,
  },
}

function resolveTopology(mode?: string): TopologyTarget {
  if (mode && mode in TOPOLOGIES) {
    return TOPOLOGIES[mode as CelestialTopology]
  }
  return TOPOLOGIES.autoResearch
}

function readRgbVar(style: CSSStyleDeclaration, name: string, fallback: string): string {
  const raw = style.getPropertyValue(name).trim()
  return raw || fallback
}

/**
 * 精密光学测绘底图画布（Archival Precision Survey Canvas）：
 * - 移除旧版多色丝绸彩带、紫色光雾与彩色 Bokeh，回归学术出版物级单色墨蓝 + 氧化铜金测绘线稿；
 * - 首页（ambient=false）保持温和的 20fps 准直圆弧与任务拓扑形变；
 * - 非首页阅读/问答/任务视图（ambient=true）直接绘制静态单帧，仅在主题切换或窗口尺寸变化后重绘，
 *   彻底消除阅读页后台 GPU 重绘与上方 Z3 浮层毛玻璃每帧重采样开销。
 */
export default function CelestialCanvas({ mode, ambient = false, paused = false }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const modeRef = useRef<string | undefined>(mode)
  const ambientRef = useRef<boolean>(ambient)
  const pausedRef = useRef<boolean>(paused)
  const syncLoopRef = useRef<(() => void) | null>(null)
  modeRef.current = mode
  ambientRef.current = ambient
  pausedRef.current = paused

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const root = document.documentElement
    const motionMedia = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let reduced = motionMedia?.matches ?? false

    let width = window.innerWidth
    let height = window.innerHeight
    let dpr = Math.min(window.devicePixelRatio || 1, 2)

    const resize = () => {
      width = window.innerWidth
      height = window.innerHeight
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.max(1, Math.floor(width * dpr))
      canvas.height = Math.max(1, Math.floor(height * dpr))
    }
    resize()

    // 稀疏学术测绘参考点（仅 16 个精密节点，移除彩色 Bokeh 与全量 O(N²) 连线）
    const orbitNodes = Array.from({ length: 14 }, (_, i) => ({
      orbit: (i % 4) + 1,
      angle: (i * 2.399963) % (Math.PI * 2),
      speed: (0.000042 + (i % 5) * 0.00001) * (i % 2 === 0 ? 1 : -0.75),
      size: i % 5 === 0 ? 2.1 : 1.4,
      accent: i % 6 === 0,
      brass: i % 3 === 0,
    }))

    const current: TopologyTarget = {
      ...resolveTopology(modeRef.current || root.dataset.researchMode),
    }

    let primaryRgb = '27, 59, 122'
    let secondaryRgb = '125, 86, 16'
    let accentRgb = '168, 50, 40'
    let isDark = root.dataset.theme === 'dark'

    const syncColors = () => {
      const style = getComputedStyle(root)
      primaryRgb = readRgbVar(style, '--orbit-primary', '27, 59, 122')
      secondaryRgb = readRgbVar(style, '--orbit-secondary', '125, 86, 16')
      accentRgb = readRgbVar(style, '--orbit-accent', '168, 50, 40')
      isDark = root.dataset.theme === 'dark'
    }
    syncColors()

    const drawFrame = (time: number, snap = false) => {
      const activeMode = modeRef.current || root.dataset.researchMode
      const target = resolveTopology(activeMode)
      const lerp = snap ? 1 : 0.045
      current.tiltX += (target.tiltX - current.tiltX) * lerp
      current.tiltY += (target.tiltY - current.tiltY) * lerp
      current.eccentricity += (target.eccentricity - current.eccentricity) * lerp
      current.ringCount += (target.ringCount - current.ringCount) * lerp
      current.rayCount += (target.rayCount - current.rayCount) * lerp
      current.spread += (target.spread - current.spread) * lerp
      current.pulseSpeed += (target.pulseSpeed - current.pulseSpeed) * lerp
      current.dualCenter += (target.dualCenter - current.dualCenter) * lerp
      current.lattice += (target.lattice - current.lattice) * lerp

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)

      const boost = (isDark ? 0.56 : 0.5) * (ambientRef.current ? 0.72 : 1.0)

      // LAYER 1: 底部游标地平线弧与分度刻线（光学仪器刻度语言）
      const horizonR = Math.max(width, height) * 1.08
      const hx = width * 0.5
      const hy = height + horizonR * 0.85
      ctx.save()
      ctx.beginPath()
      ctx.arc(hx, hy, horizonR, -Math.PI * 0.7, -Math.PI * 0.3)
      ctx.strokeStyle = `rgba(${primaryRgb}, ${0.14 * boost})`
      ctx.lineWidth = 0.9
      ctx.stroke()

      ctx.beginPath()
      ctx.arc(hx, hy, horizonR - 12, -Math.PI * 0.68, -Math.PI * 0.32)
      ctx.setLineDash([3, 10])
      ctx.strokeStyle = `rgba(${secondaryRgb}, ${0.16 * boost})`
      ctx.lineWidth = 0.75
      ctx.stroke()
      ctx.setLineDash([])

      for (let deg = -30; deg <= 30; deg += 2) {
        const rad = -Math.PI * 0.5 + (deg * Math.PI) / 180
        const major = deg % 10 === 0
        const len = major ? 8 : 3.8
        const r1 = horizonR - 1.5
        const r2 = horizonR + len
        ctx.beginPath()
        ctx.moveTo(hx + Math.cos(rad) * r1, hy + Math.sin(rad) * r1)
        ctx.lineTo(hx + Math.cos(rad) * r2, hy + Math.sin(rad) * r2)
        ctx.strokeStyle = major
          ? `rgba(${primaryRgb}, ${0.18 * boost})`
          : `rgba(${primaryRgb}, ${0.08 * boost})`
        ctx.lineWidth = major ? 0.9 : 0.65
        ctx.stroke()
      }
      ctx.restore()

      // LAYER 2: 精密同心测绘椭圆弧与拓扑参考线
      const cx = width * 0.5
      const cy = Math.min(height * 0.44, 400)
      const baseR = Math.max(Math.min(width * 0.35, 540), 250) * current.spread

      const rays = Math.round(current.rayCount)
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(time * 0.000004 * current.pulseSpeed + current.tiltY * 0.35)
      for (let r = 0; r < rays; r++) {
        const theta = (r / Math.max(1, rays)) * Math.PI * 2
        ctx.beginPath()
        ctx.moveTo(
          Math.cos(theta) * baseR * 0.42,
          Math.sin(theta) * baseR * 0.42 * current.tiltX,
        )
        ctx.lineTo(
          Math.cos(theta) * baseR * 1.32,
          Math.sin(theta) * baseR * 1.32 * current.tiltX,
        )
        ctx.strokeStyle = `rgba(${primaryRgb}, ${0.045 * boost})`
        ctx.lineWidth = 0.7
        ctx.stroke()
      }
      ctx.restore()

      if (current.lattice > 0.04) {
        const alpha = current.lattice * 0.09 * boost
        ctx.save()
        ctx.translate(cx, cy)
        ctx.rotate(current.tiltY * 0.3)
        const step = Math.max(58, baseR * 0.25)
        ctx.strokeStyle = `rgba(${primaryRgb}, ${alpha})`
        ctx.lineWidth = 0.7
        for (let gx = -4; gx <= 4; gx++) {
          ctx.beginPath()
          ctx.moveTo(gx * step, -step * 3)
          ctx.lineTo(gx * step, step * 3)
          ctx.stroke()
        }
        for (let gy = -3; gy <= 3; gy++) {
          ctx.beginPath()
          ctx.moveTo(-step * 4, gy * step)
          ctx.lineTo(step * 4, gy * step)
          ctx.stroke()
        }
        ctx.restore()
      }

      const centers =
        current.dualCenter > 0.04
          ? [
              { x: cx - baseR * 0.22 * current.dualCenter, y: cy, sign: 1 },
              { x: cx + baseR * 0.22 * current.dualCenter, y: cy, sign: -1 },
            ]
          : [{ x: cx, y: cy, sign: 1 }]

      for (const center of centers) {
        for (let i = 1; i <= 4; i++) {
          const ringAlpha = (i <= current.ringCount + 0.4 ? 0.16 - i * 0.022 : 0.04) * boost
          const rx = baseR * (0.48 + i * 0.22) * current.eccentricity
          const ry = baseR * (0.48 + i * 0.22) * current.tiltX
          const rot = current.tiltY + i * 0.15 * center.sign + time * 0.000004 * center.sign

          ctx.save()
          ctx.translate(center.x, center.y)
          ctx.rotate(rot)
          ctx.beginPath()
          ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2)
          if (i % 2 === 0) {
            ctx.setLineDash([4, 9])
            ctx.strokeStyle = `rgba(${secondaryRgb}, ${ringAlpha * 1.15})`
          } else {
            ctx.strokeStyle = `rgba(${primaryRgb}, ${ringAlpha})`
          }
          ctx.lineWidth = i === 2 ? 1.0 : 0.8
          ctx.stroke()
          ctx.setLineDash([])
          ctx.restore()
        }
      }

      // 少量实证节点（墨蓝 + 铜金 + 极少数朱砂）
      for (const node of orbitNodes) {
        const a = node.angle + time * node.speed * current.pulseSpeed
        const rx = baseR * (0.48 + node.orbit * 0.22) * current.eccentricity
        const ry = baseR * (0.48 + node.orbit * 0.22) * current.tiltX
        const rot = current.tiltY + node.orbit * 0.15
        const lx = Math.cos(a) * rx
        const ly = Math.sin(a) * ry
        const px = cx + lx * Math.cos(rot) - ly * Math.sin(rot)
        const py = cy + lx * Math.sin(rot) + ly * Math.cos(rot)
        const rgb = node.accent ? accentRgb : node.brass ? secondaryRgb : primaryRgb

        ctx.fillStyle = `rgba(${rgb}, ${0.42 * boost})`
        ctx.beginPath()
        ctx.arc(px, py, node.size, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    let raf = 0
    let lastDraw = 0
    let resizeTimer = 0

    const shouldAnimate = () => !document.hidden && !pausedRef.current && !reduced && !ambientRef.current

    const tick = (now: number) => {
      raf = 0
      if (!shouldAnimate()) return
      if (lastDraw === 0 || now - lastDraw >= 48) {
        lastDraw = now
        drawFrame(now + 4200, false)
      }
      raf = requestAnimationFrame(tick)
    }

    const syncLoop = () => {
      if (!shouldAnimate()) {
        if (raf) {
          cancelAnimationFrame(raf)
          raf = 0
        }
        if (!document.hidden && !pausedRef.current) drawFrame(4200, true)
        return
      }
      if (!raf) {
        lastDraw = 0
        raf = requestAnimationFrame(tick)
      }
    }

    const onMotionChange = (event: MediaQueryListEvent) => {
      reduced = event.matches
      syncLoop()
    }

    const onResize = () => {
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        resize()
        if (!shouldAnimate()) drawFrame(4200, true)
      }, 140)
    }

    syncLoopRef.current = syncLoop

    const themeObserver = new MutationObserver(() => {
      syncColors()
      if (!shouldAnimate()) drawFrame(4200, true)
    })
    themeObserver.observe(root, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-research-mode'],
    })

    window.addEventListener('resize', onResize)
    document.addEventListener('visibilitychange', syncLoop)
    motionMedia?.addEventListener?.('change', onMotionChange)

    syncLoop()

    return () => {
      syncLoopRef.current = null
      cancelAnimationFrame(raf)
      window.clearTimeout(resizeTimer)
      themeObserver.disconnect()
      window.removeEventListener('resize', onResize)
      document.removeEventListener('visibilitychange', syncLoop)
      motionMedia?.removeEventListener?.('change', onMotionChange)
    }
  }, [])

  useEffect(() => {
    syncLoopRef.current?.()
  }, [paused, ambient, mode])

  return (
    <canvas
      ref={canvasRef}
      className={`celestial-canvas${ambient ? ' is-ambient' : ''}`}
      aria-hidden="true"
    />
  )
}
