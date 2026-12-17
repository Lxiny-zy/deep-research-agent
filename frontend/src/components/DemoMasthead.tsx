import { useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate, useOutletContext } from 'react-router-dom'
import { seedDemoToWorkbench, type DemoCatalogItem } from '../lib/demoShowcase'
import { useTheme } from '../lib/theme'
import { AppIcon } from './AppIcon'
import { OpticalMark } from './OpticalMark'
import { Select } from './Select'
import ThemeSwitch from './ThemeSwitch'

export interface DemoOutletContext {
  role?: string
  isGuest?: boolean
  openLogin?: () => void
}

export interface DemoSpySection {
  id: string
  label: string
}

export interface DemoMastheadProps {
  items?: DemoCatalogItem[]
  currentSlug?: string
  backTo?: string
  backLabel?: string
  /** Optional ScrollSpy droplet sections rendered in the center pill on /demo */
  sections?: readonly DemoSpySection[]
  activeSectionId?: string
  onSelectSection?: (id: string) => void
  /** Optional active demo item so authenticated CTA can prefill template into workbench */
  templateItem?: Pick<DemoCatalogItem, 'category' | 'query' | 'shortTitle'> | null
}

export function DemoMasthead({
  items,
  currentSlug,
  backTo = '/welcome',
  backLabel = '返回访客首页',
  sections,
  activeSectionId,
  onSelectSection,
  templateItem,
}: DemoMastheadProps) {
  const ctx = useOutletContext<DemoOutletContext | undefined>()
  const navigate = useNavigate()
  const theme = useTheme()
  const isGuest = ctx?.isGuest ?? true
  const spyNavRef = useRef<HTMLElement>(null)
  const [spyThumb, setSpyThumb] = useState<{
    left: number
    width: number
    ready: boolean
  }>({
    left: 0,
    width: 0,
    ready: false,
  })

  const hasSections = Boolean(sections && sections.length > 0)
  const resolvedActiveSectionId = activeSectionId ?? sections?.[0]?.id

  useLayoutEffect(() => {
    if (!hasSections) return
    const nav = spyNavRef.current
    if (!nav) return

    const measure = () => {
      const active = nav.querySelector<HTMLElement>('.demo-spy-btn.is-active')
      if (!active || active.offsetWidth === 0) {
        setSpyThumb((prev) => (prev.ready ? { ...prev, ready: false } : prev))
        return
      }
      const left = active.offsetLeft
      const width = active.offsetWidth
      setSpyThumb((prev) =>
        prev.ready && prev.left === left && prev.width === width
          ? prev
          : { left, width, ready: true },
      )
    }

    measure()

    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure)
      observer.observe(nav)
      const active = nav.querySelector<HTMLElement>('.demo-spy-btn.is-active')
      if (active) observer.observe(active)
    }
    window.addEventListener('resize', measure)

    let cancelled = false
    document.fonts?.ready?.then(() => {
      if (!cancelled) measure()
    })

    return () => {
      cancelled = true
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [hasSections, resolvedActiveSectionId, sections])

  const handleOpenLogin = () => {
    if (ctx?.openLogin) {
      ctx.openLogin()
    } else {
      navigate('/welcome')
    }
  }

  const workbenchHome = ctx?.role === 'reader' ? '/history' : '/'
  const useWorkbenchBack = !isGuest && (!backTo || backTo === '/welcome')
  const resolvedBackTo = useWorkbenchBack ? workbenchHome : backTo || '/welcome'
  const resolvedBackLabel = useWorkbenchBack ? '返回工作台' : backLabel || '返回访客首页'

  const showSwitcher = Boolean(items && items.length > 0 && currentSlug)

  const switcherNode = showSwitcher ? (
    <div className="demo-switcher-select">
      <Select
        aria-label="切换示范课题"
        size="sm"
        value={currentSlug!}
        onChange={(event) => navigate(`/demo/${event.target.value}`)}
        options={items!.map((item) => ({
          value: item.slug,
          label: item.shortTitle,
          meta: item.categoryLabel,
        }))}
      />
    </div>
  ) : null

  return (
    <header className="demo-masthead liquid-pill" aria-label="公开示范导航">
      <div className="demo-masthead-left">
        <Link to={isGuest ? '/welcome' : workbenchHome} className="sidebar-brand liquid-pill">
          <OpticalMark size={18} variant="emblem" />
          <span>Science Research</span>
        </Link>
        <Link to={resolvedBackTo} className="btn btn-secondary btn-sm liquid-pill">
          <AppIcon name="arrow-left" size={13} aria-hidden="true" />
          <span>{resolvedBackLabel}</span>
        </Link>
      </div>

      <div className="demo-masthead-center">
        {sections && sections.length > 0 ? (
          <nav ref={spyNavRef} className="demo-spy-nav" aria-label="展厅章节锚点">
            <span
              className="demo-spy-thumb"
              style={{
                width: `${spyThumb.width}px`,
                transform: `translate3d(${spyThumb.left}px, 0, 0)`,
                opacity: spyThumb.ready ? 1 : 0,
              }}
              aria-hidden="true"
            />
            {sections.map((sec) => {
              const isActive = sec.id === resolvedActiveSectionId
              return (
                <button
                  key={sec.id}
                  type="button"
                  className={`demo-spy-btn${isActive ? ' is-active' : ''}`}
                  aria-current={isActive ? 'true' : undefined}
                  onClick={() => onSelectSection?.(sec.id)}
                >
                  {sec.label}
                </button>
              )
            })}
          </nav>
        ) : (
          <>
            <span className="demo-readonly-pill">
              <AppIcon name="shield" size={13} aria-hidden="true" />
              {isGuest ? '公开只读示范 · 零额度体验' : '公开只读示范 · 真实脱敏快照'}
            </span>
            {switcherNode}
          </>
        )}
      </div>

      <div className="demo-masthead-right">
        <ThemeSwitch
          variant="icon"
          className="liquid-pill"
          theme={theme.theme}
          onSelect={theme.select}
        />
        {isGuest ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={handleOpenLogin}
          >
            <AppIcon name="key" size={14} aria-hidden="true" />
            <span>输入密钥开启课题</span>
          </button>
        ) : templateItem && ctx?.role !== 'reader' ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => navigate(seedDemoToWorkbench(templateItem, ctx?.role))}
          >
            <AppIcon name="sparkles" size={14} aria-hidden="true" />
            <span>以此立题进工作台</span>
          </button>
        ) : (
          <Link to={workbenchHome} className="btn btn-primary btn-sm">
            <span>返回研究工作台</span>
            <AppIcon name="arrow-right" size={14} aria-hidden="true" />
          </Link>
        )}
      </div>
    </header>
  )
}

export default DemoMasthead
