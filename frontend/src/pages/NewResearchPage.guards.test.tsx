import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { AssessResponse, TaskContract, TaskTemplate } from '../types'
import NewResearchPage from './NewResearchPage'

// 首页提交前规则的回归测试：澄清追问可操作、加载失败可重试、与后端一致的禁用原因、正文草稿。
const mocks = vi.hoisted(() => ({
  createRun: vi.fn(),
  assessIntent: vi.fn(),
  uploadAttachment: vi.fn(),
  checkResourcePreflight: vi.fn(),
  templates: { data: undefined as unknown, isError: false, isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn() },
  projects: { data: [] as unknown, isError: false, isPending: false, isFetching: false, error: null as unknown, refetch: vi.fn() },
  contract: { data: undefined as unknown, isFetching: false, error: null as unknown },
  usage: { data: undefined as unknown },
}))

vi.mock('../api/client', () => ({
  createRun: mocks.createRun,
  assessIntent: mocks.assessIntent,
  uploadAttachment: mocks.uploadAttachment,
  checkResourcePreflight: mocks.checkResourcePreflight,
}))
vi.mock('../hooks/useConfig', () => ({ useConfig: () => ({ data: { require_corroboration: false } }) }))
vi.mock('../hooks/useWorkbench', () => ({
  useTemplates: () => mocks.templates,
  useContractPreview: () => mocks.contract,
  useTiers: () => ({ data: undefined }),
  useUsage: () => mocks.usage,
}))
vi.mock('../hooks/useLibrary', () => ({ useProjects: () => mocks.projects }))
vi.mock('../components/ResourcePreflightPanel', () => ({ default: () => null }))

function template(key: TaskTemplate['key'], title: string, extra: Partial<TaskTemplate> = {}): TaskTemplate {
  return {
    key,
    entry: 'primary',
    title,
    tagline: '',
    description: '',
    icon: 'shield',
    workflow: key,
    input_kind: key === 'peerReview' || key === 'paperRead' ? 'paper' : 'topic',
    input_label: `${title}输入`,
    input_placeholder: '',
    sections: [],
    deliverables: ['md'],
    examples: [],
    accepts_attachments: true,
    tier_default: 'standard',
    min_citations: 1,
    tags: [],
    supports_library: !['peerReview', 'paperRead'].includes(key),
    ...extra,
  }
}

const TEMPLATES: TaskTemplate[] = [
  template('autoResearch', '课题调研', {
    default_strategy: 'deep',
    strategies: [{ key: 'deep', label: '深度检索', description: '', workflow: 'deep' }],
  }),
  template('litReview', '文献综述', {
    default_strategy: 'deep',
    strategies: [
      { key: 'deep', label: '深度检索', description: '', workflow: 'lit_review' },
      { key: 'none', label: '仅指定文献', description: '', workflow: 'lit_review_provided' },
    ],
  }),
  template('peerReview', '同行评审'),
]

function contract(papers: TaskContract['papers'] = []): TaskContract {
  return {
    template: 'litReview',
    title: '文献综述',
    original_request: '比较这几篇',
    focus: '',
    papers,
    dataset_csv: '',
    required_sections: [],
    deliverables: ['md'],
    constraints: [],
    evidence_rules: [],
    tier: 'standard',
    strategy: 'none',
  }
}

function asking(question: string, options: string[]): AssessResponse {
  return {
    ready: false,
    resolved_query: '',
    question,
    options,
    gap: 'direction',
    blocked: false,
    intent: 'unknown',
    reason: '',
  }
}

function renderPage(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<NewResearchPage />} />
        <Route path="/runs/:id" element={<div>研究已创建</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

function saveDraft(fields: Record<string, unknown>) {
  localStorage.setItem(
    'dr_research_draft',
    JSON.stringify({ params: {}, project_id: '', savedAt: Date.now(), context: '', ...fields }),
  )
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  mocks.createRun.mockReset().mockResolvedValue({ run_id: 'run-1' })
  mocks.assessIntent.mockReset()
  mocks.uploadAttachment.mockReset()
  mocks.checkResourcePreflight.mockReset().mockResolvedValue(null)
  mocks.templates = { data: TEMPLATES, isError: false, isPending: false, isFetching: false, error: null, refetch: vi.fn() }
  mocks.projects = { data: [], isError: false, isPending: false, isFetching: false, error: null, refetch: vi.fn() }
  mocks.contract = { data: undefined, isFetching: false, error: null }
  mocks.usage = { data: undefined }
})

describe('澄清追问可以操作', () => {
  it('候选项、自定义输入、确定、直接研究与修改问题都不被禁用，焦点落在追问输入框', async () => {
    const user = userEvent.setup()
    mocks.assessIntent.mockResolvedValueOnce(asking('想研究什么方向？', ['原理与机制', '方案对比']))
    renderPage()
    await user.clear(screen.getByLabelText('课题调研输入'))
    await user.type(screen.getByLabelText('课题调研输入'), '帮我看看')
    await user.click(screen.getByRole('button', { name: '开始研究' }))
    await screen.findByText('想研究什么方向？')

    const custom = screen.getByRole('textbox', { name: /或者自己描述/ })
    await waitFor(() => expect(custom).toHaveFocus())
    const controls = [
      screen.getByRole('button', { name: /原理与机制/ }),
      custom,
      screen.getByRole('button', { name: '直接研究' }),
      screen.getByRole('button', { name: /修改问题/ }),
    ]
    for (const control of controls) {
      expect(control).toBeEnabled()
      expect(control.closest('fieldset:disabled')).toBeNull()
    }
    // 追问期间只锁主输入与提交
    expect(screen.getByRole('button', { name: '开始研究' })).toBeDisabled()
    expect(screen.getByLabelText('课题调研输入')).toBeDisabled()

    await user.type(custom, '方法局限')
    const confirm = screen.getByRole('button', { name: '确定' })
    expect(confirm).toBeEnabled()
    mocks.assessIntent.mockResolvedValueOnce(asking('还想限定时间范围吗？', ['近五年']))
    await user.click(confirm)
    await screen.findByText('还想限定时间范围吗？')
    expect(mocks.assessIntent).toHaveBeenCalledTimes(2)

    mocks.assessIntent.mockResolvedValueOnce({ ...asking('', []), ready: true, resolved_query: '帮我看看' })
    await user.click(screen.getByRole('button', { name: /近五年/ }))
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalledTimes(1))
  })

  it('「修改问题」回到主输入并把焦点交还给它', async () => {
    const user = userEvent.setup()
    mocks.assessIntent.mockResolvedValueOnce(asking('想研究什么方向？', ['原理与机制']))
    renderPage()
    await user.type(screen.getByLabelText('课题调研输入'), '帮我看看')
    await user.click(screen.getByRole('button', { name: '开始研究' }))
    await screen.findByText('想研究什么方向？')
    await user.click(screen.getByRole('button', { name: /修改问题/ }))
    expect(screen.queryByText('想研究什么方向？')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('课题调研输入')).toHaveFocus())
    expect(screen.getByRole('button', { name: '开始研究' })).toBeEnabled()
  })
})

describe('加载失败时可见且可重试', () => {
  it('模板列表失败时提示并可重试，期间不能以 template: null 提交', async () => {
    const user = userEvent.setup()
    mocks.templates = {
      data: undefined,
      isError: true,
      isPending: false,
      isFetching: false,
      error: new Error('网关超时'),
      refetch: vi.fn(),
    }
    renderPage()
    expect(screen.getByRole('alert')).toHaveTextContent('任务类型加载失败')
    const start = screen.getByRole('button', { name: '开始研究' })
    expect(start).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '重试加载任务类型' }))
    expect(mocks.templates.refetch).toHaveBeenCalled()
    fireEvent.click(start)
    expect(mocks.createRun).not.toHaveBeenCalled()
    expect(mocks.assessIntent).not.toHaveBeenCalled()
  })

  it('项目列表失败时提示并可重试；草稿里存过的项目不随请求发出', async () => {
    const user = userEvent.setup()
    saveDraft({ query: '草稿里的问题', project_id: 'p-old' })
    mocks.projects = {
      data: undefined,
      isError: true,
      isPending: false,
      isFetching: false,
      error: new Error('服务暂不可用'),
      refetch: vi.fn(),
    }
    mocks.assessIntent.mockImplementation(async (body: { query: string }) => ({
      ...asking('', []),
      ready: true,
      resolved_query: body.query,
    }))
    renderPage()
    expect(screen.getByText(/资料库项目列表加载失败/)).toBeInTheDocument()
    const start = screen.getByRole('button', { name: '开始研究' })
    expect(start).toBeDisabled()
    expect(screen.getByText(/无法确认所选资料库项目/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重试加载项目' }))
    expect(mocks.projects.refetch).toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '不使用项目资料库' }))
    expect(start).toBeEnabled()
    await user.click(start)
    await waitFor(() => expect(mocks.createRun).toHaveBeenCalledTimes(1))
    expect(mocks.createRun.mock.calls[0][0]).toMatchObject({ project_id: null })
  })

  it('草稿里的项目已不存在时自动清除并提示', async () => {
    saveDraft({ query: '草稿里的问题', project_id: 'gone' })
    mocks.projects = { ...mocks.projects, data: [{ id: 'p1', name: '光谱', included_source_count: 1 }] }
    renderPage()
    expect(await screen.findByText(/上次草稿里的资料库项目已不存在/)).toBeInTheDocument()
    expect(screen.getByLabelText(/资料库项目/)).toHaveValue('')
  })
})

describe('与后端一致的提交规则', () => {
  it('文献综述「仅指定文献」没有文件也没有链接时禁用并说明原因', async () => {
    const user = userEvent.setup()
    mocks.contract = { data: contract([]), isFetching: false, error: null }
    renderPage('/?template=litReview')
    await user.click(screen.getByLabelText('仅指定文献'))
    await user.type(screen.getByLabelText('文献综述输入'), '比较这几篇')
    const start = screen.getByRole('button', { name: '开始文献综述' })
    expect(start).toBeDisabled()
    expect(screen.getByText(/仅指定文献需要至少一份上传文件/)).toBeInTheDocument()
    fireEvent.click(start)
    expect(mocks.createRun).not.toHaveBeenCalled()

    mocks.contract = {
      data: contract([{ kind: 'arxiv', value: '2205.10102', url: 'https://arxiv.org/abs/2205.10102' }]),
      isFetching: false,
      error: null,
    }
    await user.type(screen.getByLabelText('文献综述输入'), ' arXiv:2205.10102')
    expect(screen.getByRole('button', { name: '开始文献综述' })).toBeEnabled()
  })

  it('研究问题限 2000 字，接近上限时显示字数，超长草稿不能提交', () => {
    saveDraft({ query: '问'.repeat(2100) })
    renderPage()
    const input = screen.getByLabelText('课题调研输入')
    expect(input).toHaveAttribute('maxLength', '2000')
    expect(screen.getByText('2100 / 2000 字')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '开始研究' })).toBeDisabled()
    expect(screen.getByText(/研究问题超过 2000 字/)).toBeInTheDocument()

    fireEvent.change(input, { target: { value: '问'.repeat(1900) } })
    expect(screen.getByText('1900 / 2000 字')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '开始研究' })).toBeEnabled()
    fireEvent.change(input, { target: { value: '短问题' } })
    expect(screen.queryByText(/\/ 2000 字/)).not.toBeInTheDocument()
  })

  it('今日额度用完时禁用提交并说明', () => {
    mocks.usage = {
      data: {
        period: 'day',
        resets_at: '',
        runs: { used: 10, limit: 10 },
        tokens: { used: 0, limit: null },
        exhausted: true,
      },
    }
    renderPage()
    expect(screen.getByRole('button', { name: '开始研究' })).toBeDisabled()
    expect(screen.getByText(/今日额度已用完，额度重置后可再开始/)).toBeInTheDocument()
  })

  it('课题调研附件解析期间禁用提交并显示「正在解析附件」', async () => {
    let finish!: (value: unknown) => void
    mocks.uploadAttachment.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    renderPage()
    fireEvent.change(screen.getByLabelText('课题调研输入'), { target: { value: '结合附件分析该议题' } })
    fireEvent.change(screen.getByLabelText('上传附件'), {
      target: { files: [new File(['text'], 'notes.txt', { type: 'text/plain' })] },
    })
    await waitFor(() => expect(mocks.uploadAttachment).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: '开始研究' })).toBeDisabled()
    expect(screen.getAllByText(/正在解析附件/).length).toBeGreaterThan(0)
    await act(async () =>
      finish({
        attachment: { id: 'a1', filename: 'notes.txt' },
        summary: { id: 'a1', filename: 'notes.txt', kind: 'text', chunk_count: 1, sections: [] },
      }),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: '开始研究' })).toBeEnabled())
  })
})

describe('论文正文进草稿', () => {
  it('粘贴的正文存入草稿，重新打开页面后恢复', async () => {
    const view = renderPage('/?template=peerReview')
    fireEvent.change(screen.getByLabelText('论文正文或摘要'), { target: { value: '论文正文第一段' } })
    await waitFor(() =>
      expect(localStorage.getItem('dr_research_paper_draft')).toContain('论文正文第一段'),
    )
    view.unmount()
    renderPage('/?template=peerReview')
    expect(screen.getByLabelText('论文正文或摘要')).toHaveValue('论文正文第一段')
    expect(screen.getByText('已恢复上次草稿')).toBeInTheDocument()
  })

  it('浏览器存储放不下时不存正文并提示，问题草稿照常保存', async () => {
    renderPage('/?template=peerReview')
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === 'dr_research_paper_draft')
        throw new DOMException('quota', 'QuotaExceededError')
    })
    try {
      fireEvent.change(screen.getByLabelText('论文正文或摘要'), { target: { value: '很长的正文' } })
      expect(await screen.findByText(/正文过长，未存入草稿/)).toBeInTheDocument()
      expect(screen.queryByText('草稿未能保存，请保持当前页面')).not.toBeInTheDocument()
    } finally {
      setItem.mockRestore()
    }
    expect(localStorage.getItem('dr_research_paper_draft')).toBeNull()
  })
})

describe('资源预检去闪烁', () => {
  it('模型未就绪时触发 window focus 不会清空预检结果导致阻断提示闪烁', async () => {
    mocks.checkResourcePreflight.mockResolvedValue({
      ok: false,
      workflow: 'deep',
      errors: ['尚未配置可用模型'],
      warnings: [],
      roles: [],
      model_ready: false,
      search_ready: true,
    })

    renderPage()
    const alert = await screen.findByText(/尚未配置可用模型/)
    expect(alert).toBeInTheDocument()

    // 下一次预检悬而未决时触发 window focus，阻断文案仍应始终保留
    mocks.checkResourcePreflight.mockImplementation(() => new Promise(() => {}))
    fireEvent(window, new Event('focus'))
    expect(screen.getByText(/尚未配置可用模型/)).toBeInTheDocument()
  })
})
