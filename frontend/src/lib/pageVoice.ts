import type { PageKey } from './pageMeta'

/**
 * 各页面现代学术副题：以清晰克制的方法论短句替代仿古对仗口号。
 */
export interface PageVoice {
  verse: string
  /** 引用原句出处说明；产品现代学术副题默认留空 */
  source?: string
}

export const PAGE_VOICE: Record<PageKey, PageVoice> = {
  home: { verse: '设定研究命题与验收边界，生成句句可溯源的学术成果。' },
  qa: { verse: '围绕概念、方法与实验细节开展带原文出处的学术探讨。' },
  run: { verse: '实时追踪多源取证、逐字核验与定稿交付全过程。' },
  reader: { verse: '对照原版版面、公式图表与核验引文逐段精读核查。' },
  history: { verse: '检索历史任务记录、核验指标与交付文件，随时续问或派生。' },
  library: { verse: '按研究项目归集与管理文献资料，与公开检索同权参与核验。' },
  agents: { verse: '按职能配置规划、取证、核验、成稿与对勘翻译的模型及检索资源。' },
  tools: { verse: '管理全局默认模型、并发限额、关键结论双源互证与交付标准。' },
}
