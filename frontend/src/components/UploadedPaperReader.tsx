import { useEffect, useRef, useState } from 'react'
import '../styles/views/reader-translation.css'
import { AppIcon } from './AppIcon'
import PdfViewer, { type PdfTranslationLocation } from './PdfViewer'
import PanelErrorBoundary from './PanelErrorBoundary'
import ReaderTranslationPanel from './ReaderTranslationPanel'
import ReaderViewSwitch, { type ReaderSide } from './ReaderViewSwitch'

/** A document view, not a pending/completed run. The composer retains its uploads on return. */
export default function UploadedPaperReader({ documentId, documents, onBack, onSelect }: {
  documentId: string
  documents: { id: string; filename: string }[]
  onBack: () => void
  onSelect: (id: string) => void
}) {
  const [location, setLocation] = useState<PdfTranslationLocation | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [side, setSide] = useState<ReaderSide>('original')
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  const unique = Array.from(new Map(documents.map(doc => [doc.id, doc])).values())
  const name = unique.find(doc => doc.id === documentId)?.filename

  return <section className="upload-reader" aria-labelledby="upload-reader-title">
    <header className="reader-tabs upload-reader-header">
      <button type="button" className="reader-back" onClick={onBack}>
        <AppIcon name="arrow-left" size={14} aria-hidden="true" /> 返回论文精读
      </button>
      <h1 ref={heading} tabIndex={-1} className="reader-title" id="upload-reader-title">原文对照翻译</h1>
      {unique.length > 1 ? <select aria-label="选择对照阅读的 PDF" value={documentId}
        onChange={event => onSelect(event.target.value)}>
        {unique.map(doc => <option key={doc.id} value={doc.id}>{doc.filename}</option>)}
      </select> : name && <span className="hint">{name}</span>}
    </header>
    <div className="reader-layout" data-translation-view={side}>
      <ReaderViewSwitch value={side} onChange={setSide} />
      <section className="reader-pane" aria-label="PDF 原文">
        <div className="reader-pane-body is-light-table">
          <PanelErrorBoundary label="PDF 阅读器">
            <PdfViewer runId={null} documentId={documentId} onTranslationLocation={setLocation}
              onTranslationLocationError={setError} />
          </PanelErrorBoundary>
        </div>
      </section>
      <div className="reader-chat"><div className="reader-translation-surface">
        <ReaderTranslationPanel active runId={null} documentId={documentId} location={location} locationError={error} />
      </div></div>
    </div>
  </section>
}
