import { memo, Suspense } from 'react'
import { PreloadableQaAnswerBody, type QaAnswerBodyProps } from './qaAnswerBodyLoader'

/** 渲染器到达前以纯文本段落展示原文，流式输出不会因此停顿。 */
function PlainAnswer({ text }: { text: string }) {
  const paragraphs = text.split(/\n{2,}/).filter((part) => part.trim())
  return (
    <>
      {paragraphs.map((part, index) => (
        <p key={index} className="qa-answer-plain">
          {part}
        </p>
      ))}
    </>
  )
}

function LazyQaAnswerBody(props: QaAnswerBodyProps) {
  return (
    <Suspense fallback={<PlainAnswer text={props.text} />}>
      <PreloadableQaAnswerBody {...props} />
    </Suspense>
  )
}

export default memo(LazyQaAnswerBody)
