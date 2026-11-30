import { useMemo } from 'react'
import { summarizeEvidence } from '../lib/evidence'
import type { Finding } from '../types'
import { AppIcon } from './AppIcon'

/** 报告头部的证据链概览条；报告渲染器到达前的占位也用它，切换时版面不跳。 */
export default function EvidenceOverview({
  findings,
  blockedSources,
}: {
  findings: Finding[]
  blockedSources: number | null
}) {
  const overview = useMemo(() => summarizeEvidence(findings), [findings])
  if (findings.length === 0) return null
  return (
    <div className="evidence-overview" data-testid="evidence-overview">
      <span className="evidence-stat" data-testid="evidence-records">
        <AppIcon name="file-search" size={13} aria-hidden="true" />
        <b>{overview.records}</b> 证据记录
      </span>
      <span className="evidence-stat verified" data-testid="evidence-verbatim">
        <AppIcon name="shield" size={13} aria-hidden="true" />
        <b>{overview.verbatimMatched}</b> 原文匹配
      </span>
      <span className="evidence-stat supported" data-testid="evidence-supported">
        <AppIcon name="check-circle" size={13} aria-hidden="true" />
        <b>{overview.semanticallySupported}</b> 语义支持
      </span>
      <span className="evidence-stat corroborated" data-testid="evidence-corroborated">
        <AppIcon name="merge" size={13} aria-hidden="true" />
        <b>{overview.corroborated}</b> 已交叉印证
      </span>
      <span className="evidence-stat conflicted" data-testid="evidence-conflicted">
        <AppIcon name="alert" size={13} aria-hidden="true" />
        <b>{overview.conflicted}</b> 存在冲突
      </span>
      {blockedSources != null ? (
        <span className="evidence-stat blocked" data-testid="evidence-blocked">
          <AppIcon name="circle-x" size={13} aria-hidden="true" />
          <b>{blockedSources}</b> 来源被拦截
        </span>
      ) : (
        <span className="evidence-note muted small">
          拦截数不可用（本次事件流未含来源策略审计事件）
        </span>
      )}
    </div>
  )
}
