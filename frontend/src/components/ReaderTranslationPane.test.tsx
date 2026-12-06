import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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
    const proseBlock = screen.getByRole('button', { name: /定位第 1 页正文块 2/ })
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

    // Open Optical Comfort popover
    fireEvent.click(screen.getByRole('button', { name: '阅读光学' }))
    expect(screen.getByRole('dialog', { name: '阅读光学与抗疲劳设置' })).toBeInTheDocument()

    // Switch to Warm Sepia -> enables sepia theme & auto soft-glare
    fireEvent.click(screen.getByRole('radio', { name: '暖羊皮护眼' }))
    expect(document.documentElement.dataset.theme).toBe('sepia')
    expect(document.documentElement.dataset.pdfSoftGlare).toBe('true')

    // Switch reading density to relaxed long-read
    fireEvent.click(screen.getByRole('radio', { name: '舒朗长读' }))
    expect(document.documentElement.dataset.readingDensity).toBe('relaxed')

    // Enable Focus Spotlight -> pins first block and marks sheet spotlight-active
    fireEvent.click(screen.getByRole('switch', { name: /当前对勘段聚光降噪/ }))
    const sheet = screen.getByRole('article', { name: '第 1 页对照译文' })
    expect(sheet).toHaveClass('is-spotlight-active')
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[0].box, mode: 'pin' }),
    )

    // Step forward with 'j' and backward with 'k'
    fireEvent.keyDown(document, { key: 'j' })
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[1].box, mode: 'pin' }),
    )
    fireEvent.keyDown(document, { key: 'k' })
    expect(onBlockPin).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, box: SAMPLE_PAGE.blocks[0].box, mode: 'pin' }),
    )
  })

  it('shows retry-after guidance on 429 and retries with force=true', async () => {
    const busy = new ApiError(429, '模型当前繁忙，请稍后再试。')
    busy.retryAfterSeconds = 9
    vi.mocked(translateReaderPage)
      .mockRejectedValueOnce(busy)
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

    fireEvent.click(screen.getAllByRole('button', { name: /翻译第 1 页/ })[0])
    expect(await screen.findByText('模型当前繁忙，请稍后再试。')).toBeInTheDocument()
    expect(screen.getByText(/建议等待约 9 秒后重试/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重新尝试' }))
    expect(await screen.findByText('1. 引言')).toBeInTheDocument()
    expect(translateReaderPage).toHaveBeenLastCalledWith(
      null,
      'upload-1',
      { page: 1, source_sha256: DIGEST, force: true },
      expect.any(AbortSignal),
    )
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
})
