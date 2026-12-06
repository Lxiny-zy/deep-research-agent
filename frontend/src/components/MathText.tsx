import { Fragment, memo, useEffect, useMemo, useSyncExternalStore } from 'react'
import { loadedKatex, preloadKatex, subscribeKatex } from '../lib/katexLoader'

const MATH = /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g
// 只判断有没有公式，不带 g 标志，避免共享 lastIndex
const HAS_MATH = new RegExp(MATH.source)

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
function MathText({ text }: { text: string }) {
  // KaTeX 按需加载：到达前公式先显示源码，到达后自动排版
  const katex = useSyncExternalStore(subscribeKatex, loadedKatex, loadedKatex)
  const hasMath = useMemo(() => HAS_MATH.test(text), [text])
  useEffect(() => {
    if (hasMath && !katex) void preloadKatex().catch(() => undefined)
  }, [hasMath, katex])
  const segments = useMemo(() => {
    const parts: { math: boolean; value: string }[] = []
    let last = 0
    for (const match of text.matchAll(MATH)) {
      if (match.index > last) parts.push({ math: false, value: text.slice(last, match.index) })
      parts.push({ math: true, value: match[1] ?? match[2] ?? match[3] ?? match[4] ?? '' })
      last = match.index + match[0].length
    }
    if (last < text.length) parts.push({ math: false, value: text.slice(last) })
    return parts.map((part, index) => {
      if (!part.math) return <Fragment key={index}>{plain(part.value)}</Fragment>
      if (!katex) {
        return (
          <span key={index} className="math-text is-pending">
            {part.value.trim()}
          </span>
        )
      }
      return (
        <span
          key={index}
          className="math-text"
          dangerouslySetInnerHTML={{
            __html: katex.renderToString(part.value.trim(), {
              throwOnError: false,
              output: 'html',
              strict: 'ignore',
              trust: false,
              maxExpand: 500,
            }),
          }}
        />
      )
    })
  }, [text, katex])

  return <>{segments}</>
}

export default memo(MathText)
