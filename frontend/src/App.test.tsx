import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { clearApiKey, getApiKey, setApiKey } from './api/client'
import App from './App'
import LibraryPage from './pages/LibraryPage'

vi.mock('./components/WelcomePage', () => ({
  default: ({
    onEnter,
    onTour,
    onExploreDemo,
  }: {
    onEnter: () => void
    onTour?: () => void
    onExploreDemo?: () => void
  }) => (
    <div>
      <button onClick={onEnter}>open login</button>
      {onTour && <button onClick={onTour}>welcome tour</button>}
      {onExploreDemo && <button onClick={onExploreDemo}>explore demo</button>}
    </div>
  ),
}))

vi.mock('./components/GuestShowcase', () => ({
  default: ({ onOpenDemo }: { onOpenDemo: (slug?: string) => void }) => (
    <section data-testid="guest-showcase">
      <button onClick={() => onOpenDemo('cassi-review')}>open demo</button>
    </section>
  ),
}))

vi.mock('./components/LoginGate', () => ({
  default: () => (
    <div data-testid="login-gate" role="dialog" aria-modal="true">
      login
    </div>
  ),
}))

vi.mock('./components/OnboardingTour', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="onboarding-tour" role="dialog" aria-modal="true">
      <button onClick={onClose}>close tour</button>
    </div>
  ),
}))

function renderApp(initialPath = '/') {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/" element={<App />}>
            <Route index element={<div data-testid="console">console</div>} />
            <Route path="welcome" element={<div data-testid="console">console</div>} />
            <Route path="demo" element={<div data-testid="demo-gallery">demo gallery</div>} />
            <Route path="demo/:slug" element={<div data-testid="demo-detail">demo detail</div>} />
            <Route path="library" element={<LibraryPage />} />
            <Route path="runs/:id" element={<div data-testid="run-view">run detail</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('App authentication bootstrap & Apple Liquid Glass shell', () => {
  afterEach(() => {
    clearApiKey()
    localStorage.clear()
    sessionStorage.clear()
    delete document.documentElement.dataset.theme
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('enters an anonymous deployment when config is accessible without a key', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }))

    const { container } = renderApp()

    expect(await screen.findByTestId('console')).toBeInTheDocument()
    expect(fetchMock.mock.calls[0][0]).toBe('/api/config')
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).has('Authorization')).toBe(false)
    expect(screen.queryByTestId('login-gate')).not.toBeInTheDocument()
    expect(container.querySelector('header.editorial-masthead')).toBeInTheDocument()
  })

  it('clears a stored key and opens login only for a 401 response', async () => {
    setApiKey('expired-key')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 401 }))

    renderApp()

    expect(await screen.findByTestId('login-gate')).toBeInTheDocument()
    expect(getApiKey()).toBeNull()
  })

  it('shows the welcome page without an automatic dialog on a first visit', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 401 }))
    renderApp()
    expect(await screen.findByRole('button', { name: 'open login' })).toBeInTheDocument()
    expect(screen.queryByTestId('login-gate')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'open login' }))
    expect(screen.getByTestId('login-gate')).toBeInTheDocument()
  })

  it('automatically authenticates a remembered key in a new tab session', async () => {
    setApiKey('remembered-key', true)
    sessionStorage.clear()
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }))
    renderApp()
    expect(await screen.findByTestId('console')).toBeInTheDocument()
    expect(fetchMock.mock.calls[0][0]).toBe('/api/config')
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe(
      'Bearer remembered-key',
    )
    expect(screen.queryByTestId('login-gate')).not.toBeInTheDocument()
  })

  it('keeps the key on a server error and allows the config check to be retried', async () => {
    setApiKey('still-valid')
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))

    renderApp()

    expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 503')
    expect(getApiKey()).toBe('still-valid')
    expect(screen.queryByTestId('login-gate')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    expect(await screen.findByTestId('console')).toBeInTheDocument()
    // 配置检查恰好发生两次（失败一次 + 重试一次）；顶栏最近任务列表是另一个请求
    const configCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes('/api/config'),
    )
    expect(configCalls).toHaveLength(2)
    expect(getApiKey()).toBe('still-valid')
  })

  it('does not fetch recent runs on mount until RecentRunsPopover is toggled open', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/api/runs')) {
        return new Response(JSON.stringify([{ id: 'r1', query: '量子纠缠综述', status: 'done' }]), {
          status: 200,
        })
      }
      return new Response('{}', { status: 200 })
    })

    const { container } = renderApp()

    expect(await screen.findByTestId('console')).toBeInTheDocument()
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/runs')),
    ).toHaveLength(0)

    const details = container.querySelector('details.dock-recent') as HTMLDetailsElement
    expect(details).toBeInTheDocument()
    details.open = true
    fireEvent(details, new Event('toggle'))

    expect(await screen.findByText('量子纠缠综述')).toBeInTheDocument()
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/runs?limit=6')),
    ).toHaveLength(1)
  })

  it('prefetches recent runs when idle and surfaces active running count in the masthead', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/api/runs')) {
        return new Response(
          JSON.stringify([
            { id: 'r1', query: '量子传感综述', status: 'running' },
            { id: 'r2', query: '超导比特标定', status: 'running' },
            { id: 'r3', query: '腔量子电动力学', status: 'done' },
          ]),
          { status: 200 },
        )
      }
      return new Response('{}', { status: 200 })
    })

    renderApp('/runs/r1')

    expect(await screen.findByTestId('run-view')).toBeInTheDocument()
    expect(await screen.findByText('（2 项进行中）', {}, { timeout: 2000 })).toBeInTheDocument()
    const badge = document.querySelector('.dock-running-count') as HTMLElement
    expect(badge).toHaveTextContent('2')
  })

  it('bypasses the welcome frontispiece on deep links and persists sr_intro_seen across sessions', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response('{}', { status: 200 }),
    )

    const deep = renderApp('/runs/r-deep')
    expect(await screen.findByTestId('run-view')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'open login' })).not.toBeInTheDocument()
    expect(deep.container.querySelector('.app-shell')).not.toHaveAttribute('data-intro-stage')
    // 首访深链用户在同一会话中切回「工作台」，不应弹出欢迎扉页打断工作流
    fireEvent.click(screen.getAllByRole('link', { name: /工作台/ })[0])
    expect(await screen.findByTestId('console')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'open login' })).not.toBeInTheDocument()
    expect(deep.container.querySelector('.app-shell')).not.toHaveAttribute('data-intro-stage')
    expect(localStorage.getItem('sr_intro_seen')).toBeNull()
    deep.unmount()

    const root = renderApp('/')
    const enterBtn = await screen.findByRole('button', { name: 'open login' })
    expect(root.container.querySelector('.app-shell')).toHaveAttribute('data-intro-stage', 'covered')
    fireEvent.click(enterBtn)
    expect(localStorage.getItem('sr_intro_seen')).toBe('1')
    expect(root.container.querySelector('.app-shell')).not.toHaveAttribute('data-intro-stage')

    fireEvent.click(screen.getAllByRole('button', { name: '欢迎扉页' })[0])
    expect(await screen.findByRole('button', { name: 'open login' })).toBeInTheDocument()
  })

  it('switches between light and dark themes via shared ThemeSwitch and syncs desktop icon and drawer controls', async () => {
    localStorage.setItem('sr_intro_seen', '1')
    localStorage.setItem('dr_welcome_tour_seen', '1')
    localStorage.setItem('sr_theme', 'light')
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response('{}', { status: 200 }),
    )

    const { container } = renderApp('/')
    expect(await screen.findByTestId('console')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /角色与模型/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /暖色|羊皮/ })).not.toBeInTheDocument()

    const desktopToggle = container.querySelector('.masthead-theme-icon') as HTMLButtonElement
    const drawerGroup = container.querySelector('.dock-drawer-themes') as HTMLElement
    expect(desktopToggle).toBeInTheDocument()
    expect(drawerGroup).toBeInTheDocument()
    expect(desktopToggle).toHaveAttribute('aria-label', '切换到暗色暖炭主题')
    expect(desktopToggle).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(desktopToggle)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('sr_theme')).toBe('dark')
    expect(desktopToggle).toHaveAttribute('aria-label', '切换到亮色白瓷主题')
    expect(desktopToggle).toHaveAttribute('aria-pressed', 'true')
    const drawerDarkBtn = drawerGroup.querySelector(
      'button[aria-label="切换到暗色暖炭主题"]',
    ) as HTMLButtonElement
    const drawerLightBtn = drawerGroup.querySelector(
      'button[aria-label="切换到亮色白瓷主题"]',
    ) as HTMLButtonElement
    expect(drawerDarkBtn).toHaveAttribute('aria-pressed', 'true')
    expect(drawerLightBtn).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(drawerLightBtn)
    await waitFor(() => {
      expect(desktopToggle).toHaveAttribute('aria-label', '切换到暗色暖炭主题')
      expect(desktopToggle).toHaveAttribute('aria-pressed', 'false')
      expect(drawerLightBtn).toHaveAttribute('aria-pressed', 'true')
      expect(drawerDarkBtn).toHaveAttribute('aria-pressed', 'false')
    })
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem('sr_theme')).toBe('light')
  })

  it('opens and toggles the Spotlight CommandPalette via Ctrl+K when authenticated', async () => {
    localStorage.setItem('sr_intro_seen', '1')
    localStorage.setItem('dr_welcome_tour_seen', '1')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/runs') || url.includes('/api/projects')) {
        return new Response('[]', { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })

    renderApp('/')
    expect(await screen.findByTestId('console')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '全局命令面板' })).not.toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(await screen.findByRole('dialog', { name: '全局命令面板' })).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '全局命令面板' })).not.toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: '全局搜索与命令' }))
    expect(await screen.findByRole('dialog', { name: '全局命令面板' })).toBeInTheDocument()
  })

  it('blocks Ctrl+K while WelcomePage, OnboardingTour, or LoginGate is open', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/runs') || url.includes('/api/projects')) {
        return new Response('[]', { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })

    // 1. showIntro active on first visit
    const firstVisit = renderApp('/')
    expect(await screen.findByRole('button', { name: 'open login' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(screen.queryByRole('dialog', { name: '全局命令面板' })).not.toBeInTheDocument()
    firstVisit.unmount()

    // 2. showTour active
    localStorage.setItem('sr_intro_seen', '1')
    const tourActive = renderApp('/')
    expect(await screen.findByTestId('onboarding-tour')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(screen.queryByRole('dialog', { name: '全局命令面板' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'close tour' }))

    // 3. showLogin active
    fireEvent.click(screen.getByRole('button', { name: /当前身份：/ }))
    expect(await screen.findByTestId('login-gate')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(screen.queryByRole('dialog', { name: '全局命令面板' })).not.toBeInTheDocument()
    tourActive.unmount()
  })

  it('syncs LibraryPage active project from ?project= URL query parameter', async () => {
    localStorage.setItem('sr_intro_seen', '1')
    localStorage.setItem('dr_welcome_tour_seen', '1')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/projects')) {
        return new Response(
          JSON.stringify([
            {
              id: 'p1',
              name: '项目甲',
              description: '',
              corpus_count: 1,
              source_count: 0,
              included_source_count: 0,
            },
            {
              id: 'p2',
              name: '项目乙',
              description: '目标项目说明',
              corpus_count: 1,
              source_count: 2,
              included_source_count: 1,
            },
          ]),
          { status: 200 },
        )
      }
      if (url.includes('/corpora')) {
        return new Response(JSON.stringify([{ id: 'c1', name: '默认分组', source_count: 0 }]), {
          status: 200,
        })
      }
      if (url.includes('/sources')) {
        return new Response('[]', { status: 200 })
      }
      return new Response(JSON.stringify({ access: { role: 'admin' } }), { status: 200 })
    })

    renderApp('/library?project=p2')
    const p2Btn = (await screen.findByRole('button', { name: /项目乙/ })) as HTMLButtonElement
    await waitFor(() => expect(p2Btn).toHaveAttribute('aria-current', 'true'))
    expect(screen.getByText('目标项目说明')).toBeInTheDocument()
  })

  it('renders the tour trigger on authenticated /welcome and opens OnboardingTour above it', async () => {
    localStorage.setItem('sr_intro_seen', '1')
    localStorage.setItem('dr_welcome_tour_seen', '1')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))

    renderApp('/welcome')
    const tourBtn = await screen.findByRole('button', { name: 'welcome tour' })
    fireEvent.click(tourBtn)
    expect(await screen.findByTestId('onboarding-tour')).toBeInTheDocument()
  })

  it('dismisses WelcomePage synchronously while async lazy index route is still resolving', async () => {
    localStorage.setItem('sr_intro_seen', '1')
    localStorage.setItem('dr_welcome_tour_seen', '1')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))

    let resolveHome: (() => void) | undefined
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: <App />,
          children: [
            {
              index: true,
              lazy: () =>
                new Promise((resolve) => {
                  resolveHome = () => resolve({ Component: () => <div data-testid="async-home">home</div> })
                }),
            },
            {
              path: 'welcome',
              element: <div data-testid="welcome-underlay">underlay</div>,
            },
          ],
        },
      ],
      { initialEntries: ['/welcome'] },
    )

    const { container } = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )

    const enterBtn = await screen.findByRole('button', { name: 'open login' })
    expect(screen.getByTestId('welcome-underlay')).toBeInTheDocument()
    expect(container.querySelector('.app-shell')).toHaveAttribute('data-intro-stage', 'covered')

    fireEvent.click(enterBtn)

    // 即使懒加载首页仍在挂起，扉页与 introStage 必须立即卸除，绝不回退到 covered 遮屏
    expect(screen.queryByRole('button', { name: 'open login' })).not.toBeInTheDocument()
    expect(container.querySelector('.app-shell')).not.toHaveAttribute('data-intro-stage')
    expect(resolveHome).toBeDefined()

    await act(async () => {
      resolveHome?.()
    })
    expect(await screen.findByTestId('async-home')).toBeInTheDocument()
  })

  it('renders GuestShowcase below WelcomePage for unauthenticated guests and navigates to /demo without a key', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 401 }))

    const { container } = renderApp('/')
    expect(await screen.findByRole('button', { name: 'open login' })).toBeInTheDocument()
    expect(await screen.findByTestId('guest-showcase')).toBeInTheDocument()
    expect(container.querySelector('.guest-landing')).toBeInTheDocument()
    expect(screen.queryByTestId('login-gate')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'explore demo' }))
    expect(await screen.findByTestId('demo-gallery')).toBeInTheDocument()
    expect(container.querySelector('.app-shell.is-public-demo')).toBeInTheDocument()
    expect(screen.queryByTestId('login-gate')).not.toBeInTheDocument()
  })

  it('renders /demo directly when /api/config returns 401 without forcing LoginGate or getting stuck on boot-screen', async () => {
    setApiKey('stale-key')
    let resolveConfig: ((res: Response) => void) | undefined
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveConfig = resolve
        }),
    )

    const { container } = renderApp('/demo')
    // While /api/config is still checking, /demo immediately bypasses boot-screen
    expect(screen.getByTestId('demo-gallery')).toBeInTheDocument()
    expect(container.querySelector('.boot-screen')).not.toBeInTheDocument()
    expect(container.querySelector('.app-shell.is-public-demo')).toBeInTheDocument()

    await act(async () => {
      resolveConfig?.(new Response(null, { status: 401 }))
    })
    expect(screen.getByTestId('demo-gallery')).toBeInTheDocument()
    expect(screen.queryByTestId('login-gate')).not.toBeInTheDocument()
    expect(container.querySelector('.boot-screen')).not.toBeInTheDocument()
  })
})
