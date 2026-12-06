import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import QaPage from './QaPage'
import { preloadQaAnswerBody } from '../components/qaAnswerBodyLoader'

// 懒加载的面板 / 正文渲染器先就绪，断言与生产环境预取后的同步渲染一致
beforeAll(async () => {
  await preloadQaAnswerBody()
})
import { RequestTimeoutError } from '../api/transport'
import type { QaConversation } from '../types'

const mocks = vi.hoisted(() => ({
  listConversations: vi.fn(),
  getConversation: vi.fn(),
  getReader: vi.fn(),
  createConversation: vi.fn(),
  askQuestion: vi.fn(),
  getQaRequest: vi.fn(),
  cancelQaRequest: vi.fn(),
  deleteConversation: vi.fn(),
  listProjects: vi.fn(),
}))
vi.mock('../api/client', async () => ({ ...(await vi.importActual('../api/client')), ...mocks }))

const conversation: QaConversation = {
  id: 'c1',
  title: '误差文献',
  created_at: null,
  updated_at: null,
  message_count: 1,
  messages: [
    {
      id: 'm1',
      request_id: null,
      position: 0,
      query: 'CASSI 是什么？',
      answer: 'CASSI 是编码孔径快照光谱成像 [1]。',
      citations: ['https://a.com'],
      evidence: [
        {
          statement: 's',
          source_url: 'https://a.com',
          evidence_quote: 'q',
          source_reference: 'Wagadarikar 2008',
        },
      ],
      thoughts: [{ tool: 'search_and_verify', input: 'q', observation: '保留 1 条已核验证据' }],
      status: 'done',
      created_at: null,
    },
  ],
}

function PageRoutes() {
  const location = useLocation()
  return (
    <Routes key={location.pathname}>
      <Route path="/qa/:id?" element={<QaPage />} />
    </Routes>
  )
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <PageRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('QaPage', () => {
  it.each(['pending', 'running', 'done', 'fallback'] as const)(
    'hides a parent recovery action when its child is %s',
    async (status) => {
      const parent = {
        ...conversation.messages[0],
        request_id: 'stopped-parent',
        status: 'cancelled' as const,
        recovery: { available: true, stage: 'evidence' as const },
      }
      const child = {
        ...conversation.messages[0],
        id: 'child',
        position: 1,
        request_id: 'continued-child',
        status,
        request_payload: { resume_message_id: parent.id },
      }
      mocks.getConversation.mockResolvedValue({ ...conversation, messages: [parent, child] })
      renderAt('/qa/c1')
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
        ...conversation.messages[0],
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
      mocks.getConversation.mockResolvedValue({ ...conversation, messages: [parent, child] })
      renderAt('/qa/c1')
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

  it('stops one durable request, keeps its history, then explicitly resumes the original scope with a new id', async () => {
    const pending = {
      ...conversation.messages[0],
      request_id: 'original-request',
      status: 'running' as const,
      answer: '',
      request_payload: {
        query: '原始问题',
        sources: ['web' as const],
        project_id: 'original-project',
      },
    }
    const stopped = {
      ...pending,
      status: 'cancelled' as const,
      recovery: { available: true, stage: 'draft' as const },
    }
    mocks.getConversation.mockResolvedValue({ ...conversation, messages: [pending] })
    mocks.askQuestion.mockImplementationOnce(
      (_cid, _text, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
    )
    mocks.cancelQaRequest.mockImplementationOnce(async () => {
      mocks.getConversation.mockResolvedValue({ ...conversation, messages: [stopped] })
      return stopped
    })
    renderAt('/qa/c1')
    await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: '停止本轮' }))
    expect(await screen.findByText('本轮已停止，历史与已保存阶段仍保留。')).toBeInTheDocument()
    expect(mocks.cancelQaRequest).toHaveBeenCalledWith('c1', 'original-request')
    expect(mocks.askQuestion).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    mocks.askQuestion.mockResolvedValueOnce({ ...conversation.messages[0], id: 'resumed' })
    fireEvent.click(screen.getByRole('button', { name: '继续未完成的回答' }))
    await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalledTimes(2))
    expect(mocks.askQuestion.mock.calls[1][1]).toBe('原始问题')
    expect(mocks.askQuestion.mock.calls[1][3]).toMatchObject({
      sources: ['web'],
      projectId: 'original-project',
      resumeMessageId: pending.id,
    })
    expect(mocks.askQuestion.mock.calls[1][3].requestId).not.toBe('original-request')
  })

  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    window.dispatchEvent(new Event('dr:credentials-cleared'))
    mocks.listConversations.mockResolvedValue([{ ...conversation, messages: [] }])
    mocks.getConversation.mockResolvedValue(conversation)
    mocks.getQaRequest.mockResolvedValue(conversation.messages[0])
    mocks.listProjects.mockResolvedValue([])
    mocks.getReader.mockResolvedValue({
      run_id: 'run-1',
      status: 'done',
      documents: [],
      has_report: true,
      can_ask: true,
      qa_scope: 'research',
      source_count: 2,
      query: '原研究问题',
    })
  })

  it('renders answers with citations and the verification trail', async () => {
    renderAt('/qa/c1')
    expect(await screen.findByText('CASSI 是什么？')).toBeInTheDocument()
    const answer = screen.getByRole('article', { name: '第 1 轮问答' })
    expect(
      within(answer).getByRole('link', { name: '查看引用 1：Wagadarikar 2008' }),
    ).toHaveAttribute('href', 'https://a.com/')
    // 右侧面板把本会话引用汇总一次（去重）
    const panel = screen.getByRole('complementary', { name: '问答说明与引用' })
    expect(within(panel).getAllByRole('link', { name: 'Wagadarikar 2008' })).toHaveLength(1)
    expect(screen.getByText('保留 1 条已核验证据')).toBeInTheDocument()
  })

  it('creates a conversation on the first question', async () => {
    mocks.createConversation.mockResolvedValue({ ...conversation, id: 'c2', messages: [] })
    mocks.askQuestion.mockResolvedValue(conversation.messages[0])
    renderAt('/qa')
    fireEvent.change(screen.getByLabelText('输入问题'), { target: { value: '新问题' } })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    await waitFor(() =>
      expect(mocks.askQuestion).toHaveBeenCalledWith(
        'c2',
        '新问题',
        expect.any(AbortSignal),
        { sources: [], answerMode: 'direct', projectId: undefined, requestId: expect.any(String) },
        expect.any(Function),
        expect.any(Function),
      ),
    )
    expect(mocks.createConversation).toHaveBeenCalledWith('新问题')
  })

  it('binds a task follow-up to its run while keeping additional search opt-in', async () => {
    mocks.createConversation.mockResolvedValue({
      ...conversation,
      id: 'c2',
      run_id: 'run-1',
      messages: [],
    })
    mocks.getConversation.mockResolvedValue({ ...conversation, id: 'c2', run_id: 'run-1' })
    mocks.askQuestion.mockResolvedValue(conversation.messages[0])
    renderAt('/qa?run=run-1')
    expect(await screen.findByText('任务材料')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('输入问题')).toBeEnabled())
    fireEvent.change(screen.getByLabelText('输入问题'), { target: { value: '关键结论是什么？' } })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    await waitFor(() =>
      expect(mocks.createConversation).toHaveBeenCalledWith('关键结论是什么？', 'run-1'),
    )
    expect(mocks.askQuestion).toHaveBeenCalledWith(
      'c2',
      '关键结论是什么？',
      expect.any(AbortSignal),
      { sources: [], answerMode: 'direct', projectId: undefined, requestId: expect.any(String) },
      expect.any(Function),
      expect.any(Function),
    )
    expect(mocks.listConversations).toHaveBeenCalledWith(
      expect.any(AbortSignal), 'run-1', { limit: 30, before: undefined },
    )
  })

  it('uses the stored conversation scope instead of a conflicting run query parameter', async () => {
    mocks.getConversation.mockResolvedValue({ ...conversation, run_id: 'owned-run' })
    renderAt('/qa/c1?run=foreign-run')
    await waitFor(() =>
      expect(mocks.getReader).toHaveBeenCalledWith('owned-run', expect.any(AbortSignal)),
    )
    expect(mocks.getReader).not.toHaveBeenCalledWith('foreign-run', expect.anything())
  })

  it('blocks task questions when frozen sources are unavailable', async () => {
    mocks.getReader.mockResolvedValue({
      run_id: 'run-1',
      status: 'done',
      documents: [],
      can_ask: false,
    })
    renderAt('/qa?run=run-1')
    expect(
      await screen.findByText('这次任务暂无可回查的原文材料，暂时不能提问。'),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('输入问题')).toBeDisabled()
    expect(mocks.createConversation).not.toHaveBeenCalled()
  })

  it('offers a retry when task material cannot be read and unlocks the input after it succeeds', async () => {
    mocks.getReader.mockRejectedValueOnce(new Error('网关超时'))
    renderAt('/qa?run=run-1')
    const notice = await screen.findByText(/无法读取任务材料/)
    expect(notice).toHaveTextContent('网关超时')
    expect(screen.getByLabelText('输入问题')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '重试读取任务材料' }))
    await waitFor(() => expect(screen.getByLabelText('输入问题')).toBeEnabled())
    expect(mocks.getReader).toHaveBeenCalledTimes(2)
  })

  it('shows a project list failure with retry instead of claiming there are no projects', async () => {
    mocks.listProjects
      .mockRejectedValueOnce(new Error('服务暂不可用'))
      .mockResolvedValue([{ id: 'p1', name: '光谱项目', source_count: 1, corpus_count: 1 }])
    renderAt('/qa')
    fireEvent.click(screen.getByRole('checkbox', { name: /资料库/ }))
    expect(await screen.findByText(/资料库项目列表加载失败/)).toBeInTheDocument()
    expect(screen.queryByText('还没有资料库项目')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试加载项目' }))
    expect(await screen.findByRole('option', { name: '光谱项目' })).toBeInTheDocument()
  })

  it('continues a failed answer with the original message id and no additional search', async () => {
    const parent = {
      ...conversation.messages[0],
      status: 'fallback' as const,
      revision: { available: true },
    }
    mocks.getConversation.mockResolvedValue({ ...conversation, messages: [parent] })
    mocks.askQuestion.mockResolvedValue({ ...parent, id: 'm2', status: 'done' })
    renderAt('/qa/c1')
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

  it('reattaches a pending revision to the same parent and request after refresh', async () => {
    const pending = {
      ...conversation.messages[0],
      id: 'm2',
      status: 'pending' as const,
      answer: '',
      request_id: 'resume-revision-one',
      request_payload: {
        query: conversation.messages[0].query,
        sources: [],
        revision_message_id: 'm1',
      },
    }
    mocks.getConversation.mockResolvedValue({ ...conversation, messages: [pending] })
    mocks.askQuestion.mockResolvedValue({ ...pending, status: 'done', answer: '已修订' })
    renderAt('/qa/c1')
    await waitFor(() =>
      expect(mocks.askQuestion).toHaveBeenCalledWith(
        'c1',
        pending.query,
        expect.any(AbortSignal),
        {
          sources: [],
          projectId: undefined,
          revisionMessageId: 'm1',
          answerMode: 'verified',
          requestId: 'resume-revision-one',
        },
        expect.any(Function),
        expect.any(Function),
      ),
    )
    expect(mocks.createConversation).not.toHaveBeenCalled()
  })

  it('does not start model work when a conversation is created after leaving the page', async () => {
    let finish!: (value: QaConversation) => void
    mocks.createConversation.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const page = renderAt('/qa')
    fireEvent.change(screen.getByLabelText('输入问题'), { target: { value: '离开前的问题' } })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    await waitFor(() => expect(mocks.createConversation).toHaveBeenCalledTimes(1))
    page.unmount()
    await act(async () => {
      finish({ ...conversation, id: 'late-created', messages: [] })
    })
    expect(mocks.askQuestion).not.toHaveBeenCalled()
  })

  it('shows errors without losing the page', async () => {
    mocks.askQuestion.mockRejectedValue(new Error('服务不可用'))
    renderAt('/qa/c1')
    await screen.findByText('CASSI 是什么？')
    fireEvent.change(screen.getByLabelText('输入问题'), { target: { value: '追问' } })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('服务不可用')
    expect(screen.getByLabelText('输入问题')).toHaveValue('追问')
  })

  it('shows streamed text before completion and replaces it with the validated answer', async () => {
    const final = { ...conversation.messages[0], query: '演示问题', answer: '核验后的正式结论' }
    mocks.createConversation.mockResolvedValue({ ...conversation, id: 'c2', messages: [] })
    mocks.getConversation.mockResolvedValue({ ...conversation, id: 'c2', messages: [final] })
    let finish!: (message: typeof final) => void
    mocks.askQuestion.mockImplementationOnce((_id, _query, _signal, _scope, onDelta) => {
      onDelta('正在生成的临时结论')
      return new Promise((resolve) => {
        finish = resolve
      })
    })
    renderAt('/qa')
    fireEvent.change(screen.getByLabelText('输入问题'), { target: { value: final.query } })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    expect(await screen.findByTestId('qa-streaming-answer')).toHaveTextContent('正在生成的临时结论')
    expect(screen.queryByText('核验后的正式结论')).not.toBeInTheDocument()
    finish(final)
    expect(await screen.findByText('核验后的正式结论')).toBeInTheDocument()
    expect(screen.queryByTestId('qa-streaming-answer')).not.toBeInTheDocument()
  })

  it('recovers the new answer when the same question was answered after the cache loaded', async () => {
    renderAt('/qa/c1')
    await screen.findByText('CASSI 是什么？')
    const previous = { ...conversation.messages[0], id: 'm2', position: 1, answer: '上一轮回答' }
    const durable = {
      ...conversation,
      message_count: 2,
      messages: [...conversation.messages, previous],
    }
    const latest = { ...previous, id: 'm3', position: 2, answer: '这次回答已恢复' }
    mocks.getConversation.mockResolvedValue({
      ...durable,
      message_count: 3,
      messages: [...durable.messages, latest],
    })
    mocks.getQaRequest.mockResolvedValue(latest)
    mocks.askQuestion.mockRejectedValueOnce(new RequestTimeoutError())
    fireEvent.change(screen.getByLabelText('输入问题'), { target: { value: previous.query } })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    expect(await screen.findByText('这次回答已恢复', {}, { timeout: 3500 })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('正在生成回答…')).not.toBeInTheDocument())
    expect(mocks.askQuestion).toHaveBeenCalledTimes(1)
    expect(mocks.createConversation).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps the first question visible while waiting and retries in the same conversation', async () => {
    mocks.createConversation.mockResolvedValue({ ...conversation, id: 'c2', messages: [] })
    let rejectAnswer!: (error: Error) => void
    mocks.askQuestion.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectAnswer = reject
        }),
    )
    renderAt('/qa')
    fireEvent.change(screen.getByLabelText('输入问题'), { target: { value: '首轮问题' } })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    await waitFor(() =>
      expect(mocks.askQuestion).toHaveBeenCalledWith(
        'c2',
        '首轮问题',
        expect.any(AbortSignal),
        { sources: [], answerMode: 'direct', projectId: undefined, requestId: expect.any(String) },
        expect.any(Function),
        expect.any(Function),
      ),
    )
    expect(screen.getByText('正在生成回答…')).toBeInTheDocument()
    expect(screen.getByText('首轮问题')).toBeInTheDocument()
    rejectAnswer(new Error('暂时失败'))
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时失败')
    expect(screen.getByLabelText('输入问题')).toHaveValue('首轮问题')
    mocks.askQuestion.mockResolvedValueOnce(conversation.messages[0])
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    await screen.findByText('CASSI 是什么？')
    expect(mocks.createConversation).toHaveBeenCalledTimes(1)
    expect(mocks.askQuestion).toHaveBeenCalledTimes(2)
  })

  it('prunes historical CoT from settled Q&A turns while keeping a 1-line colophon telemetry summary', async () => {
    mocks.getConversation.mockResolvedValue({
      ...conversation,
      messages: [
        {
          ...conversation.messages[0],
          thoughts: [
            ...conversation.messages[0].thoughts,
            {
              tool: 'model_reasoning',
              input: 'm1',
              observation: '这段历史长思考链不应在完成态渲染',
              call_id: 'c1',
            },
            {
              tool: 'model_call',
              input: 'm1',
              observation: '',
              call_id: 'c1',
              model_call: {
                call_id: 'c1',
                model: 'm1',
                status: 'succeeded',
                duration_ms: 27900,
                usage: { total_tokens: 3076 },
              },
            },
          ],
        },
      ],
    })
    renderAt('/qa/c1')
    const turn = await screen.findByRole('article', { name: '第 1 轮问答' })
    expect(turn.querySelector('.model-reasoning-panel')).toBeNull()
    expect(screen.queryByText('这段历史长思考链不应在完成态渲染')).not.toBeInTheDocument()
    expect(turn.querySelector('.qa-colophon')).toHaveTextContent('27.9s · 3,076 tok')
  })

  it('eliminates dead workspace.invalid links in session citations and highlights located library sources', async () => {
    const libUrl = 'https://workspace.invalid/sources/doc-1#chunk-2'
    mocks.getConversation.mockResolvedValue({
      ...conversation,
      run_id: 'run-1',
      messages: [
        {
          ...conversation.messages[0],
          query: '知识库中的关键实验结论是什么？',
          answer: '实验表明该方法显著降低重建误差 [1]。',
          citations: [libUrl],
          evidence: [
            {
              statement: '显著降低重建误差',
              source_url: libUrl,
              evidence_quote: 'The method reduces reconstruction RMSE by 18.4% across benchmarks.',
              source_reference: '内部技术报告.pdf（实验结果 / 第 6 页 / 片段 2）',
              origin: 'library',
            },
          ],
        },
      ],
    })
    const { container } = renderAt('/qa/c1')
    const turn = await screen.findByRole('article', { name: '第 1 轮问答' })
    expect(container.querySelector('a[href*="workspace.invalid"]')).toBeNull()

    const panel = screen.getByRole('complementary', { name: '问答说明与引用' })
    const item = panel.querySelector('#qa-session-source-0')
    expect(item).not.toBeNull()
    expect(item).toHaveTextContent('内部技术报告')
    expect(item).toHaveTextContent('资料库')
    expect(item).toHaveTextContent('第 6 页')
    expect(within(panel).getByRole('link', { name: '在资料库查看' })).toHaveAttribute(
      'href',
      '/library',
    )
    expect(item).not.toHaveClass('is-highlighted')

    const inlineCite = within(turn).getByRole('button', {
      name: /定位引用 1：内部技术报告\.pdf/,
    })
    fireEvent.click(inlineCite)
    expect(panel).toHaveClass('is-open')
    expect(item).toHaveClass('is-highlighted')
  })

  it('fills draft without auto-sending when clicking a starter and pre-selects web search for literature starters', async () => {
    mocks.createConversation.mockResolvedValue({ ...conversation, id: 'c-starter', messages: [] })
    mocks.askQuestion.mockResolvedValue(conversation.messages[0])
    renderAt('/qa')
    const starters = screen.getByLabelText('示例问题')
    const searchStarter = within(starters).getAllByRole('button')[0]
    expect(searchStarter).toHaveTextContent('文献检索')
    fireEvent.click(searchStarter)
    expect(mocks.createConversation).not.toHaveBeenCalled()
    expect(mocks.askQuestion).not.toHaveBeenCalled()
    const input = screen.getByLabelText('输入问题')
    expect(input).toHaveValue(
      '检索近三年扩散模型用于蛋白质结构生成的代表性工作与评测基准',
    )
    expect(screen.getByRole('checkbox', { name: /联网检索/ })).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    await waitFor(() =>
      expect(mocks.askQuestion).toHaveBeenCalledWith(
        'c-starter',
        expect.stringContaining('扩散模型'),
        expect.any(AbortSignal),
        expect.objectContaining({
          sources: ['web'],
          answerMode: 'direct',
        }),
        expect.any(Function),
        expect.any(Function),
      ),
    )
  })

  it('auto-checks web search when toggling verified mode without any selected reference source', async () => {
    renderAt('/qa')
    const webCheckbox = screen.getByRole('checkbox', { name: /联网检索/ })
    expect(webCheckbox).not.toBeChecked()
    const verifiedBtn = screen.getByRole('button', { name: '循证核验' })
    expect(verifiedBtn).toBeEnabled()
    fireEvent.click(verifiedBtn)
    expect(webCheckbox).toBeChecked()
    expect(verifiedBtn).toHaveAttribute('aria-pressed', 'true')
  })

  it('keeps sidebar session switching unlocked while a stream is in flight and exposes turn anchors', async () => {
    mocks.listConversations.mockResolvedValue([
      { ...conversation, id: 'c1', title: '第一卷', messages: [] },
      { ...conversation, id: 'c2', title: '第二卷', messages: [] },
    ])
    mocks.askQuestion.mockImplementationOnce(
      () => new Promise(() => undefined),
    )
    renderAt('/qa/c1')
    expect(await screen.findByText('CASSI 是什么？')).toBeInTheDocument()
    const outline = await screen.findByRole('list', { name: '本会话轮次速跳' })
    expect(outline).toHaveTextContent('Q·01')

    fireEvent.change(screen.getByLabelText('输入问题'), { target: { value: '流式中的新问题' } })
    fireEvent.click(screen.getByRole('button', { name: '提问' }))
    await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalledTimes(1))

    expect(screen.getByRole('button', { name: /新会话/ })).toBeEnabled()
    const secondConvBtn = screen.getByRole('button', { name: /^第二卷/ })
    expect(secondConvBtn).toBeEnabled()
  })

  it('closes narrow sidebar drawer on Escape with focus return and auto-closes when viewport widens', async () => {
    const listeners = new Set<(event: MediaQueryListEvent) => void>()
    const originalMatchMedia = window.matchMedia
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) =>
        ({
          matches: query.includes('760px'),
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
            listeners.add(cb)
          },
          removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
            listeners.delete(cb)
          },
          dispatchEvent: () => false,
        }) as unknown as MediaQueryList,
    })
    try {
      const { container } = renderAt('/qa')
      const toggleBtn = container.querySelector<HTMLButtonElement>('.qa-sidebar-toggle')!
      expect(toggleBtn).not.toBeNull()
      // jsdom 不评估 CSS @media (max-width: 760px)，显式呈现窄屏按钮以验证焦点回归
      toggleBtn.style.display = 'inline-flex'
      expect(toggleBtn).toHaveTextContent('会话目录')
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'false')

      toggleBtn.focus()
      fireEvent.click(toggleBtn)
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'true')

      fireEvent.keyDown(document, { key: 'Escape' })
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'false')
      expect(toggleBtn).toHaveFocus()

      // 再次打开抽屉后视口拉宽，自动关闭抽屉
      fireEvent.click(toggleBtn)
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'true')
      act(() => {
        for (const cb of listeners) cb({ matches: false } as MediaQueryListEvent)
      })
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'false')
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      })
    }
  })
})
