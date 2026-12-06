import { StrictMode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ApiError, translateReaderPage } from '../api/client'
import ReaderTranslationPane from './ReaderTranslationPane'
import type { ReaderPageTranslation } from '../types'

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>()
  return {
    ...actual,
    translateReaderPage: vi.fn(),
  }
})

const DIGEST = 'a'.repeat(64)

const SAMPLE_PAGE: ReaderPageTranslation = {
  page: 1,
  total_pages: 4,
  source_sha256: DIGEST,
  layout_digest: 'b'.repeat(64),
  cached: false,
  blocks: [
    {
      index: 0,
      kind: 'heading',
      column: 'full',
      box: [0.1, 0.05, 0.9, 0.11],
      text: '1. Introduction',
      translated: '1. 引言',
      verbatim: false,
    },
    {
      index: 1,
      kind: 'prose',
      column: 'left',
      box: [0.08, 0.14, 0.48, 0.28],
      text: 'Snapshot spectral imaging captures a 3D cube in one shot.',
      translated: '快照式光谱成像可在单次曝光中捕获三维光谱数据立方体。',
      verbatim: false,
    },
    {
      index: 2,
      kind: 'formula',
      column: 'left',
      box: [0.1, 0.3, 0.46, 0.36],
      text: 'y = Phi x + n (1)',
      translated: '',
      verbatim: true,
    },
    {
      index: 3,
      kind: 'figure',
      column: 'right',
      box: [0.54, 0.14, 0.92, 0.34],
      text: 'PSNR Epoch',
      translated: '',
      verbatim: true,
    },
    {
      index: 4,
      kind: 'caption',
      column: 'right',
      box: [0.54, 0.36, 0.92, 0.42],
      text: 'Fig. 1. Reconstruction convergence.',
      translated: '图 1. 重建收敛曲线。',
      verbatim: false,
    },
    {
      index: 5,
      kind: 'reference',
      column: 'right',
      box: [0.54, 0.46, 0.92, 0.52],
      text: '[1] A. Wagadarikar et al., 2008.',
      translated: '',
      verbatim: true,
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  window.dispatchEvent(new Event('dr:credentials-cleared'))
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.readingDensity
  delete document.documentElement.dataset.pdfSoftGlare
})

describe('ReaderTranslationPane', () => {
  it('never calls translateReaderPage automatically and translates on explicit click with bidirectional sync', async () => {
    vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)
    const onBlockHover = vi.fn()
    const onBlockPin = vi.fn()
    const onPageBlocksChange = vi.fn()
    const onAskBlock = vi.fn()

    render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
        onBlockHover={onBlockHover}
        onBlockPin={onBlockPin}
        onPageBlocksChange={onPageBlocksChange}
        onAskBlock={onAskBlock}
      />,
    )

    expect(translateReaderPage).not.toHaveBeenCalled()
    expect(screen.getByText('第 1 / 4 页')).toBeInTheDocument()

    // Click the primary CTA to translate page 1 explicitly
    const buttons = screen.getAllByRole('button', { name: /翻译第 1 页/ })
    fireEvent.click(buttons[0])

    await waitFor(() =>
      expect(translateReaderPage).toHaveBeenCalledWith(
        'r1',
        'doc-1',
        { page: 1, source_sha256: DIGEST, force: false },
        expect.any(AbortSignal),
      ),
    )

    expect(await screen.findByText('1. 引言')).toBeInTheDocument()
    expect(screen.getByText('快照式光谱成像可在单次曝光中捕获三维光谱数据立方体。')).toBeInTheDocument()
    expect(screen.getByText('图 1. 重建收敛曲线。')).toBeInTheDocument()
    expect(screen.getByText('[1] A. Wagadarikar et al., 2008.')).toBeInTheDocument()
    // Formula fallback renders intact when pdfDoc is null
    expect(screen.getByText('y = Phi x + n (1)')).toBeInTheDocument()
    expect(screen.getByText('保真嵌入 2 处公式/图表')).toBeInTheDocument()

    // Interactive boxes published back to PdfViewer for left -> right click linking
    expect(onPageBlocksChange).toHaveBeenLastCalledWith({
      page: 1,
      blocks: SAMPLE_PAGE.blocks.map((b) => ({ index: b.index, box: b.box })),
    })

    // Pure zh mode hides inline original English; switching to 双语 reveals it
    expect(screen.queryByText(SAMPLE_PAGE.blocks[1].text)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '双语' }))
    expect(screen.getByText(SAMPLE_PAGE.blocks[1].text)).toBeInTheDocument()

    // Hovering and clicking a block emits normalized region highlights
    const proseBlock = screen.getByRole('article', { name: /快照式光谱成像/ })
    fireEvent.mouseEnter(proseBlock)
    expect(onBlockHover).toHaveBeenLastCalledWith({
      page: 1,
      box: SAMPLE_PAGE.blocks[1].box,
      mode: 'hover',
    })
    fireEvent.click(proseBlock)
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({
        page: 1,
        box: SAMPLE_PAGE.blocks[1].box,
        mode: 'pin',
      }),
      { reveal: false },
    )

    // Clicking '提问' passes block, page, and layout_digest to parent QA composer
    const askButtons = screen.getAllByRole('button', { name: '提问' })
    fireEvent.click(askButtons[1])
    expect(onAskBlock).toHaveBeenCalledWith(SAMPLE_PAGE.blocks[1], 1, SAMPLE_PAGE.layout_digest)
  })

  it('switches to a compact untranslated bar after at least one page has been translated', async () => {
    vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)
    const { rerender } = render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(await screen.findByText('1. 引言')).toBeInTheDocument()

    rerender(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 2, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )

    expect(screen.getByText('第 2 页尚未翻译')).toBeInTheDocument()
    expect(screen.getByText(/已缓存 1 页译文/)).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: '翻页自动跟译' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /翻译第 2 页/ })).toBeInTheDocument()
  })

  it('supports Warm Sepia optical comfort, PDF soft-glare, Focus Spotlight, and J/K block stepping', async () => {
    vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)
    const onBlockPin = vi.fn()

    render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
        onBlockPin={onBlockPin}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /翻译第 1 页/ }))
    expect(await screen.findByText('1. 引言')).toBeInTheDocument()

    // Open reading settings popover
    fireEvent.click(screen.getByRole('button', { name: '阅读设置' }))
    expect(screen.getByRole('dialog', { name: '阅读设置' })).toBeInTheDocument()

    // Switch to Warm Sepia via shared ThemeSwitch -> enables sepia theme & auto soft-glare
    fireEvent.click(screen.getByRole('button', { name: '切换到暖色纸面主题（暖羊皮）' }))
    expect(document.documentElement.dataset.theme).toBe('sepia')
    expect(document.documentElement.dataset.pdfSoftGlare).toBe('true')

    // Switch reading density to relaxed long-read
    fireEvent.click(screen.getByRole('radio', { name: '舒朗长读' }))
    expect(document.documentElement.dataset.readingDensity).toBe('relaxed')

    // Enable Focus Spotlight -> pins first block and marks sheet spotlight-active
    fireEvent.click(screen.getByRole('switch', { name: /淡化其他段落/ }))
    const sheet = screen.getByRole('article', { name: '第 1 页对照译文' })
    expect(sheet).toHaveClass('is-spotlight-active')
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[0].box, mode: 'pin' }),
      { reveal: false },
    )

    // Step forward with 'j' and backward with 'k'
    fireEvent.keyDown(document, { key: 'j' })
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[1].box, mode: 'pin' }),
      { reveal: false },
    )
    fireEvent.keyDown(document, { key: 'k' })
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[0].box, mode: 'pin' }),
      { reveal: false },
    )
  })

  it('shows 429 countdown without duplicate guidance, retries with force=false, and only sends force=true on explicit retranslate', async () => {
    vi.useFakeTimers()
    try {
      const busy = new ApiError(429, '请求过于频繁（HTTP 429），请等待约 9 秒后重试。')
      busy.retryAfterSeconds = 9
      vi.mocked(translateReaderPage)
        .mockRejectedValueOnce(busy)
        .mockResolvedValueOnce(SAMPLE_PAGE)
        .mockResolvedValueOnce(SAMPLE_PAGE)

      render(
        <ReaderTranslationPane
          runId={null}
          documentId="upload-1"
          pdfDoc={null}
          pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
          canTranslate
        />,
      )

      await act(async () => {
        fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
      })
      expect(screen.getByText('请求过于频繁（HTTP 429），请等待约 9 秒后重试。')).toBeInTheDocument()
      // Only a single "秒后重试" text appears on the page (no duplicate hint line)
      expect(screen.getAllByText(/秒后重试/)).toHaveLength(1)

      // Both top-bar and error-card retry buttons are disabled during countdown
      const countdownBtns = screen.getAllByRole('button', { name: /9s 后可重试/ })
      expect(countdownBtns.length).toBeGreaterThanOrEqual(1)
      for (const btn of countdownBtns) {
        expect(btn).toBeDisabled()
      }

      // Advance 5s -> still disabled at 4s remaining
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(screen.getAllByRole('button', { name: /4s 后可重试/ })[0]).toBeDisabled()

      // Advance remaining 4s -> countdown clears and retry button becomes enabled
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4100)
      })
      const retryBtn = screen.getByRole('button', { name: '重新尝试' })
      expect(retryBtn).toBeEnabled()

      await act(async () => {
        fireEvent.click(retryBtn)
      })
      expect(screen.getByText('1. 引言')).toBeInTheDocument()
      // Ordinary retry MUST send force: false
      expect(translateReaderPage).toHaveBeenLastCalledWith(
        null,
        'upload-1',
        { page: 1, source_sha256: DIGEST, force: false },
        expect.any(AbortSignal),
      )

      // Explicit "重译" sends force: true
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '重译' }))
      })
      expect(translateReaderPage).toHaveBeenLastCalledWith(
        null,
        'upload-1',
        { page: 1, source_sha256: DIGEST, force: true },
        expect.any(AbortSignal),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    { status: 422, code: 'translation_no_text', message: '本页无可用文字层，不支持扫描页。' },
    { status: 401, code: 'unauthorized', message: '访问密钥无效。' },
    { status: 403, code: 'forbidden', message: '没有权限。' },
    { status: 404, code: 'not_found', message: '文档不存在。' },
    { status: 409, code: 'version_conflict', message: '文档版本已变更。' },
  ])('does not offer retry for non-retryable $status ($code) error', async ({ status, code, message }) => {
    const err = new ApiError(status, message)
    err.code = code
    err.retryable = false
    vi.mocked(translateReaderPage).mockRejectedValueOnce(err)

    render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(await screen.findByText(`本页无法翻译：${message}`)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重新尝试' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /重试第 1 页/ })).not.toBeInTheDocument()
  })

  it('announces when auto-follow is paused by rate limiting', async () => {
    vi.useFakeTimers()
    try {
      const busy = new ApiError(429, '请求过于频繁，请等待约 10 秒后重试。')
      busy.retryAfterSeconds = 10
      vi.mocked(translateReaderPage).mockRejectedValueOnce(busy)

      render(
        <ReaderTranslationPane
          runId="r1"
          documentId="doc-1"
          pdfDoc={null}
          pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
          canTranslate
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: /自动跟页/ }))
      expect(screen.getByRole('button', { name: /自动跟页/ })).toHaveAttribute('aria-pressed', 'true')

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500)
      })

      expect(screen.getByText('已暂停自动跟页。')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /自动跟页/ })).toHaveAttribute('aria-pressed', 'false')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not abort an in-flight page when another page is viewed; shows which page is busy and announces cancel', async () => {
    let resolvePage1!: (value: ReaderPageTranslation) => void
    const signals: AbortSignal[] = []
    vi.mocked(translateReaderPage).mockImplementationOnce((_r, _d, _body, signal) => {
      if (signal) signals.push(signal)
      return new Promise<ReaderPageTranslation>((resolve) => {
        resolvePage1 = resolve
      })
    })

    const { rerender } = render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(translateReaderPage).toHaveBeenCalledTimes(1)

    // Scroll to page 2 while page 1 is still in flight
    rerender(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 2, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )

    expect(signals[0].aborted).toBe(false)
    expect(screen.getByText('第 1 页翻译中…')).toBeInTheDocument()
    expect(screen.getByText(/第 1 页正在翻译，完成后即可翻译本页/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /翻译第 2 页/ })).toBeDisabled()

    // Explicitly cancel page 1 from page 2 -> announces cancellation clearly
    fireEvent.click(screen.getByRole('button', { name: '取消第 1 页' }))
    expect(signals[0].aborted).toBe(true)
    expect(screen.getByText(/已取消第 1 页翻译等待/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /翻译第 2 页/ })).toBeEnabled()

    // Late resolution of cancelled page 1 does nothing
    await act(async () => {
      resolvePage1(SAMPLE_PAGE)
    })
  })

  it('auto-follow waits 1500ms of a stable page and queues only the latest page', async () => {
    vi.useFakeTimers()
    try {
      let resolvePage1!: (value: ReaderPageTranslation) => void
      vi.mocked(translateReaderPage)
        .mockImplementationOnce(
          () =>
            new Promise<ReaderPageTranslation>((resolve) => {
              resolvePage1 = resolve
            }),
        )
        .mockResolvedValueOnce({ ...SAMPLE_PAGE, page: 3 })

      const { rerender } = render(
        <ReaderTranslationPane
          runId="r1"
          documentId="doc-1"
          pdfDoc={null}
          pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
          canTranslate
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: /自动跟页/ }))

      // Skimming below 1500ms must not trigger a request
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1499)
      })
      expect(translateReaderPage).not.toHaveBeenCalled()

      // Reaching 1500ms starts page 1
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(translateReaderPage).toHaveBeenCalledTimes(1)
      expect(translateReaderPage).toHaveBeenLastCalledWith(
        'r1',
        'doc-1',
        { page: 1, source_sha256: DIGEST, force: false },
        expect.any(AbortSignal),
      )

      // While page 1 is in flight, dwell on page 2 for 1500ms then move to page 3 for 1500ms
      rerender(
        <ReaderTranslationPane
          runId="r1"
          documentId="doc-1"
          pdfDoc={null}
          pageLocation={{ page: 2, total: 4, sourceSha256: DIGEST }}
          canTranslate
        />,
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500)
      })
      // Still only 1 request (page 1 not aborted)
      expect(translateReaderPage).toHaveBeenCalledTimes(1)

      rerender(
        <ReaderTranslationPane
          runId="r1"
          documentId="doc-1"
          pdfDoc={null}
          pageLocation={{ page: 3, total: 4, sourceSha256: DIGEST }}
          canTranslate
        />,
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500)
      })
      expect(translateReaderPage).toHaveBeenCalledTimes(1)

      // Finish page 1 -> only page 3 (the latest queued page) runs; page 2 is skipped
      await act(async () => {
        resolvePage1(SAMPLE_PAGE)
      })
      expect(translateReaderPage).toHaveBeenCalledTimes(2)
      expect(translateReaderPage).toHaveBeenLastCalledWith(
        'r1',
        'doc-1',
        { page: 3, source_sha256: DIGEST, force: false },
        expect.any(AbortSignal),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs whole-paper translation from toolbar with pause/stop and keeps at most one request in flight', async () => {
    const resolvers: Array<() => void> = []
    const signals: AbortSignal[] = []
    vi.mocked(translateReaderPage).mockImplementation((_r, _d, body, signal) => {
      if (signal) signals.push(signal)
      return new Promise<ReaderPageTranslation>((resolve) => {
        resolvers.push(() => resolve({ ...SAMPLE_PAGE, page: body.page }))
      })
    })

    render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 3, sourceSha256: DIGEST }}
        canTranslate
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '翻译全文' }))
    expect(translateReaderPage).toHaveBeenCalledTimes(1)
    const batchStatus = screen.getByText(/已完成 0\/3 页，正在翻译第 1 页/)
    expect(batchStatus).toHaveAttribute('role', 'status')
    expect(screen.getByRole('button', { name: /自动跟页/ })).toBeDisabled()

    await act(async () => resolvers[0]())
    expect(translateReaderPage).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/已完成 1\/3 页，正在翻译第 2 页/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '暂停' }))
    expect(signals[1].aborted).toBe(true)
    expect(screen.getByText(/已暂停，已完成 1\/3 页/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    expect(screen.getByRole('button', { name: '翻译全文' })).toBeEnabled()
  })

  it('PDF hover alone does not activate spotlight dimming', async () => {
    vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)

    const { rerender } = render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
        externalHoverIndex={null}
      />,
    )

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(await screen.findByText('1. 引言')).toBeInTheDocument()

    // Enable spotlight via localStorage before rendering a fresh page (so no block is pinned)
    localStorage.setItem('sr_reader_spotlight', 'true')
    rerender(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
        externalHoverIndex={1}
      />,
    )

    // Unmount and remount with spotlight=true and no pinned block, while PDF hovers block 1
    render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
        externalHoverIndex={1}
      />,
    )

    const sheets = screen.getAllByRole('article', { name: '第 1 页对照译文' })
    const hoveredSheet = sheets[sheets.length - 1]
    expect(hoveredSheet).not.toHaveClass('is-spotlight-active')
    const proseBlock = within(hoveredSheet).getByRole('article', { name: /快照式光谱成像/ })
    expect(proseBlock).toHaveClass('is-linked-hover')
  })

  it('enabling focus spotlight under React StrictMode calls onBlockPin exactly once', async () => {
    vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)
    const onBlockPin = vi.fn()

    render(
      <StrictMode>
        <ReaderTranslationPane
          runId="r1"
          documentId="doc-1"
          pdfDoc={null}
          pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
          canTranslate
          onBlockPin={onBlockPin}
        />
      </StrictMode>,
    )

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(await screen.findByText('1. 引言')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '阅读设置' }))
    fireEvent.click(screen.getByRole('switch', { name: /淡化其他段落/ }))
    expect(onBlockPin).toHaveBeenCalledTimes(1)
  })

  it('hides translation controls for read-only users', () => {
    render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate={false}
      />,
    )

    expect(screen.queryByRole('button', { name: /翻译第 1 页/ })).not.toBeInTheDocument()
    expect(screen.getByText(/当前为只读权限/)).toBeInTheDocument()
  })

  it('keyboard Enter on inner ask button calls onAskBlock and does not just pin', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)
    const onBlockPin = vi.fn()
    const onAskBlock = vi.fn()

    render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
        onBlockPin={onBlockPin}
        onAskBlock={onAskBlock}
      />,
    )

    await user.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(await screen.findByText('1. 引言')).toBeInTheDocument()

    const proseBlock = screen.getByRole('article', { name: /快照式光谱成像/ })
    const askBtn = within(proseBlock).getByRole('button', { name: '提问' })
    askBtn.focus()
    await user.keyboard('{Enter}')

    expect(onAskBlock).toHaveBeenCalledTimes(1)
    expect(onAskBlock).toHaveBeenCalledWith(SAMPLE_PAGE.blocks[1], 1, SAMPLE_PAGE.layout_digest)
    expect(onBlockPin).not.toHaveBeenCalled()

    // Pressing J while an inner button has focus must not hijack focus/pinning
    await user.keyboard('j')
    expect(onBlockPin).not.toHaveBeenCalled()

    // Keyboard Enter on inner copy button copies text without pinning
    const copyBtn = within(proseBlock).getByRole('button', { name: '复制' })
    copyBtn.focus()
    await user.keyboard('{Enter}')
    expect(writeText).toHaveBeenCalledWith(SAMPLE_PAGE.blocks[1].translated)
    expect(await within(proseBlock).findByRole('button', { name: '已复制' })).toBeInTheDocument()
    expect(onBlockPin).not.toHaveBeenCalled()

    // Keyboard Space on inner locate button pins with reveal=true
    const locateBtn = within(proseBlock).getByRole('button', { name: '定位' })
    locateBtn.focus()
    await user.keyboard(' ')
    expect(onBlockPin).toHaveBeenCalledTimes(1)
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[1].box, mode: 'pin' }),
      { reveal: true },
    )

    // Visual plate inner ask button also responds to keyboard Enter
    const formulaBlock = screen.getByRole('article', { name: /公式/ })
    const formulaAskBtn = within(formulaBlock).getByRole('button', { name: '提问' })
    formulaAskBtn.focus()
    await user.keyboard('{Enter}')
    expect(onAskBlock).toHaveBeenCalledTimes(2)
    expect(onAskBlock).toHaveBeenLastCalledWith(SAMPLE_PAGE.blocks[2], 1, SAMPLE_PAGE.layout_digest)
  })

  it('only the locate button requests reveal; block click, J/K and spotlight do not', async () => {
    vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)
    const onBlockPin = vi.fn()

    render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
        onBlockPin={onBlockPin}
      />,
    )

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(await screen.findByText('1. 引言')).toBeInTheDocument()

    // 1. Spotlight enable -> reveal: false
    fireEvent.click(screen.getByRole('button', { name: '阅读设置' }))
    fireEvent.click(screen.getByRole('switch', { name: /淡化其他段落/ }))
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[0].box }),
      { reveal: false },
    )

    // 2. Block click -> reveal: false
    const proseBlock = screen.getByRole('article', { name: /快照式光谱成像/ })
    fireEvent.click(proseBlock)
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[1].box }),
      { reveal: false },
    )

    // 3. J/K -> reveal: false
    fireEvent.keyDown(document, { key: 'j' })
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[2].box }),
      { reveal: false },
    )

    // 4. Prose locate button -> reveal: true
    fireEvent.click(within(proseBlock).getByRole('button', { name: '定位' }))
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[1].box }),
      { reveal: true },
    )

    // 5. Visual plate locate button -> reveal: true
    const formulaBlock = screen.getByRole('article', { name: /公式/ })
    fireEvent.click(within(formulaBlock).getByRole('button', { name: '定位' }))
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[2].box }),
      { reveal: true },
    )
  })

  it('restores translated pages after unmount/remount for the same run+document+sha', async () => {
    vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)

    const first = render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(await screen.findByText('1. 引言')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /自动跟页/ }))
    expect(screen.getByRole('button', { name: /自动跟页/ })).toHaveAttribute('aria-pressed', 'true')

    first.unmount()

    // Remounting same run + document + sha restores cached page and auto-follow without re-fetching
    const second = render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )
    expect(screen.getByText('1. 引言')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /自动跟页/ })).toHaveAttribute('aria-pressed', 'true')
    expect(translateReaderPage).toHaveBeenCalledTimes(1)
    second.unmount()

    // Different documentId or runId must NOT show doc-1's translation or count
    render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-2"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )
    expect(screen.queryByText('1. 引言')).not.toBeInTheDocument()
    expect(screen.queryByText(/已缓存/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /自动跟页/ })).toHaveAttribute('aria-pressed', 'false')
  })

  it('drops in-flight requests and cached private translations on dr:credentials-cleared', async () => {
    let resolveInflight!: (value: ReaderPageTranslation) => void
    vi.mocked(translateReaderPage)
      .mockResolvedValueOnce(SAMPLE_PAGE)
      .mockImplementationOnce(
        () =>
          new Promise<ReaderPageTranslation>((resolve) => {
            resolveInflight = resolve
          }),
      )

    const { rerender } = render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(await screen.findByText('1. 引言')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /自动跟页/ }))

    // Move to page 2 and trigger an in-flight request
    rerender(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 2, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /翻译第 2 页/ }))
    expect(screen.getByText(/正在提取第 2 页版面结构/)).toBeInTheDocument()

    // Clear credentials while page 2 is in flight
    act(() => {
      window.dispatchEvent(new Event('dr:credentials-cleared'))
    })

    await waitFor(() => {
      expect(screen.queryByText(/正在提取第 2 页版面结构/)).not.toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: /自动跟页/ })).toHaveAttribute('aria-pressed', 'false')

    // Late resolution of previous-identity request must not populate page 2
    resolveInflight({
      ...SAMPLE_PAGE,
      page: 2,
      blocks: [{ ...SAMPLE_PAGE.blocks[0], translated: '旧身份第 2 页译文' }],
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByText('旧身份第 2 页译文')).not.toBeInTheDocument()

    // Returning to page 1 confirms previous cached translation was also wiped
    rerender(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )
    expect(screen.queryByText('1. 引言')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /翻译第 1 页/ })).toBeInTheDocument()
  })

  it('resets translation scroll to top when the page changes', async () => {
    vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)
    const { container, rerender } = render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(await screen.findByText('1. 引言')).toBeInTheDocument()

    const scroller = container.querySelector('.bilingual-scroll') as HTMLDivElement
    expect(scroller).toBeTruthy()
    scroller.scrollTop = 320
    expect(scroller.scrollTop).toBe(320)

    rerender(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 2, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )
    expect(scroller.scrollTop).toBe(0)
  })

  it('rejects a reply whose page or source digest does not match the request', async () => {
    vi.mocked(translateReaderPage)
      .mockResolvedValueOnce({ ...SAMPLE_PAGE, page: 2 })
      .mockResolvedValueOnce({ ...SAMPLE_PAGE, source_sha256: 'f'.repeat(64) })
      .mockResolvedValueOnce({
        ...SAMPLE_PAGE,
        blocks: null as unknown as ReaderPageTranslation['blocks'],
      })

    const { unmount } = render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )

    // 1. Mismatched page
    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(
      await screen.findByText('返回的译文与这份原文的页码或版本不符，未显示。'),
    ).toBeInTheDocument()
    expect(screen.queryByText('1. 引言')).not.toBeInTheDocument()

    // 2. Mismatched source_sha256
    fireEvent.click(screen.getByRole('button', { name: '重新尝试' }))
    expect(
      await screen.findByText('返回的译文与这份原文的页码或版本不符，未显示。'),
    ).toBeInTheDocument()
    expect(screen.queryByText('1. 引言')).not.toBeInTheDocument()

    // 3. Invalid blocks payload
    fireEvent.click(screen.getByRole('button', { name: '重新尝试' }))
    expect(
      await screen.findByText('返回的译文与这份原文的页码或版本不符，未显示。'),
    ).toBeInTheDocument()
    expect(screen.queryByText('1. 引言')).not.toBeInTheDocument()

    // Ensure rejected responses were never cached
    unmount()
    render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )
    expect(screen.queryByText('1. 引言')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /翻译第 1 页/ })).toBeInTheDocument()
  })

  it('asks about an exact DOM selection within one block and rejects cross-block selection', async () => {
    vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)
    const onAskBlock = vi.fn()

    render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
        onAskBlock={onAskBlock}
      />,
    )

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    const proseText = await screen.findByText('快照式光谱成像可在单次曝光中捕获三维光谱数据立方体。')
    const headingText = screen.getByText('1. 引言')

    // 1. Select an exact phrase inside the prose block
    const range = document.createRange()
    const textNode = proseText.firstChild!
    range.setStart(textNode, 0)
    range.setEnd(textNode, 7) // '快照式光谱成像'
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    act(() => {
      document.dispatchEvent(new Event('selectionchange'))
    })

    const proseArticle = screen.getByRole('article', { name: /快照式光谱成像/ })
    const askSelectionBtn = within(proseArticle).getByRole('button', { name: '问选句' })
    expect(askSelectionBtn).toBeInTheDocument()

    // pointerDown prevents collapsing the browser selection before click
    const pointerDownEvent = new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
    askSelectionBtn.dispatchEvent(pointerDownEvent)
    expect(pointerDownEvent.defaultPrevented).toBe(true)

    fireEvent.click(askSelectionBtn)
    expect(onAskBlock).toHaveBeenCalledTimes(1)
    expect(onAskBlock).toHaveBeenCalledWith(
      SAMPLE_PAGE.blocks[1],
      1,
      SAMPLE_PAGE.layout_digest,
      '快照式光谱成像',
    )

    // 2. Cross-block selection shows guidance and reverts button label to '提问'
    const crossRange = document.createRange()
    crossRange.setStart(headingText.firstChild!, 0)
    crossRange.setEnd(textNode, 5)
    selection.removeAllRanges()
    selection.addRange(crossRange)
    act(() => {
      document.dispatchEvent(new Event('selectionchange'))
    })

    expect(screen.getByText('请在同一段译文内选择要提问的句子。')).toBeInTheDocument()
    expect(within(proseArticle).queryByRole('button', { name: '问选句' })).not.toBeInTheDocument()
    selection.removeAllRanges()
  })

  it('translated blocks expose their text, not a locate label, to assistive tech', async () => {
    vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)

    const { container } = render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
        canTranslate
      />,
    )

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(await screen.findByText('1. 引言')).toBeInTheDocument()

    // Blocks are semantic articles named by their text content, never nested role="button"
    const proseArticle = screen.getByRole('article', { name: /快照式光谱成像/ })
    expect(proseArticle).toHaveAttribute('data-block-index', '1')
    expect(proseArticle).not.toHaveAttribute('role', 'button')
    expect(container.querySelectorAll('.bilingual-block[role="button"]')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /定位第 1 页/ })).not.toBeInTheDocument()
  })

  it('lightbox traps focus and restores it to the inspect button', async () => {
    const user = userEvent.setup()
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D)
    const mockPdfDoc = {
      getPage: vi.fn(async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
        cleanup: vi.fn(),
      })),
    } as unknown as import('pdfjs-dist').PDFDocumentProxy

    try {
      vi.mocked(translateReaderPage).mockResolvedValueOnce(SAMPLE_PAGE)

      render(
        <ReaderTranslationPane
          runId="r1"
          documentId="doc-1"
          pdfDoc={mockPdfDoc}
          pageLocation={{ page: 1, total: 4, sourceSha256: DIGEST }}
          canTranslate
        />,
      )

      await user.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
      const inspectBtn = await screen.findByRole('button', { name: '放大查看公式原貌' })
      inspectBtn.focus()
      expect(document.activeElement).toBe(inspectBtn)

      await user.click(inspectBtn)
      const dialog = screen.getByRole('dialog', { name: '放大查看第 1 页公式' })
      const closeBtn = within(dialog).getByRole('button', { name: '关闭放大检视' })
      expect(document.activeElement).toBe(closeBtn)

      // Tab stays trapped inside the lightbox dialog
      await user.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)

      // Pressing Escape closes the lightbox and returns focus to the inspect button
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog', { name: '放大查看第 1 页公式' })).not.toBeInTheDocument()
      expect(document.activeElement).toBe(inspectBtn)
    } finally {
      getContextSpy.mockRestore()
    }
  })

  it('provides prev/next page buttons in the translation bar with boundary disabling', () => {
    const onRequestPage = vi.fn()
    const { rerender } = render(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 1, total: 3, sourceSha256: DIGEST }}
        canTranslate
        onRequestPage={onRequestPage}
      />,
    )

    const prev = screen.getByRole('button', { name: '上一页' })
    const next = screen.getByRole('button', { name: '下一页' })
    expect(prev).toBeDisabled()
    expect(next).toBeEnabled()

    fireEvent.click(next)
    expect(onRequestPage).toHaveBeenCalledWith(2)

    rerender(
      <ReaderTranslationPane
        runId="r1"
        documentId="doc-1"
        pdfDoc={null}
        pageLocation={{ page: 3, total: 3, sourceSha256: DIGEST }}
        canTranslate
        onRequestPage={onRequestPage}
      />,
    )
    expect(screen.getByRole('button', { name: '上一页' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: '上一页' }))
    expect(onRequestPage).toHaveBeenLastCalledWith(2)
  })
})
