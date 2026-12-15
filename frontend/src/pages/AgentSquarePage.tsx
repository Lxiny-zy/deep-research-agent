import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import '../styles/views/studio.css'
import { testModel } from '../api/client'
import AgentCardEditor, { type RolePreset } from '../components/AgentCardEditor'
import BuiltinRoleGallery from '../components/BuiltinRoleGallery'
import { useConfirm } from '../components/ConfirmDialog'
import PageHeader from '../components/PageHeader'
import ModelProfileCard from '../components/ModelProfileCard'
import ModelProfileEditor from '../components/ModelProfileEditor'
import SearchKeyCard from '../components/SearchKeyCard'
import SearchProfilesManager from '../components/SearchProfilesManager'
import { Select } from '../components/Select'
import { useToast } from '../components/ToastProvider'
import { useSearchProfiles, useSearchResourceImpact } from '../hooks/useSearchProfiles'
import { useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard'
import { SEARCH_PROVIDERS, searchSelectionNames } from '../lib/searchProfiles'
import Skeleton from '../components/Skeleton'
import EmptyState from '../components/EmptyState'
import { AgentGlyph, AppIcon, type AppIconName } from '../components/AppIcon'
import {
  useAgentMutations,
  useAgents,
  useModelMutations,
  useModels,
  useRoles,
  useSearchKeyMutations,
  useSearchKeys,
} from '../hooks/useCatalog'
import { behaviorLabel, BUILTIN_BEHAVIORS } from '../lib/behaviors'
import type {
  AgentCard,
  AgentCardInput,
  ModelProfile,
  ModelProfileInput,
  RoleInfo,
  SearchKeyInput,
  TestResult,
} from '../types'

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : '操作失败'
}

type Tab = 'agents' | 'models' | 'keys'

// 每次打开弹窗都是一个独立的编辑会话：
// 错误与保存中状态按会话 key 隔离，避免上一次失败的提示残留到新弹窗。
type EditSession<T> = {
  key: number
  item: T | null // null＝新建
  preset?: RolePreset
}

const TABS: { key: Tab; code: string; label: string; sub: string; icon: AppIconName }[] = [
  { key: 'agents', code: '01', label: '角色分配矩阵', sub: '阶段绑定与指令契约', icon: 'users' },
  { key: 'models', code: '02', label: '模型档案', sub: '端点与多 Key 轮询池', icon: 'server' },
  { key: 'keys', code: '03', label: '检索资源', sub: '先配密钥池 · 再建档案', icon: 'key' },
]

const ROLE_GROUPS: {
  id: 'reasoning' | 'writing' | 'retrieval'
  label: string
  roles: string[]
}[] = [
  {
    id: 'reasoning',
    label: '推理与核验组',
    roles: ['planner', 'reflector', 'critic', 'data_analyst'],
  },
  {
    id: 'writing',
    label: '成稿与审校组',
    roles: [
      'synthesizer',
      'research_writer',
      'survey_writer',
      'paper_reader',
      'peer_reviewer',
      'slide_writer',
      'mindmap_writer',
    ],
  },
  {
    id: 'retrieval',
    label: '取证与翻译组',
    roles: ['researcher', 'reader_translation'],
  },
]

function roleDisplayLabel(role: RoleInfo): string {
  if (role.name === 'reader_translation') return '文献对勘翻译（双语精读）'
  return role.label
}

export default function AgentSquarePage() {
  const tabsId = useId()
  const confirm = useConfirm()
  const toast = useToast()
  const [searchParams, setSearchParams] = useSearchParams()
  const agents = useAgents()
  const models = useModels()
  const keys = useSearchKeys()
  const searchProfiles = useSearchProfiles()
  const resourceImpact = useSearchResourceImpact()
  const roles = useRoles()
  const agentM = useAgentMutations()
  const modelM = useModelMutations()
  const keyM = useSearchKeyMutations()

  const requestedTab = searchParams.get('tab')
  const tab: Tab = requestedTab === 'models' || requestedTab === 'keys' ? requestedTab : 'agents'
  function setTab(nextTab: Tab) {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous)
        if (nextTab === 'agents') next.delete('tab')
        else next.set('tab', nextTab)
        return next
      },
      { replace: true },
    )
  }

  const sessionSequence = useRef(0)
  const [agentSession, setAgentSession] = useState<EditSession<AgentCard> | undefined>(undefined)
  const [modelSession, setModelSession] = useState<EditSession<ModelProfile> | undefined>(undefined)
  const [savingSessionKey, setSavingSessionKey] = useState<number | null>(null)
  const [saveErrors, setSaveErrors] = useState<Record<number, string>>({})
  const [newKey, setNewKey] = useState<SearchKeyInput>({
    provider: 'tavily',
    label: '',
    api_key: '',
    priority: 0,
  })
  const [newKeyPriority, setNewKeyPriority] = useState('0')
  const [toggleKeyError, setToggleKeyError] = useState('')

  // V2 矩阵待保存变更集（roleName -> profileId | null）与连通性探针状态
  const savingBatchRef = useRef(false)
  const [draftBindings, setDraftBindings] = useState<Map<string, string | null>>(() => new Map())
  const [batchProfileId, setBatchProfileId] = useState('')
  const [savingBatch, setSavingBatch] = useState(false)
  const [batchFailed, setBatchFailed] = useState<
    Array<{ roleName: string; label: string; reason: string }>
  >([])
  const [probeState, setProbeState] = useState<
    Record<string, { pending?: boolean; result?: TestResult; error?: string }>
  >({})

  const profiles = useMemo(() => models.data ?? [], [models.data])
  const builtinRoles = useMemo(
    () => (roles.data ?? []).filter((r) => r.builtin),
    [roles.data],
  )
  const overridesMap = useMemo(
    () =>
      new Map(
        (agents.data ?? [])
          .filter((a) => BUILTIN_BEHAVIORS[a.name])
          .map((a) => [a.name, a]),
      ),
    [agents.data],
  )

  const effectiveBatchProfileId = batchProfileId || profiles[0]?.id || ''
  const selectedBatchProfile = profiles.find((p) => p.id === effectiveBatchProfileId)

  const dirtyEntries = useMemo(() => {
    const entries: Array<{ role: RoleInfo; nextProfileId: string | null }> = []
    for (const [roleName, nextProfileId] of draftBindings.entries()) {
      const role = builtinRoles.find((item) => item.name === roleName)
      if (!role) continue
      const existing = overridesMap.get(roleName)
      const savedProfileId =
        existing && existing.enabled ? (existing.model_profile_id ?? null) : null
      if (nextProfileId !== savedProfileId) {
        entries.push({ role, nextProfileId })
      }
    }
    return entries
  }, [draftBindings, builtinRoles, overridesMap])

  const activeBatchFailed = useMemo(
    () =>
      batchFailed.filter((item) =>
        dirtyEntries.some((entry) => entry.role.name === item.roleName),
      ),
    [batchFailed, dirtyEntries],
  )

  const handleSelectRoleModel = useCallback((role: RoleInfo, profileId: string | null) => {
    setDraftBindings((prev) => {
      const next = new Map(prev)
      next.set(role.name, profileId)
      return next
    })
  }, [])

  function applyGroupBatch(groupRoleNames: string[]) {
    if (!effectiveBatchProfileId) return
    setDraftBindings((prev) => {
      const next = new Map(prev)
      for (const roleName of groupRoleNames) {
        if (builtinRoles.some((r) => r.name === roleName) && BUILTIN_BEHAVIORS[roleName]) {
          next.set(roleName, effectiveBatchProfileId)
        }
      }
      return next
    })
  }

  const commitMatrixChanges = useCallback(async () => {
    if (!dirtyEntries.length || savingBatchRef.current) return
    savingBatchRef.current = true
    try {
      const mutedPromptEntries = dirtyEntries.filter(({ role, nextProfileId }) => {
        if (!nextProfileId) return false
        const existing = overridesMap.get(role.name)
        return Boolean(existing && !existing.enabled && existing.system_prompt.trim())
      })

      let entriesToSave = dirtyEntries
      if (mutedPromptEntries.length > 0) {
        const roleNames = mutedPromptEntries.map((e) => roleDisplayLabel(e.role)).join('、')
        const hasOtherEntries = dirtyEntries.length > mutedPromptEntries.length
        const accepted = await confirm({
          title: '将同时启用已停用的自定义指令',
          message: hasOtherEntries
            ? `以下角色含有已停用的自定义指令：${roleNames}。确认将一并启用并保存全部变更；取消将跳过这些角色、仅保存其余变更。`
            : `以下角色含有已停用的自定义指令：${roleNames}。绑定模型将同时启用这些角色卡及其自定义指令。`,
          confirmLabel: '启用并保存',
        })
        if (!accepted) {
          const skippedNames = new Set(mutedPromptEntries.map((e) => e.role.name))
          entriesToSave = dirtyEntries.filter((e) => !skippedNames.has(e.role.name))
        }
      }

      if (!entriesToSave.length) return

      setSavingBatch(true)
      setBatchFailed([])
      const results = await Promise.allSettled(
        entriesToSave.map(({ role, nextProfileId }) => {
          const existing = overridesMap.get(role.name)
          return existing
            ? agentM.update.mutateAsync({
                id: existing.id,
                body: {
                  enabled: true,
                  model_profile_id: nextProfileId,
                },
              })
            : agentM.create.mutateAsync({
                name: role.name,
                display_name: roleDisplayLabel(role),
                behavior: BUILTIN_BEHAVIORS[role.name],
                model_profile_id: nextProfileId,
                prompt_mode: 'append',
                system_prompt: '',
              })
        }),
      )

      const failedItems: Array<{ roleName: string; label: string; reason: string }> = []
      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          const entry = entriesToSave[index]
          failedItems.push({
            roleName: entry.role.name,
            label: roleDisplayLabel(entry.role),
            reason: errMsg(result.reason),
          })
        }
      })

      setDraftBindings((prev) => {
        const next = new Map(prev)
        entriesToSave.forEach(({ role }, index) => {
          if (results[index].status === 'fulfilled') {
            next.delete(role.name)
          }
        })
        return next
      })

      setBatchFailed(failedItems)
      if (failedItems.length === 0) {
        toast.show({
          tone: 'success',
          title: `已保存 ${entriesToSave.length} 项角色模型分配`,
        })
      } else {
        toast.show({
          tone: 'error',
          title: `${failedItems.length} 项未保存`,
          detail: `${failedItems.map((item) => item.label).join('、')}，可再次保存重试`,
        })
      }
    } finally {
      savingBatchRef.current = false
      setSavingBatch(false)
    }
  }, [dirtyEntries, overridesMap, confirm, agentM, toast])

  useUnsavedChangesGuard(
    dirtyEntries.length > 0,
    '角色模型分配尚有未保存的更改，离开当前页面将会丢失，是否放弃更改并离开？',
    { title: '有未保存的角色模型分配', ignoreSearch: true },
  )

  useEffect(() => {
    if (tab !== 'agents' || dirtyEntries.length === 0) return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void commitMatrixChanges()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [tab, dirtyEntries.length, commitMatrixChanges])

  const handleProbeModel = useCallback(async (profileId: string) => {
    setProbeState((prev) => ({ ...prev, [profileId]: { pending: true } }))
    try {
      const result = await testModel(profileId)
      setProbeState((prev) => ({ ...prev, [profileId]: { pending: false, result } }))
    } catch (cause) {
      setProbeState((prev) => ({
        ...prev,
        [profileId]: { pending: false, error: errMsg(cause) },
      }))
    }
  }, [])

  function openAgentEditor(agent: AgentCard | null) {
    setAgentSession({ key: ++sessionSequence.current, item: agent })
  }

  function openModelEditor(model: ModelProfile | null) {
    setModelSession({ key: ++sessionSequence.current, item: model })
  }

  function sessionOptions(sessionKey: number, close: () => void) {
    setSavingSessionKey(sessionKey)
    setSaveErrors((current) => {
      const next = { ...current }
      delete next[sessionKey]
      return next
    })
    return {
      onSuccess: () => close(),
      onError: (error: unknown) => {
        setSaveErrors((current) => ({ ...current, [sessionKey]: errMsg(error) }))
      },
      onSettled: () => {
        setSavingSessionKey((current) => (current === sessionKey ? null : current))
      },
    }
  }

  function saveAgent(body: AgentCardInput) {
    const session = agentSession
    if (!session) return
    const options = sessionOptions(session.key, () => {
      setAgentSession((current) => (current?.key === session.key ? undefined : current))
      toast.show({ tone: 'success', title: session.item ? '角色配置已更新' : '已创建角色配置' })
    })
    if (session.item) agentM.update.mutate({ id: session.item.id, body }, options)
    else agentM.create.mutate(body, options)
  }

  function saveModel(body: ModelProfileInput) {
    const session = modelSession
    if (!session) return
    const options = sessionOptions(session.key, () => {
      setModelSession((current) => (current?.key === session.key ? undefined : current))
      toast.show({ tone: 'success', title: session.item ? '模型档案已更新' : '已新建模型档案' })
    })
    if (session.item) modelM.update.mutate({ id: session.item.id, body }, options)
    else modelM.create.mutate(body, options)
  }

  function addKey() {
    const apiKey = newKey.api_key?.trim() ?? ''
    if (!apiKey) return
    const parsedPriority = newKeyPriority.trim() === '' ? 0 : Number(newKeyPriority)
    const priority =
      Number.isFinite(parsedPriority) && parsedPriority >= 0 ? Math.trunc(parsedPriority) : 0
    setToggleKeyError('')
    keyM.create.mutate(
      {
        provider: newKey.provider,
        label: newKey.label?.trim(),
        api_key: apiKey,
        priority,
      },
      {
        onSuccess: () => {
          setNewKey({ provider: newKey.provider, label: '', api_key: '', priority: 0 })
          setNewKeyPriority('0')
          toast.show({ tone: 'success', title: '已添加检索 Key' })
        },
      },
    )
  }

  const totalKeyCount = profiles.reduce(
    (sum, p) => sum + (p.api_key_set ? (p.api_key_count ?? 1) : 0),
    0,
  )

  return (
    <div className="stack page-stack catalog-page">
      <PageHeader page="agents" title="角色与模型">
        为不同研究阶段指定模型档案、维护专属角色指令，并配置检索密钥与服务档案。
      </PageHeader>

      <div className="studio-console-layout">
        <aside className="studio-console-sidebar" aria-label="角色与模型控制台导航">
          <div className="studio-console-kicker" aria-hidden="true">
            角色与模型
          </div>
          <div className="tabs agent-tabs studio-console-tabs" role="tablist" aria-label="角色广场分类">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                id={`${tabsId}-${t.key}`}
                aria-controls={`${tabsId}-${t.key}-panel`}
                tabIndex={tab === t.key ? 0 : -1}
                className={`tab studio-console-tab${tab === t.key ? ' active' : ''}`}
                onClick={() => setTab(t.key)}
                onKeyDown={(event) => {
                  const index = TABS.findIndex((item) => item.key === t.key)
                  const next =
                    event.key === 'ArrowRight' || event.key === 'ArrowDown'
                      ? (index + 1) % TABS.length
                      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                        ? (index + TABS.length - 1) % TABS.length
                        : event.key === 'Home'
                          ? 0
                          : event.key === 'End'
                            ? TABS.length - 1
                            : null
                  if (next === null) return
                  event.preventDefault()
                  setTab(TABS[next].key)
                  document.getElementById(`${tabsId}-${TABS[next].key}`)?.focus()
                }}
              >
                <span className="studio-console-tab-top">
                  <span className="agent-tab-code" aria-hidden="true">
                    {t.code}
                  </span>
                  <AppIcon name={t.icon} size={14} aria-hidden="true" />
                  <strong>{t.label}</strong>
                </span>
                <small className="studio-console-tab-sub">
                  {t.key === 'agents' && dirtyEntries.length > 0
                    ? `${builtinRoles.length} 个角色 · ${dirtyEntries.length} 项待保存`
                    : t.sub}
                </small>
              </button>
            ))}
          </div>

          <section className="studio-guard-card" aria-label="当前配置">
            <div className="studio-guard-title">当前配置</div>
            <dl className="studio-guard-list">
              <div>
                <dt>模型档案</dt>
                <dd>{profiles.length} 组</dd>
              </div>
              <div>
                <dt>可用密钥</dt>
                <dd style={totalKeyCount === 0 ? { color: 'var(--warning-text)' } : undefined}>
                  {totalKeyCount} 个
                  {totalKeyCount === 0 && (
                    <>
                      {' · '}
                      <a
                        href="#models"
                        className="inline-link"
                        onClick={(event) => {
                          event.preventDefault()
                          setTab('models')
                        }}
                      >
                        去添加
                      </a>
                    </>
                  )}
                </dd>
              </div>
            </dl>
          </section>
        </aside>

        <div className="studio-console-main">
          {/* ── 01 角色分配矩阵 ── */}
          {tab === 'agents' && (
            <section
              className="panel catalog-panel specular-card anim-reveal"
              role="tabpanel"
              id={`${tabsId}-agents-panel`}
              aria-labelledby={`${tabsId}-agents`}
              tabIndex={0}
            >
              <div className="panel-header">
                <div>
                  <span className="atelier-kicker" aria-hidden="true">
                    01 · 编排阶段角色分配
                  </span>
                  <h2 className="panel-title">编排阶段角色与模型分配矩阵</h2>
                  <p className="hint">
                    可按职能组批量套用模型，并对已绑定的模型发一条短样本测试延迟。
                  </p>
                </div>
              </div>

              <div className="catalog-panel-body">
                {profiles.length > 0 && (
                  <div className="matrix-batch-bar" role="region" aria-label="按职能组批量套用">
                    <div className="matrix-batch-target">
                      <span>批量职能套用：</span>
                      <Select
                        className="input-sm matrix-batch-select"
                        aria-label="批量套用目标模型档案"
                        title={
                          selectedBatchProfile
                            ? `${selectedBatchProfile.name} · ${selectedBatchProfile.model}`
                            : undefined
                        }
                        value={effectiveBatchProfileId}
                        menuMinWidth={260}
                        options={profiles.map((p) => {
                          const pKeys = p.api_key_set ? (p.api_key_count ?? 1) : 0
                          return {
                            value: p.id,
                            label: `${p.name} · ${p.model}`,
                            meta: pKeys > 0 ? `${pKeys} Key` : '未配密钥',
                            tone: pKeys > 0 ? 'ready' : 'warn',
                          }
                        })}
                        onChange={(event) => setBatchProfileId(event.target.value)}
                      />
                    </div>
                    <div className="matrix-batch-groups">
                      {ROLE_GROUPS.map((group) => (
                        <button
                          key={group.id}
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => applyGroupBatch(group.roles)}
                        >
                          套用至「{group.label}」
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {activeBatchFailed.length > 0 && (
                  <p className="error-text" role="alert">
                    <AppIcon name="circle-x" size={14} aria-hidden="true" />
                    <span>
                      {activeBatchFailed.length} 项角色绑定未保存：
                      {activeBatchFailed
                        .map((item) =>
                          item.reason && item.reason !== '操作失败'
                            ? `${item.label}（${item.reason}）`
                            : item.label,
                        )
                        .join('、')}
                      ，未保存项已保留，可再次保存重试。
                    </span>
                  </p>
                )}

                {roles.isLoading && <Skeleton rows={2} />}
                {roles.isError && (
                  <p className="error-text" role="alert">
                    内置角色加载失败：{errMsg(roles.error)}
                  </p>
                )}

                <BuiltinRoleGallery
                  roles={roles.data ?? []}
                  overrides={overridesMap}
                  profiles={profiles}
                  draftBindings={draftBindings}
                  onSelectModel={handleSelectRoleModel}
                  onProbeModel={handleProbeModel}
                  probeState={probeState}
                  onConfigure={(role) => {
                    const existing = agents.data?.find((card) => card.name === role.name)
                    if (existing) openAgentEditor(existing)
                    else
                      setAgentSession({
                        key: ++sessionSequence.current,
                        item: null,
                        preset: {
                          name: role.name,
                          display_name: roleDisplayLabel(role),
                          behavior: BUILTIN_BEHAVIORS[role.name],
                        },
                      })
                  }}
                />

                {profiles.length > 0 && (
                  <div className="matrix-keypool-bench" aria-label="模型多 Key 池与连通测试">
                    <div className="matrix-keypool-head">
                      <strong>多 Key 轮询池与连通测试</strong>
                      <span className="hint">
                        点击档案右侧按钮发一条短样本测试连接，核验端点延迟与凭据可用性。
                      </span>
                    </div>
                    <div className="matrix-keypool-grid">
                      {profiles.map((p) => {
                        const state = probeState[p.id]
                        const hints = p.api_key_hints?.length
                          ? p.api_key_hints.join(' · ')
                          : p.api_key_hint || '未配密钥'
                        return (
                          <div key={p.id} className="matrix-keypool-card">
                            <div className="matrix-keypool-meta">
                              <strong>
                                {p.name}
                                {p.is_default ? '（默认）' : ''}
                              </strong>
                              <small>
                                {p.api_key_set
                                  ? `${p.api_key_count ?? 1} 枚 Key 轮询 (${hints})`
                                  : '尚未设置 API Key'}
                              </small>
                              {state?.result && (
                                <span
                                  className={`test-result ${state.result.ok ? 'test-ok' : 'test-fail'}`}
                                  role="status"
                                >
                                  {state.result.ok
                                    ? `实测通过 · ${state.result.latency_ms}ms`
                                    : state.result.detail || '实测未通过'}
                                </span>
                              )}
                              {state?.error && (
                                <span className="test-result test-fail" role="alert">
                                  {state.error}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={Boolean(state?.pending)}
                              onClick={() => void handleProbeModel(p.id)}
                            >
                              <AppIcon
                                name={state?.pending ? 'loader' : 'play'}
                                size={13}
                                className={state?.pending ? 'spin' : ''}
                                aria-hidden="true"
                              />
                              {state?.pending ? '测试中…' : '测试连接'}
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}

                <div className="catalog-section-head custom-follow">
                  <h3 className="builtin-rail-title">已保存的角色专属契约</h3>
                  <span className="hint">
                    在上方矩阵中定制过指令、检索范围或模型的角色列于此处；停用或删除即恢复内置默认。
                  </span>
                </div>

                {agents.isLoading && <Skeleton rows={4} />}
                {agents.isError && (
                  <p className="error-text" role="alert">
                    <AppIcon name="circle-x" size={14} aria-hidden="true" />
                    {errMsg(agents.error)}
                  </p>
                )}
                {(agentM.remove.isError ||
                  (agentM.update.isError && activeBatchFailed.length === 0)) &&
                  !agentSession && (
                    <p className="error-text" role="alert">
                      {errMsg(agentM.remove.error ?? agentM.update.error)}
                    </p>
                  )}
                {!agents.isLoading && !agents.isError && agents.data?.length === 0 && (
                  <EmptyState
                    icon="user-cog"
                    title="尚未定制任何角色"
                    description="在上方矩阵选择一个内置角色，单独设置领域提示词、绑定模型与专属检索档案。"
                  />
                )}

                {agents.data && agents.data.length > 0 && (
                  <div className="card-grid custom-role-grid">
                    {agents.data.map((a, index) => {
                      const roleNo = String(index + 1).padStart(2, '0')
                      return (
                        <div
                          key={a.id}
                          className={`role-card catalog-card custom-role-card specular-card${a.enabled ? '' : ' disabled'}`}
                          data-card-size="fixed"
                          data-card-index={`R-${roleNo}`}
                          data-behavior={a.behavior}
                          title={a.display_name || a.name}
                        >
                          <span className="catalog-card-accent" aria-hidden="true" />
                          <div className="catalog-card-top">
                            <span className="catalog-card-index">§ {roleNo}</span>
                            <span className="badge">{behaviorLabel(a.behavior)}</span>
                          </div>
                          <div className="catalog-card-title">
                            <span className="catalog-card-glyph" aria-hidden="true">
                              <AgentGlyph icon={a.icon} behavior={a.behavior} size={18} />
                            </span>
                            <div className="catalog-card-name">
                              <strong>{a.display_name || a.name}</strong>
                              <code className="catalog-card-code">{a.name}</code>
                            </div>
                          </div>
                          <p className="catalog-card-desc">
                            {a.description?.trim() ||
                              (BUILTIN_BEHAVIORS[a.name]
                                ? '内置角色的专属配置。'
                                : '未绑定内置角色的独立卡片。')}
                          </p>
                          <p className="hint catalog-card-scope">
                            {BUILTIN_BEHAVIORS[a.name]
                              ? a.enabled
                                ? '已绑定同名内置角色，新任务自动使用'
                                : '已停用，任务使用内置配置'
                              : '未绑定内置角色，当前任务流程不会使用'}
                          </p>
                          <div
                            className="catalog-card-detail"
                            title={`模型：${a.model_profile_name ?? '默认档案'}`}
                          >
                            <AppIcon name="server" size={13} aria-hidden="true" />
                            <span>模型：{a.model_profile_name ?? '默认档案'}</span>
                          </div>
                          {a.behavior === 'research' && (
                            <p className="hint catalog-card-search">
                              检索：
                              {a.search_profile_ids
                                ? searchSelectionNames(
                                    a.search_profile_ids,
                                    searchProfiles.data ?? [],
                                  )
                                : '继承全局默认检索档案'}
                            </p>
                          )}
                          <div className="role-card-foot catalog-card-foot">
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() =>
                                agentM.update.mutate({ id: a.id, body: { enabled: !a.enabled } })
                              }
                            >
                              <AppIcon
                                name={a.enabled ? 'eye-off' : 'eye'}
                                size={13}
                                aria-hidden="true"
                              />
                              {a.enabled ? '停用' : '启用'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => openAgentEditor(a)}
                            >
                              <AppIcon name="edit" size={13} aria-hidden="true" /> 编辑
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm danger"
                              aria-label={`删除 ${a.display_name || a.name}`}
                              onClick={() => {
                                void confirm({
                                  title: `删除角色「${a.display_name || a.name}」？`,
                                  message: '删除后该角色将恢复内置默认配置，此操作不可撤销。',
                                  confirmLabel: '确认删除',
                                  tone: 'danger',
                                }).then((ok) => {
                                  if (ok) agentM.remove.mutate(a.id)
                                })
                              }}
                            >
                              <AppIcon name="trash" size={13} aria-hidden="true" /> 删除
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
              {dirtyEntries.length > 0 && (
                <div className="matrix-dirty-bar" role="region" aria-label="待保存的角色模型变更">
                  <span className="matrix-dirty-pill" role="status">
                    <AppIcon name="circle-dot-dashed" size={13} aria-hidden="true" />
                    {dirtyEntries.length} 项角色绑定待保存
                  </span>
                  <div className="row gap-sm matrix-dirty-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={savingBatch}
                      onClick={() => {
                        setDraftBindings(new Map())
                        setBatchFailed([])
                      }}
                    >
                      撤销变更 ({dirtyEntries.length})
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={savingBatch}
                      onClick={() => void commitMatrixChanges()}
                    >
                      <AppIcon name="check" size={14} aria-hidden="true" />
                      {savingBatch
                        ? '正在保存…'
                        : `保存 ${dirtyEntries.length} 项变更 (Ctrl+S)`}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* ── 02 模型档案 ── */}
          {tab === 'models' && (
            <section
              className="panel catalog-panel specular-card anim-reveal"
              role="tabpanel"
              id={`${tabsId}-models-panel`}
              aria-labelledby={`${tabsId}-models`}
              tabIndex={0}
            >
              <div className="panel-header">
                <div>
                  <span className="atelier-kicker" aria-hidden="true">
                    02 · 模型连接档案
                  </span>
                  <h2 className="panel-title">模型档案与多 Key 轮询池</h2>
                  <p className="hint">
                    每个档案是一套独立的端点、多密钥池与模型参数；标为「全局默认」的档案在角色未单独指定时生效。
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => openModelEditor(null)}
                >
                  <AppIcon name="plus" size={15} aria-hidden="true" />
                  新建档案
                </button>
              </div>
              <div className="catalog-panel-body">
                {models.isLoading && <Skeleton rows={3} />}
                {models.isError && (
                  <p className="error-text" role="alert">
                    模型档案加载失败：{errMsg(models.error)}
                  </p>
                )}
                {modelM.remove.isError && (
                  <p className="error-text" role="alert">
                    {errMsg(modelM.remove.error)}
                  </p>
                )}
                {!models.isLoading && !models.isError && models.data?.length === 0 && (
                  <EmptyState
                    icon="server"
                    title="尚未添加模型连接档案"
                    description="配置 OpenAI 兼容端点、多密钥池与上下文容量，可设为全局默认或按研究角色独立绑定。"
                  >
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => openModelEditor(null)}
                    >
                      创建模型档案
                    </button>
                  </EmptyState>
                )}
                {models.data && models.data.length > 0 && (
                  <div className="card-grid">
                    {models.data.map((p) => (
                      <ModelProfileCard
                        key={p.id}
                        profile={p}
                        onEdit={() => openModelEditor(p)}
                        onDelete={() => {
                          void confirm({
                            title: `删除模型档案「${p.name}」？`,
                            message: '绑定它的角色将自动回退到全局默认档案。',
                            confirmLabel: '确认删除',
                            tone: 'danger',
                          }).then((ok) => {
                            if (ok) modelM.remove.mutate(p.id)
                          })
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* ── 03 检索资源（严格按顺序：第 1 步 API 密钥池 → 第 2 步 检索档案） ── */}
          {tab === 'keys' && (
            <section
              className="panel catalog-panel specular-card anim-reveal"
              role="tabpanel"
              id={`${tabsId}-keys-panel`}
              aria-labelledby={`${tabsId}-keys`}
              tabIndex={0}
            >
              <div className="panel-header">
                <div>
                  <span className="atelier-kicker" aria-hidden="true">
                    03 · 检索凭据与服务档案
                  </span>
                  <h2 className="panel-title">检索资源配置</h2>
                  <p className="hint">
                    先在上方录入渠道 API Key，再在下方组合或测试检索服务档案；OpenAlex 与 arXiv 免密钥直连。
                  </p>
                </div>
                <span className="badge info">主备故障转移</span>
              </div>
              <div className="catalog-panel-body">
                {/* ── 第 1 步：API 密钥池（置于检索档案正上方） ── */}
                <section className="search-step-section" aria-label="第 1 步：API 密钥池">
                  <div className="catalog-section-head">
                    <div>
                      <span className="atelier-kicker" aria-hidden="true">
                        § 第 1 步 · 录入检索凭据
                      </span>
                      <h3 className="builtin-rail-title">API 密钥池</h3>
                    </div>
                  </div>
                  <p className="hint">
                    内置档案自动轮询同渠道全部已启用 Key；自定义档案使用所勾选的绑定 Key。
                  </p>

                  <form
                    className="key-create-grid"
                    aria-label="添加检索 Key"
                    onSubmit={(event) => {
                      event.preventDefault()
                      addKey()
                    }}
                  >
                    <label className="field-label">
                      来源渠道
                      <Select
                        className="input"
                        value={newKey.provider}
                        onChange={(e) =>
                          setNewKey({
                            ...newKey,
                            provider: e.target.value as SearchKeyInput['provider'],
                          })
                        }
                      >
                        {Object.entries(SEARCH_PROVIDERS)
                          .filter(([value]) => !['openalex', 'arxiv'].includes(value))
                          .map(([value, name]) => (
                            <option key={value} value={value}>
                              {name}
                            </option>
                          ))}
                      </Select>
                    </label>
                    <label className="field-label">
                      备注
                      <input
                        className="input"
                        placeholder="例如：主账号"
                        value={newKey.label}
                        onChange={(e) => setNewKey({ ...newKey, label: e.target.value })}
                      />
                    </label>
                    <label className="field-label">
                      {(newKey.provider ?? 'tavily').toUpperCase()} API Key
                      <input
                        className="input"
                        type="password"
                        name="tavily-key-new"
                        autoComplete="new-password"
                        placeholder="粘贴新的检索 Key"
                        value={newKey.api_key}
                        onChange={(e) => setNewKey({ ...newKey, api_key: e.target.value })}
                      />
                    </label>
                    <label className="field-label">
                      优先级
                      <input
                        className="input"
                        type="number"
                        min={0}
                        value={newKeyPriority}
                        onChange={(e) => setNewKeyPriority(e.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className="btn btn-primary key-create-button"
                      disabled={keyM.create.isPending || !newKey.api_key?.trim()}
                    >
                      <AppIcon
                        name={keyM.create.isPending ? 'loader' : 'plus'}
                        size={15}
                        aria-hidden="true"
                        className={keyM.create.isPending ? 'spin' : ''}
                      />
                      添加 Key
                    </button>
                  </form>

                  {(keyM.create.isError || keyM.remove.isError || Boolean(toggleKeyError)) && (
                    <p className="error-text" role="alert">
                      {toggleKeyError || errMsg(keyM.create.error || keyM.remove.error)}
                    </p>
                  )}
                  {keys.isLoading && <Skeleton rows={2} />}
                  {keys.isError && (
                    <p className="error-text" role="alert">
                      检索密钥加载失败：{errMsg(keys.error)}
                    </p>
                  )}
                  {keys.data && keys.data.length === 0 && (
                    <p className="hint catalog-empty-line">
                      当前密钥池为空。需要 Tavily、Brave、Serper 或联网模型时请先在上方添加 Key；OpenAlex 与 arXiv 免 Key 可直接使用。
                    </p>
                  )}
                  {keys.data && keys.data.length > 0 && (
                    <div className="card-grid">
                      {keys.data.map((k) => (
                        <SearchKeyCard
                          key={k.id}
                          k={k}
                          references={resourceImpact.data?.keys[k.id]}
                          onToggle={() => {
                            setToggleKeyError('')
                            keyM.update.mutate(
                              { id: k.id, body: { enabled: !k.enabled } },
                              { onError: (cause) => setToggleKeyError(errMsg(cause)) },
                            )
                          }}
                          onDelete={() => {
                            void confirm({
                              title: `删除检索 Key「${k.label || k.api_key_hint}」？`,
                              message: resourceImpact.data?.keys[k.id]?.length
                                ? `当前使用位置：${resourceImpact.data.keys[k.id].join('、')}。删除后对应检索服务将不再使用该凭据。`
                                : '此操作不可撤销。',
                              confirmLabel: '确认删除',
                              tone: 'danger',
                            }).then((ok) => {
                              if (ok) {
                                setToggleKeyError('')
                                keyM.remove.mutate(k.id)
                              }
                            })
                          }}
                          onUpdate={(body) => {
                            setToggleKeyError('')
                            return keyM.update.mutateAsync({ id: k.id, body })
                          }}
                        />
                      ))}
                    </div>
                  )}
                </section>

                {/* ── 第 2 步：检索档案（置于 API 密钥池正下方） ── */}
                <section
                  className="search-step-section custom-follow"
                  aria-label="第 2 步：检索档案"
                >
                  <SearchProfilesManager
                    keys={keys.data ?? []}
                    references={resourceImpact.data?.profiles}
                  />
                </section>
              </div>
            </section>
          )}
        </div>
      </div>

      {agentSession !== undefined && (
        <AgentCardEditor
          key={agentSession.key}
          initial={agentSession.item}
          preset={agentSession.preset}
          profiles={profiles}
          searchProfiles={searchProfiles.data ?? []}
          onSubmit={saveAgent}
          onCancel={() => setAgentSession(undefined)}
          pending={savingSessionKey === agentSession.key}
          error={saveErrors[agentSession.key]}
        />
      )}
      {modelSession !== undefined && (
        <ModelProfileEditor
          key={modelSession.key}
          initial={modelSession.item}
          onSubmit={saveModel}
          onCancel={() => setModelSession(undefined)}
          pending={savingSessionKey === modelSession.key}
          error={saveErrors[modelSession.key]}
        />
      )}
    </div>
  )
}
