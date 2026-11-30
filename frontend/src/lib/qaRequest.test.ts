import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { RequestTimeoutError } from '../api/transport'
import { pendingQaId, reconcileQaRequests, runQaRequest } from './qaRequest'
import { ApiError } from '../api/client'
import type { QaMessage } from '../types'

const mocks = vi.hoisted(() => ({ askQuestion: vi.fn(), getQaRequest: vi.fn() }))
vi.mock('../api/client', async () => ({ ...(await vi.importActual('../api/client')), ...mocks }))
const message: QaMessage = {
  id: 'm1',
  request_id: 'request-one',
  position: 0,
  query: 'same question',
  answer: 'new answer',
  citations: [],
  evidence: [],
  thoughts: [],
  status: 'done',
  created_at: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
  window.dispatchEvent(new Event('dr:credentials-cleared'))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('retains an unresolved request id and creates a new one after known completion', async () => {
  const first = await pendingQaId('cid', message.query, { sources: [] })
  expect(await pendingQaId('cid', message.query, { sources: [] })).toBe(first)
  reconcileQaRequests('cid', [{ ...message, request_id: first }])
  expect(await pendingQaId('cid', message.query, { sources: [] })).not.toBe(first)
})

it('keeps revision identity separate from a new question and from another parent answer', async () => {
  const plain = await pendingQaId('cid', message.query, { sources: [] })
  const first = await pendingQaId('cid', message.query, { sources: [], revisionMessageId: 'm1' })
  expect(first).not.toBe(plain)
  expect(await pendingQaId('cid', message.query, { sources: [], revisionMessageId: 'm1' })).toBe(first)
  expect(await pendingQaId('cid', message.query, { sources: [], revisionMessageId: 'm2' })).not.toBe(
    first,
  )
})

it('looks up the durable request rather than matching an old identical question', async () => {
  mocks.askQuestion.mockRejectedValueOnce(new RequestTimeoutError())
  mocks.getQaRequest.mockResolvedValue(message)
  const result = await runQaRequest(
    'cid',
    message.query,
    { sources: [] },
    'request-one',
    vi.fn(),
    vi.fn(),
  )
  expect(result.answer).toBe('new answer')
  expect(mocks.getQaRequest).toHaveBeenCalledWith('cid', 'request-one', undefined)
  expect(mocks.askQuestion).toHaveBeenCalledTimes(1)
})

it('reattaches using the same id when the original job is still running', async () => {
  vi.useFakeTimers()
  mocks.askQuestion.mockRejectedValueOnce(new RequestTimeoutError()).mockResolvedValue(message)
  mocks.getQaRequest.mockResolvedValue({ ...message, status: 'running', answer: '' })
  const waiting = runQaRequest(
    'cid',
    message.query,
    { sources: [] },
    'request-one',
    vi.fn(),
    vi.fn(),
  )
  await vi.runAllTimersAsync()
  expect(await waiting).toEqual(message)
  expect(mocks.askQuestion.mock.calls.map((call) => call[3].requestId)).toEqual([
    'request-one',
    'request-one',
  ])
})

it('does not automatically retry a terminal model failure', async () => {
  const failure = new ApiError(502, 'model failed')
  failure.qaTerminal = true
  mocks.askQuestion.mockRejectedValueOnce(failure)
  await expect(
    runQaRequest('cid', 'question', { sources: [] }, 'request-one', vi.fn(), vi.fn()),
  ).rejects.toBe(failure)
  expect(mocks.askQuestion).toHaveBeenCalledTimes(1)
  expect(mocks.getQaRequest).not.toHaveBeenCalled()
})

it('treats durable cancellation as terminal after a disconnected stream', async () => {
  const cancelled = { ...message, status: 'cancelled' as const }
  mocks.askQuestion.mockRejectedValueOnce(new RequestTimeoutError())
  mocks.getQaRequest.mockResolvedValue(cancelled)
  expect(
    await runQaRequest('cid', 'question', { sources: [] }, 'request-one', vi.fn(), vi.fn()),
  ).toEqual(cancelled)
  expect(mocks.askQuestion).toHaveBeenCalledTimes(1)
})

it('does not automatically retry an invalid saved recovery scope', async () => {
  const failure = new ApiError(409, 'qa_recovery_unavailable')
  mocks.askQuestion.mockRejectedValueOnce(failure)
  await expect(
    runQaRequest(
      'cid',
      'question',
      { sources: ['web'], resumeMessageId: 'stopped-message' },
      'new-request',
      vi.fn(),
      vi.fn(),
    ),
  ).rejects.toBe(failure)
  expect(mocks.askQuestion).toHaveBeenCalledTimes(1)
  expect(mocks.getQaRequest).not.toHaveBeenCalled()
})

it('does not discard another pending request when an older one finishes', async () => {
  await pendingQaId('cid', 'first', { sources: [] }, 'first-request')
  await pendingQaId('cid', 'second', { sources: [] }, 'second-request')
  mocks.askQuestion.mockResolvedValue(message)
  await runQaRequest('cid', 'first', { sources: [] }, 'first-request', vi.fn(), vi.fn())
  expect(await pendingQaId('cid', 'second', { sources: [] })).toBe('second-request')
})

it('retains the request and stops recovery when the connection is aborted during lookup', async () => {
  const controller = new AbortController()
  await pendingQaId('cid', 'question', { sources: [] }, 'request-one')
  mocks.askQuestion.mockRejectedValueOnce(new RequestTimeoutError())
  mocks.getQaRequest.mockImplementationOnce(() => {
    controller.abort()
    return Promise.reject(controller.signal.reason)
  })
  await expect(
    runQaRequest(
      'cid',
      'question',
      { sources: [] },
      'request-one',
      vi.fn(),
      vi.fn(),
      controller.signal,
    ),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(mocks.askQuestion).toHaveBeenCalledTimes(1)
  expect(await pendingQaId('cid', 'question', { sources: [] })).toBe('request-one')
})

it('binds unresolved reader questions to the version, page, paragraph, and selected words', async () => {
  vi.stubGlobal('crypto', webcrypto)
  const context = { document_id: 'paper-0', source_sha256: '1'.repeat(64), page: 2,
    paragraph_index: 1, selected_translation: '只在选区显示的文本' }
  for (const changed of [{ document_id: 'paper-1' }, { source_sha256: 'a'.repeat(64) },
    { page: 3 }, { paragraph_index: 0 }, { selected_translation: '另一句' }]) {
    const scope = { sources: [], readerContext: context }
    const first = await pendingQaId('cid', '相同问题', scope)
    expect(await pendingQaId('cid', '相同问题', scope)).toBe(first)
    expect(sessionStorage.getItem('dr_pending_qa_cid')).not.toContain(context.selected_translation)
    expect(await pendingQaId('cid', '相同问题', { ...scope, readerContext: { ...context, ...changed } })).not.toBe(first)
  }
})

it.each(['identity', 'abort'])('does not persist a late selection digest after %s changes', async reason => {
  let finish!: (data: ArrayBuffer) => void
  vi.stubGlobal('crypto', { subtle: { digest: () => new Promise<ArrayBuffer>(resolve => { finish = resolve }) } })
  const controller = new AbortController()
  const context = { document_id: 'paper-0', source_sha256: 'a'.repeat(64), page: 2, paragraph_index: 0, selected_translation: '片段' }
  const result = pendingQaId('late', 'question', { sources: [], readerContext: context }, 'request-one', controller.signal)
  if (reason === 'identity') window.dispatchEvent(new Event('dr:credentials-cleared'))
  else controller.abort()
  finish(new ArrayBuffer(32))
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(sessionStorage.getItem('dr_pending_qa_late')).toBeNull()
})
