import { fireEvent, render, screen } from '@testing-library/react'
import ModelProfileEditor from './ModelProfileEditor'

vi.mock('../hooks/useCatalog', () => ({
  useModelProbe: () => ({ test: { mutate: vi.fn() }, discover: { mutate: vi.fn() } }),
}))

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

it('replaces a model profile key pool from one key per line without showing saved secrets', () => {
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
