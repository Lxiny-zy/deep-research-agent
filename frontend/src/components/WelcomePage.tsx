import '../styles/views/welcome.css'
import { useEffect, useRef, useState } from 'react'
import { AppIcon } from './AppIcon'
import { OpticalMark } from './OpticalMark'
import IntroPlate from './IntroPlate'
import { issueLabel } from '../lib/pageMeta'

const LEAVE_MS = 1100
/** 只收拢、不开孔（访客）时的时长：谱线收成光核后直接浮出登录框 */
const GATHER_MS = 480

const METHOD_PILLARS = [
  {
    index: '01',
    title: '全域寻源',
    detail: '并发学术库与私域文献检索',
  },
  {
    index: '02',
    title: '逐字对勘',
    detail: '原文快照锚定与跨源冲突核验',
  },
  {
    index: '03',
    title: '同源成稿',
    detail: '多模态专著、评审与图表交付',
  },
] as const

/**
 * 旗舰展馆级科学专著门户（Grand Celestial Armillary & Dispersive Prism Exhibition Portal）：
 * - 画廊装裱细线框（.intro-frame）配四隅黄铜对位折角与子午线边注坐标；
 * - 左侧：典藏刊头铭牌、巨幅衬线流彩主宣言（40px..72px）、三栏实证方法论柱列与镜面快门胶囊（.intro-enter）；
 * - 右侧：三维倾角天球浑仪与色散棱镜引文星盘（IntroPlate）及折射玻璃标本铭牌（.intro-figure）；
 * - 离场时全幅光谱与引文光线汇入快门中心并开启圆形光学虹膜揭幕进入工作台。
 */
export default function WelcomePage({
  onEnter,
  onTour,
  onToggleTheme,
  dark = false,
  reveal = true,
  held = false,
}: {
  onEnter: () => void
  onTour?: () => void
  onToggleTheme?: (origin: { x: number; y: number }) => void
  dark?: boolean
  /** 背后是否已有工作台可露出；访客没有，只收拢谱线，不打开圆孔 */
  reveal?: boolean
  /** 停留在收拢状态（如登录框打开时），文字与谱线不再回到画面上 */
  held?: boolean
}) {
  const [leaving, setLeaving] = useState(false)
  const [hot, setHot] = useState(false)
  const [count, setCount] = useState<{ verified: number; total: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const busy = useRef(false)
  const enterCallback = useRef(onEnter)
  enterCallback.current = onEnter
  useEffect(() => () => clearTimeout(timer.current), [])

  const finish = () => {
    if (!busy.current) return
    busy.current = false
    clearTimeout(timer.current)
    setLeaving(false)
    enterCallback.current()
  }

  const enter = () => {
    if (busy.current) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    if (reduced) return onEnter()
    busy.current = true
    setLeaving(true)
    timer.current = setTimeout(finish, reveal ? LEAVE_MS : GATHER_MS)
  }

  const ratio = count && count.total > 0 ? Math.round((count.verified / count.total) * 100) : 0

  return (
    <div
      className={
        'intro intro-spectral' +
        (leaving && reveal ? ' is-leaving' : leaving || held ? ' is-gathering' : '')
      }
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && event.animationName === 'intro-open') finish()
      }}
      data-testid="welcome"
    >
      {/* 瑞士美术馆级装裱细线框与四隅对位角标 */}
      <div className="intro-frame" aria-hidden="true">
        <i className="intro-corner is-tl" />
        <i className="intro-corner is-tr" />
        <i className="intro-corner is-bl" />
        <i className="intro-corner is-br" />
        <span className="intro-marginalia is-top">CELESTIAL ARMILLARY · SCALE 1:1</span>
        <span className="intro-marginalia is-side">FRAUNHOFER DISPERSION · COLLIMATED</span>
      </div>

      <IntroPlate
        hot={hot}
        leaving={leaving || held}
        dark={dark}
        onCount={(verified, total) =>
          setCount((previous) =>
            previous?.verified === verified && previous.total === total
              ? previous
              : { verified, total },
          )
        }
      />

      {count && (
        <aside className="intro-figure" aria-hidden="true">
          <div className="intro-figure-head">
            <span className="intro-figure-label">图 I · 引文干涉星盘</span>
            <span className="intro-figure-ratio">{ratio}% 已对勘</span>
          </div>
          <div className="intro-figure-bar">
            <span style={{ width: `${ratio}%` }} />
          </div>
          <div className="intro-figure-meta">
            <span className="intro-figure-count">
              <i className="is-solid" />
              已核验 <b>{count.verified}</b>
              <i className="is-hollow" />
              待核 <b>{count.total - count.verified}</b>
            </span>
            <span className="intro-figure-hint">点按空心星点 · 触发原文对勘脉冲</span>
          </div>
        </aside>
      )}

      <header className="intro-top">
        <div className="intro-brand">
          <span className="intro-brand-mark" aria-hidden="true">
            <OpticalMark size={24} variant="emblem" active={hot} />
          </span>
          <div className="intro-brand-copy">
            <span className="intro-brand-name">Science Research</span>
            <span className="intro-kicker">OBSERVATORY EDITION</span>
          </div>
          <span className="intro-issue" aria-hidden="true">
            {issueLabel()}
          </span>
        </div>

        <div className="intro-top-actions">
          <span className="intro-wavelength" aria-hidden="true">
            <i className="intro-wavelength-dot" />
            <span>λ 430.8 · 546.1 · 656.3 nm</span>
            {count && (
              <em>
                {count.verified}/{count.total} 实证源
              </em>
            )}
          </span>
          {onToggleTheme && (
            <button
              type="button"
              className="intro-icon-button theme-toggle"
              disabled={leaving}
              aria-label={dark ? '切换到浅色主题' : '切换到深色主题'}
              title={dark ? '浅色主题' : '深色主题'}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                onToggleTheme({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
              }}
            >
              <AppIcon name={dark ? 'sun' : 'moon'} size={16} strokeWidth={1.7} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <main className="intro-copy">
        <p className="intro-eyebrow">
          <i aria-hidden="true" />
          <span>EVIDENCE-FIRST RESEARCH ENGINE · 实证科学探索中枢</span>
        </p>
        <h1 className="intro-verse">
          <span>每一条科学论断，</span>
          <span className="intro-verse-luster">皆可回溯至原始文献。</span>
        </h1>
        <p className="intro-lede">
          拆解研究命题、并发检索学术与私域文献、逐字对勘原文快照并反思补证；经机械质量门复核后，同源凝练为多格式学术专著。
        </p>

        <div className="intro-pillars" aria-label="核心实证方法论">
          {METHOD_PILLARS.map((pillar) => (
            <div className="intro-pillar" key={pillar.index}>
              <div className="intro-pillar-head">
                <span className="intro-pillar-index">{pillar.index}</span>
                <strong className="intro-pillar-title">{pillar.title}</strong>
              </div>
              <span className="intro-pillar-detail">{pillar.detail}</span>
            </div>
          ))}
        </div>
      </main>

      <div className="intro-cta-bar">
        <button
          type="button"
          className="intro-enter"
          onClick={enter}
          disabled={leaving}
          onPointerEnter={() => setHot(true)}
          onPointerLeave={() => setHot(false)}
          onFocus={() => setHot(true)}
          onBlur={() => setHot(false)}
        >
          <span className="intro-enter-sheen" aria-hidden="true" />
          <i className="intro-shutter-pin" aria-hidden="true" />
          <span className="intro-enter-cn">进入工作台</span>
          <AppIcon name="arrow-right" size={16} strokeWidth={1.85} aria-hidden="true" />
        </button>

        {onTour && (
          <button type="button" className="intro-link" onClick={onTour} disabled={leaving}>
            <AppIcon name="book" size={15} strokeWidth={1.7} aria-hidden="true" />
            使用引导
          </button>
        )}
      </div>

      <footer className="intro-foot">
        <span className="intro-colophon">
          有一分证据，说一分话 · 课题调研 · 文献综述 · 论文精读 · 同行评审
        </span>
        <span className="intro-coordinates" aria-hidden="true">
          {issueLabel()} · 典藏学术版
        </span>
      </footer>
    </div>
  )
}
