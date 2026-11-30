import type { ReactNode } from 'react'
import { webcrypto } from 'node:crypto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELTA_FLUSH_MS, useQaStreamSession } from './useQaStreamSession'
import type { QaActivity, QaMessage } from '../types'

const mocks = vi.hoisted(() => ({
  createConversation: vi.fn(),
  cancelQaRequest: vi.fn(),
  runQaRequest: vi.fn(),
}))

vi.mock('../api/client', async () => ({
  ...(await vi.importActual('../api/client')),
  createConversation: mocks.createConversation,
  cancelQaRequest: mocks.cancelQaRequest,
}))

vi.mock('../lib/qaRequest', async () => ({
  ...(await vi.importActual('../lib/qaRequest')),
  runQaRequest: mocks.runQaRequest,
}))

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

const doneMessage: QaMessage = {
  id: 'm1',
  request_id: 'req-1',
  position: 0,
  query: '测试问题',
  answer: '完整回答',
  citations: [],
  evidence: [],
  thoughts: [],
  status: 'done',
  created_at: null,
}

describe('useQaStreamSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('freezes a reader selection before awaiting new-conversation creation', async () => {
    vi.useRealTimers()
    vi.stubGlobal('crypto', webcrypto)
    let create!: () => void
    mocks.createConversation.mockImplementation(() => new Promise(resolve => { create = () => resolve({ id: 'c' }) }))
    mocks.runQaRequest.mockResolvedValue(doneMessage)
    const context = { document_id: 'paper-0', source_sha256: 'a'.repeat(64), page: 2,
      paragraph_index: 0, selected_translation: '一段中的一句。' }
    const original = { ...context }
    const { result, rerender } = renderHook(({ project }) => useQaStreamSession({
      runId: 'run', draftKey: 'new:run', resolveScope: () => ({ sources: ['library'], projectId: project }),
    }), { wrapper: createWrapper(), initialProps: { project: 'first-project' } })
    await act(async () => result.current.ask.mutate({ text: '解释这句', readerContext: context }))
    expect(result.current.activeReaderContext).toEqual(original)
    context.page++
    context.selected_translation = '另一个选区。'
    rerender({ project: 'later-project' })
    await act(async () => create())
    await waitFor(() => expect(mocks.runQaRequest).toHaveBeenCalledTimes(1))
    expect(mocks.runQaRequest.mock.calls[0][2]).toEqual({ sources: ['library'], projectId: 'first-project', readerContext: original })
    await waitFor(() => expect(result.current.activeReaderContext).toBeNull())
  })

  it.each(['resume', 'recover', 'revise'] as const)('uses the durable message page on %s, not the currently displayed page', async kind => {
    vi.useRealTimers()
    vi.stubGlobal('crypto', webcrypto)
    const origin = { document_id: 'paper-0', source_sha256: 'a'.repeat(64), page: 1,
      paragraph_index: 1, selected_translation: '原问题的选句。' }
    const message = { ...doneMessage, request_payload: { reader_context: origin } }
    mocks.runQaRequest.mockResolvedValue(doneMessage)
    const { result } = renderHook(() => useQaStreamSession({
      runId: 'run', conversationId: 'c', draftKey: 'c', resolveScope: () => ({ sources: [] }),
    }), { wrapper: createWrapper() })
    const ref = kind === 'resume' ? result.current.resumeRef : kind === 'recover' ? result.current.recoveryRef : result.current.revisionRef
    ref.current = message
    await act(async () => { await result.current.ask.mutateAsync({ text: '同一个问题', readerContext: { ...origin, page: 4 } }) })
    expect(mocks.runQaRequest.mock.calls[0][2].readerContext).toEqual(origin)
    if (kind === 'resume') expect(mocks.runQaRequest.mock.calls[0][3]).toBe(message.request_id)
    if (kind === 'recover') expect(mocks.runQaRequest.mock.calls[0][2].resumeMessageId).toBe(message.id)
    if (kind === 'revise') expect(mocks.runQaRequest.mock.calls[0][2].revisionMessageId).toBe(message.id)
  })

  it('flushes the leading delta immediately and coalesces subsequent deltas on a 50ms interval', async () => {
    let onDelta!: (delta: string) => void
    let finishRequest!: (msg: QaMessage) => void

    mocks.runQaRequest.mockImplementation(
      (
        _target: string,
        _text: string,
        _scope: unknown,
        _requestId: string,
        handleDelta: (delta: string) => void,
      ) => {
        onDelta = handleDelta
        return new Promise<QaMessage>((resolve) => {
          finishRequest = resolve
        })
      },
    )

    const { result } = renderHook(
      () =>
        useQaStreamSession({
          conversationId: 'c1',
          draftKey: 'conversation:c1',
          resolveScope: () => ({ sources: [], answerMode: 'direct' }),
        }),
      { wrapper: createWrapper() },
    )

    await act(async () => {
      result.current.ask.mutate('测试问题')
    })

    expect(mocks.runQaRequest).toHaveBeenCalledTimes(1)

    // Leading edge flushes immediately
    act(() => {
      onDelta('首段')
    })
    expect(result.current.streamingAnswer).toBe('首段')

    // Subsequent deltas within the 50ms window are buffered
    act(() => {
      onDelta('A')
      onDelta('B')
      onDelta('C')
    })
    expect(result.current.streamingAnswer).toBe('首段')

    // Advancing 50ms flushes the coalesced chunk at once
    act(() => {
      vi.advanceTimersByTime(DELTA_FLUSH_MS)
    })
    expect(result.current.streamingAnswer).toBe('首段ABC')

    await act(async () => {
      finishRequest(doneMessage)
    })
  })

  it('clears the pending delta buffer on reset events without leaking stale chunks', async () => {
    let onDelta!: (delta: string) => void
    let onEvent!: (event: QaActivity) => void
    let finishRequest!: (msg: QaMessage) => void

    mocks.runQaRequest.mockImplementation(
      (
        _target: string,
        _text: string,
        _scope: unknown,
        _requestId: string,
        handleDelta: (delta: string) => void,
        handleEvent: (event: QaActivity) => void,
      ) => {
        onDelta = handleDelta
        onEvent = handleEvent
        return new Promise<QaMessage>((resolve) => {
          finishRequest = resolve
        })
      },
    )

    const { result } = renderHook(
      () =>
        useQaStreamSession({
          conversationId: 'c1',
          draftKey: 'conversation:c1',
          resolveScope: () => ({ sources: [], answerMode: 'verified' }),
        }),
      { wrapper: createWrapper() },
    )

    await act(async () => {
      result.current.ask.mutate('测试问题')
    })

    act(() => {
      onDelta('草稿1')
      onDelta('草稿2')
      onDelta('草稿3')
    })
    expect(result.current.streamingAnswer).toBe('草稿1')

    // Reset before the 50ms timer fires
    act(() => {
      onEvent({ type: 'reset', message: '正在修订回答…' })
    })
    expect(result.current.streamingAnswer).toBe('')

    // Advancing past the cooldown window must not flush the discarded buffer
    act(() => {
      vi.advanceTimersByTime(DELTA_FLUSH_MS * 2)
    })
    expect(result.current.streamingAnswer).toBe('')

    // Next delta after reset takes the leading edge again
    act(() => {
      onDelta('修订后正文')
    })
    expect(result.current.streamingAnswer).toBe('修订后正文')

    await act(async () => {
      finishRequest(doneMessage)
    })
  })

  it('aborts the active stream and discards buffered deltas on user cancellation', async () => {
    let onDelta!: (delta: string) => void
    let capturedSignal!: AbortSignal

    mocks.runQaRequest.mockImplementation(
      (
        _target: string,
        _text: string,
        _scope: unknown,
        _requestId: string,
        handleDelta: (delta: string) => void,
        _handleEvent: (event: QaActivity) => void,
        signal: AbortSignal,
      ) => {
        onDelta = handleDelta
        capturedSignal = signal
        return new Promise<QaMessage>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
            once: true,
          })
        })
      },
    )

    mocks.cancelQaRequest.mockResolvedValue({
      ...doneMessage,
      status: 'cancelled',
    })

    const { result } = renderHook(
      () =>
        useQaStreamSession({
          conversationId: 'c1',
          draftKey: 'conversation:c1',
          resolveScope: () => ({ sources: [], answerMode: 'direct' }),
        }),
      { wrapper: createWrapper() },
    )

    await act(async () => {
      result.current.ask.mutate('需要取消的问题')
    })

    const requestId = result.current.activeRequestId
    expect(requestId).toBeTruthy()

    act(() => {
      onDelta('前段')
      onDelta('未刷新尾部')
    })
    expect(result.current.streamingAnswer).toBe('前段')

    await act(async () => {
      await result.current.stop.mutateAsync({
        conversationId: 'c1',
        requestId: requestId!,
      })
    })

    expect(capturedSignal.aborted).toBe(true)
    expect(result.current.cancelledByUser.current).toBe(true)
    expect(result.current.draft).toBe('')
  })
})
