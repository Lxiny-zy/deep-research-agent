import type { RunDetail, RunTemplateInfo } from '../types'

const HSI_INTENTS = new Set([
  'literature_review',
  'method_comparison',
  'benchmark_survey',
  'reproducibility_check',
  'dataset_discovery',
])

export function runIncludesHsiTables(
  intent: RunDetail['intent'] | undefined,
  workflowName?: string | null,
  templateKey?: string | null,
  domainProfile?: RunTemplateInfo['domain_profile'],
): boolean {
  // 领域档案在建任务时判定并冻结，是当前唯一的产品入口；其余规则只为历史任务保留。
  if (domainProfile === 'hsi') return true
  const effectiveWorkflow = intent?.execution_policy?.workflow || workflowName || ''
  if (effectiveWorkflow === 'hsi_review') return true
  if (templateKey && templateKey !== 'autoResearch') return false
  if (effectiveWorkflow) return false
  return Boolean(
    intent && (HSI_INTENTS.has(intent.intent) || intent.intent.startsWith('hsi_')),
  )
}
