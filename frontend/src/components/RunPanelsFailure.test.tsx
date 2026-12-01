import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { getWorkspace } from '../api/client'
import { useWorkspace } from '../hooks/useWorkbench'
import type { RunWorkspace } from '../types'
import FileTree from './FileTree'
import RunNarrative from './RunNarrative'
import StepRail from './StepRail'

vi.mock('../api/client', async () => ({
  ...(await vi.importActual('../api/client')),
  getWorkspace: vi.fn(),
}))

const failure = new Error('读取超时')

describe('已结束任务的步骤、进展与产物读取失败', () => {
  it('StepRail 显示错误与重试，而不是「流程启动后」的空态', async () => {
    const onRetry = vi.fn()
    render(<StepRail workspace={undefined} error={failure} onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('运行步骤读取失败：读取超时')
    expect(screen.queryByText('流程启动后这里会列出每个步骤。')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '重试读取运行步骤' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('FileTree 显示错误与重试，而不是「还没有登记产物文件」', async () => {
    const onRetry = vi.fn()
    render(<FileTree runId="run-1" workspace={undefined} error={failure} onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('产物文件读取失败：读取超时')
    expect(screen.queryByText('本次运行还没有登记产物文件。')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '重试读取产物文件' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('RunNarrative 读取失败时显示错误与重试，而不是整块消失', async () => {
    const onRetry = vi.fn()
    render(<RunNarrative narrative={undefined} error={failure} onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('进展读取失败：读取超时')
    await userEvent.click(screen.getByRole('button', { name: '重试读取进展' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('重试期间按钮不可重复点击', () => {
    render(<StepRail workspace={undefined} error={failure} onRetry={vi.fn()} retrying />)
    expect(screen.getByRole('button', { name: '重试读取运行步骤' })).toBeDisabled()
  })

  it('终态任务的产物请求失败后会自动再试一次', async () => {
    const workspace: RunWorkspace = {
      run_id: 'run-1',
      steps: [],
      files: [],
      replans: [],
    } as unknown as RunWorkspace
    vi.mocked(getWorkspace).mockRejectedValueOnce(failure).mockResolvedValue(workspace)
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const hook = renderHook(() => useWorkspace('run-1', false), { wrapper })
    try {
      await waitFor(() => expect(hook.result.current.data).toBe(workspace), { timeout: 4000 })
      expect(getWorkspace).toHaveBeenCalledTimes(2)
    } finally {
      hook.unmount()
      client.clear()
    }
  })
})
