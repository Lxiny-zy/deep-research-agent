import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useEvidenceFocus } from '../hooks/useEvidenceFocus'
import { findingByClaimId, shortHash } from '../lib/evidence'
import { safeHref } from '../lib/safeHref'
import { verificationText } from '../lib/verificationText'
import type { Finding } from '../types'
import { AppIcon } from './AppIcon'
import { Select } from './Select'

// 证据侧栏：正文引用只展示核验绑定记录；读者可主动切换到来源记录浏览。
// 论断 → 逐字 quote（高亮）→ 程序验证徽章 → 内容哈希缩写；
// conflicted 论断额外渲染矛盾 claim 的反向链接。样式沿用 design-system 卡片语言。

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

const SEMANTIC_BADGE: Record<
  Finding['verification']['semantic_status'],
  { label: string; cls: string }
> = {
  not_checked: { label: '语义未检查', cls: 'warning' },
  supported: { label: '语义支持 · 模型判定', cls: 'success' },
  unsupported: { label: '语义不支持 · 模型判定', cls: 'error' },
  uncertain: { label: '语义存疑 · 模型判定', cls: 'warning' },
}

const CORROBORATION_BADGE: Record<
  Finding['verification']['corroboration_status'],
  { label: string; cls: string }
> = {
  not_checked: { label: '交叉印证未检查', cls: 'warning' },
  single_source: { label: '单一来源', cls: 'warning' },
  corroborated: { label: '已交叉印证', cls: 'success' },
  disputed: { label: '来源存在争议', cls: 'error' },
}

function corroborationExplanation(v: Finding['verification']): string {
  const status = v.corroboration_status ?? 'not_checked'
  const sourceCount = Math.max(0, v.independent_source_count ?? 0)
  const fallback =
    status === 'single_source'
      ? '当前只有一个独立来源，尚未达到双源交叉印证要求。'
      : status === 'corroborated'
        ? `该论断已获得 ${sourceCount} 个独立来源支持。`
        : status === 'disputed'
          ? '独立来源对该论断存在分歧，请结合各来源原文复核。'
          : '尚未执行独立来源交叉印证。'
  const reason = v.corroboration_reason?.trim()
  if (status === 'disputed') return fallback
  if (
    !reason ||
    reason === 'no_independent_corroboration' ||
    reason === 'independent_sources_corroborate_claim' ||
    reason === 'contradiction_detected'
  ) {
    return fallback
  }
  return verificationText(reason, fallback)
}

function VerificationBadges({ v }: { v: Finding['verification'] }) {
  const semantic = SEMANTIC_BADGE[v.semantic_status] ?? SEMANTIC_BADGE.not_checked
  const corroborationStatus = v.corroboration_status ?? 'not_checked'
  const corroboration = CORROBORATION_BADGE[corroborationStatus] ?? CORROBORATION_BADGE.not_checked
  const sourceCount = Math.max(0, v.independent_source_count ?? 0)
  return (
    <div className="evidence-badges">
      {v.status === 'verified' ? (
        <span
          className="badge success"
          title={verificationText(v.reason, '摘录已在检索快照中通过归一化比对，不等同事实已证实')}
        >
          <AppIcon name="shield" size={12} aria-hidden="true" /> 原文匹配
        </span>
      ) : (
        <span className="badge warning" title={verificationText(v.reason, '未通过原文核对')}>
          未验证
        </span>
      )}
      <span
        className={`badge ${semantic.cls}`}
        title={verificationText(
          v.semantic_reason,
          v.semantic_status === 'not_checked'
            ? '尚未执行语义支持判断'
            : `模型判定置信度 ${Math.round(v.semantic_confidence * 100)}%`,
        )}
      >
        {semantic.label}
      </span>
      <span className={`badge ${corroboration.cls}`} title={corroborationExplanation(v)}>
        <AppIcon
          name={corroborationStatus === 'disputed' ? 'alert' : 'merge'}
          size={12}
          aria-hidden="true"
        />
        {corroboration.label}
        {corroborationStatus !== 'not_checked' && ` · ${sourceCount} 个独立来源`}
      </span>
      {v.consistency_status === 'conflicted' && (
        <span
          className="badge error"
          title={verificationText(v.contradiction_reason, '来源之间存在分歧')}
        >
          存在冲突
          <span className="sr-only">conflicted</span>
        </span>
      )}
      {v.consistency_status === 'clear' && <span className="badge info">未检测到冲突</span>}
      {v.consistency_status === 'not_checked' && (
        <span
          className="badge warning"
          title={verificationText(v.contradiction_reason, '尚未执行一致性检查')}
        >
          一致性未检查
        </span>
      )}
    </div>
  )
}

function CorroborationLinks({
  finding,
  allFindings,
}: {
  finding: Finding
  allFindings: Finding[]
}) {
  const v = finding.verification
  const status = v.corroboration_status ?? 'not_checked'
  const claimIds = v.corroborates_claim_ids ?? []
  if (status === 'not_checked' && claimIds.length === 0 && !v.corroboration_reason) return null
  if (status === 'disputed' && claimIds.length === 0) return null

  return (
    <div className={`evidence-corroboration ${status}`}>
      <span className="evidence-corroboration-title">
        <AppIcon name={status === 'disputed' ? 'alert' : 'merge'} size={13} aria-hidden="true" />
        {status === 'disputed' ? '存在分歧的来源' : '其他来源的支持情况'}
      </span>
      <span>{corroborationExplanation(v)}</span>
      {claimIds.map((claimId) => {
        const other = findingByClaimId(allFindings, claimId)
        if (!other) {
          return (
            <div className="evidence-corroboration-claim" key={claimId}>
              <span className="muted small">关联论断未包含在当前报告中。</span>
            </div>
          )
        }
        const safeUrl = safeHref(other.source_url)
        const sourceTitle = other.verification.source_title?.trim()
        const sourceLabel = sourceTitle
          ? `${sourceTitle} · ${hostOf(other.source_url)}`
          : hostOf(other.source_url)
        return (
          <div className="evidence-corroboration-claim" key={claimId}>
            <span>{other.statement}</span>
            {safeUrl ? (
              <a
                className="evidence-source"
                href={safeUrl}
                target="_blank"
                rel="noreferrer"
                title={safeUrl}
                aria-label={`打开佐证来源：${sourceLabel}`}
              >
                {sourceLabel}
                <AppIcon name="external" size={11} aria-hidden="true" />
              </a>
            ) : (
              <span className="muted small">{sourceTitle || '本地文档'}</span>
            )}
          </div>
        )
      })}
    </div>
  )
}

function ConflictLinks({ finding, allFindings }: { finding: Finding; allFindings: Finding[] }) {
  const v = finding.verification
  if (v.consistency_status !== 'conflicted' || v.contradicts_claim_ids.length === 0) return null
  return (
    <div className="evidence-conflict">
      <span className="evidence-conflict-title">
        <AppIcon name="alert" size={13} aria-hidden="true" />
        与以下论断矛盾
      </span>
      {v.contradiction_reason && <span>{verificationText(v.contradiction_reason)}</span>}
      {v.contradicts_claim_ids.map((claimId) => {
        const other = findingByClaimId(allFindings, claimId)
        return (
          <div className="evidence-conflict-claim" key={claimId}>
            {other ? (
              <>
                <span>{other.statement}</span>
                {safeHref(other.source_url) ? (
                  <a
                    className="evidence-source"
                    href={safeHref(other.source_url)!}
                    target="_blank"
                    rel="noreferrer"
                    title={safeHref(other.source_url)!}
                  >
                    {hostOf(other.source_url)}
                    <AppIcon name="external" size={11} aria-hidden="true" />
                  </a>
                ) : (
                  <span className="muted small">本地文档</span>
                )}
              </>
            ) : (
              <span className="muted small">关联论断未包含在当前报告中。</span>
            )}
          </div>
        )
      })}
    </div>
  )
}

function highlightedContext(context: string, quote: string): ReactNode {
  if (!quote) return context
  const index = context.indexOf(quote)
  if (index < 0) return context
  return (
    <>
      {context.slice(0, index)}
      <mark>{quote}</mark>
      {context.slice(index + quote.length)}
    </>
  )
}

function EvidenceCard({
  finding,
  allFindings,
  locationLabel,
}: {
  finding: Finding
  allFindings: Finding[]
  locationLabel?: string
}) {
  const verification = finding.verification
  const hash = verification.source_content_hash
  const context = verification.evidence_context?.trim() ?? ''
  const quote = finding.evidence_quote.trim()
  const [copyStatus, setCopyStatus] = useState('')
  const copyTimer = useRef<number | null>(null)
  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
  }, [])
  async function copyEvidence() {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    try {
      await navigator.clipboard.writeText(
        [finding.statement, quote, finding.source_url].filter(Boolean).join('\n\n'),
      )
      setCopyStatus('已复制证据与来源')
      copyTimer.current = window.setTimeout(() => setCopyStatus(''), 1800)
    } catch {
      setCopyStatus('复制失败，请重试或手动选择文本')
      copyTimer.current = window.setTimeout(() => setCopyStatus(''), 3200)
    }
  }
  return (
    <article className="evidence-card">
      {locationLabel && <p className="muted small">{locationLabel}</p>}
      {context ? (
        <figure className="evidence-context verbatim-quote">
          <figcaption>
            <span>{quote && !context.includes(quote) ? '完整原文摘录' : '检索快照上下文'}</span>
            <small>程序截取</small>
          </figcaption>
          <blockquote cite={finding.source_url}>
            {highlightedContext(quote && !context.includes(quote) ? quote : context, quote)}
          </blockquote>
        </figure>
      ) : (
        <figure className="evidence-context verbatim-quote legacy">
          <figcaption>
            <span>{verification.status === 'verified' ? '已验证摘录' : '未验证摘录'}</span>
            <small>旧记录未保存上下文</small>
          </figcaption>
          <blockquote cite={finding.source_url}>{quote || '未记录原文摘录'}</blockquote>
        </figure>
      )}
      <p className="evidence-claim">{finding.statement}</p>
      {(verification.quantity_label ||
        verification.conditions_label ||
        (verification.quantity_status && verification.quantity_status !== 'not_applicable')) && (
        <div className="evidence-structured-facts">
          {verification.quantity_label && (
            <p>
              <strong>数值：</strong>
              {verification.quantity_label}
            </p>
          )}
          {verification.conditions_label && (
            <p>
              <strong>成立条件：</strong>
              {verification.conditions_label}
            </p>
          )}
          {verification.quantity_status && verification.quantity_status !== 'not_applicable' && (
            <p className="muted small">
              <strong>数值校验：</strong>
              {verification.quantity_status === 'verified' ? '已在原文中核对' : '未通过原文核对'}
              {verification.quantity_reason &&
                `（${verificationText(verification.quantity_reason)}）`}
            </p>
          )}
        </div>
      )}
      <VerificationBadges v={verification} />
      <details className="verification-details">
        <summary>
          验证详情
          <AppIcon name="chevron-down" size={14} aria-hidden="true" />
        </summary>
        <dl>
          <dt>原文核对</dt>
          <dd>
            {verificationText(
              verification.reason,
              verification.status === 'verified'
                ? '摘录已匹配检索快照，不等同事实已证实。'
                : '未通过原文核对。',
            )}
          </dd>
          <dt>语义判断</dt>
          <dd>
            模型结果：
            {verificationText(
              verification.semantic_reason,
              (SEMANTIC_BADGE[verification.semantic_status] ?? SEMANTIC_BADGE.not_checked).label,
            )}
          </dd>
          {verification.semantic_status !== 'not_checked' && (
            <>
              <dt>模型置信度</dt>
              <dd>{Math.round(verification.semantic_confidence * 100)}%</dd>
            </>
          )}
          <dt>交叉印证</dt>
          <dd>详情：{corroborationExplanation(verification)}</dd>
          {verification.contradiction_reason && (
            <>
              <dt>一致性说明</dt>
              <dd>详情：{verificationText(verification.contradiction_reason)}</dd>
            </>
          )}
          {hash && (
            <>
              <dt>快照指纹</dt>
              <dd>
                <code>{hash}</code>
              </dd>
            </>
          )}
        </dl>
      </details>
      {hash && (
        <span className="evidence-hash" title={`检索快照内容哈希：${hash}`}>
          <AppIcon name="braces" size={12} aria-hidden="true" />
          hash {shortHash(hash)}…
        </span>
      )}
      <CorroborationLinks finding={finding} allFindings={allFindings} />
      <ConflictLinks finding={finding} allFindings={allFindings} />
      <div className="evidence-copy-row">
        <button type="button" className="btn btn-ghost btn-sm" onClick={copyEvidence}>
          <AppIcon
            name={copyStatus.startsWith('已') ? 'check' : 'copy'}
            size={14}
            aria-hidden="true"
          />
          复制证据
        </button>
        <span role="status">{copyStatus}</span>
      </div>
    </article>
  )
}

export default function EvidencePanel({
  id,
  citation,
  displayCitation,
  referenceUrl,
  selectedLocationCount,
  selectionScope,
  reviewNote,
  missingEvidence = 0,
  onShowAll,
  url,
  findings,
  allFindings,
  onClose,
  returnFocus,
  sources,
  onSelect,
  portalTarget,
}: {
  id: string
  citation: number
  displayCitation?: number
  referenceUrl?: string
  selectedLocationCount?: number
  selectionScope?:
    | 'reviewed_unit'
    | 'source_location'
    | 'unused_location'
    | 'unbound'
    | 'fulltext_review'
  reviewNote?: string
  missingEvidence?: number
  onShowAll?: () => void
  url: string
  findings: Finding[]
  allFindings: Finding[]
  onClose: () => void
  returnFocus?: () => HTMLElement | null
  sources: { n: number; url: string; label?: string }[]
  onSelect: (citation: number) => void
  /** 宽屏三栏模式下挂载至右栏原位槽位，彻底消除固定浮层挤压与横跳 */
  portalTarget?: HTMLElement | null
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const ignoreCloseForPopoverRef = useRef(false)
  useEffect(() => {
    const markPopoverClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('.ui-select-popover')) {
        ignoreCloseForPopoverRef.current = true
        queueMicrotask(() => {
          ignoreCloseForPopoverRef.current = false
        })
      }
    }
    document.addEventListener('click', markPopoverClick, true)
    return () => document.removeEventListener('click', markPopoverClick, true)
  }, [])
  const dialogRef = useEvidenceFocus(() => {
    if (ignoreCloseForPopoverRef.current) return
    onClose()
  }, returnFocus)
  const sourceIndex = sources.findIndex((source) => source.n === citation)
  const sourceTitle = findings.find((finding) => finding.verification.source_title)?.verification
    .source_title
  const inlineRail = Boolean(portalTarget)

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }, [citation, url])

  function locateCitationInProse() {
    const trigger = returnFocus?.()
    if (!trigger || !trigger.isConnected) return
    trigger.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
    trigger.focus({ preventScroll: true })
    trigger.classList.add('is-located-flash')
    window.setTimeout(() => trigger.classList.remove('is-located-flash'), 1200)
  }

  const snapshotFootnote = `${
    selectionScope === 'fulltext_review'
      ? '核查范围为本次取得的全文文本，来源更新后需要重新核查。'
      : '展示检索快照上下文，不等同完整网页正文或事实已获证实。'
  }${
    findings.length > 1 && (!selectionScope || selectionScope === 'source_location')
      ? ` 当前引用按来源关联（共 ${findings.length} 条记录）。`
      : ''
  }`

  const drawerNode = (
    <aside
      ref={dialogRef}
      tabIndex={-1}
      id={id}
      className={`evidence-drawer${inlineRail ? ' is-inline-rail' : ''}`}
      role="dialog"
      aria-modal="false"
      aria-label={`引用 ${displayCitation ?? citation} 的证据`}
    >
      <div className="evidence-drawer-inner">
        <div className="evidence-drawer-head" aria-live="polite">
          <div className="evidence-head-top">
            <div className="evidence-drawer-title">
              <span className="cite-ref inert">[{displayCitation ?? citation}]</span>
              {safeHref(referenceUrl || url) ? (
                <a
                  className="evidence-source evidence-head-domain"
                  href={safeHref(referenceUrl || url)!}
                  target="_blank"
                  rel="noreferrer"
                  title={safeHref(referenceUrl || url)!}
                >
                  <span className="evidence-source-host">{hostOf(referenceUrl || url)}</span>
                  <AppIcon name="external" size={12} aria-hidden="true" />
                </a>
              ) : (
                <span className="evidence-head-domain muted small">本地文档</span>
              )}
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm icon-button"
              onClick={onClose}
              aria-label="关闭证据侧栏"
              title="关闭证据侧栏"
            >
              <AppIcon name="x" size={14} aria-hidden="true" />
            </button>
          </div>
          {sourceTitle && (
            <strong className="evidence-source-title" title={sourceTitle}>
              {sourceTitle}
            </strong>
          )}
          <div className="evidence-head-sub">
            <p className="evidence-verse muted small">不独知其然，亦问其所据。</p>
            {returnFocus && (
              <button
                type="button"
                className="btn btn-ghost btn-sm evidence-locate-btn"
                onClick={locateCitationInProse}
                title="定位正文引用位置"
              >
                <AppIcon name="undo" size={13} aria-hidden="true" />
                定位正文引用
              </button>
            )}
          </div>
        </div>
        <div className="evidence-navigation">
          <button
            type="button"
            className="btn btn-ghost btn-sm icon-button"
            title="上一个来源"
            aria-label="上一个来源"
            disabled={sourceIndex <= 0}
            onClick={() => onSelect(sources[sourceIndex - 1].n)}
          >
            <AppIcon name="arrow-left" size={15} aria-hidden="true" />
          </button>
          <Select
            size="sm"
            className="evidence-source-select"
            aria-label="引用来源"
            menuMinWidth={280}
            align="end"
            value={citation}
            onChange={(event) => onSelect(Number(event.target.value))}
          >
            {sources.map((source) => (
              <option key={source.n} value={source.n}>
                {source.label || `[${source.n}] ${hostOf(source.url)}`}
              </option>
            ))}
          </Select>
          <button
            type="button"
            className="btn btn-ghost btn-sm icon-button"
            title="下一个来源"
            aria-label="下一个来源"
            disabled={sourceIndex >= sources.length - 1}
            onClick={() => onSelect(sources[sourceIndex + 1].n)}
          >
            <AppIcon name="arrow-right" size={15} aria-hidden="true" />
          </button>
          <span className="tabular">
            {sourceIndex + 1} / {sources.length}
          </span>
        </div>
        <div className="evidence-drawer-body" ref={bodyRef}>
          {reviewNote && <p className="evidence-review-note">{reviewNote}</p>}
          {selectionScope === 'unbound' && (
            <p className="muted small">未绑定依据：本句没有可用的核验绑定记录。</p>
          )}
          {selectionScope === 'source_location' && (
            <p className="muted small">正在浏览来源记录；这些记录不代表本句的核验依据。</p>
          )}
          {selectionScope === 'reviewed_unit' && !reviewNote && (
            <p className="muted small">已按这段内容的核验记录筛选摘录。</p>
          )}
          {missingEvidence > 0 && (
            <p className="muted small">部分核验摘录尚未加载，未用其他记录替代。</p>
          )}
          {onShowAll && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onShowAll}>
              查看这些位置的全部记录
            </button>
          )}
          {selectedLocationCount != null && selectedLocationCount > 1 && (
            <p className="muted small">本处引用关联 {selectedLocationCount} 处原文位置。</p>
          )}
          {findings.length === 0 ? (
            <p className="muted small">
              {selectionScope === 'fulltext_review'
                ? '此判断依据完整文本的核查记录，不以单条摘录证明内容缺失。'
                : selectionScope === 'unused_location'
                  ? '这个位置未被本次内容核验选用。'
                  : selectionScope === 'unbound'
                    ? '可主动浏览来源记录，但不能据此视为本句已获支持。'
                    : selectionScope === 'reviewed_unit'
                      ? '该段核验选用的摘录暂未加载。'
                      : '该来源暂无结构化证据记录。'}
            </p>
          ) : (
            findings.map((f, i) => (
              <EvidenceCard
                // claim_id 是内容哈希，同一句原文可能被多个子问题抽出，须带序号去重
                key={`${f.verification.claim_id || f.source_url}-${i}`}
                finding={f}
                allFindings={allFindings}
                locationLabel={sources.find((source) => source.url === f.source_url)?.label}
              />
            ))
          )}
          <p className="evidence-snapshot-note evidence-footnote">{snapshotFootnote}</p>
        </div>
      </div>
    </aside>
  )

  if (portalTarget) {
    return createPortal(drawerNode, portalTarget)
  }

  return createPortal(<div className="evidence-overlay">{drawerNode}</div>, document.body)
}
