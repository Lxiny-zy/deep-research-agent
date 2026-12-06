import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { ConfirmProvider } from '../components/ConfirmDialog'
import { ToastProvider } from '../components/ToastProvider'
import type { AgentCard, AgentCardInput, ModelProfile, ModelProfileInput, RoleInfo } from '../types'
import AgentSquarePage from './AgentSquarePage'

const mocks = vi.hoisted(() => ({
  agentCreate: vi.fn(),
  agentCreateAsync: vi.fn(),
  agentUpdate: vi.fn(),
  agentUpdateAsync: vi.fn(),
  agentRemove: vi.fn(),
  modelCreate: vi.fn(),
  modelUpdate: vi.fn(),
  modelRemove: vi.fn(),
  keyCreate: vi.fn(),
  keyUpdate: vi.fn(),
  keyRemove: vi.fn(),
  agentsData: null as AgentCard[] | null,
  modelsData: [] as ModelProfile[],
  rolesData: null as RoleInfo[] | null,
}))

// /api/roles 已按管线序返回内置角色；混入一个自定义角色验证内置区会过滤
const ROLES: RoleInfo[] = [
  { name: 'planner', label: '规划师', description: '拆解子问题', icon: '', builtin: true },
  { name: 'researcher', label: '研究员', description: '并行检索', icon: '', builtin: true },
  { name: 'reflector', label: '反思者', description: '评估证据', icon: '', builtin: true },
  {
    name: 'synthesizer',
    label: '综合者',
    description: '综合成报告',
    icon: '',
    builtin: true,
    produces_report: true,
  },
  { name: 'critic', label: '评审员', description: '批判性复核', icon: '', builtin: true },
  { name: 'my-researcher', label: '定制检索员', description: '', icon: '', builtin: false },
]

const agent: AgentCard = {
  id: 'agent-1',
  name: 'my-researcher',
  display_name: '定制检索员',
  description: '',
  behavior: 'research',
  system_prompt: '',
  icon: '',
  enabled: true,
  model_profile_id: null,
  model_profile_name: null,
}

function renderPage(path = '/agents', withFeedback = false, initialEntries?: string[]) {
  const entries = initialEntries ?? [path]
  const router = createMemoryRouter(
    [
      { path: '/history', element: <div>任务记录页</div> },
      { path: '/settings', element: <div>设置页</div> },
      { path: '/agents', element: <AgentSquarePage /> },
    ],
    { initialEntries: entries, initialIndex: entries.length - 1 },
  )
  const tree = <RouterProvider router={router} />
  const result = withFeedback
    ? render(
        <ToastProvider>
          <ConfirmProvider>{tree}</ConfirmProvider>
        </ToastProvider>,
      )
    : render(tree)
  return { ...result, router }
}
vi.mock('../hooks/useSearchProfiles', () => ({
  useSearchProfiles: () => ({ data: [], isLoading: false, isError: false }),
  useSearchResourceImpact: () => ({ data: { profiles: {}, keys: {} } }),
  useSearchProfileMutations: () => ({
    save: { mutate: vi.fn(), isPending: false },
    remove: { mutate: vi.fn(), isPending: false, isError: false },
    test: { mutate: vi.fn() },
  }),
}))

vi.mock('../hooks/useCatalog', () => ({
  useAgents: () => ({ data: mocks.agentsData ?? [agent], isLoading: false, isError: false }),
  useRoles: () => ({ data: mocks.rolesData ?? ROLES, isLoading: false, isError: false }),
  useModels: () => ({ data: mocks.modelsData, isLoading: false, isError: false }),
  useSearchKeys: () => ({ data: [], isLoading: false, isError: false }),
  useAgentMutations: () => ({
    create: { mutate: mocks.agentCreate, mutateAsync: mocks.agentCreateAsync },
    update: {
      mutate: mocks.agentUpdate,
      mutateAsync: mocks.agentUpdateAsync,
      isError: false,
      error: null,
    },
    remove: { mutate: mocks.agentRemove, isError: false, error: null },
  }),
  useModelMutations: () => ({
    create: { mutate: mocks.modelCreate },
    update: { mutate: mocks.modelUpdate },
    remove: { mutate: mocks.modelRemove },
  }),
  useSearchKeyMutations: () => ({
    create: { mutate: mocks.keyCreate, isPending: false },
    update: { mutate: mocks.keyUpdate },
    remove: { mutate: mocks.keyRemove },
  }),
  useTestModel: () => ({
    mutate: vi.fn(),
    isPending: false,
    data: undefined,
    error: null,
  }),
}))

vi.mock('../components/AgentCardEditor', () => ({
  default: ({
    initial,
    preset,
    onSubmit,
    onCancel,
    pending,
    error,
  }: {
    initial: AgentCard | null
    preset?: { name: string }
    onSubmit: (body: AgentCardInput) => void
    onCancel: () => void
    pending?: boolean
    error?: string
  }) => (
    <div data-testid="agent-editor" data-agent={initial?.name ?? preset?.name ?? 'new'}>
      <button type="button" data-testid="agent-save" onClick={() => onSubmit({})}>
        save
      </button>
      <button type="button" data-testid="agent-close" onClick={onCancel}>
        close
      </button>
      <span data-testid="agent-pending">{String(!!pending)}</span>
      {error && <span data-testid="agent-error">{error}</span>}
    </div>
  ),
}))

vi.mock('../components/ModelProfileEditor', () => ({
  default: ({
    initial,
    onSubmit,
    onCancel,
    pending,
    error,
  }: {
    initial: ModelProfile | null
    onSubmit: (body: ModelProfileInput) => void
    onCancel: () => void
    pending?: boolean
    error?: string
  }) => (
    <div data-testid="model-editor" data-model={initial?.name ?? 'new'}>
      <button type="button" data-testid="model-save" onClick={() => onSubmit({})}>
        save
      </button>
      <button type="button" data-testid="model-close" onClick={onCancel}>
        close
      </button>
      <span data-testid="model-pending">{String(!!pending)}</span>
      {error && <span data-testid="model-error">{error}</span>}
    </div>
  ),
}))

describe('AgentSquarePage builtin roles', () => {
  it('renders builtin roles in pipeline order with configuration actions and the report badge', () => {
    const { container } = renderPage()

    const cards = [...container.querySelectorAll<HTMLElement>('.builtin-role-card')]
    expect(cards).toHaveLength(5) // 自定义角色不进内置区
    expect(cards.map((card) => card.querySelector('strong')?.textContent)).toEqual([
      '规划师',
      '研究员',
      '反思者',
      '综合者',
      '评审员',
    ])
    // 英文标识 + 管线位次编号
    expect(cards[0].querySelector('code')?.textContent).toBe('planner')
    expect(cards[0]).toHaveTextContent('01')
    expect(cards[4]).toHaveTextContent('05')
    // 「产出报告」徽章仅 synthesizer
    expect(screen.getAllByText('产出报告')).toHaveLength(1)
    expect(cards[3]).toHaveTextContent('产出报告')
    for (const card of cards) expect(card.querySelectorAll('button')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '配置研究员' }))
    expect(screen.getByTestId('agent-editor')).toHaveAttribute('data-agent', 'researcher')
  })
})

describe('AgentSquarePage custom role cards', () => {
  it('uses the fixed catalog-card layout while keeping all role actions', () => {
    const { container } = renderPage()

    const grid = container.querySelector('.custom-role-grid')
    expect(grid).toBeInTheDocument()
    const card = grid?.querySelector<HTMLElement>('.custom-role-card')
    expect(card).toBeInTheDocument()
    expect(card).toHaveAttribute('data-card-size', 'fixed')
    expect(card).toHaveAttribute('data-card-index', 'R-01')
    expect(card?.querySelector('.catalog-card-top')).toBeInTheDocument()
    expect(card?.querySelector('.catalog-card-title')).toHaveTextContent('定制检索员')
    expect(card?.querySelector('.catalog-card-code')).toHaveTextContent('my-researcher')
    expect(card?.querySelector('.catalog-card-detail')).toHaveTextContent('模型：默认档案')
    expect(card?.querySelectorAll('.catalog-card-foot button')).toHaveLength(3)
  })
})

describe('AgentSquarePage edit sessions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.agentsData = null
    mocks.modelsData = []
    mocks.rolesData = null
    mocks.agentCreateAsync.mockResolvedValue({ id: 'created-agent' })
    mocks.agentUpdateAsync.mockResolvedValue({ id: 'updated-agent' })
  })

  it('does not leak an agent save failure into the next editor session', () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: '配置研究员' }))
    fireEvent.click(screen.getByTestId('agent-save'))
    expect(screen.getByTestId('agent-pending')).toHaveTextContent('true')

    const callbacks = mocks.agentCreate.mock.calls[0][1]
    act(() => {
      callbacks.onError(new Error('名称已存在'))
      callbacks.onSettled()
    })
    expect(screen.getByTestId('agent-error')).toHaveTextContent('名称已存在')
    expect(screen.getByTestId('agent-pending')).toHaveTextContent('false')

    fireEvent.click(screen.getByTestId('agent-close'))
    fireEvent.click(screen.getByRole('button', { name: '配置研究员' }))
    expect(screen.queryByTestId('agent-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('agent-pending')).toHaveTextContent('false')
  })

  it('keeps a stale agent failure out of a newer session and lets success close only its own', () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: /编辑/ }))
    expect(screen.getByTestId('agent-editor')).toHaveAttribute('data-agent', 'my-researcher')
    fireEvent.click(screen.getByTestId('agent-save'))
    const oldCallbacks = mocks.agentUpdate.mock.calls[0][1]

    fireEvent.click(screen.getByTestId('agent-close'))
    fireEvent.click(screen.getByRole('button', { name: '配置研究员' }))
    expect(screen.getByTestId('agent-editor')).toHaveAttribute('data-agent', 'researcher')

    act(() => {
      oldCallbacks.onError(new Error('stale failure'))
      oldCallbacks.onSettled()
    })
    expect(screen.queryByTestId('agent-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('agent-editor')).toHaveAttribute('data-agent', 'researcher')
  })

  it('does not leak a model save failure into the next editor session', () => {
    renderPage()

    fireEvent.click(screen.getByRole('tab', { name: /模型档案/ }))
    fireEvent.click(screen.getByRole('button', { name: /新建档案/ }))
    fireEvent.click(screen.getByTestId('model-save'))
    expect(screen.getByTestId('model-pending')).toHaveTextContent('true')

    const callbacks = mocks.modelCreate.mock.calls[0][1]
    act(() => {
      callbacks.onError(new Error('base_url 无效'))
      callbacks.onSettled()
    })
    expect(screen.getByTestId('model-error')).toHaveTextContent('base_url 无效')

    fireEvent.click(screen.getByTestId('model-close'))
    fireEvent.click(screen.getByRole('button', { name: /新建档案/ }))
    expect(screen.queryByTestId('model-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('model-pending')).toHaveTextContent('false')
  })

  it('closes the editor only after a successful save', () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: '配置研究员' }))
    fireEvent.click(screen.getByTestId('agent-save'))
    const callbacks = mocks.agentCreate.mock.calls[0][1]
    act(() => {
      callbacks.onSuccess()
      callbacks.onSettled()
    })
    expect(screen.queryByTestId('agent-editor')).not.toBeInTheDocument()
  })

  it('supports V2 batch group apply, inline diff badges, reader_translation naming, and step-1 key pool ordering', () => {
    mocks.modelsData = [
      {
        id: 'm-r1',
        name: 'DeepSeek-R1',
        base_url: 'https://api.example.com/v1',
        model: 'deepseek-r1',
        temperature: 0.2,
        parameter_mode: 'reasoning',
        reasoning_effort: 'high',
        context_window_tokens: 128000,
        max_output_tokens: 16384,
        is_default: true,
        api_key_set: true,
        api_key_hint: '…8f2a',
        api_key_count: 3,
        api_key_hints: ['…8f2a', '…4c91', '…1d09'],
      },
      {
        id: 'm-fast',
        name: 'Qwen-Fast',
        base_url: 'https://api.example.com/v1',
        model: 'qwen-plus',
        temperature: 0.1,
        parameter_mode: 'temperature',
        reasoning_effort: 'low',
        context_window_tokens: 131072,
        max_output_tokens: 8192,
        is_default: false,
        api_key_set: true,
        api_key_hint: '…2201',
        api_key_count: 2,
      },
    ]
    mocks.rolesData = [
      ...ROLES,
      {
        name: 'reader_translation',
        label: '精读译者',
        description: '双语对照翻译',
        icon: '',
        builtin: true,
      },
    ]

    const { container } = renderPage()
    // reader_translation 正名与实时交互防呆提示
    expect(screen.getByText('文献对勘翻译（双语精读）')).toBeInTheDocument()
    expect(screen.getByText(/实时交互防呆.*自动锁定低思考档/)).toBeInTheDocument()

    // 批量套用至推理与核验组 -> 展示未保存 Diff 与撤销/保存栏
    fireEvent.change(screen.getByLabelText('批量套用目标模型档案'), {
      target: { value: 'm-fast' },
    })
    fireEvent.click(screen.getByRole('button', { name: '套用至「推理与核验组」' }))
    expect(screen.getAllByText(/已变更：/).length).toBeGreaterThanOrEqual(3)
    expect(screen.getByRole('button', { name: /保存 \d+ 项变更/ })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: /撤销变更/ }))
    expect(screen.queryByText(/已变更：/)).not.toBeInTheDocument()

    // 检索资源标签页：第 1 步 API 密钥池 必须位于 第 2 步 检索档案 上方
    fireEvent.click(screen.getByRole('tab', { name: /检索资源/ }))
    const sections = [...container.querySelectorAll('.search-step-section')]
    expect(sections).toHaveLength(2)
    expect(sections[0]).toHaveAttribute('aria-label', '第 1 步：API 密钥池')
    expect(sections[1]).toHaveAttribute('aria-label', '第 2 步：检索档案')
  })

  it('saves >=3 batch role changes via mutateAsync, resets saving state, shows toast, and allows saving again (FE-ARCH-01)', async () => {
    mocks.modelsData = [
      {
        id: 'm-r1',
        name: 'DeepSeek-R1',
        base_url: 'https://api.example.com/v1',
        model: 'deepseek-r1',
        temperature: 0.2,
        parameter_mode: 'reasoning',
        reasoning_effort: 'high',
        context_window_tokens: 128000,
        max_output_tokens: 16384,
        is_default: true,
        api_key_set: true,
        api_key_hint: '…8f2a',
        api_key_count: 2,
      },
      {
        id: 'm-fast',
        name: 'Qwen-Fast',
        base_url: 'https://api.example.com/v1',
        model: 'qwen-plus',
        temperature: 0.1,
        parameter_mode: 'temperature',
        reasoning_effort: 'low',
        context_window_tokens: 131072,
        max_output_tokens: 8192,
        is_default: false,
        api_key_set: true,
        api_key_hint: '…2201',
        api_key_count: 1,
      },
    ]
    mocks.agentsData = [
      {
        id: 'ov-planner',
        name: 'planner',
        display_name: '规划师',
        description: '',
        behavior: 'plan',
        system_prompt: '',
        icon: '',
        enabled: true,
        model_profile_id: 'm-r1',
        model_profile_name: 'DeepSeek-R1',
      },
      {
        id: 'ov-reflector',
        name: 'reflector',
        display_name: '反思者',
        description: '',
        behavior: 'reflect',
        system_prompt: '',
        icon: '',
        enabled: true,
        model_profile_id: 'm-r1',
        model_profile_name: 'DeepSeek-R1',
      },
    ]

    renderPage('/agents', true)

    fireEvent.change(screen.getByLabelText('批量套用目标模型档案'), {
      target: { value: 'm-fast' },
    })
    fireEvent.click(screen.getByRole('button', { name: '套用至「推理与核验组」' }))

    // planner, reflector (existing -> update) + critic (new -> create) = 3 dirty items
    expect(screen.getAllByText(/已变更：/)).toHaveLength(3)
    const saveBtn = screen.getByRole('button', { name: /保存 3 项变更/ })
    expect(saveBtn).toBeEnabled()

    fireEvent.click(saveBtn)

    await waitFor(() => {
      expect(screen.getByText('已保存 3 项角色模型分配')).toBeInTheDocument()
    })
    expect(mocks.agentUpdateAsync).toHaveBeenCalledTimes(2)
    expect(mocks.agentCreateAsync).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('正在保存…')).not.toBeInTheDocument()
    expect(screen.queryByText(/已变更：/)).not.toBeInTheDocument()

    // 无需刷新即可再次修改并保存
    fireEvent.change(screen.getByLabelText('研究员绑定模型档案'), {
      target: { value: 'm-fast' },
    })
    const secondSaveBtn = screen.getByRole('button', { name: /保存 1 项变更/ })
    expect(secondSaveBtn).toBeEnabled()
    fireEvent.click(secondSaveBtn)

    await waitFor(() => {
      expect(screen.getByText('已保存 1 项角色模型分配')).toBeInTheDocument()
    })
    expect(mocks.agentCreateAsync).toHaveBeenCalledTimes(2)
  })

  it('renders an inline role="alert" failure list and retains dirty state on failed items when one mutation rejects (FE-ARCH-01)', async () => {
    mocks.modelsData = [
      {
        id: 'm-fast',
        name: 'Qwen-Fast',
        base_url: 'https://api.example.com/v1',
        model: 'qwen-plus',
        temperature: 0.1,
        parameter_mode: 'temperature',
        reasoning_effort: 'low',
        context_window_tokens: 131072,
        max_output_tokens: 8192,
        is_default: true,
        api_key_set: true,
        api_key_hint: '…2201',
        api_key_count: 1,
      },
    ]
    mocks.agentCreateAsync.mockImplementation(async (body: AgentCardInput) => {
      if (body.name === 'critic') {
        throw new Error('上游档案配额受限')
      }
      return { id: `created-${body.name}` }
    })

    renderPage('/agents', true)

    fireEvent.click(screen.getByRole('button', { name: '套用至「推理与核验组」' }))
    expect(screen.getAllByText(/已变更：/)).toHaveLength(3)

    fireEvent.click(screen.getByRole('button', { name: /保存 3 项变更/ }))

    const panel = screen.getByRole('tabpanel')
    const inlineAlert = await within(panel).findByRole('alert')
    expect(inlineAlert).toHaveTextContent('评审员')
    expect(inlineAlert).toHaveTextContent('上游档案配额受限')

    // 成功项已清除脏状态，失败项保留脏状态且保存按钮恢复可用可重试
    expect(screen.getAllByText(/已变更：/)).toHaveLength(1)
    const retryBtn = screen.getByRole('button', { name: /保存 1 项变更/ })
    expect(retryBtn).toBeEnabled()
  })

  it('warns inline and confirms before re-enabling a muted role card with custom system_prompt, while skipping confirmation for pure model cards (FE-ARCH-02)', async () => {
    mocks.modelsData = [
      {
        id: 'm-fast',
        name: 'Qwen-Fast',
        base_url: 'https://api.example.com/v1',
        model: 'qwen-plus',
        temperature: 0.1,
        parameter_mode: 'temperature',
        reasoning_effort: 'low',
        context_window_tokens: 131072,
        max_output_tokens: 8192,
        is_default: false,
        api_key_set: true,
        api_key_hint: '…2201',
        api_key_count: 1,
      },
    ]
    mocks.agentsData = [
      {
        id: 'ov-critic-muted',
        name: 'critic',
        display_name: '评审员',
        description: '',
        behavior: 'critique',
        system_prompt: '逐条严格核查基线对照与统计显著性',
        icon: '',
        enabled: false,
        model_profile_id: null,
        model_profile_name: null,
      },
      {
        id: 'ov-planner-pure',
        name: 'planner',
        display_name: '规划师',
        description: '',
        behavior: 'plan',
        system_prompt: '   ',
        icon: '',
        enabled: false,
        model_profile_id: null,
        model_profile_name: null,
      },
    ]

    renderPage('/agents', true)

    // 停用且带非空 system_prompt 的角色行内显示提示；纯模型停用卡不显示该提示
    const inlineNotes = screen.getAllByText('该角色有已停用的自定义指令，绑定模型将一并启用')
    expect(inlineNotes).toHaveLength(1)
    const criticRow = screen.getByText('评审员', { selector: '.builtin-role-card strong' }).closest('tr')!
    const plannerRow = screen.getByText('规划师', { selector: '.builtin-role-card strong' }).closest('tr')!
    expect(criticRow).toHaveTextContent('该角色有已停用的自定义指令，绑定模型将一并启用')
    expect(plannerRow).not.toHaveTextContent('该角色有已停用的自定义指令，绑定模型将一并启用')

    // 1) 纯模型卡改模型保存：不弹确认框，直接更新
    fireEvent.change(screen.getByLabelText('规划师绑定模型档案'), {
      target: { value: 'm-fast' },
    })
    fireEvent.click(screen.getByRole('button', { name: /保存 1 项变更/ }))
    await waitFor(() => {
      expect(mocks.agentUpdateAsync).toHaveBeenCalledTimes(1)
    })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(mocks.agentUpdateAsync).toHaveBeenCalledWith({
      id: 'ov-planner-pure',
      body: { enabled: true, model_profile_id: 'm-fast' },
    })

    mocks.agentUpdateAsync.mockClear()

    // 2) 带自定义指令的停用卡改模型保存：先弹确认，取消时不调用 update 且保留脏状态
    fireEvent.change(screen.getByLabelText('评审员绑定模型档案'), {
      target: { value: 'm-fast' },
    })
    fireEvent.click(screen.getByRole('button', { name: /保存 1 项变更/ }))

    const dialog = await screen.findByRole('alertdialog', { name: '将同时启用已停用的自定义指令' })
    expect(dialog).toHaveTextContent('评审员')
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
    expect(mocks.agentUpdateAsync).not.toHaveBeenCalled()
    expect(mocks.agentUpdate).not.toHaveBeenCalled()
    expect(criticRow).toHaveTextContent(/已变更：/)

    // 3) 再次点击保存并确认启用：正常调用 update
    fireEvent.click(screen.getByRole('button', { name: /保存 1 项变更/ }))
    const dialog2 = await screen.findByRole('alertdialog', { name: '将同时启用已停用的自定义指令' })
    fireEvent.click(within(dialog2).getByRole('button', { name: '启用并保存' }))

    await waitFor(() => {
      expect(mocks.agentUpdateAsync).toHaveBeenCalledTimes(1)
    })
    expect(mocks.agentUpdateAsync).toHaveBeenCalledWith({
      id: 'ov-critic-muted',
      body: { enabled: true, model_profile_id: 'm-fast' },
    })
  })

  it('does not render hardcoded low-thinking lock status and exposes accessible current config card when empty (FE-UX-19 / FE-COPY-02)', () => {
    mocks.modelsData = []
    renderPage('/agents')
    const sidebar = screen.getByLabelText('角色与模型控制台导航')
    expect(sidebar).not.toHaveTextContent('实时翻译低思考锁')
    expect(sidebar).not.toHaveTextContent('已自动启用')
    expect(sidebar).not.toHaveTextContent('高可用池化防线')
    const configCard = within(sidebar).getByRole('region', { name: '当前配置' })
    expect(configCard).not.toHaveAttribute('aria-hidden')
    expect(configCard).toHaveTextContent('可用密钥')
    expect(configCard).toHaveTextContent('0 个')
    expect(within(configCard).getByRole('link', { name: '去添加' })).toBeInTheDocument()
  })

  it('guards unsaved matrix changes against button navigate, browser back, and beforeunload while allowing in-page tab switch (FE-ARCH-07)', async () => {
    mocks.modelsData = [
      {
        id: 'm-fast',
        name: 'Qwen-Fast',
        base_url: 'https://api.example.com/v1',
        model: 'qwen-plus',
        temperature: 0.1,
        parameter_mode: 'temperature',
        reasoning_effort: 'low',
        context_window_tokens: 131072,
        max_output_tokens: 8192,
        is_default: true,
        api_key_set: true,
        api_key_hint: '…2201',
        api_key_count: 1,
      },
    ]

    const { router } = renderPage('/agents', true, ['/history', '/agents'])

    fireEvent.click(screen.getByRole('button', { name: '套用至「推理与核验组」' }))
    expect(screen.getAllByText(/已变更：/).length).toBeGreaterThanOrEqual(3)

    // 同一路由内切换页签不误拦
    fireEvent.click(screen.getByRole('tab', { name: /模型档案/ }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(router.state.location.search).toBe('?tab=models')

    // beforeunload 拦截
    const unloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadEvent)
    expect(unloadEvent.defaultPrevented).toBe(true)

    // 顶栏按钮式 navigate 拦截（取消则留在本页）
    await act(async () => {
      void router.navigate('/settings')
    })
    const dialog1 = await screen.findByRole('alertdialog', { name: '有未保存的角色模型分配' })
    fireEvent.click(within(dialog1).getByRole('button', { name: '取消' }))
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
    expect(router.state.location.pathname).toBe('/agents')

    // 浏览器后退拦截（确认则离开）
    await act(async () => {
      void router.navigate(-1)
    })
    const dialog2 = await screen.findByRole('alertdialog', { name: '有未保存的角色模型分配' })
    fireEvent.click(within(dialog2).getByRole('button', { name: '放弃更改并离开' }))
    expect(await screen.findByText('任务记录页')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/history')
  })
})
