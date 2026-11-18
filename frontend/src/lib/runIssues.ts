import type { DeliverableRegistry, WorkflowAction, WorkflowState } from '../types'
import { issueParts } from './locateIssue'

export type IssueGroupKey = 'environment' | 'hard' | 'evidence' | 'rewrite' | 'render' | 'other'
export interface DisplayIssue {
  text: string
  /** Original diagnostics remain available; this projection never edits stored gate records. */
  records?: string[]
  format?: string
}
export interface IssueGroup {
  key: IssueGroupKey
  label: string
  hint: string
  issues: DisplayIssue[]
}
const GROUPS: { key: IssueGroupKey; actions: WorkflowAction[]; label: string; hint: string }[] = [
  {
    key: 'hard',
    actions: ['security'],
    label: '先要解决',
    hint: '涉及引用、数值、来源版本或权限，需先核对具体原因。',
  },
  {
    key: 'evidence',
    actions: ['retrieve', 'read'],
    label: '补证据',
    hint: '继续检索或补读原文，补齐当前材料中的缺口。',
  },
  {
    key: 'rewrite',
    actions: ['rewrite', 'review'],
    label: '改正文',
    hint: '对照已有依据，检查需要修订或复核的段落。',
  },
  {
    key: 'render',
    actions: ['render'],
    label: '重新生成文件',
    hint: '查看失败格式与生成记录，再处理对应文件。',
  },
]
function identity(issue: string): string {
  const line = /^第\s*(\d+)\s*行[：:]/.exec(issue)
  return line ? `${line[1]}:${issueParts(issue).reason}` : issue
}
export function uniqueIssues(issues: string[]): string[] {
  const unique = new Map<string, string>()
  for (const issue of issues) {
    const key = identity(issue)
    const previous = unique.get(key)
    if (!previous || (!issueParts(previous).excerpt && issueParts(issue).excerpt))
      unique.set(key, issue)
  }
  return [...unique.values()]
}

/** Only explicit generation exceptions qualify, never a keyword in the report title. */
const MISSING_MODULE =
  /^生成失败[：:]\s*ModuleNotFoundError:\s*No module named ['"]([\w.]+)['"]\s*$/
const MODULE_LABEL: Record<string, string> = { docx: 'Word 文档生成组件', fitz: 'PDF 文档处理组件' }

export function issueGroups(
  raw: string[],
  workflow?: WorkflowState | null,
  registry?: DeliverableRegistry,
): IssueGroup[] {
  const remaining = new Set(uniqueIssues(raw))
  const environment: DisplayIssue[] = []
  for (const failure of registry?.failures ?? []) {
    const diagnostics = failure.issues.filter((issue) => MISSING_MODULE.test(issue))
    if (!diagnostics.length) continue
    const aliases = new Set(
      diagnostics.flatMap((issue) => [
        issue,
        `${failure.title}：${issue}`,
        `${failure.title}: ${issue}`,
      ]),
    )
    const originals = [...remaining].filter((issue) => aliases.has(issue))
    if (!originals.length) continue
    // A missing promised file is another consequence only for this exact failed format.
    const missing = `缺少承诺的 ${failure.format.toUpperCase()} 交付文件`
    if (remaining.has(missing)) originals.push(missing)
    for (const issue of originals) remaining.delete(issue)
    const modules = [...new Set(diagnostics.map((issue) => MISSING_MODULE.exec(issue)![1]))]
    environment.push({
      format: failure.format,
      records: originals,
      text: `${failure.format.toUpperCase()} 文件生成未完成：生成时缺少${modules.map((name) => MODULE_LABEL[name] ?? `组件 ${name}`).join('、')}`,
    })
  }
  // Bare, unambiguous diagnostics also work before the delivery registry has loaded.
  for (const issue of [...remaining]) {
    const match = MISSING_MODULE.exec(issue)
    if (!match) continue
    remaining.delete(issue)
    environment.push({
      text: `文件生成时缺少${MODULE_LABEL[match[1]] ?? `组件 ${match[1]}`}`,
      records: [issue],
    })
  }
  const items = [...remaining]
  const classified = workflow?.issue_groups
  const kind = new Map<string, IssueGroupKey>()
  for (const group of GROUPS) {
    for (const action of group.actions) {
      for (const issue of classified?.[action] ?? []) {
        const key = identity(issue)
        if (!kind.has(key)) kind.set(key, group.key)
      }
    }
  }
  const groups: IssueGroup[] = GROUPS.map((group) => ({
    key: group.key,
    label: group.label,
    hint: group.hint,
    issues: items
      .filter((issue) => kind.get(identity(issue)) === group.key)
      .map((text) => ({ text })),
  }))
  if (environment.length)
    groups.unshift({
      key: 'environment',
      label: '生成环境',
      hint: '这是最近一次生成留下的失败记录，当前环境是否已恢复需重新检查。',
      issues: environment,
    })
  groups.push({
    key: 'other',
    label: classified ? '其他' : '待处理',
    hint: '查看具体问题，确认下一步处理方式。',
    issues: items.filter((issue) => !kind.has(identity(issue))).map((text) => ({ text })),
  })
  return groups.filter((group) => group.issues.length > 0)
}
