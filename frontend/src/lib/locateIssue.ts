/**
 * 把一条验收问题对应到报告里的那一段。
 *
 * 后端的问题消息有两种带原文的写法：
 *   「第 12 行：原因（段落开头一百字）」  —— prose_review
 *   「以「段落开头」开头的段落：原因」    —— revision
 * 行号指的是 Markdown 源文件，读者看不到；能用来找段落的只有那段摘录。
 * 摘录是 Markdown 源文（带 **、[3]、$…$），页面上是渲染后的文字，
 * 所以只取摘录里最长的一截纯文字去比对。
 */
const LINE_PREFIX = /^(?:第\s*\d+\s*行|节点\s*[^：\s]+)[：:]\s*/
const LEADING_QUOTE = /^以「([^」]{4,})」开头的段落[：:]\s*/
const TRAILING_QUOTE = /[（(]([^（）()]{12,})[）)]\s*$/
const MARKUP = /[[\]*_`$|\\<>#~^{}]+/
const MIN_PLAIN = 8
const MAX_PLAIN = 28

export interface IssueParts {
  /** 去掉行号与摘录后的原因，给人读 */
  reason: string
  /** 问题所在段落的开头原文；没有时为 null */
  excerpt: string | null
}

export function issueParts(issue: string): IssueParts {
  let text = issue.replace(/\s+/g, ' ').trim()
  let excerpt: string | null = null
  const leading = LEADING_QUOTE.exec(text)
  if (leading) {
    excerpt = leading[1]
    text = text.slice(leading[0].length)
  }
  text = text.replace(LINE_PREFIX, '')
  const trailing = TRAILING_QUOTE.exec(text)
  if (trailing && !excerpt) {
    excerpt = trailing[1]
    text = text.slice(0, trailing.index)
  }
  return { reason: text.trim() || issue.trim(), excerpt: excerpt?.trim() || null }
}

/** 摘录里最长的一截不含 Markdown 记号的文字；太短则不足以唯一定位，返回 null。 */
export function plainRun(excerpt: string): string | null {
  const best = excerpt
    .split(MARKUP)
    .map((part) => part.replace(/\s+/g, ''))
    .reduce((longest, part) => (part.length > longest.length ? part : longest), '')
  return best.length >= MIN_PLAIN ? best.slice(0, MAX_PLAIN) : null
}

const BLOCKS = 'p, li, td, th, blockquote, h2, h3, h4, h5'

/** 在报告正文里找包含这段摘录的最小块级元素。 */
export function findIssueBlock(root: ParentNode, excerpt: string): HTMLElement | null {
  const needle = plainRun(excerpt)
  if (!needle) return null
  let match: HTMLElement | null = null
  for (const node of root.querySelectorAll<HTMLElement>(BLOCKS)) {
    if (!(node.textContent ?? '').replace(/\s+/g, '').includes(needle)) continue
    // 列表项里套着段落时两者都命中，取更里面的那个。
    if (!match || match.contains(node)) match = node
  }
  return match
}

const LOCATED_CLASS = 'is-located'
const LOCATED_MS = 2600

/** 滚到该段并短暂标出；找不到返回 false，由调用方告诉用户。 */
export function revealIssue(root: ParentNode | null, excerpt: string): boolean {
  const block = root ? findIssueBlock(root, excerpt) : null
  if (!block) return false
  const reduce =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  block.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' })
  if (!block.hasAttribute('tabindex')) block.setAttribute('tabindex', '-1')
  block.focus({ preventScroll: true })
  block.classList.remove(LOCATED_CLASS)
  // 连续点同一条时要重新播放：先摘掉再读一次布局，动画才会从头开始。
  void block.offsetWidth
  block.classList.add(LOCATED_CLASS)
  window.setTimeout(() => block.classList.remove(LOCATED_CLASS), LOCATED_MS)
  return true
}
