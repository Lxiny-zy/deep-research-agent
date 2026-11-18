/**
 * CELESTIAL STAGE V2 · 旗舰天球浑仪与色散棱镜引文剧场（IntroPlate 渲染内核）
 *
 * 视觉结构（7 层光学景深）：
 * 1. 体积星云焦散核（Volumetric Nebula Core）
 * 2. 色散棱镜光谱扇束（Prismatic Spectral Caustic Cone：由天球核心向「进入工作台」快门投射三色微光扇面）
 * 3. 三维倾角天球浑仪后半球环（3D Gimbal Armillary Sphere · Back Hemispheres）
 * 4. 120 分度精密游标星盘外圈与夫琅禾费谱线环（λ 430.8 nm · λ 546.1 nm · λ 656.3 nm）
 * 5. 交互式引文星丛网络、核验冲击波与四芒星衍射锚点（4-Point Astronomical Diffraction Spikes）
 * 6. 三维倾角天球浑仪前半球环与巡天流珠（Front Hemispheres & Gliding Pearl Glints，营造真实前后遮挡景深）
 */

/** 宽屏扉页左文右图的断点，与 views/welcome.css 的 min-width: 980px 严格对齐。 */
export const INTRO_WIDE = 980

/**
 * 「进入工作台」胶囊快门几何中心（CSS 像素），引文光路与离场虹膜在此精准汇合：
 * 窄屏居中于 80% 高度；宽屏左对齐于 left: max(5.5vw, 52px)、快门宽 238px（中心 +119px）、高度 78%。
 */
export function introFocus(W: number, H: number): { x: number; y: number } {
  if (W >= INTRO_WIDE) return { x: Math.max(W * 0.055, 52) + 119, y: H * 0.78 }
  return { x: W / 2, y: H * 0.8 }
}

export interface IntroNode {
  /** 归一化坐标（相对插图区域） */
  x: number
  y: number
  /** 出现时刻（毫秒，相对画面出现） */
  delay: number
  verified: boolean
  /** 节点半径（CSS 像素） */
  r: number
}

export interface IntroGraph {
  nodes: IntroNode[]
  /** 引用边：[from, to] 节点下标 */
  edges: [number, number][]
}

/** 确定性生成的引文星丛网络，每次打开扉页构图一致。 */
export function introGraph(count = 38): IntroGraph {
  let seed = 20261112
  const random = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }
  const nodes: IntroNode[] = []
  let guard = 0
  while (nodes.length < count && guard < 4000) {
    guard += 1
    const angle = random() * Math.PI * 2
    const radius = Math.sqrt(random()) * 0.46
    const x = 0.5 + Math.cos(angle) * radius
    const y = 0.5 + Math.sin(angle) * radius * 0.92
    if (nodes.some((n) => Math.hypot(n.x - x, n.y - y) < 0.078)) continue
    const centrality = Math.max(0, 1 - radius * 2.08)
    nodes.push({
      x,
      y,
      delay: 140 + (1 - centrality) * 1260 + random() * 420,
      verified: random() < 0.38 + centrality * 0.5,
      r: 2.0 + centrality * 2.75 + random() * 0.75,
    })
  }
  const edges: [number, number][] = []
  nodes.forEach((a, i) => {
    const near = nodes
      .map((b, j) => ({ j, d: Math.hypot(a.x - b.x, a.y - b.y) }))
      .filter(({ j }) => j !== i)
      .sort((p, q) => p.d - q.d)
      .slice(0, 2 + Math.floor(random() * 2))
    for (const { j, d } of near) {
      if (d > 0.25) continue
      if (edges.some(([p, q]) => (p === i && q === j) || (p === j && q === i))) continue
      edges.push([i, j])
    }
  })
  return { nodes, edges }
}

export interface IntroFrame {
  width: number
  height: number
  elapsed: number
  /** 指针悬停「进入工作台」胶囊快门的程度 0..1：色散光锥与汇聚线加深 */
  energy: number
  /** 离场收拢进度 0..1 */
  gather: number
  dark: boolean
  graph: IntroGraph
  /** 指针位置（CSS 像素）；不在画面上时为 null */
  pointer?: { x: number; y: number } | null
  /** 运行中被核验的节点：下标 → 填实的时刻（与 elapsed 同一时钟） */
  promoted?: ReadonlyMap<number, number>
  /** 正沿引用边行进的核验脉冲 */
  pulses?: readonly IntroPulse[]
}

export interface IntroPulse {
  from: number
  to: number
  /** 出发时刻（与 elapsed 同一时钟） */
  start: number
}

/** 核验脉冲走完一条引用边的时长（毫秒） */
export const PULSE_MS = 820
/** 指针对节点起作用的半径（CSS 像素） */
export const POINTER_REACH = 168

type RGB = [number, number, number]

const rgba = ([r, g, b]: RGB, a: number) =>
  `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`
const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3)

/** 与 tokens.css V2 的凝脂画廊 / 苍穹黑曜石色彩严格同源。 */
function palette(dark: boolean): { ink: RGB; primary: RGB; mark: RGB; brass: RGB } {
  return dark
    ? {
        ink: [243, 246, 252],
        primary: [122, 162, 255],
        mark: [255, 112, 98],
        brass: [229, 185, 110],
      }
    : {
        ink: [11, 15, 25],
        primary: [29, 59, 139],
        mark: [200, 40, 41],
        brass: [154, 107, 22],
      }
}

/** 插图舞台尺度：宽屏扩展至右半幅主装置尺寸（0.46W × 0.76H），窄屏退为背景天球底纹。 */
function plate(W: number, H: number) {
  if (W >= INTRO_WIDE) {
    const size = Math.min(W * 0.46, H * 0.76)
    return { cx: W * 0.72, cy: H * 0.48, size, faint: 1 }
  }
  const size = Math.min(W * 0.92, H * 0.54)
  return { cx: W * 0.5, cy: H * 0.39, size, faint: 0.28 }
}

/** 节点在画面上的静止位置；供指针命中与绘制共用。 */
export function introLayout(W: number, H: number, graph: IntroGraph) {
  const { cx, cy, size, faint } = plate(W, H)
  return {
    cx,
    cy,
    size,
    faint,
    points: graph.nodes.map((n) => ({ x: cx + (n.x - 0.5) * size, y: cy + (n.y - 0.5) * size })),
  }
}

const FRAUNHOFER: readonly { ratio: number; label: string; tone: 'primary' | 'brass' | 'mark' }[] = [
  { ratio: 0.185, label: 'λ 430.8 nm', tone: 'primary' },
  { ratio: 0.335, label: 'λ 546.1 nm', tone: 'brass' },
  { ratio: 0.485, label: 'λ 656.3 nm', tone: 'mark' },
]

interface GimbalRing {
  radiusRatio: number
  squash: number
  baseTilt: number
  spinSpeed: number
  beadSpeed: number
  beadPhase: number
  tone: 'primary' | 'brass' | 'mark'
  dashed?: boolean
}

const GIMBAL_RINGS: readonly GimbalRing[] = [
  {
    radiusRatio: 0.5,
    squash: 0.36,
    baseTilt: -0.42, // ~ -24°
    spinSpeed: 0.009,
    beadSpeed: 0.22,
    beadPhase: 0.6,
    tone: 'primary',
  },
  {
    radiusRatio: 0.43,
    squash: 0.44,
    baseTilt: 0.56, // ~ +32°
    spinSpeed: -0.012,
    beadSpeed: -0.28,
    beadPhase: 2.4,
    tone: 'brass',
    dashed: true,
  },
  {
    radiusRatio: 0.36,
    squash: 0.31,
    baseTilt: -1.08, // ~ -62°
    spinSpeed: 0.014,
    beadSpeed: 0.34,
    beadPhase: 4.1,
    tone: 'mark',
  },
]

function drawGimbalHemisphere(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  drift: number,
  alpha: number,
  dark: boolean,
  colors: { ink: RGB; primary: RGB; mark: RGB; brass: RGB },
  front: boolean,
) {
  if (typeof ctx.ellipse !== 'function' || !ctx.save || !ctx.restore) return
  for (const ring of GIMBAL_RINGS) {
    const rx = size * ring.radiusRatio
    const ry = rx * ring.squash
    const tilt = ring.baseTilt + drift * ring.spinSpeed
    const color = colors[ring.tone]
    const baseAlpha = dark ? 0.32 : 0.24
    const strokeAlpha = baseAlpha * (front ? 1 : 0.42) * alpha

    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(tilt)
    if (ring.dashed && ctx.setLineDash) {
      ctx.setLineDash(front ? [5, 6] : [3, 8])
    }
    ctx.lineWidth = front ? 1.15 : 0.75
    ctx.strokeStyle = rgba(color, strokeAlpha)
    ctx.beginPath()
    ctx.ellipse(0, 0, rx, ry, 0, front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2)
    ctx.stroke()
    if (ring.dashed && ctx.setLineDash) {
      ctx.setLineDash([])
    }

    // 巡天流珠：当前位于对应半球时绘制高光星珠
    const beadAngle = (ring.beadPhase + drift * ring.beadSpeed) % (Math.PI * 2)
    const normalized = beadAngle < 0 ? beadAngle + Math.PI * 2 : beadAngle
    const isInFront = normalized <= Math.PI
    if (isInFront === front) {
      const bx = Math.cos(normalized) * rx
      const by = Math.sin(normalized) * ry
      ctx.fillStyle = rgba(color, (front ? 0.92 : 0.45) * alpha)
      ctx.beginPath()
      ctx.arc(bx, by, front ? 2.4 : 1.6, 0, Math.PI * 2)
      ctx.fill()

      if (front) {
        ctx.strokeStyle = rgba(color, 0.28 * alpha)
        ctx.lineWidth = 0.9
        ctx.beginPath()
        ctx.arc(bx, by, 5.6, 0, Math.PI * 2)
        ctx.stroke()
      }
    }
    ctx.restore()
  }
}

function drawDiffractionSpikes(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  armLength: number,
  color: RGB,
  alpha: number,
) {
  if (alpha <= 0.02) return
  ctx.save?.()
  ctx.lineWidth = 0.85
  if (typeof ctx.createLinearGradient === 'function') {
    const hGrad = ctx.createLinearGradient(x - armLength, y, x + armLength, y)
    hGrad.addColorStop(0, rgba(color, 0))
    hGrad.addColorStop(0.5, rgba(color, alpha))
    hGrad.addColorStop(1, rgba(color, 0))
    ctx.strokeStyle = hGrad
    ctx.beginPath()
    ctx.moveTo(x - armLength, y)
    ctx.lineTo(x + armLength, y)
    ctx.stroke()

    const vGrad = ctx.createLinearGradient(x, y - armLength, x, y + armLength)
    vGrad.addColorStop(0, rgba(color, 0))
    vGrad.addColorStop(0.5, rgba(color, alpha))
    vGrad.addColorStop(1, rgba(color, 0))
    ctx.strokeStyle = vGrad
    ctx.beginPath()
    ctx.moveTo(x, y - armLength)
    ctx.lineTo(x, y + armLength)
    ctx.stroke()
  } else {
    ctx.strokeStyle = rgba(color, alpha * 0.6)
    ctx.beginPath()
    ctx.moveTo(x - armLength, y)
    ctx.lineTo(x + armLength, y)
    ctx.moveTo(x, y - armLength)
    ctx.lineTo(x, y + armLength)
    ctx.stroke()
  }
  ctx.restore?.()
}

export function drawIntro(ctx: CanvasRenderingContext2D, f: IntroFrame) {
  const { width: W, height: H, dark, energy, gather, graph } = f
  ctx.clearRect(0, 0, W, H)
  if (W <= 0 || H <= 0) return

  const colors = palette(dark)
  const { ink, primary, mark, brass } = colors
  const { cx, cy, size, faint, points } = introLayout(W, H, graph)
  const keep = 1 - gather
  const focus = introFocus(W, H)
  const fx = focus.x
  const fy = focus.y - 22
  const pointer = gather > 0 ? null : (f.pointer ?? null)
  const promoted = f.promoted
  const lit = graph.nodes.map((n) => ease((f.elapsed - n.delay) / 680))
  const drift = Math.min(f.elapsed, 3.6e6) / 1000

  const near = points.map((p) =>
    pointer ? Math.max(0, 1 - Math.hypot(p.x - pointer.x, p.y - pointer.y) / POINTER_REACH) : 0,
  )
  let reading = -1
  near.forEach((value, i) => {
    if (lit[i] >= 1 && value > 0.42 && (reading < 0 || value > near[reading])) reading = i
  })

  // 指针轻微三维视差摆动
  const parallaxX = pointer ? ((pointer.x - cx) / Math.max(1, W)) * 12 * keep : 0
  const parallaxY = pointer ? ((pointer.y - cy) / Math.max(1, H)) * 10 * keep : 0
  const ocx = cx + parallaxX * 0.45
  const ocy = cy + parallaxY * 0.45

  const pos = points.map((p, i) => {
    const lean = near[i] * near[i] * 7.5
    const angle = pointer ? Math.atan2(pointer.y - p.y, pointer.x - p.x) : 0
    const x =
      p.x + parallaxX * 0.65 + Math.sin(drift * 0.46 + i * 1.7) * 1.35 + Math.cos(angle) * lean
    const y =
      p.y + parallaxY * 0.65 + Math.cos(drift * 0.38 + i * 2.3) * 1.35 + Math.sin(angle) * lean
    return { x: x + (fx - x) * gather, y: y + (fy - y) * gather }
  })

  const solid = graph.nodes.map((n, i) => {
    if (n.verified) return 1
    const at = promoted?.get(i)
    return at == null ? 0 : ease((f.elapsed - at) / 520)
  })

  const plateAlpha = ease((f.elapsed - 60) / 1150) * keep * (faint === 1 ? 1 : 0.38)

  // 1. 体积星云焦散光核 + 色散棱镜光谱扇束（Prismatic Spectral Caustic Cone）
  if (plateAlpha > 0.01) {
    if (typeof ctx.createRadialGradient === 'function') {
      const haloR = size * (0.74 + energy * 0.06)
      const glow = ctx.createRadialGradient(ocx, ocy, size * 0.02, ocx, ocy, haloR)
      glow.addColorStop(0, rgba(primary, (dark ? 0.2 : 0.115) * (1 + energy * 0.35) * plateAlpha))
      glow.addColorStop(0.42, rgba(brass, (dark ? 0.075 : 0.045) * plateAlpha))
      glow.addColorStop(0.72, rgba(mark, (dark ? 0.045 : 0.025) * plateAlpha))
      glow.addColorStop(1, rgba(primary, 0))
      ctx.fillStyle = glow
      ctx.beginPath()
      ctx.arc(ocx, ocy, haloR, 0, Math.PI * 2)
      ctx.fill()
    }

    // 宽屏专属：从天球核心投向快门中心的色散三棱镜光扇
    if (
      faint === 1 &&
      typeof ctx.createLinearGradient === 'function' &&
      typeof ctx.save === 'function' &&
      typeof ctx.restore === 'function'
    ) {
      const coneFade = ease((f.elapsed - 900) / 1300) * plateAlpha
      if (coneFade > 0.01) {
        const bands: readonly { color: RGB; spreadA: number; spreadB: number; boost: number }[] = [
          { color: primary, spreadA: -0.13, spreadB: 0.02, boost: 1.0 },
          { color: brass, spreadA: -0.04, spreadB: 0.07, boost: 0.85 },
          { color: mark, spreadA: 0.03, spreadB: 0.14, boost: 0.92 },
        ]
        const baseAngle = Math.atan2(fy - ocy, fx - ocx)
        const perpX = -Math.sin(baseAngle)
        const perpY = Math.cos(baseAngle)
        const originSpread = size * 0.22

        for (const band of bands) {
          const beamAlpha = ((dark ? 0.055 : 0.036) + energy * (dark ? 0.095 : 0.068)) * band.boost * coneFade
          const grad = ctx.createLinearGradient(ocx, ocy, fx, fy)
          grad.addColorStop(0, rgba(band.color, beamAlpha * 0.85))
          grad.addColorStop(0.55, rgba(band.color, beamAlpha))
          grad.addColorStop(1, rgba(band.color, beamAlpha * 0.15))
          ctx.fillStyle = grad
          ctx.beginPath()
          ctx.moveTo(ocx + perpX * originSpread * band.spreadA * 3.2, ocy + perpY * originSpread * band.spreadA * 3.2)
          ctx.lineTo(ocx + perpX * originSpread * band.spreadB * 3.2, ocy + perpY * originSpread * band.spreadB * 3.2)
          ctx.lineTo(fx + 54, fy)
          ctx.lineTo(fx - 54, fy)
          ctx.closePath()
          ctx.fill()
        }
      }
    }

    // 2. 三维倾角天球浑仪 —— 后半球环（营造真实空间遮挡景深）
    drawGimbalHemisphere(ctx, ocx, ocy, size, drift, plateAlpha, dark, colors, false)

    // 3. 120 分度精密游标星盘外圈与夫琅禾费特征波长环
    ctx.lineWidth = 1.05
    ctx.strokeStyle = rgba(primary, (dark ? 0.34 : 0.24) * plateAlpha)
    ctx.beginPath()
    ctx.arc(ocx, ocy, size * 0.555, 0, Math.PI * 2)
    ctx.stroke()

    ctx.lineWidth = 0.75
    ctx.strokeStyle = rgba(brass, (dark ? 0.26 : 0.2) * plateAlpha)
    ctx.beginPath()
    ctx.arc(ocx, ocy, size * 0.522, 0, Math.PI * 2)
    ctx.stroke()

    // 120 分度游标刻线（每 3° 一格；每 15° 中刻线；每 30° 香槟金主刻线）
    for (let k = 0; k < 120; k += 1) {
      const a = (k / 120) * Math.PI * 2
      const major = k % 10 === 0
      const medium = k % 5 === 0
      const inner = size * (major ? 0.522 : medium ? 0.535 : 0.544)
      const outer = size * 0.555
      ctx.lineWidth = major ? 1.15 : medium ? 0.8 : 0.55
      ctx.strokeStyle = major
        ? rgba(brass, (dark ? 0.58 : 0.46) * plateAlpha)
        : medium
          ? rgba(primary, (dark ? 0.32 : 0.24) * plateAlpha)
          : rgba(ink, (dark ? 0.16 : 0.11) * plateAlpha)
      ctx.beginPath()
      ctx.moveTo(ocx + Math.cos(a) * inner, ocy + Math.sin(a) * inner)
      ctx.lineTo(ocx + Math.cos(a) * outer, ocy + Math.sin(a) * outer)
      ctx.stroke()
    }

    // 三道夫琅禾费谱线环（λ 430.8 nm · λ 546.1 nm · λ 656.3 nm）
    for (const ring of FRAUNHOFER) {
      const toneColor = colors[ring.tone]
      ctx.lineWidth = 0.75
      ctx.strokeStyle = rgba(toneColor, (dark ? 0.19 : 0.135) * plateAlpha)
      ctx.beginPath()
      ctx.arc(ocx, ocy, size * ring.ratio, 0, Math.PI * 2)
      ctx.stroke()
    }

    // 十字天球子午准直丝 + 核心对位菱标
    const arm = size * 0.582
    const gap = size * 0.036
    ctx.lineWidth = 0.65
    ctx.strokeStyle = rgba(ink, (dark ? 0.13 : 0.09) * plateAlpha)
    ctx.beginPath()
    ctx.moveTo(ocx - arm, ocy)
    ctx.lineTo(ocx - gap, ocy)
    ctx.moveTo(ocx + gap, ocy)
    ctx.lineTo(ocx + arm, ocy)
    ctx.moveTo(ocx, ocy - arm)
    ctx.lineTo(ocx, ocy - gap)
    ctx.moveTo(ocx, ocy + gap)
    ctx.lineTo(ocx, ocy + arm)
    ctx.stroke()

    const d = 4.2
    ctx.strokeStyle = rgba(brass, (dark ? 0.55 : 0.44) * plateAlpha)
    ctx.lineWidth = 0.9
    ctx.beginPath()
    ctx.moveTo(ocx, ocy - d)
    ctx.lineTo(ocx + d, ocy)
    ctx.lineTo(ocx, ocy + d)
    ctx.lineTo(ocx - d, ocy)
    ctx.closePath()
    ctx.stroke()

    // 宽屏天文学与光谱铜版刻字（0° / 90° / 180° / 270° + 特征波长）
    if (faint === 1 && typeof ctx.fillText === 'function') {
      ctx.font = 'italic 10.5px "Source Serif 4 Variable", Georgia, serif'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'bottom'
      for (const ring of FRAUNHOFER) {
        ctx.fillStyle = rgba(colors[ring.tone], (dark ? 0.76 : 0.66) * plateAlpha)
        ctx.fillText(ring.label, ocx + 7, ocy - size * ring.ratio - 3)
      }

      ctx.fillStyle = rgba(brass, (dark ? 0.64 : 0.52) * plateAlpha)
      ctx.textAlign = 'center'
      ctx.textBaseline = 'bottom'
      ctx.fillText('0°', ocx, ocy - arm - 4)
      ctx.textBaseline = 'top'
      ctx.fillText('180°', ocx, ocy + arm + 4)
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'left'
      ctx.fillText('90°', ocx + arm + 5, ocy)
      ctx.textAlign = 'right'
      ctx.fillText('270°', ocx - arm - 5, ocy)
    }
  }

  // 4. 引用边：未核验为清透星丝，两端已核验为蓝宝石准直光路，聚焦时点亮朱砂
  for (const [i, j] of graph.edges) {
    const t = Math.min(lit[i], lit[j])
    if (t <= 0) continue
    const both = Math.min(solid[i], solid[j])
    const touched = reading === i || reading === j ? 1 : 0
    const hover = Math.max(near[i], near[j]) * 0.5
    ctx.lineWidth = 0.85 + touched * 0.65
    const inkAlpha = (dark ? 0.16 : 0.115) * (1 + hover * 1.8 + touched * 2)
    const verifiedAlpha = (dark ? 0.48 : 0.36) * both * (1 + hover + touched * 0.9)
    const edgeColor = touched ? mark : primary
    ctx.strokeStyle =
      both > 0.5
        ? rgba(edgeColor, verifiedAlpha * t * keep * faint)
        : rgba(ink, inkAlpha * t * keep * faint)
    ctx.beginPath()
    ctx.moveTo(pos[i].x, pos[i].y)
    ctx.lineTo(pos[i].x + (pos[j].x - pos[i].x) * t, pos[i].y + (pos[j].y - pos[i].y) * t)
    ctx.stroke()
  }

  // 5. 准直汇聚束：所有已核验节点引出贝塞尔星流收束至「进入工作台」快门中心
  if (faint === 1) {
    const converge = ease((f.elapsed - 1600) / 1200)
    if (converge > 0) {
      ctx.lineWidth = 0.7 + energy * 0.35
      graph.nodes.forEach((n, i) => {
        if (solid[i] <= 0 || lit[i] < 1) return
        const isAnchor = n.r > 3.5
        const rayColor = energy > 0.38 || isAnchor ? mark : primary
        const a = (dark ? 0.13 : 0.09) + energy * (dark ? 0.28 : 0.2) + near[i] * 0.14
        ctx.strokeStyle = rgba(rayColor, a * converge * keep * solid[i])
        const { x, y } = pos[i]
        const ex = fx + (x - ocx) * 0.05
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.bezierCurveTo(x, y + (fy - y) * 0.54, ex, fy - (fy - y) * 0.26, ex, fy)
        ctx.stroke()
      })
    }
  }

  // 6. 核验光子脉冲
  for (const pulse of f.pulses ?? []) {
    const t = (f.elapsed - pulse.start) / PULSE_MS
    if (t <= 0 || t >= 1) continue
    const a = pos[pulse.from]
    const b = pos[pulse.to]
    const head = ease(t)
    const tail = Math.max(0, head - 0.3)
    const hx = a.x + (b.x - a.x) * head
    const hy = a.y + (b.y - a.y) * head
    ctx.lineWidth = 1.85
    ctx.lineCap = 'round'
    ctx.strokeStyle = rgba(mark, 0.94 * keep * faint)
    ctx.beginPath()
    ctx.moveTo(a.x + (b.x - a.x) * tail, a.y + (b.y - a.y) * tail)
    ctx.lineTo(hx, hy)
    ctx.stroke()
    ctx.lineCap = 'butt'

    ctx.fillStyle = rgba(brass, 0.98 * keep * faint)
    ctx.beginPath()
    ctx.arc(hx, hy, 2.5, 0, Math.PI * 2)
    ctx.fill()
  }

  // 7. 文献星点、四芒星衍射锚点与双环核验冲击波
  graph.nodes.forEach((n, i) => {
    const t = lit[i]
    if (t <= 0) return
    const { x, y } = pos[i]
    const r = n.r * (0.62 + 0.38 * t) * (1 - gather * 0.5) * (1 + near[i] * 0.34)
    const isAnchor = n.r > 3.5

    // 已核验节点的柔和体积星晕
    if (solid[i] > 0.4 && gather < 0.5 && typeof ctx.createRadialGradient === 'function') {
      const coreColor = isAnchor ? mark : primary
      const glowR = r * (isAnchor ? 4.4 : 3.1)
      const nodeGlow = ctx.createRadialGradient(x, y, r * 0.4, x, y, glowR)
      nodeGlow.addColorStop(0, rgba(coreColor, (dark ? 0.32 : 0.2) * t * keep * faint * solid[i]))
      nodeGlow.addColorStop(1, rgba(coreColor, 0))
      ctx.fillStyle = nodeGlow
      ctx.beginPath()
      ctx.arc(x, y, glowR, 0, Math.PI * 2)
      ctx.fill()
    }

    // 核心高权重锚点星：四芒天体衍射星芒 + 双同心光环
    if (isAnchor && solid[i] > 0.6 && gather < 0.4) {
      drawDiffractionSpikes(
        ctx,
        x,
        y,
        r * 4.2 + near[i] * 5,
        brass,
        (dark ? 0.62 : 0.48) * t * keep * faint * solid[i],
      )
      ctx.lineWidth = 0.9
      ctx.strokeStyle = rgba(brass, (dark ? 0.6 : 0.46) * t * keep * faint * solid[i])
      ctx.beginPath()
      ctx.arc(x, y, r + 2.6, 0, Math.PI * 2)
      ctx.stroke()

      ctx.lineWidth = 0.65
      ctx.strokeStyle = rgba(primary, (dark ? 0.34 : 0.24) * t * keep * faint * solid[i])
      ctx.beginPath()
      ctx.arc(x, y, r + 5.2, 0, Math.PI * 2)
      ctx.stroke()
    }

    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    if (solid[i] > 0) {
      const coreColor = isAnchor ? mark : primary
      ctx.fillStyle = rgba(coreColor, (dark ? 0.96 : 0.9) * t * faint * solid[i])
      ctx.fill()
    }
    if (solid[i] < 1) {
      ctx.lineWidth = 1.15
      ctx.strokeStyle = rgba(
        near[i] > 0.22 ? brass : ink,
        (dark ? 0.54 : 0.42) * t * faint * (1 - solid[i]) * (1 + near[i] * 0.9),
      )
      ctx.stroke()

      // 指针靠近待核空心星点时浮现四向准直耳标，提示可点按核验
      if (near[i] > 0.3 && faint === 1) {
        const tick = r + 3.2
        ctx.lineWidth = 0.85
        ctx.strokeStyle = rgba(brass, 0.65 * near[i] * keep)
        ctx.beginPath()
        ctx.moveTo(x - tick - 2, y)
        ctx.lineTo(x - tick, y)
        ctx.moveTo(x + tick, y)
        ctx.lineTo(x + tick + 2, y)
        ctx.moveTo(x, y - tick - 2)
        ctx.lineTo(x, y - tick)
        ctx.moveTo(x, y + tick)
        ctx.lineTo(x, y + tick + 2)
        ctx.stroke()
      }
    }

    // 点按/自动核验到站时的双环干涉冲击波
    const at = promoted?.get(i)
    if (at != null) {
      const ripple = (f.elapsed - at) / 960
      if (ripple > 0 && ripple < 1) {
        ctx.lineWidth = 1.2
        ctx.strokeStyle = rgba(primary, 0.64 * (1 - ripple) * keep * faint)
        ctx.beginPath()
        ctx.arc(x, y, r + ease(ripple) * 22, 0, Math.PI * 2)
        ctx.stroke()

        ctx.lineWidth = 0.85
        ctx.strokeStyle = rgba(mark, 0.48 * (1 - ripple) * keep * faint)
        ctx.beginPath()
        ctx.arc(x, y, r + ease(ripple) * 12, 0, Math.PI * 2)
        ctx.stroke()
      }
    }

    if (reading === i) {
      ctx.lineWidth = 1.05
      ctx.strokeStyle = rgba(solid[i] > 0.5 ? mark : primary, 0.8 * keep * faint)
      ctx.beginPath()
      ctx.arc(x, y, r + 6.2, 0, Math.PI * 2)
      ctx.stroke()
    }
  })

  // 8. 三维倾角天球浑仪 —— 前半球环与高光流珠（跨越星丛前方，完成立体闭环）
  if (plateAlpha > 0.01) {
    drawGimbalHemisphere(ctx, ocx, ocy, size, drift, plateAlpha, dark, colors, true)
  }
}

/** 下一条可被核验的线索：与某个已核验节点相邻的待核节点；`prefer` 给定时只看它。 */
export function nextPromotion(
  graph: IntroGraph,
  promoted: ReadonlyMap<number, number>,
  busy: ReadonlySet<number>,
  prefer = -1,
): { from: number; to: number } | null {
  const isSolid = (i: number) => graph.nodes[i].verified || promoted.has(i)
  const sourceOf = (to: number) => {
    for (const [p, q] of graph.edges) {
      if (p === to && isSolid(q)) return q
      if (q === to && isSolid(p)) return p
    }
    return -1
  }
  const order = prefer >= 0 ? [prefer] : graph.nodes.map((_, i) => i)
  for (const to of order) {
    if (isSolid(to) || busy.has(to)) continue
    const from = sourceOf(to)
    if (from >= 0) return { from, to }
  }
  return null
}

/** 已核验节点数（含运行中被核验的）。 */
export function verifiedCount(graph: IntroGraph, promoted: ReadonlyMap<number, number>) {
  return graph.nodes.filter((n, i) => n.verified || promoted.has(i)).length
}
