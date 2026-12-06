/**
 * ATELIER MONOLITH · 典藏三维天球对勘星盘渲染内核（IntroPlate Engine）
 *
 * 视觉原则：极致克制、真三维球面透视与高精密光学仪器质感。
 * - 零穿字杂线、零廉价三色光锥；所有几何收敛于右侧独立光学景深场。
 * - 真三维 (x, y, z) 球面投影：倾角大圆轨道分前后半球绘制并带景深衰减；
 *   引文节点按深度排序、以柔和测地弧相连；指针移动带弹簧阻尼视差与精密准直对焦框。
 */

/** 宽屏双栏门户断点，与 views/welcome.css 的 min-width: 980px 对齐。 */
export const INTRO_WIDE = 980

/** 「进入工作台」主按钮参考焦点（CSS 像素），供未传入实时坐标时回退与离场收束使用。 */
export function introFocus(W: number, H: number): { x: number; y: number } {
  if (W >= INTRO_WIDE) return { x: Math.max(W * 0.06, 56) + 102, y: H * 0.62 }
  return { x: W / 2, y: H * 0.68 }
}

export interface IntroNode {
  /** 归一化球内三维坐标（半径约 0.42..0.92） */
  x: number
  y: number
  z: number
  /** 出现时刻（毫秒，相对画面出现） */
  delay: number
  verified: boolean
  /** 节点基准半径（CSS 像素） */
  r: number
}

export interface IntroGraph {
  nodes: IntroNode[]
  /** 引用边：[from, to] 节点下标 */
  edges: [number, number][]
}

/** 确定性生成的三维斐波那契球面引文星丛：任意旋转视角下均保持均衡构图。 */
export function introGraph(count = 34): IntroGraph {
  let seed = 20261204
  const random = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }

  const goldenAngle = Math.PI * (3 - Math.sqrt(5))
  const nodes: IntroNode[] = []
  for (let i = 0; i < count; i += 1) {
    const t = (i + 0.5) / count
    const y0 = 1 - 2 * t
    const ringR = Math.sqrt(Math.max(0, 1 - y0 * y0))
    const theta = goldenAngle * i + (random() - 0.5) * 0.34
    // 外壳与内壳错落分布，形成真实球体体积感
    const shell = i % 5 === 0 ? 0.52 + random() * 0.16 : 0.74 + random() * 0.19
    const x = Math.cos(theta) * ringR * shell
    const y = y0 * shell * 0.94
    const z = Math.sin(theta) * ringR * shell
    const centrality = 1 - Math.min(1, Math.hypot(x, y, z))
    nodes.push({
      x,
      y,
      z,
      delay: 120 + i * 28 + random() * 140,
      verified: random() < 0.46 + centrality * 0.36,
      r: 2.1 + centrality * 2.1 + random() * 0.75,
    })
  }

  // 确保至少保留若干已核验与待核节点，形成平衡张力
  if (nodes.length >= 6) {
    nodes[0].verified = true
    nodes[0].r = 3.8
    nodes[3].verified = true
    nodes[3].r = 3.6
  }

  const edges: [number, number][] = []
  nodes.forEach((a, i) => {
    const near = nodes
      .map((b, j) => ({ j, d: Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) }))
      .filter(({ j }) => j !== i)
      .sort((p, q) => p.d - q.d)
      .slice(0, 2 + (i % 3 === 0 ? 1 : 0))
    for (const { j, d } of near) {
      if (d > 0.72) continue
      if (edges.some(([p, q]) => (p === i && q === j) || (p === j && q === i))) continue
      edges.push([i, j])
    }
  })
  return { nodes, edges }
}

export interface IntroPulse {
  from: number
  to: number
  /** 出发时刻（与 elapsed 同一时钟） */
  start: number
}

export interface IntroFrame {
  width: number
  height: number
  elapsed: number
  /** 指针悬停「进入工作台」的聚焦程度 0..1 */
  energy: number
  /** 离场收拢进度 0..1（仅访客登录遮罩使用） */
  gather: number
  dark: boolean
  graph: IntroGraph
  /** 指针位置（CSS 像素）；不在画面上时为 null */
  pointer?: { x: number; y: number } | null
  /** 平滑阻尼后的三维视差偏转角（弧度） */
  tiltX?: number
  tiltY?: number
  /** 用户直接拖拽旋转的球面偏转角（弧度） */
  spinY?: number
  spinX?: number
  /** 三栏方法论平滑构型权重：[01 全域寻源, 02 逐字对勘, 03 同源成稿] */
  pillarWeights?: readonly [number, number, number]
  /** 实时快门按钮中心坐标（优先于 introFocus 回退值） */
  focus?: { x: number; y: number } | null
  /** 运行中被核验的节点：下标 → 填实完成时刻（与 elapsed 同一时钟） */
  promoted?: ReadonlyMap<number, number>
  /** 正沿测地弧行进的核验光子脉冲 */
  pulses?: readonly IntroPulse[]
}

/** 核验脉冲沿测地弧走完一条边的时长（毫秒） */
export const PULSE_MS = 860
/** 指针对节点产生光学准直响应的半径（CSS 像素） */
export const POINTER_REACH = 148

type RGB = [number, number, number]

const rgba = ([r, g, b]: RGB, a: number) =>
  `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`
const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3)

interface Palette {
  ink: RGB
  primary: RGB
  mark: RGB
  brass: RGB
  surface: RGB
}

const LIGHT_PALETTE: Palette = {
  ink: [17, 21, 31],
  primary: [30, 58, 110],
  mark: [166, 43, 34],
  brass: [127, 88, 23],
  surface: [247, 246, 242],
}

const DARK_PALETTE: Palette = {
  ink: [236, 240, 248],
  primary: [148, 182, 255],
  mark: [228, 128, 110],
  brass: [217, 178, 112],
  surface: [10, 12, 16],
}

let cachedThemeKey = ''
let cachedPalette: Palette | null = null

function parseRgbTriplet(raw: string, fallback: RGB): RGB {
  const parts = raw
    .trim()
    .split(',')
    .map((part) => Number.parseInt(part.trim(), 10))
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n) && n >= 0 && n <= 255)) {
    return [parts[0], parts[1], parts[2]]
  }
  return fallback
}

/** 从 tokens.css 的 --orbit-* 令牌解析当前色温色板（宣石 / 暖羊皮 / 黑曜），无 DOM 样式时优雅回退。 */
function palette(dark: boolean): Palette {
  const fallback = dark ? DARK_PALETTE : LIGHT_PALETTE
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
    return fallback
  }
  const root = document.documentElement
  const rootTheme = root.dataset.theme || (dark ? 'dark' : 'light')
  if ((rootTheme === 'dark') !== dark) {
    return fallback
  }
  const key = `${rootTheme}:${dark ? '1' : '0'}`
  if (cachedThemeKey === key && cachedPalette) {
    return cachedPalette
  }
  const style = getComputedStyle(root)
  const inkRaw = style.getPropertyValue('--orbit-ink')
  if (!inkRaw.trim()) {
    return fallback
  }
  const resolved: Palette = {
    ink: parseRgbTriplet(inkRaw, fallback.ink),
    primary: parseRgbTriplet(style.getPropertyValue('--orbit-primary'), fallback.primary),
    mark: parseRgbTriplet(style.getPropertyValue('--orbit-accent'), fallback.mark),
    brass: parseRgbTriplet(style.getPropertyValue('--orbit-secondary'), fallback.brass),
    surface: parseRgbTriplet(style.getPropertyValue('--orbit-surface'), fallback.surface),
  }
  cachedThemeKey = key
  cachedPalette = resolved
  return resolved
}

/** 光学主舞台位置：宽屏安放于右半幅中上黄金区域，给左栏文字与右下铜版图注留足呼吸空间。 */
function plate(W: number, H: number) {
  if (W >= INTRO_WIDE) {
    const heightScale = H <= 760 ? 0.59 : 0.635
    const size = Math.min(W * 0.375, H * heightScale, 512)
    const cy = H <= 760 ? H * 0.445 : H * 0.455
    return { cx: W * 0.738, cy, size, faint: 1 }
  }
  const size = Math.min(W * 0.84, H * 0.46, 400)
  return { cx: W * 0.5, cy: H * 0.33, size, faint: 0.28 }
}

interface ProjectedPoint {
  x: number
  y: number
  z: number
  scale: number
}

function project3D(
  x: number,
  y: number,
  z: number,
  rotY: number,
  rotX: number,
  cx: number,
  cy: number,
  radius: number,
): ProjectedPoint {
  const cosY = Math.cos(rotY)
  const sinY = Math.sin(rotY)
  const x1 = x * cosY + z * sinY
  const z1 = -x * sinY + z * cosY

  const cosX = Math.cos(rotX)
  const sinX = Math.sin(rotX)
  const y2 = y * cosX - z1 * sinX
  const z2 = y * sinX + z1 * cosX

  const persp = 3.4 / (3.4 - z2)
  return {
    x: cx + x1 * radius * persp,
    y: cy + y2 * radius * persp,
    z: z2,
    scale: persp,
  }
}

/** 判断屏幕点是否位于三维天球星盘可拖拽交互区域内。 */
export function hitTestSphere(W: number, H: number, x: number, y: number): boolean {
  const { cx, cy, size, faint } = plate(W, H)
  if (faint < 0.5) return false
  return Math.hypot(x - cx, y - cy) <= size * 0.56
}

function rotationAngles(
  elapsed: number,
  tiltX = 0,
  tiltY = 0,
  energy = 0,
  spinY = 0,
  spinX = 0,
  searchBoost = 0,
) {
  const sec = Math.min(elapsed, 3.6e6) / 1000
  return {
    rotY: sec * (0.075 + energy * 0.045 + searchBoost * 0.05) + tiltX * 0.34 + spinY,
    rotX: 0.24 + Math.sin(sec * 0.16) * 0.045 + tiltY * 0.26 + spinX,
  }
}

/** 计算当前时刻三维星丛投影到屏幕上的坐标；供点击命中测试与绘制共用。 */
export function introLayout(
  W: number,
  H: number,
  graph: IntroGraph,
  elapsed = 0,
  tiltX = 0,
  tiltY = 0,
  energy = 0,
  spinY = 0,
  spinX = 0,
  pillarWeights: readonly [number, number, number] = [0, 0, 0],
) {
  const { cx, cy, size, faint } = plate(W, H)
  const [wSearch, , wSynthesize] = pillarWeights
  const radiusScale = 1 - energy * 0.025 + wSearch * 0.055 - wSynthesize * 0.065
  const radius = size * 0.44 * radiusScale
  const { rotY, rotX } = rotationAngles(elapsed, tiltX, tiltY, energy, spinY, spinX, wSearch)
  return {
    cx,
    cy,
    size,
    radius,
    faint,
    rotY,
    rotX,
    points: graph.nodes.map((n) => project3D(n.x, n.y, n.z, rotY, rotX, cx, cy, radius)),
  }
}

interface GreatCircleSpec {
  radiusRatio: number
  tiltA: number
  tiltB: number
  spinSpeed: number
  beadSpeed: number
  beadPhase: number
  tone: 'primary' | 'brass' | 'ink'
  dashed?: boolean
}

const ORBIT_RINGS: readonly GreatCircleSpec[] = [
  {
    radiusRatio: 1.04,
    tiltA: 0.34,
    tiltB: -0.22,
    spinSpeed: 0.035,
    beadSpeed: 0.24,
    beadPhase: 0.4,
    tone: 'primary',
  },
  {
    radiusRatio: 0.96,
    tiltA: -0.68,
    tiltB: 0.48,
    spinSpeed: -0.028,
    beadSpeed: -0.19,
    beadPhase: 2.5,
    tone: 'brass',
    dashed: true,
  },
  {
    radiusRatio: 0.86,
    tiltA: 1.12,
    tiltB: 0.32,
    spinSpeed: 0.022,
    beadSpeed: 0.31,
    beadPhase: 4.3,
    tone: 'ink',
  },
]

function ringPoint(spec: GreatCircleSpec, angle: number, drift: number) {
  const a = angle + drift * spec.spinSpeed
  const x0 = Math.cos(a) * spec.radiusRatio
  const z0 = Math.sin(a) * spec.radiusRatio
  const y0 = 0
  // 先绕 X 倾角，再绕 Z 倾角
  const cosA = Math.cos(spec.tiltA)
  const sinA = Math.sin(spec.tiltA)
  const y1 = y0 * cosA - z0 * sinA
  const z1 = y0 * sinA + z0 * cosA

  const cosB = Math.cos(spec.tiltB)
  const sinB = Math.sin(spec.tiltB)
  return {
    x: x0 * cosB - y1 * sinB,
    y: x0 * sinB + y1 * cosB,
    z: z1,
  }
}

function drawGreatCircles(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  rotY: number,
  rotX: number,
  drift: number,
  alpha: number,
  dark: boolean,
  colors: Palette,
  front: boolean,
) {
  if (!ctx.save || !ctx.restore) return
  const steps = 84

  for (const spec of ORBIT_RINGS) {
    const color = colors[spec.tone]
    const baseAlpha =
      spec.tone === 'ink'
        ? dark
          ? 0.2
          : 0.14
        : spec.tone === 'brass'
          ? dark
            ? 0.34
            : 0.28
          : dark
            ? 0.38
            : 0.26
    const strokeAlpha = baseAlpha * (front ? 1 : 0.36) * alpha

    ctx.save()
    if (spec.dashed && ctx.setLineDash) {
      ctx.setLineDash(front ? [3, 6] : [2, 8])
    }
    ctx.lineWidth = front ? 0.95 : 0.65
    ctx.strokeStyle = rgba(color, strokeAlpha)

    let drawing = false
    for (let s = 0; s <= steps; s += 1) {
      const angle = (s / steps) * Math.PI * 2
      const pt3 = ringPoint(spec, angle, drift)
      const p = project3D(pt3.x, pt3.y, pt3.z, rotY, rotX, cx, cy, radius)
      const inHalf = front ? p.z >= 0 : p.z < 0
      if (inHalf) {
        if (!drawing) {
          ctx.beginPath()
          ctx.moveTo(p.x, p.y)
          drawing = true
        } else {
          ctx.lineTo(p.x, p.y)
        }
      } else if (drawing) {
        ctx.stroke()
        drawing = false
      }
    }
    if (drawing) ctx.stroke()
    if (spec.dashed && ctx.setLineDash) ctx.setLineDash([])

    // 巡天微光流珠 + 极细尾迹
    const beadAngle = spec.beadPhase + drift * spec.beadSpeed
    const bead3 = ringPoint(spec, beadAngle, drift)
    const bead = project3D(bead3.x, bead3.y, bead3.z, rotY, rotX, cx, cy, radius)
    if ((bead.z >= 0) === front) {
      const trailDir = spec.beadSpeed >= 0 ? -1 : 1
      const trail3 = ringPoint(spec, beadAngle + trailDir * 0.28, drift)
      const trail = project3D(trail3.x, trail3.y, trail3.z, rotY, rotX, cx, cy, radius)
      if (typeof ctx.createLinearGradient === 'function') {
        const grad = ctx.createLinearGradient(trail.x, trail.y, bead.x, bead.y)
        grad.addColorStop(0, rgba(color, 0))
        grad.addColorStop(1, rgba(color, (front ? 0.72 : 0.25) * alpha))
        ctx.strokeStyle = grad
        ctx.lineWidth = front ? 1.3 : 0.75
        ctx.beginPath()
        ctx.moveTo(trail.x, trail.y)
        ctx.lineTo(bead.x, bead.y)
        ctx.stroke()
      }
      ctx.fillStyle = rgba(color, (front ? 0.92 : 0.36) * alpha)
      ctx.beginPath()
      ctx.arc(bead.x, bead.y, (front ? 2.1 : 1.35) * bead.scale, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }
}

/** 计算球面两点间的柔和测地控制点（微向外凸，避免尖锐折线感）。 */
function geodesicControl(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
) {
  const mx = (ax + bx) * 0.5
  const my = (ay + by) * 0.5
  const dx = mx - cx
  const dy = my - cy
  return { x: mx + dx * 0.085, y: my + dy * 0.085 }
}

/** 在二次贝塞尔测地线上插值采样点 */
function quadPoint(
  ax: number,
  ay: number,
  qx: number,
  qy: number,
  bx: number,
  by: number,
  t: number,
) {
  const u = 1 - t
  return {
    x: u * u * ax + 2 * u * t * qx + t * t * bx,
    y: u * u * ay + 2 * u * t * qy + t * t * by,
  }
}

/** 绘制精密光学准直对焦四角框（悬停待核/已核星点时出现）。 */
function drawFocusReticle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: RGB,
  alpha: number,
) {
  if (alpha <= 0.02) return
  const d = radius + 6.5
  const arm = 3.6
  ctx.save?.()
  ctx.lineWidth = 0.9
  ctx.strokeStyle = rgba(color, alpha)
  ctx.beginPath()
  // 左上
  ctx.moveTo(x - d, y - d + arm)
  ctx.lineTo(x - d, y - d)
  ctx.lineTo(x - d + arm, y - d)
  // 右上
  ctx.moveTo(x + d - arm, y - d)
  ctx.lineTo(x + d, y - d)
  ctx.lineTo(x + d, y - d + arm)
  // 右下
  ctx.moveTo(x + d, y + d - arm)
  ctx.lineTo(x + d, y + d)
  ctx.lineTo(x + d - arm, y + d)
  // 左下
  ctx.moveTo(x - d + arm, y + d)
  ctx.lineTo(x - d, y + d)
  ctx.lineTo(x - d, y + d - arm)
  ctx.stroke()
  ctx.restore?.()
}

export function drawIntro(ctx: CanvasRenderingContext2D, f: IntroFrame) {
  const { width: W, height: H, dark, energy, gather, graph } = f
  ctx.clearRect(0, 0, W, H)
  if (W <= 0 || H <= 0) return

  const colors = palette(dark)
  const { ink, primary, mark, brass, surface } = colors
  const tiltX = f.tiltX ?? 0
  const tiltY = f.tiltY ?? 0
  const spinY = f.spinY ?? 0
  const spinX = f.spinX ?? 0
  const pillarWeights: readonly [number, number, number] = f.pillarWeights ?? [0, 0, 0]
  const [wSearch, wVerify, wSynthesize] = pillarWeights
  const { cx, cy, size, radius, faint, rotY, rotX, points } = introLayout(
    W,
    H,
    graph,
    f.elapsed,
    tiltX,
    tiltY,
    energy,
    spinY,
    spinX,
    pillarWeights,
  )
  const keep = 1 - gather
  const focus = f.focus ?? introFocus(W, H)
  const fx = focus.x
  const fy = focus.y
  const pointer = gather > 0 ? null : (f.pointer ?? null)
  const promoted = f.promoted
  const lit = graph.nodes.map((n) => ease((f.elapsed - n.delay) / 720))
  const drift = Math.min(f.elapsed, 3.6e6) / 1000

  const near = points.map((p) =>
    pointer ? Math.max(0, 1 - Math.hypot(p.x - pointer.x, p.y - pointer.y) / POINTER_REACH) : 0,
  )
  let reading = -1
  near.forEach((value, i) => {
    if (lit[i] >= 0.95 && value > 0.45 && (reading < 0 || value > near[reading])) reading = i
  })

  const pos = points.map((p, i) => {
    const lean = near[i] * near[i] * 4.5 * keep
    const angle = pointer ? Math.atan2(pointer.y - p.y, pointer.x - p.x) : 0
    const x = p.x + Math.cos(angle) * lean
    const y = p.y + Math.sin(angle) * lean
    return {
      x: x + (fx - x) * gather,
      y: y + (fy - y) * gather,
      z: p.z,
      scale: p.scale,
    }
  })

  const solid = graph.nodes.map((n, i) => {
    if (n.verified) return 1
    const at = promoted?.get(i)
    return at == null ? 0 : ease((f.elapsed - at) / 560)
  })

  const plateAlpha = ease((f.elapsed - 40) / 1100) * keep * (faint === 1 ? 1 : 0.44)
  const outerR = size * 0.535 * (1 - energy * 0.015 + wSearch * 0.035 - wSynthesize * 0.025)

  // 1. 展厅聚光场 + 极细光学镜片菲涅尔球壳边缘（赋予真实玻璃球体体积感）
  if (plateAlpha > 0.01 && typeof ctx.createRadialGradient === 'function') {
    const haloR = size * (0.72 + energy * 0.05)
    const glow = ctx.createRadialGradient(cx, cy, radius * 0.08, cx, cy, haloR)
    glow.addColorStop(
      0,
      rgba(primary, (dark ? 0.16 : 0.075) * (1 + energy * 0.42) * plateAlpha),
    )
    glow.addColorStop(0.55, rgba(brass, (dark ? 0.042 : 0.028) * plateAlpha))
    glow.addColorStop(1, rgba(primary, 0))
    ctx.fillStyle = glow
    ctx.beginPath()
    ctx.arc(cx, cy, haloR, 0, Math.PI * 2)
    ctx.fill()

    // 光学玻璃镜片内缘菲涅尔折光环
    const lensR = radius * 1.01
    const lens = ctx.createRadialGradient(
      cx - lensR * 0.22,
      cy - lensR * 0.24,
      lensR * 0.12,
      cx,
      cy,
      lensR,
    )
    lens.addColorStop(0, rgba(dark ? [255, 255, 255] : [255, 255, 255], (dark ? 0.035 : 0.32) * plateAlpha))
    lens.addColorStop(0.74, rgba(primary, (dark ? 0.025 : 0.012) * plateAlpha))
    lens.addColorStop(0.95, rgba(primary, (dark ? 0.12 : 0.08) * plateAlpha))
    lens.addColorStop(1, rgba(primary, 0))
    ctx.fillStyle = lens
    ctx.beginPath()
    ctx.arc(cx, cy, lensR, 0, Math.PI * 2)
    ctx.fill()

    ctx.lineWidth = 0.75
    ctx.strokeStyle = rgba(primary, (dark ? 0.22 : 0.15) * plateAlpha)
    ctx.beginPath()
    ctx.arc(cx, cy, lensR, 0, Math.PI * 2)
    ctx.stroke()
  }

  // 2. 精密外圈测微游标盘（72 分度微刻，静谧克制）
  if (plateAlpha > 0.01) {
    ctx.lineWidth = 0.85
    ctx.strokeStyle = rgba(ink, (dark ? 0.14 : 0.11) * plateAlpha)
    ctx.beginPath()
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2)
    ctx.stroke()

    ctx.lineWidth = 0.6
    ctx.strokeStyle = rgba(brass, (dark ? 0.22 : 0.17) * plateAlpha)
    ctx.beginPath()
    ctx.arc(cx, cy, outerR * 0.945, 0, Math.PI * 2)
    ctx.stroke()

    // 优雅的光学光阑椭圆参考环（随 energy 轻柔微收）
    if (typeof ctx.ellipse === 'function' && ctx.save && ctx.restore) {
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(-0.36 + drift * 0.012)
      ctx.lineWidth = 0.65
      ctx.strokeStyle = rgba(primary, (dark ? 0.18 : 0.13) * (1 + energy * 0.35) * plateAlpha)
      ctx.beginPath()
      ctx.ellipse(0, 0, outerR * 0.99, outerR * 0.34, 0, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }

    // 72 分度游标刻线（每 5° 一格；每 30° 黄铜主刻线）
    for (let k = 0; k < 72; k += 1) {
      const a = (k / 72) * Math.PI * 2
      const cardinal = k % 18 === 0
      const major = k % 6 === 0
      const inner = outerR * (cardinal ? 0.925 : major ? 0.945 : 0.968)
      ctx.lineWidth = cardinal ? 1.05 : major ? 0.75 : 0.5
      ctx.strokeStyle = cardinal
        ? rgba(brass, (dark ? 0.56 : 0.46) * plateAlpha)
        : major
          ? rgba(ink, (dark ? 0.24 : 0.18) * plateAlpha)
          : rgba(ink, (dark ? 0.11 : 0.08) * plateAlpha)
      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner)
      ctx.lineTo(cx + Math.cos(a) * outerR, cy + Math.sin(a) * outerR)
      ctx.stroke()
    }

    // 极细十字子午参考丝与中心光学菱标
    const arm = outerR * 1.055
    const gap = outerR * 0.87
    ctx.lineWidth = 0.65
    ctx.strokeStyle = rgba(ink, (dark ? 0.12 : 0.09) * plateAlpha)
    ctx.beginPath()
    ctx.moveTo(cx - arm, cy)
    ctx.lineTo(cx - gap, cy)
    ctx.moveTo(cx + gap, cy)
    ctx.lineTo(cx + arm, cy)
    ctx.moveTo(cx, cy - arm)
    ctx.lineTo(cx, cy - gap)
    ctx.moveTo(cx, cy + gap)
    ctx.lineTo(cx, cy + arm)
    ctx.stroke()

    // 四极方位微刻字（仅宽屏，低饱和铜版感）
    if (faint === 1 && typeof ctx.fillText === 'function') {
      ctx.font = '500 9.5px "Inter Variable", system-ui, sans-serif'
      ctx.fillStyle = rgba(ink, (dark ? 0.34 : 0.28) * plateAlpha)
      ctx.textAlign = 'center'
      ctx.textBaseline = 'bottom'
      ctx.fillText('00°', cx, cy - arm - 5)
      ctx.textBaseline = 'top'
      ctx.fillText('180°', cx, cy + arm + 5)
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'left'
      ctx.fillText('90°', cx + arm + 6, cy)
      ctx.textAlign = 'right'
      ctx.fillText('270°', cx - arm - 6, cy)
    }

    // 03 同源成稿态：核心聚能黄铜内环（柔和显现）
    if (wSynthesize > 0.02) {
      const coreR = radius * (0.34 - wSynthesize * 0.06)
      ctx.lineWidth = 1.05
      ctx.strokeStyle = rgba(brass, (dark ? 0.62 : 0.5) * wSynthesize * plateAlpha)
      ctx.beginPath()
      ctx.arc(cx, cy, coreR, 0, Math.PI * 2)
      ctx.stroke()

      ctx.lineWidth = 0.65
      ctx.strokeStyle = rgba(primary, (dark ? 0.34 : 0.24) * wSynthesize * plateAlpha)
      ctx.beginPath()
      ctx.arc(cx, cy, coreR * 0.62, 0, Math.PI * 2)
      ctx.stroke()
    }

    // 3. 真三维后半球大圆轨道
    drawGreatCircles(ctx, cx, cy, radius, rotY, rotX, drift, plateAlpha, dark, colors, false)
  }

  // 4. 三维球面测地引文边（按平均深度衰减，无穿字杂线）
  for (const [i, j] of graph.edges) {
    const t = Math.min(lit[i], lit[j])
    if (t <= 0) continue
    const pi = pos[i]
    const pj = pos[j]
    const depth = Math.max(0.25, Math.min(1, ((pi.z + pj.z) * 0.5 + 1.05) * 0.52))
    const both = Math.min(solid[i], solid[j])
    const touched = reading === i || reading === j ? 1 : 0
    const hover = Math.max(near[i], near[j]) * 0.45

    const ctrl = geodesicControl(pi.x, pi.y, pj.x, pj.y, cx, cy)
    const end = t < 1 ? quadPoint(pi.x, pi.y, ctrl.x, ctrl.y, pj.x, pj.y, t) : pj

    ctx.lineWidth = (0.7 + depth * 0.42 + touched * 0.55 + wVerify * 0.38 * both) * (1 + energy * 0.15)
    const inkAlpha = (dark ? 0.15 : 0.105) * depth * (1 + hover * 1.4 + touched * 1.6 + wSearch * 0.45)
    const verifiedAlpha =
      (dark ? 0.48 : 0.36) *
      depth *
      both *
      (1 + hover * 0.9 + touched * 0.8 + energy * 0.28 + wVerify * 0.62 + wSynthesize * 0.22)
    const edgeColor = touched ? mark : wVerify > 0.5 && both > 0.5 ? mark : primary

    ctx.strokeStyle =
      both > 0.5
        ? rgba(edgeColor, verifiedAlpha * t * keep * faint)
        : rgba(ink, inkAlpha * t * keep * faint)
    ctx.beginPath()
    ctx.moveTo(pi.x, pi.y)
    if (typeof ctx.quadraticCurveTo === 'function' && t >= 1) {
      ctx.quadraticCurveTo(ctrl.x, ctrl.y, pj.x, pj.y)
    } else {
      ctx.lineTo(end.x, end.y)
    }
    ctx.stroke()
  }

  // 5. 核验光子脉冲（沿测地弧滑行，带线性渐变微光尾迹）
  for (const pulse of f.pulses ?? []) {
    const t = (f.elapsed - pulse.start) / PULSE_MS
    if (t <= 0 || t >= 1) continue
    const a = pos[pulse.from]
    const b = pos[pulse.to]
    const ctrl = geodesicControl(a.x, a.y, b.x, b.y, cx, cy)
    const headT = ease(t)
    const tailT = Math.max(0, headT - 0.28)
    const head = quadPoint(a.x, a.y, ctrl.x, ctrl.y, b.x, b.y, headT)
    const tail = quadPoint(a.x, a.y, ctrl.x, ctrl.y, b.x, b.y, tailT)

    if (typeof ctx.createLinearGradient === 'function') {
      const grad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y)
      grad.addColorStop(0, rgba(mark, 0))
      grad.addColorStop(1, rgba(mark, 0.92 * keep * faint))
      ctx.strokeStyle = grad
    } else {
      ctx.strokeStyle = rgba(mark, 0.88 * keep * faint)
    }
    ctx.lineWidth = 1.65
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(tail.x, tail.y)
    ctx.lineTo(head.x, head.y)
    ctx.stroke()
    ctx.lineCap = 'butt'

    ctx.fillStyle = rgba(brass, 0.96 * keep * faint)
    ctx.beginPath()
    ctx.arc(head.x, head.y, 2.3, 0, Math.PI * 2)
    ctx.fill()
  }

  // 6. 深度排序后的三维星点、锚点细丝与单环核验涟漪
  const order = graph.nodes.map((_, i) => i).sort((a, b) => pos[a].z - pos[b].z)
  for (const i of order) {
    const n = graph.nodes[i]
    const t = lit[i]
    if (t <= 0) continue
    const p = pos[i]
    const depth = Math.max(0.32, Math.min(1, (p.z + 1.05) * 0.54))
    const r =
      n.r *
      p.scale *
      (0.65 + 0.35 * t) *
      (1 - gather * 0.45) *
      (1 + near[i] * 0.28)
    const isAnchor = n.r >= 3.45

    // 柔和体积光晕（仅前景高已核节点，极致节制）
    if (
      solid[i] > 0.5 &&
      depth > 0.55 &&
      gather < 0.5 &&
      typeof ctx.createRadialGradient === 'function'
    ) {
      const coreColor = isAnchor ? brass : primary
      const glowR = r * (isAnchor ? 4.2 : 2.8)
      const nodeGlow = ctx.createRadialGradient(p.x, p.y, r * 0.3, p.x, p.y, glowR)
      nodeGlow.addColorStop(
        0,
        rgba(coreColor, (dark ? 0.34 : 0.16) * depth * t * keep * faint * solid[i]),
      )
      nodeGlow.addColorStop(1, rgba(coreColor, 0))
      ctx.fillStyle = nodeGlow
      ctx.beginPath()
      ctx.arc(p.x, p.y, glowR, 0, Math.PI * 2)
      ctx.fill()
    }

    // 关键锚点：极细同心光环（取代笨重大星芒）
    if (isAnchor && solid[i] > 0.6 && gather < 0.4) {
      ctx.lineWidth = 0.75
      ctx.strokeStyle = rgba(brass, (dark ? 0.58 : 0.44) * depth * t * keep * faint * solid[i])
      ctx.beginPath()
      ctx.arc(p.x, p.y, r + 3.4, 0, Math.PI * 2)
      ctx.stroke()
    }

    ctx.beginPath()
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
    if (solid[i] > 0) {
      const coreColor = isAnchor ? mark : primary
      ctx.fillStyle = rgba(coreColor, (dark ? 0.94 : 0.88) * depth * t * faint * solid[i])
      ctx.fill()
    }
    if (solid[i] < 1) {
      // 空心待核节点内部填入底色，避免背面线条穿刺，呈现干净仪器质感
      ctx.fillStyle = rgba(surface, 0.86 * t * keep * faint * (1 - solid[i]))
      ctx.fill()
      ctx.lineWidth = 1.15
      ctx.strokeStyle = rgba(
        near[i] > 0.25 ? brass : ink,
        (dark ? 0.62 : 0.48) * depth * t * faint * (1 - solid[i]) * (1 + near[i] * 0.7),
      )
      ctx.stroke()
    }

    // 核验完成时的单环光学余波
    const at = promoted?.get(i)
    if (at != null) {
      const ripple = (f.elapsed - at) / 920
      if (ripple > 0 && ripple < 1) {
        ctx.lineWidth = 1.05
        ctx.strokeStyle = rgba(brass, 0.65 * (1 - ripple) * keep * faint)
        ctx.beginPath()
        ctx.arc(p.x, p.y, r + ease(ripple) * 20, 0, Math.PI * 2)
        ctx.stroke()
      }
    }

    // 指针准直锁定（或 02 逐字对勘态下锁定核心锚点）：四角光学取景框
    if ((reading === i || (wVerify > 0.35 && isAnchor && solid[i] > 0.6)) && faint === 1) {
      const reticleAlpha =
        reading === i ? (dark ? 0.82 : 0.72) * keep : (dark ? 0.62 : 0.52) * wVerify * keep
      drawFocusReticle(ctx, p.x, p.y, r, solid[i] > 0.5 ? primary : brass, reticleAlpha)
    }
  }

  // 7. 真三维前半球大圆轨道与高光流珠（跨越星丛前方，形成完整空间闭环）
  if (plateAlpha > 0.01) {
    drawGreatCircles(ctx, cx, cy, radius, rotY, rotX, drift, plateAlpha, dark, colors, true)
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
