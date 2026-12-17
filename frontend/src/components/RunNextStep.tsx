import { useId, useState } from 'react'
import { issueParts } from '../lib/locateIssue'
import type { DeliverableRegistry, RunStatus, WorkflowState } from '../types'
import MathText from './MathText'
import { AppIcon } from './AppIcon'

import { issueGroups, uniqueIssues, type DisplayIssue, type IssueGroupKey } from '../lib/runIssues'

export type ReviseMode = 'rewrite' | 'research'
const VISIBLE = 3
const QUOTE_LIMIT = 34

interface Props {
  status: RunStatus
  workflow?: WorkflowState | null
  /** 阻断交付的问题（待复核时） */
  issues: string[]
  /** 不阻断交付、在正文里标了〔待核〕的条目 */
  flagged: string[]
  registry?: DeliverableRegistry
  busy?: ReviseMode | null
  error?: string | null
  onRevise?: (mode: ReviseMode) => void
  /** 跳到正文里以这段摘录开头的段落；找不到返回 false */
  onLocate?: (excerpt: string) => boolean
  onShowDeliverables?: () => void
  onReadReport?: () => void
}

export default function RunNextStep({
  status,
  workflow,
  issues,
  flagged,
  registry,
  busy = null,
  error,
  onRevise,
  onLocate,
  onShowDeliverables,
  onReadReport,
}: Props) {
  const [missed, setMissed] = useState<string | null>(null)
  const [selected, setSelected] = useState<IssueGroupKey | null>(null)
  const panelId = useId()
  const review = status === 'needs_review'
  if (!review && !(status === 'done' && flagged.length > 0)) return null

  const visibleIssues = uniqueIssues(review ? issues : flagged)
  const groups = issueGroups(visibleIssues, workflow, registry)
  const displayedCount = groups.reduce((total, group) => total + group.issues.length, 0)
  const activeGroup = groups.find((group) => group.key === selected)
  const environmentOnly = groups.length === 1 && groups[0].key === 'environment'
  const count = (...keys: IssueGroupKey[]) =>
    groups
      .filter((group) => keys.includes(group.key))
      .reduce((total, group) => total + group.issues.length, 0)
  const allowed = registry?.can_retry !== false && Boolean(onRevise)
  const canRewrite = allowed && Boolean(registry?.content_revision?.available)
  const canResearch = allowed && Boolean(registry?.research_continuation?.available)
  const evidenceFirst = workflow?.next_action === 'retrieve' || workflow?.next_action === 'read'
  const renderOnly = review && groups.length > 0 && groups.every((group) => group.key === 'render')
  // 一个主操作：后端判断该先补证据时以补充研究为主，否则修订正文；另一个退为次要。
  const primary: ReviseMode | 'render' | 'environment' | null = !review
    ? null
    : environmentOnly
      ? onShowDeliverables
        ? 'environment'
        : null
      : renderOnly && onShowDeliverables
        ? 'render'
        : canResearch && (evidenceFirst || !canRewrite)
          ? 'research'
          : canRewrite
            ? 'rewrite'
            : null
  const rewriteCount = count('hard', 'rewrite', 'other')
  const evidenceCount = count('evidence')
  const hasFormalFiles = registry?.content_version && registry.items.some(
    (item) => item.available !== false && ['report', 'slides', 'reading'].includes(item.role),
  )

  const lead = environmentOnly
    ? '生成记录显示文档组件不可用。先检查交付环境，已有报告可继续阅读。'
    : !review
      ? `${hasFormalFiles ? '正式文件已生成。' : ''}相关段落在正文中以〔待核〕标出，结论请对照原始来源确认。${canRewrite || canResearch ? '修订或补充研究将在保留当前报告与文件的前提下另建新任务进行。' : ''}`
      : primary === 'rewrite'
        ? '复用已有资料修订正文，不重新检索；原任务和文件保留，修订在新任务里进行。'
        : primary === 'research'
          ? '继续补充检索或补读原文，补上证据缺口；原任务和文件保留，补充在新任务里进行。'
          : primary === 'render'
            ? '正文已通过检查，只是文件没有生成成功，在交付物里重新生成即可。'
            : registry?.content_revision?.reason || '报告或交付尚未通过验收，请查看下面的问题。'

  function locate(issue: string, excerpt: string) {
    setMissed(onLocate?.(excerpt) ? null : issue)
  }

  function item(entry: DisplayIssue | string) {
    const issue = typeof entry === 'string' ? entry : entry.text
    const records = typeof entry === 'string' ? undefined : entry.records
    const { reason, excerpt } = issueParts(issue)
    // 「；所引原文写作 …」是引文，不是问题说明：拆出来单独排，重复的只留一份
    const [head, ...quoted] = reason.split(/[；;]\s*所引原文写作\s*/)
    const core = (part: string) => part.replace(/^\\\[|\\\]$/g, '').trim()
    const originals = [
      ...new Set(
        quoted.map((part) => {
          const text = part.trim()
          // Only unwrap the message's [quote] envelope, never a math delimiter \[…\].
          return (text.startsWith('[') && text.endsWith(']')) ||
            (text.startsWith('「') && text.endsWith('」'))
            ? text.slice(1, -1).trim()
            : text
        }),
      ),
    ]
      .filter(Boolean)
      // 整句引文里已经含有的公式不再单独列一遍
      .filter((part, _, all) => !all.some((other) => other !== part && other.includes(core(part))))
    const quote =
      excerpt && excerpt.length > QUOTE_LIMIT ? `${excerpt.slice(0, QUOTE_LIMIT)}…` : excerpt
    return (
      <li key={issue} className="run-next-item">
        <span className="run-next-reason">
          <MathText text={head} />
        </span>
        {records && (
          <details className="run-next-diagnostic">
            <summary>技术详情 · {records.length} 条原始记录</summary>
            <ul aria-label="原始诊断">
              {records.map((record) => (
                <li key={record}>{record}</li>
              ))}
            </ul>
          </details>
        )}
        {originals.map((original) => (
          <blockquote key={original} className="run-next-original">
            <span>所引原文</span>
            <MathText text={original} />
          </blockquote>
        ))}
        {quote &&
          (onLocate ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm run-next-locate"
              aria-label={`在正文中定位：${quote}`}
              onClick={() => locate(issue, excerpt!)}
            >
              <AppIcon name="target" size={12} aria-hidden="true" />
              <span>「{quote}」</span>
            </button>
          ) : (
            <span className="run-next-quote">「{quote}」</span>
          ))}
        {missed === issue && (
          <span className="run-next-missed" role="status">
            当前正文里没有找到这一段，可能已被改写。
          </span>
        )}
      </li>
    )
  }

  function revise(mode: ReviseMode, main: boolean) {
    const working = busy === mode
    const n = mode === 'rewrite' ? rewriteCount : evidenceCount
    const label =
      mode === 'rewrite'
        ? working
          ? '正在创建修订任务…'
          : review
            ? `修订正文${n > 0 ? `（${n} 项）` : ''}`
            : '修订待核段落'
        : working
          ? '正在继续研究…'
          : `补充研究${n > 0 ? `（${n} 项缺口）` : ''}`
    return (
      <button
        key={mode}
        type="button"
        className={`btn ${main ? 'btn-primary' : 'btn-secondary'} btn-sm`}
        disabled={busy !== null}
        title="将基于当前结果另建新任务执行，原任务与已生成文件保持不变"
        onClick={() => onRevise?.(mode)}
      >
        <AppIcon
          name={working ? 'loader' : mode === 'rewrite' ? 'edit' : 'search'}
          size={13}
          className={working ? 'spin' : ''}
          aria-hidden="true"
        />
        {label}
      </button>
    )
  }

  return (
    <section
      className={`panel run-next ${review ? 'is-review' : 'is-flagged'}${environmentOnly ? ' is-environment' : ''}`}
      aria-labelledby="run-next-title"
    >
      <div className="run-next-head">
        <div className="run-next-summary">
          <span className="panel-kicker">
            {review ? '当前结果 · 需要处理' : '当前结果 · 已完成'}
          </span>
          <h2 id="run-next-title">
            {environmentOnly
              ? '报告已保留，文件生成受阻'
              : review
                ? displayedCount > 0
                  ? `还有 ${displayedCount} 项需要处理`
                  : '报告或交付尚未通过验收'
                : `完成（附 ${displayedCount} 项待核）`}
          </h2>
          <p className="run-next-lead">{lead}</p>
          <div className="run-next-actions">
            {primary === 'environment' && (
              <button type="button" className="btn btn-primary" onClick={onShowDeliverables}>
                <AppIcon name="file" size={15} aria-hidden="true" />
                查看交付文件
              </button>
            )}
            {primary === 'render' && (
              <button type="button" className="btn btn-primary" onClick={onShowDeliverables}>
                <AppIcon name="refresh" size={15} aria-hidden="true" />
                去重新生成文件
              </button>
            )}
            {primary === 'research' && revise('research', true)}
            {primary === 'rewrite' && revise('rewrite', true)}
            {primary === 'research' && canRewrite && revise('rewrite', false)}
            {primary === 'rewrite' && canResearch && revise('research', false)}
            {!review && canRewrite && revise('rewrite', false)}
            {!review && canResearch && revise('research', false)}
            {(canRewrite || canResearch) && (
              <span className="stamp run-next-newtask-note" aria-hidden="true">
                <AppIcon name="branch" size={12} />
                另建新任务 · 保留原稿
              </span>
            )}
            {onReadReport && (
              <button className="btn btn-ghost btn-sm run-next-read" type="button" onClick={onReadReport}>
                阅读报告
                <AppIcon name="chevron-right" size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <aside className="run-next-aside" aria-label="处理范围">
          <span className="run-next-aside-label">
            {environmentOnly ? '受影响格式' : review ? '待处理事项' : '待核事项'}
          </span>
          <div className="run-next-total">
            <b>{String(displayedCount).padStart(2, '0')}</b>
            <span>{environmentOnly ? '种格式' : '项'}</span>
          </div>
          <p>
            {environmentOnly ? '查看生成记录，再决定是否重试。' : '按下方分类查看原因与原文定位。'}
          </p>
        </aside>
      </div>
      {error && (
        <p className="error-text small" role="alert">
          {error}
        </p>
      )}
      {groups.length > 0 && (
        <>
          <div className="run-next-categories" aria-label="问题分类">
            {groups.map((group) => (
              <button
                key={group.key}
                type="button"
                className={`btn btn-secondary btn-sm run-next-category is-${group.key}${activeGroup?.key === group.key ? ' is-selected' : ''}`}
                aria-expanded={activeGroup?.key === group.key}
                aria-controls={`${panelId}-${group.key}`}
                onClick={() => setSelected((value) => (value === group.key ? null : group.key))}
              >
                {group.label}
                <span>{group.issues.length}</span>
                <AppIcon name="chevron-down" size={13} aria-hidden="true" />
              </button>
            ))}
            {activeGroup && (
              <button className="btn btn-ghost btn-sm run-next-collapse" type="button" onClick={() => setSelected(null)}>
                收起详情
              </button>
            )}
          </div>
          <div className="run-next-groups">
            {groups.map((group) => (
              <section
                key={group.key}
                id={`${panelId}-${group.key}`}
                hidden={activeGroup?.key !== group.key}
                className={`run-next-group is-${group.key}`}
              >
                <div className="run-next-group-heading">
                  <h3>{group.label}</h3>
                  <p className="run-next-hint">{group.hint}</p>
                </div>
                <ul aria-label={`${group.label}：${group.issues.length} 项`}>
                  {group.issues.slice(0, VISIBLE).map(item)}
                </ul>
                {group.issues.length > VISIBLE && (
                  <details>
                    <summary>展开其余 {group.issues.length - VISIBLE} 项</summary>
                    <ul aria-label={`${group.label}：其余问题`}>
                      {group.issues.slice(VISIBLE).map(item)}
                    </ul>
                  </details>
                )}
              </section>
            ))}
          </div>
        </>
      )}
      {review && flagged.length > 0 && (
        <details className="run-next-flagged">
          <summary>另有 {uniqueIssues(flagged).length} 项待核，不影响交付</summary>
          <ul aria-label="待核事项">{uniqueIssues(flagged).map(item)}</ul>
        </details>
      )}
    </section>
  )
}
