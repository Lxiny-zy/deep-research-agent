import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ConfirmProvider } from './components/ConfirmDialog'
import DynamicResearchIsland from './components/DynamicResearchIsland'
import LoginGate from './components/LoginGate'
import { OpticalMark } from './components/OpticalMark'
import ThemeSwitch from './components/ThemeSwitch'
import { ToastProvider } from './components/ToastProvider'
import { AppIcon, type AppIconName } from './components/AppIcon'
import {
  ApiError,
  clearApiKey,
  clearWorkspaceState,
  getApiKey,
  getApiKeyStorage,
  getConfig,
  setViewerRole,
} from './api/client'
import { useRouteFocus } from './hooks/useRouteFocus'
import { useSpecularRim } from './hooks/useSpecularRim'
import { hasSeenIntro, hasSeenTour, markIntroSeen, markTourSeen } from './lib/onboarding'
import { PAGE_META, pageKey, type PageKey } from './lib/pageMeta'
import { prefetchPage, prefetchPagesWhenIdle, prefetchPath, type PageModuleKey } from './lib/routeModules'
import { useTheme } from './lib/theme'

const WelcomePage = lazy(() => import('./components/WelcomePage'))
const GuestShowcase = lazy(() => import('./components/GuestShowcase'))
const OnboardingTour = lazy(() => import('./components/OnboardingTour'))
const CommandPalette = lazy(() => import('./components/CommandPalette'))

type Role = 'admin' | 'researcher' | 'reader'

interface NavItem {
  to: string
  label: string
  page: PageKey
  icon: AppIconName
  end?: boolean
  roles: Role[]
}

const WORKSPACE_NAV: NavItem[] = [
  {
    to: '/',
    label: '工作台',
    page: 'home',
    icon: 'flask',
    end: true,
    roles: ['admin', 'researcher'],
  },
  { to: '/qa', label: '学术问答', page: 'qa', icon: 'chat', roles: ['admin', 'researcher'] },
  {
    to: '/history',
    label: '任务记录',
    page: 'history',
    icon: 'history',
    roles: ['admin', 'researcher', 'reader'],
  },
  {
    to: '/library',
    label: '资料库',
    page: 'library',
    icon: 'library',
    roles: ['admin', 'researcher', 'reader'],
  },
]

const ADVANCED_NAV: NavItem[] = [
  { to: '/agents', label: '角色与模型', page: 'agents', icon: 'users', roles: ['admin'] },
  { to: '/settings', label: '设置', page: 'tools', icon: 'settings', roles: ['admin'] },
]

const PAGE_TITLE: [RegExp, string][] = [
  [/^\/$/, '工作台'],
  [/^\/demo/, '公开示范展厅'],
  [/^\/runs\/[^/]+\/read/, '文献精读'],
  [/^\/runs\//, '任务详情'],
  [/^\/history/, '任务记录'],
  [/^\/qa/, '学术问答'],
  [/^\/library/, '资料库'],
  [/^\/agents/, '角色与模型'],
  [/^\/settings/, '设置'],
]

const DEFAULT_TITLE = 'Science Research · 实证研究工作台'

const ROLE_LABEL: Record<Role, string> = {
  admin: '管理员',
  researcher: '研究者',
  reader: '访客',
}

export default function App() {
  const queryClient = useQueryClient()
  const [role, setRole] = useState<Role>('reader')
  const [showLogin, setShowLogin] = useState(false)
  const [authStatus, setAuthStatus] = useState<'checking' | 'guest' | 'verified' | 'error'>(
    'checking',
  )
  const [authError, setAuthError] = useState('')
  const [authAttempt, setAuthAttempt] = useState(0)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const isPublicDemoRoute =
    location.pathname === '/demo' || location.pathname.startsWith('/demo/')
  const isPublicDemoRef = useRef(isPublicDemoRoute)
  isPublicDemoRef.current = isPublicDemoRoute
  const [introEligible] = useState(
    () => !hasSeenIntro() && (location.pathname === '/' || location.pathname === '/welcome'),
  )
  const [introDone, setIntroDone] = useState(hasSeenIntro)
  const [dismissedWelcomeKey, setDismissedWelcomeKey] = useState<string | null>(null)
  const [introLeaving, setIntroLeaving] = useState(false)
  const [showTour, setShowTour] = useState(
    () =>
      hasSeenIntro() &&
      !hasSeenTour() &&
      !(location.pathname === '/demo' || location.pathname.startsWith('/demo/')),
  )
  const mastheadRef = useRef<HTMLElement>(null)
  const mainColumnRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const mobileMenuBtnRef = useRef<HTMLButtonElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const [thumb, setThumb] = useState<{
    left: number
    width: number
    ready: boolean
    animate: boolean
  }>({
    left: 0,
    width: 0,
    ready: false,
    animate: false,
  })
  const outletContext = useMemo(
    () => ({
      role,
      isGuest: authStatus !== 'verified',
      openLogin: () => {
        markIntroSeen()
        setIntroDone(true)
        setShowLogin(true)
      },
    }),
    [role, authStatus],
  )
  const theme = useTheme()
  // 直达 /runs/*、/qa/*、/history 等深链时零遮挡直进正文；仅根路径首次造访或显式访问 /welcome 展示扉页
  const showIntro =
    (location.pathname === '/welcome' && dismissedWelcomeKey !== location.key) ||
    (introEligible && location.pathname === '/' && !introDone)

  useEffect(() => {
    if (location.pathname !== '/welcome' && dismissedWelcomeKey !== null) {
      setDismissedWelcomeKey(null)
    }
  }, [location.pathname, dismissedWelcomeKey])

  // 全局挂载单委托 60fps 镜面边线追光，自动赋能全站所有 .specular-card
  useSpecularRim({
    enabled: authStatus === 'verified' || authStatus === 'guest' || isPublicDemoRoute,
  })

  const closeTour = () => {
    markTourSeen()
    setShowTour(false)
  }
  const exploreDemo = () => {
    markIntroSeen()
    if (showTour) markTourSeen()
    setDismissedWelcomeKey(location.key)
    setIntroLeaving(false)
    setIntroDone(true)
    setShowTour(false)
    setShowLogin(false)
    navigate('/demo')
  }
  const enterWorkspace = () => (authStatus === 'verified' ? navigate('/') : setShowLogin(true))
  const finishIntro = () => {
    markIntroSeen()
    setDismissedWelcomeKey(location.key)
    setIntroLeaving(false)
    setIntroDone(true)
    if (location.pathname === '/welcome') {
      navigate(role === 'reader' ? '/history' : '/')
    }
    if (!hasSeenTour()) setShowTour(true)
  }
  const tour =
    showTour && !showLogin ? (
      <Suspense fallback={null}>
        <OnboardingTour
          onClose={closeTour}
          onExploreDemo={exploreDemo}
          onComplete={() => {
            markIntroSeen()
            setIntroDone(true)
            closeTour()
            enterWorkspace()
          }}
        />
      </Suspense>
    ) : null
  const keyStatus = {
    local: '密钥已记住',
    session: '仅本次会话',
    memory: '仅当前页面',
    none: '无需密钥',
  }[getApiKeyStorage()]

  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === 'dr_api_key' || event.key === null) {
        clearWorkspaceState()
        queryClient.clear()
        setPaletteOpen(false)
        setAuthStatus('checking')
        setAuthAttempt((attempt) => attempt + 1)
      }
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [queryClient])

  useEffect(() => {
    setMobileOpen(false)
  }, [location.pathname])

  // 全局 ⌘K / Ctrl+K 呼出或收起 Spotlight 命令面板
  useEffect(() => {
    if (authStatus !== 'verified') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        if (showIntro || showLogin || showTour) return
        if (document.querySelector('[aria-modal="true"]:not(.spotlight-dialog)')) return
        event.preventDefault()
        setMobileOpen(false)
        window.dispatchEvent(new Event('dr:close-popovers'))
        setPaletteOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [authStatus, showIntro, showLogin, showTour])

  // 测量中央液态玻璃导航轨的激活项几何，驱动弹簧水滴滑块（liquid-thumb）
  useLayoutEffect(() => {
    if (authStatus !== 'verified') return
    const nav = navRef.current
    if (!nav) return

    const measure = () => {
      const active = nav.querySelector<HTMLElement>('.sidebar-link.active')
      if (!active || active.offsetWidth === 0) {
        setThumb((prev) => (prev.ready ? { ...prev, ready: false, animate: false } : prev))
        return
      }
      const left = active.offsetLeft
      const width = active.offsetWidth
      setThumb((prev) =>
        prev.ready && prev.left === left && prev.width === width
          ? prev
          : { left, width, ready: true, animate: prev.ready },
      )
    }

    measure()

    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure)
      observer.observe(nav)
      const active = nav.querySelector<HTMLElement>('.sidebar-link.active')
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
  }, [authStatus, location.pathname, role])

  useEffect(() => {
    const tourBlocksShell = showTour && !showIntro
    const el = mainColumnRef.current
    if (el && 'inert' in el) {
      el.inert = mobileOpen || paletteOpen || showLogin || tourBlocksShell
    }
    const mastheadEl = mastheadRef.current
    if (mastheadEl && 'inert' in mastheadEl) {
      mastheadEl.inert = paletteOpen || showLogin || tourBlocksShell
    }
  }, [authStatus, mobileOpen, paletteOpen, showLogin, showTour, showIntro])

  const routeAnnouncement = useRouteFocus(mainRef, { paused: mobileOpen || paletteOpen })

  useEffect(() => {
    if (!mobileOpen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const drawer = document.querySelector<HTMLElement>('.dock-drawer')
    const firstLink = drawer?.querySelector<HTMLElement>('a[href], button:not(:disabled)')
    firstLink?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileOpen(false)
        mobileMenuBtnRef.current?.focus()
        return
      }
      if (event.key === 'Tab') {
        const dock = document.querySelector<HTMLElement>('.editorial-masthead')
        if (!dock) return
        const focusables = Array.from(
          dock.querySelectorAll<HTMLElement>(
            'a[href], button:not(:disabled), [tabindex="0"]',
          ),
        ).filter(
          (node) =>
            getComputedStyle(node).display !== 'none' &&
            getComputedStyle(node).visibility !== 'hidden',
        )
        if (focusables.length === 0) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (
          event.shiftKey &&
          (document.activeElement === first || !dock.contains(document.activeElement))
        ) {
          event.preventDefault()
          last.focus()
        } else if (
          !event.shiftKey &&
          (document.activeElement === last || !dock.contains(document.activeElement))
        ) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey)
    // 抽屉只在窄屏可见；拉宽窗口后按钮与遮罩隐藏，必须同时解除主区 inert
    const narrow = window.matchMedia?.('(max-width: 960px)')
    const onViewport = (event: MediaQueryListEvent) => {
      if (!event.matches) setMobileOpen(false)
    }
    narrow?.addEventListener?.('change', onViewport)
    return () => {
      document.body.style.overflow = prevOverflow
      document.removeEventListener('keydown', onKey)
      narrow?.removeEventListener?.('change', onViewport)
    }
  }, [mobileOpen])

  useEffect(() => {
    const onUnauthorized = () => {
      clearApiKey()
      queryClient.clear()
      setPaletteOpen(false)
      setAuthError('')
      setAuthStatus('guest')
      if (!isPublicDemoRef.current) setShowLogin(true)
    }
    window.addEventListener('dr:unauthorized', onUnauthorized)
    return () => window.removeEventListener('dr:unauthorized', onUnauthorized)
  }, [queryClient])

  useEffect(() => {
    const controller = new AbortController()
    const key = getApiKey()

    setAuthStatus('checking')
    getConfig(controller.signal)
      .then((config) => {
        if (controller.signal.aborted) return
        const nextRole: Role = (config.access?.role as Role | undefined) ?? 'admin'
        setRole(nextRole)
        setViewerRole(nextRole)
        setAuthError('')
        setAuthStatus('verified')
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (error instanceof ApiError && error.status === 401) {
          clearApiKey()
          queryClient.clear()
          setPaletteOpen(false)
          setAuthError('')
          setAuthStatus('guest')
          setShowLogin(Boolean(key) && !isPublicDemoRef.current)
          return
        }
        setAuthError(error instanceof Error ? error.message : '无法连接服务端')
        setAuthStatus('error')
      })
    return () => controller.abort()
  }, [authAttempt, queryClient])

  const retryAuth = () => {
    setAuthError('')
    setAuthStatus('checking')
    setAuthAttempt((attempt) => attempt + 1)
  }

  const onAuthenticated = () => {
    queryClient.clear()
    setShowLogin(false)
    if (location.pathname === '/welcome' && getApiKey()) navigate('/')
    retryAuth()
  }

  // 扉页显示期间立即预热工作台首页分包，确保掀幕与切入零网络等待
  useEffect(() => {
    if (authStatus === 'verified' && showIntro && role !== 'reader') {
      prefetchPage('home')
    }
  }, [authStatus, showIntro, role])

  // 进入工作区后，空闲时预取常用页面分包（任务页最常由提交与记录跳转进入，排第一）
  useEffect(() => {
    if (authStatus !== 'verified') return
    const keys: PageModuleKey[] =
      role === 'reader'
        ? ['run', 'history', 'library']
        : ['home', 'run', 'qa', 'history', 'library']
    return prefetchPagesWhenIdle(keys)
  }, [authStatus, role])

  const documentTitle = PAGE_TITLE.find(([pattern]) => pattern.test(location.pathname))?.[1]
  useEffect(() => {
    document.title = documentTitle ? `${documentTitle} · Science Research` : DEFAULT_TITLE
  }, [documentTitle])

  if (isPublicDemoRoute && authStatus !== 'verified') {
    return (
      <ToastProvider>
        <ConfirmProvider>
          <div className="app-shell is-public-demo">
            <a className="skip-link" href="#workspace-main">
              跳到页面内容
            </a>
            <main className="main-content" id="workspace-main" tabIndex={-1} ref={mainRef}>
              <Outlet context={outletContext} />
            </main>
            {tour}
            {showLogin && (
              <LoginGate
                onClose={() => setShowLogin(false)}
                onAuthenticated={onAuthenticated}
                onExploreDemo={() => setShowLogin(false)}
              />
            )}
          </div>
        </ConfirmProvider>
      </ToastProvider>
    )
  }

  if (authStatus === 'checking') {
    return (
      <main className="boot-screen">
        <div className="boot-card">
          <div className="boot-mark" aria-hidden="true">
            <OpticalMark size={36} active />
          </div>
          <div className="boot-copy">
            <span className="boot-eyebrow">循证研究工作台</span>
            <span className="boot-kicker">Science Research</span>
            <p>正在连接研究工作台服务…</p>
          </div>
          <div className="boot-status">
            <AppIcon name="loader" size={15} className="spin" aria-label="正在连接" />
            <span aria-hidden="true">正在建立连接</span>
          </div>
        </div>
      </main>
    )
  }

  if (authStatus === 'error') {
    return (
      <main className="boot-screen boot-screen-error" role="alert">
        <div className="boot-card">
          <div className="boot-mark" aria-hidden="true">
            <AppIcon name="circle-x" size={26} />
          </div>
          <div className="boot-copy">
            <span className="boot-eyebrow">服务连接提示</span>
            <span className="boot-kicker">无法连接服务端</span>
            <p>{authError || '请确认后端服务已启动后再试'}</p>
          </div>
          <button type="button" className="btn btn-primary" onClick={retryAuth}>
            <AppIcon name="refresh" size={15} aria-hidden="true" />
            重试
          </button>
        </div>
      </main>
    )
  }

  if (authStatus === 'guest') {
    return (
      <div className="guest-landing">
        <Suspense fallback={null}>
          <WelcomePage
            onEnter={() => {
              markIntroSeen()
              setIntroDone(true)
              enterWorkspace()
            }}
            onTour={() => setShowTour(true)}
            onExploreDemo={() => navigate('/demo')}
            scrollable
            onScrollToShowcase={() =>
              document.getElementById('guest-showcase')?.scrollIntoView({ behavior: 'smooth' })
            }
            theme={theme.theme}
            onSelectTheme={theme.select}
            onToggleTheme={theme.cycle}
            dark={theme.dark}
            reveal={false}
            held={showLogin}
          />
        </Suspense>
        <div id="guest-showcase">
          <Suspense fallback={null}>
            <GuestShowcase
              theme={theme.theme}
              dark={theme.dark}
              onSelectTheme={theme.select}
              onOpenLogin={() => {
                markIntroSeen()
                setIntroDone(true)
                setShowLogin(true)
              }}
              onOpenDemo={(slug) => navigate(slug ? `/demo/${slug}` : '/demo')}
            />
          </Suspense>
        </div>
        {tour}
        {showLogin && (
          <LoginGate
            onClose={() => setShowLogin(false)}
            onAuthenticated={onAuthenticated}
            onExploreDemo={() => {
              setShowLogin(false)
              navigate('/demo')
            }}
          />
        )}
      </div>
    )
  }

  const titleEntry = PAGE_TITLE.find(([pattern]) => pattern.test(location.pathname))
  const pageTitle = titleEntry?.[1] ?? 'Science Research'
  const pageMeta = PAGE_META[pageKey(location.pathname)]
  const roleCn = ROLE_LABEL[role]
  const identity = getApiKeyStorage() === 'none' ? '本地研究者' : roleCn
  const visible = (items: NavItem[]) => items.filter((item) => item.roles.includes(role))
  const workspaceLinks = visible(WORKSPACE_NAV)
  const advancedLinks = visible(ADVANCED_NAV)
  const forbidden =
    !isPublicDemoRoute &&
    ((role !== 'admin' && ['/settings', '/agents'].includes(location.pathname)) ||
      (role === 'reader' &&
        (location.pathname === '/' ||
          location.pathname === '/welcome' ||
          location.pathname.startsWith('/qa'))))
  const wide =
    location.pathname.startsWith('/runs/') ||
    location.pathname.startsWith('/qa') ||
    isPublicDemoRoute
  const shellClass = ['app-shell', mobileOpen ? 'is-mobile-open' : ''].filter(Boolean).join(' ')

  const renderNavLink = (item: NavItem) => (
    <NavLink
      key={item.to}
      to={item.to}
      end={item.end}
      className={({ isActive }) =>
        `sidebar-link${isActive || (item.to === '/' && location.pathname === '/welcome') ? ' active' : ''}`
      }
      title={PAGE_META[item.page].note}
      onPointerEnter={() => prefetchPath(item.to)}
      onFocus={() => prefetchPath(item.to)}
    >
      <AppIcon name={item.icon} size={14} strokeWidth={1.75} aria-hidden="true" />
      <span className="sidebar-link-label">
        <span className="sidebar-link-text">{item.label}</span>
        <small className="sidebar-link-index">§ {PAGE_META[item.page].section}</small>
      </span>
    </NavLink>
  )

  const introStage = showIntro ? (introLeaving ? 'revealing' : 'covered') : undefined

  return (
    <ToastProvider>
      <ConfirmProvider>
        <div className={shellClass} data-intro-stage={introStage}>
          <a className="skip-link" href="#workspace-main">
            跳到页面内容
          </a>

          <header className="editorial-masthead sidebar" ref={mastheadRef} aria-label="主导航栏">
            <NavLink
              to={role === 'reader' ? '/history' : '/'}
              className="sidebar-brand liquid-pill"
              aria-label={role === 'reader' ? 'Science Research 任务记录' : 'Science Research 首页'}
            >
              <span className="sidebar-logo" aria-hidden="true">
                <OpticalMark size={18} variant="emblem" />
              </span>
              <span className="dock-brand-name">Science Research</span>
            </NavLink>

            <span className="dock-mobile-title liquid-pill" aria-hidden="true">
              <small>§ {pageMeta.section}</small>
              <span>{pageTitle}</span>
            </span>

            <div className="dock-drawer">
              <nav
                ref={navRef}
                className="sidebar-nav liquid-pill liquid-track"
                aria-label="主导航"
              >
                <span
                  className={`liquid-thumb${thumb.ready ? ' is-visible' : ''}${thumb.animate ? ' is-animated' : ''}`}
                  style={
                    thumb.width > 0
                      ? {
                          transform: `translate3d(${thumb.left}px, 0, 0)`,
                          width: `${thumb.width}px`,
                        }
                      : undefined
                  }
                  aria-hidden="true"
                />
                {workspaceLinks.map(renderNavLink)}
                {advancedLinks.length > 0 && <span className="dock-nav-sep" aria-hidden="true" />}
                {advancedLinks.map(renderNavLink)}
              </nav>

              <div className="dock-drawer-foot">
                <ThemeSwitch
                  className="dock-drawer-themes"
                  theme={theme.theme}
                  onSelect={theme.select}
                />

                <button
                  type="button"
                  className={`sidebar-link${isPublicDemoRoute ? ' active' : ''}`}
                  onClick={() => {
                    setMobileOpen(false)
                    navigate('/demo')
                  }}
                >
                  <AppIcon name="sparkles" size={15} strokeWidth={1.7} aria-hidden="true" />
                  <span className="sidebar-link-label">
                    <span className="sidebar-link-text">公开示范</span>
                  </span>
                </button>

                <button
                  type="button"
                  className="sidebar-link"
                  onClick={() => {
                    setMobileOpen(false)
                    navigate('/welcome')
                  }}
                >
                  <AppIcon name="orbit" size={15} strokeWidth={1.7} aria-hidden="true" />
                  <span className="sidebar-link-label">
                    <span className="sidebar-link-text">欢迎扉页</span>
                  </span>
                </button>

                <button
                  type="button"
                  className="sidebar-link"
                  onClick={() => {
                    setMobileOpen(false)
                    setShowTour(true)
                  }}
                >
                  <AppIcon name="help" size={15} strokeWidth={1.7} aria-hidden="true" />
                  <span className="sidebar-link-label">
                    <span className="sidebar-link-text">使用引导</span>
                  </span>
                </button>
              </div>
            </div>

            <div className="dock-utilities">
              <DynamicResearchIsland enabled={authStatus === 'verified'} />

              <button
                type="button"
                className="dock-search-btn liquid-pill"
                onClick={() => {
                  setMobileOpen(false)
                  setPaletteOpen(true)
                }}
                aria-label="全局搜索与命令"
                aria-keyshortcuts="Control+K Meta+K"
                aria-haspopup="dialog"
                title="全局搜索与命令 (Ctrl+K)"
              >
                <AppIcon name="search" size={14} strokeWidth={1.8} aria-hidden="true" />
                <span className="dock-search-label" aria-hidden="true">
                  搜索
                </span>
                <kbd className="dock-search-kbd" aria-hidden="true">
                  ⌘K
                </kbd>
              </button>

              <ThemeSwitch
                variant="icon"
                className="liquid-pill"
                theme={theme.theme}
                onSelect={theme.select}
              />

              <button
                type="button"
                className="glass-icon-btn liquid-pill dock-desktop-only"
                onClick={() => navigate('/demo')}
                onPointerEnter={() => prefetchPage('demo')}
                onFocus={() => prefetchPage('demo')}
                aria-label="公开示范"
                title="公开示范"
              >
                <AppIcon name="sparkles" size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="glass-icon-btn liquid-pill dock-desktop-only"
                onClick={() => navigate('/welcome')}
                aria-label="欢迎扉页"
                title="欢迎扉页"
              >
                <AppIcon name="orbit" size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="glass-icon-btn liquid-pill dock-desktop-only"
                onClick={() => setShowTour(true)}
                aria-label="使用引导"
                title="使用引导"
              >
                <AppIcon name="help" size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="identity-chip liquid-pill"
                onClick={() => setShowLogin(true)}
                title={`访问密钥：${keyStatus}`}
                aria-label={`当前身份：${identity}，管理访问密钥`}
              >
                <span className="identity-avatar" aria-hidden="true">
                  <AppIcon name="user" size={13} strokeWidth={1.85} />
                </span>
                <span className="identity-text">
                  <strong>{identity}</strong>
                </span>
              </button>

              <button
                ref={mobileMenuBtnRef}
                type="button"
                className="glass-icon-btn liquid-pill mobile-menu-button"
                aria-label={mobileOpen ? '关闭导航' : '打开导航'}
                aria-expanded={mobileOpen}
                onClick={() => setMobileOpen((open) => !open)}
              >
                <AppIcon name={mobileOpen ? 'x' : 'menu'} size={16} aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="sidebar-scrim" onClick={() => setMobileOpen(false)} aria-hidden="true" />

          <div className="main-column" ref={mainColumnRef}>
            <main className="main-content" id="workspace-main" tabIndex={-1} ref={mainRef}>
              <p className="sr-only" aria-live="polite" aria-atomic="true">
                {routeAnnouncement}
              </p>
              <div className={`content-area${wide ? ' is-wide' : ''}`}>
                {forbidden ? (
                  <section className="panel permission-state" role="status">
                    <span className="permission-state-badge" aria-hidden="true">
                      <AppIcon name="lock" size={20} strokeWidth={1.7} />
                    </span>
                    <span className="atelier-kicker" aria-hidden="true">
                      § 权限提示
                    </span>
                    <h1>当前身份没有此操作权限</h1>
                    <p className="hint">
                      可以查看你有权访问的任务记录，或使用管理员分配的密钥切换身份。
                    </p>
                    <NavLink className="btn btn-secondary" to="/history">
                      查看任务记录
                    </NavLink>
                  </section>
                ) : (
                  <Outlet context={outletContext} />
                )}
              </div>
            </main>
          </div>

          {paletteOpen && (
            <Suspense fallback={null}>
              <CommandPalette
                open={paletteOpen}
                onClose={() => setPaletteOpen(false)}
                role={role}
                theme={theme.theme}
                onSelectTheme={theme.select}
                onOpenTour={() => setShowTour(true)}
              />
            </Suspense>
          )}

          {showIntro && (
            <Suspense fallback={null}>
              <WelcomePage
                onEnter={finishIntro}
                onTour={() => setShowTour(true)}
                onExploreDemo={exploreDemo}
                onLeavingChange={setIntroLeaving}
                theme={theme.theme}
                onSelectTheme={theme.select}
                onToggleTheme={theme.cycle}
                dark={theme.dark}
                held={showLogin || showTour}
              />
            </Suspense>
          )}
          {tour}
          {showLogin && (
            <LoginGate
              onClose={() => setShowLogin(false)}
              onAuthenticated={onAuthenticated}
              onExploreDemo={exploreDemo}
            />
          )}
        </div>
      </ConfirmProvider>
    </ToastProvider>
  )
}
