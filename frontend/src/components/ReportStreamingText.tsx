/** 报告流式阶段的纯文本正文；报告渲染器到达前的占位也用它，两者版面一致。 */
export default function ReportStreamingText({ body }: { body: string }) {
  return (
    <>
      <p className="hint">正文正在生成，完成前内容可能调整。结论请结合引用来源核对。</p>
      <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{body}</div>
    </>
  )
}
