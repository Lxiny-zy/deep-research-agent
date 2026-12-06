import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { ConfirmProvider } from '../components/ConfirmDialog'
import { saveResearchDraft } from '../lib/researchDraft'
import type { RunSummary } from '../types'
import HistoryPage from './HistoryPage'

const mocks = vi.hoisted(() => ({
  useRunsList: vi.fn(),
  useTags: vi.fn(),
  useDeleteRun: vi.fn(),
  useBatchDeleteRuns: vi.fn(),
}))

vi.mock('../hooks/useRuns', () => ({
  useRunsList: mocks.useRunsList,
  useTags: mocks.useTags,
  useDeleteRun: mocks.useDeleteRun,
  useBatchDeleteRuns: mocks.useBatchDeleteRuns,
}))

const LONG_QUERY = '设计一个高光谱图像拼接算法，并系统比较光谱一致性、接缝优化与配准方法。'.repeat(
  8,
)
const RUN: RunSummary = {
  id: 'run-1',
  query: LONG_QUERY,
  status: 'done',
  created_at: '2026-09-07T03:04:05Z',
  total_tokens: 3401,
  elapsed: 1775.9,
  tags: [],
}

describe('HistoryPage result rows', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.useRunsList.mockReturnValue({
      data: [RUN],
      isLoading: false,
      isError: false,
      error: null,
    })
    mocks.useTags.mockReturnValue({ data: [] })
    mocks.useDeleteRun.mockReturnValue({ mutateAsync: vi.fn(), isPending: false })
    mocks.useBatchDeleteRuns.mockReturnValue({ mutateAsync: vi.fn(), isPending: false })
  })

  it('uses flat rows instead of nesting cards inside the results panel', () => {
    const { container } = render(
      <MemoryRouter>
        <HistoryPage />
      </MemoryRouter>,
    )

    expect(container.querySelector('.history-run-row')).not.toBeNull()
    expect(container.querySelector('.history-run-list .history-run-card')).toBeNull()
    expect(screen.getByText(LONG_QUERY)).toHaveAttribute('title', LONG_QUERY)
    expect(screen.getByText(LONG_QUERY).closest('a')).toHaveAttribute('href', '/runs/run-1')
    expect(screen.getByText('3,401')).toBeInTheDocument()
    expect(container.querySelector('time[datetime="2026-09-07T03:04:05Z"]')).not.toBeNull()
  })

  it('shows review-required runs with a warning badge and a dedicated status filter', () => {
    mocks.useRunsList.mockReturnValue({
      data: [{ ...RUN, status: 'needs_review' }],
      isLoading: false,
      isError: false,
    })
    const { container } = render(
      <MemoryRouter>
        <HistoryPage />
      </MemoryRouter>,
    )
    expect(container.querySelector('.history-run-row .badge')).toHaveClass('warning')
    expect(container.querySelector('.history-run-row .badge')).toHaveTextContent('待复核')
    expect(container.querySelector('.history-run-row')).not.toHaveTextContent('已完成')
    fireEvent.change(screen.getByLabelText('状态筛选'), { target: { value: 'needs_review' } })
    expect(mocks.useRunsList).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'needs_review' }),
    )
  })

  it('opens the run when the row itself is clicked, but not when the checkbox is toggled', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/runs/:id" element={<div data-testid="run-page">run</div>} />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('checkbox', { name: `选择研究：${LONG_QUERY}` }))
    expect(screen.queryByTestId('run-page')).not.toBeInTheDocument()

    fireEvent.click(container.querySelector('.history-run-row .history-col-time') as Element)
    expect(screen.getByTestId('run-page')).toBeInTheDocument()
  })

  it('clears the selection on page change so bulk delete never removes rows from another page', async () => {
    const pageOne = Array.from({ length: 21 }, (_, index) => ({
      ...RUN,
      id: `p1-${index}`,
      query: `第一页任务 ${index}`,
    }))
    const pageTwo = [{ ...RUN, id: 'p2-0', query: '第二页任务 0' }]
    mocks.useRunsList.mockImplementation((params: { offset?: number }) => ({
      data: params.offset ? pageTwo : pageOne,
      isLoading: false,
      isError: false,
      error: null,
    }))
    const batch = vi.fn().mockResolvedValue({ deleted: 1, skipped: 0, deleted_ids: ['p2-0'] })
    mocks.useBatchDeleteRuns.mockReturnValue({ mutateAsync: batch, isPending: false })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      render(
        <MemoryRouter>
          <HistoryPage />
        </MemoryRouter>,
      )
      fireEvent.click(screen.getByRole('checkbox', { name: '选择研究：第一页任务 0' }))
      fireEvent.click(screen.getByRole('checkbox', { name: '选择研究：第一页任务 1' }))
      expect(screen.getByText('已选 2 条')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: /下一页/ }))
      expect(screen.queryByText(/已选 \d+ 条/)).not.toBeInTheDocument()

      fireEvent.click(screen.getByRole('checkbox', { name: '选择研究：第二页任务 0' }))
      expect(screen.getByText('已选 1 条')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: /删除所选/ }))

      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('1 条'))
      await vi.waitFor(() => expect(batch).toHaveBeenCalledWith(['p2-0']))
    } finally {
      confirm.mockRestore()
    }
  })

  it('filters by inline tag button without row navigation and offers follow-up & workbench quick actions', () => {
    mocks.useRunsList.mockReturnValue({
      data: [{ ...RUN, tags: ['固态电池'] }],
      isLoading: false,
      isError: false,
      error: null,
    })
    localStorage.clear()
    render(
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/runs/:id" element={<div data-testid="run-page">run</div>} />
          <Route path="/" element={<div data-testid="workbench-page">workbench</div>} />
        </Routes>
      </MemoryRouter>,
    )

    const inlineTagBtn = screen.getByRole('button', { name: '按标签筛选：固态电池' })
    fireEvent.click(inlineTagBtn)
    expect(screen.queryByTestId('run-page')).not.toBeInTheDocument()
    expect(mocks.useRunsList).toHaveBeenLastCalledWith(
      expect.objectContaining({ tag: '固态电池' }),
    )

    expect(screen.getByRole('link', { name: '继续追问' })).toHaveAttribute(
      'href',
      '/qa?run=run-1',
    )

    const workbenchBtn = screen.getByRole('button', { name: '带入工作台' })
    expect(workbenchBtn).toHaveAttribute(
      'title',
      '仅带入研究命题文字，场景与参数需在工作台重新选择',
    )
    fireEvent.click(workbenchBtn)
    expect(screen.getByTestId('workbench-page')).toBeInTheDocument()
    expect(localStorage.getItem('dr_research_draft')).toContain('高光谱图像拼接算法')
  })

  it('shows follow-up link only for non-reader users on done or needs_review runs (FE-UX-05)', () => {
    // 场景 1：reader 访客 + done 任务 → 不渲染「继续追问」
    mocks.useRunsList.mockReturnValue({
      data: [{ ...RUN, status: 'done' }],
      isLoading: false,
      isError: false,
      error: null,
    })
    const { unmount: unmountReader } = render(
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route element={<Outlet context={{ role: 'reader' }} />}>
            <Route path="/history" element={<HistoryPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.queryByRole('link', { name: '继续追问' })).not.toBeInTheDocument()
    unmountReader()

    // 场景 2：researcher + running 未完成任务 → 不渲染「继续追问」
    mocks.useRunsList.mockReturnValue({
      data: [{ ...RUN, status: 'running' }],
      isLoading: false,
      isError: false,
      error: null,
    })
    const { unmount: unmountRunning } = render(
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route element={<Outlet context={{ role: 'researcher' }} />}>
            <Route path="/history" element={<HistoryPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.queryByRole('link', { name: '继续追问' })).not.toBeInTheDocument()
    unmountRunning()

    // 场景 3：researcher + done（及 needs_review）任务 → 渲染「继续追问」且链接正确
    mocks.useRunsList.mockReturnValue({
      data: [
        { ...RUN, id: 'run-done', status: 'done' },
        { ...RUN, id: 'run-review', query: '待复核命题', status: 'needs_review' },
      ],
      isLoading: false,
      isError: false,
      error: null,
    })
    render(
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route element={<Outlet context={{ role: 'researcher' }} />}>
            <Route path="/history" element={<HistoryPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )
    const links = screen.getAllByRole('link', { name: '继续追问' })
    expect(links).toHaveLength(2)
    expect(links[0]).toHaveAttribute('href', '/qa?run=run-done')
    expect(links[1]).toHaveAttribute('href', '/qa?run=run-review')
  })

  it('asks for confirmation before overwriting an existing workbench draft (FE-UX-06)', async () => {
    function WorkbenchProbe() {
      const loc = useLocation()
      return <div data-testid="workbench-page">{loc.search || 'no-search'}</div>
    }
    mocks.useRunsList.mockReturnValue({
      data: [{ ...RUN, template: 'litReview' } as RunSummary & { template: string }],
      isLoading: false,
      isError: false,
      error: null,
    })
    localStorage.clear()
    saveResearchDraft({ query: '写了一半的原工作台命题草稿', params: {}, project_id: '' })
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    try {
      render(
        <MemoryRouter initialEntries={['/history']}>
          <Routes>
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/" element={<WorkbenchProbe />} />
          </Routes>
        </MemoryRouter>,
      )

      // 第一次取消：不覆盖草稿、不跳转
      fireEvent.click(screen.getByRole('button', { name: '带入工作台' }))
      expect(confirmSpy).toHaveBeenCalledTimes(1)
      expect(screen.queryByTestId('workbench-page')).not.toBeInTheDocument()
      expect(localStorage.getItem('dr_research_draft')).toContain('写了一半的原工作台命题草稿')

      // 第二次确认：覆盖草稿并跳转工作台（同时透传已有 template 字段）
      fireEvent.click(screen.getByRole('button', { name: '带入工作台' }))
      expect(confirmSpy).toHaveBeenCalledTimes(2)
      const wb = await screen.findByTestId('workbench-page')
      expect(wb).toHaveTextContent('?template=litReview')
      expect(localStorage.getItem('dr_research_draft')).toContain('高光谱图像拼接算法')
    } finally {
      confirmSpy.mockRestore()
    }
  })

  it('integrates with real ConfirmProvider modal when deleting a run', async () => {
    const delMutate = vi.fn().mockResolvedValue(undefined)
    mocks.useDeleteRun.mockReturnValue({ mutateAsync: delMutate, isPending: false })

    render(
      <ConfirmProvider>
        <MemoryRouter initialEntries={['/history']}>
          <HistoryPage />
        </MemoryRouter>
      </ConfirmProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: `删除研究：${LONG_QUERY}` }))
    const dialog = await screen.findByRole('alertdialog', { name: '删除这条任务记录？' })
    expect(dialog).toBeInTheDocument()

    // 先点取消，确认不会误删
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: '删除这条任务记录？' })).not.toBeInTheDocument(),
    )
    expect(delMutate).not.toHaveBeenCalled()

    // 再次打开真实确认框并点击确认删除
    fireEvent.click(screen.getByRole('button', { name: `删除研究：${LONG_QUERY}` }))
    expect(await screen.findByRole('alertdialog', { name: '删除这条任务记录？' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(delMutate).toHaveBeenCalledWith('run-1'))
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: '删除这条任务记录？' })).not.toBeInTheDocument(),
    )
  })

  it('uses distinct two-character journal column name in PageHeader kicker instead of repeating h1 (FE-COPY-04)', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/history']}>
        <HistoryPage />
      </MemoryRouter>,
    )
    const kicker = container.querySelector('.page-header-kicker')
    const heading = container.querySelector('h1')
    expect(kicker).not.toBeNull()
    expect(heading).not.toBeNull()
    expect(kicker?.textContent).toContain('§ 05 · 归档')
    expect(kicker?.textContent).not.toContain(heading?.textContent ?? '')
  })
})
