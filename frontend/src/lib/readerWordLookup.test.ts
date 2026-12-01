import { lookupReaderWord, selectedTerm } from './readerWordLookup'

afterEach(() => vi.unstubAllGlobals())

function stubDictionary(words: Record<string, string>, forms: Record<string, string> = {}) {
  const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ forms, words }) })
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

/** A fresh module per test: the static asset promise is cached at module scope. */
async function freshLookup() {
  vi.resetModules()
  return await import('./readerWordLookup')
}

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
    .mockResolvedValue({ ok: true, json: async () => ({ forms: {}, words: { notebook: '笔记本' } }) })
  vi.stubGlobal('fetch', fetcher)
  await expect(lookupReaderWord('notebook')).rejects.toThrow('offline')
  expect(await lookupReaderWord('notebook')).toBe('笔记本')
  expect(await lookupReaderWord('constructor')).toBeNull()
  expect(await lookupReaderWord('out-of-vocabulary')).toBeNull()
  expect(fetcher.mock.calls).toEqual([[expect.stringMatching(/reader-words/)], [fetcher.mock.calls[0][0]]])
})

describe('selection clean-up before lookup', () => {
  it.each([
    ['method,', 'method'], ['results.', 'results'], ['(image', 'image'], ['“images”;', 'images'],
    ['recon-\nstruction', 'recon-struction'], ['recon- struction', 'recon-struction'],
    ['self‐attention', 'self-attention'], ['self‑attention', 'self-attention'],
    ['self‒attention', 'self-attention'], ['self–attention', 'self-attention'],
    ['network’s', "network's"], ['eﬃcient', 'efficient'], ['recon­struction', 'reconstruction'],
    ['Methods', 'Methods'], ['CASSI', 'CASSI'], ['naïve', 'naive'],
  ])('%j becomes %j', (raw, term) => {
    expect(selectedTerm(raw)).toBe(term)
  })

  it.each(['Fig. 2.', '光谱成像', 'x = 3', 'method, and the', '', '...'])('%j is not offered for lookup', raw => {
    expect(selectedTerm(raw)).toBe('')
  })
})

describe('inflected and domain words', () => {
  it.each([
    ['methods', 'method'], ['networks', 'network'], ['images', 'image'], ['results', 'result'],
    ['shows', 'show'], ['using', 'use'], ['studies', 'study'], ['reconstructed', 'reconstruct'],
    ["network's", 'network'], ["networks'", 'network'], ['boxes', 'box'], ['stopped', 'stop'],
    ['running', 'run'], ['larger', 'large'], ['fastest', 'fast'], ['ran', 'run'], ['analyses', 'analysis'],
  ])('%s is found under %s', async (form, headword) => {
    const words = {
      method: '方法', network: '网络', image: '图像', result: '结果', show: '显示', use: '使用', us: '我们',
      study: '研究', reconstruct: '重建', box: '盒子', stop: '停止', run: '跑', large: '大的', fast: '快的',
      analysis: '分析',
    }
    stubDictionary(words, { ran: 'run', analyses: 'analysis' })
    const { lookupReaderEntry } = await freshLookup()
    // A research-term sense (reconstruct) may replace the general one; the headword is what matters.
    expect((await lookupReaderEntry(form))?.headword).toBe(headword)
  })

  it('prefers the exact headword over a stripped form', async () => {
    stubDictionary({ news: '新闻', new: '新的', better: '更好的', bet: '打赌' })
    const { lookupReaderEntry } = await freshLookup()
    expect(await lookupReaderEntry('news')).toEqual({ headword: 'news', text: '新闻' })
    expect(await lookupReaderEntry('better')).toEqual({ headword: 'better', text: '更好的' })
  })

  it('joins a line-break hyphen only when the hyphenated form is unknown', async () => {
    stubDictionary({ construction: '建造', 'well-known': '著名的' })
    const { lookupReaderEntry } = await freshLookup()
    expect(await lookupReaderEntry(selectedTerm('recon-\nstruction'))).toMatchObject({ headword: 'reconstruction' })
    expect(await lookupReaderEntry(selectedTerm('well‐known'))).toEqual({ headword: 'well-known', text: '著名的' })
  })

  it.each([
    ['spectral', /光谱/], ['hyperspectral', /高光谱/], ['aperture', /孔径/], ['compressive', /压缩/],
    ['compressive sensing', /压缩感知/], ['coded apertures', /编码孔径/], ['snapshot', /快照/],
    ['reconstruction', /重建/], ['unfolding', /展开/], ['ablation studies', /消融实验/], ['CASSI', /编码孔径快照光谱成像/],
    ['DOE', /衍射光学元件/], ['PSFs', /点扩散函数/], ['spectra', /光谱/],
  ])('research term %s is local without loading the general dictionary', async (raw, meaning) => {
    const fetcher = stubDictionary({})
    const { lookupReaderEntry } = await freshLookup()
    expect((await lookupReaderEntry(selectedTerm(raw)))?.text).toMatch(meaning)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('reads an acronym only in capitals; the lower-case word keeps its general sense', async () => {
    stubDictionary({ doe: '母鹿' })
    const { lookupReaderEntry } = await freshLookup()
    expect(await lookupReaderEntry('doe')).toEqual({ headword: 'doe', text: '母鹿' })
  })
})
