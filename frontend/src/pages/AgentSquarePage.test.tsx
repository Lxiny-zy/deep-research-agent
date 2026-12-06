import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { AgentCard, AgentCardInput, ModelProfile, ModelProfileInput, RoleInfo } from '../types'
import AgentSquarePage from './AgentSquarePage'

const mocks = vi.hoisted(() => ({
  agentCreate: vi.fn(),
  agentUpdate: vi.fn(),
  agentRemove: vi.fn(),
  modelCreate: vi.fn(),
  modelUpdate: vi.fn(),
  modelRemove: vi.fn(),
  keyCreate: vi.fn(),
  keyUpdate: vi.fn(),
  keyRemove: vi.fn(),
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

function renderPage(path = '/agents') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AgentSquarePage />
    </MemoryRouter>,
  )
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
  useAgents: () => ({ data: [agent], isLoading: false, isError: false }),
  useRoles: () => ({ data: mocks.rolesData ?? ROLES, isLoading: false, isError: false }),
  useModels: () => ({ data: mocks.modelsData, isLoading: false, isError: false }),
  useSearchKeys: () => ({ data: [], isLoading: false, isError: false }),
  useAgentMutations: () => ({
    create: { mutate: mocks.agentCreate },
    update: { mutate: mocks.agentUpdate },
    remove: { mutate: mocks.agentRemove },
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
    mocks.modelsData = []
    mocks.rolesData = null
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
})
