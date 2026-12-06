import type { PageKey } from './pageMeta'

/**
 * 页面题句：一页一句清雅古典骈句，配白话小字导语；
 * 按钮、错误提示、删除确认、核验状态保持直白。
 */
export interface PageVoice {
  verse: string
  /** 引用原句出处说明；原创题句留空 */
  source?: string
}

export const PAGE_VOICE: Record<PageKey, PageVoice> = {
  home: { verse: '半窗晴色，一卷新知。' },
  qa: { verse: '案头有所疑，且向卷中寻。' },
  run: { verse: '一句一出处，存疑且留白。' },
  reader: { verse: '灯下对原文，字字可相照。' },
  history: { verse: '重翻旧页，或见新意。' },
  library: { verse: '收得片纸，留待来日细读。' },
  agents: { verse: '各司其事，彼此相校。' },
  tools: { verse: '先定尺度，再论其余。' },
}
