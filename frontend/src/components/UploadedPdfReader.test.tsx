import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import UploadedPdfReader from './UploadedPdfReader'

vi.mock('./PdfViewer', () => ({
  default: function MockPdfViewer({ documentId }: { documentId: string }) {
    return <div data-testid="mock-uploaded-pdf" data-doc={documentId} />
  },
}))

vi.mock('./ReaderTranslationPane', () => ({
  default: function MockReaderTranslationPane({ documentId }: { documentId: string }) {
    return <div data-testid="mock-translation-pane" data-doc={documentId} />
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
})
