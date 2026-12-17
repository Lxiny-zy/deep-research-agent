import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ReaderPage from './ReaderPage'
import { documentForEvidence } from '../lib/readerDocuments'
import { RequestTimeoutError } from '../api/transport'
import type { QaConversation, ReaderDocument, RunReader } from '../types'

const mocks = vi.hoisted(() => ({
  getReader: vi.fn(),
  getReaderPassages: vi.fn(async (_runId: string, documentId: string) => ({
    document_id: documentId,
    title: '',
    passages: [] as { locator: string; section_title: string; content: string }[],
    truncated: false,
  })),
  getRun: vi.fn(),
  getRunTemplate: vi.fn(),
  getRunDocument: vi.fn(),
  listProjects: vi.fn(),
  listConversations: vi.fn(),
  getConversation: vi.fn(),
  createConversation: vi.fn(),
  askQuestion: vi.fn(),
  getQaRequest: vi.fn(),
  cancelQaRequest: vi.fn(),
  translateReaderPage: vi.fn(),
}))
vi.mock('../api/client', async () => ({ ...(await vi.importActual('../api/client')), ...mocks }))
vi.mock('../components/PdfViewer', async () => {
  const { useEffect } = await import('react')
  return { default: function MockPdf(props: {
    documentId: string
    highlight?: { quote: string; preferredPage?: number | null; token: number } | null
    onPageLocation?: (loc: { page: number; total: number; sourceSha256: string }) => void
    enableWordLookup?: boolean
    allowModelExplain?: boolean
    onPdfUnavailable?: () => void
  }) {
    const { onPageLocation, documentId } = props
    useEffect(() => { onPageLocation?.({ page: 2, total: 4, sourceSha256: 'b'.repeat(64) }) }, [onPageLocation, documentId])
    return <div
      data-testid="pdf"
      data-doc={props.documentId}
      data-quote={props.highlight?.quote ?? ''}
      data-preferred-page={props.highlight?.preferredPage ?? ''}
      data-token={props.highlight?.token}
      data-word-lookup={String(Boolean(props.enableWordLookup))}
      data-model-explain={String(Boolean(props.allowModelExplain))}
      onClick={props.onPdfUnavailable}
    />
  } }
})

const ATT = 'a'.repeat(24)
const pdfContext = { document_id: `att-${ATT}`, source_sha256: 'b'.repeat(64), page: 2 }
async function openHistory() {
  fireEvent.click(await screen.findByRole('button', { name: '展开对话' }))
}
async function openOptions() {
  fireEvent.click(await screen.findByRole('button', { name: '问答选项' }))
}
const documents: ReaderDocument[] = [
  { id: `att-${ATT}`, kind: 'attachment', title: 'mst.pdf', pdf: true, note: '' },
  {
    id: 'paper-0',
    kind: 'paper',
    title: 'doi:10.1/x',
    url: 'https://doi.org/10.1/x',
    pdf: false,
    note: '该链接没有可直接显示的 PDF，可在原网站查看',
  },
]
const reader: RunReader = { run_id: 'r1', status: 'done', documents, has_report: true, can_ask: true }

const answered: QaConversation = {
  id: 'c1',
  title: '实验',
  created_at: null,
  updated_at: null,
  message_count: 1,
  run_id: 'r1',
  messages: [
    {
      id: 'm1',
      request_id: null,
      position: 0,
      query: '用了什么数据集？',
      answer: '在 CAVE 上评测 [1]，另有综述提到 KAIST [2]。',
      citations: [`https://workspace.invalid/attachments/${ATT}?chunk=3`, 'https://b.org/survey'],
      evidence: [
        {
          statement: 's1',
          source_url: `https://workspace.invalid/attachments/${ATT}?chunk=3`,
          evidence_quote: 'PSNR reaches 38.4 dB on CAVE',
          source_reference: 'mst.pdf 第 4 页',
          origin: 'paper',
        },
        {
          statement: 's2',
          source_url: 'https://b.org/survey',
          evidence_quote: 'KAIST',
          source_title: 'A survey',
          origin: 'web',
        },
      ],
      thoughts: [],
      status: 'done',
      created_at: null,
    },
  ],
}

function renderPage(role?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = role ? <Outlet context={{ role }} /> : undefined
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/runs/r1/read']}>
        <Routes>
          {wrapper ? (
            <Route element={wrapper}>
              <Route path="/runs/:id/read" element={<ReaderPage />} />
            </Route>
          ) : (
            <Route path="/runs/:id/read" element={<ReaderPage />} />
          )}
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
  window.dispatchEvent(new Event('dr:credentials-cleared'))
  mocks.getReader.mockResolvedValue(reader)
  mocks.getRun.mockResolvedValue({
    id: 'r1',
    query: '精读 MST',
    status: 'done',
    results: [],
    report: { markdown: '## 精读报告\n\n方法要点。', citations: [] },
  })
  // 模板信息带领域档案；默认是没有档案的任务。结构化文档在本文件多数用例里不可用。
  mocks.getRunTemplate.mockResolvedValue({ domain_profile: null })
  mocks.getRunDocument.mockRejectedValue(new Error('document unavailable'))
  mocks.listProjects.mockResolvedValue([{ id: 'p1', name: '光谱重建' }])
  mocks.listConversations.mockResolvedValue([])
  mocks.createConversation.mockResolvedValue({ ...answered, messages: [], message_count: 0 })
  mocks.askQuestion.mockResolvedValue(answered.messages[0])
  mocks.getConversation.mockResolvedValue(answered)
  mocks.getQaRequest.mockResolvedValue(answered.messages[0])
})

describe('ReaderPage', () => {
  it.each(['reader', 'researcher'])('shows only the missing attachment’s frozen passages for %s', async (role) => {
    const other = { ...documents[0], id: 'att-other', title: 'other.pdf' }
    mocks.getReader.mockResolvedValue({ ...reader, documents: [...documents, other] })
    mocks.getReaderPassages.mockResolvedValueOnce({
      document_id: documents[0].id,
      title: documents[0].title,
      passages: [{ locator: 'p1', section_title: '节选', content: '冻结的合成附件节选' }],
      truncated: false,
    })
    renderPage(role)
    fireEvent.click(await screen.findByTestId('pdf'))
    expect(await screen.findByText('冻结的合成附件节选')).toBeVisible()
    expect(screen.getByText(/原版 PDF 暂不可用.*已保存的原文片段/)).toBeVisible()
    expect(mocks.getReaderPassages).toHaveBeenCalledWith('r1', documents[0].id, expect.any(AbortSignal))
    expect(screen.queryByRole('separator', { name: '调整原文与译文宽度比例' })).toBeNull()
    expect(mocks.translateReaderPage).not.toHaveBeenCalled()
    if (role === 'reader') expect(screen.getByPlaceholderText('问这篇论文…')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('选择论文'), { target: { value: other.id } })
    expect(await screen.findByTestId('pdf')).toHaveAttribute('data-doc', other.id)
    expect(screen.queryByText('冻结的合成附件节选')).toBeNull()
    expect(mocks.getReaderPassages).toHaveBeenCalledOnce()
  })

  it('does not use attachment fallback for an external paper PDF', async () => {
    mocks.getReader.mockResolvedValue({ ...reader, documents: [{ ...documents[1], pdf: true }] })
    renderPage()
    fireEvent.click(await screen.findByTestId('pdf'))
    expect(screen.getByTestId('pdf')).toBeVisible()
    expect(mocks.getReaderPassages).not.toHaveBeenCalled()
  })
  it.each(['pending', 'running', 'done', 'fallback'] as const)(
    'hides a parent recovery action when its child is %s',
    async (status) => {
      const parent = {
        ...answered.messages[0],
        request_id: 'stopped-parent',
        status: 'cancelled' as const,
        recovery: { available: true, stage: 'evidence' as const },
      }
      const child = {
        ...answered.messages[0],
        id: 'child',
        position: 1,
        request_id: 'continued-child',
        status,
        request_payload: { resume_message_id: parent.id },
      }
      mocks.listConversations.mockResolvedValue([{ ...answered, messages: [] }])
      mocks.getConversation.mockResolvedValue({ ...answered, messages: [parent, child] })
      renderPage()
      await openHistory()
      const parentView = await screen.findByRole('article', { name: '第 1 轮问答' })
      expect(
        within(parentView).queryByRole('button', { name: '继续未完成的回答' }),
      ).not.toBeInTheDocument()
      expect(parentView).toHaveTextContent(
        ['pending', 'running'].includes(status)
          ? '已继续，后续轮次正在处理。'
          : '已继续，请查看后续回答。',
      )
    },
  )

  it.each(['error', 'cancelled'] as const)(
    'keeps the latest %s child recoverable without marking the parent successful',
    async (status) => {
      const parent = {
        ...answered.messages[0],
        status: 'cancelled' as const,
        recovery: { available: true, stage: 'evidence' as const },
      }
      const child = {
        ...parent,
        id: 'child',
        position: 1,
        status,
        request_payload: { resume_message_id: parent.id },
      }
      mocks.listConversations.mockResolvedValue([{ ...answered, messages: [] }])
      mocks.getConversation.mockResolvedValue({ ...answered, messages: [parent, child] })
      renderPage()
      await openHistory()
      const parentView = await screen.findByRole('article', { name: '第 1 轮问答' })
      expect(parentView).toHaveTextContent('后续轮次尚未完成')
      expect(
        within(parentView).queryByRole('button', { name: '继续未完成的回答' }),
      ).not.toBeInTheDocument()
      expect(
        within(screen.getByRole('article', { name: '第 2 轮问答' })).getByRole('button', {
          name: '继续未完成的回答',
        }),
      ).toBeEnabled()
    },
  )

  it('continues a cancelled round only by explicit action and preserves its paper and source scope', async () => {
    const stopped = {
      ...answered.messages[0],
      request_id: 'original-request',
      status: 'cancelled' as const,
      recovery: { available: true, stage: 'evidence' as const },
      request_payload: {
        query: '原始材料问题',
        sources: ['web' as const],
        project_id: 'original-project',
        revision_message_id: 'original-revision',
      },
    }
    mocks.listConversations.mockResolvedValue([{ ...answered, messages: [] }])
    mocks.getConversation.mockResolvedValue({ ...answered, messages: [stopped] })
    renderPage()
    await openHistory()
    const resume = await screen.findByRole('button', { name: '继续未完成的回答' })
    expect(mocks.askQuestion).not.toHaveBeenCalled()
    fireEvent.click(resume)
    await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalledTimes(1))
    expect(mocks.askQuestion.mock.calls[0][1]).toBe('原始材料问题')
    expect(mocks.askQuestion.mock.calls[0][3]).toMatchObject({
      sources: ['web'],
      projectId: 'original-project',
      revisionMessageId: 'original-revision',
      resumeMessageId: stopped.id,
    })
    expect(mocks.askQuestion.mock.calls[0][3].requestId).not.toBe('original-request')
  })

  it('continues a failed answer from its original message without fetching more sources', async () => {
    const parent = {
      ...answered.messages[0],
      status: 'fallback' as const,
      revision: { available: true },
    }
    mocks.listConversations.mockResolvedValue([{ ...answered, messages: [] }])
    mocks.getConversation.mockResolvedValue({ ...answered, messages: [parent] })
    renderPage()
    await openHistory()
    fireEvent.click(await screen.findByRole('button', { name: '继续修订回答' }))
    await waitFor(() =>
      expect(mocks.askQuestion).toHaveBeenCalledWith(
        'c1',
        parent.query,
        expect.any(AbortSignal),
        {
          sources: [],
          projectId: undefined,
          revisionMessageId: 'm1',
          answerMode: 'verified',
          requestId: expect.any(String),
        },
        expect.any(Function),
        expect.any(Function),
      ),
    )
    expect(mocks.createConversation).not.toHaveBeenCalled()
  })

  it('reattaches a persisted pending question with its original id and source scope', async () => {
    const pending = {
      ...answered.messages[0],
      status: 'pending',
      answer: '',
      request_id: 'existing-request',
      request_payload: { sources: ['web'], project_id: null },
    }
    mocks.listConversations.mockResolvedValue([answered])
    mocks.getConversation.mockResolvedValue({ ...answered, messages: [pending] })
    let finish!: (value: unknown) => void
    mocks.askQuestion.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    renderPage()
    await waitFor(() =>
      expect(mocks.askQuestion).toHaveBeenCalledWith(
        'c1',
        pending.query,
        expect.any(AbortSignal),
        { sources: ['web'], answerMode: 'verified', projectId: undefined, requestId: 'existing-request' },
        expect.any(Function),
        expect.any(Function),
      ),
    )
    const final = { ...pending, status: 'done', answer: '恢复后的结果' }
    mocks.getConversation.mockResolvedValue({ ...answered, messages: [final] })
    finish(final)
    expect(await screen.findByText('恢复后的结果')).toBeInTheDocument()
    expect(mocks.createConversation).not.toHaveBeenCalled()
    expect(mocks.askQuestion).toHaveBeenCalledTimes(1)
  })

  it('keeps the parsed PDF viewer and scroll state mounted across report tab switches', async () => {
    renderPage()
    const pdf = await screen.findByTestId('pdf')
    pdf.scrollTop = 500
    fireEvent.click(screen.getByRole('tab', { name: '精读报告' }))
    expect(pdf).toBeInTheDocument()
    expect(pdf).not.toBeVisible()
    fireEvent.click(screen.getByRole('tab', { name: '原文' }))
    expect(screen.getByTestId('pdf')).toBe(pdf)
    expect(pdf).toBeVisible()
    expect(pdf.scrollTop).toBe(500)
  })

  it('streams a draft while reading and prunes historical CoT once the saved answer settles', async () => {
    const final = {
      ...answered.messages[0],
      answer: '已核验的精读结论',
      thoughts: [
        {
          tool: 'model_reasoning',
          input: 'test-model',
          observation: '接口返回的思考片段',
          call_id: 'call-1',
        },
        {
          tool: 'model_usage',
          input: 'test-model',
          observation: '',
          call_id: 'call-1',
          llm_usage: {
            call_id: 'call-1',
            duration_ms: 27900,
            total_tokens: 3076,
          },
        },
      ],
    }
    mocks.getConversation.mockResolvedValue({ ...answered, messages: [], message_count: 0 })
    let finish!: (message: typeof final) => void
    mocks.askQuestion.mockImplementationOnce(
      (_id, _query, _signal, _scope, onDelta, onActivity) => {
        onActivity({
          type: 'reasoning',
          call_id: 'call-1',
          model: 'test-model',
          reasoning_delta: '接口返回的思考片段',
        })
        onDelta('精读结论正在生成')
        return new Promise((resolve) => {
          finish = resolve
        })
      },
    )
    renderPage()
    await screen.findByTestId('pdf')
    fireEvent.change(screen.getByLabelText('向这篇论文提问'), { target: { value: final.query } })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    expect(await screen.findByTestId('qa-streaming-answer')).toHaveTextContent('精读结论正在生成')
    const pendingTurn = screen.getByTestId('qa-streaming-answer').closest('.qa-turn')
    expect(pendingTurn?.querySelectorAll('.qa-avatar')).toHaveLength(1)
    expect(pendingTurn?.querySelector('.brand-ring')).toHaveClass('is-active')
    expect(await screen.findByText('思考中')).toBeVisible()
    expect(screen.getByText('接口返回的思考片段')).toBeVisible()
    expect(screen.queryByText('已核验的精读结论')).not.toBeInTheDocument()
    mocks.getConversation.mockResolvedValue({ ...answered, messages: [final] })
    finish(final)
    expect(await screen.findByText('已核验的精读结论')).toBeInTheDocument()
    const savedTurn = screen.getByText('已核验的精读结论').closest('.qa-turn')
    expect(savedTurn).toHaveClass('qa-folio')
    expect(savedTurn?.querySelectorAll('.qa-avatar')).toHaveLength(0)
    await waitFor(() => expect(screen.queryByTestId('qa-streaming-answer')).not.toBeInTheDocument())
    expect(savedTurn?.querySelector('.model-reasoning-panel')).toBeNull()
    expect(screen.queryByText('接口返回的思考片段')).not.toBeInTheDocument()
    expect(savedTurn?.querySelector('.qa-colophon')).toHaveTextContent('27.9s · 3,076 tok')
  })

  it('does not allow questions until the paper intake run is done', async () => {
    mocks.getReader.mockResolvedValue({ ...reader, status: 'running' })
    renderPage()
    expect(await screen.findByTestId('pdf')).toBeInTheDocument()
    expect(screen.getByLabelText('向这篇论文提问')).toBeDisabled()
    expect(screen.getByRole('button', { name: '提问' })).toBeDisabled()
    expect(screen.getByText(/论文正在导入/)).toBeInTheDocument()
  })

  it('recovers a late answer after the SSE request times out', async () => {
    mocks.askQuestion.mockRejectedValueOnce(new RequestTimeoutError())
    renderPage()
    await screen.findByTestId('pdf')
    fireEvent.change(screen.getByLabelText('向这篇论文提问'), {
      target: { value: '用了什么数据集？' },
    })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('button', { name: '浏览引用 1 的来源记录' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText(/正在翻阅原文并核验/)).not.toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(mocks.createConversation).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])('only marks drafts for explicitly selected verification: %s', async (verified) => {
    let finish!: (message: typeof answered.messages[number]) => void
    mocks.askQuestion.mockImplementationOnce((_cid, _query, _signal, _scope, onDelta) => {
      onDelta?.('对创新点的直接解释 [1]。')
      return new Promise((resolve) => { finish = resolve })
    })
    renderPage()
    await screen.findByTestId('pdf')
    await openOptions()
    const toggle = screen.getByRole('checkbox', { name: '严格核验（较慢）' })
    expect(toggle).not.toBeChecked()
    if (verified) fireEvent.click(toggle)
    fireEvent.change(screen.getByLabelText('向这篇论文提问'), {
      target: { value: '按照最好的创新点分析原理' },
    })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalledTimes(1))
    expect(mocks.askQuestion.mock.calls[0][3].answerMode).toBe(verified ? 'verified' : 'direct')
    expect(Boolean(screen.queryByText(/回答草稿 · 正在核验/))).toBe(verified)
    await act(async () => { finish(answered.messages[0]) })
  })

  it.each([false, undefined])('disables questions without explicit paper readiness: %s', async (canAsk) => {
    mocks.getReader.mockResolvedValue({ ...reader, can_ask: canAsk })
    renderPage()
    await screen.findByTestId('pdf')
    expect(screen.getByLabelText('向这篇论文提问')).toBeDisabled()
    expect(screen.getByText('没有可用的论文原文材料，暂时不可提问')).toBeInTheDocument()
    expect(mocks.askQuestion).not.toHaveBeenCalled()
  })

  it('does not recover an old repeated answer from a stale conversation cache', async () => {
    mocks.listConversations.mockResolvedValue([answered])
    renderPage()
    await openHistory()
    await screen.findByRole('button', { name: '浏览引用 1 的来源记录' })
    const oldRepeat = { ...answered.messages[0], id: 'm2', position: 1, answer: '之前的回答' }
    const durable = { ...answered, message_count: 2, messages: [...answered.messages, oldRepeat] }
    const latest = { ...oldRepeat, id: 'm3', position: 2, answer: '本轮迟到的回答' }
    mocks.getConversation.mockResolvedValue({
      ...durable,
      message_count: 3,
      messages: [...durable.messages, latest],
    })
    mocks.getQaRequest.mockResolvedValue(latest)
    mocks.askQuestion.mockRejectedValueOnce(new RequestTimeoutError())
    fireEvent.change(screen.getByLabelText('向这篇论文提问'), {
      target: { value: oldRepeat.query },
    })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    expect(await screen.findByText('本轮迟到的回答', {}, { timeout: 3500 })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText(/正在翻阅原文并核验/)).not.toBeInTheDocument())
    expect(mocks.askQuestion).toHaveBeenCalledTimes(1)
    expect(mocks.createConversation).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each(['done', 'needs_review'] as const)(
    'allows original-paper questions for a %s report',
    async (status) => {
      mocks.getReader.mockResolvedValue({ ...reader, status, can_ask: true })
      renderPage()
      expect(await screen.findByTestId('pdf')).toHaveAttribute('data-doc', `att-${ATT}`)
      await openOptions()
      const paper = screen.getByRole('checkbox', { name: '本论文' })
      expect(paper).toBeChecked()
      expect(paper).toBeDisabled()
      expect(screen.getByRole('checkbox', { name: '联网检索' })).not.toBeChecked()

      fireEvent.change(screen.getByLabelText('向这篇论文提问'), {
        target: { value: '用了什么数据集？' },
      })
      fireEvent.click(screen.getByRole('button', { name: '提问' }))
      await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalled())
      expect(mocks.createConversation).toHaveBeenCalledWith('用了什么数据集？', 'r1')
      expect(mocks.askQuestion).toHaveBeenCalledWith(
        'c1',
        '用了什么数据集？',
        expect.any(AbortSignal),
        { sources: [], answerMode: 'direct', projectId: undefined, requestId: expect.any(String), readerContext: pdfContext },
        expect.any(Function),
        expect.any(Function),
      )
    },
  )

  it('aborts only the stream connection when leaving during a model response', async () => {
    mocks.listConversations.mockResolvedValue([answered])
    let signal!: AbortSignal
    mocks.askQuestion.mockImplementationOnce((_cid, _query, connectionSignal) => {
      signal = connectionSignal
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    const page = renderPage()
    await screen.findByText(answered.messages[0].query)
    fireEvent.change(screen.getByLabelText('向这篇论文提问'), { target: { value: '继续解释' } })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalledTimes(1))
    expect(signal.aborted).toBe(false)
    await act(async () => {
      page.unmount()
    })
    expect(signal.aborted).toBe(true)
    expect(mocks.getQaRequest).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('dr_pending_qa_c1')).toBeTruthy()
  })

  it('requires a project before the library joins, then sends the chosen sources', async () => {
    renderPage()
    await screen.findByTestId('pdf')
    await openOptions()
    fireEvent.click(screen.getByRole('checkbox', { name: '资料库' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '联网检索' }))
    fireEvent.change(screen.getByLabelText('向这篇论文提问'), { target: { value: '和综述比呢？' } })
    expect(screen.getByRole('button', { name: '提问' })).toBeDisabled()
    expect(screen.getByText('勾选了资料库，请先选一个项目')).toBeInTheDocument()

    const select = screen.getByLabelText('选择资料库项目')
    await screen.findByRole('option', { name: '光谱重建' })
    fireEvent.change(select, { target: { value: 'p1' } })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    await waitFor(() =>
      expect(mocks.askQuestion).toHaveBeenCalledWith(
        'c1',
        '和综述比呢？',
        expect.any(AbortSignal),
        { sources: ['library', 'web'], answerMode: 'direct', projectId: 'p1', requestId: expect.any(String), readerContext: pdfContext },
        expect.any(Function),
        expect.any(Function),
      ),
    )
  })

  it('locates inline paper citations and opens external citations without a source list', async () => {
    mocks.listConversations.mockResolvedValue([answered])
    renderPage()
    await openHistory()
    const locate = await screen.findByRole('button', { name: '浏览引用 1 的来源记录' })
    expect(screen.queryByRole('list', { name: '本论文引用' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '查看引用 2：A survey' })).toHaveAttribute(
      'href',
      'https://b.org/survey',
    )
    fireEvent.click(locate)
    expect(screen.getByTestId('pdf')).not.toHaveAttribute(
      'data-quote',
      'PSNR reaches 38.4 dB on CAVE',
    )
    fireEvent.click(screen.getByRole('button', { name: '定位这条记录' }))
    expect(screen.getByTestId('pdf')).toHaveAttribute('data-quote', 'PSNR reaches 38.4 dB on CAVE')
    expect(screen.getByTestId('pdf')).toHaveAttribute('data-preferred-page', '4')
  })

  it('retries the same citation even when the clock has not advanced', async () => {
    mocks.listConversations.mockResolvedValue([answered])
    renderPage()
    await openHistory()
    const locate = await screen.findByRole('button', { name: '浏览引用 1 的来源记录' })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(12345)
    try {
      fireEvent.click(locate)
      fireEvent.click(screen.getByRole('button', { name: '定位这条记录' }))
      const firstToken = screen.getByTestId('pdf').getAttribute('data-token')
      fireEvent.click(locate)
      fireEvent.click(screen.getByRole('button', { name: '定位这条记录' }))
      expect(screen.getByTestId('pdf').getAttribute('data-token')).not.toBe(firstToken)
    } finally {
      clock.mockRestore()
    }
  })

  it('switches to the report and explains documents without a PDF', async () => {
    renderPage()
    await screen.findByTestId('pdf')
    fireEvent.change(screen.getByLabelText('选择论文'), { target: { value: 'paper-0' } })
    expect(await screen.findByText(/没有可直接显示的 PDF/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /在原网站打开/ })).toHaveAttribute(
      'href',
      'https://doi.org/10.1/x',
    )
    fireEvent.click(screen.getByRole('tab', { name: /精读报告/ }))
    expect(await screen.findByRole('heading', { name: '精读报告' })).toBeInTheDocument()
  })

  it('requests the report document with HSI tables when the run carries the hsi profile', async () => {
    mocks.getRunTemplate.mockResolvedValue({ domain_profile: 'hsi' })
    renderPage()
    await waitFor(() =>
      expect(mocks.getRunDocument).toHaveBeenCalledWith(
        'r1',
        expect.objectContaining({ includeHsiTables: true }),
      ),
    )
    // 档案有结论之前不取文档：不会先按「不附表」取到另一个版本。
    expect(mocks.getRunDocument).not.toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({ includeHsiTables: false }),
    )
  })

  it('keeps requesting the plain report document for runs without a domain profile', async () => {
    renderPage()
    await waitFor(() =>
      expect(mocks.getRunDocument).toHaveBeenCalledWith(
        'r1',
        expect.objectContaining({ includeHsiTables: false }),
      ),
    )
  })
  it('attaches a removable structured block chip without overwriting user draft and sends Wave 1B layout context', async () => {
    const layoutDigest = 'd'.repeat(64)
    mocks.translateReaderPage.mockResolvedValueOnce({
      page: 2,
      total_pages: 4,
      source_sha256: 'b'.repeat(64),
      layout_digest: layoutDigest,
      cached: false,
      blocks: [
        {
          index: 3,
          kind: 'prose',
          column: 'left',
          box: [0.08, 0.2, 0.48, 0.36],
          text: 'Scaled dot-product attention divides by sqrt(d_k).',
          translated: '缩放点积注意力将内积除以根号 d_k。',
          verbatim: false,
        },
      ],
    })

    renderPage()
    await screen.findByTestId('pdf')

    // User types a draft BEFORE clicking '提问' on a translated block
    const input = screen.getByLabelText('向这篇论文提问')
    fireEvent.change(input, { target: { value: '我已写好的未发草稿问题' } })

    fireEvent.click(screen.getByRole('button', { name: /翻译第 2 页/ }))
    expect(await screen.findByText('缩放点积注意力将内积除以根号 d_k。')).toBeInTheDocument()

    // Click block '提问' tool button (inside bilingual block, not the form submit button)
    const blockCard = screen.getByRole('article', { name: /缩放点积注意力/ })
    fireEvent.click(within(blockCard).getByRole('button', { name: '提问' }))

    // Draft MUST NOT be overwritten, and structured chip + quoted text appear above input
    expect(input).toHaveValue('我已写好的未发草稿问题')
    expect(screen.getByText('引用：第 2 页 · 正文第 1 段')).toBeInTheDocument()
    expect(screen.getByText('「缩放点积注意力将内积除以根号 d_k。」')).toBeInTheDocument()

    // Removing chip keeps draft intact; clicking block '提问' again restores chip and submits full context
    fireEvent.click(screen.getByRole('button', { name: '移除选段引用' }))
    expect(screen.queryByText('引用：第 2 页 · 正文第 1 段')).not.toBeInTheDocument()
    expect(input).toHaveValue('我已写好的未发草稿问题')

    fireEvent.click(within(blockCard).getByRole('button', { name: '提问' }))
    expect(screen.getByText('引用：第 2 页 · 正文第 1 段')).toBeInTheDocument()

    fireEvent.click(within(input.closest('form')!).getByRole('button', { name: '提问' }))
    await waitFor(() =>
      expect(mocks.askQuestion).toHaveBeenCalledWith(
        'c1',
        '我已写好的未发草稿问题',
        expect.any(AbortSignal),
        {
          sources: [],
          answerMode: 'direct',
          projectId: undefined,
          requestId: expect.any(String),
          readerContext: {
            document_id: `att-${ATT}`,
            source_sha256: 'b'.repeat(64),
            page: 2,
            paragraph_index: 3,
            layout_sha256: layoutDigest,
            selected_translation: '缩放点积注意力将内积除以根号 d_k。',
          },
        },
        expect.any(Function),
        expect.any(Function),
      ),
    )
    // Chip clears after submit
    expect(screen.queryByText('引用：第 2 页 · 正文第 1 段')).not.toBeInTheDocument()
  })

  it('omits selected_translation for blocks longer than 1000 code points but keeps paragraph_index and layout_sha256', async () => {
    const layoutDigest = 'e'.repeat(64)
    const exactLimitQuote = '稳'.repeat(1000)
    const overLimitQuote = '长'.repeat(1001)
    mocks.translateReaderPage.mockResolvedValueOnce({
      page: 2,
      total_pages: 4,
      source_sha256: 'b'.repeat(64),
      layout_digest: layoutDigest,
      cached: false,
      blocks: [
        {
          index: 1,
          kind: 'prose',
          column: 'left',
          box: [0.08, 0.1, 0.48, 0.25],
          text: 'Exact thousand code points.',
          translated: exactLimitQuote,
          verbatim: false,
        },
        {
          index: 4,
          kind: 'prose',
          column: 'left',
          box: [0.08, 0.3, 0.48, 0.65],
          text: 'Over thousand code points.',
          translated: overLimitQuote,
          verbatim: false,
        },
      ],
    })

    renderPage()
    await screen.findByTestId('pdf')
    fireEvent.click(screen.getByRole('button', { name: /翻译第 2 页/ }))
    const overBlock = await screen.findByRole('article', { name: /长{10}/ })

    // 1. Over 1000 code points -> omits selected_translation, keeps paragraph_index + layout_sha256
    fireEvent.click(within(overBlock).getByRole('button', { name: '提问' }))
    expect(screen.getByText('引用：第 2 页 · 正文第 2 段')).toBeInTheDocument()
    const input = screen.getByLabelText('向这篇论文提问')
    fireEvent.change(input, { target: { value: '这段长文的核心结论是什么？' } })
    fireEvent.click(within(input.closest('form')!).getByRole('button', { name: '提问' }))

    await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalledTimes(1))
    const firstReaderContext = mocks.askQuestion.mock.calls[0][3].readerContext
    expect(firstReaderContext).toEqual({
      document_id: `att-${ATT}`,
      source_sha256: 'b'.repeat(64),
      page: 2,
      paragraph_index: 4,
      layout_sha256: layoutDigest,
    })
    expect(firstReaderContext).not.toHaveProperty('selected_translation')

    // 2. Exactly 1000 code points -> preserves selected_translation
    const exactBlock = screen.getByRole('article', { name: /稳{10}/ })
    fireEvent.click(within(exactBlock).getByRole('button', { name: '提问' }))
    fireEvent.change(input, { target: { value: '这段千字文讲了什么？' } })
    fireEvent.click(within(input.closest('form')!).getByRole('button', { name: '提问' }))

    await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalledTimes(2))
    expect(mocks.askQuestion.mock.calls[1][3].readerContext).toEqual({
      document_id: `att-${ATT}`,
      source_sha256: 'b'.repeat(64),
      page: 2,
      paragraph_index: 1,
      layout_sha256: layoutDigest,
      selected_translation: exactLimitQuote,
    })
  })

  it('keeps translated pages across report tab switches and only flips mobile view on explicit locate', async () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true })
    try {
      mocks.translateReaderPage.mockResolvedValueOnce({
        page: 2,
        total_pages: 4,
        source_sha256: 'b'.repeat(64),
        layout_digest: 'd'.repeat(64),
        cached: false,
        blocks: [
          {
            index: 0,
            kind: 'prose',
            column: 'full',
            box: [0.08, 0.2, 0.92, 0.36],
            text: 'Mobile translation block.',
            translated: '窄屏译文段落内容。',
            verbatim: false,
          },
        ],
      })

      const { container } = renderPage()
      await screen.findByTestId('pdf')
      // jsdom does not evaluate @media (max-width: 960px), so .reader-mobile-switch has default display:none
      fireEvent.click(screen.getByRole('button', { name: '对照译文', hidden: true }))
      const layout = container.querySelector('.reader-layout')
      expect(layout).toHaveAttribute('data-mobile-view', 'translation')

      fireEvent.click(screen.getByRole('button', { name: /翻译第 2 页/ }))
      expect(await screen.findByText('窄屏译文段落内容。')).toBeInTheDocument()

      // Clicking block body or pressing J must NOT flip mobile view back to pdf
      const block = screen.getByRole('article', { name: /窄屏译文段落内容/ })
      fireEvent.click(block)
      expect(layout).toHaveAttribute('data-mobile-view', 'translation')
      fireEvent.keyDown(document, { key: 'j' })
      expect(layout).toHaveAttribute('data-mobile-view', 'translation')

      // Switching to report tab and back preserves translated page without a second request
      fireEvent.click(screen.getByRole('tab', { name: '精读报告' }))
      expect(await screen.findByRole('heading', { name: '精读报告' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('tab', { name: '原文' }))
      expect(await screen.findByText('窄屏译文段落内容。')).toBeInTheDocument()
      expect(mocks.translateReaderPage).toHaveBeenCalledTimes(1)

      // Clicking explicit '定位' button flips mobile view to pdf
      const restoredBlock = screen.getByRole('article', { name: /窄屏译文段落内容/ })
      fireEvent.click(within(restoredBlock).getByRole('button', { name: '定位' }))
      expect(layout).toHaveAttribute('data-mobile-view', 'pdf')
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: originalWidth, configurable: true })
    }
  })

  it('renders the split separator only in the PDF bilingual view', async () => {
    renderPage()
    await screen.findByTestId('pdf')
    expect(screen.getByRole('separator', { name: '调整原文与译文宽度比例' })).toBeInTheDocument()

    // Wide PDF hides the separator
    fireEvent.click(screen.getByRole('button', { name: '宽幅原文' }))
    expect(screen.queryByRole('separator', { name: '调整原文与译文宽度比例' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '恢复对照' }))
    expect(screen.getByRole('separator', { name: '调整原文与译文宽度比例' })).toBeInTheDocument()

    // Report tab hides the separator
    fireEvent.click(screen.getByRole('tab', { name: '精读报告' }))
    expect(screen.queryByRole('separator', { name: '调整原文与译文宽度比例' })).not.toBeInTheDocument()

    // Non-PDF document hides the separator
    fireEvent.click(screen.getByRole('tab', { name: '原文' }))
    expect(screen.getByRole('separator', { name: '调整原文与译文宽度比例' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('选择论文'), { target: { value: 'paper-0' } })
    expect(screen.queryByRole('separator', { name: '调整原文与译文宽度比例' })).not.toBeInTheDocument()
  })

  it('chip shows a per-kind ordinal while sending the raw block index', async () => {
    const layoutDigest = 'f'.repeat(64)
    mocks.translateReaderPage.mockResolvedValueOnce({
      page: 2,
      total_pages: 4,
      source_sha256: 'b'.repeat(64),
      layout_digest: layoutDigest,
      cached: false,
      blocks: [
        {
          index: 0,
          kind: 'heading',
          column: 'full',
          box: [0.08, 0.06, 0.9, 0.1],
          text: '2. Method',
          translated: '2. 方法',
          verbatim: false,
        },
        {
          index: 1,
          kind: 'prose',
          column: 'left',
          box: [0.08, 0.12, 0.48, 0.2],
          text: 'First paragraph.',
          translated: '第一段正文。',
          verbatim: false,
        },
        {
          index: 2,
          kind: 'formula',
          column: 'left',
          box: [0.08, 0.22, 0.48, 0.28],
          text: 'y = Ax',
          translated: '',
          verbatim: true,
        },
        {
          index: 3,
          kind: 'prose',
          column: 'left',
          box: [0.08, 0.3, 0.48, 0.38],
          text: 'Second paragraph.',
          translated: '第二段正文。',
          verbatim: false,
        },
        {
          index: 4,
          kind: 'table',
          column: 'full',
          box: [0.08, 0.4, 0.92, 0.52],
          text: 'Table data',
          translated: '',
          verbatim: true,
        },
        {
          index: 5,
          kind: 'prose',
          column: 'right',
          box: [0.52, 0.54, 0.92, 0.64],
          text: 'Third paragraph with target sentence.',
          translated: '第三段正文包含目标句观察时间。',
          verbatim: false,
        },
      ],
    })

    renderPage()
    await screen.findByTestId('pdf')
    fireEvent.click(screen.getByRole('button', { name: /翻译第 2 页/ }))
    const thirdProseText = await screen.findByText('第三段正文包含目标句观察时间。')

    // Select an exact phrase inside the 3rd prose block (raw block index 5)
    const range = document.createRange()
    const node = thirdProseText.firstChild!
    range.setStart(node, 10)
    range.setEnd(node, 14) // '观察时间'
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    act(() => {
      document.dispatchEvent(new Event('selectionchange'))
    })

    const thirdProseBlock = screen.getByRole('article', { name: /第三段正文/ })
    fireEvent.click(within(thirdProseBlock).getByRole('button', { name: '问选句' }))

    // Chip displays per-kind prose ordinal 3 and exact quoted sentence
    expect(screen.getByText('引用：第 2 页 · 正文第 3 段')).toBeInTheDocument()
    expect(screen.getByText('「观察时间」')).toBeInTheDocument()

    const input = screen.getByLabelText('向这篇论文提问')
    fireEvent.change(input, { target: { value: '这里如何定义？' } })
    fireEvent.click(within(input.closest('form')!).getByRole('button', { name: '提问' }))

    await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalledTimes(1))
    expect(mocks.askQuestion.mock.calls[0][3].readerContext).toEqual({
      document_id: `att-${ATT}`,
      source_sha256: 'b'.repeat(64),
      page: 2,
      paragraph_index: 5,
      layout_sha256: layoutDigest,
      selected_translation: '观察时间',
    })
    sel.removeAllRanges()
  })

  it('reader role still gets offline word lookup without model explain', async () => {
    renderPage('reader')
    const pdf = await screen.findByTestId('pdf')
    expect(pdf).toHaveAttribute('data-word-lookup', 'true')
    expect(pdf).toHaveAttribute('data-model-explain', 'false')
    expect(screen.queryByRole('separator', { name: '调整原文与译文宽度比例' })).not.toBeInTheDocument()
  })
})

describe('documentForEvidence', () => {
  it('maps attachment chunks and paper links to their documents', () => {
    expect(
      documentForEvidence(`https://workspace.invalid/attachments/${ATT}?chunk=1`, documents)?.id,
    ).toBe(`att-${ATT}`)
    expect(documentForEvidence('https://doi.org/10.1/x#p2', documents)?.id).toBe('paper-0')
    expect(documentForEvidence('https://elsewhere.org', documents)).toBeUndefined()
  })

  it('shows the frozen full text for documents without a PDF', async () => {
    mocks.getReaderPassages.mockResolvedValueOnce({
      document_id: 'paper-0',
      title: '论文',
      passages: [{ locator: '片段 1', section_title: '方法', content: '前向模型 y = Phi x。' }],
      truncated: false,
    })
    renderPage()
    await screen.findByTestId('pdf')
    fireEvent.change(screen.getByLabelText('选择论文'), { target: { value: 'paper-0' } })
    expect(await screen.findByText('前向模型 y = Phi x。')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '方法' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /在原网站打开/ })).toBeInTheDocument()
  })
})
