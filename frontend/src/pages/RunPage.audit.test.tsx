import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { preloadKatex } from '../lib/katexLoader'
import { preloadReportRenderers } from '../components/reportRenderers'
import { preloadRunFinishedPanels } from '../components/runFinishedPanels'
import { preloadQaAnswerBody } from '../components/qaAnswerBodyLoader'
import { useResearchStream, type ResearchStreamState } from '../hooks/useResearchStream'
import { useRunDetail, useRunDocument } from '../hooks/useRuns'
import { useDeliverables } from '../hooks/useWorkbench'
import { seedQaDraft, useQaDraft } from '../hooks/useQaDraft'
import type {
  DeliverableRegistry,
  ReportBibliography,
  ReportDocument,
  ReportEvidence,
  RunDetail,
  RunStatus,
} from '../types'
import RunPage from './RunPage'
import QaPage from './QaPage'

beforeAll(async () => {
  await Promise.all([
    preloadRunFinishedPanels(),
    preloadReportRenderers(),
    preloadKatex(),
    preloadQaAnswerBody(),
  ])
})

const apiMocks = vi.hoisted(() => ({
  listConversations: vi.fn(),
  getConversation: vi.fn(),
  getReader: vi.fn(),
  listProjects: vi.fn(),
}))

vi.mock('../api/client', async () => ({
  ...(await vi.importActual<typeof import('../api/client')>('../api/client')),
  ...apiMocks,
}))
vi.mock('../hooks/useResearchStream', () => ({ useResearchStream: vi.fn() }))
vi.mock('../hooks/useRuns', () => ({
  useRunDetail: vi.fn(),
  useRunDocument: vi.fn(() => ({ data: undefined, isError: false, error: null })),
  useCancelRun: () => ({ mutate: vi.fn(), isPending: false }),
  useResumeRun: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
}))
vi.mock('../hooks/useWorkbench', () => ({
  useDeliverables: vi.fn(() => ({ data: undefined, isLoading: false, error: null })),
  useRunTemplate: vi.fn(() => ({ data: undefined, isPending: false })),
  useNarrative: vi.fn(() => ({ data: undefined })),
  useWorkspace: vi.fn(() => ({ data: undefined })),
}))
vi.mock('../components/DagView', () => ({ default: () => null }))
vi.mock('../components/FileTree', () => ({ default: () => null }))
vi.mock('../components/EventTimeline', () => ({ default: () => null }))
vi.mock('../components/OrchestrationPipeline', () => ({ default: () => null }))
vi.mock('../components/ReportActions', () => ({ default: () => null }))
vi.mock('../components/StatsBar', () => ({ default: () => null }))
vi.mock('../components/StatusBadge', () => ({
  default: ({ status }: { status: string }) => <span data-testid="status">{status}</span>,
}))
vi.mock('../components/TagEditor', () => ({ default: () => null }))
vi.mock('../components/AcceptancePanel', () => ({ default: () => null }))
vi.mock('../components/ReadingMapPanel', () => ({ default: () => null }))
vi.mock('../components/ToastProvider', () => ({
  useToast: () => ({ show: vi.fn() }),
}))

const useResearchStreamMock = vi.mocked(useResearchStream)
const useRunDetailMock = vi.mocked(useRunDetail)
const useRunDocumentMock = vi.mocked(useRunDocument)
const useDeliverablesMock = vi.mocked(useDeliverables)

function makeStream(status: ResearchStreamState['status'] = 'done'): ResearchStreamState {
  return {
    events: [],
    reportMarkdown: '',
    status,
    stats: null,
    dag: null,
    elapsed: 12,
    tokens: 0,
    tokensEstimated: false,
    findings: 0,
  }
}

function makeDetail(status: RunStatus, markdown: string): RunDetail {
  return {
    id: 'run-1',
    query: 'audit test query',
    status,
    created_at: null,
    total_tokens: 0,
    elapsed: 12,
    tags: [],
    interpretation: '',
    sub_questions: [],
    results: [],
    report: { query: 'audit test query', markdown, citations: [] },
    orchestration: null,
    sources: [],
    events: [],
    manifest: null,
    metrics: null,
    intent: null,
  }
}

function makeEvidence(over: Partial<ReportEvidence> & { citation: number; claim_id: string; source_url: string }): ReportEvidence {
  return {
    support_id: `sup-${over.claim_id}`,
    statement: over.statement ?? 'claim statement',
    quote: over.quote ?? 'verbatim quote',
    context: over.context ?? 'verbatim quote context',
    reference: over.reference ?? 'Paper Ref',
    source_section: 'Results',
    content_hash: 'abcdef1234567890',
    verbatim_verified: true,
    verification_reason: '',
    semantic_status: 'supported',
    semantic_confidence: 0.9,
    semantic_reason: '',
    consistency_status: over.consistency_status ?? 'clear',
    contradicts_claim_ids: over.contradicts_claim_ids ?? [],
    contradiction_reason: over.contradiction_reason ?? '',
    corroboration_status: over.corroboration_status ?? 'single_source',
    independent_source_count: 1,
    corroboration_reason: '',
    quantity_label: '',
    conditions_label: '',
    quantity_status: 'not_applicable',
    quantity_reason: '',
    ...over,
  }
}

function renderAuditApp(initialEntry = '/runs/run-1') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route element={<Outlet context={{ role: 'researcher' }} />}>
            <Route path="/runs/:id" element={<RunPage />} />
            <Route path="/qa/:id?" element={<QaPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function DraftProbe({ scope }: { scope: string }) {
  const { draft } = useQaDraft(scope)
  return <div data-testid="draft-probe">{draft}</div>
}

describe('RunPage audit regressions', () => {
  const originalInnerWidth = window.innerWidth
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      get matches() {
        return query === '(max-width: 1179px)' ? window.innerWidth < 1180 : false
      },
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDocumentMock.mockReturnValue({
      data: undefined,
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useRunDocument>)
    useDeliverablesMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof useDeliverables>)
    apiMocks.listConversations.mockResolvedValue({ items: [], total: 0 })
    apiMocks.getReader.mockResolvedValue({
      id: 'run-1',
      status: 'done',
      can_ask: true,
    })
    apiMocks.listProjects.mockResolvedValue([])
  })

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
    window.matchMedia = originalMatchMedia
    vi.clearAllMocks()
    sessionStorage.clear()
    localStorage.clear()
  })

  it('RV-04: seedQaDraft 同步内存 Map 与 sessionStorage，划词追问进入全新 QA 时即使已有旧草稿也填入初始追问', async () => {
    seedQaDraft('new:run-1', '旧的未发送草稿')
    const { unmount } = render(<DraftProbe scope="new:run-1" />)
    expect(screen.getByTestId('draft-probe')).toHaveTextContent('旧的未发送草稿')
    expect(sessionStorage.getItem('dr_qa_draft_new:run-1')).toBe('旧的未发送草稿')
    unmount()

    const markdown = '## 结论\n\n高光谱重建模型在室内基准上达到 38.36 dB 的平均峰值信噪比。'
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', markdown),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { container } = renderAuditApp('/runs/run-1')
    const paragraph = container.querySelector('.report.markdown-content p')!
    const textNode = paragraph.firstChild!
    const excerpt = '高光谱重建模型在室内基准上达到 38.36 dB'
    const getSelectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false,
      rangeCount: 1,
      anchorNode: textNode,
      focusNode: textNode,
      toString: () => excerpt,
      getRangeAt: () => ({
        getBoundingClientRect: () =>
          ({ top: 240, bottom: 260, left: 160, right: 360, width: 200, height: 20 }) as DOMRect,
      }),
      removeAllRanges: vi.fn(),
    } as unknown as Selection)

    try {
      fireEvent.mouseUp(paragraph)
      const askBtn = await screen.findByRole('button', { name: '追问这段依据' })
      fireEvent.click(askBtn)

      const qaInput = await screen.findByLabelText('输入问题')
      const expectedPrompt = `请针对报告中的这段表述核查原文依据与边界条件：\n「${excerpt}」`
      expect(qaInput).toHaveValue(expectedPrompt)
      expect(sessionStorage.getItem('dr_qa_draft_new:run-1')).toBe(expectedPrompt)
    } finally {
      getSelectionSpy.mockRestore()
    }
  })

  it('RV-05: 连续点击悬浮条「跳至冲突」两次仍保持 EvidencePanel 打开并切换冲突引用', () => {
    const urls = ['https://conflict-1.example/a', 'https://conflict-2.example/b']
    const ids = ['a'.repeat(24), 'b'.repeat(24)]
    const markdown = '## 结论\n\n第一处分歧 [1]，第二处分歧 [2]。'
    const bibliography: ReportBibliography = {
      source_body: markdown,
      body: `## 结论\n\n第一处分歧 [[1]](#cite-o-${ids[0]})，第二处分歧 [[2]](#cite-o-${ids[1]})。`,
      binding_status: 'bound',
      documents: [
        { index: 1, identity: 'd1', title: 'Conflict Doc 1', reference: 'Ref 1', url: urls[0], locations: [1] },
        { index: 2, identity: 'd2', title: 'Conflict Doc 2', reference: 'Ref 2', url: urls[1], locations: [2] },
      ],
      locations: urls.map((url, idx) => ({
        index: idx + 1,
        document: idx + 1,
        url,
        label: '',
        content_hashes: [],
      })),
      occurrences: [
        {
          id: ids[0],
          run: 0,
          document: 1,
          locations: [1],
          unit_id: 'u1',
          scope: 'reviewed_unit',
          evidence_ids: ['sup-c1'],
        },
        {
          id: ids[1],
          run: 0,
          document: 2,
          locations: [2],
          unit_id: 'u2',
          scope: 'reviewed_unit',
          evidence_ids: ['sup-c2'],
        },
      ],
    }
    const doc: ReportDocument = {
      schema_version: 1,
      query: 'q',
      blocks: [{ kind: 'prose', markdown }],
      bibliography,
      references: urls.map((url, i) => ({ index: i + 1, url, reference: `Ref ${i + 1}` })),
      evidence: [
        makeEvidence({
          citation: 1,
          claim_id: 'c1',
          source_url: urls[0],
          statement: '第一冲突论断',
          quote: 'FIRST_CONFLICT_QUOTE',
          consistency_status: 'conflicted',
          corroboration_status: 'disputed',
        }),
        makeEvidence({
          citation: 2,
          claim_id: 'c2',
          source_url: urls[1],
          statement: '第二冲突论断',
          quote: 'SECOND_CONFLICT_QUOTE',
          consistency_status: 'conflicted',
          corroboration_status: 'disputed',
        }),
      ],
      overview: {
        records: 2,
        verbatim_matched: 2,
        semantically_supported: 2,
        corroborated: 0,
        conflicted: 2,
        blocked_sources: 0,
      },
      disclaimer: '',
    }

    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', markdown),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    useRunDocumentMock.mockReturnValue({
      data: doc,
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useRunDocument>)

    renderAuditApp('/runs/run-1')

    const dock = screen.getByRole('toolbar', { name: '阅读与核验控制条' })
    const conflictBtn = within(dock).getByRole('button', { name: /跳至冲突/ })
    expect(conflictBtn).toHaveTextContent('2')

    fireEvent.click(conflictBtn)
    expect(screen.getByRole('dialog', { name: '引用 1 的证据' })).toBeInTheDocument()
    expect(screen.getByText('FIRST_CONFLICT_QUOTE')).toBeInTheDocument()

    fireEvent.click(conflictBtn)
    expect(screen.getByRole('dialog', { name: '引用 2 的证据' })).toBeInTheDocument()
    expect(screen.getByText('SECOND_CONFLICT_QUOTE')).toBeInTheDocument()
  })

  it('T2-F06: 桌面收起左右轨后缩小至窄屏 (<1180px) 时不锁死面板 hidden 属性', () => {
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', '## 第一章\n\n内容段落。'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { container } = renderAuditApp('/runs/run-1')

    fireEvent.click(screen.getByRole('button', { name: '收起目录' }))
    fireEvent.click(screen.getByRole('button', { name: '收起对勘席' }))

    const grid = container.querySelector('.run-workbench-grid')!
    const leftBody = container.querySelector('.run-left-pane .run-pane-body')!
    const rightBody = container.querySelector('.run-right-pane .run-pane-body')!
    expect(grid).toHaveClass('is-left-collapsed', 'is-right-collapsed')
    expect(leftBody).toHaveAttribute('hidden')
    expect(rightBody).toHaveAttribute('hidden')

    act(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 960 })
      window.dispatchEvent(new Event('resize'))
    })

    expect(grid).not.toHaveClass('is-left-collapsed')
    expect(grid).not.toHaveClass('is-right-collapsed')
    expect(leftBody).not.toHaveAttribute('hidden')
    expect(rightBody).not.toHaveAttribute('hidden')
  })

  it('T2-F07: 存在 [aria-modal="true"] 弹窗时拦截 f 与 Escape 全局阅读快捷键', () => {
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', '## 第一章\n\n内容段落。'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { container } = renderAuditApp('/runs/run-1')
    const grid = container.querySelector('.run-workbench-grid')!

    fireEvent.keyDown(window, { key: 'f' })
    expect(grid).toHaveClass('is-focus-reading')

    const modal = document.createElement('div')
    modal.setAttribute('aria-modal', 'true')
    document.body.appendChild(modal)
    try {
      fireEvent.keyDown(window, { key: 'f' })
      expect(grid).toHaveClass('is-focus-reading')
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(grid).toHaveClass('is-focus-reading')
    } finally {
      modal.remove()
    }

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(grid).not.toHaveClass('is-focus-reading')
  })

  it('T2-F10 / T4-06 / T2-F13: 忽略 .structured-chart-data 重复冲突计数、不污染末章 TOC 圆点、控制条位于 .run-report-stage 且仅建议 warn 门计入通过', () => {
    const urls = ['https://prose.example/ok', 'https://table-conflict.example/disputed']
    const idOk = '1'.repeat(24)
    const markdown = '## 第一章 研究背景\n\n正文引用正常来源 [1]。'
    const bibliography: ReportBibliography = {
      source_body: markdown,
      body: `## 第一章 研究背景\n\n正文引用正常来源 [[1]](#cite-o-${idOk})。`,
      binding_status: 'bound',
      documents: [
        { index: 1, identity: 'd1', title: 'Prose Ok', reference: 'Ok', url: urls[0], locations: [1] },
        { index: 2, identity: 'd2', title: 'Table Conflict', reference: 'Conflict', url: urls[1], locations: [2] },
      ],
      locations: urls.map((url, i) => ({
        index: i + 1,
        document: i + 1,
        url,
        label: '',
        content_hashes: [],
      })),
      occurrences: [
        {
          id: idOk,
          run: 0,
          document: 1,
          locations: [1],
          unit_id: 'u1',
          scope: 'reviewed_unit',
          evidence_ids: ['sup-ok'],
        },
      ],
    }
    const doc: ReportDocument = {
      schema_version: 1,
      query: 'q',
      blocks: [
        { kind: 'prose', markdown },
        {
          kind: 'table',
          id: 't1',
          title: '基准对照',
          columns: [
            { key: 'psnr', label: 'PSNR', unit: 'dB', align: 'right', numeric: true, note_ref: null },
          ],
          rows: [
            {
              label: 'Model A',
              citation: 2,
              cells: {
                psnr: { value: '38.36', numeric: 38.36, citations: [], note_ref: null, disputed: false },
              },
            },
          ],
          notes: [],
          caption: '',
        },
        {
          kind: 'chart',
          id: 'c1',
          title: 'PSNR 图示',
          form: 'bar',
          source_table: 't1',
          value_columns: ['psnr'],
          x_column: '',
          emphasis: '',
          y_label: 'dB',
          caption: '',
        },
      ],
      bibliography,
      references: urls.map((url, i) => ({ index: i + 1, url, reference: `Ref ${i + 1}` })),
      evidence: [
        makeEvidence({
          citation: 1,
          claim_id: 'ok',
          source_url: urls[0],
          consistency_status: 'clear',
          corroboration_status: 'single_source',
        }),
        makeEvidence({
          citation: 2,
          claim_id: 'table-conflict',
          source_url: urls[1],
          consistency_status: 'conflicted',
          corroboration_status: 'disputed',
        }),
      ],
      overview: {
        records: 2,
        verbatim_matched: 2,
        semantically_supported: 2,
        corroborated: 0,
        conflicted: 1,
        blocked_sources: 0,
      },
      disclaimer: '',
    }

    const registry: DeliverableRegistry = {
      version: 1,
      run_id: 'run-1',
      template: 'autoResearch',
      title: '交付',
      status: 'warn',
      generated_at: '',
      primary: null,
      items: [],
      gates: [
        { name: 'citation', status: 'pass', issues: [], metrics: {} },
        {
          name: 'style',
          status: 'warn',
          issues: ['（建议）可补充图注单位'],
          advisories: ['可补充图注单位'],
          blocking_issues: [],
          metrics: {},
        },
      ],
      content_version: 'a'.repeat(64),
      can_retry: true,
    }

    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', markdown),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    useRunDocumentMock.mockReturnValue({
      data: doc,
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useRunDocument>)
    useDeliverablesMock.mockReturnValue({
      data: registry,
      isLoading: false,
      error: null,
      setRegistry: vi.fn(),
    } as unknown as ReturnType<typeof useDeliverables>)

    const { container } = renderAuditApp('/runs/run-1')

    // T2-F10: 源表冲突 citation 2 计 1 次，.structured-chart-data 内重复表不计入
    const dock = screen.getByRole('toolbar', { name: '阅读与核验控制条' })
    expect(within(dock).getByRole('button', { name: /跳至冲突/ })).toHaveTextContent('1')

    // T2-F10: 末章 TOC 只统计正文自身 1 处正常引用，不被结构化表格冲突污染
    const tocNav = screen.getByRole('navigation', { name: '专著章节目录' })
    const chapterDot = tocNav.querySelector('.run-toc-dot')!
    expect(chapterDot).toHaveClass('is-verified')
    expect(chapterDot).not.toHaveClass('is-conflict')
    expect(chapterDot).toHaveAttribute('title', '1 处核验引用')

    // T4-06: .run-report-stage 包裹 .run-report-card 与 .run-floating-dock，且早于 .run-diagnostics
    const stage = container.querySelector('.run-report-column > .run-report-stage')!
    expect(stage).not.toBeNull()
    expect(stage.querySelector('.run-report-card')).not.toBeNull()
    expect(stage.querySelector('.run-floating-dock')).toBe(dock)

    // T2-F13: 仅建议 warn 门计入 2/2 质量门通过
    const ruler = screen.getByRole('region', { name: '审定与运行摘要' })
    expect(ruler).toHaveTextContent('2/2 质量门通过')

    // Rail tablist ARIA & ArrowLeft/ArrowRight 导航
    const leftTablist = screen.getByRole('tablist', { name: '左栏视图' })
    const [tocTab, stepsTab] = within(leftTablist).getAllByRole('tab')
    expect(tocTab).toHaveAttribute('aria-controls')
    expect(tocTab).toHaveAttribute('tabindex', '0')
    expect(stepsTab).toHaveAttribute('tabindex', '-1')
    tocTab.focus()
    fireEvent.keyDown(leftTablist, { key: 'ArrowRight' })
    expect(stepsTab).toHaveAttribute('aria-selected', 'true')
    expect(stepsTab).toHaveAttribute('tabindex', '0')
    expect(stepsTab).toHaveFocus()
  })
})
