import { beforeEach, describe, expect, it } from 'vitest'
import { loadResearchDraft, saveResearchDraft } from './researchDraft'

const KEY = 'dr_research_draft'

describe('researchDraft', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it('ignores fields from older drafts instead of rejecting the draft', () => {
    // 旧版本把用户自选的编排流程也存进草稿；该选项已取消，字段应被丢弃而不是让草稿失效。
    localStorage.setItem(
      KEY,
      JSON.stringify({
        query: '旧草稿里的问题',
        params: { max_rounds: 2, require_corroboration: true },
        workflow: 'hsi_review',
        project_id: 'p1',
        savedAt: 1,
        context: '',
      }),
    )

    const draft = loadResearchDraft()

    expect(draft).toEqual({
      query: '旧草稿里的问题',
      params: { max_rounds: 2, require_corroboration: true },
      project_id: 'p1',
      savedAt: 1,
      context: '',
    })
    expect(draft).not.toHaveProperty('workflow')
  })

  it('saves only the question, parameters and library project', () => {
    expect(saveResearchDraft({ query: '新的问题', params: { max_rounds: 1 }, project_id: '' })).toBe(
      true,
    )

    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    expect(Object.keys(saved).sort()).toEqual([
      'context',
      'params',
      'project_id',
      'query',
      'savedAt',
    ])
    expect(loadResearchDraft()).toMatchObject({ query: '新的问题', params: { max_rounds: 1 } })
  })
})
