import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatErrorBody, formatHttpRecoveryMessage, getApiKey } from '../api/client'
import type { components } from '../api/schema'
import { withResponse } from '../api/transport'
import { useModelProbe } from '../hooks/useCatalog'
import type { ModelProfile, ModelProfileInput } from '../types'
import { AppIcon, type AppIconName } from './AppIcon'
import { Select } from './Select'
import { useFocusTrap } from '../hooks/useFocusTrap'

type ModelKeyHealthView = components['schemas']['ModelKeyHealthView']
type ModelKeysHealthResponse = components['schemas']['ModelKeysHealthResponse']
type ModelKeyProbeResult = components['schemas']['ModelKeyProbeResult']
type TestResultWithKeys = components['schemas']['TestResult']

const KEY_STATUS_META: Record<string, { label: string; icon: AppIconName }> = {
  ready: { label: '可用', icon: 'check-circle' },
  invalid: { label: '凭据失效', icon: 'circle-x' },
  payment_required: { label: '余额不足', icon: 'alert' },
  limited: { label: '限流冷却', icon: 'clock' },
  disabled: { label: '已手动停用', icon: 'pause' },
  error: { label: '连接异常', icon: 'circle-x' },
}

function formatCooldown(seconds?: number): string {
  if (!seconds || seconds <= 0) return ''
  if (seconds >= 3600) {
    const hours = Math.ceil(seconds / 3600)
    return `约 ${hours} 小时后重试`
  }
  if (seconds >= 60) {
    const mins = Math.ceil(seconds / 60)
    return `约 ${mins} 分钟后重试`
  }
  return `约 ${seconds} 秒后重试`
}

async function requestModelKeyHealth<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const key = getApiKey()
  const headers = new Headers(init?.headers)
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (key && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${key}`)
  return withResponse(url, { ...init, headers }, async (res) => {
    if (!res.ok) {
      let detail = res.statusText || `请求失败（HTTP ${res.status}）`
      try {
        const body = (await res.json()) as Record<string, unknown>
        detail = formatErrorBody(body, detail)
      } catch {
        // Non-JSON error body; keep statusText fallback.
      }
      throw new Error(formatHttpRecoveryMessage(res.status, detail, undefined, url))
    }
    return (await res.json()) as T
  })
}

interface Props {
  initial?: ModelProfile | null
  onSubmit: (body: ModelProfileInput) => void
  onCancel: () => void
  pending?: boolean
  error?: string
}

/** 模型档案新建/编辑表单。api_key 留空＝保持不变（脱敏表单不回写清空）。 */
export default function ModelProfileEditor({ initial, onSubmit, onCancel, pending, error }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const pointerDownOnBackdrop = useRef(false)
  useFocusTrap(dialogRef, onCancel)
  const editing = !!initial
  const [name, setName] = useState(initial?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(initial?.base_url ?? '')
  const [model, setModel] = useState(initial?.model ?? 'gpt-4o-mini')
  const keyRowSeq = useRef(1)
  const [keyRows, setKeyRows] = useState<Array<{ id: number; value: string; visible: boolean }>>([
    { id: 1, value: '', visible: false },
  ])
  const [editingApiKeys, setEditingApiKeys] = useState(!initial?.api_key_set)
  const [clearAllKeys, setClearAllKeys] = useState(false)
  const [temperature, setTemperature] = useState(initial?.temperature ?? 0.3)
  const [parameterMode, setParameterMode] = useState<'temperature' | 'reasoning'>(
    initial?.parameter_mode ?? 'temperature',
  )
  const [reasoningEffort, setReasoningEffort] = useState<'low' | 'medium' | 'high'>(
    initial?.reasoning_effort ?? 'medium',
  )
  const [isDefault, setIsDefault] = useState(initial?.is_default ?? false)
  const [contextWindow, setContextWindow] = useState(String(initial?.context_window_tokens ?? ''))
  const [maxOutput, setMaxOutput] = useState(String(initial?.max_output_tokens ?? ''))
  const contextTokens = contextWindow.trim() ? Number(contextWindow) : null
  const outputTokens = maxOutput.trim() ? Number(maxOutput) : null
  const invalidCapacity = [contextTokens, outputTokens].some(
    (value) => value !== null && (!Number.isSafeInteger(value) || value < 1 || value > 2147483647),
  )
  const capacityError = invalidCapacity
    ? '容量请填写正整数，或留空使用默认设置。'
    : contextTokens !== null && outputTokens !== null && outputTokens >= contextTokens
      ? '最大输出必须小于上下文容量，为输入保留空间。'
      : ''
  const [models, setModels] = useState<string[]>(initial?.model ? [initial.model] : [])
  const [modelQuery, setModelQuery] = useState('')
  const [manualModelEntry, setManualModelEntry] = useState(false)
  const [keyHealth, setKeyHealth] = useState<ModelKeyHealthView[]>([])
  const [keyHealthLoading, setKeyHealthLoading] = useState(false)
  const [keyHealthError, setKeyHealthError] = useState('')
  const [togglingSlot, setTogglingSlot] = useState<number | null>(null)
  const rawKeys = keyRows.map((row) => row.value.trim()).filter(Boolean)
  const parsedKeys = [...new Set(rawKeys)]
  const probe = useModelProbe()
  const probeData = probe.test.data as TestResultWithKeys | undefined
  const probeBody = {
    profile_id: initial?.id ?? null,
    base_url: baseUrl.trim() || null,
    api_key: editingApiKeys && !clearAllKeys ? (parsedKeys[0] ?? '') : '',
    api_keys: editingApiKeys && !clearAllKeys ? parsedKeys : [],
    model: model.trim(),
    parameter_mode: parameterMode,
    reasoning_effort: reasoningEffort,
    context_window_tokens: contextTokens,
    max_output_tokens: outputTokens,
  }
  const filteredModels = models.filter((item) =>
    item.toLowerCase().includes(modelQuery.trim().toLowerCase()),
  )
  const profileId = initial?.id ?? null
  const hasSavedKeys = Boolean(profileId && initial?.api_key_set)

  const loadKeyHealth = useCallback(
    async (options?: { signal?: AbortSignal; surfaceError?: boolean }) => {
      if (!profileId || !hasSavedKeys) {
        setKeyHealth([])
        return
      }
      setKeyHealthLoading(true)
      if (options?.surfaceError) setKeyHealthError('')
      try {
        const res = await requestModelKeyHealth<ModelKeysHealthResponse>(
          `/api/models/${encodeURIComponent(profileId)}/keys/health`,
          { signal: options?.signal },
        )
        setKeyHealth(res.keys ?? [])
        setKeyHealthError('')
      } catch (err) {
        if (options?.signal?.aborted) return
        if (options?.surfaceError) {
          setKeyHealthError(err instanceof Error ? err.message : '无法读取按 Key 状态')
        }
      } finally {
        if (!options?.signal?.aborted) setKeyHealthLoading(false)
      }
    },
    [profileId, hasSavedKeys],
  )

  useEffect(() => {
    if (!profileId || !hasSavedKeys) return
    const controller = new AbortController()
    void loadKeyHealth({ signal: controller.signal, surfaceError: false })
    return () => controller.abort()
  }, [profileId, hasSavedKeys, loadKeyHealth])

  useEffect(() => {
    if (!profileId || !hasSavedKeys || !probeData) return
    void loadKeyHealth({ surfaceError: false })
  }, [profileId, hasSavedKeys, probeData, loadKeyHealth])

  async function toggleKeyDisabled(slot: number, disabled: boolean) {
    if (!profileId) return
    setTogglingSlot(slot)
    setKeyHealthError('')
    try {
      const res = await requestModelKeyHealth<ModelKeysHealthResponse>(
        `/api/models/${encodeURIComponent(profileId)}/keys/${slot}`,
        {
          method: 'PUT',
          body: JSON.stringify({ disabled }),
        },
      )
      setKeyHealth(res.keys ?? [])
    } catch (err) {
      setKeyHealthError(err instanceof Error ? err.message : '更新 Key 停用状态失败')
    } finally {
      setTogglingSlot(null)
    }
  }

  function updateKeyRow(rowId: number, raw: string) {
    const lines = raw.split(/\r?\n/)
    if (lines.length <= 1) {
      setKeyRows((rows) => rows.map((row) => (row.id === rowId ? { ...row, value: raw } : row)))
      return
    }
    const parts = lines.map((line) => line.trim()).filter(Boolean)
    if (!parts.length) return
    setKeyRows((rows) => {
      const idx = rows.findIndex((row) => row.id === rowId)
      if (idx < 0) return rows
      const inserted = parts.map((val, i) => ({
        id: i === 0 ? rowId : ++keyRowSeq.current,
        value: val,
        visible: false,
      }))
      return [...rows.slice(0, idx), ...inserted, ...rows.slice(idx + 1)]
    })
  }

  function addKeyRow() {
    setKeyRows((rows) => [...rows, { id: ++keyRowSeq.current, value: '', visible: false }])
  }

  function removeKeyRow(rowId: number) {
    setKeyRows((rows) => {
      if (rows.length <= 1) return [{ id: rows[0]?.id ?? ++keyRowSeq.current, value: '', visible: false }]
      return rows.filter((row) => row.id !== rowId)
    })
  }

  function toggleKeyRowVisibility(rowId: number) {
    setKeyRows((rows) =>
      rows.map((row) => (row.id === rowId ? { ...row, visible: !row.visible } : row)),
    )
  }

  function resetKeyEditor() {
    keyRowSeq.current += 1
    setKeyRows([{ id: keyRowSeq.current, value: '', visible: false }])
    setClearAllKeys(false)
    setEditingApiKeys(false)
  }

  function discover() {
    probe.discover.mutate(probeBody, {
      onSuccess: (result) => {
        setModels(result.models)
        if (!result.models.includes(model) && result.models.length) setModel(result.models[0])
        setManualModelEntry(false)
      },
    })
  }

  function submit() {
    if (!name.trim() || !model.trim() || capacityError) return
    const body: ModelProfileInput = {
      name: name.trim(),
      base_url: baseUrl.trim() || null,
      model: model.trim(),
      temperature,
      parameter_mode: parameterMode,
      reasoning_effort: reasoningEffort,
      context_window_tokens: contextTokens,
      max_output_tokens: outputTokens,
      is_default: isDefault,
    }
    if (editingApiKeys) {
      if (clearAllKeys) body.api_keys = []
      else if (parsedKeys.length) body.api_keys = parsedKeys
    }
    onSubmit(body)
  }

  return createPortal(
    <div
      className="modal-backdrop drawer-backdrop"
      onPointerDown={(e) => {
        pointerDownOnBackdrop.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pointerDownOnBackdrop.current) onCancel()
        pointerDownOnBackdrop.current = false
      }}
    >
      <div
        ref={dialogRef}
        className="drawer editor-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="model-editor-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header-row drawer-header">
          <div>
            <span className="eyebrow">模型档案</span>
            <h3 className="panel-title" id="model-editor-title">
              {editing ? '编辑模型档案' : '新建模型档案'}
            </h3>
          </div>
          <button
            className="btn btn-ghost btn-sm icon-button"
            onClick={onCancel}
            type="button"
            aria-label="关闭"
          >
            <AppIcon name="x" size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="stack">
          <label className="field-label">
            档案名
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="如 GPT-4o / 便宜的 DeepSeek"
            />
          </label>
          <label className="field-label">
            Base URL（留空＝官方默认端点）
            <input
              className="input"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1"
            />
          </label>
          <div className="field-label api-key-field">
            <span>API Keys（同渠道凭据池）</span>
            {!editingApiKeys ? (
              <div className="stack">
                <div className="saved-credential-row">
                  <div>
                    <strong>
                      {initial?.api_key_set
                        ? `${initial.api_key_count ?? 1} 个已保存 Key`
                        : '尚未配置密钥'}
                    </strong>
                    <small>
                      {initial?.api_key_set
                        ? `${(initial.api_key_hints?.length ? initial.api_key_hints : [initial.api_key_hint]).join('、')} · 服务端加密保存`
                        : '浏览器不会自动填入；点击右侧按钮后手动输入'}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setEditingApiKeys(true)}
                  >
                    {initial?.api_key_set ? '管理 Key' : '添加 Key'}
                  </button>
                </div>
                {hasSavedKeys && (
                  <div className="stack model-key-health-panel">
                    <div className="row between gap-sm">
                      <span className="muted small">按 Key 运行状态（当前进程，只读尾号）</span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={keyHealthLoading}
                        onClick={() => void loadKeyHealth({ surfaceError: true })}
                      >
                        <AppIcon
                          name={keyHealthLoading ? 'loader' : 'refresh'}
                          size={12}
                          aria-hidden="true"
                          className={keyHealthLoading ? 'spin' : ''}
                        />
                        刷新状态
                      </button>
                    </div>
                    {keyHealth.length > 0 && (
                      <ul
                        className="stack"
                        aria-label="按 Key 运行状态"
                        style={{ listStyle: 'none', padding: 0, margin: 0, gap: 6 }}
                      >
                        {keyHealth.map((item) => {
                          const meta = KEY_STATUS_META[item.status] ?? KEY_STATUS_META.error
                          const cooldownText = formatCooldown(item.retry_after_seconds)
                          const isDisabled = Boolean(item.disabled || item.status === 'disabled')
                          return (
                            <li
                              key={item.slot}
                              className="row between gap-sm"
                              style={{ alignItems: 'center' }}
                            >
                              <div className="row gap-sm" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                                <span>Key #{item.slot}</span>
                                <code>{item.hint || '—'}</code>
                                <span className="muted small row gap-sm" style={{ alignItems: 'center' }}>
                                  <AppIcon name={meta.icon} size={13} aria-hidden="true" />
                                  {meta.label}
                                  {cooldownText ? ` · ${cooldownText}` : ''}
                                </span>
                              </div>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                aria-pressed={isDisabled}
                                aria-label={
                                  isDisabled
                                    ? `启用 Key #${item.slot} ${item.hint ?? ''}`.trim()
                                    : `停用 Key #${item.slot} ${item.hint ?? ''}`.trim()
                                }
                                disabled={togglingSlot === item.slot}
                                onClick={() => void toggleKeyDisabled(item.slot, !isDisabled)}
                              >
                                <AppIcon
                                  name={
                                    togglingSlot === item.slot
                                      ? 'loader'
                                      : isDisabled
                                        ? 'play'
                                        : 'pause'
                                  }
                                  size={12}
                                  aria-hidden="true"
                                  className={togglingSlot === item.slot ? 'spin' : ''}
                                />
                                {isDisabled ? '启用' : '停用'}
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                    {keyHealth.length > 0 && keyHealth.every((item) => item.disabled) && (
                      <small className="muted">
                        当前全部 Key 均已手动停用，重新启用前该档案无法调用模型。
                      </small>
                    )}
                    {keyHealthError && (
                      <p className="error-text" role="alert">
                        <AppIcon name="circle-x" size={13} aria-hidden="true" />
                        {keyHealthError}
                      </p>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="stack model-key-pool-editor">
                {!clearAllKeys && (
                  <div className="stack model-key-pool-rows">
                    {keyRows.map((row, index) => (
                      <div key={row.id} className="credential-input-row">
                        <input
                          className="input model-key-pool-input"
                          type={row.visible ? 'text' : 'password'}
                          name={`model-api-credential-${index + 1}`}
                          aria-label={
                            keyRows.length === 1
                              ? '模型服务 API Key 1'
                              : `模型服务 API Key ${index + 1}`
                          }
                          autoComplete="new-password"
                          spellCheck={false}
                          data-lpignore="true"
                          data-1p-ignore="true"
                          value={row.value}
                          onPaste={(event) => {
                            const pasted = event.clipboardData.getData('text/plain')
                            if (/[\r\n]/.test(pasted)) {
                              event.preventDefault()
                              updateKeyRow(row.id, pasted)
                            }
                          }}
                          onChange={(event) => updateKeyRow(row.id, event.target.value)}
                          placeholder={`输入第 ${index + 1} 个 API Key（可直接粘贴多行自动拆分）`}
                        />
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm icon-button"
                          aria-label={row.visible ? `隐藏第 ${index + 1} 个 Key` : `显示第 ${index + 1} 个 Key`}
                          onClick={() => toggleKeyRowVisibility(row.id)}
                        >
                          <AppIcon name={row.visible ? 'eye-off' : 'eye'} size={14} aria-hidden="true" />
                        </button>
                        {(keyRows.length > 1 || row.value) && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm icon-button"
                            aria-label={`移除第 ${index + 1} 个 Key`}
                            onClick={() => removeKeyRow(row.id)}
                          >
                            <AppIcon name="x" size={14} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <div className="row between gap-sm">
                  <div className="row gap-sm">
                    {!clearAllKeys && (
                      <button type="button" className="btn btn-outline btn-sm" onClick={addKeyRow}>
                        <AppIcon name="plus" size={13} aria-hidden="true" />
                        添加一条 Key
                      </button>
                    )}
                    {initial?.api_key_set && (
                      <label className="row gap-sm" style={{ alignItems: 'center' }}>
                        <input
                          type="checkbox"
                          checked={clearAllKeys}
                          onChange={(e) => setClearAllKeys(e.target.checked)}
                        />
                        <span className="muted small">清空已保存的全部 Key</span>
                      </label>
                    )}
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={resetKeyEditor}>
                    取消
                  </button>
                </div>
                <small className="muted" role="status">
                  {clearAllKeys
                    ? '保存后将清空本档案全部已保存 Key。'
                    : parsedKeys.length > 0
                      ? `保存后将替换为 ${parsedKeys.length} 个有效 Key${rawKeys.length > parsedKeys.length ? `（已自动去重 ${rawKeys.length - parsedKeys.length} 条）` : ''}；服务端加密保存，界面仅显示尾号。`
                      : '提交非空 Key 会替换本档案全部 Key；留空保持现有配置。支持直接粘贴多行 Key 自动拆分为多条。'}
                </small>
              </div>
            )}
          </div>

          <div className="model-discovery-box">
            <div className="row between">
              <div>
                <strong>远端模型</strong>
                <p className="muted small">使用上方端点与密钥读取可用模型，无需手工输入 ID。</p>
              </div>
              <div className="row gap-sm">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setManualModelEntry((value) => !value)}
                >
                  <AppIcon
                    name={manualModelEntry ? 'filter' : 'edit'}
                    size={13}
                    aria-hidden="true"
                  />
                  {manualModelEntry ? '使用模型列表' : '手动填写 ID'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={discover}
                  disabled={probe.discover.isPending}
                >
                  <AppIcon
                    name={probe.discover.isPending ? 'loader' : 'download'}
                    size={13}
                    aria-hidden="true"
                    className={probe.discover.isPending ? 'spin' : ''}
                  />
                  {probe.discover.isPending ? '拉取中…' : '拉取模型列表'}
                </button>
              </div>
            </div>
            {models.length > 0 && (
              <div className="model-search-row">
                <input
                  className="input"
                  value={modelQuery}
                  aria-label="筛选模型列表"
                  onChange={(e) => setModelQuery(e.target.value)}
                  placeholder="按名称搜索模型，例如 gpt / deepseek / qwen"
                />
                <span>
                  {filteredModels.length}/{models.length}
                </span>
              </div>
            )}
            {manualModelEntry ? (
              <input
                className="input model-select"
                aria-label="模型 ID"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="输入供应商提供的模型 ID，例如 deepseek-v4-pro"
              />
            ) : (
              <Select
                className="input model-select"
                aria-label="模型列表"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                disabled={!models.length}
              >
                {!models.length && (
                  <option value={model}>请先拉取模型列表，或切换为手动填写</option>
                )}
                {models.length > 0 && model && !filteredModels.includes(model) && (
                  <option value={model}>{model}（当前已选）</option>
                )}
                {filteredModels.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </Select>
            )}
            {probe.discover.data && (
              <span className="test-result test-ok" role="status">
                <AppIcon name="check-circle" size={14} aria-hidden="true" />
                已发现 {probe.discover.data.models.length} 个模型 · {probe.discover.data.latency_ms}
                ms
              </span>
            )}
            {probe.discover.isError && (
              <span className="test-result test-fail" role="alert">
                <AppIcon name="circle-x" size={14} aria-hidden="true" />
                {probe.discover.error.message}
              </span>
            )}
          </div>
          <div className="segmented" role="group" aria-label="采样与推理模式">
            <button
              type="button"
              aria-pressed={parameterMode === 'temperature'}
              className={parameterMode === 'temperature' ? 'is-selected' : ''}
              onClick={() => setParameterMode('temperature')}
            >
              采样温度
            </button>
            <button
              type="button"
              aria-pressed={parameterMode === 'reasoning'}
              className={parameterMode === 'reasoning' ? 'is-selected' : ''}
              onClick={() => setParameterMode('reasoning')}
            >
              推理强度
            </button>
          </div>
          <div className="row gap">
            {parameterMode === 'temperature' ? (
              <label className="settings-item" style={{ flex: 1 }}>
                <span className="muted small">温度 {temperature.toFixed(2)}</span>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                />
              </label>
            ) : (
              <label className="field-label" style={{ flex: 1 }}>
                推理深度（低 / 中 / 高）
                <Select
                  className="input"
                  value={reasoningEffort}
                  onChange={(e) => setReasoningEffort(e.target.value as 'low' | 'medium' | 'high')}
                >
                  <option value="low">低 · 更快响应、节省耗时</option>
                  <option value="medium">中 · 均衡推理</option>
                  <option value="high">高 · 深度推演与复杂核验</option>
                </Select>
              </label>
            )}
            <label className="row gap-sm" style={{ alignItems: 'center' }}>
              <input
                type="checkbox"
                checked={isDefault}
                onChange={(e) => setIsDefault(e.target.checked)}
              />
              <span className="muted small">设为全局默认档案</span>
            </label>
          </div>

          <fieldset className="stack">
            <legend>模型容量</legend>
            <label className="field-label">
              上下文容量（token）
              <input
                className="input"
                type="number"
                min="1"
                step="1"
                value={contextWindow}
                aria-invalid={Boolean(capacityError)}
                aria-describedby={capacityError ? 'model-capacity-error' : undefined}
                onChange={(event) => setContextWindow(event.target.value)}
                placeholder="按渠道说明填写，例如 1000000"
              />
            </label>
            <p className="muted small">
              输入与输出共用的上下文窗口，用于组装时估算容量；留空使用保守估算，实际限制以渠道为准。
            </p>
            <label className="field-label">
              最大输出（token）
              <input
                className="input"
                type="number"
                min="1"
                step="1"
                value={maxOutput}
                aria-invalid={Boolean(capacityError)}
                aria-describedby={capacityError ? 'model-capacity-error' : undefined}
                onChange={(event) => setMaxOutput(event.target.value)}
                placeholder="留空：使用渠道默认"
              />
            </label>
            <p className="muted small">
              通常包含模型思考与回答正文。留空不发送输出上限；这不是任务累计 token 预算。
            </p>
            {capacityError && (
              <p id="model-capacity-error" className="error-text" role="alert">
                {capacityError}
              </p>
            )}
          </fieldset>

          {error && (
            <p className="error-text" role="alert">
              <AppIcon name="circle-x" size={14} aria-hidden="true" />
              {error}
            </p>
          )}

          {(probeData || probe.test.isPending || probe.test.isError) && (
            <div className="stack" style={{ gap: 6 }}>
              <p
                role={
                  probe.test.isError || (probeData && (!probeData.ok || Boolean(probeData.detail)))
                    ? 'alert'
                    : 'status'
                }
                className={`test-result ${
                  probe.test.isPending
                    ? 'test-pending'
                    : probeData?.ok
                      ? probeData.detail
                        ? 'test-pending'
                        : 'test-ok'
                      : 'test-fail'
                }`}
              >
                {probe.test.isPending ? (
                  '正在测试模型调用…'
                ) : probeData?.ok ? (
                  <>
                    <AppIcon
                      name={probeData.detail ? 'alert' : 'check-circle'}
                      size={14}
                      aria-hidden="true"
                    />
                    {probeData.detail
                      ? `部分可用 · ${probeData.latency_ms}ms · ${probeData.detail}`
                      : `连接可用 · ${probeData.latency_ms}ms`}
                  </>
                ) : (
                  <>
                    <AppIcon name="circle-x" size={14} aria-hidden="true" />
                    {probeData?.detail || probe.test.error?.message}
                  </>
                )}
              </p>
              {probeData?.keys && probeData.keys.length > 0 && (
                <ul
                  className="stack"
                  aria-label="逐 Key 检测结果"
                  style={{ listStyle: 'none', padding: 0, margin: 0, gap: 4 }}
                >
                  {probeData.keys.map((item: ModelKeyProbeResult) => {
                    const meta = KEY_STATUS_META[item.status] ?? KEY_STATUS_META.error
                    return (
                      <li key={item.slot} className="muted small row gap-sm" style={{ alignItems: 'center' }}>
                        <AppIcon
                          name={item.ok ? 'check-circle' : 'circle-x'}
                          size={13}
                          aria-hidden="true"
                        />
                        <span>Key #{item.slot}</span>
                        <code>{item.hint || '—'}</code>
                        <span>{meta.label}</span>
                        {item.detail ? <span>· {item.detail}</span> : null}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )}

          <div className="row between" style={{ marginTop: 8 }}>
            <div className="row gap-sm">
              <button className="btn btn-ghost" onClick={onCancel} type="button">
                取消
              </button>
              <button
                className="btn btn-outline"
                onClick={() => probe.test.mutate(probeBody)}
                disabled={probe.test.isPending || !model.trim() || Boolean(capacityError)}
                aria-busy={probe.test.isPending}
                type="button"
              >
                <AppIcon
                  name={probe.test.isPending ? 'loader' : 'activity'}
                  size={13}
                  aria-hidden="true"
                  className={probe.test.isPending ? 'spin' : ''}
                />
                测试当前配置
              </button>
            </div>
            <button
              className="btn btn-primary"
              onClick={submit}
              disabled={pending || !name.trim() || !model.trim() || Boolean(capacityError)}
              type="button"
            >
              <AppIcon
                name={pending ? 'loader' : 'save'}
                size={15}
                aria-hidden="true"
                className={pending ? 'spin' : ''}
              />
              {pending ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
