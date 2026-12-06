import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import type { PdfPageLocation } from '../components/PdfViewer'
import { clearAll, hasTranslation, putTranslation, translationKey } from '../lib/readerTranslationCache'
import type { ReaderPageTranslation } from '../types'
import { useWholePaperTranslation } from './useWholePaperTranslation'

const SHA = 'a'.repeat(64)

function pageReply(page: number, total = 4): ReaderPageTranslation {
  return {
    page,
    total_pages: total,
    source_sha256: SHA,
    layout_digest: 'c'.repeat(64),
    cached: false,
    blocks: [
      {
        index: 0,
        kind: 'prose',
        column: 'full',
        box: [0.1, 0.1, 0.9, 0.2],
        text: `Page ${page} source.`,
        translated: `第 ${page} 页的译文。`,
        verbatim: false,
      },
    ],
  }
}

interface DeferredCall {
  page: number
  signal: AbortSignal
  resolve: () => void
  reject: (error: unknown) => void
}

function makeDeferredRequester(total = 4) {
  const calls: DeferredCall[] = []
  const request = vi.fn((page: number, signal: AbortSignal) => {
    return new Promise<ReaderPageTranslation>((resolve, reject) => {
      calls.push({
        page,
        signal,
        resolve: () => resolve(pageReply(page, total)),
        reject,
      })
    })
  })
  return { calls, request, pages: () => calls.map((c) => c.page) }
}

function makeApiError(status: number, code: string, message: string, retryAfterSeconds?: number) {
  const err = new ApiError(status, message)
  err.code = code
  if (retryAfterSeconds !== undefined) err.retryAfterSeconds = retryAfterSeconds
  return err
}

beforeEach(() => {
  vi.clearAllMocks()
  clearAll()
})

describe('useWholePaperTranslation', () => {
  it('runs one page at a time from the current page, skips cached pages and shows each page when ready', async () => {
    const { calls, request, pages } = makeDeferredRequester(4)
    // Pre-cache page 2 before starting whole-paper translation from page 2
    putTranslation(translationKey('run', 'doc', SHA, 2), pageReply(2, 4))

    const { result, rerender } = renderHook(
      ({ loc }: { loc: PdfPageLocation }) =>
        useWholePaperTranslation({
          runId: 'run',
          documentId: 'doc',
          location: loc,
          enabled: true,
          request,
        }),
      { initialProps: { loc: { page: 2, total: 4, sourceSha256: SHA } } },
    )

    act(() => result.current.start())
    expect(pages()).toEqual([3])
    expect(result.current.progressText).toContain('已完成 1/4 页')
    expect(result.current.progressText).toContain('正在翻译第 3 页')

    await act(async () => calls[0].resolve())
    expect(pages()).toEqual([3, 4])
    expect(hasTranslation(translationKey('run', 'doc', SHA, 3))).toBe(true)

    rerender({ loc: { page: 3, total: 4, sourceSha256: SHA } })
    await act(async () => calls[1].resolve())
    expect(pages()).toEqual([3, 4, 1])

    await act(async () => calls[2].resolve())
    expect(request).toHaveBeenCalledTimes(3)
    expect(result.current.view?.phase).toBe('done')
    expect(result.current.progressText).toContain('全文翻译完成')
    expect(result.current.progressText).toContain('4/4')

    // Re-running when all pages are cached makes zero additional requests
    act(() => result.current.start())
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('translates the page the reader scrolled to next', async () => {
    const { calls, request, pages } = makeDeferredRequester(5)
    const { result, rerender } = renderHook(
      ({ loc }: { loc: PdfPageLocation }) =>
        useWholePaperTranslation({
          runId: 'run',
          documentId: 'doc',
          location: loc,
          enabled: true,
          request,
        }),
      { initialProps: { loc: { page: 1, total: 5, sourceSha256: SHA } } },
    )

    act(() => result.current.start())
    expect(pages()).toEqual([1])

    // Reader scrolls to page 4 while page 1 is in flight
    rerender({ loc: { page: 4, total: 5, sourceSha256: SHA } })
    await act(async () => calls[0].resolve())
    await act(async () => calls[1].resolve())

    expect(pages()).toEqual([1, 4, 2])
    expect(hasTranslation(translationKey('run', 'doc', SHA, 4))).toBe(true)
  })

  it('pauses by cancelling the page in flight, ignores its late reply, and continues or stops on request', async () => {
    const { calls, request, pages } = makeDeferredRequester(3)
    const { result } = renderHook(() =>
      useWholePaperTranslation({
        runId: 'run',
        documentId: 'doc',
        location: { page: 1, total: 3, sourceSha256: SHA },
        enabled: true,
        request,
      }),
    )

    act(() => result.current.start())
    await act(async () => calls[0].resolve())
    expect(pages()).toEqual([1, 2])

    act(() => result.current.pause())
    expect(calls[1].signal.aborted).toBe(true)
    expect(result.current.view?.phase).toBe('paused')
    expect(result.current.progressText).toContain('已暂停')
    expect(result.current.progressText).toContain('1/3')

    // Late resolution of aborted page 2 must NOT populate cache
    await act(async () => calls[1].resolve())
    expect(hasTranslation(translationKey('run', 'doc', SHA, 2))).toBe(false)
    expect(request).toHaveBeenCalledTimes(2)

    act(() => result.current.resume())
    expect(pages()).toEqual([1, 2, 2])

    act(() => result.current.stop())
    expect(calls[2].signal.aborted).toBe(true)
    expect(result.current.view).toBeNull()
    expect(result.current.running).toBe(false)
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('marks pages without a text layer or over capacity as skipped, stops on other errors, and can continue from there', async () => {
    const { calls, request, pages } = makeDeferredRequester(4)
    const onPageError = vi.fn()
    const { result } = renderHook(() =>
      useWholePaperTranslation({
        runId: 'run',
        documentId: 'doc',
        location: { page: 1, total: 4, sourceSha256: SHA },
        enabled: true,
        request,
        onPageError,
      }),
    )

    act(() => result.current.start())
    await act(async () =>
      calls[0].reject(
        makeApiError(422, 'translation_no_text', '这页没有足够的可识别文字，当前不支持扫描页 OCR。'),
      ),
    )
    expect(pages()).toEqual([1, 2])
    expect(onPageError).toHaveBeenCalledWith(1, expect.any(ApiError), expect.stringContaining('扫描页'))

    await act(async () =>
      calls[1].reject(
        makeApiError(422, 'reader_translation_capacity', '本页文本超过单次模型上下文上限。'),
      ),
    )
    expect(pages()).toEqual([1, 2, 3])

    await act(async () =>
      calls[2].reject(
        makeApiError(502, 'translation_model_error', '本次模型调用未完成，未自动重试。'),
      ),
    )
    expect(pages()).toEqual([1, 2, 3])
    expect(result.current.view?.phase).toBe('failed')
    expect(result.current.progressText).toContain('第 3 页没有译完')
    expect(result.current.progressText).toContain('本次模型调用未完成')
    expect(result.current.progressText).toContain('已跳过第 1、2 页')
    expect(hasTranslation(translationKey('run', 'doc', SHA, 1))).toBe(false)

    act(() => result.current.resume())
    expect(pages()).toEqual([1, 2, 3, 3])
    await act(async () => calls[3].resolve())
    await act(async () => calls[4].resolve())
    expect(pages()).toEqual([1, 2, 3, 3, 4])
    expect(result.current.view?.phase).toBe('done')
    expect(result.current.progressText).toContain('全文翻译完成')
    expect(result.current.progressText).toContain('2/4')
  })

  it('waits after a rate limit (preferring retryAfterSeconds, falling back to 15s) and then retries the same page', async () => {
    vi.useFakeTimers()
    try {
      const { calls, request, pages } = makeDeferredRequester(2)
      const { result } = renderHook(() =>
        useWholePaperTranslation({
          runId: 'run',
          documentId: 'doc',
          location: { page: 1, total: 2, sourceSha256: SHA },
          enabled: true,
          request,
        }),
      )

      act(() => result.current.start())
      // First 429 without retryAfterSeconds -> fallback 15s
      await act(async () =>
        calls[0].reject(makeApiError(429, 'translation_busy', '模型当前繁忙，请稍后再试。')),
      )
      expect(result.current.view?.phase).toBe('waiting')
      expect(result.current.progressText).toContain('限流')
      expect(result.current.progressText).toContain('15 秒')

      await act(async () => {
        await vi.advanceTimersByTimeAsync(14_999)
      })
      expect(request).toHaveBeenCalledTimes(1)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(pages()).toEqual([1, 1])

      // Second 429 WITH retryAfterSeconds=7 -> uses 7s instead of 30s fallback
      await act(async () =>
        calls[1].reject(makeApiError(429, 'translation_busy', '模型当前繁忙，请稍后再试。', 7)),
      )
      expect(result.current.progressText).toContain('7 秒')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000)
      })
      expect(pages()).toEqual([1, 1, 1])

      await act(async () => calls[2].resolve())
      await act(async () => calls[3].resolve())
      expect(result.current.view?.phase).toBe('done')
      expect(result.current.progressText).toContain('2/2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops when the document changes, the reader leaves the PDF, credentials clear or the hook unmounts', async () => {
    const { calls, request } = makeDeferredRequester(3)
    const { result, rerender, unmount } = renderHook(
      ({ docId, active = true }: { docId: string; active?: boolean }) =>
        useWholePaperTranslation({
          runId: 'run',
          documentId: docId,
          location: { page: 1, total: 3, sourceSha256: SHA },
          enabled: true,
          active,
          request,
        }),
      { initialProps: { docId: 'doc', active: true } },
    )

    // 1. Document changes -> aborts and clears batch
    act(() => result.current.start())
    rerender({ docId: 'other', active: true })
    expect(calls[0].signal.aborted).toBe(true)
    await act(async () => calls[0].resolve())
    expect(request).toHaveBeenCalledTimes(1)
    expect(result.current.view).toBeNull()

    // 2. Active becomes false -> aborts and pauses batch
    act(() => result.current.start())
    rerender({ docId: 'other', active: false })
    expect(calls[1].signal.aborted).toBe(true)
    rerender({ docId: 'other', active: true })
    expect(result.current.view?.phase).toBe('paused')
    expect(request).toHaveBeenCalledTimes(2)

    // 3. Credentials cleared -> aborts and clears batch
    act(() => result.current.resume())
    act(() => {
      window.dispatchEvent(new Event('dr:credentials-cleared'))
    })
    expect(calls[2].signal.aborted).toBe(true)
    expect(result.current.view).toBeNull()

    // 4. Unmount -> aborts in-flight request
    act(() => result.current.start())
    unmount()
    expect(calls[3].signal.aborted).toBe(true)
    await act(async () => calls[3].resolve())
    expect(request).toHaveBeenCalledTimes(4)
  })
})
