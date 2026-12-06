// 角色行为模板与独立内置角色的中文标签与说明（与后端 BEHAVIORS 及内置角色目录对齐）。
import type { Behavior } from '../types'

export const BEHAVIOR_LABELS: Record<Behavior, string> = {
  plan: '规划',
  research: '检索',
  reflect: '查漏补缺',
  synthesize: '综合',
  critique: '评审',
  research_writer: '课题调研写作',
  survey_writer: '文献综述写作',
  paper_reader: '论文精读',
  peer_reviewer: '论文审稿',
  slide_writer: '汇报幻灯片',
  mindmap_writer: '研究思维导图',
  data_analyst: '数据分析写作',
}

export const BEHAVIOR_HINTS: Record<Behavior, string> = {
  plan: '把研究问题拆解为可独立检索的子问题',
  research: '针对子问题检索学术与公开来源并抽取带逐字出处的发现',
  reflect: '评估证据覆盖缺口，规划查漏补缺子问题',
  synthesize: '把已核验发现综合成带引用的研究报告',
  critique: '对报告做批判性复核，给出改进意见',
  research_writer: '保留课题调研的模板、引用核验和交付流程',
  survey_writer: '保留文献综述的比较结构、证据核验和交付流程',
  paper_reader: '保留论文精读、完整摘要翻译和依据核验流程',
  peer_reviewer: '保留论文审稿、评分和证据核验流程',
  slide_writer: '保留幻灯片结构、依据核验和生成流程',
  mindmap_writer: '保留导图结构、关系核验和生成流程',
  data_analyst: '保留确定性统计计算与图表生成，配置统计解读要求',
}

/** 独立内置角色专属标签与说明（避免 reader_translation 等独立渠道角色被误显示为论文精读）。 */
export const BUILTIN_ROLE_LABELS: Record<string, string> = {
  reader_translation: '文献对勘翻译',
}

export const BUILTIN_ROLE_HINTS: Record<string, string> = {
  reader_translation:
    '双语精读翻译：为 PDF 双栏版面对勘整页翻译与划词语境释义单独绑定模型渠道，不与论文精读报告写作混用',
}

export const BUILTIN_BEHAVIORS: Record<string, Behavior> = {
  planner: 'plan',
  researcher: 'research',
  reflector: 'reflect',
  synthesizer: 'synthesize',
  critic: 'critique',
  research_writer: 'research_writer',
  survey_writer: 'survey_writer',
  paper_reader: 'paper_reader',
  reader_translation: 'paper_reader',
  peer_reviewer: 'peer_reviewer',
  slide_writer: 'slide_writer',
  mindmap_writer: 'mindmap_writer',
  data_analyst: 'data_analyst',
}

export function behaviorLabel(b: string, roleName?: string): string {
  if (roleName && BUILTIN_ROLE_LABELS[roleName]) return BUILTIN_ROLE_LABELS[roleName]
  if (BUILTIN_ROLE_LABELS[b]) return BUILTIN_ROLE_LABELS[b]
  return BEHAVIOR_LABELS[b as Behavior] ?? b
}

export function behaviorHint(b: string, roleName?: string): string {
  if (roleName && BUILTIN_ROLE_HINTS[roleName]) return BUILTIN_ROLE_HINTS[roleName]
  if (BUILTIN_ROLE_HINTS[b]) return BUILTIN_ROLE_HINTS[b]
  return BEHAVIOR_HINTS[b as Behavior] ?? ''
}
