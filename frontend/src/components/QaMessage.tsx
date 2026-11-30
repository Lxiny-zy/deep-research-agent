import { memo, useMemo } from 'react'
import QaAnswerBody from './LazyQaAnswerBody'
import QaAvatar from './QaAvatar'
import { verificationText } from '../lib/verificationText'
import { AppIcon } from './AppIcon'
import type { QaEvidence, QaMessage } from '../types'

const THOUGHT_LABEL: Record<string, string> = {
  direct_answer: '直接回答',
  source_context: '原文范围',
  search_query: '检索问题',
  search_status: '附加资料范围',
  rewrite: '检索式',
  model_knowledge: '模型知识',
  skip_search: '跳过检索',
  paper_read: '查阅本论文',
  task_read: '查阅任务材料',
  paper_read_plan: '补读安排',
  evidence_coverage: '待确认内容',
  search_and_verify: '检索与逐字核验',
  citation_check: '引用复核',
  claim_check: '结论依据核对',
  answer_revision: '回答修订',
  conversation_context: '对话上下文',
  model_budget: '本轮模型调用',
  model_requests: '本轮模型调用',
  search_query_plan: '检索规划',
  evidence_verification: '资料核验状态',
  context_selection: '本轮证据范围',
  partial_answer: '保留可核验内容',
}

function formatTurnTimestamp(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${month}.${day} ${hours}:${minutes}`
}

function readPositiveNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** 历史问答仅保留单行轻量耗时/用量摘要，丢弃长思考文本与请求台账卡片 */
function summarizeThoughtTelemetry(thoughts: QaMessage['thoughts']): string | null {
  let durationMs = 0
  let tokens = 0
  const seenDurationCalls = new Set<string>()
  const seenTokenCalls = new Set<string>()

  for (const thought of thoughts) {
    const raw = thought as unknown as Record<string, unknown>
    const topCallId = typeof raw.call_id === 'string' ? raw.call_id : undefined

    const modelCall =
      raw.model_call && typeof raw.model_call === 'object'
        ? (raw.model_call as Record<string, unknown>)
        : null
    if (modelCall) {
      const callId = typeof modelCall.call_id === 'string' ? modelCall.call_id : topCallId
      const callDuration = readPositiveNumber(modelCall, 'duration_ms')
      if (callDuration > 0 && (!callId || !seenDurationCalls.has(callId))) {
        if (callId) seenDurationCalls.add(callId)
        durationMs += callDuration
      }
      const usage =
        modelCall.usage && typeof modelCall.usage === 'object'
          ? (modelCall.usage as Record<string, unknown>)
          : null
      if (usage && (!callId || !seenTokenCalls.has(callId))) {
        const callTokens =
          readPositiveNumber(usage, 'total_tokens') ||
          readPositiveNumber(usage, 'input_tokens') + readPositiveNumber(usage, 'output_tokens') ||
          readPositiveNumber(usage, 'reasoning_tokens')
        if (callTokens > 0) {
          if (callId) seenTokenCalls.add(callId)
          tokens += callTokens
        }
      }
    }

    const llmUsage =
      raw.llm_usage && typeof raw.llm_usage === 'object'
        ? (raw.llm_usage as Record<string, unknown>)
        : null
    if (llmUsage) {
      const callId = typeof llmUsage.call_id === 'string' ? llmUsage.call_id : topCallId
      const usageDuration = readPositiveNumber(llmUsage, 'duration_ms')
      if (usageDuration > 0 && (!callId || !seenDurationCalls.has(callId))) {
        if (callId) seenDurationCalls.add(callId)
        durationMs += usageDuration
      }
      if (!callId || !seenTokenCalls.has(callId)) {
        const usageTokens =
          readPositiveNumber(llmUsage, 'total_tokens') ||
          readPositiveNumber(llmUsage, 'input_tokens') +
            readPositiveNumber(llmUsage, 'output_tokens') ||
          readPositiveNumber(llmUsage, 'reasoning_tokens')
        if (usageTokens > 0) {
          if (callId) seenTokenCalls.add(callId)
          tokens += usageTokens
        }
      }
    }

    const topDuration = readPositiveNumber(raw, 'duration_ms')
    if (
      topDuration > 0 &&
      !modelCall &&
      !llmUsage &&
      (!topCallId || !seenDurationCalls.has(topCallId))
    ) {
      if (topCallId) seenDurationCalls.add(topCallId)
      durationMs += topDuration
    }
  }

  const parts: string[] = []
  if (durationMs > 0) {
    parts.push(`${(durationMs / 1000).toFixed(1)}s`)
  }
  if (tokens > 0) {
    parts.push(`${Math.round(tokens).toLocaleString('en-US')} tok`)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

/**
 * 一轮学术研讨问答。提问栏以研讨命题眉题排印，回答区以典藏手稿与实验札记呈现；
 * 正文引用可直接定位论文原版版面，外部引用打开原始文献链接。
 */
export default memo(function QaMessageView({
  message,
  onLocate,
  onReconnect,
  onRevise,
  revisionPending,
  onStop,
  onResume,
  stopping = false,
  continuationStatus,
  readerReference,
}: {
  message: QaMessage
  onLocate?: (evidence: QaEvidence) => void
  onReconnect?: () => void
  onRevise?: () => void
  revisionPending?: boolean
  onStop?: () => void
  onResume?: () => void
  stopping?: boolean
  continuationStatus?: QaMessage['status']
  readerReference?: string
}) {
  const direct =
    message.request_payload?.answer_mode === 'direct' ||
    message.thoughts.some((thought) => thought.tool === 'direct_answer')
  const searchNotice = message.thoughts.find(
    (thought) => thought.tool === 'search_status',
  )?.observation
  const unresolved = useMemo(
    () =>
      message.thoughts
        .filter((thought) => thought.tool === 'evidence_coverage')
        .flatMap((thought) => thought.unresolved_topics ?? []),
    [message.thoughts],
  )
  const steps = useMemo(
    () =>
      message.thoughts.filter(
        (thought) =>
          ![
            'model_reasoning',
            'model_usage',
            'model_call',
            'model_queue',
            'paper_cache',
            'citation_binding',
            'extraction_audit',
          ].includes(thought.tool),
      ),
    [message.thoughts],
  )
  const binding = useMemo(
    () => message.thoughts.find((thought) => thought.tool === 'citation_binding')?.binding,
    [message.thoughts],
  )
  const turnCode = String(message.position + 1).padStart(2, '0')
  const timestamp = formatTurnTimestamp(message.created_at)
  const isSettled = message.status === 'done' || message.status === 'fallback'
  const telemetrySummary = useMemo(
    () => (isSettled ? summarizeThoughtTelemetry(message.thoughts) : null),
    [isSettled, message.thoughts],
  )

  return (
    <article className="qa-turn" aria-label={`第 ${message.position + 1} 轮问答`}>
      <div className="qa-question">
        <div className="qa-question-rubric" aria-hidden="true">
          <span className="qa-question-index">§ 问 · {turnCode}</span>
          <span className={`qa-mode-stamp ${direct ? 'is-direct' : 'is-verified'}`}>
            {direct ? '直接解答' : '循证核验'}
          </span>
          {timestamp && <span className="qa-question-time">{timestamp}</span>}
        </div>
        {readerReference && <p className="reader-answer-reference">本轮参考：{readerReference}</p>}
        <p className="qa-question-text">{message.query}</p>
      </div>

      <div className="qa-answer-row">
        <QaAvatar active={message.status === 'pending' || message.status === 'running'} />
        <div className={`qa-answer${message.status === 'fallback' ? ' is-fallback' : ''}`}>
          {(message.status === 'pending' || message.status === 'running') && (
            <div className="qa-status-banner" role="status">
              <p>
                {message.status === 'pending'
                  ? '正在等待前一个问题完成…'
                  : '本轮正在生成，结果会保存到当前会话。'}
              </p>
              <div className="qa-status-actions">
                {onReconnect && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={onReconnect}>
                    恢复连接
                  </button>
                )}
                {onStop && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={onStop}
                    disabled={stopping}
                  >
                    {stopping ? '正在停止…' : '停止本轮'}
                  </button>
                )}
              </div>
            </div>
          )}

          {message.status === 'error' && (
            <p className="error-text qa-error-banner" role="alert">
              <AppIcon name="circle-x" size={14} aria-hidden="true" />
              {message.error || '本轮处理失败，可以重新提问。'}
            </p>
          )}

          {message.status === 'cancelled' && (
            <p className="qa-cancelled-note" role="status">
              本轮已停止，历史与已保存阶段仍保留。
            </p>
          )}

          {['error', 'cancelled'].includes(message.status) && message.recovery && (
            <div className="qa-recovery">
              {continuationStatus ? (
                <p className="muted small" role="status">
                  {['pending', 'running'].includes(continuationStatus)
                    ? '已继续，后续轮次正在处理。'
                    : ['done', 'fallback'].includes(continuationStatus)
                      ? '已继续，请查看后续回答。'
                      : '后续轮次尚未完成，请在后续轮次查看可继续的阶段。'}
                </p>
              ) : message.recovery.available && onResume ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={revisionPending}
                  onClick={onResume}
                  title="沿用原问题、材料范围和已保存阶段，创建新的请求"
                >
                  继续未完成的回答
                </button>
              ) : (
                <p className="muted small">
                  {message.recovery.reason || '没有可复用的阶段，无法继续本轮。'}
                </p>
              )}
              {message.recovery.available && !continuationStatus && (
                <p className="muted small">
                  {message.recovery.stage === 'draft'
                    ? '保留的是未核验草稿，继续后仍需完成核验。'
                    : message.recovery.stage === 'reviewed'
                      ? '将复用已保存的核验阶段。'
                      : '将复用已保存证据。'}
                </p>
              )}
            </div>
          )}

          {searchNotice && (
            <p className="qa-marginal-note muted" role="note">
              {searchNotice}
            </p>
          )}
          {unresolved.length > 0 && (
            <p className="qa-marginal-note is-warning muted" role="note">
              仍待确认：{unresolved.join('；')}
            </p>
          )}

          <div className="markdown-body qa-answer-body">
            <QaAnswerBody
              text={message.answer}
              referenceOnly={direct}
              citations={message.citations}
              evidence={message.evidence}
              binding={binding}
              onLocate={onLocate}
            />
          </div>

          {message.status === 'fallback' && message.revision?.available && onRevise && (
            <div className="qa-revision-bar">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={onRevise}
                disabled={revisionPending}
                title="复用这条回答的原稿与证据"
              >
                继续修订回答
              </button>
            </div>
          )}

          {(steps.length > 0 || isSettled) && (
            <footer className="qa-turn-footer">
              {steps.length > 0 && (
                <details className="qa-thoughts">
                  <summary>
                    <AppIcon name="chevron-right" size={13} aria-hidden="true" />
                    <span>{direct ? '本轮参考与回答' : '检索与核验过程'}</span>
                    <span className="qa-thoughts-count" aria-hidden="true">
                      {steps.length}
                    </span>
                  </summary>
                  <ol>
                    {steps.map((thought, index) => (
                      <li key={index}>
                        <span className="qa-thought-step-num" aria-hidden="true">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <div className="qa-thought-step-body">
                          <strong>{THOUGHT_LABEL[thought.tool] ?? thought.tool}</strong>
                          <span>{verificationText(thought.observation, '暂无进一步说明。')}</span>
                        </div>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
              {isSettled && (
                <div className="qa-colophon" aria-hidden="true">
                  <span className={`qa-colophon-chip ${direct ? 'is-direct' : 'is-verified'}`}>
                    {direct ? '直接解答' : '循证核验'}
                  </span>
                  {message.citations.length > 0 && (
                    <span className="qa-colophon-chip">
                      {message.citations.length} 处引文
                    </span>
                  )}
                  {message.evidence.length > 0 && !direct && (
                    <span className="qa-colophon-chip">
                      {message.evidence.length} 条核验摘录
                    </span>
                  )}
                  {telemetrySummary && (
                    <span className="qa-colophon-chip is-telemetry">{telemetrySummary}</span>
                  )}
                </div>
              )}
            </footer>
          )}
        </div>
      </div>
    </article>
  )
})
