import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { ApiError } from '../api/client'
import type { DeliverableRegistry, RunDetail } from '../types'
import RunPage from './RunPage'
import { preloadRunFinishedPanels } from '../components/runFinishedPanels'
import { preloadReportRenderers } from '../components/reportRenderers'
import { preloadKatex } from '../lib/katexLoader'

// 懒加载的面板 / 正文渲染器先就绪，断言与生产环境预取后的同步渲染一致
beforeAll(async () => {
  await Promise.all([preloadRunFinishedPanels(), preloadReportRenderers(), preloadKatex()])
})
import { webcrypto } from 'node:crypto'

const api = vi.hoisted(() => ({
  getRun: vi.fn(),
  getRunDocument: vi.fn(),
  getDeliverables: vi.fn(),
  createRenderOperation: vi.fn(),
  getRunTemplate: vi.fn(),
  getNarrative: vi.fn(),
  getWorkspace: vi.fn(),
  fetchDeliverable: vi.fn(),
  reviseRunContent: vi.fn(),
}))

vi.mock('../lib/download', () => ({ downloadBlob: vi.fn() }))
vi.mock('../api/client', async () => ({ ...(await vi.importActual('../api/client')), ...api }))
vi.mock('../hooks/useResearchStream', () => ({
  useResearchStream: () => ({
    status: 'needs_review',
    events: [
      {
        stage: 'ORCHESTRATOR',
        type: 'needs_review',
        message: '原始 PDF 生成失败',
        elapsed: 2,
        data: { status: 'needs_review', completion: { issues: ['原始 PDF 生成失败'] } },
      },
    ],
    reportMarkdown: '',
    stats: null,
    elapsed: 2,
    tokens: 20,
    findings: 1,
    tokensEstimated: false,
    dag: null,
  }),
}))

const scrollToDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo')
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('crypto', webcrypto)
  localStorage.clear()
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: true })),
  )
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() })
})

const historicalVersion = 'd'.repeat(64)
const frozen = {
  run_id: 'archive',
  version: 1,
  content_version: historicalVersion,
  input_version: 'a'.repeat(64),
  title: '旧清单',
  template: 'litReview',
  primary: 'archived.pdf',
  status: 'warn',
  generated_at: '',
  items: [{
    name: 'archived.pdf', format: 'pdf', title: '存档 PDF', role: 'report', size: 12,
    sha256: '1'.repeat(64), mime_type: 'application/pdf', status: 'pass', issues: [],
    available: true,
  }],
  gates: [{ name: 'pdf', status: 'pass', metrics: {}, issues: [] }],
  failures: [{ format: 'docx', title: 'Word', issues: ['旧版未生成'], retryable: true }],
  can_retry: true,
  content_revision: { available: true, source_version: 'a'.repeat(64), reason: '' },
  research_continuation: { available: true, source_version: 'a'.repeat(64), reason: '' },
  derivation: { available: true, source_version: 'a'.repeat(64), reason: '', targets: ['slides'] },
} satisfies DeliverableRegistry

function openArchive(role: string, version = historicalVersion) {
  api.getRun.mockResolvedValue({
    id: 'archive', query: '合成记录', status: 'done', tags: [], sub_questions: [], results: [],
    sources: [], events: [], total_tokens: 0, elapsed: 1, interpretation: '',
    report: { query: '合成记录', markdown: '当前报告。', citations: [] },
    completion: { status: 'done', issues: [], content_version: version, flagged: [{ issue: '核对' }] },
  })
  api.getRunDocument.mockResolvedValue({
    schema_version: 1, title: '当前报告', query: '合成记录', blocks: [{ kind: 'prose', markdown: '当前报告。' }],
    references: [], evidence: [], overview: { blocked_sources: 0 },
    content_version: 'e'.repeat(64), source_version: 'f'.repeat(64),
  })
  api.getRunTemplate.mockResolvedValue(null)
  api.getNarrative.mockResolvedValue(null)
  api.getWorkspace.mockResolvedValue(null)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/runs/archive']}>
        <Routes>
          <Route element={<Outlet context={{ role }} />}>
            <Route path="/runs/:id" element={<RunPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function unavailable(status = 404, code = 'delivery_unpublished') {
  return Object.assign(new ApiError(status, '无当前清单'), { code })
}

it.each(['reader', 'researcher'])('reads only the exact frozen version for %s and keeps it separate', async (role) => {
  api.getDeliverables.mockRejectedValueOnce(unavailable()).mockResolvedValue(frozen)
  api.fetchDeliverable.mockResolvedValue({ filename: 'archived.pdf', blob: new Blob(['old']) })
  const view = openArchive(role)
  expect(await screen.findByText('存档 PDF')).toBeVisible()
  expect(api.getDeliverables.mock.calls.map(([id, , retry, version, published]) => [id, retry, version, published])).toEqual([
    ['archive', undefined, undefined, true],
    ['archive', undefined, historicalVersion, true],
  ])
  expect(screen.getByText(/当前版本尚未发布.*历史交付/)).toBeVisible()
  expect(screen.queryByText(/正式文件已生成|与当前报告同源|质量门通过/)).toBeNull()
  expect(screen.queryByRole('button', { name: /修订待核段落|补充研究|重新生成 Word|生成幻灯片/ })).toBeNull()
  expect(screen.queryByText(/关联当前交付版本/)).toBeNull()
  const panel = within(view.container.querySelector<HTMLElement>('.run-deliverables')!)
  fireEvent.click(panel.getByRole('button', { name: '下载' }))
  await waitFor(() => expect(api.fetchDeliverable).toHaveBeenCalledWith('archive', 'archived.pdf', undefined, historicalVersion))
  expect(api.createRenderOperation).not.toHaveBeenCalled()
  expect(api.reviseRunContent).not.toHaveBeenCalled()
  const generate = panel.queryByRole('button', { name: '生成当前版本' })
  if (role === 'reader') expect(generate).toBeNull()
  else expect(generate).toBeEnabled()
})

it.each([
  [403, 'delivery_unpublished', historicalVersion],
  [404, 'not_found', historicalVersion],
  [404, 'delivery_unpublished', 'invalid-version'],
] as const)('does not try an old registry after %s / %s with %s', async (status, code, version) => {
  api.getDeliverables.mockRejectedValue(unavailable(status, code))
  openArchive('reader', version)
  expect(await screen.findByText(/交付物暂不可用/)).toBeVisible()
  expect(api.getDeliverables).toHaveBeenCalledOnce()
  expect(screen.queryByText(/正式文件已生成/)).toBeNull()
  expect(api.createRenderOperation).not.toHaveBeenCalled()
})

it.each([{ run_id: 'wrong-run' }, { content_version: 'c'.repeat(64) }])(
  'rejects a mismatched historical registry %j', async (override) => {
    api.getDeliverables.mockRejectedValueOnce(unavailable()).mockResolvedValue({ ...frozen, ...override })
    openArchive('researcher')
    expect(await screen.findByText(/交付物暂不可用/)).toBeVisible()
    expect(api.getDeliverables).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('存档 PDF')).toBeNull()
    expect(screen.queryByRole('button', { name: '生成交付物' })).toBeNull()
    expect(api.createRenderOperation).not.toHaveBeenCalled()
  },
)
afterEach(() => {
  vi.unstubAllGlobals()
  if (scrollToDescriptor)
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', scrollToDescriptor)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
})

it('refreshes persisted run status after a format retry and removes old review diagnostics', async () => {
  let repaired = false
  const detail: RunDetail = {
    id: 'review-run',
    query: '交付验证',
    status: 'needs_review',
    created_at: null,
    total_tokens: 20,
    elapsed: 2,
    tags: [],
    interpretation: '',
    sub_questions: [],
    results: [],
    report: { query: '交付验证', markdown: '已经核验的正文。', citations: [] },
    orchestration: null,
    sources: [],
    events: [],
    manifest: null,
    metrics: null,
    intent: null,
    completion: { status: 'needs_review', issues: ['原始 PDF 生成失败'] },
  }
  const registry: DeliverableRegistry = {
    version: 1,
    run_id: detail.id,
    template: 'litReview',
    title: '交付验证',
    generated_at: '',
    status: 'fail',
    primary: null,
    items: [],
    gates: [],
    content_version: 'a'.repeat(64),
    can_retry: true,
    failures: [{ format: 'pdf', title: 'PDF', issues: ['渲染失败'], retryable: true }],
  }
  const ready: DeliverableRegistry = {
    ...registry,
    content_version: 'b'.repeat(64),
    status: 'pass',
    failures: [],
    primary: 'report.pdf',
    items: [
      {
        name: 'report.pdf',
        format: 'pdf',
        title: '报告 PDF',
        role: 'report',
        size: 40,
        sha256: 'c'.repeat(64),
        mime_type: 'application/pdf',
        status: 'pass',
        issues: [],
      },
    ],
  }
  api.getRun.mockImplementation(async () =>
    repaired ? { ...detail, status: 'done', completion: { status: 'done', issues: [] } } : detail,
  )
  api.getDeliverables.mockImplementation(async () => (repaired ? ready : registry))
  api.getRunDocument.mockResolvedValue({
    schema_version: 1,
    query: detail.query,
    title: detail.query,
    blocks: [{ kind: 'prose', markdown: detail.report!.markdown }],
    references: [],
    evidence: [],
    overview: { blocked_sources: 0 },
  })
  api.getRunTemplate.mockResolvedValue(null)
  api.getNarrative.mockImplementation(async () => ({
    headline: repaired ? '交付修复后的最终叙事' : '交付修复前的待复核叙事',
    sections: [
      {
        key: 'finish',
        title: repaired ? '完成' : '待复核',
        status: repaired ? 'done' : 'needs_review',
        lines: [],
        first_seq: 1,
        last_seq: 1,
        elapsed: 2,
      },
    ],
    counters: {},
    last_seq: 1,
  }))
  api.getWorkspace.mockResolvedValue(null)
  api.createRenderOperation.mockImplementation(async (_run, request) => {
    // The retry response remains a registry; only a fresh detail read can
    // observe the backend's new durable completion state.
    if (request.kind === 'retry') repaired = true
    return {
      id: 'operation',
      operation_id: 'operation',
      run_id: 'review-run',
      kind: request.kind,
      request_id: request.request_id,
      status: 'done',
      content_version: repaired ? ready.content_version : registry.content_version,
    }
  })

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/runs/review-run']}>
        <Routes>
          <Route element={<Outlet context={{ role: 'researcher' }} />}>
            <Route path="/runs/:id" element={<RunPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  try {
    const retry = await screen.findByRole('button', { name: '重新生成 PDF' })
    expect(view.container.querySelector('.run-head .badge')).toHaveTextContent('待复核')
    fireEvent.click(screen.getByRole('button', { name: /^待处理/ }))
    expect(screen.getByRole('list', { name: '待处理：1 项' })).toHaveTextContent('原始 PDF 生成失败')
    const readsBeforeRetry = api.getRun.mock.calls.length
    await screen.findByRole('heading', { name: '交付修复前的待复核叙事' })

    fireEvent.click(retry)

    await waitFor(() =>
      expect(view.container.querySelector('.run-head .badge')).toHaveTextContent('已完成'),
    )
    expect(api.createRenderOperation).toHaveBeenCalledWith(
      'review-run',
      expect.objectContaining({
        kind: 'retry',
        version: 'a'.repeat(64),
        format: 'pdf',
        request_id: expect.any(String),
      }),
      expect.any(AbortSignal),
    )
    expect(api.getRun.mock.calls.length).toBeGreaterThan(readsBeforeRetry)
    expect(client.getQueryData<RunDetail>(['run', 'review-run'])?.status).toBe('done')
    expect(screen.queryByRole('heading', { name: /未通过验收/ })).not.toBeInTheDocument()
    expect(view.container.querySelector('.run-next')).toBeNull()
    expect(screen.queryByRole('button', { name: '重新生成 PDF' })).not.toBeInTheDocument()
    expect(screen.getByText('自动检查通过')).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: '交付修复后的最终叙事' })).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: '交付修复前的待复核叙事' }),
    ).not.toBeInTheDocument()
  } finally {
    view.unmount()
    client.clear()
  }
})
