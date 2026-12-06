import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { explainReaderTerm } from '../api/client'
import PdfWordLookup from './PdfWordLookup'

vi.mock('../api/client', () => ({ explainReaderTerm: vi.fn() }))
vi.mock('../lib/readerWordLookup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/readerWordLookup')>()
  return { ...actual, lookupReaderEntry: vi.fn().mockResolvedValue(null) }
})

it('does not call a model until a missing local entry is explicitly selected', async () => {
  vi.mocked(explainReaderTerm).mockResolvedValue({
    term: 'coded',
    lemma: 'code',
    pos: 'adjective',
    gloss: 'context gloss',
    sentence: 'Contextual sentence translation',
  })
  const scroller = createRef<HTMLDivElement>()
  const { container } = render(
    <div ref={scroller}>
      <div className="pdf-selectable-text">
        <span>The coded aperture modulates the spectral scene before dispersion by a prism.</span>
      </div>
      <PdfWordLookup scroller={scroller} />
    </div>,
  )
  const textNode = container.querySelector('.pdf-selectable-text span')?.firstChild
  expect(textNode).not.toBeNull()
  const range = document.createRange()
  range.setStart(textNode!, 4)
  range.setEnd(textNode!, 9)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  act(() => document.dispatchEvent(new Event('selectionchange')))

  await screen.findByRole('button', { name: '用翻译模型解释本句' })
  expect(explainReaderTerm).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '用翻译模型解释本句' }))

  await screen.findByText('Contextual sentence translation')
  await waitFor(() => expect(explainReaderTerm).toHaveBeenCalledTimes(1))
  expect(explainReaderTerm).toHaveBeenCalledWith(
    {
      term: 'coded',
      context: 'The coded aperture modulates the spectral scene before dispersion by a prism.',
    },
    expect.any(AbortSignal),
  )
})

it('anchors near the selected word rect and dismisses pinned card on outside pointerdown or page turn', async () => {
  vi.mocked(explainReaderTerm).mockResolvedValue({
    term: 'coded',
    lemma: 'code',
    pos: 'adjective',
    gloss: '编码的',
    sentence: '编码孔径在色散前调制光谱场景。',
  })
  const scroller = createRef<HTMLDivElement>()
  const { container, rerender } = render(
    <div className="pdf-viewer" style={{ width: 600, height: 800 }}>
      <div ref={scroller}>
        <div className="pdf-selectable-text">
          <span>The coded aperture modulates the spectral scene.</span>
        </div>
      </div>
      <PdfWordLookup scroller={scroller} currentPage={1} />
    </div>,
  )
  const host = container.querySelector('.pdf-viewer') as HTMLElement
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 600,
    bottom: 800,
    width: 600,
    height: 800,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })

  const textNode = container.querySelector('.pdf-selectable-text span')?.firstChild
  const range = document.createRange()
  range.setStart(textNode!, 4)
  range.setEnd(textNode!, 9)
  Object.defineProperty(range, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: 120,
      top: 210,
      right: 170,
      bottom: 226,
      width: 50,
      height: 16,
      x: 120,
      y: 210,
      toJSON: () => ({}),
    }),
  })
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  act(() => document.dispatchEvent(new Event('selectionchange')))

  const card = await screen.findByRole('status', { name: '本地查词' })
  expect(card).toHaveClass('is-anchored', 'is-below')
  expect(card.style.top).toBe('234px')

  // Pin card by invoking contextual sentence explanation
  fireEvent.click(await screen.findByRole('button', { name: '用翻译模型解释本句' }))
  await screen.findByText('编码孔径在色散前调制光谱场景。')

  // Changing page dismisses even a pinned lookup card
  rerender(
    <div className="pdf-viewer" style={{ width: 600, height: 800 }}>
      <div ref={scroller}>
        <div className="pdf-selectable-text">
          <span>The coded aperture modulates the spectral scene.</span>
        </div>
      </div>
      <PdfWordLookup scroller={scroller} currentPage={2} />
    </div>,
  )
  expect(screen.queryByRole('status', { name: '本地查词' })).not.toBeInTheDocument()
})
