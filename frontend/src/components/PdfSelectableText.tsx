import { useEffect, useRef, useState } from 'react'
import { TextLayer, type PDFDocumentProxy } from 'pdfjs-dist'
import '../lib/pdfHighlight.css'

/** Mount actual glyph geometry only for nearby pages. Never guess word positions from the canvas. */
export default function PdfSelectableText({ doc, number, scale }: {
  doc: PDFDocumentProxy; number: number; scale: number
}) {
  const host = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    let layer: TextLayer | undefined
    const node = document.createElement('div')
    node.className = 'pdf-selectable-text'
    host.current?.append(node)
    setFailed(false)
    void doc.getPage(number).then(async page => {
      if (!live) return
      const viewport = page.getViewport({ scale })
      node.style.setProperty('--total-scale-factor', String(viewport.scale * viewport.userUnit))
      layer = new TextLayer({ container: node, viewport, textContentSource: page.streamTextContent() })
      await layer.render()
    }).catch(() => { if (live) setFailed(true) })
    return () => { live = false; layer?.cancel(); node.remove() }
  }, [doc, number, scale])
  return <div ref={host}>{failed && <span className="pdf-text-unavailable">本页文字暂不可选择</span>}</div>
}
