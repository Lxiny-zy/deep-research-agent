import { describe, expect, it } from 'vitest'
import { findQuote, normalizeForMatch, parsePageHint } from './pdfMatch'

describe('findQuote', () => {
  const pages = [
    ['Introduction', 'Snapshot spectral imaging encodes', 'a scene with a coded aperture.'],
    ['Results', 'The proposed recon-', 'struction reaches 38.4 dB', 'PSNR on CAVE.', 'Table 2'],
  ]

  it('ignores whitespace, case and line-break hyphenation', () => {
    const match = findQuote(pages, 'the proposed reconstruction reaches 38.4 dB PSNR')!
    expect(match.page).toBe(1)
    expect(match.ranges.map((r) => pages[r.page][r.item].slice(r.start, r.end))).toEqual([
      'The proposed recon-',
      'struction reaches 38.4 dB',
      'PSNR',
    ])
  })

  it('rejects a matching prefix when the rest of the quotation is absent', () => {
    const match = findQuote(
      pages,
      'Snapshot spectral imaging encodes a scene with a coded aperture and a disperser in one shot',
    )
    expect(match).toBeNull()
  })

  it('matches CJK text split across text items', () => {
    expect(
      findQuote(
        [['本文提出一种', '深度展开网络，', '用于光谱重建。']],
        '深度展开网络，用于光谱重建',
      ),
    ).toEqual({
      page: 0,
      ranges: [
        { page: 0, item: 1, start: 0, end: 7 },
        { page: 0, item: 2, start: 0, end: 6 },
      ],
    })
  })

  it('returns null when the quote is absent or empty', () => {
    expect(findQuote(pages, 'hyperspectral unmixing with sparse priors')).toBeNull()
    expect(findQuote(pages, '   ')).toBeNull()
  })

  it('normalizes full-width characters', () => {
    expect(normalizeForMatch('ＰＳＮＲ 38.4 dB')).toBe('psnr38.4db')
  })

  it.each(['3.742 × 10^6', '3.742 × 10^{6}', '3.742 × 10⁶'])(
    'locates a preserved scientific exponent across PDF text spans: %s',
    (quote) => {
      const page = ['Table 1', '3.742', ' ×', ' 10', '6', 'next row']
      const match = findQuote([page], quote)!
      expect(match.page).toBe(0)
      expect(match.ranges.map((r) => page[r.item].slice(r.start, r.end))).toEqual([
        '3.742',
        '×',
        '10',
        '6',
      ])
      expect(normalizeForMatch('x^2 + 10^6')).toBe('x^2+10^6')
    },
  )

  it('returns only the quoted characters inside a line with neighboring sentences', () => {
    const line = 'Previous sentence. Target quote here. Next sentence.'
    const quote = 'Target quote here.'
    expect(findQuote([[line]], quote)).toEqual({
      page: 0,
      ranges: [
        { page: 0, item: 0, start: line.indexOf(quote), end: line.indexOf(quote) + quote.length },
      ],
    })
  })

  it.each(['4 × 10^-4', '4 × 10^{−4}', '4 × 10⁻⁴'])(
    'locates a negative scientific exponent without losing the PDF offsets: %s',
    (quote) => {
      const page = ['Learning rate ', '4', ' × ', '10', '−4', ' for training.']
      const match = findQuote([page], quote)!
      expect(match.page).toBe(0)
      expect(match.ranges.map((r) => page[r.item].slice(r.start, r.end))).toEqual([
        '4', '×', '10', '−4',
      ])
      expect(findQuote([['Learning rate 4 × 10', '4']], quote)).toBeNull()
    },
  )

  it('keeps negative and positive values distinct and rejects ambiguous normalized quotes', () => {
    expect(findQuote([['value −0.4']], 'value -0.4')?.page).toBe(0)
    expect(findQuote([['value 0.4']], 'value -0.4')).toBeNull()
    expect(findQuote([['value −0.4'], ['value -0.4']], 'value -0.4')).toBeNull()
  })

  it('keeps character offsets correct for ligatures, composed accents and astral text', () => {
    const line = 'Prefix: 😀 ﬁeld cafe\u0301. Suffix'
    const match = findQuote([[line]], '😀 field café.')!
    expect(line.slice(match.ranges[0].start, match.ranges[0].end)).toBe('😀 ﬁeld cafe\u0301.')
  })

  it('preserves real hyphens and supports hyphenation in a backend quotation', () => {
    const page = ['A cross-', 'spectral recon-', 'struction network.']
    expect(findQuote([page], 'cross-spectral reconstruction network.')?.page).toBe(0)
    expect(findQuote([['A reconstruction network.']], 'recon-\nstruction network.')?.page).toBe(0)
  })

  it('returns ranges on both pages for an entire cross-page quotation', () => {
    expect(
      findQuote(
        [['Before. The entire quote'], ['continues here. After.']],
        'The entire quote continues here.',
      ),
    ).toEqual({
      page: 0,
      ranges: [
        { page: 0, item: 0, start: 8, end: 24 },
        { page: 1, item: 0, start: 0, end: 15 },
      ],
    })
  })

  it('does not jump to the first of several identical occurrences', () => {
    expect(
      findQuote([['A repeated quote.'], ['A repeated quote.']], 'A repeated quote.'),
    ).toBeNull()
    expect(findQuote([['A repeated quote. A repeated quote.']], 'A repeated quote.')).toBeNull()
  })

  it('does not match a conclusion just because it shares the quote ending', () => {
    const quote =
      'However, there are no multispectral stereo databases for training disparity estimation networks available.'
    expect(
      findQuote(
        [['Other content'], ['Our approach differs from disparity estimation networks available.']],
        quote,
      ),
    ).toBeNull()
    expect(
      findQuote(
        [
          [quote],
          ['Other content'],
          ['Our approach differs from disparity estimation networks available.'],
        ],
        quote,
      )?.page,
    ).toBe(0)
  })

  it('uses preferredPage to break ties across repeated occurrences without guessing same-page duplicates', () => {
    const repeated = [
      ['Abstract: PSNR reaches 38.4 dB on the CAVE benchmark.'],
      ['Experiments: PSNR reaches 38.4 dB on the CAVE benchmark.'],
    ]
    expect(findQuote(repeated, 'PSNR reaches 38.4 dB on the CAVE benchmark.')).toBeNull()
    expect(findQuote(repeated, 'PSNR reaches 38.4 dB on the CAVE benchmark.', 1)).toEqual({
      page: 1,
      ranges: [{ page: 1, item: 0, start: 13, end: 56 }],
    })
    expect(
      findQuote(
        [['PSNR reaches 38.4 dB. PSNR reaches 38.4 dB.']],
        'PSNR reaches 38.4 dB.',
        0,
      ),
    ).toBeNull()
  })

  it('locates long direct-mode chunks spanning page headers/footers via distinctive clause anchors', () => {
    const pdfPages = [
      [
        '3.2 Method Overview',
        'Our multi-stage unfolding architecture integrates physical mask priors into each spectral attention head for snapshot imaging.',
        'Specifically, the spectral-wise self-attention branch',
      ],
      [
        'IEEE T-PAMI 2026 — Page 2',
        'models long-range wavelength correlations without spatial pooling artifacts.',
        'Across ten benchmark scenes on KAIST, this design improves reconstruction fidelity by 1.85 dB over prior baselines.',
      ],
    ]
    const directChunk = [
      '## 3.2 Method Overview',
      'Our multi-stage unfolding architecture integrates physical mask priors into each spectral attention head for snapshot imaging.',
      'Specifically, the spectral-wise self-attention branch models long-range wavelength correlations without spatial pooling artifacts.',
      'Across ten benchmark scenes on KAIST, this design improves reconstruction fidelity by 1.85 dB over prior baselines.',
    ].join('\n')

    const match = findQuote(pdfPages, directChunk)!
    expect(match).not.toBeNull()
    expect(match.page).toBe(0)
    expect(new Set(match.ranges.map((range) => range.page))).toEqual(new Set([0, 1]))
  })

  it('parses 1-based page hints from Chinese and English locators while ignoring chunk ids and years', () => {
    expect(parsePageHint('mst.pdf 第 4 页')).toBe(4)
    expect(parsePageHint('报告（实验设置 / 第 12-13 页 / 片段 3）')).toBe(12)
    expect(parsePageHint('Smith et al., pp. 7–8')).toBe(7)
    expect(parsePageHint('Section 2, p. 5')).toBe(5)
    expect(parsePageHint('Page 9')).toBe(9)
    expect(parsePageHint('https://doi.org/10.1/x#p3')).toBe(3)
    expect(parsePageHint('https://example.org/doc.pdf#page=11')).toBe(11)
    expect(parsePageHint('https://workspace.invalid/attachments/aaa?chunk=3', 'Wagadarikar 2008')).toBeNull()
  })
})
