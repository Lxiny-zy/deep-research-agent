import { Suspense } from 'react'
import EvidenceOverview from './EvidenceOverview'
import ReportStreamingText from './ReportStreamingText'
import { PreloadableReportView, type ReportViewProps } from './reportRenderers'

/**
 * 渲染器到达前的占位。流式阶段与 ReportView 自身的流式版面完全一致，
 * 渲染器到达时读者看不到切换；已完成的报告先按段落显示原文，正文可读、可定位。
 */
function ReportViewFallback({
  markdown,
  streaming,
  isLive,
  findings = [],
  blockedSources = null,
}: ReportViewProps) {
  if (!markdown) {
    return (
      <p className="muted small">
        {streaming ? '报告生成中…' : '报告将在这里显示（含 [n] 引用与参考来源）。'}
      </p>
    )
  }
  const live = isLive ?? streaming
  const paragraphs = streaming ? [] : markdown.split(/\n{2,}/).filter((part) => part.trim())
  return (
    <div className={`report-view${live ? ' is-streaming' : ''}`}>
      <EvidenceOverview findings={findings} blockedSources={blockedSources} />
      <div className="report-view-body">
        <div className="report markdown-content">
          {streaming ? (
            <ReportStreamingText body={markdown} />
          ) : (
            <>
              <p className="hint" role="status">
                正在排版公式与引用…
              </p>
              {paragraphs.map((part, index) => (
                <p key={index} className="report-plain-paragraph">
                  {part}
                </p>
              ))}
            </>
          )}
          {streaming && <span className="report-caret" aria-hidden="true" />}
        </div>
      </div>
    </div>
  )
}

export default function DeferredReportView(props: ReportViewProps) {
  return (
    <Suspense fallback={<ReportViewFallback {...props} />}>
      <PreloadableReportView {...props} />
    </Suspense>
  )
}
