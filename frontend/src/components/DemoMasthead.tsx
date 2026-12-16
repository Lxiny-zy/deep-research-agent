import { Link, useNavigate, useOutletContext } from 'react-router-dom'
import type { DemoCatalogItem } from '../lib/demoShowcase'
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

export interface DemoMastheadProps {
  items?: DemoCatalogItem[]
  currentSlug?: string
  backTo?: string
  backLabel?: string
}

export function DemoMasthead({
  items,
  currentSlug,
  backTo = '/welcome',
  backLabel = '返回访客首页',
}: DemoMastheadProps) {
  const ctx = useOutletContext<DemoOutletContext | undefined>()
  const navigate = useNavigate()
  const theme = useTheme()
  const isGuest = ctx?.isGuest ?? true

  const handleOpenLogin = () => {
    if (ctx?.openLogin) {
      ctx.openLogin()
    } else {
      navigate('/welcome')
    }
  }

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

  if (!isGuest) {
    const embeddedBackTo = backTo && backTo !== '/welcome' ? backTo : '/'
    const embeddedBackLabel =
      backTo && backTo !== '/welcome' ? backLabel : '返回工作台'

    return (
      <div
        className="demo-masthead is-embedded"
        role="navigation"
        aria-label="公开示范导航"
      >
        <div className="demo-masthead-left">
          <Link to={embeddedBackTo} className="btn btn-secondary btn-sm liquid-pill">
            <AppIcon name="arrow-left" size={13} aria-hidden="true" />
            <span>{embeddedBackLabel}</span>
          </Link>
        </div>
        <div className="demo-masthead-center">
          <span className="demo-readonly-pill">
            <AppIcon name="shield" size={13} aria-hidden="true" />
            公开只读示范 · 真实系统脱敏快照
          </span>
          {switcherNode}
        </div>
      </div>
    )
  }

  return (
    <header className="demo-masthead liquid-pill" aria-label="公开示范导航">
      <div className="demo-masthead-left">
        <Link to="/welcome" className="sidebar-brand liquid-pill">
          <OpticalMark size={18} variant="emblem" />
          <span>Science Research</span>
        </Link>
        <Link to={backTo} className="btn btn-secondary btn-sm liquid-pill">
          <AppIcon name="arrow-left" size={13} aria-hidden="true" />
          <span>{backLabel}</span>
        </Link>
      </div>

      <div className="demo-masthead-center">
        <span className="demo-readonly-pill">
          <AppIcon name="shield" size={13} aria-hidden="true" />
          公开只读示范 · 零费用体验
        </span>
        {switcherNode}
      </div>

      <div className="demo-masthead-right">
        <ThemeSwitch
          variant="icon"
          className="liquid-pill"
          theme={theme.theme}
          onSelect={theme.select}
        />
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={handleOpenLogin}
        >
          <AppIcon name="key" size={14} aria-hidden="true" />
          <span>输入密钥开启课题</span>
        </button>
      </div>
    </header>
  )
}

export default DemoMasthead
