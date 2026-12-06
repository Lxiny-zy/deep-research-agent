import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { TaskTemplate } from '../types'
import NewResearchPage from './NewResearchPage'

const mocks = vi.hoisted(() => ({
  createRun: vi.fn(),
  assessIntent: vi.fn(),
  parseDatasetFile: vi.fn(),
  uploadAttachment: vi.fn(),
  mergeDatasetTables: vi.fn(),
}))

const COLUMNS = [
  { name: 'method', type: '文本' },
  { name: 'psnr', type: '数值' },
]

function sheet(name: string, csv: string, rows: number) {
  return { name, csv, rows, columns: COLUMNS, chars: csv.length }
}

vi.mock('../api/client', () => mocks)
vi.mock('../hooks/useConfig', () => ({
  useConfig: () => ({ data: { require_corroboration: false } }),
}))
vi.mock('../hooks/useLibrary', () => ({
  useProjects: () => ({ data: [{ id: 'p1', name: '光谱重建', included_source_count: 2 }] }),
}))
vi.mock('../components/ResourcePreflightPanel', () => ({ default: () => null }))

// 入口层级与服务端一致：核心场景可直接新建，幻灯片、思维导图从结果继续生成，
// 数据分析不再提供入口。
const ENTRY: Partial<Record<TaskTemplate['key'], TaskTemplate['entry']>> = {
  dataAnalysis: 'retired',
  slides: 'derived',
  mindmap: 'derived',
}

function template(key: TaskTemplate['key'], title: string, workflow: string): TaskTemplate {
  return {
    key,
    entry: ENTRY[key] ?? 'primary',
    title,
    tagline: `${title}说明`,
    description: '',
    icon: 'shield',
    workflow,
    input_kind: key === 'peerReview' ? 'paper' : key === 'dataAnalysis' ? 'dataset' : 'topic',
    input_label: `${title}输入`,
    input_placeholder: `${title}占位`,
    sections: [],
    deliverables: ['md', 'pdf'],
    examples: [],
    accepts_attachments: true,
    tier_default: 'standard',
    min_citations: 1,
    tags: [],
    supports_library: !['peerReview', 'paperRead', 'dataAnalysis'].includes(key),
  }
}

const RESEARCH = {
  ...template('autoResearch', '深度研究', 'deep'),
  default_strategy: 'deep' as const,
  strategies: [
    { key: 'deep' as const, label: '深度检索', description: '多轮补洞', workflow: 'deep' },
    { key: 'quick' as const, label: '快速检索', description: '检索一轮', workflow: 'quick' },
  ],
}

const TEMPLATES: TaskTemplate[] = [
  RESEARCH,
  {
    ...template('litReview', '文献综述', 'lit_review'),
    default_strategy: 'deep' as const,
    strategies: [
      { key: 'deep' as const, label: '深度检索', description: '检索文献', workflow: 'lit_review' },
      {
        key: 'none' as const,
        label: '仅指定文献',
        description: '比较指定材料',
        workflow: 'lit_review_provided',
      },
    ],
  },
  template('peerReview', '同行评审', 'peer_review'),
  {
    ...template('dataAnalysis', '数据分析', 'data_analysis'),
    examples: ['各组实验指标是否存在统计显著差异？'],
  },
  ...(['slides', 'mindmap'] as const).map((key) => ({
    ...template(key, key === 'slides' ? '幻灯片' : '思维导图', key),
    default_strategy: 'quick' as const,
    strategies: [
      { key: 'quick' as const, label: '快速检索', description: '检索资料', workflow: key },
      {
        key: 'none' as const,
        label: '仅指定材料',
        description: '整理指定材料',
        workflow: `${key}_provided`,
      },
    ],
  })),
]

let servedTemplates = TEMPLATES

/**
 * 入口层级是数据驱动的：把指定模板标回 primary，它就重新出现在首页。
 * 页面里保留的数据分析、幻灯片、思维导图输入分支靠这个继续覆盖。
 */
function restoreEntry(...keys: TaskTemplate['key'][]) {
  servedTemplates = TEMPLATES.map((item) =>
    keys.includes(item.key) ? { ...item, entry: 'primary' as const } : item,
  )
}

vi.mock('../hooks/useWorkbench', () => ({
  useTemplates: () => ({ data: servedTemplates }),
  useContractPreview: () => ({ data: undefined, isFetching: false, error: null }),
  useTiers: () => ({
    data: [
      {
        key: 'light',
        title: '轻量',
        description: '快',
        max_sub_questions: 3,
        max_rounds: 0,
        results_per_search: 4,
        max_tokens: 80000,
      },
      {
        key: 'standard',
        title: '标准',
        description: '常规',
        max_sub_questions: 5,
        max_rounds: 1,
        results_per_search: 5,
        max_tokens: 200000,
      },
      {
        key: 'deep',
        title: '深度',
        description: '系统',
        max_sub_questions: 8,
        max_rounds: 2,
        results_per_search: 8,
        max_tokens: 500000,
      },
    ],
  }),
  useUsage: () => ({
    data: {
      period: 'day',
      resets_at: '',
      runs: { used: 2, limit: 10 },
      tokens: { used: 0, limit: null },
      exhausted: false,
    },
  }),
}))

describe('NewResearchPage task templates', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    servedTemplates = TEMPLATES
    mocks.createRun.mockReset()
    mocks.createRun.mockResolvedValue({ run_id: 'r1' })
    mocks.assessIntent.mockReset()
    mocks.parseDatasetFile.mockReset()
  })

  it('a parsed text file allows blank paper reading, never a fictitious original PDF; errors still block research', async () => {
    servedTemplates = [...TEMPLATES, { ...template('paperRead', '论文精读', 'paper_read'), input_kind: 'paper' }]
    mocks.uploadAttachment.mockResolvedValueOnce({ attachment: { id: '1', filename: 'paper.txt' },
      summary: { kind: 'text', filename: 'paper.txt', sections: [], chunk_count: 1 } })
    render(<MemoryRouter initialEntries={['/?template=paperRead']}><NewResearchPage /></MemoryRouter>)
    const add = screen.getByLabelText('上传附件')
    const start = screen.getByRole('button', { name: '开始论文精读' })
    const direct = screen.getByRole('button', { name: '双栏精读（免建任务）' })
    expect(start).toBeDisabled()
    fireEvent.change(add, { target: { files: [new File(['text'], 'paper.txt')] } })
    await waitFor(() => expect(start).toBeEnabled())
    expect(direct).toBeDisabled()
    expect(screen.getByText(/当前材料可用于精读/)).toBeVisible()
    fireEvent.change(add, { target: { files: [new File(['invalid'], 'bad.exe')] } })
    fireEvent.click(start)
    expect(await screen.findByText(/有附件未成功解析/)).toBeVisible()
    expect(mocks.createRun).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '移除 bad.exe' }))
    fireEvent.click(start)
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalledTimes(1))
    expect(mocks.createRun.mock.calls[0][0]).not.toHaveProperty('query')
    expect(mocks.createRun.mock.calls[0][0].attachments).toEqual([{ id: '1', filename: 'paper.txt' }])
  })

  it('lists only the primary templates and leaves derived or retired ones out', async () => {
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    await screen.findByLabelText(/资料库项目/)
    const group = screen.getByRole('radiogroup', { name: '科研任务' })
    expect(
      within(group)
        .getAllByRole('radio')
        .map((radio) => radio.getAttribute('value')),
    ).toEqual(['autoResearch', 'litReview', 'peerReview'])
    for (const title of ['数据分析', '幻灯片', '思维导图'])
      expect(within(group).queryByLabelText(new RegExp(title))).not.toBeInTheDocument()
    // 幻灯片与思维导图改为从结果继续生成：首页用一句话说明去向，名称取自服务端模板。
    expect(
      screen.getByText(
        /幻灯片与思维导图不单独新建：任务完成后，可在结果页的交付物区用本结果继续生成/,
      ),
    ).toBeInTheDocument()
  })

  it.each([
    ['slides', '幻灯片'],
    ['mindmap', '思维导图'],
    ['dataAnalysis', '数据分析'],
  ])(
    'falls back to the default template when ?template=%s is not a home entry',
    async (key, title) => {
      render(
        <MemoryRouter initialEntries={[`/?template=${key}`]}>
          <NewResearchPage />
        </MemoryRouter>,
      )
      await screen.findByLabelText(/资料库项目/)
      expect(screen.getByLabelText('深度研究输入')).toHaveValue('')
      expect(screen.queryByLabelText(`${title}输入`)).not.toBeInTheDocument()
      expect(screen.getByRole('radio', { name: /深度研究/ })).toBeChecked()
      expect(screen.getByLabelText('上传附件')).toBeInTheDocument()
      expect(screen.queryByLabelText(/上传 CSV/)).not.toBeInTheDocument()
      expect(document.documentElement.dataset.researchMode).toBe('autoResearch')

      mocks.assessIntent.mockResolvedValue({
        ready: true,
        resolved_query: '一个问题',
        question: '',
        options: [],
        gap: 'none',
        blocked: false,
        intent: 'x',
        reason: '',
      })
      fireEvent.change(screen.getByLabelText('深度研究输入'), { target: { value: '一个问题' } })
      fireEvent.click(screen.getByRole('button', { name: '开始研究' }))
      await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
      expect(mocks.createRun.mock.calls[0][0]).toMatchObject({
        template: 'autoResearch',
        strategy: 'deep',
      })
    },
  )

  it('keeps a primary deep link and omits hardcoded HSI domain notes across templates', async () => {
    render(
      <MemoryRouter initialEntries={['/?template=peerReview']}>
        <NewResearchPage />
      </MemoryRouter>,
    )
    expect(screen.getByLabelText('同行评审输入')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /同行评审/ })).toBeChecked()
    expect(screen.queryByText(/会自动按该学科口径取证/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByLabelText(/文献综述/))
    expect(screen.queryByText(/会自动按该学科口径取证/)).not.toBeInTheDocument()
  })

  it('only offers a library project to templates that consume library search', async () => {
    restoreEntry('dataAnalysis')
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    expect(await screen.findByLabelText(/资料库项目/)).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText(/同行评审/))
    expect(screen.queryByLabelText(/资料库项目/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByLabelText(/数据分析/))
    expect(screen.queryByLabelText(/资料库项目/)).not.toBeInTheDocument()
  })

  it('requires failed attachments to be removed before submitting a partial selection', async () => {
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByLabelText(/文献综述/))
    fireEvent.change(screen.getByLabelText('文献综述输入'), { target: { value: '研究这些文件' } })
    fireEvent.change(screen.getByLabelText('上传附件'), {
      target: { files: [new File(['bad'], 'bad.exe')] },
    })
    fireEvent.click(screen.getByRole('button', { name: '开始文献综述' }))
    expect(await screen.findByText(/有附件未成功解析/)).toBeInTheDocument()
    expect(mocks.createRun).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '移除 bad.exe' }))
    fireEvent.click(screen.getByRole('button', { name: '开始文献综述' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
  })

  it('submits a specialised template directly with its key and no workflow', async () => {
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    fireEvent.change(await screen.findByLabelText(/资料库项目/), { target: { value: 'p1' } })
    fireEvent.click(screen.getByLabelText(/同行评审/))
    expect(screen.getByLabelText('同行评审输入')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /研究流程/ })).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('同行评审输入'), {
      target: { value: 'https://arxiv.org/abs/2205.10102' },
    })
    fireEvent.click(screen.getByRole('button', { name: '开始同行评审' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    const [body] = mocks.createRun.mock.calls[0]
    expect(body).toMatchObject({
      query: 'https://arxiv.org/abs/2205.10102',
      template: 'peerReview',
      project_id: null,
      clarified: true,
    })
    expect(body).not.toHaveProperty('workflow')
    // 专项任务不经意图澄清；档位默认取模板的 tier_default
    expect(mocks.assessIntent).not.toHaveBeenCalled()
    expect(body.tier).toBe('standard')
  })

  it('submits a closed review without the previously selected library project', async () => {
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByLabelText(/文献综述/))
    fireEvent.change(await screen.findByLabelText(/资料库项目/), { target: { value: 'p1' } })
    fireEvent.click(screen.getByLabelText('仅指定文献'))
    expect(screen.queryByLabelText(/资料库项目/)).not.toBeInTheDocument()
    expect(screen.getByText(/会逐份核对并引用/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('文献综述输入'), {
      target: { value: '比较 https://paper.test/a.pdf 和 https://paper.test/b.pdf' },
    })
    fireEvent.click(screen.getByRole('button', { name: '开始文献综述' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({
      template: 'litReview',
      strategy: 'none',
      project_id: null,
    })
    expect(mocks.createRun.mock.calls[0][0]).not.toHaveProperty('workflow')
    expect(mocks.assessIntent).not.toHaveBeenCalled()
  })

  it('submits a follow-up with the source run library project', async () => {
    render(
      <MemoryRouter initialEntries={['/?followup=1&project=p1']}>
        <NewResearchPage />
      </MemoryRouter>,
    )
    expect(await screen.findByLabelText(/资料库项目/)).toHaveValue('p1')
    fireEvent.click(screen.getByLabelText(/文献综述/))
    fireEvent.change(screen.getByLabelText('文献综述输入'), {
      target: { value: '进一步比较这些方法的局限' },
    })
    fireEvent.click(screen.getByRole('button', { name: '开始文献综述' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({ project_id: 'p1' })
  })

  it('shows an unavailable inherited library and allows explicitly clearing it', async () => {
    render(
      <MemoryRouter initialEntries={['/?followup=1&project=removed-project']}>
        <NewResearchPage />
      </MemoryRouter>,
    )
    const project = await screen.findByLabelText(/资料库项目/)
    expect(project).toHaveValue('removed-project')
    expect(screen.getByRole('option', { name: /原资料库项目暂不可用/ })).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText(/文献综述/))
    fireEvent.change(screen.getByLabelText('文献综述输入'), {
      target: { value: '改用公开资料继续比较' },
    })
    fireEvent.click(screen.getByRole('button', { name: '开始文献综述' }))
    expect(await screen.findByText(/所选资料库项目已不可用/)).toBeInTheDocument()
    expect(mocks.createRun).not.toHaveBeenCalled()
    fireEvent.change(project, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '开始文献综述' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({ project_id: null })
  })

  it('restores the library project when switching back to an open review', async () => {
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByLabelText(/文献综述/))
    fireEvent.change(await screen.findByLabelText(/资料库项目/), { target: { value: 'p1' } })
    fireEvent.click(screen.getByLabelText('仅指定文献'))
    fireEvent.click(screen.getByLabelText('深度检索'))
    expect(screen.getByLabelText(/资料库项目/)).toHaveValue('p1')
    fireEvent.change(screen.getByLabelText('文献综述输入'), {
      target: { value: '高光谱重建方法综述' },
    })
    fireEvent.click(screen.getByRole('button', { name: '开始文献综述' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({
      template: 'litReview',
      strategy: 'deep',
      project_id: 'p1',
    })
  })

  it.each([
    ['slides', '幻灯片'],
    ['mindmap', '思维导图'],
  ])('submits %s with closed materials and restores open-search choices', async (key, title) => {
    restoreEntry('slides', 'mindmap')
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByLabelText(new RegExp(title)))
    fireEvent.change(await screen.findByLabelText(/资料库项目/), { target: { value: 'p1' } })
    fireEvent.click(screen.getByLabelText('仅指定材料'))
    expect(screen.queryByLabelText(/资料库项目/)).not.toBeInTheDocument()
    expect(screen.getByText(/不补充外部资料/)).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('快速检索'))
    expect(screen.getByLabelText(/资料库项目/)).toHaveValue('p1')
    fireEvent.click(screen.getByLabelText('仅指定材料'))
    fireEvent.change(screen.getByLabelText(`${title}输入`), {
      target: { value: '整理 https://paper.test/a.pdf 和 https://paper.test/b.pdf' },
    })
    fireEvent.click(screen.getByRole('button', { name: `开始${title}` }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({
      template: key,
      strategy: 'none',
      project_id: null,
    })
    expect(mocks.createRun.mock.calls[0][0]).not.toHaveProperty('workflow')
    expect(mocks.assessIntent).not.toHaveBeenCalled()
  })

  it('lets the user override the tier and shows the daily quota', async () => {
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    expect(screen.getByText(/今日研究 2\/10 次/)).toBeInTheDocument()
    expect(screen.queryByText(/预算.*token/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('轻量'))
    fireEvent.change(screen.getByLabelText('深度研究输入'), { target: { value: '一个问题' } })
    mocks.assessIntent.mockResolvedValue({
      ready: true,
      resolved_query: '一个问题',
      question: '',
      options: [],
      gap: 'none',
      blocked: false,
      intent: 'x',
      reason: '',
    })
    fireEvent.click(screen.getByRole('button', { name: '开始研究' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({
      tier: 'light',
      template: 'autoResearch',
    })
  })

  it('submits the chosen retrieval strategy instead of a workflow', async () => {
    mocks.assessIntent.mockResolvedValue({
      ready: true,
      resolved_query: '一个问题',
      question: '',
      options: [],
      gap: 'none',
      blocked: false,
      intent: 'x',
      reason: '',
    })
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    // 深度检索是策略而不是任务：默认选中，可切换为快速检索
    expect(screen.getByRole('radiogroup', { name: '检索策略' })).toBeInTheDocument()
    expect(screen.getByLabelText('深度检索')).toBeChecked()
    fireEvent.click(screen.getByLabelText('快速检索'))
    fireEvent.change(screen.getByLabelText('深度研究输入'), { target: { value: '一个问题' } })
    fireEvent.click(screen.getByRole('button', { name: '开始研究' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({
      template: 'autoResearch',
      strategy: 'quick',
    })
    expect(mocks.createRun.mock.calls[0][0]).not.toHaveProperty('workflow')
  })

  it('attaches an uploaded CSV as the dataset field with its source', async () => {
    restoreEntry('dataAnalysis')
    const csv = 'method,psnr\nA,30\nB,31\n'
    mocks.parseDatasetFile.mockResolvedValue({
      filename: 'psnr.csv',
      file_sha256: 'a'.repeat(64),
      sheets: [{ ...sheet('', csv, 2), input_sha256: 'b'.repeat(64) }],
      skipped: [],
    })
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByLabelText(/数据分析/))
    const file = new File([csv], 'psnr.csv', { type: 'text/csv' })
    fireEvent.change(screen.getByLabelText(/上传 CSV/), { target: { files: [file] } })
    expect(await screen.findByText(/已选择 psnr.csv/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('数据分析输入'), { target: { value: '差异显著吗？' } })
    fireEvent.click(screen.getByRole('button', { name: '开始数据分析' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({
      template: 'dataAnalysis',
      dataset: csv,
      dataset_source: { filename: 'psnr.csv', sheet: '',
        file_sha256: 'a'.repeat(64), input_sha256: 'b'.repeat(64) },
      demo_data: false,
    })
    const identity = mocks.createRun.mock.calls[0][2]
    expect(identity).toContain('a'.repeat(64))
    expect(identity).toContain('b'.repeat(64))
  })

  it('changes submission identity when a same-name file is replaced after a failed request', async () => {
    restoreEntry('dataAnalysis')
    mocks.createRun.mockRejectedValueOnce(new Error('temporary failure'))
    const csv = 'method,psnr\nA,30\nB,31\n'
    mocks.parseDatasetFile.mockResolvedValueOnce({
      filename: 'psnr.csv', file_sha256: 'a'.repeat(64),
      sheets: [{ ...sheet('', csv, 2), input_sha256: 'b'.repeat(64) }], skipped: [],
    }).mockResolvedValueOnce({
      filename: 'psnr.csv', file_sha256: 'c'.repeat(64),
      sheets: [{ ...sheet('', csv, 2), input_sha256: 'd'.repeat(64) }], skipped: [],
    })
    render(<MemoryRouter><NewResearchPage /></MemoryRouter>)
    fireEvent.click(screen.getByLabelText(/数据分析/))
    fireEvent.change(screen.getByLabelText(/上传 CSV/), {
      target: { files: [new File([csv], 'psnr.csv')] },
    })
    await screen.findByText(/已选择 psnr.csv/)
    fireEvent.change(screen.getByLabelText('数据分析输入'), { target: { value: '差异显著吗？' } })
    fireEvent.click(screen.getByRole('button', { name: '开始数据分析' }))
    await screen.findByText(/temporary failure/)
    fireEvent.change(screen.getByLabelText('更换数据文件'), {
      target: { files: [new File([csv], 'psnr.csv')] },
    })
    await waitFor(() => expect(mocks.parseDatasetFile).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByLabelText('更换数据文件')).not.toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: '开始数据分析' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalledTimes(2))
    expect(mocks.createRun.mock.calls[1][2]).not.toEqual(mocks.createRun.mock.calls[0][2])
    expect(mocks.createRun.mock.calls[1][0].dataset_source).toMatchObject({
      file_sha256: 'c'.repeat(64), input_sha256: 'd'.repeat(64),
    })
  })

  it('requires a sheet choice for multi-sheet workbooks', async () => {
    restoreEntry('dataAnalysis')
    mocks.parseDatasetFile.mockResolvedValue({
      filename: 'runs.xlsx',
      sheets: [sheet('CAVE', 'method,psnr\nA,30\n', 1), sheet('KAIST', 'method,psnr\nB,31\n', 1)],
      skipped: [],
    })
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByLabelText(/数据分析/))
    const file = new File(['x'], 'runs.xlsx')
    fireEvent.change(screen.getByLabelText(/上传 CSV/), { target: { files: [file] } })
    const select = await screen.findByLabelText('分析哪张工作表')
    fireEvent.change(screen.getByLabelText('数据分析输入'), { target: { value: '差异显著吗？' } })
    fireEvent.click(screen.getByRole('button', { name: '开始数据分析' }))
    expect(await screen.findByText(/请先选择要分析的一张/)).toBeInTheDocument()
    expect(mocks.createRun).not.toHaveBeenCalled()

    fireEvent.change(select, { target: { value: 'KAIST' } })
    fireEvent.click(screen.getByRole('button', { name: '开始数据分析' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({
      dataset: 'method,psnr\nB,31\n',
      dataset_source: { filename: 'runs.xlsx', sheet: 'KAIST' },
    })
  })

  it('only sends demo data when the user opts in', async () => {
    restoreEntry('dataAnalysis')
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByLabelText(/数据分析/))
    fireEvent.click(screen.getByLabelText(/用示例数据演示/))
    fireEvent.change(screen.getByLabelText('数据分析输入'), { target: { value: '差异显著吗？' } })
    fireEvent.click(screen.getByRole('button', { name: '开始数据分析' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({ dataset: null, demo_data: true })
  })

  it('submits the source tables and join plan instead of trusting the preview CSV', async () => {
    restoreEntry('dataAnalysis')
    const tables = [sheet('Left', 'method,psnr\nA,30\nB,31', 2),
      sheet('Right', 'method,psnr\nA,32\nB,33', 2)]
    mocks.parseDatasetFile.mockResolvedValue({ filename: 'joined.xlsx', sheets: tables, skipped: [],
      file_sha256: 'b'.repeat(64) })
    mocks.mergeDatasetTables.mockResolvedValue({
      ...sheet('合并结果', 'preview-only', 2),
      input_sha256: 'a'.repeat(64),
      merge: { base: 'Left', tables: [], joins: [], notes: [], input_sha256: 'a'.repeat(64) },
    })
    render(<MemoryRouter><NewResearchPage /></MemoryRouter>)
    fireEvent.click(screen.getByLabelText(/数据分析/))
    fireEvent.change(screen.getByLabelText(/上传 CSV/), {
      target: { files: [new File(['x'], 'joined.xlsx')] },
    })
    fireEvent.click(await screen.findByRole('button', { name: '合并多张工作表' }))
    fireEvent.change(screen.getByLabelText('数据分析输入'), { target: { value: '比较合并数据' } })
    fireEvent.click(screen.getByRole('button', { name: '开始数据分析' }))
    expect(mocks.createRun).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('连接表 第1步'), { target: { value: 'Right' } })
    fireEvent.change(screen.getByLabelText('主表连接键 第1步'), { target: { value: 'method' } })
    fireEvent.change(screen.getByLabelText('右表连接键 第1步'), { target: { value: 'method' } })
    fireEvent.click(screen.getByRole('button', { name: '预览合并结果' }))
    await screen.findByText('合并结果：2 行 × 2 列')
    fireEvent.click(screen.getByRole('button', { name: '开始数据分析' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({
      dataset: null,
      dataset_merge: {
        base: 'Left', tables: tables.map(({ name, csv }) => ({ name, csv })),
        joins: [expect.objectContaining({ sheet: 'Right', left_keys: ['method'], right_keys: ['method'] })],
      },
      dataset_source: { filename: 'joined.xlsx', sheet: '合并结果',
        file_sha256: 'b'.repeat(64), input_sha256: 'a'.repeat(64) },
    })
  })

  it('isolates manual tier choices per template and hides dead tier radios on closed tasks while keeping quota', async () => {
    restoreEntry('mindmap')
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    await screen.findByLabelText(/资料库项目/)
    fireEvent.click(screen.getByLabelText(/思维导图/))
    expect(screen.getByRole('radiogroup', { name: '研究规模' })).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('标准'))

    // 切换到文献综述时不应被思维导图的手动档位锁死，仍回到深度策略默认 deep
    fireEvent.click(screen.getByLabelText(/文献综述/))
    expect(screen.getByLabelText('深度')).toBeChecked()

    // 切到仅指定文献、同行评审、数据分析时隐藏无效档位胶囊，但保留今日额度展示
    fireEvent.click(screen.getByLabelText('仅指定文献'))
    expect(screen.queryByRole('radiogroup', { name: '研究规模' })).not.toBeInTheDocument()
    expect(screen.getByText(/今日研究 2\/10 次/)).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText(/同行评审/))
    expect(screen.queryByRole('radiogroup', { name: '研究规模' })).not.toBeInTheDocument()
    expect(screen.getByText(/今日研究 2\/10 次/)).toBeInTheDocument()
  })

  it('clears default optics query on ?template=dataAnalysis, hides attachment dropzone, and auto-enables demo data on example click', async () => {
    restoreEntry('dataAnalysis')
    render(
      <MemoryRouter initialEntries={['/?template=dataAnalysis']}>
        <NewResearchPage />
      </MemoryRouter>,
    )
    const input = screen.getByLabelText('数据分析输入')
    expect(input).toHaveValue('')
    expect(screen.queryByLabelText('上传附件')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /各组实验指标是否存在统计显著差异/ }))
    expect(input).toHaveValue('各组实验指标是否存在统计显著差异？')
    expect(screen.getByLabelText(/用示例数据演示/)).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: '开始数据分析' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({
      template: 'dataAnalysis',
      demo_data: true,
      attachments: [],
    })
  })

  it('disables strict dual-source gate on single-paper templates and strips stale corroboration overrides', async () => {
    render(
      <MemoryRouter>
        <NewResearchPage />
      </MemoryRouter>,
    )
    await screen.findByLabelText(/资料库项目/)
    fireEvent.click(screen.getByRole('button', { name: /契约调校/ }))
    fireEvent.click(screen.getByRole('switch', { name: '本次研究启用严格双源门禁' }))
    expect(screen.getByRole('switch', { name: '本次研究启用严格双源门禁' })).toBeChecked()

    fireEvent.click(screen.getByLabelText(/同行评审/))
    const gate = screen.getByRole('switch', { name: '本次研究启用严格双源门禁' })
    expect(gate).toBeDisabled()
    expect(gate).not.toBeChecked()

    fireEvent.change(screen.getByLabelText('同行评审输入'), {
      target: { value: 'https://arxiv.org/abs/2205.10102' },
    })
    fireEvent.click(screen.getByRole('button', { name: '开始同行评审' }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalled())
    expect(mocks.createRun.mock.calls[0][0].params).toBeNull()
  })

  it('auto-diverts >2000 char pasted manuscript text into paper_text on paper tasks and supports per-PDF reader entry', async () => {
    servedTemplates = [
      ...TEMPLATES,
      { ...template('paperRead', '论文精读', 'paper_read'), input_kind: 'paper' },
    ]
    mocks.uploadAttachment
      .mockResolvedValueOnce({
        attachment: { id: 'doc-a', filename: 'alpha.pdf' },
        summary: { id: 'doc-a', kind: 'pdf', filename: 'alpha.pdf', direct_read: true, sections: [], chunk_count: 3 },
      })
      .mockResolvedValueOnce({
        attachment: { id: 'doc-b', filename: 'beta.pdf' },
        summary: { id: 'doc-b', kind: 'pdf', filename: 'beta.pdf', direct_read: true, sections: [], chunk_count: 4 },
      })

    render(
      <MemoryRouter initialEntries={['/?template=paperRead']}>
        <NewResearchPage />
      </MemoryRouter>,
    )

    const queryBox = screen.getByLabelText('论文链接或关注点（上传后选填）')
    const longBody = 'Abstract: ' + 'Section content '.repeat(160)
    expect(longBody.length).toBeGreaterThan(2000)

    fireEvent.paste(queryBox, {
      clipboardData: { getData: () => longBody },
    })

    expect(queryBox).toHaveValue('')
    expect(await screen.findByLabelText('论文正文或摘要')).toHaveValue(longBody)
    expect(screen.getByText(/自动分流填入下方/)).toBeInTheDocument()

    const add = screen.getByLabelText('上传附件')
    fireEvent.change(add, {
      target: {
        files: [
          new File(['%PDF-a'], 'alpha.pdf', { type: 'application/pdf' }),
          new File(['%PDF-b'], 'beta.pdf', { type: 'application/pdf' }),
        ],
      },
    })

    expect(await screen.findByRole('button', { name: '双栏精读 alpha.pdf' })).toBeEnabled()
    const readBeta = await screen.findByRole('button', { name: '双栏精读 beta.pdf' })
    expect(readBeta).toBeEnabled()
  })
})
