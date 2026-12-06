import { memo, useRef, useState } from 'react'
import { useSetTags } from '../hooks/useRuns'
import { AppIcon } from './AppIcon'

// 运行详情页的标签编辑：现有标签可删，输入回车新增；每次提交完整列表（替换语义）。
export default memo(function TagEditor({
  runId,
  tags,
  readOnly = false,
}: {
  runId: string
  tags: string[]
  readOnly?: boolean
}) {
  const [input, setInput] = useState('')
  const composingRef = useRef(false)
  const setTags = useSetTags(runId)

  function add() {
    if (readOnly || composingRef.current) return
    const t = input.trim().slice(0, 64)
    if (!t) {
      setInput('')
      return
    }
    if (tags.includes(t)) {
      setInput('')
      return
    }
    setTags.mutate([...tags, t], {
      onSuccess: () => setInput(''),
    })
  }

  function remove(t: string) {
    if (readOnly) return
    setTags.mutate(tags.filter((x) => x !== t))
  }

  if (readOnly && tags.length === 0) return null

  return (
    <div className="tag-editor">
      {tags.map((t) => (
        <span className={`tag-chip${readOnly ? '' : ' removable'}`} key={t}>
          {t}
          {!readOnly && (
            <button
              type="button"
              className="tag-x"
              aria-label={`移除标签 ${t}`}
              onClick={() => remove(t)}
              disabled={setTags.isPending}
            >
              <AppIcon name="x" size={12} aria-hidden="true" />
            </button>
          )}
        </span>
      ))}
      {!readOnly && (
        <input
          className="tag-input"
          aria-label="添加标签"
          value={input}
          placeholder="添加标签"
          onChange={(e) => setInput(e.target.value)}
          onCompositionStart={() => {
            composingRef.current = true
          }}
          onCompositionEnd={() => {
            composingRef.current = false
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !composingRef.current) {
              e.preventDefault()
              add()
            }
          }}
          onBlur={add}
          disabled={setTags.isPending}
        />
      )}
      {setTags.isError && (
        <span className="error-text" role="alert">
          标签保存失败，请重试
        </span>
      )}
    </div>
  )
})
