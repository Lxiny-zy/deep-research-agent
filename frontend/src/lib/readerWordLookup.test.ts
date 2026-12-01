import { lookupReaderWord, selectedTerm } from './readerWordLookup'

afterEach(() => vi.unstubAllGlobals())

it('looks up multiword terms locally and ignores long or cross-sentence selections', async () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  expect(await lookupReaderWord(selectedTerm('  Ablation\nStudy  '))).toBe('消融实验')
  expect(selectedTerm('too many words for a short term')).toBe('')
  expect(selectedTerm('Fig. 2.')).toBe('')
  expect(fetcher).not.toHaveBeenCalled()
})

it('loads one static dictionary asset, retries a failed load, and never sends words for misses', async () => {
  const fetcher = vi.fn().mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ ok: true, json: async () => ({ notebook: '笔记本' }) })
  vi.stubGlobal('fetch', fetcher)
  await expect(lookupReaderWord('notebook')).rejects.toThrow('offline')
  expect(await lookupReaderWord('notebook')).toBe('笔记本')
  expect(await lookupReaderWord('constructor')).toBeNull()
  expect(await lookupReaderWord('out-of-vocabulary')).toBeNull()
  expect(fetcher.mock.calls).toEqual([[expect.stringMatching(/reader-words/)], [fetcher.mock.calls[0][0]]])
})
