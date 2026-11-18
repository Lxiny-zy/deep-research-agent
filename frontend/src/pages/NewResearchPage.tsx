import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { AppIcon } from '../components/AppIcon'
import ClarifyDialog from '../components/ClarifyDialog'
import SettingsPanel from '../components/SettingsPanel'
import ResourcePreflightPanel from '../components/ResourcePreflightPanel'
import TaskTemplatePicker from '../components/TaskTemplatePicker'
import ContractPreview from '../components/ContractPreview'
import DatasetPicker from '../components/DatasetPicker'
import { chosenSheet, type DatasetChoice } from '../lib/datasetChoice'
import StrategySelector from '../components/StrategySelector'
import AttachmentDropzone from '../components/AttachmentDropzone'
import { useAttachments } from '../hooks/useAttachments'
import TierSelector from '../components/TierSelector'
import { useContractPreview, useTemplates, useTiers, useUsage } from '../hooks/useWorkbench'
import type { StrategyKey, TierKey } from '../types'
import { useConfig } from '../hooks/useConfig'
import { useResearchDraft } from '../hooks/useResearchDraft'
import { useProjects } from '../hooks/useLibrary'
import { assessIntent, createRun, listWorkflows } from '../api/client'
import { advance, emptySlots, isSkip, type ClarifyState } from '../lib/clarification'
import { clearThread, loadThread } from '../lib/conversation'
import {
  BUILTIN_TEMPLATE_META,
  isDefaultWorkflow,
  isUserFacingWorkflow,
} from '../lib/workflowTemplates'
import type { ConversationTurn, WorkflowInfo } from '../types'
import { PAGE_VOICE } from '../lib/pageVoice'
import { useRunningHead } from '../lib/runningHead'

const DEFAULT_QUERY = '快照式高光谱成像中，深度展开网络相比端到端网络的优势与局限是什么？'
const SAMPLES = [
  'CASSI 系统中编码孔径失配对重建质量的影响有哪些量化研究？',
  '长上下文大语言模型推理阶段的 KV Cache 压缩方法与精度损耗对比',
  '单细胞多组学数据整合中的批次效应校正算法适用边界与基准评测',
]

export default function NewResearchPage() {
  const [searchParams] = useSearchParams()
  return (
    <ResearchComposer
      key={
        searchParams.get('followup') === '1'
          ? `followup:${searchParams.get('project') || ''}`
          : 'new'
      }
    />
  )
}

function ResearchComposer() {
  const navigate = useNavigate()
  const { data: config } = useConfig()
  const [searchParams] = useSearchParams()
  const isFollowUp = searchParams.get('followup') === '1'
  const initialProjectId = isFollowUp ? searchParams.get('project') || '' : ''
  const initialTemplate = searchParams.get('template') || 'autoResearch'
  const [thread, setThread] = useState<ConversationTurn[]>(() => loadThread())
  const [draftContext] = useState(() =>
    isFollowUp
      ? JSON.stringify(initialProjectId ? { thread, projectId: initialProjectId } : thread)
      : '',
  )
  const draft = useResearchDraft(
    isFollowUp || initialTemplate !== 'autoResearch' ? '' : DEFAULT_QUERY,
    draftContext,
    initialProjectId,
  )
  const { query, params, workflow, project_id: projectId } = draft
  const projects = useProjects()
  const templates = useTemplates()
  const [templateKey, setTemplateKey] = useState(initialTemplate)

  // 实时驱动全屏 CelestialCanvas 几何拓扑形变
  useEffect(() => {
    document.documentElement.dataset.researchMode = templateKey
    return () => {
      delete document.documentElement.dataset.researchMode
    }
  }, [templateKey])

  const activeTemplate = templates.data?.find((item) => item.key === templateKey)
  const isDataTask = activeTemplate
    ? activeTemplate.input_kind === 'dataset'
    : templateKey === 'dataAnalysis'
  const isPaperTask = activeTemplate
    ? activeTemplate.input_kind === 'paper'
    : ['peerReview', 'paperRead'].includes(templateKey)
  const templateSupportsLibrary = activeTemplate
    ? activeTemplate.supports_library !== false
    : !['peerReview', 'paperRead', 'dataAnalysis'].includes(templateKey)
  const templateOwnsWorkflow = Boolean(activeTemplate && activeTemplate.key !== 'autoResearch')
  const strategies = activeTemplate?.strategies ?? []
  const [strategyChoice, setStrategyChoice] = useState<{
    template: string
    key: StrategyKey
  } | null>(null)
  const strategy: StrategyKey | null =
    strategyChoice?.template === templateKey
      ? strategyChoice.key
      : (activeTemplate?.default_strategy ?? null)
  const supportsLibrary = templateSupportsLibrary && strategy !== 'none'
  const effectiveProjectId = supportsLibrary ? projectId : ''
  const contract = useContractPreview(templateKey, query, templateOwnsWorkflow, strategy)
  const customWorkflow =
    !templateOwnsWorkflow && workflow && workflow !== 'deep' && workflow !== 'quick'
      ? workflow
      : null
  const strategyWorkflow = strategies.find((item) => item.key === strategy)?.workflow
  const tiers = useTiers()
  const usage = useUsage()
  const [tierChoice, setTierChoice] = useState<{
    template: string
    key: TierKey
  } | null>(null)
  const activeTierChoice: TierKey | null =
    tierChoice?.template === templateKey ? tierChoice.key : null
  const showTiers = !isDataTask && !isPaperTask && strategy !== 'none'
  const tier: TierKey =
    (showTiers ? activeTierChoice : null) ??
    (strategy === 'deep'
      ? 'deep'
      : strategy === 'quick'
        ? 'light'
        : (activeTemplate?.tier_default ?? 'standard'))
  const [dataset, setDataset] = useState<DatasetChoice | null>(null)
  const [demoData, setDemoData] = useState(false)
  const datasetSheet = chosenSheet(dataset)
  const attachments = useAttachments()
  const draftRef = useRef(draft)
  draftRef.current = draft
  const [workflows, setWorkflows] = useState<WorkflowInfo[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [phase, setPhase] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [monolithDrag, setMonolithDrag] = useState(false)
  const drawerRef = useRef<HTMLDetailsElement>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  const heroRef = useRef<HTMLElement>(null)
  useRunningHead(heroRef)

  useEffect(() => {
    if (customWorkflow) setDrawerOpen(true)
  }, [customWorkflow])

  useEffect(() => {
    if (!drawerOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (drawerRef.current && !drawerRef.current.contains(event.target as Node)) {
        setDrawerOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [drawerOpen])

  useEffect(() => {
    if (error) {
      errorRef.current?.focus({ preventScroll: true })
      errorRef.current?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [error])

  useEffect(() => {
    if (document.activeElement === errorRef.current)
      errorRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [contract.data])

  const [clarify, setClarify] = useState<ClarifyState | null>(null)
  const busy = submitting || clarify !== null
  const requestRef = useRef<AbortController | null>(null)
  useEffect(() => () => requestRef.current?.abort(), [])
  function beginRequest() {
    requestRef.current?.abort()
    requestRef.current = new AbortController()
  }

  useEffect(() => {
    let stale = false
    const preferred = searchParams.get('workflow')
    listWorkflows()
      .then((items) => {
        if (stale) return
        const visible = items.filter((item) => isUserFacingWorkflow(item) && item.name !== 'quick')
        setWorkflows(visible)
        const selected =
          visible.find((item) => item.name === preferred) ??
          visible.find((item) => item.name === draftRef.current.workflow) ??
          visible.find(isDefaultWorkflow) ??
          visible[0]
        if (selected) draftRef.current.update({ workflow: selected.name }, false)
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [searchParams])

  function dropThread() {
    clearThread()
    setThread([])
    if (isFollowUp) {
      draft.discard()
      navigate('/', { replace: true })
    }
  }

  async function launch(finalQuery: string, clarified = false) {
    setPhase('正在创建研究任务')
    const effectiveParams = isPaperTask
      ? Object.fromEntries(
          Object.entries(params).filter(([key]) => key !== 'require_corroboration'),
        )
      : params
    const hasParams = Object.values(effectiveParams).some((item) => item != null)
    const { run_id } = await createRun(
      {
        query: finalQuery,
        params: hasParams ? effectiveParams : null,
        workflow: customWorkflow,
        template: activeTemplate ? activeTemplate.key : null,
        strategy: customWorkflow ? null : strategy,
        dataset: isDataTask && datasetSheet && dataset?.mode !== 'merge' ? datasetSheet.csv : null,
        dataset_merge:
          isDataTask && dataset?.mode === 'merge' ? (dataset.merge?.request ?? null) : null,
        dataset_source:
          isDataTask && dataset && datasetSheet
            ? {
                filename: dataset.parsed.filename,
                sheet: datasetSheet.name,
                file_sha256: dataset.parsed.file_sha256,
                input_sha256: datasetSheet.input_sha256,
              }
            : null,
        demo_data: isDataTask && !datasetSheet && demoData,
        tier,
        project_id: effectiveProjectId || null,
        history: thread,
        clarified,
        attachments: isDataTask ? [] : attachments.payloads,
      },
      requestRef.current?.signal,
      JSON.stringify({
        query,
        params: effectiveParams,
        workflow,
        projectId: effectiveProjectId,
        thread,
        templateKey,
        tier,
        dataset: dataset
          ? [
              dataset.parsed.filename,
              datasetSheet?.name ?? null,
              dataset.parsed.file_sha256 ?? null,
              datasetSheet?.input_sha256 ?? null,
              dataset.merge?.result.merge ?? null,
            ]
          : null,
        demoData,
        attachments: isDataTask
          ? []
          : attachments.payloads.map((item) => ({
              id: item.id,
              image_regions: item.image_regions ?? [],
            })),
      }),
    )
    if (requestRef.current?.signal.aborted) return
    draft.discard()
    navigate('/runs/' + run_id)
  }

  async function step(state: ClarifyState, allowFallback = false) {
    setPhase('正在确认研究范围')
    const verdict = await assessIntent(
      {
        query: state.query,
        answers: state.answers,
        round: state.round,
        history: thread,
      },
      requestRef.current?.signal,
    ).catch((cause: unknown) => {
      if (requestRef.current?.signal.aborted) throw cause
      if (!allowFallback) throw cause
      return null
    })
    if (requestRef.current?.signal.aborted) return
    if (!verdict || verdict.ready) {
      await launch(verdict?.resolved_query || state.query, Boolean(verdict))
      return
    }
    setClarify({ ...state, question: verdict.question, options: verdict.options, gap: verdict.gap })
    setSubmitting(false)
  }

  function failed(cause: unknown) {
    if (requestRef.current?.signal.aborted) return
    setError(cause instanceof Error ? cause.message : '提交失败，请重试')
    setSubmitting(false)
  }

  async function start() {
    const value = query.trim()
    if (!value || busy || attachments.uploading) return
    if (
      effectiveProjectId &&
      projects.data &&
      !projects.data.some((project) => project.id === effectiveProjectId)
    ) {
      setError('所选资料库项目已不可用，请重新选择，或明确选择不使用项目资料库')
      return
    }
    if (attachments.selectionError || attachments.items.some((item) => item.status === 'error')) {
      setError(attachments.selectionError || '有附件未成功解析，请重新上传或明确移除后再开始任务')
      return
    }
    if (isDataTask && dataset && !datasetSheet) {
      setError(
        dataset.mode === 'merge'
          ? '请先预览合并结果，再开始分析'
          : '这个文件有多张工作表，请先选择要分析的一张',
      )
      return
    }
    beginRequest()
    setSubmitting(true)
    setError(null)
    try {
      if (templateOwnsWorkflow) {
        await launch(value, true)
        return
      }
      await step(
        { query: value, round: 0, answers: emptySlots(), question: '', options: [], gap: 'none' },
        true,
      )
    } catch (cause) {
      failed(cause)
    }
  }

  async function answerClarification(answer: string) {
    if (!clarify || submitting) return
    beginRequest()
    if (isSkip(answer)) {
      await skipClarification()
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await step(advance(clarify, answer))
    } catch (cause) {
      failed(cause)
    }
  }

  async function skipClarification() {
    if (!clarify || submitting) return
    beginRequest()
    setSubmitting(true)
    setError(null)
    setPhase('正在确认研究范围')
    const verdict = await assessIntent(
      {
        query: clarify.query,
        answers: clarify.answers,
        round: clarify.round,
        history: thread,
        skip: true,
      },
      requestRef.current?.signal,
    ).catch(() => null)
    if (requestRef.current?.signal.aborted) return
    try {
      await launch(verdict?.resolved_query || clarify.query, true)
    } catch (cause) {
      failed(cause)
    }
  }

  const activeWorkflow = workflows.find((item) => item.name === workflow)
  const draftLabel = {
    idle: '',
    restored: '已恢复上次草稿',
    saving: '正在保存草稿…',
    saved: '草稿已保存',
    unavailable: '草稿未能保存，请保持当前页面',
    cleared: '草稿已清除',
  }[draft.status]

  const isResearch = !templateOwnsWorkflow
  const submitLabel = submitting
    ? '提交中…'
    : templateOwnsWorkflow && activeTemplate
      ? `开始${activeTemplate.title}`
      : '开始研究'

  const attachHint = isDataTask
    ? '用于补充背景说明；统计数据表请从上方数据入口上传或直接粘贴。'
    : templateKey === 'litReview' && strategy === 'none'
      ? '作为本次综述的指定文献，会逐份核对并引用。'
      : strategy === 'none' && ['slides', 'mindmap'].includes(templateKey)
        ? '仅使用这些文件与输入框中的指定链接，逐份读取，不补充外部资料。'
        : '支持拖拽 PDF、Word、CSV 等参考资料，与检索来源同权参与原文核验'

  const examples = templateOwnsWorkflow && activeTemplate ? activeTemplate.examples : SAMPLES

  return (
    <div className="home-page">
      <header className="home-hero" ref={heroRef}>
        <p className="home-hero-eyebrow" aria-hidden="true">
          <span className="home-hero-dot" />
          <span>SCIENCE RESEARCH · 循证探索引擎</span>
        </p>
        <h1 className="home-hero-title">
          <span className="visually-hidden">Science Research 实证研究工作台：</span>
          <span className="home-hero-verse">{PAGE_VOICE.home.verse}</span>
        </h1>
        <p className="home-hero-sub">
          子问题并行检索 · 原文逐字对勘 · 缺口反思补证 · 多格式出版交付
        </p>
      </header>

      <fieldset className="composer-stage" disabled={busy}>
        <div className="research-composer-body">
          {templates.data && templates.data.length > 1 && thread.length === 0 && (
            <TaskTemplatePicker
              templates={templates.data}
              value={templateKey}
              disabled={busy}
              onChange={(key) => {
                setTemplateKey(key)
                if (query === DEFAULT_QUERY && key !== 'autoResearch')
                  draft.update({ query: '' }, false)
              }}
            />
          )}

          <div
            className={`composer-monolith${monolithDrag ? ' is-dragging' : ''}`}
            onDragOver={(event) => {
              if (isDataTask || busy || attachments.full) return
              if (event.dataTransfer.types.includes('Files')) {
                event.preventDefault()
                setMonolithDrag(true)
              }
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setMonolithDrag(false)
              }
            }}
            onDrop={(event) => {
              if (isDataTask || !event.dataTransfer.files.length) return
              event.preventDefault()
              setMonolithDrag(false)
              if (!busy && !attachments.full) attachments.add(event.dataTransfer.files)
            }}
          >
            {thread.length > 0 && (
              <section className="monolith-thread" data-testid="thread-context">
                <div className="monolith-thread-head">
                  <span className="monolith-thread-title">
                    <AppIcon name="history" size={14} aria-hidden="true" />
                    追问上下文（{thread.length} 轮）
                  </span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={dropThread}>
                    开始新话题
                  </button>
                </div>
                <ol className="home-thread-list">
                  {thread.map((turn, index) => (
                    <li key={index}>
                      <span className="home-thread-index">{index + 1}</span>
                      <span>{turn.query}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            <div className="monolith-head">
              <label className="composer-query-label" htmlFor="query">
                {activeTemplate?.input_label ?? '研究问题'}
              </label>

              {draft.status !== 'idle' && (
                <div className={'home-draft is-' + draft.status}>
                  <span role="status">{draftLabel}</span>
                  {draft.canUndo && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onClick={draft.restore}
                    >
                      <AppIcon name="undo" size={13} aria-hidden="true" />
                      撤销清除
                    </button>
                  )}
                  {query.trim() && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm icon-button"
                      disabled={busy}
                      title="清除草稿"
                      aria-label="清除草稿"
                      onClick={draft.clear}
                    >
                      <AppIcon name="trash" size={13} aria-hidden="true" />
                    </button>
                  )}
                  {draft.status === 'unavailable' && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={draft.retry}>
                      重试保存
                    </button>
                  )}
                </div>
              )}
            </div>

            <textarea
              id="query"
              className={`composer-query${isDataTask ? ' is-dataset' : ''}`}
              rows={isDataTask ? 5 : 3}
              value={query}
              onChange={(event) => draft.update({ query: event.target.value })}
              spellCheck={!isDataTask}
              placeholder={
                thread.length
                  ? '接着上文追问，例如「那第二个呢」…'
                  : (activeTemplate?.input_placeholder ??
                    '输入具体研究命题、对比维度、时间范围或实验条件……')
              }
            />

            <div className="monolith-tray">
              {isDataTask ? (
                <DatasetPicker
                  value={dataset}
                  onChange={setDataset}
                  demo={demoData}
                  onDemoChange={setDemoData}
                  disabled={busy}
                />
              ) : (
                <AttachmentDropzone
                  items={attachments.items}
                  onAdd={attachments.add}
                  onRemove={attachments.remove}
                  disabled={busy}
                  full={attachments.full}
                  error={attachments.selectionError}
                  hint={attachHint}
                  onImageRegionsChange={
                    templateKey === 'slides' ? attachments.setImageRegions : undefined
                  }
                />
              )}
            </div>

            {clarify && (
              <div className="home-clarify">
                <ClarifyDialog
                  question={clarify.question}
                  options={clarify.options}
                  round={clarify.round}
                  busy={submitting}
                  onAnswer={answerClarification}
                  onSkip={skipClarification}
                />
                <button
                  className="btn btn-ghost btn-sm"
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setClarify(null)
                    setError(null)
                    requestAnimationFrame(() => document.getElementById('query')?.focus())
                  }}
                >
                  <AppIcon name="edit" size={14} aria-hidden="true" />
                  修改问题
                </button>
              </div>
            )}

            <div className="monolith-footer">
              <div className="monolith-controls">
                {strategies.length > 0 && !customWorkflow && (
                  <StrategySelector
                    strategies={strategies}
                    value={strategy ?? strategies[0].key}
                    onChange={(key) => {
                      setStrategyChoice({ template: templateKey, key })
                      setTierChoice(null)
                    }}
                    disabled={busy}
                  />
                )}

                {tiers.data && tiers.data.length > 0 && (
                  <TierSelector
                    tiers={tiers.data}
                    value={tier}
                    onChange={(key) => setTierChoice({ template: templateKey, key })}
                    usage={usage.data}
                    disabled={busy}
                    showTiers={showTiers}
                  />
                )}

                {supportsLibrary && projects.data && (projects.data.length > 0 || projectId) && (
                  <label className="monolith-select-pill" htmlFor="research-project">
                    <span className="visually-hidden">资料库项目</span>
                    <AppIcon name="library" size={14} aria-hidden="true" />
                    <select
                      id="research-project"
                      value={projectId}
                      onChange={(event) => draft.update({ project_id: event.target.value })}
                    >
                      <option value="">不使用项目资料库</option>
                      {projectId && !projects.data.some((project) => project.id === projectId) && (
                        <option value={projectId}>原资料库项目暂不可用，请重新选择</option>
                      )}
                      {projects.data.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.name}（{project.included_source_count} 个来源）
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <details
                  ref={drawerRef}
                  className="home-config-drawer"
                  open={drawerOpen}
                  onToggle={(event) => setDrawerOpen(event.currentTarget.open)}
                >
                  <summary className="home-config-trigger">
                    <AppIcon name="sliders" size={14} aria-hidden="true" />
                    <span>高级调校</span>
                  </summary>
                  <div className="home-config" aria-label="研究配置">
                    {isResearch && workflows.length > 0 && (
                      <div className="home-disclosure">
                        <label className="field-label" htmlFor="workflow">
                          编排流程
                          <span className="select-with-icon">
                            <AppIcon name="workflow" size={15} aria-hidden="true" />
                            <select
                              id="workflow"
                              className="input"
                              value={workflow}
                              onChange={(event) => draft.update({ workflow: event.target.value })}
                            >
                              {workflows.map((item) => (
                                <option key={item.name} value={item.name}>
                                  {item.name === 'deep'
                                    ? '使用当前模板检索策略（默认）'
                                    : `${BUILTIN_TEMPLATE_META[item.name]?.title || item.name}${isDefaultWorkflow(item) ? '（默认）' : ''}`}
                                </option>
                              ))}
                            </select>
                          </span>
                          {activeWorkflow && (
                            <span className="hint">
                              {BUILTIN_TEMPLATE_META[activeWorkflow.name]?.description ??
                                activeWorkflow.description}
                            </span>
                          )}
                        </label>
                      </div>
                    )}
                    <SettingsPanel
                      value={params}
                      onChange={(next) => draft.update({ params: next })}
                      globalRequireCorroboration={config?.require_corroboration ?? false}
                      autoExpand={drawerOpen}
                      singlePaperMode={isPaperTask}
                    />
                    <ResourcePreflightPanel
                      key={customWorkflow ?? strategyWorkflow ?? workflow}
                      workflow={customWorkflow ?? strategyWorkflow ?? workflow}
                    />
                  </div>
                </details>
              </div>

              <div className="home-actionbar">
                {(submitting || attachments.uploading) && (
                  <span className="home-actionbar-phase" role="status">
                    <AppIcon name="loader" size={14} className="spin" aria-hidden="true" />
                    <span>{submitting ? phase : '正在解析附件…'}</span>
                  </span>
                )}
                <button
                  className="btn btn-primary btn-lg monolith-submit"
                  onClick={start}
                  disabled={busy || !query.trim()}
                  type="button"
                >
                  {submitLabel}
                  {!submitting && <AppIcon name="arrow-right" size={16} aria-hidden="true" />}
                </button>
              </div>

              {error && (
                <div className="home-actionbar-error" role="alert" ref={errorRef} tabIndex={-1}>
                  <AppIcon name="circle-x" size={15} aria-hidden="true" />
                  <span>{error}。输入已保留，可重新提交。</span>
                </div>
              )}
            </div>
          </div>

          {examples.length > 0 && thread.length === 0 && (
            <div className="home-examples" aria-label="示例输入">
              {examples.map((example) => (
                <button
                  type="button"
                  key={example}
                  className="home-example"
                  onClick={() => {
                    draft.update({ query: example })
                    if (isDataTask && !dataset) setDemoData(true)
                  }}
                >
                  <AppIcon name="arrow-up-right" size={13} aria-hidden="true" />
                  <span>{example.length > 44 ? example.slice(0, 44) + '…' : example}</span>
                </button>
              ))}
            </div>
          )}

          {templateOwnsWorkflow && activeTemplate && (
            <ContractPreview
              template={activeTemplate}
              contract={contract.data}
              loading={contract.isFetching}
              error={contract.error}
              uploadedDataset={
                dataset
                  ? {
                      filename: dataset.parsed.filename,
                      sheet: datasetSheet,
                      pending: !datasetSheet,
                      merging: dataset.mode === 'merge',
                    }
                  : null
              }
              demoData={demoData}
              attachmentCount={attachments.payloads.length}
              strategy={strategy}
            />
          )}
        </div>
      </fieldset>
    </div>
  )
}
