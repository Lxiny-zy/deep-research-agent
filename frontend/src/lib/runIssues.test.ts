import { describe, expect, it } from 'vitest'
import type { DeliverableRegistry, WorkflowState } from '../types'
import { issueGroups } from './runIssues'

const diagnostic = "生成失败：ModuleNotFoundError: No module named 'docx'"
const title = '快照式成像比较（Word）'
const full = `${title}：${diagnostic}`
const missing = '缺少承诺的 DOCX 交付文件'
const workflow = { issue_groups: { security: [full], rewrite: [diagnostic], render: [missing] } } as WorkflowState
const registry = { failures: [{ title, format: 'docx', issues: [diagnostic], retryable: true }] } as DeliverableRegistry

describe('issueGroups', () => {
  it('groups exact renderer diagnostics and their missing-file consequence without editing records', () => {
    const original = [full, diagnostic, missing]
    const groups = issueGroups(original, workflow, registry)
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe('environment')
    expect(groups[0].issues).toHaveLength(1)
    expect(groups[0].issues[0].records).toEqual(original)
    expect(groups[0].issues[0].text).toContain('生成时缺少Word')
    expect(original).toEqual([full, diagnostic, missing])
  })

  it('does not downgrade content/security problems that merely mention the same module', () => {
    const contentIssue = `第 4 行：引用来源不支持关于 ${diagnostic} 的陈述`
    const security = '来源快照损坏'
    const groups = issueGroups([full, diagnostic, missing, contentIssue, security], {
      issue_groups: { security: [full, security], review: [contentIssue] },
    } as WorkflowState, registry)
    expect(groups.find((g) => g.key === 'environment')?.issues).toHaveLength(1)
    expect(groups.find((g) => g.key === 'hard')?.issues[0].text).toBe(security)
    expect(groups.find((g) => g.key === 'rewrite')?.issues[0].text).toBe(contentIssue)
  })

  it('does not infer a missing file cause without a matching generation record', () => {
    const groups = issueGroups([missing], workflow, registry)
    expect(groups.map((g) => g.key)).toEqual(['render'])
  })
})
