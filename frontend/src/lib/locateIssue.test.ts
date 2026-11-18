import { afterEach, expect, it, vi } from 'vitest'
import { findIssueBlock, issueParts, plainRun, revealIssue } from './locateIssue'

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

it('separates the reason from the paragraph excerpt in both backend formats', () => {
  expect(
    issueParts('第 12 行：所选摘录缺少对应句中的数值（深度展开网络在 CAVE 数据集上取得了更高的峰值信噪比）'),
  ).toEqual({
    reason: '所选摘录缺少对应句中的数值',
    excerpt: '深度展开网络在 CAVE 数据集上取得了更高的峰值信噪比',
  })
  expect(issueParts('以「在 KAIST 数据集上」开头的段落：数值没有依据')).toEqual({
    reason: '数值没有依据',
    excerpt: '在 KAIST 数据集上',
  })
  // 短括注是原因的一部分，不是摘录。
  expect(issueParts('缺少章节：结论（必需）')).toEqual({ reason: '缺少章节：结论（必需）', excerpt: null })
  expect(issueParts('  PDF 生成失败 ')).toEqual({ reason: 'PDF 生成失败', excerpt: null })
})

it('matches on the longest stretch of plain text, ignoring Markdown marks', () => {
  expect(plainRun('**MST** 在 CAVE 数据集上的峰值信噪比达到 35.18 dB [3]')).toBe(
    '在CAVE数据集上的峰值信噪比达到35.18dB',
  )
  expect(plainRun('$x$ 与 $y$')).toBeNull()
})

it('finds the innermost block holding the excerpt', () => {
  document.body.innerHTML = `
    <div id="report">
      <p>无关的一段文字，讲的是别的内容。</p>
      <ul><li><p id="hit"><strong>MST</strong> 在 CAVE 数据集上的峰值信噪比达到 35.18 dB
        <button>3</button></p></li></ul>
    </div>`
  const root = document.getElementById('report')!
  expect(findIssueBlock(root, '**MST** 在 CAVE 数据集上的峰值信噪比达到 35.18 dB [3]')?.id).toBe('hit')
  expect(findIssueBlock(root, '这一段已经被改写掉了所以找不到')).toBeNull()
})

it('scrolls to the paragraph, moves focus there and clears the mark afterwards', () => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div id="report"><p id="hit">在 CAVE 数据集上的峰值信噪比达到 35.18 dB</p></div>'
  const hit = document.getElementById('hit')!
  hit.scrollIntoView = vi.fn()

  expect(revealIssue(document.getElementById('report'), '在 CAVE 数据集上的峰值信噪比')).toBe(true)
  expect(hit.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
  expect(document.activeElement).toBe(hit)
  expect(hit).toHaveClass('is-located')
  vi.advanceTimersByTime(3000)
  expect(hit).not.toHaveClass('is-located')

  expect(revealIssue(document.getElementById('report'), '正文里并不存在的另外一段话')).toBe(false)
  expect(revealIssue(null, '在 CAVE 数据集上的峰值信噪比')).toBe(false)
})
