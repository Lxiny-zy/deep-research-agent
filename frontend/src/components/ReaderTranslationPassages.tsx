import { useEffect, useRef, useState } from 'react'
import type { ReaderQuestionContext } from '../types'

const MAX_SELECTION = 1000 // Unicode code points, same unit as the wire validator.
type Picked = { index: number; text: string } | { error: string }

/** A selection in an old DOM tree, another panel, or across paragraphs is
 * never silently rebound to the paragraph containing its first character. */
function readSelection(container: HTMLElement | null): Picked | null {
  if (!container) return null
  const selection = container.ownerDocument.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null
  const { startContainer, endContainer } = selection.getRangeAt(0)
  if (!container.contains(startContainer) && !container.contains(endContainer)) return null
  const paragraphOf = (node: Node) =>
    (node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node.parentElement
    )?.closest<HTMLParagraphElement>('p[data-paragraph-index]')
  const paragraph = paragraphOf(startContainer)
  if (
    selection.rangeCount !== 1 ||
    !paragraph ||
    paragraph !== paragraphOf(endContainer) ||
    !container.contains(paragraph)
  ) {
    return { error: '请在同一段译文内选择要提问的句子。' }
  }
  const text = selection.toString().trim()
  if (!text) return null
  if (Array.from(text).length > MAX_SELECTION)
    return { error: '选中的译文超过 1000 字，请缩小选区再提问。' }
  return { index: Number(paragraph.dataset.paragraphIndex), text }
}

/** The caller keys this subtree by run, document, PDF digest and page. */
export default function ReaderTranslationPassages({
  paragraphs,
  context,
  onAsk,
}: {
  paragraphs: string[]
  context: ReaderQuestionContext
  onAsk: (context: ReaderQuestionContext) => void
}) {
  const prose = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState<Picked | null>(null)
  useEffect(() => {
    const doc = prose.current?.ownerDocument
    const changed = () => setSelection(readSelection(prose.current))
    doc?.addEventListener('selectionchange', changed)
    return () => doc?.removeEventListener('selectionchange', changed)
  }, [])

  function ask(index: number) {
    const picked = readSelection(prose.current)
    if (picked && 'error' in picked) {
      setSelection(picked)
      return
    }
    const text = picked?.index === index ? picked.text : paragraphs[index]
    // For an exceptionally long whole paragraph, send its exact index. Do not
    // silently shorten a quote and present it as the user's chosen text.
    onAsk({
      ...context,
      paragraph_index: index,
      ...(Array.from(text).length <= MAX_SELECTION ? { selected_translation: text } : {}),
    })
  }

  return (
    <div ref={prose} lang="zh-CN" className="reader-translation-prose">
      {paragraphs.map((text, index) => {
        const selected = selection && 'index' in selection && selection.index === index
        return (
          <div key={index} className="reader-translation-paragraph">
            <p data-paragraph-index={index}>{text}</p>
            <button
              type="button"
              className="btn btn-ghost btn-sm reader-translation-ask"
              data-selection-active={selected || undefined}
              aria-label={selected ? '问 AI：选中译文' : `问 AI：第 ${index + 1} 段`}
              onPointerDown={(event) => {
                if (readSelection(prose.current)) event.preventDefault()
              }}
              onClick={() => ask(index)}
            >
              {selected ? '问选句' : '问 AI'}
            </button>
          </div>
        )
      })}
      {selection && 'error' in selection && (
        <p className="hint reader-translation-selection-note" role="status">
          {selection.error}
        </p>
      )}
    </div>
  )
}
