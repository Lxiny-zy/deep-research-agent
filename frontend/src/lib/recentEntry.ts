import { displayReportTitle } from './reportTitle'

/** 侧栏条目不露裸链接：开头的网址收成出处短名（arXiv 编号或域名），其后的要求才是标题。 */
export function recentEntry(query: string): { title: string; source: string } {
  const line = displayReportTitle(query) || '未命名任务'
  const match = line.match(/^(https?:\/\/\S+)\s*(.*)$/)
  if (!match) return { title: line, source: '' }
  const arxiv = match[1].match(/arxiv\.org\/(?:abs|pdf)\/([\w./-]+?)(?:\.pdf)?$/i)
  let source = arxiv ? `arXiv:${arxiv[1]}` : ''
  if (!source) {
    try {
      source = new URL(match[1]).hostname.replace(/^www\./, '')
    } catch {
      source = '链接'
    }
  }
  return match[2] ? { title: match[2], source } : { title: source, source: '' }
}
