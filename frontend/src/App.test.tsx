import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { clearApiKey, getApiKey, setApiKey } from './api/client'
import App from './App'

vi.mock('./components/WelcomePage', () => ({
  default: ({ onEnter }: { onEnter: () => void }) => <button onClick={onEnter}>open login</button>,
}))

vi.mock('./components/LoginGate', () => ({
  default: () => <div data-testid="login-gate">login</div>,
}))

function renderApp() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<App />}>
            <Route index element={<div data-testid="console">console</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('App authentication bootstrap', () => {
  afterEach(() => {
    clearApiKey()
    sessionStorage.clear()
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
    expect(container.querySelector('header.celestial-dock.sidebar')).toBeInTheDocument()
    expect(container.querySelector('canvas.celestial-canvas')).toBeInTheDocument()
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
    // 配置检查恰好发生两次（失败一次 + 重试一次）；胶囊栏的最近任务列表是另一个请求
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
})
