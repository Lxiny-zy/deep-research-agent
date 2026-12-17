import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { useResearchStream, type ResearchStreamState } from '../hooks/useResearchStream'
import { useRunDetail, useRunDocument } from '../hooks/useRuns'
import { useDeliverables, useNarrative, useRunTemplate, useWorkspace } from '../hooks/useWorkbench'
import { loadThread } from '../lib/conversation'
import type {
  DeliverableRegistry,
  ReportDocument,
  RunDetail,
  RunStatus,
  RunTemplateInfo,
  TaskTemplate,
} from '../types'
import RunPage from './RunPage'
import { preloadRunFinishedPanels } from '../components/runFinishedPanels'
import { preloadReportRenderers } from '../components/reportRenderers'
import { preloadKatex } from '../lib/katexLoader'

// 懒加载的面板 / 正文渲染器先就绪，断言与生产环境预取后的同步渲染一致
beforeAll(async () => {
  await Promise.all([preloadRunFinishedPanels(), preloadReportRenderers(), preloadKatex()])
})
import StructuredDocumentPreview from '../components/StructuredDocumentPreview'

const navigateMock = vi.hoisted(() => vi.fn())
const resumeMutateMock = vi.hoisted(() => vi.fn())

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return { ...actual, useNavigate: () => navigateMock, useOutletContext: () => ({ role: 'researcher' }) }
})
vi.mock('../hooks/useResearchStream', () => ({ useResearchStream: vi.fn() }))
vi.mock('../hooks/useRuns', () => ({
  useRunDetail: vi.fn(),
  useRunDocument: vi.fn(() => ({ data: undefined, isError: false, error: null })),
  useCancelRun: () => ({ mutate: vi.fn(), isPending: false }),
  useResumeRun: () => ({ mutate: resumeMutateMock, isPending: false, isError: false, error: null }),
}))
vi.mock('../components/DagView', () => ({ default: () => null }))
vi.mock('../components/FileTree', () => ({ default: () => null }))
vi.mock('../hooks/useWorkbench', () => ({
  useDeliverables: vi.fn(() => ({ data: undefined, isLoading: false, error: null })),
  useRunTemplate: vi.fn(() => ({ data: undefined })),
  useNarrative: vi.fn(() => ({ data: undefined })),
  useWorkspace: vi.fn(() => ({ data: undefined })),
}))
vi.mock('../components/EventTimeline', () => ({ default: () => null }))
vi.mock('../components/OrchestrationPipeline', () => ({ default: () => null }))
vi.mock('../components/ReportActions', () => ({
  default: ({ onBeforePrint }: { onBeforePrint?: () => void }) => (
    <button
      type="button"
      data-testid="mock-print-button"
      onClick={() => {
        onBeforePrint?.()
        window.print()
      }}
    >
      打印 · 存为 PDF
    </button>
  ),
}))
vi.mock('../components/StatsBar', () => ({
  default: () => <div className="stats-bar" data-testid="stats-bar" />,
}))
vi.mock('../components/StatusBadge', () => ({
  default: ({ status }: { status: string }) => <div data-testid="status">{status}</div>,
}))
vi.mock('../components/TagEditor', () => ({ default: () => null }))
vi.mock('../components/AcceptancePanel', () => ({ default: () => null }))
vi.mock('../components/ReadingMapPanel', () => ({ default: () => null }))
function renderMockMarkdownHeadings(markdown: string) {
  const lines = markdown.split(/\r?\n/)
  const nodes: React.ReactNode[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const next = lines[i + 1]
    if (line.trim() && next && /^\s*-{3,}\s*$/.test(next)) {
      nodes.push(<h2 key={i}>{line.trim()}</h2>)
      i += 1
      continue
    }
    const atx = /^(#{2,3})\s+(.+?)\s*$/.exec(line)
    if (atx) {
      if (atx[1].length === 2) nodes.push(<h2 key={i}>{atx[2]}</h2>)
      else nodes.push(<h3 key={i}>{atx[2]}</h3>)
      continue
    }
    if (line) nodes.push(<p key={i}>{line}</p>)
  }
  return nodes
}

vi.mock('../components/ReportView', () => ({
  default: ({
    markdown,
    isLive,
    findings = [],
    citations = [],
    document,
  }: {
    markdown: string
    isLive?: boolean
    findings?: unknown[]
    citations?: string[]
    document?: ReportDocument
  }) => (
    <div
      data-live={isLive ? 'true' : 'false'}
      data-findings={findings.length}
      data-citations={citations.join('|')}
      data-testid="report-markdown"
    >
      <div className="markdown-content">{renderMockMarkdownHeadings(markdown)}</div>
      {document && <StructuredDocumentPreview document={document} />}
    </div>
  ),
}))

const useResearchStreamMock = vi.mocked(useResearchStream)
const useRunDetailMock = vi.mocked(useRunDetail)
const useRunDocumentMock = vi.mocked(useRunDocument)
const useDeliverablesMock = vi.mocked(useDeliverables)
const useRunTemplateMock = vi.mocked(useRunTemplate)

beforeEach(() => {
  useDeliverablesMock.mockReturnValue({
    data: undefined,
    isLoading: false,
    error: null,
  } as ReturnType<typeof useDeliverables>)
  useRunTemplateMock.mockReturnValue({ data: undefined } as ReturnType<typeof useRunTemplate>)
})

function makeTemplateInfo(
  key: TaskTemplate['key'],
  overrides: Partial<RunTemplateInfo> & { entry?: TaskTemplate['entry'] } = {},
): RunTemplateInfo {
  const { entry = 'primary', ...info } = overrides
  return {
    template: {
      key,
      entry,
      title: key,
      tagline: '',
      description: '',
      icon: 'book',
      workflow: key,
      input_kind: key === 'paperRead' || key === 'peerReview' ? 'paper' : 'topic',
      input_label: '',
      input_placeholder: '',
      sections: [],
      deliverables: ['md'],
      examples: [],
      accepts_attachments: true,
      tier_default: 'standard',
      min_citations: 1,
      tags: [],
    },
    contract: null,
    extras: {},
    analysis: null,
    intake: null,
    ...info,
  }
}

function mockTemplate(info: RunTemplateInfo | undefined, isPending = false) {
  useRunTemplateMock.mockReturnValue({ data: info, isPending } as ReturnType<
    typeof useRunTemplate
  >)
}

function makeRegistry(overrides: Partial<DeliverableRegistry> = {}): DeliverableRegistry {
  return {
    version: 1,
    run_id: 'run-1',
    template: 'paperRead',
    title: '交付',
    status: 'pass',
    generated_at: '',
    primary: null,
    items: [],
    gates: [],
    content_version: 'a'.repeat(64),
    can_retry: true,
    ...overrides,
  }
}

function mockRegistry(registry: DeliverableRegistry) {
  useDeliverablesMock.mockReturnValue({
    data: registry,
    isLoading: false,
    error: null,
    setRegistry: vi.fn(),
  } as unknown as ReturnType<typeof useDeliverables>)
}

function makeStream(
  status: ResearchStreamState['status'],
  reportMarkdown = '',
): ResearchStreamState {
  return {
    events: [],
    reportMarkdown,
    status,
    stats: null,
    dag: null,
    elapsed: 0,
    tokens: 0,
    tokensEstimated: false,
    findings: 0,
  }
}

function makeDetail(
  status: RunStatus,
  markdown: string | null = null,
  workflowName = '',
  intent: RunDetail['intent'] = null,
  orchestration?: { attempt?: number; checkpoint?: Record<string, unknown> },
): RunDetail {
  return {
    id: 'run-1',
    query: 'query',
    status,
    created_at: null,
    total_tokens: 0,
    elapsed: 0,
    tags: [],
    interpretation: '',
    sub_questions: [],
    results: [],
    report: markdown === null ? null : { query: 'query', markdown, citations: [] },
    orchestration: workflowName
      ? {
          id: 'workflow-1',
          workflow_name: workflowName,
          status: 'succeeded',
          attempt: orchestration?.attempt,
          input: {},
          output: {},
          checkpoint: orchestration?.checkpoint,
          steps: [],
          started_at: null,
          finished_at: null,
        }
      : null,
    sources: [],
    events: [],
    manifest: null,
    metrics: null,
    intent,
  }
}

function makeIntent(intent: string): NonNullable<RunDetail['intent']> {
  return {
    intent,
    confidence: 1,
    tier: 'rule',
    risk: 'none',
    risk_confidence: 0,
    signals: [],
    escalated: false,
    scores: {},
    reason: '',
    slots: { entities: [], time_range: '', domain: '', language: '', aspects: [] },
    context_resolved: false,
    resolved_query: 'query',
    clarification: null,
  }
}

function makeDocument(
  markdown = 'structured report',
  evidence: ReportDocument['evidence'] = [],
): ReportDocument {
  return {
    schema_version: 1,
    query: 'query',
    blocks: [
      { kind: 'prose', markdown },
      {
        kind: 'table',
        id: 'hsi_reconstruction',
        title: 'Reconstruction algorithms',
        columns: [
          {
            key: 'method',
            label: 'Method',
            unit: '',
            align: 'left',
            numeric: false,
            note_ref: null,
          },
          { key: 'psnr', label: 'PSNR', unit: 'dB', align: 'right', numeric: true, note_ref: null },
        ],
        rows: [
          {
            label: 'Method A',
            citation: 1,
            cells: {
              method: {
                value: 'Method A',
                numeric: null,
                citations: [1],
                note_ref: null,
                disputed: false,
              },
              psnr: {
                value: '38.36',
                numeric: 38.36,
                citations: [1],
                note_ref: null,
                disputed: true,
              },
            },
          },
        ],
        notes: [],
        caption: '',
      },
    ],
    references: [{ index: 1, url: 'https://example.test/paper', reference: 'Paper' }],
    evidence,
    overview: {
      records: 1,
      verbatim_matched: 1,
      semantically_supported: 1,
      corroborated: 0,
      conflicted: 0,
      blocked_sources: 0,
    },
    disclaimer: 'disclaimer',
  }
}

function renderRunPage() {
  return render(
    <MemoryRouter initialEntries={['/runs/run-1']}>
      <Routes>
        <Route path="/runs/:id" element={<RunPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('RunPage database synchronization', () => {
  it('shows delayed cancellation guidance and removes it after settlement', () => {
    useResearchStreamMock.mockReturnValue(makeStream('disconnected'))
    const notice = '取消请求已保存，仍在等待执行服务完成取消。'
    const delayed = { ...makeDetail('cancelling'), status_notice: notice }
    useRunDetailMock.mockReturnValue({
      data: delayed,
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    const view = renderRunPage()
    expect(screen.getByText(notice)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '取消中' })).toBeDisabled()
    useRunDetailMock.mockReturnValue({
      data: { ...delayed, status: 'cancelled' },
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    view.rerender(
      <MemoryRouter initialEntries={['/runs/run-1']}>
        <Routes>
          <Route path="/runs/:id" element={<RunPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.queryByText(notice)).not.toBeInTheDocument()
  })

  beforeEach(() => {
    useRunDocumentMock.mockReturnValue({
      data: undefined,
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useRunDocument>)
  })

  it('keeps the full-width report live while streaming', () => {
    useResearchStreamMock.mockReturnValue(makeStream('streaming', '# partial report'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('running'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { container } = renderRunPage()
    const reportPanel = container.querySelector('.report-panel')
    expect(reportPanel).toHaveClass('is-streaming')
    expect(screen.getByTestId('report-markdown')).toHaveAttribute('data-live', 'true')

    expect(reportPanel?.parentElement).toHaveClass('run-columns')
    expect(reportPanel).toHaveClass('run-report-column')
    expect(screen.getByTestId('report-markdown')).toHaveTextContent('# partial report')
  })

  it('keeps the live report bounded after SSE disconnects while the database run is active', () => {
    useResearchStreamMock.mockReturnValue(makeStream('disconnected', 'partial stream'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('running'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { container } = renderRunPage()
    const reportPanel = container.querySelector('.report-panel')
    expect(reportPanel).toHaveClass('is-streaming')
    expect(screen.getByTestId('report-markdown')).toHaveAttribute('data-live', 'true')

    expect(reportPanel?.parentElement).toHaveClass('run-columns')
    expect(reportPanel).toHaveClass('run-report-column')
    expect(screen.getByTestId('report-markdown')).toHaveTextContent('partial stream')
  })

  afterEach(() => vi.clearAllMocks())

  it('uses a persisted complete report after the stream disconnects', () => {
    useResearchStreamMock.mockReturnValue(makeStream('disconnected', 'partial stream'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('running', 'complete database report'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()

    expect(screen.getByTestId('report-markdown')).toHaveTextContent('complete database report')
    expect(screen.getByTestId('report-markdown')).not.toHaveTextContent('partial stream')
  })

  it('falls back to the persisted markdown when the structured document request fails', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done', 'partial stream'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'legacy persisted report'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    useRunDocumentMock.mockReturnValue({
      data: undefined,
      isError: true,
      error: new Error('document unavailable'),
    } as unknown as ReturnType<typeof useRunDocument>)

    renderRunPage()

    expect(screen.getByTestId('report-markdown')).toHaveTextContent('legacy persisted report')
    expect(screen.getByTestId('report-markdown')).not.toHaveTextContent('partial stream')
    expect(screen.queryByTestId('structured-document-preview')).not.toBeInTheDocument()
  })

  it('uses the structured document after a terminal run and renders its tables', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done', 'legacy report'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'legacy report'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    useRunDocumentMock.mockReturnValue({
      data: makeDocument(),
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useRunDocument>)

    renderRunPage()

    expect(screen.getByTestId('report-markdown')).toHaveTextContent('structured report')
    expect(screen.getAllByTestId('structured-document-preview')).toHaveLength(1)
    expect(screen.getAllByTestId('structured-table-hsi_reconstruction')).toHaveLength(1)
    expect(screen.getAllByTestId('structured-table-hsi_reconstruction')[0]).toHaveTextContent(
      '38.36',
    )
    expect(screen.getAllByTestId('structured-table-hsi_reconstruction')[0]).toHaveTextContent('†')
  })

  it('defers mounting hidden PrintableReport until beforeprint or print button click', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done', 'legacy report'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'legacy report'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    useRunDocumentMock.mockReturnValue({
      data: makeDocument(),
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useRunDocument>)

    const { unmount } = renderRunPage()
    expect(screen.queryByTestId('printable-report')).not.toBeInTheDocument()

    // Triggering beforeprint synchronously mounts the hidden PrintableReport.
    act(() => {
      window.dispatchEvent(new Event('beforeprint'))
    })
    expect(screen.getByTestId('printable-report')).toBeInTheDocument()
    expect(screen.getAllByTestId('structured-document-preview')).toHaveLength(2)

    unmount()

    // Clicking the print button synchronously mounts PrintableReport before window.print().
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {
      expect(screen.getByTestId('printable-report')).toBeInTheDocument()
    })
    try {
      renderRunPage()
      expect(screen.queryByTestId('printable-report')).not.toBeInTheDocument()
      fireEvent.click(screen.getByTestId('mock-print-button'))
      expect(printSpy).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('printable-report')).toBeInTheDocument()
    } finally {
      printSpy.mockRestore()
    }
  })

  it('passes structured evidence and references to the report view', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done', 'legacy report'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'legacy report'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    useRunDocumentMock.mockReturnValue({
      data: makeDocument('structured report', [
        {
          citation: 1,
          claim_id: 'claim-1',
          statement: 'structured claim',
          quote: 'source quote',
          context: 'source context',
          source_url: 'https://example.test/paper',
          reference: 'Paper',
          source_section: 'Results',
          content_hash: 'hash',
          verbatim_verified: true,
          verification_reason: '',
          semantic_status: 'supported',
          semantic_confidence: 0.9,
          semantic_reason: '',
          consistency_status: 'clear',
          contradicts_claim_ids: [],
          contradiction_reason: '',
          corroboration_status: 'single_source',
          independent_source_count: 1,
          corroboration_reason: '',
          quantity_label: '',
          conditions_label: '',
          quantity_status: 'not_applicable',
          quantity_reason: '',
        },
      ]),
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useRunDocument>)

    renderRunPage()

    const report = screen.getByTestId('report-markdown')
    expect(report).toHaveAttribute('data-findings', '1')
    expect(report).toHaveAttribute('data-citations', 'https://example.test/paper')
  })

  it('does not opt into HSI tables for ordinary workflows', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'complete'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()

    expect(useRunDocumentMock).toHaveBeenCalledWith('run-1', {
      enabled: true,
      includeHsiTables: false,
    })
  })

  it('opts into HSI tables when the persisted workflow is hsi_review', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'complete', 'hsi_review'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()

    expect(useRunDocumentMock).toHaveBeenCalledWith('run-1', {
      enabled: true,
      includeHsiTables: true,
    })
  })

  it('opts into HSI tables when the run carries the hsi domain profile', () => {
    // 领域档案在建任务时冻结：模板自己的工作流（lit_review）按旧规则不附表，档案说了算。
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'complete', 'lit_review', makeIntent('literature_review')),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    mockTemplate(makeTemplateInfo('litReview', { domain_profile: 'hsi' }))

    renderRunPage()

    expect(useRunDocumentMock).toHaveBeenCalledWith('run-1', {
      enabled: true,
      includeHsiTables: true,
    })
    expect(useRunDocumentMock).not.toHaveBeenCalledWith('run-1', {
      enabled: true,
      includeHsiTables: false,
    })
    expect(screen.getByText('领域取证')).toBeInTheDocument()
  })

  it('keeps the legacy rules for runs without a domain profile', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'complete', 'lit_review', makeIntent('literature_review')),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    mockTemplate(makeTemplateInfo('litReview', { domain_profile: null }))

    renderRunPage()

    expect(useRunDocumentMock).toHaveBeenCalledWith('run-1', {
      enabled: true,
      includeHsiTables: false,
    })
    expect(screen.queryByText('领域取证')).not.toBeInTheDocument()
  })

  it('waits for the domain profile before requesting the structured document', () => {
    // 先按「不附表」取一份、档案到达后再换一份，会让验收与导览拿到对不上的版本。
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'complete'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    mockTemplate(undefined, true)

    renderRunPage()

    expect(useRunDocumentMock).toHaveBeenCalledWith('run-1', {
      enabled: false,
      includeHsiTables: false,
    })
    expect(useRunDocumentMock).not.toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({ enabled: true }),
    )
  })

  it('explains source-processing failures without claiming the material lacks evidence', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', '已保存的诊断结果'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    useRunDocumentMock.mockReturnValue({
      data: {
        ...makeDocument(),
        final_validation: {
          scope: 'source_processing',
          issues: ['方法子问题的模型抽取调用未完成'],
          fallback: true,
          semantic_verification: false,
          support_status: 'fail',
        },
      },
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useRunDocument>)
    renderRunPage()
    const notice = screen.getByRole('alert', { name: '材料处理未完成' })
    expect(notice).toHaveTextContent('本次没有生成正式交付')
    expect(notice).toHaveTextContent('方法子问题的模型抽取调用未完成')
    expect(notice).not.toHaveTextContent('原文没有')
  })

  it('opts into HSI tables for canonical literature review intents', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'complete', '', makeIntent('literature_review')),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()

    expect(useRunDocumentMock).toHaveBeenCalledWith('run-1', {
      enabled: true,
      includeHsiTables: true,
    })
  })

  it('does not opt into HSI tables when a non-HSI workflow is persisted even if intent is literature_review', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'complete', 'lit_review', makeIntent('literature_review')),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()

    expect(useRunDocumentMock).toHaveBeenCalledWith('run-1', {
      enabled: true,
      includeHsiTables: false,
    })
  })

  it.each(['error', 'needs_review'] as const)(
    'refetches after SSE %s and polls until the database is terminal',
    async (terminal) => {
      type Interval = (query: { state: { data?: RunDetail } }) => number | false
      let interval: Interval | undefined
      const refetch = vi.fn().mockResolvedValue(undefined)
      useResearchStreamMock.mockReturnValue(makeStream(terminal))
      useRunDetailMock.mockImplementation((_id, options) => {
        if (typeof options?.refetchInterval === 'function') {
          interval = options.refetchInterval
        }
        return {
          data: makeDetail('running'),
          isError: false,
          error: null,
          refetch,
        } as unknown as ReturnType<typeof useRunDetail>
      })

      renderRunPage()

      await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1))
      expect(interval?.({ state: { data: makeDetail('running') } })).toBe(4000)
      expect(interval?.({ state: { data: makeDetail(terminal) } })).toBe(false)
    },
  )

  it('loads review-required reports and revision actions while keeping diagnostics and disabling resume', () => {
    useResearchStreamMock.mockReturnValue({
      ...makeStream('needs_review', 'partial draft'),
      events: [
        {
          stage: 'ORCHESTRATOR',
          type: 'needs_review',
          message: '待复核',
          elapsed: 2,
          data: { status: 'needs_review', completion: { issues: [
            '必需 PDF 生成失败', '必需 PDF 生成失败', '引用需要修订', '数值需要修订', '表格需要修订',
          ] } },
        },
      ],
    })
    useRunDetailMock.mockReturnValue({
      data: makeDetail('needs_review', '待复核正文', 'litReview', null, {
        checkpoint: { saved: true },
      }),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    useDeliverablesMock.mockReturnValue({
      data: {
        version: 1,
        run_id: 'run-1',
        template: 'litReview',
        title: '待复核交付',
        status: 'fail',
        generated_at: '',
        primary: null,
        items: [],
        gates: [{ name: 'prose_evidence', status: 'fail', issues: ['引用需要修订'], metrics: {} }],
        content_version: 'a'.repeat(64),
        can_retry: true,
        content_revision: { available: true, reason: '', source_version: 'a'.repeat(64) },
      },
      isLoading: false,
      error: null,
      setRegistry: vi.fn(),
    } as unknown as ReturnType<typeof useDeliverables>)

    renderRunPage()

    expect(screen.getByTestId('status')).toHaveTextContent('needs_review')
    expect(screen.getByTestId('report-markdown')).toHaveTextContent('待复核正文')
    expect(screen.getByTestId('report-markdown')).toHaveAttribute('data-live', 'false')
    // 「下一步」是页面上唯一的修订入口：问题与操作在同一处，交付面板不再重复按钮。
    expect(screen.getByRole('heading', { name: '还有 4 项需要处理' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^待处理/ }))
    expect(screen.getByRole('list', { name: '待处理：4 项' })).toHaveTextContent('必需 PDF 生成失败')
    expect(screen.getByRole('list', { name: '待处理：4 项' }).children).toHaveLength(3)
    expect(screen.getByText('展开其余 1 项')).toBeInTheDocument()
    expect(screen.getByText('表格需要修订').closest('details')).not.toHaveAttribute('open')
    expect(screen.getAllByRole('button', { name: /修订/ })).toHaveLength(1)
    expect(screen.getByRole('button', { name: '修订正文（4 项）' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '恢复运行' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '继续追问' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '取消运行' })).not.toBeInTheDocument()
    expect(useDeliverablesMock).toHaveBeenCalledWith('run-1', true, undefined)
    expect(useRunDocumentMock).toHaveBeenCalledWith('run-1', {
      enabled: true,
      includeHsiTables: false,
    })
  })

  it.each(['idle', 'needs_review'] as const)(
    'loads persisted completion diagnostics when the stream is %s',
    (streamStatus) => {
      useResearchStreamMock.mockReturnValue({
        ...makeStream(streamStatus),
        events:
          streamStatus === 'idle'
            ? []
            : [
                {
                  stage: 'ORCHESTRATOR',
                  type: 'needs_review',
                  message: '旧诊断',
                  elapsed: 1,
                  data: { completion: { issues: ['过时的引用问题'] } },
                },
              ],
      })
      useRunDetailMock.mockReturnValue({
        data: {
          ...makeDetail('needs_review', '已保存的报告'),
          completion: { status: 'needs_review', issues: ['已持久化的版面问题'] },
        },
        isError: false,
        error: null,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useRunDetail>)

      renderRunPage()

      expect(screen.getByTestId('status')).toHaveTextContent('needs_review')
      expect(screen.getByTestId('report-markdown')).toHaveTextContent('已保存的报告')
      fireEvent.click(screen.getByRole('button', { name: /^待处理/ }))
      expect(screen.getByRole('list', { name: '待处理：1 项' })).toHaveTextContent(
        '已持久化的版面问题',
      )
      expect(screen.queryByText('过时的引用问题')).not.toBeInTheDocument()
      expect(useDeliverablesMock).toHaveBeenCalledWith('run-1', true, undefined)
    },
  )

  it('shows a done run with flagged items as complete with a pending-check list', () => {
    useResearchStreamMock.mockReturnValue(makeStream('idle'))
    useRunDetailMock.mockReturnValue({
      data: {
        ...makeDetail('done', '带待核标注的报告'),
        completion: {
          status: 'done',
          issues: [],
          flagged: [
            { gate: 'prose_evidence', issue: '第 3 行：所选摘录缺少对应句中的数值或专名' },
            { gate: 'structure', issue: '缺少章节：局限' },
          ],
        },
      },
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()

    expect(screen.getByTestId('status')).toHaveTextContent('done')
    expect(screen.getByRole('heading', { name: '完成（附 2 项待核）' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^待处理/ }))
    expect(screen.getByRole('list', { name: '待处理：2 项' })).toHaveTextContent('缺少章节：局限')
    expect(screen.queryByText(/未通过验收/)).not.toBeInTheDocument()
  })

  it('lets a persisted terminal status override a stale live stream', () => {
    useResearchStreamMock.mockReturnValue(makeStream('streaming', 'partial'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'complete'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()

    expect(screen.getByTestId('status')).toHaveTextContent('done')
  })

  it('keeps a completed report in the full-width reading surface', () => {
    useResearchStreamMock.mockReturnValue(makeStream('idle'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'complete'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { container } = renderRunPage()

    const report = container.querySelector('.run-report-column')
    expect(report?.parentElement).toHaveClass('run-columns')
    expect(report).not.toHaveClass('is-streaming')
    expect(screen.getByTestId('report-markdown')).toHaveTextContent('complete')
    expect(screen.queryByRole('group', { name: '报告阅读布局' })).not.toBeInTheDocument()
  })

  it('renders DeepSeek-style CoT only while live and skips reasoning replay once persisted', () => {
    useResearchStreamMock.mockReturnValue({
      ...makeStream('streaming', '# live draft'),
      events: [
        {
          stage: 'LLM',
          type: 'info',
          message: '',
          elapsed: 1,
          data: { call_id: 'c1', model: 'm1', reasoning_delta: '直播阶段思考内容' },
        },
      ],
    })
    useRunDetailMock.mockReturnValue({
      data: makeDetail('running'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { container, rerender } = renderRunPage()
    expect(useResearchStreamMock).toHaveBeenLastCalledWith('run-1', 0, { skipReasoning: false })
    expect(container.querySelector('.deepseek-cot')).not.toBeNull()
    expect(screen.getByText('思考中')).toBeInTheDocument()
    expect(screen.getByText('直播阶段思考内容')).toBeInTheDocument()

    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', '已落库报告'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    rerender(
      <MemoryRouter initialEntries={['/runs/run-1']}>
        <Routes>
          <Route path="/runs/:id" element={<RunPage />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(useResearchStreamMock).toHaveBeenLastCalledWith('run-1', 0, { skipReasoning: true })
    expect(container.querySelector('.model-reasoning-panel')).toBeNull()
    expect(screen.queryByText('直播阶段思考内容')).not.toBeInTheDocument()
  })
})

// --- 继续追问：绑定本次运行的原文与已核验发现 ---

describe('RunPage follow-up', () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => vi.clearAllMocks())

  it('opens QA bound to the finished run without replacing evidence with history', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'complete'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()

    fireEvent.click(screen.getByRole('button', { name: '继续追问' }))

    expect(loadThread()).toEqual([])
    expect(navigateMock).toHaveBeenCalledWith('/qa?run=run-1')
  })

  it('keeps the run binding for library-backed research', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: { ...makeDetail('done', 'complete'), project_id: 'private-project' },
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    renderRunPage()
    fireEvent.click(screen.getByRole('button', { name: '继续追问' }))
    expect(navigateMock).toHaveBeenCalledWith('/qa?run=run-1')
  })

  it('hides the follow-up action while the run is still going', () => {
    // 半截的运行没有可供下一轮指代的结论，把它塞进历史只会误导消解器。
    useResearchStreamMock.mockReturnValue(makeStream('streaming'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('running'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { container } = renderRunPage()

    expect(screen.queryByRole('button', { name: '继续追问' })).not.toBeInTheDocument()
    // 按钮不在时那条网格轨道也不该留着，否则标题与状态之间凭空多出一段空白。
    expect(container.querySelector('.run-head')).not.toHaveClass('has-followup')
  })
})

// --- 用本结果继续：幻灯片与思维导图没有首页入口，只能从已完成的结果派生 ---

describe('RunPage derivation entry', () => {
  afterEach(() => vi.clearAllMocks())

  function renderFinished() {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', 'complete'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    return renderRunPage()
  }

  const offered = {
    available: true,
    reason: '',
    source_version: 'c'.repeat(64),
    targets: ['slides' as const, 'mindmap' as const],
  }

  it.each(['paperRead', 'litReview', 'autoResearch'] as const)(
    'offers the server-listed targets on a finished %s result and leads to them from the header',
    (key) => {
      mockTemplate(makeTemplateInfo(key))
      mockRegistry(makeRegistry({ template: key, derivation: offered }))

      renderFinished()

      const group = screen.getByRole('group', { name: '用本结果继续' })
      expect(within(group).getByRole('button', { name: '生成幻灯片' })).toBeEnabled()
      expect(within(group).getByRole('button', { name: '生成思维导图' })).toBeEnabled()
      // 页头入口直达交付物区的这组动作，焦点落在第一个动作上。
      fireEvent.click(screen.getByRole('button', { name: '用本结果继续' }))
      expect(within(group).getByRole('button', { name: '生成幻灯片' })).toHaveFocus()
    },
  )

  it('shows only what the server offers, even for a template that used to be derivable', () => {
    mockTemplate(makeTemplateInfo('autoResearch'))
    mockRegistry(
      makeRegistry({
        template: 'autoResearch',
        derivation: { ...offered, targets: ['mindmap'] },
      }),
    )

    renderFinished()

    expect(screen.getByRole('button', { name: '生成思维导图' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '生成幻灯片' })).not.toBeInTheDocument()
  })

  it('gives the server reason instead of an entry when the result cannot be continued', () => {
    const reason = '同行评审的结果不能直接生成幻灯片或思维导图。'
    mockTemplate(makeTemplateInfo('peerReview'))
    mockRegistry(
      makeRegistry({
        template: 'peerReview',
        derivation: { available: false, reason, source_version: 'c'.repeat(64), targets: [] },
      }),
    )

    renderFinished()

    expect(screen.getByText(`用本结果继续暂不可用：${reason}`)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '用本结果继续' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^生成/ })).not.toBeInTheDocument()
  })

  it.each(['slides', 'mindmap'] as const)(
    'does not explain derivation on a %s task that is itself a derived product',
    (key) => {
      mockTemplate(makeTemplateInfo(key, { entry: 'derived' }))
      mockRegistry(
        makeRegistry({
          template: key,
          derivation: {
            available: false,
            reason: '只有课题调研、文献综述和论文精读可以直接生成幻灯片或思维导图。',
            source_version: 'c'.repeat(64),
            targets: [],
          },
        }),
      )

      renderFinished()

      expect(screen.getByRole('heading', { name: '交付物' })).toBeInTheDocument()
      expect(screen.queryByText(/用本结果继续/)).not.toBeInTheDocument()
    },
  )

  it('still gives the server reason on a historical task whose entry is retired', () => {
    const reason = '数据分析的结论来自统计计算，没有可供幻灯片或思维导图复用的已核验文献证据。'
    mockTemplate(makeTemplateInfo('dataAnalysis', { entry: 'retired' }))
    mockRegistry(
      makeRegistry({
        template: 'dataAnalysis',
        derivation: { available: false, reason, source_version: 'c'.repeat(64), targets: [] },
      }),
    )

    renderFinished()

    expect(screen.getByText(`用本结果继续暂不可用：${reason}`)).toBeInTheDocument()
  })

  it('hides the entry from a read-only user', () => {
    mockTemplate(makeTemplateInfo('litReview'))
    mockRegistry(makeRegistry({ template: 'litReview', can_retry: false, derivation: offered }))

    renderFinished()

    expect(screen.queryByText(/用本结果继续/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^生成/ })).not.toBeInTheDocument()
  })
})

describe('RunPage resume', () => {
  afterEach(() => vi.clearAllMocks())

  it('exposes resume when a failed run has a recoverable checkpoint', () => {
    useResearchStreamMock.mockReturnValue(makeStream('error'))
    const detail = makeDetail('error')
    detail.orchestration = {
      id: 'workflow-1',
      workflow_name: 'deep',
      status: 'failed',
      input: {},
      output: {},
      checkpoint: { scratch: { revision: 1 } },
      steps: [],
      started_at: null,
      finished_at: null,
    }
    useRunDetailMock.mockReturnValue({
      data: detail,
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()

    fireEvent.click(screen.getByRole('button', { name: '恢复运行' }))
    expect(resumeMutateMock).toHaveBeenCalledTimes(1)
  })

  // 回归：恢复后的新尝试如果立刻再次失败，DB 状态会停在 error，与恢复前
  // 完全一样。若"是否在等恢复生效"只看 status，这一刻就再也解不开——页面
  // 永远显示运行中、每 4s 轮询一次、恢复按钮不再出现。attempt 是唯一能区分
  // "同一个 error"和"新一次尝试的 error"的信号。
  it('does not latch when the resumed attempt fails again immediately', () => {
    useResearchStreamMock.mockReturnValue(makeStream('error'))
    const failed = (attempt: number) =>
      makeDetail('error', null, 'deep', null, {
        attempt,
        checkpoint: { scratch: { revision: 1 } },
      })

    resumeMutateMock.mockImplementation((_vars: unknown, opts?: { onSuccess?: () => void }) =>
      opts?.onSuccess?.(),
    )
    useRunDetailMock.mockReturnValue({
      data: failed(1),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { rerender } = renderRunPage()
    fireEvent.click(screen.getByRole('button', { name: '恢复运行' }))

    // 服务端已开始新尝试（attempt 2），但它又失败了——status 仍是 error
    useRunDetailMock.mockReturnValue({
      data: failed(2),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    rerender(
      <MemoryRouter initialEntries={['/runs/run-1']}>
        <Routes>
          <Route path="/runs/:id" element={<RunPage />} />
        </Routes>
      </MemoryRouter>,
    )

    // 回到终态：状态如实显示 error，而不是停在"运行中"
    expect(screen.getByTestId('status')).toHaveTextContent('error')
    // 且可以再次恢复，而不是把用户锁在一个没有出口的页面上
    expect(screen.getByRole('button', { name: '恢复运行' })).toBeInTheDocument()
  })

  it('treats the run as live while the resumed attempt has not been reported yet', () => {
    useResearchStreamMock.mockReturnValue(makeStream('error'))
    resumeMutateMock.mockImplementation((_vars: unknown, opts?: { onSuccess?: () => void }) =>
      opts?.onSuccess?.(),
    )
    useRunDetailMock.mockReturnValue({
      data: makeDetail('error', null, 'deep', null, {
        attempt: 1,
        checkpoint: { scratch: { revision: 1 } },
      }),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()
    fireEvent.click(screen.getByRole('button', { name: '恢复运行' }))

    // 快照还是恢复前那一份（attempt 未变），此时不能把它当权威终态，
    // 否则刚重启的实时流会被立刻关掉。
    expect(screen.queryByRole('button', { name: '恢复运行' })).not.toBeInTheDocument()
  })
})

describe('RunPage request failures and detail polling', () => {
  type Interval = (query: { state: { data?: RunDetail } }) => number | false

  function captureDetail(detail: RunDetail, refetch = vi.fn().mockResolvedValue(undefined)) {
    const captured: { interval?: Interval } = {}
    useRunDetailMock.mockImplementation((_id, options) => {
      if (typeof options?.refetchInterval === 'function') captured.interval = options.refetchInterval
      return { data: detail, isError: false, error: null, refetch } as unknown as ReturnType<
        typeof useRunDetail
      >
    })
    return captured
  }

  beforeEach(() => {
    useRunDocumentMock.mockReturnValue({
      data: undefined,
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useRunDocument>)
  })
  afterEach(() => {
    vi.mocked(useNarrative).mockReturnValue({ data: undefined } as ReturnType<typeof useNarrative>)
    vi.mocked(useWorkspace).mockReturnValue({ data: undefined } as ReturnType<typeof useWorkspace>)
  })

  it('does not poll the full detail while SSE is pushing events', () => {
    useResearchStreamMock.mockReturnValue(makeStream('streaming', 'partial'))
    const refetch = vi.fn().mockResolvedValue(undefined)
    const captured = captureDetail(makeDetail('running'), refetch)
    renderRunPage()
    expect(captured.interval?.({ state: { data: makeDetail('running') } })).toBe(false)
    expect(refetch).not.toHaveBeenCalled()
  })

  it('fetches once when SSE disconnects and keeps polling as the fallback', async () => {
    useResearchStreamMock.mockReturnValue(makeStream('streaming', 'partial'))
    const refetch = vi.fn().mockResolvedValue(undefined)
    const captured = captureDetail(makeDetail('running'), refetch)
    const view = renderRunPage()
    useResearchStreamMock.mockReturnValue(makeStream('disconnected', 'partial'))
    view.rerender(
      <MemoryRouter initialEntries={['/runs/run-1']}>
        <Routes>
          <Route path="/runs/:id" element={<RunPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1))
    expect(captured.interval?.({ state: { data: makeDetail('running') } })).toBe(4000)
    expect(captured.interval?.({ state: { data: makeDetail('done') } })).toBe(false)
  })

  it('tells a failed structured document apart from a pending one and offers a retry', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    captureDetail(makeDetail('done', 'persisted report'))
    const refetchDocument = vi.fn()
    useRunDocumentMock.mockReturnValue({
      data: undefined,
      isError: true,
      isFetching: false,
      error: new Error('网关超时'),
      refetch: refetchDocument,
    } as unknown as ReturnType<typeof useRunDocument>)
    renderRunPage()
    const notice = screen.getByRole('alert', { name: '结构化报告读取失败' })
    expect(notice).toHaveTextContent('网关超时')
    expect(notice).toHaveTextContent('阅读导览与人工验收')
    fireEvent.click(within(notice).getByRole('button', { name: '重试' }))
    expect(refetchDocument).toHaveBeenCalledTimes(1)
    // 正文照常按已保存的版本显示
    expect(screen.getByTestId('report-markdown')).toHaveTextContent('persisted report')
  })

  it('shows step and narrative failures with a retry for a finished run', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    captureDetail(makeDetail('done', 'report'))
    const refetchNarrative = vi.fn()
    const refetchWorkspace = vi.fn()
    vi.mocked(useNarrative).mockReturnValue({
      data: undefined,
      isError: true,
      error: new Error('读取超时'),
      isFetching: false,
      refetch: refetchNarrative,
    } as unknown as ReturnType<typeof useNarrative>)
    vi.mocked(useWorkspace).mockReturnValue({
      data: undefined,
      isError: true,
      error: new Error('读取超时'),
      isFetching: false,
      refetch: refetchWorkspace,
    } as unknown as ReturnType<typeof useWorkspace>)
    renderRunPage()
    expect(screen.queryByText('流程启动后这里会列出每个步骤。')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试读取进展' }))
    fireEvent.click(screen.getByRole('button', { name: '重试读取运行步骤' }))
    expect(refetchNarrative).toHaveBeenCalledTimes(1)
    expect(refetchWorkspace).toHaveBeenCalledTimes(1)
  })
})

describe('RunPage 终态首屏专著直达、章节目录与任务谱系回链', () => {
  afterEach(() => vi.clearAllMocks())

  it('终态默认折叠遥测抽屉让正文首屏直达，同时保留任务摘要与领域档案，支持按需挂载运行遥测、DOM 提取 h2/h3 目录并展示母任务回链', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    mockTemplate({
      ...makeTemplateInfo('litReview'),
      domain_profile: 'hsi',
      revision_source: { parent_run_id: 'parent-run-42', source_version: 'v1' },
    } as unknown as RunTemplateInfo)
    const detail = makeDetail(
      'done',
      '# 标题\n\n## 第一章 研究背景\n\n内容段落。\n\n### 1.1 核心定义\n\n细化说明。\n\n## 第二章 方法对比\n\n对比结论。',
    )
    useRunDetailMock.mockReturnValue({
      data: detail,
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { container } = renderRunPage()

    // 母任务谱系回链
    const lineage = screen.getByRole('link', { name: /源自母任务 #parent-r/ })
    expect(lineage).toHaveAttribute('href', '/runs/parent-run-42')

    // 终态默认可见任务摘要与高光谱领域档案，且遥测抽屉收起时不挂载重组件
    expect(screen.getByText(/高光谱计算成像/)).toBeVisible()
    expect(container.querySelector('.run-telemetry-drawer')).toBeNull()
    expect(container.querySelector('.stats-bar')).toBeNull()

    const toggleBtn = screen.getByRole('button', { name: '运行遥测' })
    fireEvent.click(toggleBtn)
    expect(container.querySelector('.run-telemetry-drawer')).not.toBeNull()
    expect(container.querySelector('.stats-bar')).not.toBeNull()

    // 左侧基于 DOM 提取 h2 / h3 章节目录树并默认激活「专著章节」
    const tocNav = screen.getByRole('navigation', { name: '专著章节目录' })
    expect(within(tocNav).getByRole('button', { name: /第一章 研究背景/ })).toBeInTheDocument()
    expect(within(tocNav).getByRole('button', { name: /1\.1 核心定义/ })).toBeInTheDocument()
    expect(within(tocNav).getByRole('button', { name: /第二章 方法对比/ })).toBeInTheDocument()
  })

  it('TOC 从 DOM 构建并精准跳转到 Setext 与参考文献之后的章节，无正文标题时不渲染目录', () => {
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    const detail = makeDetail(
      'done',
      '引言总览\n---\n\n内容。\n\n## 参考文献\n\n[1] ref\n\n## 第三章 结论\n\n收尾。',
    )
    useRunDetailMock.mockReturnValue({
      data: detail,
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { container, unmount } = renderRunPage()
    const tocNav = screen.getByRole('navigation', { name: '专著章节目录' })
    const buttons = within(tocNav).getAllByRole('button')
    expect(buttons.map((btn) => btn.textContent)).toEqual(['01引言总览', '02第三章 结论'])

    const h2s = Array.from(container.querySelectorAll<HTMLElement>('.markdown-content h2'))
    expect(h2s).toHaveLength(3)
    h2s[0].getBoundingClientRect = () => ({ top: 200 } as DOMRect)
    h2s[1].getBoundingClientRect = () => ({ top: 500 } as DOMRect)
    h2s[2].getBoundingClientRect = () => ({ top: 900 } as DOMRect)

    fireEvent.click(within(tocNav).getByRole('button', { name: /第三章 结论/ }))
    expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ top: 900 - 84 }))
    unmount()

    // 无正文标题时即使存在 document.sections 也不渲染 TOC
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', '只有一段纯正文，没有标题。'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    useRunDocumentMock.mockReturnValue({
      data: {
        schema_version: 1,
        query: 'q',
        blocks: [],
        references: [],
        evidence: [],
        sections: [{ id: 's1', level: 2, title: '不应回退的章节', blocks: [] }],
        overview: {
          records: 0,
          verbatim_matched: 0,
          semantically_supported: 0,
          corroborated: 0,
          conflicted: 0,
          blocked_sources: null,
        },
        disclaimer: '',
      },
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useRunDocument>)

    renderRunPage()
    expect(screen.queryByRole('navigation', { name: '专著章节目录' })).not.toBeInTheDocument()
    scrollToSpy.mockRestore()
  })

  it('审定刻度条不把未核验的 stats.sources 混作核验发现数', () => {
    useResearchStreamMock.mockReturnValue({
      ...makeStream('done'),
      stats: { elapsed: 12, total_tokens: 120, sources: 20 },
      findings: 3,
    })
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', '无引用的正文。'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()
    const ruler = screen.getByRole('region', { name: '审定与运行摘要' })
    expect(ruler).toHaveTextContent('3 条核验发现')
    expect(ruler).not.toHaveTextContent('20')
  })

  it('offers a manual reconnect button when live stream is disconnected and increments restartToken on click', () => {
    useResearchStreamMock.mockReturnValue(makeStream('disconnected'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('running'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    renderRunPage()
    const initialToken = useResearchStreamMock.mock.calls.at(-1)?.[1]
    expect(initialToken).toBe(0)

    const reconnectBtn = screen.getByRole('button', { name: '重新连接' })
    fireEvent.click(reconnectBtn)
    expect(useResearchStreamMock.mock.calls.at(-1)?.[1]).toBe(1)
  })
})

describe('RunPage B+1 工作台与悬浮阅读控制条', () => {
  const originalInnerWidth = window.innerWidth

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    localStorage.clear()
    delete document.documentElement.dataset.readingDensity
  })

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
    vi.clearAllMocks()
    localStorage.clear()
    delete document.documentElement.dataset.readingDensity
  })

  it('展示悬浮阅读控制条，支持切换阅读密度、沉浸精读及左右轨道折叠/宽幅切换，且无冲突时不显示跳至冲突按钮', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', '## 第一章\n\n这是一段已审定正文。'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)

    const { container } = renderRunPage()
    const dock = screen.getByRole('toolbar', { name: '阅读与核验控制条' })

    // 默认标准密度，单击 Aa 依次切换至舒朗 17px → 紧凑 14.5px 并同步到 html 与 localStorage
    const densityBtn = within(dock).getByRole('button', { name: /标准 15\.5px/ })
    fireEvent.click(densityBtn)
    expect(document.documentElement.dataset.readingDensity).toBe('relaxed')
    expect(localStorage.getItem('sr_reading_density')).toBe('relaxed')
    expect(within(dock).getByRole('button', { name: /舒朗 17px/ })).toBeInTheDocument()

    // 无冲突时不得伪造冲突跳转按钮
    expect(within(dock).queryByRole('button', { name: /跳至冲突/ })).toBeNull()

    // 沉浸精读切换（点击与快捷键 F）
    const focusBtn = within(dock).getByRole('button', { name: '沉浸精读' })
    fireEvent.click(focusBtn)
    expect(container.querySelector('.run-workbench-grid')).toHaveClass('is-focus-reading')
    expect(container.querySelector('.run-reading-progress')).not.toBeNull()

    fireEvent.keyDown(window, { key: 'f' })
    expect(container.querySelector('.run-workbench-grid')).not.toHaveClass('is-focus-reading')

    // 左右栏折叠与右栏宽幅切换
    fireEvent.click(screen.getByRole('button', { name: '收起目录' }))
    expect(container.querySelector('.run-workbench-grid')).toHaveClass('is-left-collapsed')
    fireEvent.click(screen.getByRole('button', { name: '展开目录' }))
    expect(container.querySelector('.run-workbench-grid')).not.toHaveClass('is-left-collapsed')

    fireEvent.click(screen.getByRole('button', { name: '切换宽幅对勘（420px）' }))
    expect(container.querySelector('.run-workbench-grid')).toHaveClass('is-right-wide')
    fireEvent.click(screen.getByRole('button', { name: '收起对勘席' }))
    expect(container.querySelector('.run-workbench-grid')).toHaveClass('is-right-collapsed')
  })

  it('存在冲突证据时在悬浮条展示「跳至冲突」按钮与真实计数', () => {
    useResearchStreamMock.mockReturnValue(makeStream('done'))
    useRunDetailMock.mockReturnValue({
      data: makeDetail('done', '## 结论\n\n存在分歧的指标 [1]。'),
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useRunDetail>)
    useRunDocumentMock.mockReturnValue({
      data: makeDocument('## 结论\n\n存在分歧的指标 [1]。', [
        {
          citation: 1,
          claim_id: 'claim-conflict',
          statement: '冲突论断',
          quote: 'disputed quote',
          context: 'disputed context',
          source_url: 'https://example.test/paper',
          reference: 'Paper',
          source_section: 'Results',
          content_hash: 'hash',
          verbatim_verified: true,
          verification_reason: '',
          semantic_status: 'supported',
          semantic_confidence: 0.9,
          semantic_reason: '',
          consistency_status: 'conflicted',
          contradicts_claim_ids: ['claim-other'],
          contradiction_reason: '数值不一致',
          corroboration_status: 'disputed',
          independent_source_count: 1,
          corroboration_reason: '',
          quantity_label: '',
          conditions_label: '',
          quantity_status: 'not_applicable',
          quantity_reason: '',
        },
      ]),
      isError: false,
      error: null,
    } as unknown as ReturnType<typeof useRunDocument>)

    renderRunPage()
    const dock = screen.getByRole('toolbar', { name: '阅读与核验控制条' })
    const conflictBtn = within(dock).getByRole('button', { name: /跳至冲突/ })
    expect(conflictBtn).toHaveTextContent('1')
  })
})
