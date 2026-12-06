import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import ModelProfileEditor from './ModelProfileEditor'

let mockProbeTestData: Record<string, unknown> | undefined

vi.mock('../hooks/useCatalog', () => ({
  useModelProbe: () => ({
    test: { mutate: vi.fn(), data: mockProbeTestData, isPending: false, isError: false },
    discover: { mutate: vi.fn(), isPending: false, isError: false },
  }),
}))

afterEach(() => {
  mockProbeTestData = undefined
  vi.unstubAllGlobals()
})

it('saves per-model context/output capacities and can clear output to the provider default', () => {
  const save = vi.fn()
  render(<ModelProfileEditor onSubmit={save} onCancel={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('档案名'), { target: { value: 'DeepSeek flash' } })
  fireEvent.change(screen.getByLabelText('上下文容量（token）'), { target: { value: '1000000' } })
  fireEvent.change(screen.getByLabelText('最大输出（token）'), { target: { value: '65536' } })
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ context_window_tokens: 1000000, max_output_tokens: 65536 }),
  )
  fireEvent.change(screen.getByLabelText('最大输出（token）'), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ context_window_tokens: 1000000, max_output_tokens: null }),
  )
})

it('rejects inconsistent capacities instead of saving an impossible request', () => {
  render(<ModelProfileEditor onSubmit={vi.fn()} onCancel={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('档案名'), { target: { value: 'test' } })
  fireEvent.change(screen.getByLabelText('上下文容量（token）'), { target: { value: '1000' } })
  fireEvent.change(screen.getByLabelText('最大输出（token）'), { target: { value: '2000' } })
  expect(screen.getByRole('alert')).toHaveTextContent('最大输出必须小于上下文容量')
  expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
})

it('replaces a model profile key pool from one key per line without showing saved secrets', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        profile_id: 'profile',
        keys: [
          {
            slot: 1,
            hint: '…7007',
            status: 'ready',
            retry_after_seconds: 0,
            disabled: false,
            active: 0,
          },
        ],
      }),
    }),
  )
  const save = vi.fn()
  render(
    <ModelProfileEditor
      initial={{
        id: 'profile',
        name: 'translation',
        base_url: 'https://models.example/v1',
        model: 'translate',
        temperature: 0,
        parameter_mode: 'temperature',
        reasoning_effort: 'medium',
        is_default: false,
        api_key_set: true,
        api_key_hint: '…7007',
        api_key_count: 1,
        api_key_hints: ['…7007'],
      }}
      onSubmit={save}
      onCancel={vi.fn()}
    />,
  )
  await screen.findByRole('list', { name: '按 Key 运行状态' })
  expect(screen.getByText('1 个已保存 Key')).toBeInTheDocument()
  expect(screen.getByText('…7007 · 服务端加密保存')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '管理 Key' }))
  const firstKeyInput = screen.getByLabelText('模型服务 API Key 1')
  expect(firstKeyInput).toHaveAttribute('type', 'password')
  fireEvent.paste(firstKeyInput, {
    clipboardData: { getData: () => 'key-one\nkey-two\nkey-one' },
  })
  expect(screen.getByRole('status')).toHaveTextContent('2 个有效 Key')
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ api_keys: ['key-one', 'key-two'] }))

  fireEvent.click(screen.getByLabelText('清空已保存的全部 Key'))
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ api_keys: [] }))
})

it('expands API key input above model discovery on new profile creation and localizes reasoning effort', () => {
  const { container } = render(<ModelProfileEditor onSubmit={vi.fn()} onCancel={vi.fn()} />)
  const keyInput = screen.getByLabelText('模型服务 API Key 1')
  const discoverBtn = screen.getByRole('button', { name: '拉取模型列表' })
  expect(
    Boolean(keyInput.compareDocumentPosition(discoverBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
  ).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: '推理强度' }))
  expect(screen.getByLabelText('推理深度（低 / 中 / 高）')).toBeInTheDocument()
  expect(container).not.toHaveTextContent('Reasoning effort')
})

it('displays per-key runtime health and lets admins manually disable and re-enable a key', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        profile_id: 'profile-1',
        keys: [
          {
            slot: 1,
            hint: '…1111',
            status: 'invalid',
            retry_after_seconds: 21500,
            disabled: false,
            active: 0,
          },
          {
            slot: 2,
            hint: '…2222',
            status: 'ready',
            retry_after_seconds: 0,
            disabled: false,
            active: 0,
          },
        ],
      }),
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        profile_id: 'profile-1',
        keys: [
          {
            slot: 1,
            hint: '…1111',
            status: 'disabled',
            retry_after_seconds: 0,
            disabled: true,
            active: 0,
          },
          {
            slot: 2,
            hint: '…2222',
            status: 'ready',
            retry_after_seconds: 0,
            disabled: false,
            active: 0,
          },
        ],
      }),
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        profile_id: 'profile-1',
        keys: [
          {
            slot: 1,
            hint: '…1111',
            status: 'ready',
            retry_after_seconds: 0,
            disabled: false,
            active: 0,
          },
          {
            slot: 2,
            hint: '…2222',
            status: 'ready',
            retry_after_seconds: 0,
            disabled: false,
            active: 0,
          },
        ],
      }),
    })
  vi.stubGlobal('fetch', fetchMock)

  render(
    <ModelProfileEditor
      initial={{
        id: 'profile-1',
        name: 'pool-profile',
        base_url: 'https://models.example/v1',
        model: 'demo',
        temperature: 0.2,
        parameter_mode: 'temperature',
        reasoning_effort: 'medium',
        is_default: false,
        api_key_set: true,
        api_key_hint: '…1111',
        api_key_count: 2,
        api_key_hints: ['…1111', '…2222'],
      }}
      onSubmit={vi.fn()}
      onCancel={vi.fn()}
    />,
  )

  const list = await screen.findByRole('list', { name: '按 Key 运行状态' })
  expect(within(list).getByText('Key #1')).toBeInTheDocument()
  expect(within(list).getByText(/凭据失效/)).toBeInTheDocument()
  expect(within(list).getByText(/约 6 小时后重试/)).toBeInTheDocument()
  expect(within(list).getByText('可用')).toBeInTheDocument()

  // Manually disable Key #1
  const disableBtn = screen.getByRole('button', { name: '停用 Key #1 …1111' })
  fireEvent.click(disableBtn)
  await waitFor(() => {
    expect(screen.getByRole('button', { name: '启用 Key #1 …1111' })).toBeInTheDocument()
  })
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    '/api/models/profile-1/keys/1',
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ disabled: true }),
    }),
  )
  expect(within(list).getByText('已手动停用')).toBeInTheDocument()

  // Re-enable Key #1
  fireEvent.click(screen.getByRole('button', { name: '启用 Key #1 …1111' }))
  await waitFor(() => {
    expect(screen.getByRole('button', { name: '停用 Key #1 …1111' })).toBeInTheDocument()
  })
  expect(fetchMock).toHaveBeenNthCalledWith(
    3,
    '/api/models/profile-1/keys/1',
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ disabled: false }),
    }),
  )
})

it('shows per-key probe breakdown when connection test finds partial key failures', () => {
  mockProbeTestData = {
    ok: true,
    latency_ms: 142,
    detail: '1 个 Key 不可用（共 2 个，1 个可用）',
    keys: [
      {
        slot: 1,
        hint: '…1111',
        ok: false,
        status: 'invalid',
        detail: '供应商凭据无效或已过期，请检查或更换 API Key',
      },
      {
        slot: 2,
        hint: '…2222',
        ok: true,
        status: 'ready',
        detail: '',
      },
    ],
  }

  render(<ModelProfileEditor onSubmit={vi.fn()} onCancel={vi.fn()} />)
  expect(screen.getByRole('alert')).toHaveTextContent('1 个 Key 不可用（共 2 个，1 个可用）')
  const probeList = screen.getByRole('list', { name: '逐 Key 检测结果' })
  expect(within(probeList).getByText('Key #1')).toBeInTheDocument()
  expect(within(probeList).getByText('凭据失效')).toBeInTheDocument()
  expect(within(probeList).getByText('Key #2')).toBeInTheDocument()
  expect(within(probeList).getByText('可用')).toBeInTheDocument()
})
