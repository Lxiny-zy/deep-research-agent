/**
 * 页面目录：两字栏目名与页标题分属「栏目 / 篇名」两层，避免刊头眉题与主标题重复。
 */

export interface PageMeta {
  /** 栏目名：两字期刊栏目定位 */
  stage: string
  /** 两位节序编号 */
  section: string
  /** 当前栏目说明，供提示与无障碍朗读 */
  note: string
}

export const PAGE_META = {
  demo: {
    stage: '示范',
    section: '00',
    note: '免登录浏览真实科研课题的原文核验、分歧保留、多智能体编排与多格式交付样张。',
  },
  home: { stage: '立题', section: '01', note: '设定研究命题、任务契约与检索规模，启动可溯源的学术研究任务。' },
  qa: { stage: '研讨', section: '02', note: '围绕概念、文献与方法细节开展多轮学术问答，回答附原文出处。' },
  run: { stage: '求证', section: '03', note: '实时追踪子问题检索、原文逐字核验、查漏补缺与多格式交付。' },
  reader: { stage: '研读', section: '04', note: '双栏对照原版 PDF 版面、公式图表与引文定位，逐段精读核查。' },
  history: { stage: '归档', section: '05', note: '检索与回溯历史研究记录、核验指标及交付文件，支持随时续问与派生。' },
  library: { stage: '文献', section: '06', note: '按研究项目归集与管理文献资料，在研究与问答中同权参与核验。' },
  agents: { stage: '协同', section: '07', note: '按职能管理规划、取证、核验、成稿及文献对勘翻译的模型与检索资源。' },
  tools: { stage: '准则', section: '08', note: '配置全局默认模型、并发限额、关键结论双源互证与交付验收标准。' },
} satisfies Record<string, PageMeta>

export type PageKey = keyof typeof PAGE_META

export function pageKey(pathname: string): PageKey {
  if (pathname === '/demo' || pathname.startsWith('/demo/')) return 'demo'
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
