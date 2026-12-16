import type { PageKey } from './pageMeta'

/**
 * 页面题句（当代科学哲学语态）：一页一句明晰、克制的现代科学哲学短句，配直白导语；
 * 按钮、错误提示、删除确认、核验状态等交互文案始终保持准确直白。
 */
export interface PageVoice {
  verse: string
  /** 引用原句出处说明；原创题句留空 */
  source?: string
}

export const PAGE_VOICE: Record<PageKey, PageVoice> = {
  demo: { verse: '真凭实据经得起开卷细读，每一处引用皆可追溯原典。' },
  home: { verse: '好问题，是照进未知的第一束光。' },
  qa: { verse: '追问不止于答案，而在于答案从何而来。' },
  run: { verse: '证据所及之处落笔，存疑与分歧如实保留。' },
  reader: { verse: '回到原文现场，在字里行间重新发现细节。' },
  history: { verse: '每一次求证的轨迹，都是下一次发现的坐标。' },
  library: { verse: '把散落的文献，沉淀为你可随时调用的实证底座。' },
  agents: { verse: '检索、核验与写作各守边界，彼此制衡。' },
  tools: { verse: '先确立严谨的标尺，再决定研究的速度与边界。' },
}
