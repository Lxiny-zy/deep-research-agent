import '../styles/views/welcome.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppIcon } from './AppIcon'
import { OpticalMark } from './OpticalMark'
import IntroPlate from './IntroPlate'
import ThemeSwitch from './ThemeSwitch'
import { useSpecularRim } from '../hooks/useSpecularRim'
import { issueLabel } from '../lib/pageMeta'
import type { Theme } from '../lib/theme'

/** GPU 合成层掀幕过渡时长（与 welcome.css intro-curtain-lift 580ms 对齐并留 20ms 缓冲） */
const LEAVE_MS = 600
/** 只收拢、不掀幕（访客）时的时长：星盘柔缓内聚后浮出登录框 */
const GATHER_MS = 380
/** 向下滚动累计触发掀幕的阈值（像素，适配触控板微滑与常规鼠标双格滚轮） */
const SCROLL_TRIGGER_PX = 110

const METHOD_PILLARS = [
  {
    index: '01',
    title: '全域寻源',
    detail: '并发学术库与私域文献',
    hint: '外轨扫描中 · 并发检索开放与私域语料',
  },
  {
    index: '02',
    title: '逐字对勘',
    detail: '原文快照锚定与冲突核验',
    hint: '锚点锁定中 · 逐字比对原文快照与引用边界',
  },
  {
    index: '03',
    title: '同源成稿',
    detail: '汇总成带出处的研究报告与图表',
    hint: '核心聚敛中 · 汇总成带出处的研究报告与图表',
  },
] as const

/**
 * 科研工作台扉页（Apple HIG × Ink & Terracotta）：
 * - 三段式 CSS Grid 构图，零重叠绝对定位；
 * - 100% GPU 合成层掀幕过渡（transform: translate3d），无软件 mask-image 掉帧；
 * - 右侧 60/120fps 三维球面星盘支持直接拖拽惯性旋转、点按待核星点触发脉冲，
 *   并与左侧三栏方法论实时联动切换光学构型；
 * - 支持胶囊主按钮（含微磁吸手感）、回车键与向下滚动手势自然进入工作台。
 */
export default function WelcomePage({
  onEnter,
  onTour,
  onExploreDemo,
  scrollable = false,
  onScrollToShowcase,
  theme,
  onSelectTheme,
  onToggleTheme,
  onLeavingChange,
  dark = false,
  reveal = true,
  held = false,
}: {
  onEnter: () => void
  onTour?: () => void
  onExploreDemo?: () => void
  scrollable?: boolean
  onScrollToShowcase?: () => void
  theme?: Theme
  onSelectTheme?: (next: Theme, origin?: { x: number; y: number }) => void
  onToggleTheme?: (origin: { x: number; y: number }) => void
  /** 通知外层 App 同步启动底层工作台景深推进衔接 */
  onLeavingChange?: (leaving: boolean) => void
  dark?: boolean
  /** 背后是否已有工作台可露出；访客没有，只收拢星盘，不掀幕 */
  reveal?: boolean
  /** 停留在收拢状态（如登录框打开时），文字与星盘不再回到画面上 */
  held?: boolean
}) {
  const [leaving, setLeaving] = useState(false)
  const [hot, setHot] = useState(false)
  const [hoverPillar, setHoverPillar] = useState<0 | 1 | 2 | null>(null)
  const [lockedPillar, setLockedPillar] = useState<0 | 1 | 2 | null>(null)
  const [pulseSignal, setPulseSignal] = useState(0)
  const activePillar = hoverPillar ?? lockedPillar

  useSpecularRim()

  const rootRef = useRef<HTMLDivElement>(null)
  const enterBtnRef = useRef<HTMLButtonElement>(null)
  const cueBarRef = useRef<HTMLSpanElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const busy = useRef(false)
  const enterCallback = useRef(onEnter)
  enterCallback.current = onEnter
  const leavingCallback = useRef(onLeavingChange)
  leavingCallback.current = onLeavingChange

  useEffect(
    () => () => {
      clearTimeout(timer.current)
      leavingCallback.current?.(false)
    },
    [],
  )

  const finish = useCallback(() => {
    if (!busy.current) return
    busy.current = false
    clearTimeout(timer.current)
    // 正式掀幕后保持 .is-leaving 停留在屏外直到路由卸载，防止异步切页期间闪回遮屏；仅访客收拢需恢复以便关闭登录框后重现
    if (!reveal) {
      setLeaving(false)
    }
    leavingCallback.current?.(false)
    enterCallback.current()
  }, [reveal])

  const enter = useCallback(() => {
    if (busy.current) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    if (reduced) {
      enterCallback.current()
      return
    }
    busy.current = true
    setLeaving(true)
    if (reveal) leavingCallback.current?.(true)
    timer.current = setTimeout(finish, reveal ? LEAVE_MS : GATHER_MS)
  }, [finish, reveal])

  // 支持自然交互：在扉页向下滚动、移动端上滑或按 Enter 键平滑掀幕进入工作台
  useEffect(() => {
    if (!reveal || leaving || held) return
    let pull = 0
    let decayTimer: ReturnType<typeof setTimeout> | undefined
    let touchStartY: number | null = null

    const applyPull = (value: number) => {
      const progress = Math.max(0, Math.min(1, value / SCROLL_TRIGGER_PX))
      const root = rootRef.current
      if (root) {
        root.style.setProperty('--pull-y', `${(-progress * 38).toFixed(1)}px`)
      }
      if (cueBarRef.current) {
        cueBarRef.current.style.transform = `scaleX(${progress.toFixed(3)})`
      }
    }

    const onWheel = (event: WheelEvent) => {
      if (busy.current) return
      if (
        event.target instanceof Element &&
        event.target.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')
      ) {
        return
      }
      if (event.deltaY <= 0) {
        pull = Math.max(0, pull + event.deltaY * 0.6)
        applyPull(pull)
        return
      }
      pull += Math.min(76, event.deltaY)
      applyPull(pull)
      clearTimeout(decayTimer)
      if (pull >= SCROLL_TRIGGER_PX) {
        enter()
        return
      }
      decayTimer = setTimeout(() => {
        pull = 0
        applyPull(0)
      }, 520)
    }

    const onTouchStart = (event: TouchEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')
      ) {
        return
      }
      if (event.touches.length === 1) touchStartY = event.touches[0].clientY
    }
    const onTouchMove = (event: TouchEvent) => {
      if (touchStartY === null || event.touches.length !== 1 || busy.current) return
      const delta = touchStartY - event.touches[0].clientY
      if (delta > 0) {
        pull = Math.min(SCROLL_TRIGGER_PX, delta * 1.45)
        applyPull(pull)
      }
    }
    const onTouchEnd = () => {
      if (touchStartY === null) return
      touchStartY = null
      if (pull >= SCROLL_TRIGGER_PX * 0.72) {
        enter()
      } else {
        pull = 0
        applyPull(0)
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || event.defaultPrevented || busy.current) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (
        event.target instanceof Element &&
        event.target.closest(
          'button, a, input, textarea, select, [role="dialog"], [role="alertdialog"], [aria-modal="true"]',
        )
      ) {
        return
      }
      event.preventDefault()
      enter()
    }

    window.addEventListener('wheel', onWheel, { passive: true })
    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    window.addEventListener('keydown', onKeyDown)
    return () => {
      clearTimeout(decayTimer)
      if (!busy.current) applyPull(0)
      window.removeEventListener('wheel', onWheel)
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [reveal, leaving, held, enter])

  const onEnterButtonMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'touch' || leaving) return
    const btn = enterBtnRef.current
    if (!btn) return
    const rect = btn.getBoundingClientRect()
    const dx = ((event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2)) * 4.5
    const dy = ((event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2)) * 3.0
    btn.style.setProperty('--mag-x', `${dx.toFixed(2)}px`)
    btn.style.setProperty('--mag-y', `${dy.toFixed(2)}px`)
  }

  const resetEnterButtonMagnet = () => {
    const btn = enterBtnRef.current
    if (!btn) return
    btn.style.setProperty('--mag-x', '0px')
    btn.style.setProperty('--mag-y', '0px')
  }

  const figureHint =
    activePillar !== null
      ? METHOD_PILLARS[activePillar].hint
      : '拖拽旋转星盘 · 点按空心星点可触发示意脉冲'

  return (
    <div
      ref={rootRef}
      className={
        'intro intro-spectral' +
        (scrollable ? ' is-scrollable' : '') +
        (leaving && reveal ? ' is-leaving' : leaving || held ? ' is-gathering' : '')
      }
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && event.animationName === 'intro-curtain-lift') {
          finish()
        }
      }}
      data-testid="welcome"
    >
      {/* 极细单色装裱边界与四隅微刻准星 */}
      <div className="intro-frame" aria-hidden="true">
        <i className="intro-corner is-tl" />
        <i className="intro-corner is-tr" />
        <i className="intro-corner is-bl" />
        <i className="intro-corner is-br" />
      </div>

      <IntroPlate
        hot={hot}
        leaving={leaving || held}
        reveal={reveal}
        dark={dark}
        pillar={activePillar}
        pulseSignal={pulseSignal}
      />

      <div className="intro-shell">
        <header className="intro-top">
          <div className="intro-brand">
            <span className="intro-brand-mark" aria-hidden="true">
              <OpticalMark size={24} variant="emblem" active={hot} />
            </span>
            <span className="intro-brand-name">Science Research</span>
            <span className="intro-brand-sep" aria-hidden="true" />
            <span className="intro-brand-edition">实证科研工作台</span>
          </div>

          <div className="intro-top-actions">
            <span className="intro-telemetry" aria-hidden="true">
              <i className="intro-telemetry-dot" />
              <span>示意：引文逐条核对</span>
            </span>
            {(onSelectTheme || onToggleTheme) && (
              <ThemeSwitch
                theme={theme ?? (dark ? 'dark' : undefined)}
                disabled={leaving}
                onSelect={
                  onSelectTheme ??
                  (onToggleTheme
                    ? (_next, origin) => {
                        onToggleTheme(origin ?? { x: 0, y: 0 })
                      }
                    : undefined)
                }
              />
            )}
          </div>
        </header>

        <div className="intro-stage">
          <main className="intro-copy">
            <p className="intro-eyebrow">
              <i aria-hidden="true" />
              <span>循证研究工作台</span>
            </p>

            <h1 className="intro-verse">
              <span>在结论之前，</span>
              <span className="intro-verse-luster">先看见证据的纹理。</span>
            </h1>

            <p className="intro-lede">
              同步检索公开文献与你的私域资料库；每一句推论经原文逐字核验，每一处学界分歧如实保留。
            </p>

            <div className="intro-cta-bar">
              <button
                ref={enterBtnRef}
                type="button"
                className="intro-enter"
                onClick={enter}
                disabled={leaving}
                onPointerEnter={() => setHot(true)}
                onPointerMove={onEnterButtonMove}
                onPointerLeave={() => {
                  setHot(false)
                  resetEnterButtonMagnet()
                }}
                onFocus={() => setHot(true)}
                onBlur={() => {
                  setHot(false)
                  resetEnterButtonMagnet()
                }}
              >
                <span className="intro-enter-sheen" aria-hidden="true" />
                <span className="intro-enter-cn">进入工作台</span>
                <AppIcon
                  name="arrow-right"
                  size={16}
                  strokeWidth={1.8}
                  className="intro-enter-arrow"
                  aria-hidden="true"
                />
              </button>

              {onExploreDemo && (
                <button
                  type="button"
                  className="intro-demo-btn"
                  onClick={onExploreDemo}
                  disabled={leaving}
                >
                  <AppIcon name="sparkles" size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span>免登录体验示范</span>
                </button>
              )}

              {onTour && (
                <button type="button" className="intro-link" onClick={onTour} disabled={leaving}>
                  <AppIcon name="book" size={15} strokeWidth={1.65} aria-hidden="true" />
                  使用引导
                </button>
              )}
            </div>

            <div className="intro-pillars" aria-label="核心实证方法论">
              {METHOD_PILLARS.map((pillar, idx) => {
                const pillarIndex = idx as 0 | 1 | 2
                const isActive = activePillar === pillarIndex
                const isLocked = lockedPillar === pillarIndex
                return (
                  <button
                    type="button"
                    className={`intro-pillar specular-card${isActive ? ' is-active' : ''}`}
                    key={pillar.index}
                    aria-pressed={isLocked}
                    onPointerEnter={() => setHoverPillar(pillarIndex)}
                    onPointerLeave={() =>
                      setHoverPillar((curr) => (curr === pillarIndex ? null : curr))
                    }
                    onFocus={() => setHoverPillar(pillarIndex)}
                    onBlur={() =>
                      setHoverPillar((curr) => (curr === pillarIndex ? null : curr))
                    }
                    onClick={() => {
                      setLockedPillar((curr) => (curr === pillarIndex ? null : pillarIndex))
                      setPulseSignal((value) => value + 1)
                    }}
                  >
                    <div className="intro-pillar-head">
                      <span className="intro-pillar-index">{pillar.index}</span>
                      <strong className="intro-pillar-title">{pillar.title}</strong>
                    </div>
                    <span className="intro-pillar-detail">{pillar.detail}</span>
                  </button>
                )
              })}
            </div>
          </main>

          <aside className="intro-figure" aria-hidden="true">
            <div className="intro-figure-row">
              <span className="intro-figure-label">FIG. I · 示意图</span>
            </div>
            <div className="intro-figure-sub">
              <span className="intro-figure-legend">
                <i className="is-solid" />
                已核验节点
                <i className="is-hollow" />
                待核节点
              </span>
              <span className="intro-figure-hint">{figureHint}</span>
            </div>
          </aside>
        </div>

        <footer className="intro-foot">
          <span className="intro-colophon">不凭空落笔，不回避分歧</span>
          {reveal ? (
            <span className="intro-scroll-cue" aria-hidden="true">
              <span>向下滚动或按 Enter 进入</span>
              <i className="intro-scroll-track">
                <span ref={cueBarRef} className="intro-scroll-fill" />
              </i>
            </span>
          ) : scrollable ? (
            <button
              type="button"
              className="intro-scroll-cue is-guest-cue"
              onClick={onScrollToShowcase}
            >
              <span>向下滚动探索实证展厅</span>
              <AppIcon name="arrow-down" size={13} aria-hidden="true" />
            </button>
          ) : null}
          <span className="intro-scope">
            课题调研 · 文献综述 · 论文精读 · 同行评审
            <span className="intro-coordinates" aria-hidden="true">
              {issueLabel()}
            </span>
          </span>
        </footer>
      </div>
    </div>
  )
}
