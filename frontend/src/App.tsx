import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import CelestialCanvas from './components/CelestialCanvas'
import LoginGate from './components/LoginGate'
import WelcomePage from './components/WelcomePage'
import OnboardingTour from './components/OnboardingTour'
import { OpticalMark } from './components/OpticalMark'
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
import { useTheme } from './lib/theme'
import { usePageBackdrop } from './lib/pageBackdrop'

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
  { to: '/workflows', label: '研究策略', page: 'workflows', icon: 'workflow', roles: ['admin'] },
  { to: '/agents', label: '角色广场', page: 'agents', icon: 'users', roles: ['admin'] },
  { to: '/settings', label: '设置', page: 'tools', icon: 'settings', roles: ['admin'] },
]

const PAGE_TITLE: [RegExp, string][] = [
  [/^\/$/, '科研工作台'],
  [/^\/runs\/[^/]+\/read/, '论文精读'],
  [/^\/runs\//, '任务详情'],
  [/^\/history/, '任务记录'],
  [/^\/qa/, '学术问答'],
  [/^\/library/, '资料库'],
  [/^\/workflows/, '研究策略'],
  [/^\/agents/, '角色广场'],
  [/^\/settings/, '设置'],
]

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

function recentDate(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getMonth() + 1}/${date.getDate()}`
}

function RecentRunsPopover({ enabled }: { enabled: boolean }) {
  const location = useLocation()
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const recent = useQuery({
    queryKey: ['runs', { limit: 6, sidebar: true }],
    queryFn: ({ signal }) => listRuns({ limit: 6 }, signal),
    enabled,
    staleTime: 15_000,
  })
  const items = Array.isArray(recent.data) ? recent.data : []
  const runningCount = items.filter((item) => item.status === 'running').length

  useEffect(() => {
    if (detailsRef.current) detailsRef.current.open = false
  }, [location.pathname])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const node = detailsRef.current
      if (!node?.open) return
      if (event.target instanceof Node && !node.contains(event.target)) {
        node.open = false
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && detailsRef.current?.open) {
        detailsRef.current.open = false
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  return (
    <details className="dock-recent" ref={detailsRef}>
      <summary className="dock-pill-btn dock-recent-trigger" title="最近研究记录">
        <AppIcon name="clock" size={15} strokeWidth={1.7} aria-hidden="true" />
        <span>最近</span>
        {runningCount > 0 && (
          <i className="dock-live-dot" aria-label={`${runningCount} 项进行中`} />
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
  const [showTour, setShowTour] = useState(() => hasSeenIntro() && !hasSeenTour())
  const theme = useTheme()
  usePageBackdrop()
  const location = useLocation()
  const navigate = useNavigate()

  const closeTour = () => {
    markTourSeen()
    setShowTour(false)
  }
  const enterWorkspace = () => (authStatus === 'verified' ? navigate('/') : setShowLogin(true))
  const finishIntro = () => {
    markIntroSeen()
    setIntroDone(true)
    if (location.pathname === '/welcome') navigate('/')
    if (!hasSeenTour()) setShowTour(true)
  }
  const tour =
    showTour && !showLogin ? (
      <OnboardingTour
        onClose={closeTour}
        onComplete={() => {
          closeTour()
          enterWorkspace()
        }}
      />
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
    if (!mobileOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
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

  if (authStatus === 'checking') {
    return (
      <main className="boot-screen">
        <CelestialCanvas ambient />
        <div className="boot-card">
          <div className="boot-mark" aria-hidden="true">
            <OpticalMark size={36} active />
          </div>
          <div className="boot-copy">
            <span className="boot-eyebrow">循证研究工作台</span>
            <span className="boot-kicker">Science Research</span>
            <p>正在连接循证研究服务…</p>
          </div>
          <div className="boot-status">
            <AppIcon name="loader" size={15} className="spin" aria-label="正在连接" />
            <span aria-hidden="true">正在校准连接</span>
          </div>
        </div>
      </main>
    )
  }

  if (authStatus === 'error') {
    return (
      <main className="boot-screen boot-screen-error" role="alert">
        <CelestialCanvas ambient />
        <div className="boot-card">
          <div className="boot-mark" aria-hidden="true">
            <AppIcon name="circle-x" size={26} />
          </div>
          <div className="boot-copy">
            <span className="boot-eyebrow">服务连接提示</span>
            <span className="boot-kicker">无法连接服务端</span>
            <p>{authError || '请确认后端已启动'}</p>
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
  const showIntro = !introDone || location.pathname === '/welcome'
  const roleCn = ROLE_LABEL[role]
  const identity = getApiKeyStorage() === 'none' ? '本地研究者' : roleCn
  const visible = (items: NavItem[]) => items.filter((item) => item.roles.includes(role))
  const workspaceLinks = visible(WORKSPACE_NAV)
  const advancedLinks = visible(ADVANCED_NAV)
  const forbidden =
    (role !== 'admin' && ['/settings', '/agents', '/workflows'].includes(location.pathname)) ||
    (role === 'reader' && (location.pathname === '/' || location.pathname.startsWith('/qa')))
  const wide =
    location.pathname === '/workflows' ||
    location.pathname.startsWith('/runs/') ||
    location.pathname.startsWith('/qa')
  const shellClass = ['app-shell', mobileOpen ? 'is-mobile-open' : ''].filter(Boolean).join(' ')

  const renderNavLink = (item: NavItem) => (
    <NavLink
      key={item.to}
      to={item.to}
      end={item.end}
      className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
      title={PAGE_META[item.page].note}
    >
      <AppIcon name={item.icon} size={15} strokeWidth={1.7} aria-hidden="true" />
      <span className="sidebar-link-label">
        <span className="sidebar-link-text">{item.label}</span>
        <small className="sidebar-link-index">§ {PAGE_META[item.page].section}</small>
      </span>
    </NavLink>
  )

  return (
    <div className={shellClass}>
      <CelestialCanvas ambient={location.pathname !== '/'} />

      <a className="skip-link" href="#workspace-main">
        跳到页面内容
      </a>

      <header className="celestial-dock sidebar" aria-label="主导航栏">
        <NavLink to="/" className="sidebar-brand" aria-label="Science Research 首页">
          <span className="sidebar-logo" aria-hidden="true">
            <OpticalMark size={24} variant="emblem" />
          </span>
          <span className="dock-brand-name">Science Research</span>
        </NavLink>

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
            className="btn btn-ghost icon-button dock-icon-btn dock-desktop-only"
            onClick={() => navigate('/history', { state: { focusSearch: true } })}
            aria-label="搜索任务记录"
            title="搜索任务记录"
          >
            <AppIcon name="search" size={15} strokeWidth={1.7} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="btn btn-ghost icon-button dock-icon-btn theme-toggle"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              theme.toggle({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
            }}
            aria-label={theme.dark ? '切换到浅色主题' : '切换到深色主题'}
            title={theme.dark ? '浅色主题' : '深色主题'}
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
            className="btn btn-ghost icon-button dock-icon-btn dock-desktop-only"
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
            title={`API 密钥：${keyStatus}`}
            aria-label={`当前身份：${identity}，管理 API 密钥`}
          >
            <span className="identity-avatar" aria-hidden="true">
              <AppIcon name="user" size={14} strokeWidth={1.8} />
            </span>
            <span className="identity-text">
              <strong>{identity}</strong>
            </span>
          </button>

          <button
            type="button"
            className="btn btn-ghost icon-button dock-icon-btn mobile-menu-button"
            aria-label={mobileOpen ? '关闭导航' : '打开导航'}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((open) => !open)}
          >
            <AppIcon name={mobileOpen ? 'x' : 'menu'} size={17} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="sidebar-scrim" onClick={() => setMobileOpen(false)} aria-hidden="true" />

      <div className="main-column">
        <main className="main-content" id="workspace-main" tabIndex={-1}>
          <div className={`content-area${wide ? ' is-wide' : ''}`} key={location.pathname}>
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
              <Outlet context={{ role }} />
            )}
          </div>
        </main>
      </div>

      {showIntro ? (
        <WelcomePage onEnter={finishIntro} onToggleTheme={theme.toggle} dark={theme.dark} />
      ) : (
        tour
      )}
      {showLogin && (
        <LoginGate onClose={() => setShowLogin(false)} onAuthenticated={onAuthenticated} />
      )}
    </div>
  )
}
