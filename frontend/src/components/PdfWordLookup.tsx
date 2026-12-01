import { useEffect, useState, type RefObject } from 'react'
import { lookupReaderWord, selectedTerm } from '../lib/readerWordLookup'

export default function PdfWordLookup({ scroller }: { scroller: RefObject<HTMLDivElement> }) {
  const [word, setWord] = useState('')
  const [result, setResult] = useState<{ word: string; text: string } | null>(null)
  useEffect(() => {
    function changed() {
      const selection = window.getSelection()
      const layer = selection?.anchorNode?.parentElement?.closest('.pdf-selectable-text')
      setWord(layer && selection && !selection.isCollapsed && scroller.current?.contains(layer) &&
        layer.contains(selection.focusNode) ? selectedTerm(selection.toString()) : '')
    }
    document.addEventListener('selectionchange', changed)
    return () => document.removeEventListener('selectionchange', changed)
  }, [scroller])
  useEffect(() => {
    if (!word) return
    let live = true
    void lookupReaderWord(word).then(text => {
      if (live) setResult({ word, text: text || '本地词表未收录，没有调用在线翻译。' })
    }, () => { if (live) setResult({ word, text: '词表暂不可用，请重新选择后再试。' }) })
    return () => { live = false }
  }, [word])
  return word ? <aside className="pdf-word-lookup" aria-label="本地查词" role="status">
    <strong lang="en">{word}</strong> · {result?.word === word ? result.text : '正在本地查词…'}
  </aside> : null
}
