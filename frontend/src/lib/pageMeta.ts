/**
 * 页面目录：顶栏滚动书眉与主导航保持严格同词，内页子路由提供清晰现代学术栏目定位。
 */

export interface PageMeta {
  /** 栏目名：与一级导航严格同词 */
  stage: string
  /** 两位节序编号 */
  section: string
  /** 当前栏目说明，供提示与无障碍朗读 */
  note: string
}

export const PAGE_META = {
  home: { stage: '工作台', section: '01', note: '设定研究命题、任务契约与检索规模，启动可溯源的学术研究任务。' },
  qa: { stage: '学术问答', section: '02', note: '围绕概念、文献与方法细节开展多轮学术问答，回答附原文出处。' },
  run: { stage: '研究报告', section: '03', note: '实时追踪子问题检索、原文逐字核验、查漏补缺与多格式交付。' },
  reader: { stage: '文献精读', section: '04', note: '双栏对照原版 PDF 版面、公式图表与引文定位，逐段精读核查。' },
  history: { stage: '任务记录', section: '05', note: '检索与回溯历史研究记录、核验指标及交付文件，支持随时续问与派生。' },
  library: { stage: '资料库', section: '06', note: '按研究项目归集与管理文献资料，在研究与问答中同权参与核验。' },
  agents: { stage: '角色与模型', section: '07', note: '按职能管理规划、取证、核验、成稿及文献对勘翻译的模型与检索资源。' },
  tools: { stage: '设置', section: '08', note: '配置全局默认模型、并发限额、关键结论双源互证与交付验收标准。' },
} satisfies Record<string, PageMeta>

export type PageKey = keyof typeof PAGE_META

export function pageKey(pathname: string): PageKey {
  if (pathname === '/') return 'home'
  if (pathname.startsWith('/qa')) return 'qa'
  if (pathname.startsWith('/history')) return 'history'
  if (pathname.startsWith('/library')) return 'library'
  if (/^\/runs\/[^/]+\/read/.test(pathname)) return 'reader'
  if (pathname.startsWith('/runs/')) return 'run'
  if (pathname.startsWith('/agents')) return 'agents'
  return 'tools'
}

const ROMAN: [number, string][] = [
  [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
]

function roman(value: number): string {
  let rest = value
  let out = ''
  for (const [n, s] of ROMAN) {
    while (rest >= n) {
      out += s
      rest -= n
    }
  }
  return out
}

/** 期刊式卷期号：卷 = 年份序（2016 起为第 I 卷），期 = 月份。 */
export function issueLabel(date = new Date()): string {
  const volume = Math.max(1, date.getFullYear() - 2015)
  return `Vol. ${roman(volume)} · No. ${date.getMonth() + 1}`
}
