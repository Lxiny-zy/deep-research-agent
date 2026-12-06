import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import UploadedPdfReader from './UploadedPdfReader'

vi.mock('./PdfViewer', async () => {
  const { useEffect } = await import('react')
  return {
    default: function MockPdfViewer({
      documentId,
      goToPage,
      onPageLocation,
    }: {
      documentId: string
      goToPage?: { page: number; token: number } | null
      onPageLocation?: (loc: { page: number; total: number; sourceSha256: string }) => void
    }) {
      useEffect(() => {
        onPageLocation?.({ page: 1, total: 3, sourceSha256: 'a'.repeat(64) })
      }, [onPageLocation, documentId])
      return (
        <div
          data-testid="mock-uploaded-pdf"
          data-doc={documentId}
          data-goto-page={goToPage?.page ?? ''}
        />
      )
    },
  }
})

vi.mock('./ReaderTranslationPane', () => ({
  default: function MockReaderTranslationPane({
    documentId,
    pageLocation,
    onBlockPin,
    onRequestPage,
  }: {
    documentId: string
    pageLocation?: { page: number; total: number; sourceSha256: string } | null
    onBlockPin?: (
      region: { page: number; box: [number, number, number, number]; mode: 'pin'; token: number },
      intent: { reveal: boolean },
    ) => void
    onRequestPage?: (page: number) => void
  }) {
    return (
      <div
        data-testid="mock-translation-pane"
        data-doc={documentId}
        data-page={pageLocation?.page ?? ''}
      >
        <button
          type="button"
          onClick={() =>
            onBlockPin?.({ page: 1, box: [0.1, 0.1, 0.5, 0.2], mode: 'pin', token: 1 }, { reveal: false })
          }
        >
          模拟点译段
        </button>
        <button
          type="button"
          onClick={() =>
            onBlockPin?.({ page: 1, box: [0.1, 0.1, 0.5, 0.2], mode: 'pin', token: 2 }, { reveal: true })
          }
        >
          模拟点定位
        </button>
        <button type="button" onClick={() => onRequestPage?.(2)}>
          模拟翻到第 2 页
        </button>
      </div>
    )
  },
}))

describe('UploadedPdfReader', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('renders 1px keyboard-resizable split spine and transfers current PDF to deep reading workbench', () => {
    const onBack = vi.fn()
    const onSelect = vi.fn()
    const onStartDeepRead = vi.fn()

    render(
      <UploadedPdfReader
        documentId="doc-attn"
        documents={[
          { id: 'doc-attn', filename: 'Vaswani_2017.pdf' },
          { id: 'doc-mamba', filename: 'Mamba2_2024.pdf' },
        ]}
        onBack={onBack}
        onSelect={onSelect}
        onStartDeepRead={onStartDeepRead}
      />,
    )

    expect(screen.getByRole('heading', { name: 'PDF 阅读器' })).toBeInTheDocument()
    const divider = screen.getByRole('separator', { name: '调整原文与译文宽度比例' })
    expect(divider).toHaveAttribute('aria-valuenow', '54')

    fireEvent.keyDown(divider, { key: 'ArrowRight' })
    expect(divider).toHaveAttribute('aria-valuenow', '57')
    expect(localStorage.getItem('sr_reader_split_pct')).toBe('57')

    fireEvent.doubleClick(divider)
    expect(divider).toHaveAttribute('aria-valuenow', '54')
    expect(localStorage.getItem('sr_reader_split_pct')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /转入深度精读与问答/ }))
    expect(onStartDeepRead).toHaveBeenCalledWith('doc-attn')
  })

  it('keeps mobile translation view active when pinning without reveal and switches to PDF on explicit locate', () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true })
    try {
      const { container } = render(
        <UploadedPdfReader
          documentId="doc-attn"
          documents={[{ id: 'doc-attn', filename: 'Vaswani_2017.pdf' }]}
          onBack={vi.fn()}
          onSelect={vi.fn()}
        />,
      )

      const layout = container.querySelector('.reader-layout')
      fireEvent.click(screen.getByRole('button', { name: '对照译文', hidden: true }))
      expect(layout).toHaveAttribute('data-mobile-view', 'translation')

      fireEvent.click(screen.getByRole('button', { name: '模拟点译段' }))
      expect(layout).toHaveAttribute('data-mobile-view', 'translation')

      fireEvent.click(screen.getByRole('button', { name: '模拟点定位' }))
      expect(layout).toHaveAttribute('data-mobile-view', 'pdf')
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: originalWidth, configurable: true })
    }
  })

  it('forwards translation page requests to PdfViewer goToPage and updates pageLocation', () => {
    render(
      <UploadedPdfReader
        documentId="doc-attn"
        documents={[{ id: 'doc-attn', filename: 'Vaswani_2017.pdf' }]}
        onBack={vi.fn()}
        onSelect={vi.fn()}
      />,
    )

    expect(screen.getByTestId('mock-translation-pane')).toHaveAttribute('data-page', '1')
    fireEvent.click(screen.getByRole('button', { name: '模拟翻到第 2 页' }))
    expect(screen.getByTestId('mock-translation-pane')).toHaveAttribute('data-page', '2')
    expect(screen.getByTestId('mock-uploaded-pdf')).toHaveAttribute('data-goto-page', '2')
  })

  it('transfer button does what its label says and prevents double clicks while submitting', async () => {
    let finish!: () => void
    const onStartDeepRead = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )

    render(
      <UploadedPdfReader
        documentId="doc-attn"
        documents={[{ id: 'doc-attn', filename: 'Vaswani_2017.pdf' }]}
        onBack={vi.fn()}
        onSelect={vi.fn()}
        onStartDeepRead={onStartDeepRead}
      />,
    )

    const transferBtn = screen.getByRole('button', { name: /转入深度精读与问答/ })
    fireEvent.click(transferBtn)
    expect(onStartDeepRead).toHaveBeenCalledTimes(1)
    expect(onStartDeepRead).toHaveBeenCalledWith('doc-attn')
    expect(transferBtn).toBeDisabled()

    // Second click while pending must be ignored
    fireEvent.click(transferBtn)
    expect(onStartDeepRead).toHaveBeenCalledTimes(1)

    await act(async () => {
      finish()
    })
    expect(transferBtn).toBeEnabled()
  })
})
