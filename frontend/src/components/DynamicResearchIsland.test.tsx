import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import DynamicResearchIsland from './DynamicResearchIsland'

function renderIsland(enabled = true, initialPath = '/') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route
            path="*"
            element={
              <div>
                <button type="button" data-testid="outside-btn">
                  outside
                </button>
                <DynamicResearchIsland enabled={enabled} />
              </div>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('DynamicResearchIsland', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does not fetch immediately on mount while collapsed, then fetches on toggle open', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/api/runs')) {
        return new Response(
          JSON.stringify([
            {
              id: 'r1',
              query: '量子纠缠综述',
              status: 'done',
              created_at: '2026-12-01T10:00:00Z',
              total_tokens: 1200,
              elapsed: 42,
              tags: [],
            },
          ]),
          { status: 200 },
        )
      }
      return new Response('[]', { status: 200 })
    })

    const { container } = renderIsland(true)

    const details = container.querySelector('details.dock-recent') as HTMLDetailsElement
    expect(details).toBeInTheDocument()
    expect(details).toHaveClass('glass-island', 'liquid-pill')
    expect(screen.getByText('最近')).toBeInTheDocument()
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/runs')),
    ).toHaveLength(0)

    details.open = true
    fireEvent(details, new Event('toggle'))

    expect(await screen.findByText('量子纠缠综述')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '全部记录' })).toHaveAttribute('href', '/history')
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/runs?limit=6')),
    ).toHaveLength(1)
  })

  it('prefetches when idle, renders active running badge with aria-label and 8-segment track', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/api/runs')) {
        return new Response(
          JSON.stringify([
            {
              id: 'r1',
              query: '量子传感综述',
              status: 'running',
              created_at: '2026-12-10T08:00:00Z',
              total_tokens: 800,
              elapsed: 75,
              tags: [],
              spectrum: [3, 2, -1, -1],
            },
            {
              id: 'r2',
              query: '超导比特标定',
              status: 'running',
              created_at: '2026-12-10T07:00:00Z',
              total_tokens: 300,
              elapsed: 20,
              tags: [],
            },
            {
              id: 'r3',
              query: '腔量子电动力学',
              status: 'done',
              created_at: '2026-12-09T09:00:00Z',
              total_tokens: 2400,
              elapsed: 120,
              tags: [],
            },
          ]),
          { status: 200 },
        )
      }
      return new Response('[]', { status: 200 })
    })

    const { container } = renderIsland(true)

    const srCount = await screen.findByText('（2 项进行中）', {}, { timeout: 2000 })
    expect(srCount).toHaveClass('sr-only')
    const countBadge = container.querySelector('.dock-running-count') as HTMLElement
    expect(countBadge).toHaveTextContent('2')
    expect(countBadge).not.toHaveAttribute('aria-label')
    expect(screen.getByText('核验中')).toBeInTheDocument()
    expect(container.querySelector('svg.glass-island-ring .ring-spin')).toBeInTheDocument()

    const details = container.querySelector('details.dock-recent') as HTMLDetailsElement
    details.open = true
    fireEvent(details, new Event('toggle'))

    expect(screen.getByText('量子传感综述')).toBeInTheDocument()
    expect(screen.getByText('超导比特标定')).toBeInTheDocument()
    expect(screen.getByText('腔量子电动力学')).toBeInTheDocument()

    const jumpLink = screen.getByRole('link', { name: '查看进展' })
    expect(jumpLink).toHaveAttribute('href', '/runs/r1')

    const track = screen.getByRole('progressbar', { name: '当前任务进展' })
    expect(track.querySelectorAll('.glass-island-seg')).toHaveLength(8)
    expect(screen.getByText('另有 1 项进行中')).toBeInTheDocument()
  })

  it('closes on Escape and returns focus to summary, and closes on outside pointerdown', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('[]', { status: 200 }))

    const { container } = renderIsland(true)
    const details = container.querySelector('details.dock-recent') as HTMLDetailsElement
    const summary = details.querySelector('summary') as HTMLElement

    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(details.open).toBe(true)

    fireEvent.keyDown(document, { key: 'Escape' })

    await waitFor(() => expect(details.open).toBe(false))
    expect(document.activeElement).toBe(summary)

    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(details.open).toBe(true)

    fireEvent.pointerDown(screen.getByTestId('outside-btn'))
    await waitFor(() => expect(details.open).toBe(false))
  })

  it('does not fetch runs when enabled is false', () => {
    vi.useFakeTimers()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('[]', { status: 200 }),
    )

    const { container } = renderIsland(false)
    const details = container.querySelector('details.dock-recent') as HTMLDetailsElement
    details.open = true
    fireEvent(details, new Event('toggle'))

    act(() => {
      vi.advanceTimersByTime(1000)
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('closes on dr:close-popovers event and polls every 10s when a run is cancelling', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/api/runs')) {
        return new Response(
          JSON.stringify([
            {
              id: 'r-cancel',
              query: '正在取消的任务',
              status: 'cancelling',
              created_at: '2026-12-10T08:00:00Z',
              total_tokens: 100,
              elapsed: 12,
              tags: [],
            },
          ]),
          { status: 200 },
        )
      }
      return new Response('[]', { status: 200 })
    })

    const { container } = renderIsland(true)
    const details = container.querySelector('details.dock-recent') as HTMLDetailsElement
    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(details.open).toBe(true)

    act(() => {
      window.dispatchEvent(new Event('dr:close-popovers'))
    })
    expect(details.open).toBe(false)

    // Advance past 320ms idle prefetch timer + resolve initial fetch
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    const initialCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/runs')).length
    expect(initialCalls).toBeGreaterThanOrEqual(1)

    // Cancelling run triggers 10s polling interval
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_100)
    })
    const afterPollCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/runs')).length
    expect(afterPollCalls).toBeGreaterThan(initialCalls)
  })
})
