import { useEffect, useRef, useState } from 'react'
import { AppIcon, type AppIconName } from './AppIcon'
import InfoTip from './InfoTip'
import { formatLabel, humanSize } from '../lib/workbench'
import { fetchDeliverable, getDeliverables, reviseRunContent } from '../api/client'
import { downloadBlob } from '../lib/download'
import { DELIVERABLE_STATUS_META as STATUS_META } from '../lib/deliverableStatus'
import type {
  DeliverableItem,
  DeliverableRegistry,
  DerivedTemplate,
  GateResult,
  GateStatus,
} from '../types'
import { useRenderOperation } from '../hooks/useRenderOperation'
import { GATE_LABEL } from '../lib/gateLabels'

const GATE_HELP: Record<string, string> = {
  provided_corpus: '逐份检查指定文献是否有可用证据，以及正文是否实际引用了每份材料。',
  review_coverage:
    '写作前逐篇检查关键方法等内容是否足以回答本次综述问题，不足时按设置补读相关章节。',
  task_content: '检查是否形成所要求的任务正文。证据摘录仅用于诊断未完成的任务。',
  figure_evidence: '核对节点、关系方向与图注是否有依据；未通过的可选图示不进入报告。',
  prose_evidence: '逐段核对最终表述是否得到所引证据支持；记录绑定最终正文，模型判断仍需人工复核。',
  evidence_quote_length: '每条依据须在长度上限内保留必要条件与归属；超长历史摘录需重新选择并核验。',
  user_requirements:
    '逐项核对用户明确要求的章节、比较对象、表格字段和问题；材料限制必须有依据并在正文说明。',
  table_scope: '检查表格是否完整呈现其声明的分组范围，避免遗漏四分位等必需类别。',
  table_evidence: '表格从已核验发现或统计台账生成，逐格检查数值、单位、实验条件和来源。',
  citation: '正文引用编号必须全部指向已核验来源，并达到本任务的引用下限。',
  scholarly:
    '学术文体（口语化、套话句式、生产过程描述）、摘要不带引用、引用堆砌、重复来源、时效覆盖与局限说明。',
  revision:
    '写作者按质量检查结果返工的次数。修订后仍未获证据支持的段落会从交付稿撤回，并在这里列出原文开头与原因；撤回解决不了的问题也列在这里。',
  markdown: '交付源文件不含裸 HTML、页内锚点与未闭合代码块，保证各格式渲染一致。',
  structure: '任务模板承诺的章节必须齐全；导图结构应完整，避免重复节点和缺失关系。',
  node_evidence: '区分概念、事实与研究问题；逐节点核对事实引用和上下级关系。模型判断仍需人工审阅。',
  length: '篇幅接近模板下限时提示补充，明显不足时需要修订。',
  consistency: 'Word、PDF、HTML 与 Markdown 源的图片数量一致，PDF 可完整抽出正文。',
  slides: '每页都有要点与演讲备注，且没有文字溢出页面的风险。',
  review: '核对同行评审条目的原文锚定、前后一致性、可执行修改建议与评分上限（存在关键缺陷时不超过 6 分）。',
  pdf: 'PDF 能成功生成并通过字形与末段完整性自检。',
  territory: '所有交付物中的地名称谓符合规范。',
  render: '每种承诺的交付格式都成功生成；个别格式失败时其余格式照常交付。',
  analysis: '统计结果沿用本次任务的计算记录；无法检验、配对不明确或输入已变更时明确标注。',
  structured_content: '幻灯片内容与审核后的正文一致，避免修订后仍导出旧稿。',
  research_sufficiency: '已核验的来源数量是否达到本任务要求；不足时可继续检索补充。',
  research_progress: '检索与反思是否完整走完；中途未完成时保留已有证据，并提示继续研究。',
  source_processing: '来源读取或抽取调用失败时如实记录；调用失败不等于该文献没有相关内容。',
  uncited_paragraphs: '含事实陈述却没有引用角标的段落，需补上依据或改写。',
  file_readability: '逐个打开生成的文件，确认格式完好、内容可读取。',
  mindmap_composition: '节点类型比例、标签长度与跨分支关系的构成提示，仅作改进建议。',
}

/** 交付整体结论的措辞：需关注 = 已交付但未完全达到质量要求（部分完成） */
const OVERALL_LABEL: Record<GateStatus, string> = {
  pass: '自动检查通过',
  warn: '部分完成 · 有待改进项',
  fail: '质量验收未通过',
}

function splitIssues(issues: string[]): { hard: string[]; advice: string[] } {
  const advice = issues.filter((issue) => issue.startsWith('（建议）'))
  return {
    hard: issues.filter((issue) => !issue.startsWith('（建议）')),
    advice: advice.map((issue) => issue.replace(/^（建议）/, '')),
  }
}

function isAdvisoryOnlyGate(gate: GateResult): boolean {
  if (gate.status !== 'warn') return false
  if ((gate.flagged?.length ?? 0) > 0 || (gate.unverified?.length ?? 0) > 0) return false
  if (gate.blocking_issues != null) return gate.blocking_issues.length === 0
  const legacy = splitIssues(gate.issues)
  return legacy.hard.length === 0 && (gate.advisories?.length ?? legacy.advice.length) > 0
}

function QualitySummary({ gates }: { gates: GateResult[] }) {
  const passed = gates.filter((gate) => gate.status === 'pass' || isAdvisoryOnlyGate(gate)).length
  const citation = gates.find((gate) => gate.name === 'citation')
  const revision = gates.find((gate) => gate.name === 'revision')
  const used = Number(citation?.metrics?.used ?? NaN)
  const required = Number(citation?.metrics?.required ?? NaN)
  const revisions = Number(revision?.metrics?.revisions ?? NaN)
  // 修订后仍未获证据支持、已从交付稿撤回的段落数；明细列在「写作返工」这道门下面。
  const withdrawn = Number(revision?.metrics?.withdrawn ?? 0)
  return (
    <dl className="run-quality" aria-label="质量概览">
      <div>
        <dt>验收门</dt>
        <dd>
          {passed}/{gates.length} 通过
        </dd>
      </div>
      {Number.isFinite(used) && (
        <div className={Number.isFinite(required) && used < required ? 'is-short' : ''}>
          <dt>已核验引用</dt>
          <dd>
            {used}
            {Number.isFinite(required) && required > 0 && ` / 要求 ${required}`}
          </dd>
        </div>
      )}
      {Number.isFinite(revisions) && (
        <div>
          <dt>写作返工</dt>
          <dd>{revisions} 次</dd>
        </div>
      )}
      {withdrawn > 0 && (
        <div>
          <dt>撤回段落</dt>
          <dd>{withdrawn} 段</dd>
        </div>
      )}
    </dl>
  )
}

/** 「用本结果继续」可生成的交付形式；出现哪些由服务端的 derivation.targets 决定。 */
const DERIVED_LABEL: Record<string, string> = {
  slides: '幻灯片',
  mindmap: '思维导图',
}

const FORMAT_ICON: Record<string, AppIconName> = {
  pdf: 'file',
  docx: 'file',
  html: 'eye',
  md: 'braces',
  pptx: 'presentation',
  png: 'chart',
  xlsx: 'database',
}

function GateRow({ gate }: { gate: GateResult }) {
  const meta = STATUS_META[gate.status]
  const label = GATE_LABEL[gate.name] ?? gate.name
  const legacy = splitIssues(gate.issues)
  const hard =
    gate.blocking_issues != null
      ? [
          ...new Set([
            ...gate.blocking_issues,
            ...(gate.flagged ?? []),
            ...(gate.unverified ?? []),
          ]),
        ]
      : legacy.hard
  const advice = gate.advisories ?? legacy.advice
  const advisoryOnly = isAdvisoryOnlyGate(gate)
  return (
    <li className={`run-gate is-${gate.status}`}>
      <div className="run-gate-head">
        <AppIcon name={meta.icon} size={15} aria-hidden="true" />
        <span className="run-gate-name">
          {label}
          {GATE_HELP[gate.name] && <InfoTip text={GATE_HELP[gate.name]} label={`${label}说明`} />}
        </span>
        <span className="run-gate-status">{advisoryOnly ? '提示' : meta.label}</span>
      </div>
      {hard.length > 0 && (
        <ul className="run-gate-issues">
          {hard.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
      {advice.length > 0 && (
        <ul className="run-gate-issues is-advice" aria-label={`${label}改进建议`}>
          {advice.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
    </li>
  )
}

/**
 * 把取回的交付物放进预览窗口。
 *
 * blob URL 继承本站源，却带不上服务端的 CSP 头；HTML 若直接用 blob 打开，其中的脚本
 * （思维导图的折叠脚本，或将来某次转义疏漏）就能读到本站存储里的 API Key。
 * 所以 HTML 放进不带 allow-same-origin 的沙箱 iframe：脚本可以跑，但处在不透明源里。
 * PDF / PNG 交给浏览器内置查看器，不涉及页面脚本。
 */
function showPreview(popup: Window, item: DeliverableItem, blob: Blob, onError?: (msg: string) => void) {
  if (popup.closed) return
  if (item.mime_type.startsWith('text/html')) {
    void blob
      .text()
      .then((html) => {
        if (popup.closed) return
        const doc = popup.document
        doc.title = item.title
        doc.body.style.margin = '0'
        const frame = doc.createElement('iframe')
        frame.setAttribute('sandbox', 'allow-scripts')
        frame.setAttribute('title', item.title)
        frame.style.cssText = 'border:0;position:fixed;inset:0;width:100%;height:100%'
        frame.srcdoc = html
        doc.body.appendChild(frame)
      })
      .catch(() => {
        if (!popup.closed) popup.close()
        onError?.('预览内容读取失败，请直接下载查看。')
      })
    return
  }
  const url = URL.createObjectURL(new Blob([blob], { type: item.mime_type }))
  if (popup.closed) {
    URL.revokeObjectURL(url)
    return
  }
  popup.location.href = url
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

interface Props {
  sourceVersion?: string
  runId: string
  registry: DeliverableRegistry | undefined
  historicalRegistry?: DeliverableRegistry
  loading: boolean
  error: unknown
  onUpdated?: (registry: DeliverableRegistry) => void
  onReload?: () => void
  onRevisionCreated?: (runId: string) => void
  /**
   * 不能继续生成时是否显示服务端给出的原因。本身就是派生产物的任务（幻灯片、导图）
   * 不需要这句话，由任务页按模板的入口层级关掉；默认显示。
   */
  explainDerivation?: boolean
}

/**
 * 交付物面板：按角色列出每个交付文件（大小、验收状态、下载），附验收门逐项结论。
 * 只对浏览器能原生打开的格式（自包含 HTML / PDF / PNG）提供预览，其余只提供下载。
 * 自包含 HTML 本身不含脚本（思维导图的折叠脚本除外，且不访问网络）。
 *
 * 「用本结果继续」（生成幻灯片、思维导图）也在这里：能否生成、能生成哪几种，完全取自
 * 服务端的 derivation；面板不按任务类型自行判断。
 */
export default function DeliverablesPanel({
  runId,
  registry: current,
  historicalRegistry,
  loading,
  error,
  onUpdated,
  onReload,
  onRevisionCreated,
  sourceVersion,
  explainDerivation = true,
}: Props) {
  const registry = current ?? historicalRegistry
  const historical = !current && Boolean(historicalRegistry)
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const deriveAbortRef = useRef<AbortController | null>(null)
  useEffect(() => () => deriveAbortRef.current?.abort(), [])
  const operation = useRenderOperation(
    loading || !onUpdated ? undefined : runId,
    'delivery',
    async (receipt, _request, signal) => {
      if (!receipt.content_version) throw new Error('渲染回执缺少交付版本，无法安全加载结果。')
      // A saved receipt can refer to a previous publication. Only the current
      // pointer can replace a read-only historical view.
      const updated = historical
        ? await getDeliverables(runId, signal, undefined, undefined, true)
        : await getDeliverables(runId, signal, undefined, receipt.content_version)
      if (historical && (updated.run_id !== runId || updated.content_version !== receipt.content_version)) {
        throw new Error('当前交付版本与操作回执不匹配，请重新读取交付清单。')
      }
      if (!signal.aborted) onUpdated?.(updated)
    },
  )
  const actionBusy = busy !== null || operation.busy

  async function rebuild() {
    if (actionBusy) return
    setActionError(null)
    await operation.start({ kind: 'bundle' })
  }

  async function derive(target: DerivedTemplate) {
    if (!current?.derivation?.available || busy !== null) return
    deriveAbortRef.current?.abort()
    const controller = new AbortController()
    deriveAbortRef.current = controller
    setBusy(`derive-${target}`)
    setActionError(null)
    try {
      const next = await reviseRunContent(
        runId,
        current.derivation.source_version,
        target,
        controller.signal,
      )
      if (!controller.signal.aborted) onRevisionCreated?.(next.run_id)
    } catch (cause) {
      if (controller.signal.aborted) return
      setActionError(cause instanceof Error ? cause.message : '创建任务失败')
      if (cause instanceof Error && 'status' in cause && cause.status === 409) {
        try {
          const refreshed = await getDeliverables(runId, controller.signal, undefined, undefined, true)
          if (!controller.signal.aborted) onUpdated?.(refreshed)
        } catch {
          /* Keep the original error. */
        }
      }
    } finally {
      if (deriveAbortRef.current === controller) deriveAbortRef.current = null
      if (!controller.signal.aborted) setBusy(null)
    }
  }

  const [retryingFormat, setRetryingFormat] = useState<string | null>(null)

  async function retry(format: string) {
    if (!current?.content_version || actionBusy) return
    setActionError(null)
    setRetryingFormat(format)
    try {
      await operation.start({ kind: 'retry', version: current.content_version, format })
    } finally {
      setRetryingFormat(null)
    }
  }

  async function open(item: DeliverableItem, preview: boolean) {
    if (!registry?.content_version || item.available === false) return
    setBusy(item.name)
    setActionError(null)
    // 预览窗口必须在点击的同步阶段打开：等交付物取回（PDF 可能要生成数秒）后再开，
    // 已超出浏览器的用户激活窗口，弹窗会被静默拦截。
    const popup = preview ? window.open('', '_blank') : null
    if (popup) popup.opener = null
    try {
      if (preview && !popup) throw new Error('浏览器拦截了预览窗口，请允许本站弹出窗口后重试')
      const file = await fetchDeliverable(runId, item.name, undefined, registry.content_version)
      if (popup) {
        showPreview(popup, item, file.blob, setActionError)
      } else {
        downloadBlob(file.filename, file.blob)
      }
    } catch (cause) {
      popup?.close()
      setActionError(cause instanceof Error ? cause.message : '下载失败')
    } finally {
      setBusy(null)
    }
  }

  if (loading) {
    return (
      <section className="panel run-deliverables" aria-busy="true">
        <p className="hint run-inline-status">
          <AppIcon name="loader" size={14} className="spin" aria-hidden="true" />
          正在读取已发布的交付清单…
        </p>
      </section>
    )
  }
  if (error || !registry) {
    const unpublished = error instanceof Error && 'code' in error && error.code === 'delivery_unpublished' &&
      (!('status' in error) || error.status === 404)
    return (
      <section className="panel run-deliverables">
        <p className="hint">
          交付物暂不可用：{error instanceof Error ? error.message : '研究尚未完成'}
        </p>
        {unpublished && onUpdated && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={actionBusy}
            onClick={rebuild}
          >
            {operation.busy ? '正在生成…' : '生成交付物'}
          </button>
        )}
        {Boolean(error) && !unpublished && onReload && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onReload}>重新读取交付清单</button>
        )}
        {(actionError || operation.error) && (
          <p className="error-text" role="alert">
            {actionError || operation.error}
            {operation.canReconnect && Boolean(operation.error) && (
              <button
                type="button"
                className="btn btn-outline btn-xs"
                onClick={() => void operation.reconnect()}
                disabled={actionBusy}
              >
                重新连接操作
              </button>
            )}
          </p>
        )}
      </section>
    )
  }
  const overall = STATUS_META[registry.status]
  const primary = registry.items.find((item) => item.name === registry.primary)
  const others = registry.items.filter((item) => item.name !== registry.primary)
  const previewable = (item: DeliverableItem) => ['html', 'pdf', 'png'].includes(item.format)
  const failing = registry.gates.filter(
    (gate) => gate.status !== 'pass' && !isAdvisoryOnlyGate(gate),
  ).length
  const advisoryGates = registry.gates.filter(isAdvisoryOnlyGate).length
  // 只读身份不能新建任务：既不给动作，也不解释为什么不能生成。
  const derivation =
    current?.can_retry !== false && onRevisionCreated ? current?.derivation : undefined
  const derivationTargets = derivation?.available ? derivation.targets : []

  return (
    <section className="panel run-deliverables" aria-labelledby="deliverables-title">
      <div className="panel-header">
        <div>
          <h2 className="panel-title" id="deliverables-title">
            交付物
          </h2>
          <span className="hint">
            {historical
              ? '当前版本尚未发布。以下文件和检查结果来自任务完成时的历史交付版本，仅供查看和下载。'
              : '同一份定稿生成的全部格式，均已经过验收检查'}
          </span>
        </div>
        <span className={`run-verdict is-${registry.status}`}>
          <AppIcon name={overall.icon} size={14} aria-hidden="true" />
          {historical && '历史版本 · '}{OVERALL_LABEL[registry.status]}
        </span>
      </div>
      <QualitySummary gates={registry.gates} />
      <p className="hint" title={registry.content_version}>
        {historical ? '历史交付版本' : '交付版本'} {registry.content_version?.slice(0, 12) ?? '未知（暂不可下载）'}
        {!historical && sourceVersion &&
          registry.input_version &&
          (sourceVersion === registry.input_version
            ? ' · 与当前报告同源'
            : ' · 历史交付，与当前报告源版本不同')}
      </p>
      {historical && onUpdated && (
        <button type="button" className="btn btn-secondary btn-sm" disabled={actionBusy} onClick={rebuild}>
          {operation.busy ? '正在生成…' : '生成当前版本'}
        </button>
      )}
      {operation.busy && (
        <p role="status">正在生成或同步交付文件，请稍候…</p>
      )}
      {/* 继续修订、补充研究统一在任务页顶部的「下一步」里；这里管文件，以及换一种交付形式。 */}
      {derivationTargets.length > 0 && (
        <div
          className="run-primary-file"
          role="group"
          aria-labelledby="derivation-title"
          data-run-derivation
        >
          <span className="run-file-icon" aria-hidden="true">
            <AppIcon name="branch" size={16} />
          </span>
          <div className="run-primary-meta">
            <span className="run-primary-label">
              <span id="derivation-title">用本结果继续</span>{' '}
              <span className="stamp">另建新任务</span>
            </span>
            <span className="hint">
              复用本次已核验的证据与引用另建任务，不重新检索；原任务保持不变。
            </span>
          </div>
          <div className="run-file-actions">
            {derivationTargets.map((target) => (
              <button
                key={target}
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={actionBusy}
                onClick={() => derive(target)}
              >
                {busy === `derive-${target}`
                  ? '正在创建任务…'
                  : `生成${DERIVED_LABEL[target] ?? target}`}
              </button>
            ))}
          </div>
        </div>
      )}
      {explainDerivation && derivation && !derivation.available && derivation.reason && (
        <p className="hint">用本结果继续暂不可用：{derivation.reason}</p>
      )}
      {Boolean(registry.failures?.length) && (
        <ul className="run-file-list" aria-label="未完成的交付格式">
          {registry.failures?.map((failure) => (
            <li className="run-file is-fail" key={failure.format}>
              <span className="run-file-meta">
                <strong>{formatLabel(failure.format)} 未完成</strong>
                <span className="hint">{failure.issues.join('；')}</span>
              </span>
              {!historical && failure.retryable &&
                registry.can_retry !== false &&
                registry.content_version &&
                onUpdated && (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={actionBusy}
                    aria-busy={retryingFormat === failure.format}
                    onClick={() => retry(failure.format)}
                  >
                    {retryingFormat === failure.format
                      ? '正在重新生成…'
                      : `重新生成 ${formatLabel(failure.format)}`}
                  </button>
                )}
            </li>
          ))}
        </ul>
      )}
      {primary && (
        <div className="run-primary-file">
          <span className="run-file-icon is-large" aria-hidden="true">
            <AppIcon name={FORMAT_ICON[primary.format] ?? 'file'} size={22} />
          </span>
          <div className="run-primary-meta">
            <span className="run-primary-label">主交付物</span>
            <strong>{primary.title}</strong>
            <span className="hint">
              {formatLabel(primary.format)} · {humanSize(primary.size)}
              {primary.available === false &&
                ` · 文件不可用：${primary.integrity_error ?? '完整性检查失败'}`}
            </span>
          </div>
          <div className="run-file-actions">
            {previewable(primary) && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={actionBusy || !registry.content_version || primary.available === false}
                onClick={() => open(primary, true)}
              >
                <AppIcon name="eye" size={14} aria-hidden="true" /> 预览
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={actionBusy || !registry.content_version || primary.available === false}
              onClick={() => open(primary, false)}
            >
              <AppIcon
                name={busy === primary.name ? 'loader' : 'download'}
                size={14}
                className={busy === primary.name ? 'spin' : ''}
                aria-hidden="true"
              />
              下载
            </button>
          </div>
        </div>
      )}
      {others.length > 0 && (
        <ul className="run-file-list">
          {others.map((item) => (
            <li key={item.name} className={`run-file-row is-${item.status}`}>
              <span className="run-file-icon" aria-hidden="true">
                <AppIcon name={FORMAT_ICON[item.format] ?? 'file'} size={16} />
              </span>
              <span className="run-file-meta">
                <span className="run-file-title">{item.title}</span>
                <span className="hint">
                  {formatLabel(item.format)} · {humanSize(item.size)}
                  {item.status !== 'pass' && ` · ${STATUS_META[item.status].label}`}
                  {item.available === false &&
                    ` · 文件不可用：${item.integrity_error ?? '完整性检查失败'}`}
                </span>
              </span>
              <span className="run-file-actions">
                {previewable(item) && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm icon-button"
                    aria-label={`预览 ${item.title}`}
                    title="预览"
                    disabled={actionBusy || !registry.content_version || item.available === false}
                    onClick={() => open(item, true)}
                  >
                    <AppIcon name="eye" size={14} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm icon-button"
                  aria-label={`下载 ${item.title}`}
                  title="下载"
                  disabled={actionBusy || !registry.content_version || item.available === false}
                  onClick={() => open(item, false)}
                >
                  <AppIcon
                    name={busy === item.name ? 'loader' : 'download'}
                    size={14}
                    className={busy === item.name ? 'spin' : ''}
                    aria-hidden="true"
                  />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {(actionError || operation.error) && (
        <div className="alert error" role="alert">
          <AppIcon name="circle-x" size={14} aria-hidden="true" /> {actionError || operation.error}
          {operation.canReconnect && Boolean(operation.error) && (
            <button
              type="button"
              className="btn btn-outline btn-xs"
              onClick={() => void operation.reconnect()}
              disabled={actionBusy}
            >
              重新连接操作
            </button>
          )}
        </div>
      )}
      <details className="run-gates" open={registry.status !== 'pass' || failing > 0}>
        <summary>
          <AppIcon name="chevron-right" size={14} aria-hidden="true" />
          验收门明细（{registry.gates.length} 项）
          {failing > 0 ? (
            <span className="badge warning">{failing} 项需处理</span>
          ) : (
            advisoryGates > 0 && <span className="hint">含排版/文体建议</span>
          )}
        </summary>
        <ul className="run-gate-list">
          {registry.gates.map((gate) => (
            <GateRow key={gate.name} gate={gate} />
          ))}
        </ul>
      </details>
    </section>
  )
}
