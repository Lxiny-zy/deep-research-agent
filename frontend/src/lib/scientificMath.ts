import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'

const FENCE_RE = /( {0,3})(`{3,}|~{3,})[^\n]*\n/y
const BACKTICKS_RE = /`+/y

function isEscaped(source: string, index: number): boolean {
  let back = index - 1
  while (back >= 0 && source.charCodeAt(back) === 92) back -= 1
  return (index - back - 1) % 2 === 1
}

/** Preserve code while accepting the bracket delimiters commonly returned by models. */
export function normalizeMathMarkdown(source: string): string {
  const parts: string[] = []
  let plainStart = 0
  const flushPlain = (end: number) => {
    if (end > plainStart) parts.push(source.slice(plainStart, end))
  }
  const len = source.length
  for (let i = 0; i < len; ) {
    const ch = source.charCodeAt(i)
    if (i === 0 || source.charCodeAt(i - 1) === 10) {
      FENCE_RE.lastIndex = i
      const fence = FENCE_RE.exec(source)
      if (fence) {
        const closing = new RegExp(`^ {0,3}${fence[2][0]}{${fence[2].length},}[^\\S\\n]*$`, 'gm')
        closing.lastIndex = i + fence[0].length
        const match = closing.exec(source)
        const end = match ? match.index + match[0].length : len
        i = end
        continue
      }
    }
    if (ch === 96 /* ` */) {
      BACKTICKS_RE.lastIndex = i
      const marker = BACKTICKS_RE.exec(source)![0]
      const end = source.indexOf(marker, i + marker.length)
      if (end >= 0) {
        i = end + marker.length
        continue
      }
    }
    if (ch === 92 /* \ */) {
      const next = i + 1 < len ? source.charCodeAt(i + 1) : -1
      if (next === 92 /* \ */) {
        i += 2
        continue
      }
      if (next === 40 /* ( */ || next === 91 /* [ */) {
        const closing = next === 40 ? '\\)' : '\\]'
        let end = source.indexOf(closing, i + 2)
        while (end >= 0 && isEscaped(source, end)) {
          end = source.indexOf(closing, end + 2)
        }
        if (end >= 0) {
          flushPlain(i)
          const marker = next === 40 ? '$' : '$$'
          parts.push(marker, source.slice(i + 2, end), marker)
          i = end + 2
          plainStart = i
          continue
        }
      }
    }
    if (ch === 36 /* $ */ && !isEscaped(source, i)) {
      const isDouble = i + 1 < len && source.charCodeAt(i + 1) === 36
      const marker = isDouble ? '$$' : '$'
      const afterCode = i + 1 < len ? source.charCodeAt(i + 1) : -1
      const startsWithDigit = !isDouble && afterCode >= 48 && afterCode <= 57
      let end = source.indexOf(marker, i + marker.length)
      while (end >= 0 && isEscaped(source, end)) {
        end = source.indexOf(marker, end + marker.length)
      }
      if (!isDouble && end >= 0) {
        const paraBreak = source.indexOf('\n\n', i + 1)
        if (paraBreak >= 0 && paraBreak < end) end = -1
      }
      const nextDigit = end >= 0 && end + 1 < len ? source.charCodeAt(end + 1) : -1
      const backtick = end >= 0 ? source.indexOf('`', i + marker.length) : -1
      const noBacktick = backtick === -1 || backtick >= end
      const body = end >= 0 ? source.slice(i + marker.length, end) : ''
      const looksLikeCurrency =
        startsWithDigit &&
        (body.includes('\n') ||
          body.includes('\\(') ||
          body.includes('\\[') ||
          /[.!?。！？,，;；]\s/.test(body))
      const isValidMath =
        end >= 0 &&
        noBacktick &&
        !looksLikeCurrency &&
        (isDouble || nextDigit < 48 || nextDigit > 57)
      if (isValidMath) {
        i = end + marker.length
        continue
      }
      if (startsWithDigit) {
        flushPlain(i)
        parts.push('\\$')
        i += 1
        plainStart = i
        continue
      }
    }
    i += 1
  }
  if (plainStart === 0) return source
  flushPlain(len)
  return parts.join('')
}

type MathNode = {
  type: string
  value?: string
  lang?: string
  children?: MathNode[]
  position?: { start: { offset?: number }; end: { offset?: number } }
  data?: { hName?: string; hProperties?: { className?: string[] }; hChildren?: unknown[] }
}

function remarkMathCompatibility() {
  return (tree: unknown, file: { value: unknown }) => {
    const source = String(file.value)
    function visit(node: MathNode) {
      const start = node.position?.start.offset ?? 0
      const end = node.position?.end.offset ?? 0
      const original = source.slice(start, end)
      // A pair of prices is not a mathematical expression. Restore source
      // text when remark-math consumed the dollar before the second price.
      if (node.type === 'inlineMath' && /^\$\d/.test(original) && /^\d/.test(source.slice(end))) {
        node.type = 'text'
        node.value = original
        delete node.data
      } else if (node.type === 'inlineMath' && original.startsWith('$$')) {
        if (node.data?.hProperties)
          node.data.hProperties.className = ['language-math', 'math-display']
      } else if (
        node.type === 'code' &&
        ['math', 'latex', 'tex'].includes(node.lang ?? '') &&
        !/\\documentclass|\\begin\{document\}/.test(node.value ?? '')
      ) {
        node.data = {
          hName: 'code',
          hProperties: { className: ['language-math', 'math-display'] },
          hChildren: [{ type: 'text', value: node.value ?? '' }],
        }
      }
      node.children?.forEach(visit)
    }
    visit(tree as MathNode)
  }
}

export const mathRemarkPlugins = [remarkMath, remarkMathCompatibility]
export const mathRehypePlugins: [
  typeof rehypeKatex,
  { strict: false; trust: false; throwOnError: false; maxExpand: number },
][] = [[rehypeKatex, { strict: false, trust: false, throwOnError: false, maxExpand: 500 }]]
