import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createHash, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PdfViewer, { PDF_PARSE_TIMEOUT_MS } from './PdfViewer'

const mocks = vi.hoisted(() => ({
  fetchReaderPdf: vi.fn(),
  getDocument: vi.fn(),
  quoteRects: vi.fn(),
}))
vi.mock('../api/client', async () => ({
  ...(await vi.importActual('../api/client')),
  fetchReaderPdf: mocks.fetchReaderPdf,
}))
vi.mock('../lib/pdfHighlight', () => ({ quoteRects: mocks.quoteRects }))
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  Util: { transform: (_viewport: unknown, transform: number[]) => transform },
  getDocument: mocks.getDocument,
}))

const firstPage = {
  getViewport: () => ({ width: 600, height: 800 }),
  render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })))
  mocks.fetchReaderPdf.mockResolvedValue(new ArrayBuffer(4))
  mocks.quoteRects.mockResolvedValue([{ x: 10, y: 200, width: 60, height: 11.5 }])
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    {} as CanvasRenderingContext2D,
  )
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it.each([
  [404, 'pdf_unavailable', true],
  [404, 'run_not_found', false],
  [403, 'pdf_unavailable', false],
  [503, 'service_busy', false],
] as const)('only reports an unavailable PDF for an explicit response (%i, %s)', async (status, code, unavailable) => {
  const { ApiError } = await import('../api/client')
  mocks.fetchReaderPdf.mockRejectedValue(Object.assign(new ApiError(status, '原版读取失败'), { code }))
  const fallback = vi.fn()
  render(<PdfViewer runId="run" documentId="att-paper" onPdfUnavailable={fallback} />)
  if (unavailable) await waitFor(() => expect(fallback).toHaveBeenCalledOnce())
  else {
    expect(await screen.findByRole('alert')).toHaveTextContent('原版读取失败')
    expect(screen.getByRole('button', { name: '重新加载' })).toBeEnabled()
    expect(fallback).not.toHaveBeenCalled()
  }
  expect(mocks.getDocument).not.toHaveBeenCalled()
})

it.each([false, true])('centers cited text with reduced motion set to %s', async (reducedMotion) => {
  vi.mocked(window.matchMedia).mockReturnValue({
    ...window.matchMedia('(prefers-reduced-motion: reduce)'), matches: reducedMotion,
  })
  const page = {
    ...firstPage,
    getTextContent: async () => ({
      items: [{ str: 'target quote', transform: [1, 0, 0, 10, 10, 210], width: 60 }],
    }),
  }
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({ numPages: 1, getPage: async () => page }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
  const { container, rerender } = render(<PdfViewer runId="r" documentId="d" />)
  await screen.findByText('共 1 页')
  const scroller = container.querySelector('.pdf-scroller') as HTMLDivElement
  const holder = container.querySelector('.pdf-page') as HTMLDivElement
  Object.defineProperty(scroller, 'clientHeight', { value: 600 })
  scroller.scrollTop = 400
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 200 } as DOMRect)
  vi.spyOn(holder, 'getBoundingClientRect').mockReturnValue({ top: 600 } as DOMRect)
  scroller.scrollTo = vi.fn()
  rerender(<PdfViewer runId="r" documentId="d" highlight={{ quote: 'target quote', token: 1 }} />)
  await waitFor(() =>
    expect(scroller.scrollTo).toHaveBeenCalledWith({
      top: 705.75, behavior: reducedMotion ? 'instant' : 'smooth',
    }),
  )
  expect(mocks.quoteRects.mock.calls[0][2]).toEqual([{ page: 0, item: 0, start: 0, end: 12 }])
  expect(screen.getByText('已定位完整引文 · 第 1 页')).toBeInTheDocument()
})

it('clears old highlights when a different quote cannot be located', async () => {
  const page = { ...firstPage, getTextContent: async () => ({ items: [{ str: 'target quote' }] }) }
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({ numPages: 1, getPage: async () => page }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
  const { container, rerender } = render(
    <PdfViewer runId="r" documentId="d" highlight={{ quote: 'target quote', token: 1 }} />,
  )
  await screen.findByText('已定位完整引文 · 第 1 页')
  expect(container.querySelectorAll('.pdf-highlight')).toHaveLength(1)
  rerender(
    <PdfViewer
      runId="r"
      documentId="d"
      highlight={{ quote: 'target quote with an absent ending', token: 2 }}
    />,
  )
  await screen.findByText('未找到唯一的完整引文，无法准确定位')
  expect(container.querySelectorAll('.pdf-highlight')).toHaveLength(0)
})

it('keeps the chosen quotation centered when the evidence drawer changes the PDF viewport', async () => {
  let resize!: () => void
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback
      }
      observe() {}
      disconnect() {}
    },
  )
  const getTextContent = vi.fn(async () => ({ items: [{ str: 'target quote' }] }))
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 3,
      getPage: async (number: number) => ({
        ...firstPage,
        getTextContent:
          number === 3 ? getTextContent : async () => ({ items: [{ str: `Page ${number}` }] }),
      }),
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
  const { container, rerender } = render(<PdfViewer runId="r" documentId="d" />)
  await screen.findByText('共 3 页')
  const scroller = container.querySelector('.pdf-scroller') as HTMLDivElement
  const holders = [...container.querySelectorAll<HTMLDivElement>('.pdf-page')]
  // jsdom does not resolve the application's spacing variables. Supply the
  // actual horizontal padding so fit zoom uses a measured content viewport.
  scroller.style.padding = '0 16px'
  let width = 632
  let height = 600
  Object.defineProperty(scroller, 'clientWidth', { get: () => width })
  Object.defineProperty(scroller, 'clientHeight', { get: () => height })
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0 } as DOMRect)
  vi.spyOn(holders[2], 'getBoundingClientRect').mockImplementation(
    () => ({ top: 2 * parseFloat(holders[0].style.height) }) as DOMRect,
  )
  const scrollTo = vi.fn()
  scroller.scrollTo = scrollTo
  vi.useFakeTimers()
  await act(async () => {
    resize()
    await vi.advanceTimersByTimeAsync(120)
  })
  vi.useRealTimers()
  rerender(<PdfViewer runId="r" documentId="d" highlight={{ quote: 'target quote', token: 1 }} />)
  await screen.findByText('已定位完整引文 · 第 3 页')
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 1505.75, behavior: 'smooth' })

  vi.useFakeTimers()
  scrollTo.mockClear()
  width = 932
  await act(async () => {
    resize()
    await vi.advanceTimersByTimeAsync(120)
  })
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 2408.625, behavior: 'instant' })

  width = 332
  await act(async () => {
    resize()
    await vi.advanceTimersByTimeAsync(120)
  })
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 602.875, behavior: 'instant' })

  height = 400
  await act(async () => {
    resize()
    await vi.advanceTimersByTimeAsync(120)
  })
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 702.875, behavior: 'instant' })
  expect(getTextContent).toHaveBeenCalledTimes(1)
  expect(mocks.quoteRects).toHaveBeenCalledTimes(1)
})

it('centers a distant quotation after committing the actual sizes of unrendered pages', async () => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const heights = [800, 1200, 400]
  const renderPage = vi.fn(firstPage.render)
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: heights.length,
      getPage: async (number: number) => ({
        ...firstPage,
        render: renderPage,
        getViewport: () => ({ width: 600, height: heights[number - 1] }),
        getTextContent: async () => ({
          items: [{ str: number === 3 ? 'target quote' : `Page ${number}` }],
        }),
      }),
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
  const { container, rerender } = render(<PdfViewer runId="r" documentId="d" />)
  await screen.findByText('共 3 页')
  const scroller = container.querySelector('.pdf-scroller') as HTMLDivElement
  const holders = [...container.querySelectorAll<HTMLDivElement>('.pdf-page')]
  Object.defineProperty(scroller, 'clientHeight', { value: 600 })
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0 } as DOMRect)
  vi.spyOn(holders[2], 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        top: parseFloat(holders[0].style.height) + parseFloat(holders[1].style.height),
      }) as DOMRect,
  )
  scroller.scrollTo = vi.fn()
  rerender(<PdfViewer runId="r" documentId="d" highlight={{ quote: 'target quote', token: 1 }} />)
  await screen.findByText('已定位完整引文 · 第 3 页')
  expect(holders.map((holder) => holder.style.height)).toEqual(['800px', '1200px', '400px'])
  expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 1905.75, behavior: 'smooth' })
  expect(renderPage).not.toHaveBeenCalled()
})

it('highlights both pages when a complete quotation crosses a page boundary', async () => {
  const pages = ['A quotation starts', 'and ends here.']
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 2,
      getPage: async (number: number) => ({
        ...firstPage,
        getTextContent: async () => ({ items: [{ str: pages[number - 1] }] }),
      }),
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
  const { container } = render(
    <PdfViewer
      runId="r"
      documentId="d"
      highlight={{ quote: 'A quotation starts and ends here.', token: 1 }}
    />,
  )
  await screen.findByText('已定位完整引文 · 第 1、2 页')
  expect(
    [...container.querySelectorAll('.pdf-page')].map(
      (page) => page.querySelectorAll('.pdf-highlight').length,
    ),
  ).toEqual([1, 1])
})

it('reports text extraction failures without leaving a stale successful location', async () => {
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({
        ...firstPage,
        getTextContent: async () => {
          throw new Error('broken text layer')
        },
      }),
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
  render(<PdfViewer runId="r" documentId="d" highlight={{ quote: 'target quote', token: 1 }} />)
  await screen.findByText('引文定位失败，请重新点击定位')
})

it('does not let a slow earlier location replace the newly selected quote', async () => {
  let finishEarlier!: (rects: { x: number; y: number; width: number; height: number }[]) => void
  mocks.quoteRects
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishEarlier = resolve
        }),
    )
    .mockResolvedValueOnce([{ x: 70, y: 220, width: 24, height: 10 }])
  const page = {
    ...firstPage,
    getTextContent: async () => ({ items: [{ str: 'First quote. Second quote.' }] }),
  }
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({ numPages: 1, getPage: async () => page }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
  const { container, rerender } = render(
    <PdfViewer runId="r" documentId="d" highlight={{ quote: 'First quote.', token: 1 }} />,
  )
  await waitFor(() => expect(mocks.quoteRects).toHaveBeenCalledTimes(1))
  rerender(<PdfViewer runId="r" documentId="d" highlight={{ quote: 'Second quote.', token: 2 }} />)
  await screen.findByText('已定位完整引文 · 第 1 页')
  await act(async () => finishEarlier([{ x: 10, y: 100, width: 500, height: 20 }]))
  expect(container.querySelector('.pdf-highlight')).toHaveStyle({ left: '70px', width: '24px' })
})

it('times out stalled quote extraction and allows a new location attempt', async () => {
  const getTextContent = vi
    .fn()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce({ items: [{ str: 'target quote' }] })
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({ ...firstPage, getTextContent }),
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
  const { rerender } = render(<PdfViewer runId="r" documentId="d" />)
  await screen.findByText('共 1 页')
  vi.useFakeTimers()
  rerender(<PdfViewer runId="r" documentId="d" highlight={{ quote: 'target quote', token: 1 }} />)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PDF_PARSE_TIMEOUT_MS)
  })
  expect(screen.getByText('引文定位超时，请重新点击定位')).toBeInTheDocument()
  vi.useRealTimers()
  rerender(<PdfViewer runId="r" documentId="d" highlight={{ quote: 'target quote', token: 2 }} />)
  await screen.findByText('已定位完整引文 · 第 1 页')
})

it('shows the first page without waiting for every page to parse', async () => {
  const pdf = {
    numPages: 20,
    getPage: vi.fn((number) => (number === 1 ? Promise.resolve(firstPage) : new Promise(() => {}))),
  }
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve(pdf),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
  render(<PdfViewer runId="r1" documentId="doc" />)
  expect(await screen.findByText('共 20 页')).toBeInTheDocument()
  expect(screen.queryByText(/正在解析/)).not.toBeInTheDocument()
})

it('shows download progress and surfaces a stalled parser with a retry', async () => {
  vi.useFakeTimers()
  let downloaded!: (value: ArrayBuffer) => void
  mocks.fetchReaderPdf.mockImplementation((_run, _doc, _signal, progress) => {
    progress(1048576, 2097152)
    return new Promise((resolve) => {
      downloaded = resolve
    })
  })
  const destroy = vi.fn().mockResolvedValue(undefined)
  mocks.getDocument.mockReturnValue({ promise: new Promise(() => {}), destroy })
  render(<PdfViewer runId="r1" documentId="doc" />)
  expect(screen.getByText(/1.0 MB/)).toHaveTextContent('2.0 MB')
  await act(async () => {
    downloaded(new ArrayBuffer(4))
  })
  expect(screen.getByText(/正在解析/)).toBeInTheDocument()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PDF_PARSE_TIMEOUT_MS)
  })
  expect(screen.getByRole('alert')).toHaveTextContent('PDF 解析超时')
  expect(destroy).toHaveBeenCalled()
  vi.useRealTimers()
  mocks.fetchReaderPdf.mockResolvedValue(new ArrayBuffer(4))
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({ numPages: 1, getPage: async () => firstPage }),
    destroy,
  })
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
  await waitFor(() => expect(screen.getByText('共 1 页')).toBeInTheDocument())
})

it('jumps to preferredPage with a clear status note when the snippet cannot be matched verbatim', async () => {
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 4,
      getPage: async (number: number) => ({
        ...firstPage,
        getTextContent: async () => ({ items: [{ str: `Page ${number} OCR differs` }] }),
      }),
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
  const { container, rerender } = render(<PdfViewer runId="r" documentId="d" />)
  await screen.findByText('共 4 页')
  const scroller = container.querySelector('.pdf-scroller') as HTMLDivElement
  const holders = [...container.querySelectorAll<HTMLDivElement>('.pdf-page')]
  scroller.scrollTop = 0
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0 } as DOMRect)
  vi.spyOn(holders[3], 'getBoundingClientRect').mockReturnValue({ top: 2400 } as DOMRect)
  const scrollTo = vi.fn()
  scroller.scrollTo = scrollTo

  rerender(
    <PdfViewer
      runId="r"
      documentId="d"
      highlight={{ quote: 'Unmatched LaTeX macro snippet', preferredPage: 4, token: 1 }}
    />,
  )
  await screen.findByText('已跳转至引文所在第 4 页')
  expect(scrollTo).toHaveBeenCalledWith({ top: 2388, behavior: 'smooth' })
})

it('fast-paths quote location on preferredPage without scanning later pages text', async () => {
  const scannedPages: number[] = []
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 8,
      getPage: async (number: number) => ({
        ...firstPage,
        getTextContent: async () => {
          scannedPages.push(number)
          return {
            items: [{ str: number === 2 ? 'Hinted target quotation on page 2' : `Page ${number}` }],
          }
        },
      }),
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
  render(
    <PdfViewer
      runId="r"
      documentId="d"
      highlight={{ quote: 'Hinted target quotation on page 2', preferredPage: 2, token: 1 }}
    />,
  )
  await screen.findByText('已定位完整引文 · 第 2 页')
  expect(scannedPages).toEqual([2])
})

function installPdf(numPages: number, getData: () => Promise<Uint8Array>) {
  mocks.getDocument.mockReturnValueOnce({
    promise: Promise.resolve({ numPages, getPage: async () => firstPage, getData }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })
}

it('reports the visible physical page and exact source bytes for focused reading without disturbing the PDF', async () => {
  vi.stubGlobal('crypto', webcrypto)
  const bytes = new Uint8Array([1, 2, 3, 4]).subarray(1, 3)
  const sha = createHash('sha256').update(bytes).digest('hex')
  const getData = vi.fn(async () => bytes)
  installPdf(3, getData)
  const onLocation = vi.fn()
  const pdf = <PdfViewer runId="r" documentId="d" />
  const optedIn = <PdfViewer runId="r" documentId="d" onPageLocation={onLocation} />
  const { container, rerender } = render(pdf)
  await screen.findByText('共 3 页')
  expect(getData).not.toHaveBeenCalled()
  const scroller = container.querySelector<HTMLDivElement>('.pdf-scroller')!
  Object.defineProperty(scroller, 'clientHeight', { value: 300 })
  Object.defineProperty(scroller, 'scrollHeight', { value: 2400 })
  let visible = true
  vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(() =>
    new DOMRect(0, 50, visible ? 400 : 0, visible ? 300 : 0),
  )
  container.querySelectorAll('.pdf-page').forEach((page, i) => {
    vi.spyOn(page, 'getBoundingClientRect').mockImplementation(() =>
      new DOMRect(0, 50 + i * 800 - scroller.scrollTop, 400, 800),
    )
  })
  scroller.scrollTop = 1200
  scroller.scrollTo = vi.fn()
  rerender(optedIn)
  await waitFor(() => expect(onLocation).toHaveBeenLastCalledWith({ page: 2, total: 3, sourceSha256: sha }))
  const currentCount = onLocation.mock.calls.length
  visible = false
  scroller.scrollTop = 0
  fireEvent.scroll(scroller)
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  expect(onLocation).toHaveBeenCalledTimes(currentCount)
  visible = true
  scroller.scrollTop = 2100
  fireEvent.scroll(scroller)
  await waitFor(() => expect(onLocation).toHaveBeenLastCalledWith({ page: 3, total: 3, sourceSha256: sha }))
  rerender(pdf)
  scroller.scrollTop = 0
  rerender(optedIn)
  await waitFor(() => expect(onLocation).toHaveBeenLastCalledWith({ page: 1, total: 3, sourceSha256: sha }))
  expect(getData).toHaveBeenCalledTimes(1)
  expect(mocks.fetchReaderPdf).toHaveBeenCalledTimes(1)
  expect(mocks.getDocument).toHaveBeenCalledTimes(1)
  expect(scroller.scrollTo).not.toHaveBeenCalled()
})

it('drops a late digest for the previous document and never rebinds it to the new one', async () => {
  vi.stubGlobal('crypto', webcrypto)
  let resolveData!: (v: Uint8Array) => void
  const oldData = vi.fn(() => new Promise<Uint8Array>(resolve => { resolveData = resolve }))
  installPdf(4, oldData)
  const { container, rerender } = render(<PdfViewer runId="r" documentId="a" />)
  await screen.findByText('共 4 页')
  const scroller = container.querySelector<HTMLDivElement>('.pdf-scroller')!
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 600))
  const onLocation = vi.fn()
  rerender(<PdfViewer runId="r" documentId="a" onPageLocation={onLocation} />)
  expect(oldData).toHaveBeenCalledTimes(1)
  const bytes = new Uint8Array([9, 5])
  installPdf(2, async () => bytes)
  rerender(<PdfViewer runId="r" documentId="b" onPageLocation={onLocation} />)
  const newLocation = { page: 1, total: 2, sourceSha256: createHash('sha256').update(bytes).digest('hex') }
  await waitFor(() => expect(onLocation).toHaveBeenLastCalledWith(newLocation))
  await act(async () => {
    resolveData(new Uint8Array([11]))
    await new Promise<void>(resolve => setTimeout(resolve, 20))
  })
  expect(onLocation.mock.calls.flat().filter(Boolean)).toEqual([newLocation])
})

it('keeps the original readable without Web Crypto when page binding is unavailable', async () => {
  vi.stubGlobal('crypto', {})
  const onError = vi.fn()
  const onLocation = vi.fn()
  const getData = vi.fn(async () => new Uint8Array([1]))
  installPdf(2, getData)
  render(<PdfViewer runId="r" documentId="d" onPageLocation={onLocation} onPageLocationError={onError} />)
  await screen.findByText('共 2 页')
  await waitFor(() => expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('HTTPS')))
  expect(getData).not.toHaveBeenCalled()
  expect(onLocation.mock.calls.flat().filter(Boolean)).toEqual([])
  expect(screen.getByRole('button', { name: '放大' })).toBeEnabled()
})

it('lets page binding recover after the first digest read fails, without reloading the PDF', async () => {
  vi.stubGlobal('crypto', webcrypto)
  const bytes = new Uint8Array([7])
  const getData = vi.fn<() => Promise<Uint8Array>>()
    .mockRejectedValueOnce(new Error('worker read unavailable'))
    .mockResolvedValueOnce(bytes)
  installPdf(1, getData)
  const pdf = <PdfViewer runId="r" documentId="d" />
  const onError = vi.fn()
  const onLocation = vi.fn()
  const optedIn = (
    <PdfViewer runId="r" documentId="d" onPageLocation={onLocation} onPageLocationError={onError} />
  )
  const { container, rerender } = render(pdf)
  await screen.findByText('共 1 页')
  const scroller = container.querySelector<HTMLDivElement>('.pdf-scroller')!
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 600))
  rerender(optedIn)
  await waitFor(() => expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('重新校验')))
  expect(onLocation.mock.calls.flat().filter(Boolean)).toEqual([])
  rerender(pdf)
  rerender(optedIn)
  await waitFor(() => expect(onLocation).toHaveBeenLastCalledWith({
    page: 1, total: 1, sourceSha256: createHash('sha256').update(bytes).digest('hex'),
  }))
  expect(onError).toHaveBeenLastCalledWith(null)
  expect(mocks.fetchReaderPdf).toHaveBeenCalledTimes(1)
})

it('debounces fit-width re-measure so a burst of resizes renders once', async () => {
  let resize!: () => void
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback
      }
      observe() {}
      disconnect() {}
    },
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  const renderPage = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }))
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 2,
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        render: renderPage,
      }),
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })

  const { container } = render(<PdfViewer runId="r" documentId="d" />)
  await screen.findByText('共 2 页')
  await waitFor(() => expect(renderPage).toHaveBeenCalledTimes(2))

  const scroller = container.querySelector('.pdf-scroller') as HTMLDivElement
  let width = 600
  Object.defineProperty(scroller, 'clientWidth', { get: () => width, configurable: true })

  renderPage.mockClear()
  vi.useFakeTimers()

  // Simulate 10 rapid resize bursts (every 10ms, width changing by 20px each time)
  for (let i = 1; i <= 10; i += 1) {
    width = 600 + i * 20
    act(() => resize())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
  }

  // Before the 120ms trailing debounce completes, zero re-renders should have fired
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100)
  })
  expect(renderPage).toHaveBeenCalledTimes(0)

  // After completing 120ms from the last resize, each of the 2 visible pages renders exactly once
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20)
  })
  expect(renderPage).toHaveBeenCalledTimes(2)
})

it('skips fit-width re-renders while data-resizing is active and renders once after drag release', async () => {
  let resize!: () => void
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback
      }
      observe() {}
      disconnect() {}
    },
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  const renderPage = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }))
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        render: renderPage,
      }),
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })

  const { container } = render(
    <div className="reader-layout">
      <PdfViewer runId="r" documentId="d" />
    </div>,
  )
  await screen.findByText('共 1 页')
  await waitFor(() => expect(renderPage).toHaveBeenCalledTimes(1))

  const layout = container.querySelector('.reader-layout') as HTMLDivElement
  const scroller = container.querySelector('.pdf-scroller') as HTMLDivElement
  let width = 600
  Object.defineProperty(scroller, 'clientWidth', { get: () => width, configurable: true })

  renderPage.mockClear()
  vi.useFakeTimers()

  // Simulate dragging the split spine (data-resizing="true" set during drag)
  layout.dataset.resizing = 'true'
  for (let i = 1; i <= 5; i += 1) {
    width = 600 + i * 30
    act(() => resize())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
  }
  // Zero renders during active drag even past 120ms debounce intervals
  expect(renderPage).toHaveBeenCalledTimes(0)

  // Release pointer -> remove data-resizing -> MutationObserver triggers one debounced re-render
  await act(async () => {
    delete layout.dataset.resizing
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(120)
  })
  expect(renderPage).toHaveBeenCalledTimes(1)
})

it('scrolls to a requested page once the viewer becomes visible', async () => {
  let resize!: () => void
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback
      }
      observe() {}
      disconnect() {}
    },
  )
  mocks.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 3,
      getPage: async () => firstPage,
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })

  const { container, rerender } = render(<PdfViewer runId="r" documentId="d" />)
  await screen.findByText('共 3 页')

  const scroller = container.querySelector('.pdf-scroller') as HTMLDivElement
  const holders = [...container.querySelectorAll<HTMLDivElement>('.pdf-page')]
  let visible = false
  Object.defineProperty(scroller, 'clientWidth', { get: () => (visible ? 400 : 0), configurable: true })
  Object.defineProperty(scroller, 'clientHeight', { get: () => (visible ? 600 : 0), configurable: true })
  vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(() =>
    visible ? new DOMRect(0, 0, 400, 600) : new DOMRect(0, 0, 0, 0),
  )
  holders.forEach((holder, index) => {
    vi.spyOn(holder, 'getBoundingClientRect').mockImplementation(() =>
      visible ? new DOMRect(0, index * 800, 400, 800) : new DOMRect(0, 0, 0, 0),
    )
  })
  const scrollTo = vi.fn()
  scroller.scrollTo = scrollTo

  // Request page 2 while PDF viewer is hidden (e.g., mobile translation view)
  rerender(<PdfViewer runId="r" documentId="d" goToPage={{ page: 2, token: 1 }} />)
  expect(scrollTo).not.toHaveBeenCalled()

  // Switch back to visible PDF -> ResizeObserver immediately scrolls to page 2
  visible = true
  act(() => {
    resize()
  })
  expect(scrollTo).toHaveBeenCalledTimes(1)
  expect(scrollTo).toHaveBeenCalledWith({ top: 788, behavior: 'instant' })
})
