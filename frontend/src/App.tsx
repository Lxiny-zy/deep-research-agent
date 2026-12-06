import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ConfirmProvider } from './components/ConfirmDialog'
import LoginGate from './components/LoginGate'
import { OpticalMark } from './components/OpticalMark'
import { ToastProvider } from './components/ToastProvider'

const WelcomePage = lazy(() => import('./components/WelcomePage'))
const OnboardingTour = lazy(() => import('./components/OnboardingTour'))
import { PAGE_META, pageKey, type PageKey } from './lib/pageMeta'
import { hasSeenIntro, hasSeenTour, markIntroSeen, markTourSeen } from './lib/onboarding'
import { AppIcon, type AppIconName } from './components/AppIcon'
import {
  ApiError,
  clearApiKey,
  clearWorkspaceState,
  getApiKey,
  getApiKeyStorage,
  getConfig,
  listRuns,
} from './api/client'
import { recentEntry } from './lib/recentEntry'
import { THEME_OPTIONS, useTheme } from './lib/theme'
import { useRouteFocus } from './hooks/useRouteFocus'
import { prefetchPagesWhenIdle, prefetchPath, type PageModuleKey } from './lib/routeModules'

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
  [/^\/$/, '科研工作台'],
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

const RECENT_STATUS: Record<string, string> = {
  pending: '排队中',
  running: '进行中',
  done: '已完成',
  needs_review: '待复核',
  error: '出错',
  cancelled: '已取消',
}

const THEME_LABEL = {
  light: '宣石',
  sepia: '暖羊皮',
  dark: '黑曜',
} as const

function recentDate(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getMonth() + 1}/${date.getDate()}`
}

function buttonOrigin(target: HTMLElement) {
  const rect = target.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

function RecentRunsPopover({ enabled }: { enabled: boolean }) {
  const location = useLocation()
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const [opened, setOpened] = useState(false)
  const [idleReady, setIdleReady] = useState(false)

  // 进入工作台后在空闲时静默预取近期任务，以实时展示后台活跃任务数，同时不阻塞首屏挂载
  useEffect(() => {
    if (!enabled || idleReady) return
    const timer = window.setTimeout(() => {
      setIdleReady(true)
    }, 320)
    return () => window.clearTimeout(timer)
  }, [enabled, idleReady])

  const recent = useQuery({
    queryKey: ['runs', { limit: 6, sidebar: true }],
    queryFn: ({ signal }) => listRuns({ limit: 6 }, signal),
    enabled: enabled && (opened || idleReady),
    staleTime: 15_000,
    refetchInterval: (query) => {
      const list = Array.isArray(query.state.data) ? query.state.data : []
      return list.some((item) => item.status === 'running' || item.status === 'pending')
        ? 10_000
        : false
    },
  })
  const items = Array.isArray(recent.data) ? recent.data : []
  const runningCount = items.filter((item) => item.status === 'running').length

  useEffect(() => {
    if (detailsRef.current) detailsRef.current.open = false
    setOpened(false)
  }, [location.pathname])

  useEffect(() => {
    if (!opened) return
    const onPointerDown = (event: PointerEvent) => {
      const node = detailsRef.current
      if (!node?.open) return
      if (event.target instanceof Node && !node.contains(event.target)) {
        node.open = false
        setOpened(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && detailsRef.current?.open) {
        detailsRef.current.open = false
        setOpened(false)
        detailsRef.current.querySelector<HTMLElement>('summary')?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [opened])

  return (
    <details
      className="dock-recent"
      ref={detailsRef}
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary className="dock-pill-btn dock-recent-trigger" title="最近研究任务">
        <AppIcon name="clock" size={14} strokeWidth={1.7} aria-hidden="true" />
        <span>最近</span>
        {runningCount > 0 && (
          <>
            <i className="dock-live-dot" aria-hidden="true" />
            <span className="dock-running-count" aria-label={`${runningCount} 项进行中`}>
              {runningCount}
            </span>
          </>
        )}
      </summary>
      <div className="dock-recent-menu">
        <div className="dock-recent-head">
          <span>最近研究任务</span>
          <Link to="/history" className="dock-recent-all">
            全部记录
          </Link>
        </div>
        <div className="sidebar-recent">
          {items.length === 0 && (
            <span className="sidebar-recent-empty">
              {recent.isLoading ? '加载中…' : '暂无近期任务'}
            </span>
          )}
          {items.map((run) => {
            const entry = recentEntry(run.query)
            return (
              <NavLink
                key={run.id}
                to={`/runs/${run.id}`}
                title={run.query}
                className={location.pathname === `/runs/${run.id}` ? 'active' : ''}
                onPointerEnter={() => prefetchPath(`/runs/${run.id}`)}
                onFocus={() => prefetchPath(`/runs/${run.id}`)}
              >
                <span className="sidebar-recent-title">{entry.title}</span>
                <span className="sidebar-recent-meta">
                  <i className={`sidebar-recent-dot is-${run.status}`} aria-hidden="true" />
                  <span>{RECENT_STATUS[run.status] ?? run.status}</span>
                  {entry.source && <> · {entry.source}</>}
                  {run.created_at && <> · {recentDate(run.created_at)}</>}
                </span>
              </NavLink>
            )
          })}
        </div>
      </div>
    </details>
  )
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
  const [introDone, setIntroDone] = useState(hasSeenIntro)
  const [introLeaving, setIntroLeaving] = useState(false)
  const [showTour, setShowTour] = useState(() => hasSeenIntro() && !hasSeenTour())
  const mainColumnRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const mobileMenuBtnRef = useRef<HTMLButtonElement>(null)
  const outletContext = useMemo(() => ({ role }), [role])
  const theme = useTheme()
  const location = useLocation()
  const navigate = useNavigate()

  const closeTour = () => {
    markTourSeen()
    setShowTour(false)
  }
  const enterWorkspace = () => (authStatus === 'verified' ? navigate('/') : setShowLogin(true))
  const finishIntro = () => {
    markIntroSeen()
    setIntroLeaving(false)
    setIntroDone(true)
    if (location.pathname === '/welcome') navigate('/')
    if (!hasSeenTour()) setShowTour(true)
  }
  const tour =
    showTour && !showLogin ? (
      <Suspense fallback={null}>
        <OnboardingTour
          onClose={closeTour}
          onComplete={() => {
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

  useEffect(() => {
    const el = mainColumnRef.current
    if (el && 'inert' in el) {
      el.inert = mobileOpen
    }
  }, [mobileOpen])

  const routeAnnouncement = useRouteFocus(mainRef, { paused: mobileOpen })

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
        const dock = document.querySelector<HTMLElement>('.celestial-dock')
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
      setAuthError('')
      setAuthStatus('guest')
      setShowLogin(true)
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
        setRole((config.access?.role as Role | undefined) ?? 'admin')
        setAuthError('')
        setAuthStatus('verified')
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (error instanceof ApiError && error.status === 401) {
          clearApiKey()
          queryClient.clear()
          setAuthError('')
          setAuthStatus('guest')
          setShowLogin(Boolean(key))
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

  // 进入工作区后，空闲时预取常用页面分包（任务页最常由提交与记录跳转进入，排第一）
  useEffect(() => {
    if (authStatus !== 'verified') return
    const keys: PageModuleKey[] =
      role === 'reader' ? ['run', 'history', 'library'] : ['run', 'qa', 'history', 'library']
    return prefetchPagesWhenIdle(keys)
  }, [authStatus, role])

  const documentTitle = PAGE_TITLE.find(([pattern]) => pattern.test(location.pathname))?.[1]
  useEffect(() => {
    document.title = documentTitle ? `${documentTitle} · Science Research` : DEFAULT_TITLE
  }, [documentTitle])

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
      <>
        <Suspense fallback={null}>
          <WelcomePage
            onEnter={() => {
              markIntroSeen()
              setIntroDone(true)
              enterWorkspace()
            }}
            onTour={() => setShowTour(true)}
            onToggleTheme={theme.toggle}
            dark={theme.dark}
            reveal={false}
            held={showLogin}
          />
        </Suspense>
        {tour}
        {showLogin && (
          <LoginGate onClose={() => setShowLogin(false)} onAuthenticated={onAuthenticated} />
        )}
      </>
    )
  }

  const titleEntry = PAGE_TITLE.find(([pattern]) => pattern.test(location.pathname))
  const pageTitle = titleEntry?.[1] ?? 'Science Research'
  const pageMeta = PAGE_META[pageKey(location.pathname)]
  // 直达 /runs/*、/qa/*、/history 等深链时零遮挡直进正文；仅根路径首次造访或显式访问 /welcome 展示扉页
  const showIntro = location.pathname === '/welcome' || (location.pathname === '/' && !introDone)
  const roleCn = ROLE_LABEL[role]
  const identity = getApiKeyStorage() === 'none' ? '本地研究者' : roleCn
  const visible = (items: NavItem[]) => items.filter((item) => item.roles.includes(role))
  const workspaceLinks = visible(WORKSPACE_NAV)
  const advancedLinks = visible(ADVANCED_NAV)
  const forbidden =
    (role !== 'admin' && ['/settings', '/agents'].includes(location.pathname)) ||
    (role === 'reader' && (location.pathname === '/' || location.pathname.startsWith('/qa')))
  const wide = location.pathname.startsWith('/runs/') || location.pathname.startsWith('/qa')
  const isRunRoute = location.pathname.startsWith('/runs/')
  const shellClass = ['app-shell', mobileOpen ? 'is-mobile-open' : ''].filter(Boolean).join(' ')

  const renderNavLink = (item: NavItem) => (
    <NavLink
      key={item.to}
      to={item.to}
      end={item.end}
      className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
      title={PAGE_META[item.page].note}
      onPointerEnter={() => prefetchPath(item.to)}
      onFocus={() => prefetchPath(item.to)}
    >
      <AppIcon name={item.icon} size={15} strokeWidth={1.7} aria-hidden="true" />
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

          <header className="editorial-masthead celestial-dock sidebar" aria-label="主导航栏">
            <NavLink
              to={role === 'reader' ? '/history' : '/'}
              className="sidebar-brand"
              aria-label={role === 'reader' ? 'Science Research 任务记录' : 'Science Research 首页'}
            >
              <span className="sidebar-logo" aria-hidden="true">
                <OpticalMark size={22} variant="emblem" />
              </span>
              <span className="dock-brand-name">Science Research</span>
            </NavLink>

            <span
              className={`dock-running-head${isRunRoute ? ' is-always-visible' : ''}`}
              aria-hidden="true"
            >
              <small>§ {pageMeta.section}</small>
              <span>{pageMeta.stage}</span>
            </span>

            <span className="dock-mobile-title" aria-hidden="true">
              <small>§ {pageMeta.section}</small>
              <span>{pageTitle}</span>
            </span>

            <div className="dock-drawer">
              <nav className="sidebar-nav" aria-label="主导航">
                {workspaceLinks.map(renderNavLink)}
                {advancedLinks.length > 0 && <span className="dock-nav-sep" aria-hidden="true" />}
                {advancedLinks.map(renderNavLink)}
              </nav>

              <div className="dock-drawer-foot">
                <div className="dock-drawer-themes" role="group" aria-label="界面色温">
                  {THEME_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={`masthead-theme-btn${theme.theme === option.value ? ' is-active' : ''}`}
                      aria-pressed={theme.theme === option.value}
                      onClick={(event) => {
                        theme.select(option.value, buttonOrigin(event.currentTarget))
                      }}
                    >
                      <i
                        className="masthead-theme-swatch"
                        data-swatch={option.value}
                        aria-hidden="true"
                      />
                      <span>{option.label}</span>
                    </button>
                  ))}
                </div>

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

            <span className="dock-cluster-sep" aria-hidden="true" />

            <div className="dock-utilities">
              <RecentRunsPopover enabled={authStatus === 'verified'} />

              <button
                type="button"
                className="btn btn-ghost btn-sm icon-button dock-icon-btn dock-desktop-only"
                onClick={() => navigate('/history', { state: { focusSearch: true } })}
                onPointerEnter={() => prefetchPath('/history')}
                aria-label="搜索任务记录"
                title="搜索任务记录"
              >
                <AppIcon name="search" size={15} strokeWidth={1.7} aria-hidden="true" />
              </button>

              <div className="masthead-theme-switch" role="group" aria-label="界面色温">
                {THEME_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`masthead-theme-btn${theme.theme === option.value ? ' is-active' : ''}`}
                    aria-pressed={theme.theme === option.value}
                    aria-label={option.hint}
                    title={option.hint}
                    onClick={(event) => {
                      theme.select(option.value, buttonOrigin(event.currentTarget))
                    }}
                  >
                    <i
                      className="masthead-theme-swatch"
                      data-swatch={option.value}
                      aria-hidden="true"
                    />
                    <span>{option.label}</span>
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="btn btn-ghost btn-sm icon-button dock-icon-btn theme-toggle masthead-theme-cycle"
                onClick={(event) => {
                  theme.cycle(buttonOrigin(event.currentTarget))
                }}
                aria-label={`切换界面色温（当前：${THEME_LABEL[theme.theme]}）`}
                title={`当前色温：${THEME_LABEL[theme.theme]}`}
              >
                <AppIcon
                  name={theme.dark ? 'sun' : 'moon'}
                  size={15}
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
              </button>

              <button
                type="button"
                className="btn btn-ghost btn-sm icon-button dock-icon-btn dock-desktop-only"
                onClick={() => navigate('/welcome')}
                aria-label="欢迎扉页"
                title="欢迎扉页"
              >
                <AppIcon name="orbit" size={15} strokeWidth={1.7} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="btn btn-ghost btn-sm icon-button dock-icon-btn dock-desktop-only"
                onClick={() => setShowTour(true)}
                aria-label="使用引导"
                title="使用引导"
              >
                <AppIcon name="help" size={15} strokeWidth={1.7} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="identity-chip"
                onClick={() => setShowLogin(true)}
                title={`访问密钥：${keyStatus}`}
                aria-label={`当前身份：${identity}，管理访问密钥`}
              >
                <span className="identity-avatar" aria-hidden="true">
                  <AppIcon name="user" size={13} strokeWidth={1.8} />
                </span>
                <span className="identity-text">
                  <strong>{identity}</strong>
                </span>
              </button>

              <button
                ref={mobileMenuBtnRef}
                type="button"
                className="btn btn-ghost btn-sm icon-button dock-icon-btn mobile-menu-button"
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

          {showIntro ? (
            <Suspense fallback={null}>
              <WelcomePage
                onEnter={finishIntro}
                onLeavingChange={setIntroLeaving}
                onToggleTheme={theme.toggle}
                dark={theme.dark}
              />
            </Suspense>
          ) : (
            tour
          )}
          {showLogin && (
            <LoginGate onClose={() => setShowLogin(false)} onAuthenticated={onAuthenticated} />
          )}
        </div>
      </ConfirmProvider>
    </ToastProvider>
  )
}
