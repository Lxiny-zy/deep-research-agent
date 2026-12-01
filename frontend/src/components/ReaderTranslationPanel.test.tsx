import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { translateReaderPage } from '../api/client'
import ReaderTranslationPanel from './ReaderTranslationPanel'

vi.mock('../api/client', () => ({ translateReaderPage: vi.fn() }))
const translate = vi.mocked(translateReaderPage)
const sha = 'a'.repeat(64)
const location = { page: 2, total: 3, sourceSha256: sha }
const props = { runId: 'run', documentId: 'doc', active: true, location, locationError: null }
const response = { page: 2, source_sha256: sha, layout_sha256: 'c'.repeat(64), paragraphs: ['已翻译的第二页：3.5 mm。'] }
beforeEach(() => { translate.mockReset() })

function selectText(start: Node, offset: number, end: Node, endOffset: number) {
  act(() => {
    const range = document.createRange()
    range.setStart(start, offset)
    range.setEnd(end, endOffset)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
}

describe('explicit reader page translation', () => {
  it('retains an older server response without inventing a layout digest or rebilling', async () => {
    const old = { ...response }
    Reflect.deleteProperty(old, 'layout_sha256')
    translate.mockResolvedValue(old)
    const onAskSelection = vi.fn()
    render(<ReaderTranslationPanel {...props} onAskSelection={onAskSelection} />)
    fireEvent.click(screen.getByRole('button', { name: '翻译本页' }))
    fireEvent.click(await screen.findByRole('button', { name: '问 AI：第 1 段' }))
    expect(onAskSelection.mock.calls[0][0]).not.toHaveProperty('layout_sha256')
    expect(translate).toHaveBeenCalledTimes(1)
  })
  it('can pass an entire paragraph or an exact DOM selection to the composer without another model call', async () => {
    const paragraphs = ['前一段。', '首句。第二句。末句。']
    translate.mockResolvedValue({ ...response, paragraphs })
    const onAskSelection = vi.fn()
    const view = render(<ReaderTranslationPanel {...props} onAskSelection={onAskSelection} />)
    fireEvent.click(screen.getByRole('button', { name: '翻译本页' }))
    fireEvent.click(await screen.findByRole('button', { name: '问 AI：第 2 段' }))
    const context = { document_id: 'doc', source_sha256: sha, layout_sha256: response.layout_sha256, page: 2, paragraph_index: 1 }
    expect(onAskSelection).toHaveBeenLastCalledWith({ ...context, selected_translation: paragraphs[1] })
    const textNode = screen.getByText(paragraphs[1]).firstChild!
    selectText(textNode, 3, textNode, 7)
    expect(onAskSelection).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '问 AI：选中译文' }))
    expect(onAskSelection).toHaveBeenLastCalledWith({ ...context, selected_translation: '第二句。' })
    selectText(screen.getByText(paragraphs[0]).firstChild!, 0, textNode, 3)
    fireEvent.click(screen.getByRole('button', { name: '问 AI：第 1 段' }))
    expect(screen.getByRole('status')).toHaveTextContent('同一段')
    expect(onAskSelection).toHaveBeenCalledTimes(2)
    view.rerender(<ReaderTranslationPanel {...props} documentId="another" onAskSelection={onAskSelection} />)
    expect(screen.queryByRole('button', { name: /问 AI/ })).not.toBeInTheDocument()
    expect(translate).toHaveBeenCalledTimes(1)
  })

  it('does not silently truncate a long selection or attach an unrelated full paragraph', async () => {
    const paragraph = '🌳'.repeat(1001)
    translate.mockResolvedValue({ ...response, paragraphs: [paragraph] })
    const onAskSelection = vi.fn()
    render(<ReaderTranslationPanel {...props} onAskSelection={onAskSelection} />)
    fireEvent.click(screen.getByRole('button', { name: '翻译本页' }))
    const button = await screen.findByRole('button', { name: '问 AI：第 1 段' })
    fireEvent.click(button)
    expect(onAskSelection).toHaveBeenLastCalledWith({ document_id: 'doc', source_sha256: sha, layout_sha256: response.layout_sha256, page: 2, paragraph_index: 0 })
    const node = screen.getByText(paragraph).firstChild!
    selectText(node, 0, node, paragraph.length)
    fireEvent.click(button)
    expect(screen.getByRole('status')).toHaveTextContent('超过 1000 字')
    expect(onAskSelection).toHaveBeenCalledTimes(1)
    selectText(node, 0, node, 2000)
    fireEvent.click(button)
    expect(onAskSelection).toHaveBeenLastCalledWith(expect.objectContaining({ selected_translation: '🌳'.repeat(1000) }))
  })
  it('does not translate on entry or scroll; late replies belong only to the requested page', async () => {
    let resolve!: (reply: typeof response) => void
    translate.mockReturnValue(new Promise(done => { resolve = done }))
    const view = render(<ReaderTranslationPanel {...props} />)
    expect(translate).not.toHaveBeenCalled()
    const button = screen.getByRole('button', { name: '翻译本页' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(translate).toHaveBeenCalledTimes(1)
    expect(translate).toHaveBeenCalledWith('run', 'doc', { page: 2, source_sha256: sha }, expect.any(AbortSignal))
    view.rerender(<ReaderTranslationPanel {...props} location={{ ...location, page: 3 }} />)
    await act(async () => resolve(response))
    expect(screen.queryByText(response.paragraphs[0])).not.toBeInTheDocument()
    view.rerender(<ReaderTranslationPanel {...props} active={false} />)
    view.rerender(<ReaderTranslationPanel {...props} />)
    expect(screen.getByText(response.paragraphs[0])).toBeVisible()
    for (const different of [{ documentId: 'other' }, { location: { ...location, sourceSha256: 'b'.repeat(64) } }]) {
      view.rerender(<ReaderTranslationPanel {...props} {...different} />)
      expect(screen.queryByText(response.paragraphs[0])).not.toBeInTheDocument()
    }
    expect(translate).toHaveBeenCalledTimes(1)
  })

  it.each([{ page: 1 }, { source_sha256: 'b'.repeat(64) }, { layout_sha256: '' }, { paragraphs: [''] }])(
    'never displays a mismatched or incomplete result (%o)', async invalid => {
      translate.mockResolvedValue({ ...response, ...invalid })
      render(<ReaderTranslationPanel {...props} />)
      fireEvent.click(screen.getByRole('button', { name: '翻译本页' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('未显示')
      expect(screen.queryByText(response.paragraphs[0])).not.toBeInTheDocument()
      expect(translate).toHaveBeenCalledTimes(1)
    },
  )

  it('cannot send a request without a verified page, or if the viewer reports an error', () => {
    const view = render(<ReaderTranslationPanel {...props} location={null} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    view.rerender(<ReaderTranslationPanel {...props} locationError="无法校验原件" />)
    expect(screen.getByRole('alert')).toHaveTextContent('无法校验原件')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(translate).not.toHaveBeenCalled()
  })

  it('reports the server reason for scans without replaying the failed request', async () => {
    translate.mockRejectedValue(new Error('此页没有可翻译的文字层。'))
    render(<ReaderTranslationPanel {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '翻译本页' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('文字层')
    expect(screen.getByRole('button', { name: '重新翻译本页' })).toBeEnabled()
    expect(translate).toHaveBeenCalledTimes(1)
  })

  it('keeps the single-page status free of whole-paper controls until asked', () => {
    render(<ReaderTranslationPanel {...props} />)
    expect(screen.getByRole('button', { name: '翻译全文' })).toBeEnabled()
    expect(screen.queryByText(/已完成/)).not.toBeInTheDocument()
    expect(translate).not.toHaveBeenCalled()
  })

  it('drops previous-identity requests and completed private results on credentials change', async () => {
    let resolve!: (reply: typeof response) => void
    translate.mockResolvedValueOnce(response).mockReturnValueOnce(new Promise(done => { resolve = done }))
    const view = render(<ReaderTranslationPanel {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '翻译本页' }))
    expect(await screen.findByText(response.paragraphs[0])).toBeVisible()
    view.rerender(<ReaderTranslationPanel {...props} location={{ ...location, page: 3 }} />)
    fireEvent.click(screen.getByRole('button', { name: '翻译本页' }))
    act(() => { window.dispatchEvent(new Event('dr:credentials-cleared')) })
    expect(translate.mock.calls[1][3].aborted).toBe(true)
    await act(async () => resolve({ ...response, page: 3 }))
    expect(screen.queryByText(response.paragraphs[0])).not.toBeInTheDocument()
    view.rerender(<ReaderTranslationPanel {...props} />)
    expect(screen.queryByText(response.paragraphs[0])).not.toBeInTheDocument()
  })
})

type Call = { page: number; signal: AbortSignal; resolve: () => void; reject: (error: unknown) => void }
const pageReply = (page: number) => ({ page, source_sha256: sha, layout_sha256: 'c'.repeat(64), paragraphs: [`第 ${page} 页的译文。`] })
const apiError = (status: number, code: string, message: string) => Object.assign(new Error(message), { status, code })
function deferredPages() {
  const calls: Call[] = []
  translate.mockImplementation((_run, _doc, body, signal) => new Promise((done, fail) => {
    calls.push({ page: body.page, signal, resolve: () => done(pageReply(body.page)), reject: fail })
  }))
  return calls
}
const pages = (calls: Call[]) => calls.map(call => call.page)

describe('whole-paper translation', () => {
  it('runs one page at a time from the current page, skips cached pages and shows each page when ready', async () => {
    const calls = deferredPages()
    const at = { page: 2, total: 4, sourceSha256: sha }
    const view = render(<ReaderTranslationPanel {...props} location={at} />)
    fireEvent.click(screen.getByRole('button', { name: '翻译本页' }))
    await act(async () => calls[0].resolve())
    fireEvent.click(screen.getByRole('button', { name: '翻译全文' }))
    expect(pages(calls)).toEqual([2, 3])
    expect(screen.getByText(/已完成 1\/4 页/)).toHaveTextContent('正在翻译第 3 页')
    await act(async () => calls[1].resolve())
    expect(pages(calls)).toEqual([2, 3, 4])
    view.rerender(<ReaderTranslationPanel {...props} location={{ ...at, page: 3 }} />)
    expect(screen.getByText('第 3 页的译文。')).toBeVisible()
    await act(async () => calls[2].resolve())
    expect(pages(calls)).toEqual([2, 3, 4, 1])
    await act(async () => calls[3].resolve())
    expect(translate).toHaveBeenCalledTimes(4)
    expect(screen.getByText(/全文翻译完成/)).toHaveTextContent('4/4')
    fireEvent.click(screen.getByRole('button', { name: '翻译全文' }))
    expect(translate).toHaveBeenCalledTimes(4)
  })

  it('translates the page the reader scrolled to next', async () => {
    const calls = deferredPages()
    const at = { page: 1, total: 5, sourceSha256: sha }
    const view = render(<ReaderTranslationPanel {...props} location={at} />)
    fireEvent.click(screen.getByRole('button', { name: '翻译全文' }))
    view.rerender(<ReaderTranslationPanel {...props} location={{ ...at, page: 4 }} />)
    expect(screen.getByText(/本页译好后/)).toBeInTheDocument()
    await act(async () => calls[0].resolve())
    await act(async () => calls[1].resolve())
    expect(pages(calls)).toEqual([1, 4, 2])
    expect(screen.getByText('第 4 页的译文。')).toBeVisible()
  })

  it('pauses by cancelling the page in flight, ignores its late reply, and continues or stops on request', async () => {
    const calls = deferredPages()
    const at = { page: 1, total: 3, sourceSha256: sha }
    const view = render(<ReaderTranslationPanel {...props} location={at} />)
    fireEvent.click(screen.getByRole('button', { name: '翻译全文' }))
    await act(async () => calls[0].resolve())
    fireEvent.click(screen.getByRole('button', { name: '暂停' }))
    expect(calls[1].signal.aborted).toBe(true)
    expect(screen.getByText(/已暂停/)).toHaveTextContent('1/3')
    await act(async () => calls[1].resolve())
    view.rerender(<ReaderTranslationPanel {...props} location={{ ...at, page: 2 }} />)
    expect(screen.queryByText('第 2 页的译文。')).not.toBeInTheDocument()
    expect(translate).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: '继续' }))
    expect(pages(calls)).toEqual([1, 2, 2])
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    expect(calls[2].signal.aborted).toBe(true)
    expect(screen.queryByText(/已完成|已暂停/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '翻译全文' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '翻译本页' })).toBeEnabled()
    expect(translate).toHaveBeenCalledTimes(3)
  })

  it('marks pages without a text layer as skipped, stops on other errors, and can continue from there', async () => {
    const calls = deferredPages()
    const at = { page: 1, total: 3, sourceSha256: sha }
    render(<ReaderTranslationPanel {...props} location={at} />)
    fireEvent.click(screen.getByRole('button', { name: '翻译全文' }))
    await act(async () => calls[0].reject(apiError(422, 'translation_no_text', '这页没有足够的可识别文字，当前不支持扫描页 OCR。')))
    expect(pages(calls)).toEqual([1, 2])
    await act(async () => calls[1].reject(apiError(502, 'translation_model_error', '本次模型调用未完成，未自动重试。')))
    expect(pages(calls)).toEqual([1, 2])
    const status = screen.getByText(/第 2 页没有译完/)
    expect(status).toHaveTextContent('本次模型调用未完成')
    expect(status).toHaveTextContent('已跳过第 1 页')
    expect(screen.getByRole('alert')).toHaveTextContent('扫描页')
    expect(screen.queryByText('第 1 页的译文。')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '继续' }))
    expect(pages(calls)).toEqual([1, 2, 2])
    await act(async () => calls[2].resolve())
    await act(async () => calls[3].resolve())
    expect(pages(calls)).toEqual([1, 2, 2, 3])
    expect(screen.getByText(/全文翻译完成/)).toHaveTextContent('2/3')
  })

  it('waits after a rate limit and then retries the same page', async () => {
    vi.useFakeTimers()
    try {
      const calls = deferredPages()
      render(<ReaderTranslationPanel {...props} location={{ page: 1, total: 2, sourceSha256: sha }} />)
      fireEvent.click(screen.getByRole('button', { name: '翻译全文' }))
      await act(async () => calls[0].reject(apiError(429, 'translation_busy', '模型当前繁忙，请稍后再试。')))
      expect(screen.getByText(/限流/)).toHaveTextContent('15 秒')
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      await act(async () => { await vi.advanceTimersByTimeAsync(14_999) })
      expect(translate).toHaveBeenCalledTimes(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(pages(calls)).toEqual([1, 1])
      await act(async () => calls[1].resolve())
      await act(async () => calls[2].resolve())
      expect(screen.getByText(/全文翻译完成/)).toHaveTextContent('2/2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops when the document changes, the reader leaves the PDF, credentials clear or the panel closes', async () => {
    const calls = deferredPages()
    const view = render(<ReaderTranslationPanel {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '翻译全文' }))
    view.rerender(<ReaderTranslationPanel {...props} documentId="other" />)
    expect(calls[0].signal.aborted).toBe(true)
    await act(async () => calls[0].resolve())
    expect(translate).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/已完成/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '翻译全文' }))
    view.rerender(<ReaderTranslationPanel {...props} documentId="other" active={false} />)
    expect(calls[1].signal.aborted).toBe(true)
    view.rerender(<ReaderTranslationPanel {...props} documentId="other" />)
    expect(screen.getByText(/已暂停/)).toBeInTheDocument()
    expect(translate).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: '继续' }))
    act(() => { window.dispatchEvent(new Event('dr:credentials-cleared')) })
    expect(calls[2].signal.aborted).toBe(true)
    expect(screen.queryByText(/已暂停|已完成/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '翻译全文' }))
    view.unmount()
    expect(calls[3].signal.aborted).toBe(true)
    await act(async () => calls[3].resolve())
    expect(translate).toHaveBeenCalledTimes(4)
  })
})
