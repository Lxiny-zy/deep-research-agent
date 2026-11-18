import katex from 'katex'
import 'katex/dist/katex.min.css'
import { Fragment } from 'react'

const MATH = /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g

/** 公式之外的 LaTeX 排版命令只取其文字：\textbf{Firstly} → Firstly */
function plain(text: string) {
  return text
    .replace(/\\(?:textbf|textit|emph|text|mathrm)\{([^{}]*)\}/g, '$1')
    .replace(/\\(?:cite|ref|label)\{[^{}]*\}/g, '')
    .replace(/~/g, ' ')
}

/**
 * 夹带 LaTeX 的一句话：$…$、\(…\)、\[…\] 里的公式用 KaTeX 排出来，其余按文字显示。
 * 公式写坏时 KaTeX 退回显示源码，不抛错。
 */
export default function MathText({ text }: { text: string }) {
  const parts: { math: boolean; value: string }[] = []
  let last = 0
  for (const match of text.matchAll(MATH)) {
    if (match.index > last) parts.push({ math: false, value: text.slice(last, match.index) })
    parts.push({ math: true, value: match[1] ?? match[2] ?? match[3] ?? match[4] ?? '' })
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push({ math: false, value: text.slice(last) })
  return (
    <>
      {parts.map((part, index) =>
        part.math ? (
          <span
            key={index}
            className="math-text"
            dangerouslySetInnerHTML={{
              __html: katex.renderToString(part.value.trim(), {
                throwOnError: false,
                output: 'html',
                strict: 'ignore',
              }),
            }}
          />
        ) : (
          <Fragment key={index}>{plain(part.value)}</Fragment>
        ),
      )}
    </>
  )
}
