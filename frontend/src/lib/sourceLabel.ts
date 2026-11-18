const FILE_EXTENSION = /\.(pdf|docx?|pptx?|xlsx?|csv|md|txt)$/i

/**
 * 引用列表里的文件名整理成可读标题：去掉扩展名与排序用的数字前缀，下划线还原为空格。
 * 只处理看起来是文件名的标签；正常的文献标题原样返回。悬停时仍可看到原始文件名。
 */
export function readableSourceLabel(label: string): string {
  const text = label.trim()
  if (!FILE_EXTENSION.test(text) || /\s/.test(text.replace(FILE_EXTENSION, '').trim())) return text
  const words = text
    .replace(FILE_EXTENSION, '')
    .replace(/^\d{1,3}[_\-.]+/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : text
}

export interface SourceLocation {
  url: string
  /** 页码优先，其次章节名，再次片段号 */
  text: string
  detail: string
}

export interface SourceGroup {
  title: string
  rawTitle: string
  url: string
  locations: SourceLocation[]
}

/**
 * 附件引用的标签形如「文件名（章节 / 第 N 页 / 片段 K）」，同一篇文献会按片段重复多条。
 * 这里按文献归并：标题只出现一次，各片段收成其下的定位链接。没有括注的来源各自成组。
 */
export function groupSources(sources: { url: string; label: string }[]): SourceGroup[] {
  const groups = new Map<string, SourceGroup>()
  for (const source of sources) {
    const match = source.label.match(/^(.*?)（([^（）]*)）$/)
    const rawTitle = (match ? match[1] : source.label).trim() || source.label
    let group = groups.get(rawTitle)
    if (!group) {
      group = { title: readableSourceLabel(rawTitle), rawTitle, url: source.url, locations: [] }
      groups.set(rawTitle, group)
    }
    if (!match) continue
    const parts = match[2].split(' / ').map((part) => part.trim()).filter(Boolean)
    const page = parts.find((part) => /^第\s*[\d\-–]+\s*页$/.test(part))
    const text = page ?? parts.find((part) => /^片段/.test(part)) ?? parts[0] ?? '原文'
    // 同一页被引用多次时只列一次，链接指向首次引用的片段
    if (group.locations.some((location) => location.text === text)) continue
    group.locations.push({ url: source.url, text, detail: match[2] })
  }
  return [...groups.values()]
}
