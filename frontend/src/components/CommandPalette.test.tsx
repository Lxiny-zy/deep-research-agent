import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import CommandPalette, { type CommandPaletteProps } from './CommandPalette'

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="current-location">{`${location.pathname}${location.search}`}</div>
}

function renderPalette(overrides: Partial<CommandPaletteProps> = {}, initialPath = '/') {
  const props: CommandPaletteProps = {
    open: true,
    onClose: vi.fn(),
    role: 'admin',
    theme: 'light',
    onSelectTheme: vi.fn(),
    onOpenTour: vi.fn(),
    ...overrides,
  }
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <LocationProbe />
        <Routes>
          <Route path="*" element={<CommandPalette {...props} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, props }
}

function mockSpotlightApi() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url.includes('/api/runs')) {
      return new Response(
        JSON.stringify([
          {
            id: 'r-quantum',
            query: '超导量子纠错阈值综述',
            status: 'done',
            created_at: '2026-12-12T10:00:00Z',
            total_tokens: 4200,
            elapsed: 90,
            tags: ['quantum'],
          },
          {
            id: 'r-catalyst',
            query: '单原子电催化剂机理核验',
            status: 'running',
            created_at: '2026-12-14T08:00:00Z',
            total_tokens: 1500,
            elapsed: 35,
            tags: ['chemistry'],
          },
        ]),
        { status: 200 },
      )
    }
    if (url.includes('/api/projects')) {
      return new Response(
        JSON.stringify([
          {
            id: 'proj-alpha',
            name: '固态电池文献库',
            description: '锂金属负极与硫化物电解质论文集',
            owner_id: 'local',
            corpus_count: 2,
            source_count: 14,
            included_source_count: 12,
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-10T00:00:00Z',
          },
        ]),
        { status: 200 },
      )
    }
    return new Response('[]', { status: 200 })
  })
}

describe('CommandPalette', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders nothing and performs zero network requests when closed', () => {
    const fetchMock = mockSpotlightApi()
    renderPalette({ open: false })

    expect(screen.queryByRole('dialog', { name: '全局命令面板' })).not.toBeInTheDocument()
    expect(document.querySelector('.spotlight-scrim')).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('opens in a portal, auto-focuses input, loads runs/projects lazily, and closes on Escape or scrim click', async () => {
    const fetchMock = mockSpotlightApi()
    const { props } = renderPalette({ open: true })

    const dialog = screen.getByRole('dialog', { name: '全局命令面板' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveClass('spotlight-dialog', 'liquid-pill', 'bubble-pop')

    const input = screen.getByPlaceholderText('搜索研究任务、资料库项目、页面或快捷命令…')
    expect(document.activeElement).toBe(input)

    expect(await screen.findByText('超导量子纠错阈值综述')).toBeInTheDocument()
    expect(await screen.findByText('固态电池文献库')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/runs?limit=12'))).toBe(
      true,
    )
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/projects'))).toBe(true)

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledTimes(1)

    const scrim = document.querySelector('.spotlight-scrim') as HTMLElement
    fireEvent.pointerDown(scrim)
    fireEvent.click(scrim)
    expect(props.onClose).toHaveBeenCalledTimes(2)
  })

  it('filters items case-insensitively and executes the active item on Arrow + Enter', async () => {
    mockSpotlightApi()
    const { props } = renderPalette({ open: true })

    expect(await screen.findByText('超导量子纠错阈值综述')).toBeInTheDocument()
    expect(await screen.findByText('固态电池文献库')).toBeInTheDocument()

    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'QUANTUM' } })

    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(1)
    expect(options[0]).toHaveTextContent('超导量子纠错阈值综述')
    expect(options[0]).toHaveClass('is-active')

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('current-location')).toHaveTextContent('/runs/r-quantum')
  })

  it('navigates to library project query path using ArrowDown cycling and Enter', async () => {
    mockSpotlightApi()
    const { props } = renderPalette({ open: true })

    expect(await screen.findByText('固态电池文献库')).toBeInTheDocument()

    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: '资料库' } })

    const options = screen.getAllByRole('option')
    expect(options.length).toBeGreaterThanOrEqual(2)
    expect(options[0]).toHaveClass('is-active')

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    await waitFor(() => expect(options[1]).toHaveClass('is-active'))

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('current-location')).toHaveTextContent('/library?project=proj-alpha')
  })

  it('hides admin and researcher routes for reader role', async () => {
    mockSpotlightApi()
    renderPalette({ open: true, role: 'reader' })

    expect(await screen.findByText('任务记录')).toBeInTheDocument()
    expect(screen.getByText('资料库')).toBeInTheDocument()
    expect(screen.getByText('欢迎扉页')).toBeInTheDocument()

    expect(screen.queryByText('新建研究')).not.toBeInTheDocument()
    expect(screen.queryByText('学术问答')).not.toBeInTheDocument()
    expect(screen.queryByText('角色与模型')).not.toBeInTheDocument()
    expect(screen.queryByText('设置')).not.toBeInTheDocument()
  })

  it('executes theme toggle and onboarding tour actions based on current theme', async () => {
    mockSpotlightApi()
    const light = renderPalette({ open: true, theme: 'light' })

    const darkToggle = screen.getByRole('option', { name: /切换到暗色暖炭主题/ })
    fireEvent.click(darkToggle)
    expect(light.props.onSelectTheme).toHaveBeenCalledWith('dark')
    expect(light.props.onClose).toHaveBeenCalledTimes(1)

    light.unmount()

    const dark = renderPalette({ open: true, theme: 'dark' })
    const lightToggle = screen.getByRole('option', { name: /切换到亮色白瓷主题/ })
    fireEvent.click(lightToggle)
    expect(dark.props.onSelectTheme).toHaveBeenCalledWith('light')
    expect(dark.props.onClose).toHaveBeenCalledTimes(1)

    const tourOption = screen.getByRole('option', { name: /打开使用引导/ })
    fireEvent.click(tourOption)
    expect(dark.props.onOpenTour).toHaveBeenCalledTimes(1)
  })

  it('shows an empty status message when no items match the filter', async () => {
    mockSpotlightApi()
    renderPalette({ open: true })

    const input = screen.getByRole('combobox')
    expect(input).toHaveAttribute('aria-expanded', 'true')
    fireEvent.change(input, { target: { value: '不存在的命令xyz999' } })

    expect(input).toHaveAttribute('aria-expanded', 'false')
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('未找到与「不存在的命令xyz999」匹配的任务、项目或命令')
    expect(status.closest('[role="listbox"]')).toBeNull()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })

  it('keeps focus on the combobox input on Tab and Shift+Tab even when clear button is rendered', () => {
    mockSpotlightApi()
    renderPalette({ open: true })

    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: '资料库' } })
    expect(screen.getByRole('button', { name: '清空搜索' })).toHaveAttribute('tabindex', '-1')
    expect(document.activeElement).toBe(input)

    fireEvent.keyDown(input, { key: 'Tab' })
    expect(document.activeElement).toBe(input)

    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(input)
  })

  it('ignores Escape during IME composition and filters admin routes for researcher role', async () => {
    mockSpotlightApi()
    const { props } = renderPalette({ open: true, role: 'researcher' })

    expect(await screen.findByText('新建研究')).toBeInTheDocument()
    expect(screen.getByText('学术问答')).toBeInTheDocument()
    expect(screen.getByText('任务记录')).toBeInTheDocument()
    expect(screen.getByText('资料库')).toBeInTheDocument()
    expect(screen.queryByText('角色与模型')).not.toBeInTheDocument()
    expect(screen.queryByText('设置')).not.toBeInTheDocument()

    const input = screen.getByRole('combobox')
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true, keyCode: 229 })
    expect(props.onClose).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })
})
