import { describe, expect, it } from 'vitest'
import { groupSources, readableSourceLabel } from './sourceLabel'

describe('readableSourceLabel', () => {
  it('turns an uploaded file name into a readable title', () => {
    expect(
      readableSourceLabel('06_multispectral_snapshot_image_registration_using_learned_estimation_.pdf'),
    ).toBe('Multispectral snapshot image registration using learned estimation')
  })

  it('keeps ordinary titles untouched', () => {
    expect(readableSourceLabel('Blind Deconvolution of Anisoplanatic Aberrations')).toBe(
      'Blind Deconvolution of Anisoplanatic Aberrations',
    )
    expect(readableSourceLabel('A survey of CASSI reconstruction.pdf')).toBe(
      'A survey of CASSI reconstruction.pdf',
    )
  })
})

describe('groupSources', () => {
  it('merges fragments of one document and keeps plain sources apart', () => {
    const groups = groupSources([
      { url: 'u1', label: '06_paper_title_.pdf（Abstract / 第 1 页 / 片段 2）' },
      { url: 'u2', label: '06_paper_title_.pdf（II. RELATED WORK / 第 2-7 页 / 片段 6）' },
      { url: 'u3', label: 'Blind Deconvolution of Anisoplanatic Aberrations' },
    ])
    expect(groups.map((group) => group.title)).toEqual([
      'Paper title',
      'Blind Deconvolution of Anisoplanatic Aberrations',
    ])
    expect(groups[0].locations.map((location) => location.text)).toEqual(['第 1 页', '第 2-7 页'])
    expect(groups[1].locations).toEqual([])
  })
})
