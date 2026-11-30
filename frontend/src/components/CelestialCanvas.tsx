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
  /** 当前任务拓扑模式（随首页 7 种研究任务实时形变） */
  mode?: string
  /** 非首页路由降低存在感，保持阅读宁静 */
  ambient?: boolean
  /** 全屏遮挡态（如欢迎页）下暂停 rAF 绘制，保持画布节点在 DOM 中 */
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
  ribbonAmp: number
  ribbonFreq: number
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
    ribbonAmp: 46,
    ribbonFreq: 1.0,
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
    ribbonAmp: 60,
    ribbonFreq: 1.35,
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
    ribbonAmp: 40,
    ribbonFreq: 1.55,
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
    ribbonAmp: 32,
    ribbonFreq: 0.85,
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
    ribbonAmp: 36,
    ribbonFreq: 1.75,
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
    ribbonAmp: 52,
    ribbonFreq: 0.95,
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
    ribbonAmp: 54,
    ribbonFreq: 1.25,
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
 * 全屏多维静谧光场与星轨拓扑画布（CelestialCanvas V2.3 · Serene Breath Edition）：
 * 1. 超低频慢呼吸速率（~75–95s 周期）与克制雾化透明度，彻底消除视觉疲劳与注意力干扰
 * 2. 贯穿左右留白区的柔焦丝绸干涉光带、地平线游标弧与微光浑天星轨
 * 3. 三层轻微视差星丛与四角画廊光学对位准星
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

    // 1) 全视口轻量三层星丛（极缓慢微漂移）
    const fieldStars = Array.from({ length: 54 }, (_, i) => {
      const u = ((i * 0.61803398875) % 1 + 1) % 1
      const v = ((i * 0.38196601125 + (i % 7) * 0.113) % 1 + 1) % 1
      const depth = i % 5 === 0 ? 1.0 : i % 2 === 0 ? 0.62 : 0.32
      return {
        u,
        v,
        depth,
        driftPhase: i * 1.73,
        driftSpeed: 0.000062 + (i % 6) * 0.000014,
        radius: i % 11 === 0 ? 2.6 : i % 4 === 0 ? 1.8 : 1.15,
        bokeh: i % 13 === 0,
        tone: i % 9 === 0 ? 'accent' : i % 5 === 0 ? 'secondary' : i % 3 === 0 ? 'violet' : 'primary',
      }
    })
    const starPositions = fieldStars.map((star) => ({ x: 0, y: 0, star }))

    // 2) 轨道星体（长周期静谧巡航）
    const orbitNodes = Array.from({ length: 22 }, (_, i) => ({
      orbit: (i % 4) + 1,
      angle: (i * 2.399963) % (Math.PI * 2),
      speed: (0.000052 + (i % 6) * 0.000012) * (i % 2 === 0 ? 1 : -0.8),
      size: i % 5 === 0 ? 2.5 : 1.7,
      hasComet: i % 7 === 0,
      tone: i % 8 === 0 ? 'accent' : i % 3 === 0 ? 'secondary' : 'primary',
    }))

    const current: TopologyTarget = {
      ...resolveTopology(modeRef.current || root.dataset.researchMode),
    }
    let pointerX = 0
    let pointerY = 0
    let smoothX = 0
    let smoothY = 0

    const onPointer = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      pointerX = (e.clientX / Math.max(1, width) - 0.5) * 2
      pointerY = (e.clientY / Math.max(1, height) - 0.5) * 2
    }

    let primaryRgb = '29, 59, 139'
    let violetRgb = '109, 74, 232'
    let secondaryRgb = '176, 118, 22'
    let accentRgb = '200, 40, 41'
    let isDark = root.dataset.theme === 'dark'

    const syncColors = () => {
      const style = getComputedStyle(root)
      primaryRgb = readRgbVar(style, '--orbit-primary', '29, 59, 139')
      violetRgb = readRgbVar(style, '--orbit-violet', '109, 74, 232')
      secondaryRgb = readRgbVar(style, '--orbit-secondary', '176, 118, 22')
      accentRgb = readRgbVar(style, '--orbit-accent', '200, 40, 41')
      isDark = root.dataset.theme === 'dark'
    }
    syncColors()

    const pickRgb = (tone: string) => {
      if (tone === 'accent') return accentRgb
      if (tone === 'secondary') return secondaryRgb
      if (tone === 'violet') return violetRgb
      return primaryRgb
    }

    const drawSilkRibbon = (
      time: number,
      yBaseRatio: number,
      slope: number,
      amp: number,
      freq: number,
      strands: number,
      alphaScale: number,
      flipPalette = false,
    ) => {
      const ribbonGrad = ctx.createLinearGradient(0, height * yBaseRatio, width, height * (yBaseRatio + slope))
      if (!flipPalette) {
        ribbonGrad.addColorStop(0, `rgba(${primaryRgb}, 0)`)
        ribbonGrad.addColorStop(0.18, `rgba(${primaryRgb}, ${0.19 * alphaScale})`)
        ribbonGrad.addColorStop(0.5, `rgba(${violetRgb}, ${0.15 * alphaScale})`)
        ribbonGrad.addColorStop(0.82, `rgba(${secondaryRgb}, ${0.17 * alphaScale})`)
        ribbonGrad.addColorStop(1, `rgba(${accentRgb}, 0)`)
      } else {
        ribbonGrad.addColorStop(0, `rgba(${secondaryRgb}, 0)`)
        ribbonGrad.addColorStop(0.2, `rgba(${accentRgb}, ${0.14 * alphaScale})`)
        ribbonGrad.addColorStop(0.52, `rgba(${violetRgb}, ${0.15 * alphaScale})`)
        ribbonGrad.addColorStop(0.84, `rgba(${primaryRgb}, ${0.18 * alphaScale})`)
        ribbonGrad.addColorStop(1, `rgba(${primaryRgb}, 0)`)
      }

      ctx.strokeStyle = ribbonGrad
      ctx.lineWidth = 0.8
      const stepX = Math.max(26, width / 52)

      for (let s = 0; s < strands; s++) {
        const strandOffset = (s - strands / 2) * 5.6
        const phase = time * 0.00008 + s * 0.22
        ctx.beginPath()
        for (let x = 0; x <= width + stepX; x += stepX) {
          const nx = x / Math.max(1, width)
          const wingBoost = 0.64 + Math.pow(Math.abs(nx - 0.5) * 2, 1.35) * 0.68
          const y =
            height * (yBaseRatio + (nx - 0.5) * slope) +
            strandOffset * wingBoost +
            Math.sin(nx * Math.PI * 2.2 * freq + phase) * amp * wingBoost +
            Math.cos(nx * Math.PI * 3.7 * freq - phase * 0.7 + s * 0.14) * (amp * 0.35) +
            smoothY * 6 * (s / strands)
          if (x === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.stroke()
      }
    }

    const drawCornerReticles = (alpha: number) => {
      if (width < 760) return
      const inset = 28
      const arm = 9
      const corners = [
        [inset, inset],
        [width - inset, inset],
        [inset, height - inset],
        [width - inset, height - inset],
      ]
      ctx.strokeStyle = `rgba(${primaryRgb}, ${alpha})`
      ctx.lineWidth = 0.9
      for (const [cx, cy] of corners) {
        ctx.beginPath()
        ctx.moveTo(cx - arm, cy)
        ctx.lineTo(cx + arm, cy)
        ctx.moveTo(cx, cy - arm)
        ctx.lineTo(cx, cy + arm)
        ctx.stroke()
      }
    }

    const drawFrame = (time: number) => {
      const activeMode = modeRef.current || root.dataset.researchMode
      const target = resolveTopology(activeMode)
      const lerp = 0.035
      current.tiltX += (target.tiltX - current.tiltX) * lerp
      current.tiltY += (target.tiltY - current.tiltY) * lerp
      current.eccentricity += (target.eccentricity - current.eccentricity) * lerp
      current.ringCount += (target.ringCount - current.ringCount) * lerp
      current.rayCount += (target.rayCount - current.rayCount) * lerp
      current.spread += (target.spread - current.spread) * lerp
      current.pulseSpeed += (target.pulseSpeed - current.pulseSpeed) * lerp
      current.dualCenter += (target.dualCenter - current.dualCenter) * lerp
      current.lattice += (target.lattice - current.lattice) * lerp
      current.ribbonAmp += (target.ribbonAmp - current.ribbonAmp) * lerp
      current.ribbonFreq += (target.ribbonFreq - current.ribbonFreq) * lerp

      smoothX += (pointerX - smoothX) * 0.02
      smoothY += (pointerY - smoothY) * 0.02

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)

      // 整体浅淡雾化增益：阅读态（ambient）进一步退让，杜绝久看疲劳
      const boost = (isDark ? 0.58 : 0.54) * (ambientRef.current ? 0.68 : 1.0)

      // LAYER 1: 浅淡慢呼吸流体丝绸光带
      drawSilkRibbon(
        time,
        0.26,
        0.16,
        current.ribbonAmp,
        current.ribbonFreq,
        9,
        0.68 * boost,
        false,
      )
      drawSilkRibbon(
        time + 6400,
        0.79,
        -0.15,
        current.ribbonAmp * 0.85,
        current.ribbonFreq * 0.9,
        8,
        0.58 * boost,
        true,
      )

      // LAYER 2: 底部微光行星地平线弧 + 游标分度刻线
      const horizonR = Math.max(width, height) * 1.05
      const hx = width * 0.5 - smoothX * 8
      const hy = height + horizonR * 0.83
      ctx.save()
      ctx.beginPath()
      ctx.arc(hx, hy, horizonR, -Math.PI * 0.72, -Math.PI * 0.28)
      ctx.strokeStyle = `rgba(${primaryRgb}, ${0.15 * boost})`
      ctx.lineWidth = 0.95
      ctx.stroke()

      ctx.beginPath()
      ctx.arc(hx, hy, horizonR - 14, -Math.PI * 0.7, -Math.PI * 0.3)
      ctx.setLineDash([3, 9])
      ctx.strokeStyle = `rgba(${secondaryRgb}, ${0.15 * boost})`
      ctx.lineWidth = 0.8
      ctx.stroke()
      ctx.setLineDash([])

      for (let deg = -32; deg <= 32; deg += 2) {
        const rad = -Math.PI * 0.5 + (deg * Math.PI) / 180
        const major = deg % 10 === 0
        const len = major ? 8.5 : 4
        const r1 = horizonR - 2
        const r2 = horizonR + len
        ctx.beginPath()
        ctx.moveTo(hx + Math.cos(rad) * r1, hy + Math.sin(rad) * r1)
        ctx.lineTo(hx + Math.cos(rad) * r2, hy + Math.sin(rad) * r2)
        ctx.strokeStyle = major
          ? `rgba(${primaryRgb}, ${0.19 * boost})`
          : `rgba(${primaryRgb}, ${0.085 * boost})`
        ctx.lineWidth = major ? 0.9 : 0.7
        ctx.stroke()
      }
      ctx.restore()

      // LAYER 3: 轻雾浑天星轨
      const cx = width * 0.5 + smoothX * 12
      const cy = Math.min(height * 0.45, 410) + smoothY * 8
      const baseR = Math.max(Math.min(width * 0.36, 560), 260) * current.spread

      const leftGlow = ctx.createRadialGradient(
        cx - baseR * 0.78,
        cy - baseR * 0.18,
        10,
        cx - baseR * 0.78,
        cy - baseR * 0.18,
        baseR * 0.75,
      )
      leftGlow.addColorStop(0, `rgba(${primaryRgb}, ${0.08 * boost})`)
      leftGlow.addColorStop(1, `rgba(${primaryRgb}, 0)`)
      ctx.fillStyle = leftGlow
      ctx.fillRect(0, 0, width, height)

      const rightGlow = ctx.createRadialGradient(
        cx + baseR * 0.82,
        cy + baseR * 0.22,
        10,
        cx + baseR * 0.82,
        cy + baseR * 0.22,
        baseR * 0.72,
      )
      rightGlow.addColorStop(0, `rgba(${violetRgb}, ${0.075 * boost})`)
      rightGlow.addColorStop(0.6, `rgba(${secondaryRgb}, ${0.038 * boost})`)
      rightGlow.addColorStop(1, `rgba(${violetRgb}, 0)`)
      ctx.fillStyle = rightGlow
      ctx.fillRect(0, 0, width, height)

      const rays = Math.round(current.rayCount)
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(time * 0.0000065 * current.pulseSpeed + current.tiltY * 0.35)
      for (let r = 0; r < rays; r++) {
        const theta = (r / Math.max(1, rays)) * Math.PI * 2
        ctx.beginPath()
        ctx.moveTo(
          Math.cos(theta) * baseR * 0.36,
          Math.sin(theta) * baseR * 0.36 * current.tiltX,
        )
        ctx.lineTo(
          Math.cos(theta) * baseR * 1.4,
          Math.sin(theta) * baseR * 1.4 * current.tiltX,
        )
        ctx.strokeStyle = `rgba(${primaryRgb}, ${0.052 * boost})`
        ctx.lineWidth = 0.75
        ctx.stroke()
      }
      ctx.restore()

      if (current.lattice > 0.04) {
        const alpha = current.lattice * 0.11 * boost
        ctx.save()
        ctx.translate(cx, cy)
        ctx.rotate(current.tiltY * 0.3)
        const step = Math.max(54, baseR * 0.24)
        ctx.strokeStyle = `rgba(${primaryRgb}, ${alpha})`
        ctx.lineWidth = 0.75
        for (let gx = -5; gx <= 5; gx++) {
          ctx.beginPath()
          ctx.moveTo(gx * step, -step * 3)
          ctx.lineTo(gx * step, step * 3)
          ctx.stroke()
        }
        for (let gy = -3; gy <= 3; gy++) {
          ctx.beginPath()
          ctx.moveTo(-step * 5, gy * step)
          ctx.lineTo(step * 5, gy * step)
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
          const ringAlpha = (i <= current.ringCount + 0.4 ? 0.18 - i * 0.024 : 0.045) * boost
          const rx = baseR * (0.48 + i * 0.22) * current.eccentricity
          const ry = baseR * (0.48 + i * 0.22) * current.tiltX
          const rot = current.tiltY + i * 0.15 * center.sign + time * 0.0000055 * center.sign

          ctx.save()
          ctx.translate(center.x, center.y)
          ctx.rotate(rot)
          ctx.beginPath()
          ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2)
          if (i % 2 === 0) {
            ctx.setLineDash([5, 9])
            ctx.strokeStyle = `rgba(${secondaryRgb}, ${ringAlpha * 1.08})`
          } else {
            ctx.strokeStyle = `rgba(${primaryRgb}, ${ringAlpha})`
          }
          ctx.lineWidth = i === 2 ? 1.05 : 0.85
          ctx.stroke()
          ctx.setLineDash([])

          // 超慢速柔和微光弧（约 92 秒一圈，温润不晃眼）
          const cometHead = (time * 0.000068 * (i % 2 === 0 ? -0.8 : 1.05) + i * 1.9) % (Math.PI * 2)
          ctx.beginPath()
          ctx.ellipse(0, 0, rx, ry, 0, cometHead - 0.42, cometHead)
          ctx.strokeStyle =
            i % 2 === 0
              ? `rgba(${secondaryRgb}, ${0.24 * boost})`
              : `rgba(${primaryRgb}, ${0.26 * boost})`
          ctx.lineWidth = 1.35
          ctx.lineCap = 'round'
          ctx.stroke()
          ctx.restore()
        }
      }

      for (const node of orbitNodes) {
        const a = node.angle + time * node.speed * current.pulseSpeed
        const rx = baseR * (0.48 + node.orbit * 0.22) * current.eccentricity
        const ry = baseR * (0.48 + node.orbit * 0.22) * current.tiltX
        const rot = current.tiltY + node.orbit * 0.15
        const lx = Math.cos(a) * rx
        const ly = Math.sin(a) * ry
        const px = cx + lx * Math.cos(rot) - ly * Math.sin(rot)
        const py = cy + lx * Math.sin(rot) + ly * Math.cos(rot)
        const rgb = pickRgb(node.tone)

        ctx.fillStyle = `rgba(${rgb}, ${0.48 * boost})`
        ctx.beginPath()
        ctx.arc(px, py, node.size, 0, Math.PI * 2)
        ctx.fill()

        if (node.hasComet) {
          ctx.strokeStyle = `rgba(${rgb}, ${0.18 * boost})`
          ctx.lineWidth = 0.9
          ctx.beginPath()
          ctx.arc(px, py, node.size + 4, 0, Math.PI * 2)
          ctx.stroke()
        }
      }

      // LAYER 4: 静谧视差星点与柔焦 Bokeh
      for (let i = 0; i < fieldStars.length; i++) {
        const star = fieldStars[i]
        const pos = starPositions[i]
        const driftX = Math.sin(time * star.driftSpeed + star.driftPhase) * 7 * star.depth
        const driftY = Math.cos(time * star.driftSpeed * 0.85 + star.driftPhase) * 5.5 * star.depth
        pos.x = star.u * width + driftX + smoothX * 15 * star.depth
        pos.y = star.v * height + driftY + smoothY * 10 * star.depth
      }

      const linkDist = Math.min(width, height) * 0.18
      const linkDistSq = linkDist * linkDist
      ctx.lineWidth = 0.65
      for (let i = 0; i < starPositions.length; i++) {
        const a = starPositions[i]
        for (let j = i + 1; j < starPositions.length; j++) {
          const b = starPositions[j]
          if (Math.abs(a.star.depth - b.star.depth) > 0.4) continue
          const dx = a.x - b.x
          const dy = a.y - b.y
          const distSq = dx * dx + dy * dy
          if (distSq < linkDistSq) {
            const d = Math.sqrt(distSq)
            const alpha = (1 - d / linkDist) * 0.095 * boost
            ctx.strokeStyle = `rgba(${primaryRgb}, ${alpha})`
            ctx.beginPath()
            ctx.moveTo(a.x, a.y)
            ctx.lineTo(b.x, b.y)
            ctx.stroke()
          }
        }
      }

      for (const { x, y, star } of starPositions) {
        const rgb = pickRgb(star.tone)
        if (star.bokeh) {
          const r = 16 * star.depth + 7
          const bokehGrad = ctx.createRadialGradient(x, y, 0, x, y, r)
          bokehGrad.addColorStop(0, `rgba(${rgb}, ${0.14 * boost})`)
          bokehGrad.addColorStop(0.55, `rgba(${rgb}, ${0.045 * boost})`)
          bokehGrad.addColorStop(1, `rgba(${rgb}, 0)`)
          ctx.fillStyle = bokehGrad
          ctx.beginPath()
          ctx.arc(x, y, r, 0, Math.PI * 2)
          ctx.fill()
        }

        ctx.fillStyle = `rgba(${rgb}, ${(0.24 + star.depth * 0.3) * boost})`
        ctx.beginPath()
        ctx.arc(x, y, star.radius, 0, Math.PI * 2)
        ctx.fill()
      }

      drawCornerReticles(0.18 * boost)
    }

    let raf = 0
    let lastDraw = 0

    const tick = (now: number) => {
      raf = 0
      if (document.hidden || pausedRef.current || reduced) return
      const minInterval = ambientRef.current ? 66 : 33
      if (lastDraw === 0 || now - lastDraw >= minInterval) {
        lastDraw = now
        drawFrame(now + 4200)
      }
      raf = requestAnimationFrame(tick)
    }

    const syncLoop = () => {
      if (document.hidden || pausedRef.current || reduced) {
        if (raf) {
          cancelAnimationFrame(raf)
          raf = 0
        }
        if (reduced && !document.hidden) drawFrame(4200)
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
      resize()
      if (reduced || pausedRef.current) drawFrame(4200)
    }

    syncLoopRef.current = syncLoop

    const themeObserver = new MutationObserver(() => {
      syncColors()
      if (reduced || pausedRef.current) drawFrame(4200)
    })
    themeObserver.observe(root, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-research-mode'],
    })

    window.addEventListener('resize', onResize)
    window.addEventListener('pointermove', onPointer, { passive: true })
    document.addEventListener('visibilitychange', syncLoop)
    motionMedia?.addEventListener?.('change', onMotionChange)

    if (reduced) {
      drawFrame(4200)
    } else {
      syncLoop()
    }

    return () => {
      syncLoopRef.current = null
      cancelAnimationFrame(raf)
      themeObserver.disconnect()
      window.removeEventListener('resize', onResize)
      window.removeEventListener('pointermove', onPointer)
      document.removeEventListener('visibilitychange', syncLoop)
      motionMedia?.removeEventListener?.('change', onMotionChange)
    }
  }, [])

  useEffect(() => {
    syncLoopRef.current?.()
  }, [paused])

  return (
    <canvas
      ref={canvasRef}
      className={`celestial-canvas${ambient ? ' is-ambient' : ''}`}
      aria-hidden="true"
    />
  )
}
