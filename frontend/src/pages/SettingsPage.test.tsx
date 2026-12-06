import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { ConfirmProvider } from '../components/ConfirmDialog'
import type { ConfigView } from '../types'
import SettingsPage from './SettingsPage'

const mocks = vi.hoisted(() => ({
  useConfig: vi.fn(),
  useUpdateConfig: vi.fn(),
  useModels: vi.fn(),
  useSearchKeys: vi.fn(),
  mutate: vi.fn(),
}))

vi.mock('../hooks/useConfig', () => ({
  useConfig: mocks.useConfig,
  useUpdateConfig: mocks.useUpdateConfig,
}))

vi.mock('../hooks/useCatalog', () => ({
  useModels: mocks.useModels,
  useSearchKeys: mocks.useSearchKeys,
}))

vi.mock('../hooks/useSearchProfiles', () => ({ useSearchProfiles: () => ({ data: undefined }) }))

const QUALITY_SCHEMA = [
  {
    key: 'survey_min_citations',
    label: '综述引用下限',
    group: '引用与来源',
    kind: 'int',
    help: '文献综述至少要引用多少个不同的已核验来源。达不到时先扩大检索再返工。',
    min: 1,
    max: 200,
    unit: '篇',
    default: 20,
  },
  {
    key: 'register_check',
    label: '学术文体检查',
    group: '文体与结构',
    kind: 'bool',
    help: '检查口语化措辞与成对套话句式，命中后要求写作者改写。',
    min: null,
    max: null,
    unit: '',
    default: true,
  },
]

vi.mock('../hooks/useWorkbench', () => ({
  useQualitySchema: () => ({ data: QUALITY_SCHEMA, isLoading: false, isError: false }),
}))

const CONFIG: ConfigView = {
  llm_model: 'gpt-test',
  llm_base_url: null,
  llm_api_key_set: true,
  llm_api_key_hint: '***1234',
  tavily_api_key_set: true,
  tavily_api_key_hint: '***5678',
  serper_api_key_set: false,
  serper_api_key_hint: '',
  xai_api_key_set: false,
  xai_api_key_hint: '',
  search_backends: ['tavily', 'openalex'],
  max_sub_questions: 5,
  max_rounds: 2,
  max_concurrency: 4,
  results_per_search: 5,
  fulltext_enabled: true,
  fulltext_max_chars: 12000,
  request_timeout: 60,
  max_run_seconds: 3600,
  require_corroboration: false,
  quality: { survey_min_citations: 20, register_check: true },
}

function renderSettingsPage(initialEntries = ['/settings'], withConfirmProvider = false) {
  const router = createMemoryRouter(
    [
      { path: '/history', element: <div>任务记录页</div> },
      { path: '/agents', element: <div>角色广场页</div> },
      { path: '/settings', element: <SettingsPage /> },
    ],
    { initialEntries, initialIndex: initialEntries.length - 1 },
  )
  const tree = <RouterProvider router={router} />
  const result = render(withConfirmProvider ? <ConfirmProvider>{tree}</ConfirmProvider> : tree)
  return { ...result, router }
}

describe('SettingsPage 严格双源门禁默认值', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.useConfig.mockReturnValue({
      data: CONFIG,
      isLoading: false,
      isError: false,
      error: null,
    })
    mocks.useUpdateConfig.mockReturnValue({
      mutate: mocks.mutate,
      isSuccess: false,
      isPending: false,
      isError: false,
      error: null,
    })
    mocks.useModels.mockReturnValue({ data: [] })
    mocks.useSearchKeys.mockReturnValue({ data: [] })
  })

  it('显示当前状态并将开启值保存到全局配置', async () => {
    const user = userEvent.setup()
    renderSettingsPage()

    const gate = await screen.findByRole('switch', { name: '严格双源门禁' })
    expect(gate).not.toBeChecked()

    await user.click(gate)
    await user.click(screen.getByRole('button', { name: '保存设置' }))

    expect(mocks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ require_corroboration: true }),
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    )
  })

  it('在「高级」里只提供角色广场入口，不再指向已下线的工作流构建页', () => {
    renderSettingsPage()
    const advanced = screen.getByRole('region', { name: '高级' })
    const links = within(advanced).getAllByRole('link')
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAccessibleName(/角色广场/)
    expect(links[0]).toHaveAttribute('href', '/agents')
  })

  it('交付质量字段可编辑并随全局配置保存，悬浮说明可被读屏读到', async () => {
    const user = userEvent.setup()
    renderSettingsPage()
    const quality = screen.getByRole('region', { name: '交付质量' })
    const minimum = within(quality).getByRole('spinbutton', { name: '综述引用下限' })
    expect(minimum).toHaveValue(20)
    // 说明文本通过 aria-describedby 关联到输入框，悬停/聚焦时显示
    expect(minimum).toHaveAccessibleDescription(/至少要引用多少个不同的已核验来源/)
    await user.hover(within(quality).getByRole('button', { name: '综述引用下限说明' }))
    expect(within(quality).getAllByRole('tooltip')[0]).toHaveTextContent('扩大检索')

    await user.clear(minimum)
    await user.type(minimum, '30')
    await user.click(within(quality).getByRole('switch', { name: '学术文体检查' }))
    await user.click(screen.getByRole('button', { name: '保存设置' }))
    expect(mocks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        quality: expect.objectContaining({ survey_min_citations: 30, register_check: false }),
      }),
      expect.anything(),
    )
  })

  it('每个研究行为字段都有悬浮说明', () => {
    renderSettingsPage()
    for (const name of ['子问题数上限', '查漏补缺轮数', '请求超时（秒）']) {
      expect(screen.getByRole('spinbutton', { name })).toHaveAccessibleDescription(/.{20,}/)
    }
  })

  it('保存 arXiv 全文开关与字符预算', async () => {
    const user = userEvent.setup()
    renderSettingsPage()

    const fulltext = await screen.findByRole('switch', { name: '启用 arXiv LaTeX 全文' })
    expect(fulltext).toBeChecked()
    await user.click(fulltext)
    await user.click(screen.getByRole('button', { name: '保存设置' }))

    expect(mocks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ fulltext_enabled: false, fulltext_max_chars: 12000 }),
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    )
  })

  it('保存所选检索后端', async () => {
    const user = userEvent.setup()
    renderSettingsPage()

    const serper = await screen.findByRole('checkbox', { name: 'Serper' })
    await user.click(serper)
    await user.click(screen.getByRole('button', { name: /保存设置/ }))

    expect(mocks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        search_profile_ids: ['builtin:tavily', 'builtin:openalex', 'builtin:serper'],
      }),
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    )
  })

  it('消除 BRAVE_API_KEY 黑话并在有未保存更改时启用吸底提示与离开确认', async () => {
    const user = userEvent.setup()
    mocks.useConfig.mockReturnValue({
      data: { ...CONFIG, search_backends: ['brave'] },
      isLoading: false,
      isError: false,
      error: null,
    })
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      const { container } = renderSettingsPage(['/settings'])
      expect(container).not.toHaveTextContent('BRAVE_API_KEY')
      expect(screen.getByText(/未配置可用 Key/)).toBeInTheDocument()

      await user.click(await screen.findByRole('switch', { name: '严格双源门禁' }))
      expect(container.querySelector('.settings-savebar')).toHaveClass('is-dirty')

      await user.click(screen.getByRole('link', { name: /去角色广场管理/ }))
      await waitFor(() => {
        expect(confirmSpy).toHaveBeenCalled()
      })
    } finally {
      confirmSpy.mockRestore()
    }
  })

  it('有未保存更改时拦截按钮式 navigate、浏览器后退与 beforeunload（FE-ARCH-07）', async () => {
    const user = userEvent.setup()
    const { router } = renderSettingsPage(['/history', '/settings'], true)

    await user.click(await screen.findByRole('switch', { name: '严格双源门禁' }))

    // 1) beforeunload 拦截
    const unloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadEvent)
    expect(unloadEvent.defaultPrevented).toBe(true)

    // 2) 顶栏按钮式 navigate 拦截（取消则留在本页）
    await act(async () => {
      void router.navigate('/agents')
    })
    const dialog1 = await screen.findByRole('alertdialog', { name: '有未保存的设置更改' })
    fireEvent.click(within(dialog1).getByRole('button', { name: '取消' }))
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
    expect(router.state.location.pathname).toBe('/settings')

    // 3) 浏览器后退（POP）拦截（确认则离开）
    await act(async () => {
      void router.navigate(-1)
    })
    const dialog2 = await screen.findByRole('alertdialog', { name: '有未保存的设置更改' })
    fireEvent.click(within(dialog2).getByRole('button', { name: '放弃更改并离开' }))
    expect(await screen.findByText('任务记录页')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/history')
  })

  it('保存进行中连按 Ctrl+S 只提交一次，不会重复发起更新请求（FE-ARCH-18）', async () => {
    const user = userEvent.setup()
    renderSettingsPage(['/settings'])

    await user.click(await screen.findByRole('switch', { name: '严格双源门禁' }))

    // 第一次 Ctrl+S 触发 pending 更新（mock 不调用 onSettled），紧接着第二次 Ctrl+S 不应重复提交
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })

    expect(mocks.mutate).toHaveBeenCalledTimes(1)
  })

  it('update.isPending 为 true 时按 Ctrl+S 不发起更新请求（FE-ARCH-18）', async () => {
    const user = userEvent.setup()
    let pending = false
    let forceUpdate: (() => void) | null = null
    mocks.useUpdateConfig.mockImplementation(() => ({
      mutate: mocks.mutate,
      isSuccess: false,
      isPending: pending,
      isError: false,
      error: null,
    }))
    function Harness() {
      const [, setTick] = useState(0)
      forceUpdate = () => setTick((n) => n + 1)
      return <SettingsPage />
    }
    const router = createMemoryRouter([{ path: '/settings', element: <Harness /> }], {
      initialEntries: ['/settings'],
    })
    render(<RouterProvider router={router} />)

    await user.click(await screen.findByRole('switch', { name: '严格双源门禁' }))
    pending = true
    act(() => {
      forceUpdate?.()
    })

    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    expect(mocks.mutate).not.toHaveBeenCalled()
  })
})
