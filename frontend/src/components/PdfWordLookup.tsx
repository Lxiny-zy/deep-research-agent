import { useEffect, useState, type RefObject } from 'react'
import { lookupReaderEntry, selectedTerm, type ReaderWordEntry } from '../lib/readerWordLookup'

export default function PdfWordLookup({ scroller }: { scroller: RefObject<HTMLDivElement> }) {
  const [word, setWord] = useState('')
  const [result, setResult] = useState<{ word: string; entry: ReaderWordEntry | null; failed?: boolean } | null>(null)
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
    void lookupReaderEntry(word).then(entry => {
      if (live) setResult({ word, entry })
    }, () => { if (live) setResult({ word, entry: null, failed: true }) })
    return () => { live = false }
  }, [word])
  if (!word) return null
  const current = result?.word === word ? result : null
  const headword = current?.entry && current.entry.headword.toLowerCase() !== word.toLowerCase()
    ? current.entry.headword : null
  return <aside className="pdf-word-lookup" aria-label="本地查词" role="status">
    <strong lang="en">{word}</strong>{headword && <span lang="en">（{headword}）</span>} · {
      !current ? '正在本地查词…' : current.failed ? '词表暂不可用，请重新选择后再试。'
        : current.entry ? current.entry.text : '本地词表未收录，没有调用在线翻译。'}
  </aside>
}
