import { useState } from 'react'
import { agentIconName } from '../lib/agentIcons'
import { BUILTIN_BEHAVIORS } from '../lib/behaviors'
import type { AgentCard, ModelProfile, RoleInfo, TestResult } from '../types'
import { AppIcon, type AppIconName } from './AppIcon'

/**
 * V2 富交互一屏式编排角色与模型分配矩阵（Booktabs Role-Model Assignment Matrix）。
 * 支持行内绑定切换与未保存 Diff 预览、富能力指标选择浮层、慢思考实时防呆提示及行内连通测试。
 */

const ROLE_ICONS: Record<string, AppIconName> = {
  planner: 'route',
  researcher: 'search-code',
  reflector: 'refresh',
  synthesizer: 'file',
  critic: 'shield',
  data_analyst: 'chart',
  research_writer: 'file',
  survey_writer: 'file',
  paper_reader: 'book',
  reader_translation: 'book',
  peer_reviewer: 'shield',
  slide_writer: 'file',
  mindmap_writer: 'network',
}

const EFFORT_LABEL: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
}

function isSlowThinkingProfile(profile?: ModelProfile | null): boolean {
  if (!profile) return false
  if (profile.parameter_mode === 'reasoning') return true
  return /\b(r1|o1|o3|qwq|reasoner|thinking)\b/i.test(profile.model)
}

function formatContextWindow(tokens?: number | null): string {
  if (!tokens || tokens <= 0) return '默认窗口'
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M 窗口`
  return `${Math.round(tokens / 1000)}K 窗口`
}

function roleDisplayLabel(role: RoleInfo): string {
  if (role.name === 'reader_translation') return '文献对勘翻译（双语精读）'
  return role.label
}

export default function BuiltinRoleGallery({
  roles,
  overrides,
  profiles = [],
  draftBindings,
  onSelectModel,
  onProbeModel,
  probeState,
  onConfigure,
}: {
  roles: RoleInfo[]
  overrides?: ReadonlyMap<string, AgentCard>
  profiles?: ModelProfile[]
  draftBindings?: ReadonlyMap<string, string | null>
  onSelectModel?: (role: RoleInfo, profileId: string | null) => void
  onProbeModel?: (profileId: string) => void
  probeState?: Record<string, { pending?: boolean; result?: TestResult; error?: string }>
  onConfigure?: (role: RoleInfo) => void
}) {
  const [openPickerRole, setOpenPickerRole] = useState<string | null>(null)
  const builtins = roles.filter((role) => role.builtin)
  if (!builtins.length) return null

  const defaultProfile = profiles.find((p) => p.is_default) ?? null
  const profileById = new Map(profiles.map((p) => [p.id, p]))

  return (
    <section className="builtin-rail" aria-label="内置角色">
      <div className="role-matrix-wrap">
        <table className="booktabs role-matrix-table" aria-label="阶段角色模型分配矩阵">
          <colgroup>
            <col className="role-col-identity" />
            <col className="role-col-duty" />
            <col className="role-col-binding" />
            <col className="role-col-spec" />
            <col className="role-col-health" />
            <col className="role-col-action" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">编排阶段与角色</th>
              <th scope="col">职责说明</th>
              <th scope="col">绑定模型档案</th>
              <th scope="col">能力 / 策略</th>
              <th scope="col">连通性状态</th>
              <th scope="col" className="role-matrix-col-action">
                指令与契约
              </th>
            </tr>
          </thead>
          <tbody>
            {builtins.map((role, index) => {
              const pos = String(index + 1).padStart(2, '0')
              const label = roleDisplayLabel(role)
              const override = overrides?.get(role.name)
              const isCustomized = Boolean(
                override && override.enabled && override.system_prompt.trim(),
              )
              const isMuted = Boolean(override && !override.enabled)
              const hasMutedCustomPrompt = Boolean(
                override && !override.enabled && override.system_prompt.trim(),
              )
              const savedProfileId =
                override && override.enabled ? (override.model_profile_id ?? null) : null
              const hasDraft = draftBindings?.has(role.name) ?? false
              const effectiveProfileId = hasDraft
                ? (draftBindings?.get(role.name) ?? null)
                : savedProfileId
              const isDirty = hasDraft && effectiveProfileId !== savedProfileId

              const savedProfile = savedProfileId ? (profileById.get(savedProfileId) ?? null) : null
              const effectiveProfile = effectiveProfileId
                ? (profileById.get(effectiveProfileId) ?? null)
                : defaultProfile
              const savedModelLabel =
                savedProfile?.name ??
                (override && override.enabled && override.model_profile_name
                  ? override.model_profile_name
                  : defaultProfile
                    ? `${defaultProfile.name}（默认）`
                    : '全局默认')
              const nextModelLabel = effectiveProfileId
                ? (profileById.get(effectiveProfileId)?.name ?? '指定档案')
                : defaultProfile
                  ? `${defaultProfile.name}（默认）`
                  : '全局默认'

              const slowModel = isSlowThinkingProfile(effectiveProfile)
              const isTranslation = role.name === 'reader_translation'
              const isHighConcurrencyRetriever = role.name === 'researcher'
              const probeInfo = effectiveProfile ? probeState?.[effectiveProfile.id] : undefined
              const keyCount = effectiveProfile?.api_key_set
                ? (effectiveProfile.api_key_count ?? 1)
                : 0
              const pickerOpen = openPickerRole === role.name
              const selectedOptionTitle = effectiveProfileId
                ? (() => {
                    const matched = profileById.get(effectiveProfileId)
                    return matched
                      ? `${matched.name} · ${matched.model}（${formatContextWindow(matched.context_window_tokens)} · ${matched.api_key_set ? `${matched.api_key_count ?? 1} Key` : '未配密钥'}）`
                      : nextModelLabel
                  })()
                : defaultProfile
                  ? `全局默认（${defaultProfile.name} · ${defaultProfile.model}）`
                  : '继承全局默认模型'

              return (
                <tr
                  key={role.name}
                  className={`builtin-card builtin-role-card builtin-matrix-row${isDirty ? ' is-dirty' : ''}${isTranslation ? ' is-realtime' : ''}`}
                  data-pos={pos}
                >
                  <td className="role-matrix-identity">
                    <div className="builtin-card-title">
                      <span className="builtin-card-index">{pos}</span>
                      <span className="builtin-card-glyph" aria-hidden="true">
                        <AppIcon name={ROLE_ICONS[role.name] ?? agentIconName(role.icon)} size={16} />
                      </span>
                      <div className="builtin-card-name">
                        <div className="role-matrix-name-line">
                          <strong>{label}</strong>
                          {isTranslation ? (
                            <span className="builtin-badge translation">双语精读</span>
                          ) : (
                            role.produces_report && (
                              <span className="builtin-badge report">产出报告</span>
                            )
                          )}
                          {isCustomized && (
                            <span className="builtin-badge customized">已定制指令</span>
                          )}
                          {isMuted && <span className="builtin-badge muted">定制已停用</span>}
                        </div>
                        <code aria-hidden="true">{role.name}</code>
                      </div>
                    </div>
                  </td>

                  <td className="role-matrix-duty">
                    {role.description && <p className="builtin-card-desc">{role.description}</p>}
                    {isDirty && (
                      <span className="role-diff-stamp" role="status">
                        已变更：{savedModelLabel}{' '}
                        <AppIcon name="arrow-right" size={11} aria-hidden="true" />{' '}
                        {nextModelLabel}
                      </span>
                    )}
                    {hasMutedCustomPrompt && (
                      <span className="role-guardrail-note is-caution">
                        该角色有已停用的自定义指令，绑定模型将一并启用
                      </span>
                    )}
                    {isTranslation && (
                      <span className={`role-guardrail-note${slowModel ? ' is-caution' : ''}`}>
                        {slowModel
                          ? '实时交互防呆：慢思考模型耗时长，运行期已自动锁定低思考档（推理深度：低）防整页超时'
                          : '实时交互保护：双语精读默认锁定低思考档位防整页翻译超时'}
                      </span>
                    )}
                    {isHighConcurrencyRetriever && slowModel && (
                      <span className="role-guardrail-note is-caution">
                        高并发取证提示：深度推理模型单次检索耗时偏高，建议优先选用高吞吐模型
                      </span>
                    )}
                  </td>

                  <td className="role-matrix-binding">
                    {onSelectModel && BUILTIN_BEHAVIORS[role.name] && profiles.length > 0 ? (
                      <div className="role-picker-cell">
                        <select
                          className="input input-sm role-model-select"
                          aria-label={`${label}绑定模型档案`}
                          title={selectedOptionTitle}
                          value={effectiveProfileId ?? ''}
                          onChange={(event) =>
                            onSelectModel(role, event.target.value || null)
                          }
                        >
                          <option value="">
                            {defaultProfile
                              ? `全局默认（${defaultProfile.name} · ${defaultProfile.model}）`
                              : '继承全局默认模型'}
                          </option>
                          {profiles.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} · {p.model}（{formatContextWindow(p.context_window_tokens)} ·{' '}
                              {p.api_key_set ? `${p.api_key_count ?? 1} Key` : '未配密钥'}）
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm role-capability-trigger"
                          aria-expanded={pickerOpen}
                          onClick={() =>
                            setOpenPickerRole((cur) => (cur === role.name ? null : role.name))
                          }
                        >
                          指标选型
                        </button>
                        {pickerOpen && (
                          <div
                            className="role-capability-popover"
                            role="region"
                            aria-label={`${label}候选模型能力指标`}
                          >
                            <div className="role-capability-head">
                              <span>为「{pos} {label}」核对档案能力与多 Key 池</span>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => setOpenPickerRole(null)}
                              >
                                关闭
                              </button>
                            </div>
                            <ul className="role-capability-list">
                              {profiles.map((p) => {
                                const selected =
                                  (effectiveProfileId ?? defaultProfile?.id ?? '') === p.id
                                const slow = isSlowThinkingProfile(p)
                                const pKeys = p.api_key_set ? (p.api_key_count ?? 1) : 0
                                return (
                                  <li key={p.id} className={selected ? 'is-selected' : ''}>
                                    <div
                                      className="role-capability-option"
                                      role="option"
                                      aria-selected={selected}
                                      tabIndex={0}
                                      onClick={() => {
                                        onSelectModel(role, p.id)
                                        setOpenPickerRole(null)
                                      }}
                                      onKeyDown={(event) => {
                                        if (event.key === 'Enter' || event.key === ' ') {
                                          event.preventDefault()
                                          onSelectModel(role, p.id)
                                          setOpenPickerRole(null)
                                        }
                                      }}
                                    >
                                      <div className="role-capability-top">
                                        <strong>
                                          {p.name} · {p.model}
                                          {selected && (
                                            <>
                                              {' '}
                                              <AppIcon name="check" size={12} aria-hidden="true" />
                                            </>
                                          )}
                                        </strong>
                                        <span className="role-capability-pool">
                                          <AppIcon
                                            name={pKeys > 0 ? 'check-circle' : 'circle-dashed'}
                                            size={12}
                                            aria-hidden="true"
                                          />
                                          {pKeys > 0 ? ` ${pKeys} 个 Key 轮询` : ' 未设 Key'}
                                        </span>
                                      </div>
                                      <div className="role-capability-tags">
                                        <span>{formatContextWindow(p.context_window_tokens)}</span>
                                        <span>JSON / 工具支持</span>
                                        <span>
                                          {p.parameter_mode === 'reasoning'
                                            ? `推理深度：${EFFORT_LABEL[p.reasoning_effort] ?? p.reasoning_effort}`
                                            : `温度 ${p.temperature}`}
                                        </span>
                                      </div>
                                      {(isTranslation || isHighConcurrencyRetriever) && slow && (
                                        <small className="role-capability-warn">
                                          防呆提示：长思考链在实时翻译或高并发取证中延迟较高，更适合规划与逐句核验
                                        </small>
                                      )}
                                    </div>
                                  </li>
                                )
                              })}
                            </ul>
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="builtin-badge model">
                        {override?.enabled && override.model_profile_name
                          ? override.model_profile_name
                          : defaultProfile
                            ? `${defaultProfile.name}（默认）`
                            : '继承全局默认'}
                      </span>
                    )}
                  </td>

                  <td className="role-matrix-spec tabular">
                    {effectiveProfile ? (
                      <div className="role-spec-stack">
                        <span>
                          {effectiveProfile.parameter_mode === 'reasoning'
                            ? `推理深度:${EFFORT_LABEL[effectiveProfile.reasoning_effort] ?? effectiveProfile.reasoning_effort}`
                            : `temp ${effectiveProfile.temperature}`}
                        </span>
                        <small>{formatContextWindow(effectiveProfile.context_window_tokens)}</small>
                      </div>
                    ) : (
                      <span className="muted small">默认策略</span>
                    )}
                  </td>

                  <td className="role-matrix-health">
                    {effectiveProfile ? (
                      <div className="role-health-cell">
                        <span
                          className={`role-health-dot ${
                            probeInfo?.result
                              ? probeInfo.result.ok
                                ? 'is-ok'
                                : 'is-fail'
                              : keyCount > 0
                                ? 'is-ready'
                                : 'is-warn'
                          }`}
                        >
                          {probeInfo?.pending
                            ? '探测中…'
                            : probeInfo?.result
                              ? probeInfo.result.ok
                                ? `实测 ${probeInfo.result.latency_ms}ms`
                                : '探测异常'
                              : probeInfo?.error
                                ? '连接失败'
                                : keyCount > 0
                                  ? `就绪 · ${keyCount} Key`
                                  : '待配密钥'}
                        </span>
                        {onProbeModel && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm role-probe-btn"
                            disabled={Boolean(probeInfo?.pending)}
                            onClick={() => onProbeModel(effectiveProfile.id)}
                          >
                            探测
                          </button>
                        )}
                      </div>
                    ) : (
                      <span className="muted small">全局兜底</span>
                    )}
                  </td>

                  <td className="role-matrix-col-action">
                    {onConfigure && BUILTIN_BEHAVIORS[role.name] && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onConfigure(role)}
                        aria-label={`配置${role.label}`}
                      >
                        {override ? '编辑契约' : '配置指令'}
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
