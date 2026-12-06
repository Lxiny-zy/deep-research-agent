import { lazy, Suspense, useId, useState, type DragEvent } from 'react'
import { AppIcon, type AppIconName } from './AppIcon'
import { humanSize } from '../lib/workbench'
import { DOCUMENT_LIMIT_LABEL } from '../lib/uploadLimits'
import { ACCEPTED_EXTENSIONS, MAX_ATTACHMENTS, type AttachmentItem } from '../hooks/useAttachments'
import { imageRegions, type PdfImageRegion } from '../lib/pdfRegions'

const PdfRegionPicker = lazy(() => import('./PdfRegionPicker'))

interface Props {
  items: AttachmentItem[]
  onAdd: (files: FileList | File[]) => void
  onRetry?: (key: string) => void
  onRemove: (key: string) => void
  /** 点击某份已校验 PDF 行的「双栏精读」按钮时按该文件 ID 直接打开阅读台 */
  onOpenPdf?: (documentId: string) => void
  disabled?: boolean
  full?: boolean
  error?: string | null
  hint?: string
  onImageRegionsChange?: (key: string, regions: PdfImageRegion[]) => void
}

const KIND_ICON: Record<string, AppIconName> = {
  pdf: 'file',
  docx: 'file',
  pptx: 'presentation',
  xlsx: 'chart',
  markdown: 'braces',
  text: 'file',
}

function kindLabel(item: AttachmentItem): string {
  const kind = item.summary?.kind ?? item.name.split('.').pop()?.toLowerCase() ?? ''
  return (
    { docx: 'Word', pptx: 'PPT', xlsx: 'Excel', markdown: 'MD', pdf: 'PDF', text: '文本' }[kind] ??
    kind.toUpperCase()
  )
}

/**
 * 创作舱内嵌轻盈附件条（Inline Monolith Attachment Bar）：
 * 空态仅为一行轻巧胶囊触发器（告别笨重虚线大框），支持直接拖拽文献进入创作舱；
 * 已上传文件渲染为通透玻璃标本签，保留解析进度与 PDF 图像区域框选入口。
 */
export default function AttachmentDropzone({
  items,
  onAdd,
  onRetry,
  onRemove,
  onOpenPdf,
  disabled,
  full,
  error,
  hint,
  onImageRegionsChange,
}: Props) {
  const inputId = useId()
  const [dragging, setDragging] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const editedItem = items.find((item) => item.key === editing)
  const remainingRegions =
    4 -
    items
      .filter((item) => item.key !== editing)
      .reduce((count, item) => count + imageRegions(item.payload?.image_regions).length, 0)

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    event.stopPropagation()
    setDragging(false)
    if (disabled || full) return
    if (event.dataTransfer.files.length) onAdd(event.dataTransfer.files)
  }

  const defaultHint = `支持拖拽 PDF、Word、PPT、Excel、MD、CSV · 单个 ${DOCUMENT_LIMIT_LABEL} 内（最多 ${MAX_ATTACHMENTS} 个）`

  return (
    <div
      className={`attach${dragging ? ' is-dragging' : ''}`}
      onDragOver={(event) => {
        event.preventDefault()
        if (!disabled && !full) setDragging(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false)
        }
      }}
      onDrop={onDrop}
    >
      <div
        className={`attach-zone attach-inline${dragging ? ' is-dragging' : ''}${disabled || full ? ' is-disabled' : ''}`}
      >
        <label htmlFor={inputId} className="btn btn-secondary btn-sm attach-pill">
          <AppIcon name="plus" size={14} aria-hidden="true" />
          <span>挂载文献 / 参考附件</span>
        </label>
        <span className="attach-inline-hint">{hint ?? defaultHint}</span>
        <input
          id={inputId}
          type="file"
          multiple
          className="visually-hidden"
          aria-label="上传附件"
          accept={ACCEPTED_EXTENSIONS.join(',')}
          disabled={disabled || full}
          onChange={(event) => {
            if (event.target.files?.length) onAdd(event.target.files)
            event.target.value = ''
          }}
        />
      </div>
      {error && (
        <p role="alert" className="attach-selection-error attach-item-error">
          {error}
        </p>
      )}
      {items.length > 0 && (
        <ul className="attach-list" aria-label="已添加的附件">
          {items.map((item) => {
            const canPickRegion = Boolean(
              onImageRegionsChange &&
                item.status === 'ready' &&
                item.file &&
                item.summary?.kind === 'pdf',
            )
            const canDirectReadPdf = Boolean(
              onOpenPdf &&
                item.status === 'ready' &&
                item.summary?.kind === 'pdf' &&
                item.summary.direct_read &&
                item.summary.id,
            )
            return (
              <li
                key={item.key}
                className={`attach-item is-${item.status}${canPickRegion ? ' has-region-action' : ''}`}
              >
                <span className="attach-item-icon" aria-hidden="true">
                  <AppIcon name={KIND_ICON[item.summary?.kind ?? ''] ?? 'file'} size={14} />
                </span>
                <span className="attach-item-body">
                  <span className="attach-item-name" title={item.name}>
                    {item.name}
                  </span>
                  <span className="attach-item-meta">
                    <span className="stamp attach-item-kind">{kindLabel(item)}</span>
                    {humanSize(item.size)}
                    {item.status === 'queued' && ' · 等待上传'}
                    {item.status === 'uploading' && ' · 正在解析…'}
                    {item.status === 'ready' &&
                      item.summary &&
                      ` · ${item.summary.chunk_count} 个片段${item.summary.truncated ? '（已截取）' : ''}`}
                    {item.status === 'error' && (
                      <span className="attach-item-error"> · {item.error}</span>
                    )}
                  </span>
                  {item.status === 'ready' && item.summary?.notice && (
                    <span className="attach-item-notice">
                      <AppIcon name="alert" size={12} aria-hidden="true" />
                      <span>{item.summary.notice}</span>
                    </span>
                  )}
                  {item.status === 'uploading' && (
                    <span className="attach-progress" aria-hidden="true" />
                  )}
                </span>
                <span className="attach-item-actions">
                  {canDirectReadPdf && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm attach-read-btn"
                      disabled={disabled}
                      aria-label={`双栏精读 ${item.name}`}
                      onClick={() => onOpenPdf?.(item.summary!.id)}
                    >
                      <AppIcon name="book" size={13} aria-hidden="true" />
                      双栏精读
                    </button>
                  )}
                  {canPickRegion && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm attach-region-btn"
                      disabled={disabled}
                      onClick={() => setEditing(item.key)}
                    >
                      选择图像区域
                      {imageRegions(item.payload?.image_regions).length
                        ? `（${imageRegions(item.payload?.image_regions).length}）`
                        : ''}
                    </button>
                  )}
                  {item.status === 'error' && item.file && onRetry && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm attach-item-retry"
                      disabled={disabled}
                      onClick={() => onRetry(item.key)}
                    >
                      重试
                    </button>
                  )}
                  <span className="attach-item-state" aria-hidden="true">
                    {item.status === 'uploading' && (
                      <AppIcon name="loader" size={14} className="spin" />
                    )}
                    {item.status === 'ready' && <AppIcon name="check-circle" size={14} />}
                    {item.status === 'error' && <AppIcon name="alert" size={14} />}
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm icon-button attach-item-remove"
                    aria-label={`移除 ${item.name}`}
                    disabled={disabled}
                    onClick={() => onRemove(item.key)}
                  >
                    <AppIcon name="x" size={13} aria-hidden="true" />
                  </button>
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {editedItem?.file && onImageRegionsChange && (
        <Suspense fallback={<p role="status">正在加载图像区域选择器…</p>}>
          <PdfRegionPicker
            file={editedItem.file}
            initialRegions={imageRegions(editedItem.payload?.image_regions)}
            maxRegions={Math.max(0, remainingRegions)}
            onClose={() => setEditing(null)}
            onApply={(regions) => {
              onImageRegionsChange(editedItem.key, regions)
              setEditing(null)
            }}
          />
        </Suspense>
      )}
    </div>
  )
}
