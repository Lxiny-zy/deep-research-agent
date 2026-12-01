import { act, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import PdfWordLookup from './PdfWordLookup'

afterEach(() => {
  vi.unstubAllGlobals()
  document.getSelection()?.removeAllRanges()
})

function Page({ text }: { text: string }) {
  const scroller = useRef<HTMLDivElement>(null)
  return <div ref={scroller}>
    <div className="pdf-selectable-text"><span>{text}</span></div>
    <PdfWordLookup scroller={scroller} />
  </div>
}

function select(text: string, part: string) {
  const node = document.querySelector('.pdf-selectable-text span')!.firstChild!
  expect(node.textContent).toBe(text)
  const start = text.indexOf(part)
  act(() => {
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, start + part.length)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
}

it.each([
  ['the method, which', 'method,', 'method', '方法'],
  ['all results. Then', 'results.', 'results（result）', '结果'],
  ['an (image of', '(image', 'image', '图像'],
  ['the recon-\nstruction step', 'recon-\nstruction', 'recon-struction（reconstruction）', '重建'],
])('shows the lookup for %j with punctuation or a line-break hyphen', async (text, part, shown, meaning) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true, json: async () => ({ forms: {}, words: { method: '方法', result: '结果', image: '图像' } }),
  }))
  render(<Page text={text} />)
  select(text, part)
  const box = await screen.findByRole('status', { name: '本地查词' })
  expect(box).toHaveTextContent(shown)
  await vi.waitFor(() => expect(box).toHaveTextContent(meaning))
})

it('says the word is not in the local list instead of hiding the box', async () => {
  const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ forms: {}, words: {} }) })
  vi.stubGlobal('fetch', fetcher)
  render(<Page text="a quixotic idea" />)
  select('a quixotic idea', 'quixotic')
  const box = await screen.findByRole('status', { name: '本地查词' })
  await vi.waitFor(() => expect(box).toHaveTextContent('本地词表未收录'))
  expect(fetcher.mock.calls.flat().join(' ')).not.toContain('quixotic')
})
