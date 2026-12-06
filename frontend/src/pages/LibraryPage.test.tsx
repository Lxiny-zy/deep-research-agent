import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import LibraryPage from './LibraryPage'

const api = vi.hoisted(() => ({
  listProjects: vi.fn(async () => [{ id: 'p1', name: '项目', source_count: 0, corpus_count: 1 }]),
  listCorpora: vi.fn(async () => [{ id: 'c1', name: '主资料库', source_count: 0 }]),
  listLibrarySources: vi.fn(async () => []),
  listSourceChunks: vi.fn(async () => []),
  importLibrarySource: vi.fn(),
  createProject: vi.fn(),
  createCorpus: vi.fn(),
  deleteLibrarySource: vi.fn(),
  setLibrarySourceStatus: vi.fn(),
}))
vi.mock('../api/client', () => api)
vi.mock('../hooks/useConfig', () => ({
  useConfig: () => ({ data: { access: { role: 'admin' } } }),
}))

describe('LibraryPage batch import', () => {
  it('imports sequentially, keeps failures and retries only failed files', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { container } = render(
      <QueryClientProvider client={client}>
        <LibraryPage />
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'PDF' }))
    const files = ['one.pdf', 'two.pdf', 'three.pdf'].map((name) => {
      const file = new File(['%PDF'], name, { type: 'application/pdf' })
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => new TextEncoder().encode('%PDF').buffer,
      })
      return file
    })
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    expect(input.multiple).toBe(true)
    fireEvent.change(input, { target: { files } })
    let finishFirst!: (value: { id: string }) => void
    api.importLibrarySource
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirst = resolve
          }),
      )
      .mockRejectedValueOnce(new Error('解析失败'))
      .mockResolvedValueOnce({ id: 's3' })
    fireEvent.click(screen.getByRole('button', { name: '导入资料库' }))
    await waitFor(() => expect(api.importLibrarySource).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: '正在提取与分块…' })).toBeDisabled()
    finishFirst({ id: 's1' })
    expect(
      await screen.findByText('成功导入 2 个文件，失败 1 个，可重试失败文件。'),
    ).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('two.pdf：解析失败')
    expect(api.importLibrarySource.mock.calls.map((call) => call[1].title)).toEqual([
      'one',
      'two',
      'three',
    ])
    api.importLibrarySource.mockResolvedValueOnce({ id: 's2' })
    fireEvent.click(screen.getByRole('button', { name: '导入资料库' }))
    await screen.findByText('成功导入 1 个文件，失败 0 个。')
    expect(api.importLibrarySource).toHaveBeenCalledTimes(4)
    expect(api.importLibrarySource.mock.calls[3][1].title).toBe('two')
  })

  it('stops subsequent files after the in-flight upload finishes and does not re-import completed files', async () => {
    api.importLibrarySource.mockReset()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { container } = render(
      <QueryClientProvider client={client}>
        <LibraryPage />
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'PDF' }))
    const files = ['first.pdf', 'second.pdf', 'third.pdf'].map((name) => {
      const file = new File(['%PDF'], name, { type: 'application/pdf' })
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => new TextEncoder().encode('%PDF').buffer,
      })
      return file
    })
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files } })

    let finishSecond!: (value: { id: string }) => void
    api.importLibrarySource
      .mockResolvedValueOnce({ id: 's1' })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishSecond = resolve
          }),
      )
      .mockResolvedValueOnce({ id: 's3' })

    fireEvent.click(screen.getByRole('button', { name: '导入资料库' }))
    await waitFor(() => expect(api.importLibrarySource).toHaveBeenCalledTimes(2))

    const stopBtn = await screen.findByRole('button', { name: '停止后续导入' })
    fireEvent.click(stopBtn)
    expect(screen.getByRole('button', { name: '当前文件完成后停止…' })).toBeDisabled()

    finishSecond({ id: 's2' })

    expect(
      await screen.findByText('已停止：已完成 2 个，剩余 1 个未开始的文件已保留。'),
    ).toBeInTheDocument()
    expect(api.importLibrarySource).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: '移除文件 first.pdf' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '移除文件 second.pdf' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '移除文件 third.pdf' })).toBeInTheDocument()
    expect(screen.getAllByText('third.pdf').length).toBeGreaterThan(0)

    // 再次点击导入，仅上传真正未开始的第 3 个文件，绝不重复入库第 2 个文件
    fireEvent.click(screen.getByRole('button', { name: '导入资料库' }))
    expect(await screen.findByText('成功导入 1 个文件，失败 0 个。')).toBeInTheDocument()
    expect(api.importLibrarySource).toHaveBeenCalledTimes(3)
    expect(api.importLibrarySource.mock.calls.map((call) => call[1].title)).toEqual([
      'first',
      'second',
      'third',
    ])
  })
})

const NOTICE = '原文共 320 页，仅解析前 200 页'
const SOURCE = {
  id: 's1',
  project_id: 'p1',
  corpus_id: 'c1',
  title: `光谱重建综述（${NOTICE}）`,
  kind: 'pdf',
  status: 'included',
  origin_url: '',
  mime_type: 'application/pdf',
  content_hash: 'a'.repeat(64),
  char_count: 1200,
  chunk_count: 3,
  metadata: { parse_notice: NOTICE },
  created_at: null,
  updated_at: null,
}

function renderLibrary() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <LibraryPage />
    </QueryClientProvider>,
  )
}

describe('LibraryPage source actions', () => {
  it('shows the parse notice on its own line, hides raw SHA-256 from main row, and filters chunks', async () => {
    api.listLibrarySources.mockResolvedValue([SOURCE] as never)
    api.listSourceChunks.mockResolvedValue([
      {
        id: 'ck1',
        ordinal: 0,
        locator: '第 2 页',
        section: '方法架构',
        content: '编码孔径矩阵采用二值随机掩模。',
        content_hash: 'b'.repeat(64),
      },
      {
        id: 'ck2',
        ordinal: 1,
        locator: '第 6 页',
        section: '消融实验',
        content: '峰值信噪比提升 2.4 dB。',
        content_hash: 'c'.repeat(64),
      },
    ] as never)
    const { container } = renderLibrary()
    const title = await screen.findByText('光谱重建综述')
    expect(title).toHaveAttribute('title', SOURCE.title)
    expect(screen.getByText(NOTICE)).toBeInTheDocument()
    expect(container.querySelector('.library-source-meta')).not.toHaveTextContent('SHA-256')

    fireEvent.click(title)
    expect(await screen.findByText('编码孔径矩阵采用二值随机掩模。')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('筛选原文片段'), { target: { value: '信噪比' } })
    expect(screen.queryByText('编码孔径矩阵采用二值随机掩模。')).not.toBeInTheDocument()
    expect(screen.getByText('峰值信噪比提升 2.4 dB。')).toBeInTheDocument()
  })

  it('reports a failed include/exclude toggle and blocks repeat clicks while it runs', async () => {
    api.listLibrarySources.mockResolvedValue([SOURCE] as never)
    let fail!: (cause: Error) => void
    api.setLibrarySourceStatus.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject
        }),
    )
    renderLibrary()
    const toggle = await screen.findByRole('button', { name: /排除/ })
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle).toBeDisabled())
    fireEvent.click(toggle)
    expect(api.setLibrarySourceStatus).toHaveBeenCalledTimes(1)
    fail(new Error('网络中断'))
    expect(await screen.findByText(/排除失败：网络中断/)).toBeInTheDocument()
    expect(toggle).toBeEnabled()
  })

  it('reports a failed source deletion instead of failing silently', async () => {
    api.listLibrarySources.mockResolvedValue([SOURCE] as never)
    api.deleteLibrarySource.mockRejectedValueOnce(new Error('来源正在被任务使用'))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      renderLibrary()
      fireEvent.click(await screen.findByRole('button', { name: /删除文献资料/ }))
      expect(await screen.findByText(/删除失败：来源正在被任务使用/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /删除文献资料/ })).toBeEnabled()
    } finally {
      confirm.mockRestore()
    }
  })
})
