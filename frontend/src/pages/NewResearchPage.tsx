import '../styles/views/composer.css'
import { lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom'
import { AppIcon } from '../components/AppIcon'
import { Select } from '../components/Select'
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
import type { ConversationTurn, ResearchParams, ResourcePreflight, StrategyKey, TierKey } from '../types'
import { useConfig } from '../hooks/useConfig'
import { PAPER_DRAFT_MAX_CHARS, useResearchDraft } from '../hooks/useResearchDraft'
import { useProjects } from '../hooks/useLibrary'
import { assessIntent, checkResourcePreflight, createRun } from '../api/client'
import { advance, emptySlots, isSkip, type ClarifyState } from '../lib/clarification'
import { clearThread, loadThread } from '../lib/conversation'
import { isPrimaryTemplate } from '../lib/templateEntry'
import { PAGE_VOICE } from '../lib/pageVoice'
import { useRunningHead } from '../lib/runningHead'
import { prefetchPage } from '../lib/routeModules'

type PreflightStatus = ResourcePreflight & {
  model_ready?: boolean
  search_ready?: boolean
}

function countResearchParamOverrides(value: ResearchParams, singlePaperMode = false): number {
  let count = 0
  if (value.max_sub_questions != null) count += 1
  if (value.max_rounds != null) count += 1
  if (value.max_concurrency != null) count += 1
  if (value.results_per_search != null) count += 1
  if (!singlePaperMode && value.require_corroboration != null) count += 1
  return count
}

const DEFAULT_TEMPLATE = 'autoResearch'
/** 与后端 CreateRunRequest.query 的 QUESTION_LIMIT 一致 */
const QUERY_LIMIT = 2000
/** 剩余不足这么多字时显示字数 */
const QUERY_COUNT_FROM = QUERY_LIMIT - 200
/** 仅指定材料的模板：与后端 provided_material() 的判定一致 */
const PROVIDED_MATERIAL_TEMPLATES = ['litReview', 'slides', 'mindmap']
const UploadedPdfReader = lazy(() => import('../components/UploadedPdfReader'))
interface BentoExample {
  kicker: string
  tone: 'accent' | 'primary' | 'success'
  title: string
  subtitle: string
  query: string
}

const BENTO_TONES: BentoExample['tone'][] = ['accent', 'primary', 'success']

const DEFAULT_BENTO_EXAMPLES: BentoExample[] = [
  {
    kicker: '能源材料 · 实测对照',
    tone: 'accent',
    title: '硫化物与卤化物固态电解质枝晶抑制路径',
    subtitle: '核对近三年室温离子电导率与临界电流密度原始实测表',
    query:
      '对比硫化物与卤化物固态电解质界面枝晶抑制路径，核对近三年室温离子电导率与临界电流密度原始实测表',
  },
  {
    kicker: '大模型推理 · 精度权衡',
    tone: 'primary',
    title: '长上下文 KV Cache 压缩与多跳检索损耗',
    subtitle: '系统对比主流压缩方法在长程多跳检索中的精度损耗与吞吐表现',
    query: '长上下文大语言模型推理阶段的 KV Cache 压缩方法与多跳检索精度损耗对比',
  },
  {
    kicker: '计算生物 · 基准评测',
    tone: 'success',
    title: '单细胞多组学整合的批次效应校正边界',
    subtitle: '梳理主流校正算法适用条件、过校正风险与独立基准评测结果',
    query: '单细胞多组学数据整合中的批次效应校正算法适用边界与独立基准评测',
  },
]

function toBentoExample(example: string, index: number, templateTitle: string): BentoExample {
  const clean = example.trim()
  const splitMatch = clean.length > 26 ? clean.match(/^(.{8,28}?[，,：:；;])(.+)$/) : null
  const title = splitMatch ? splitMatch[1].trim().replace(/[，,：:；;]+$/, '') : clean
  const subtitle = splitMatch
    ? splitMatch[2].trim()
    : `点击填入${templateTitle}草稿，按需修订后发起`
  return {
    kicker: `${templateTitle} · ${String(index + 1).padStart(2, '0')}`,
    tone: BENTO_TONES[index % BENTO_TONES.length],
    title,
    subtitle,
    query: clean,
  }
}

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
  const [searchParams, setSearchParams] = useSearchParams()
  const isFollowUp = searchParams.get('followup') === '1'
  const initialProjectId = isFollowUp ? searchParams.get('project') || '' : ''
  const initialTemplate = searchParams.get('template') || DEFAULT_TEMPLATE
  const [thread, setThread] = useState<ConversationTurn[]>(() => loadThread())
  const [draftContext] = useState(() =>
    isFollowUp
      ? JSON.stringify(initialProjectId ? { thread, projectId: initialProjectId } : thread)
      : '',
  )
  const outlet = useOutletContext<{ role?: string } | null>()
  const isAdmin = (outlet?.role ?? config?.access?.role ?? 'admin') === 'admin'
  const draft = useResearchDraft('', draftContext, initialProjectId)
  const { query, params, project_id: projectId } = draft
  const projects = useProjects()
  const templates = useTemplates()
  const [requestedTemplate, setTemplateKey] = useState(initialTemplate)
  // 首页只能新建入口层级为 primary 的模板。链接参数指向别的模板（幻灯片、思维导图只能
  // 从结果继续生成，数据分析已停用入口），或模板列表还没到时，一律落在默认模板上，不停留
  // 在一个选择器里看不到的模板。层级由服务端数据决定，改回 primary 即恢复。
  const primaryTemplates = useMemo(
    () => (templates.data ?? []).filter(isPrimaryTemplate),
    [templates.data],
  )
  const templateKey = primaryTemplates.some((item) => item.key === requestedTemplate)
    ? requestedTemplate
    : ((primaryTemplates.find((item) => item.key === DEFAULT_TEMPLATE) ?? primaryTemplates[0])
        ?.key ?? DEFAULT_TEMPLATE)

  // 模板列表未到时 templateKey 必为默认的课题调研：按主题输入、可用资料库处理。
  const activeTemplate = primaryTemplates.find((item) => item.key === templateKey)
  const isDataTask = activeTemplate?.input_kind === 'dataset'
  const isPaperTask = activeTemplate?.input_kind === 'paper'
  const templateSupportsLibrary = activeTemplate?.supports_library !== false
  const templateOwnsWorkflow = Boolean(activeTemplate && activeTemplate.key !== DEFAULT_TEMPLATE)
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
  const attachments = useAttachments()
  const isPaperRead = templateKey === 'paperRead'
  const pastedText = draft.paper_text
  // 恢复出草稿正文时默认展开正文栏；之后的展开 / 收起保留受控状态，避免从 PDF 阅读器返回时意外折叠。
  const [paperTrayOpen, setPaperTrayOpen] = useState(() => Boolean(draft.paper_text))
  const prevPastedTextRef = useRef(pastedText)
  useEffect(() => {
    if (!prevPastedTextRef.current && pastedText) setPaperTrayOpen(true)
    prevPastedTextRef.current = pastedText
  }, [pastedText])
  const paperText = isPaperTask ? pastedText.trim() : ''
  const hasPaperUpload = isPaperTask && attachments.payloads.length > 0
  const uploadedPdfs = attachments.items.flatMap(({ status, summary }) =>
    status === 'ready' && summary?.kind === 'pdf' && summary.direct_read ? [summary] : [])
  const readId = searchParams.get('template') === 'paperRead' ? searchParams.get('read') : null
  const [pasteWarning, setPasteWarning] = useState<string | null>(null)
  const [pasteDiverted, setPasteDiverted] = useState(false)
  const justPastedOverLimitRef = useRef(false)
  const queryInputRef = useRef<HTMLTextAreaElement>(null)
  const openPdfReaderBtnRef = useRef<HTMLButtonElement>(null)
  const wasReadingRef = useRef(false)
  useEffect(() => {
    if (readId) {
      wasReadingRef.current = true
      return
    }
    if (!wasReadingRef.current) return
    wasReadingRef.current = false
    requestAnimationFrame(() => {
      if (openPdfReaderBtnRef.current && !openPdfReaderBtnRef.current.disabled) {
        openPdfReaderBtnRef.current.focus()
      } else {
        queryInputRef.current?.focus()
      }
    })
  }, [readId])
  const contract = useContractPreview(templateKey, query, templateOwnsWorkflow && !readId, strategy, paperText)
  const missingPaper = isPaperTask && !hasPaperUpload && !paperText && contract.data?.papers?.length === 0
  // 「仅指定材料」与后端 paper_required 同一规则：没有已解析的附件、输入里也识别不出论文链接时不能开始。
  const providedMaterialTask =
    PROVIDED_MATERIAL_TEMPLATES.includes(templateKey) && strategy === 'none'
  const missingMaterial =
    providedMaterialTask &&
    attachments.payloads.length === 0 &&
    contract.data?.papers?.length === 0
  // 工作流完全由「模板 × 取证策略」决定；这里只把它交给运行前的配置检查。
  const plannedWorkflow =
    strategies.find((item) => item.key === strategy)?.workflow ?? activeTemplate?.workflow ?? ''
  const preflightWorkflow = plannedWorkflow || 'deep'
  const contextQueryClient = useContext(QueryClientContext)
  const [fallbackQueryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  )
  const preflightQueryClient = contextQueryClient ?? fallbackQueryClient
  const preflightQuery = useQuery<PreflightStatus | null>(
    {
      queryKey: ['resource-preflight', preflightWorkflow],
      queryFn: async ({ signal }) =>
        ((await checkResourcePreflight(preflightWorkflow, signal)) as PreflightStatus | undefined) ??
        null,
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      retry: false,
    },
    preflightQueryClient,
  )
  useEffect(() => {
    const invalidate = () => {
      void preflightQueryClient.invalidateQueries({ queryKey: ['resource-preflight'] })
    }
    window.addEventListener('dr:config-changed', invalidate)
    return () => window.removeEventListener('dr:config-changed', invalidate)
  }, [preflightQueryClient])
  const preflight = preflightQuery.data ?? null

  const modelUnready = preflight?.model_ready === false
  const needsExternalSearch = strategy !== 'none' && !isPaperTask && !isDataTask
  const searchUnready = !modelUnready && needsExternalSearch && preflight?.search_ready === false
  const overrideCount = countResearchParamOverrides(params, isPaperTask)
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
  const [submitting, setSubmitting] = useState(false)
  const [phase, setPhase] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [monolithDrag, setMonolithDrag] = useState(false)
  const drawerRef = useRef<HTMLDivElement>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  const heroRef = useRef<HTMLElement>(null)
  useRunningHead(heroRef)

  useEffect(() => {
    if (!drawerOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (drawerRef.current && !drawerRef.current.contains(event.target as Node)) {
        setDrawerOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDrawerOpen(false)
        drawerRef.current?.querySelector<HTMLElement>('.home-config-trigger')?.focus()
      }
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
  const [clarifyHistory, setClarifyHistory] = useState<{ label: string; state: ClarifyState }[]>([])
  // 追问期间只锁主输入、任务设置与提交；追问区本身必须保持可操作。
  const busy = submitting || clarify !== null

  // 任务类型列表没到（加载中或失败）时不能提交：否则会以 template: null 建任务。
  const templatesUnavailable = !templates.data && Boolean(templates.isError)
  const templatesLoading = !templates.data && !templates.isError && Boolean(templates.isPending)
  const projectsUnavailable = !projects.data && Boolean(projects.isError)
  const [projectNotice, setProjectNotice] = useState('')
  // 草稿里存过、但已被删除的项目：自动改为不使用项目资料库，并说明原因。
  // 从运行页带来的项目（initialProjectId）保留给用户确认，提交时再提示。
  useEffect(() => {
    if (!projects.data || !projectId || projectId === initialProjectId) return
    if (projects.data.some((project) => project.id === projectId)) return
    draft.update({ project_id: '' })
    setProjectNotice('上次草稿里的资料库项目已不存在，已改为不使用项目资料库。')
  }, [draft, initialProjectId, projectId, projects.data])

  const queryTooLong = query.length > QUERY_LIMIT
  const resetsAt = usage.data?.resets_at ? new Date(usage.data.resets_at) : null
  const resetsLabel =
    resetsAt && !Number.isNaN(resetsAt.getTime())
      ? resetsAt.toLocaleString('zh-CN', {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
      : ''
  // 按钮为什么不能点要说出来；附件解析中由操作栏的进度提示说明。
  const submitBlock = templatesUnavailable
    ? '任务类型未能加载，请先点上方「重试」。'
    : templatesLoading
      ? '正在加载任务类型…'
      : modelUnready
        ? isAdmin
          ? '尚未配置可用模型凭据，请先前往「角色与模型」完成连接配置。'
          : '当前工作区尚未配置可用模型凭据，请联系管理员完成配置。'
        : searchUnready && preflight?.ok === false
          ? (preflight.errors[0] ??
            (isAdmin
              ? '当前检索策略缺少可用凭据，请先配置检索 Key 或切换为仅指定文献。'
              : '当前检索策略缺少可用凭据，请联系工作区管理员配置。'))
          : usage.data?.exhausted
            ? `今日额度已用完，额度重置后可再开始${resetsLabel ? `（${resetsLabel} 重置）` : ''}。`
            : attachments.uploading
              ? '正在解析附件…'
              : queryTooLong
                ? `${isPaperTask ? '关注点' : '研究问题'}超过 ${QUERY_LIMIT} 字（当前 ${query.length} 字），请精简后再开始。`
                : missingMaterial
                  ? `${strategies.find((item) => item.key === 'none')?.label ?? '仅指定材料'}需要至少一份上传文件，或在输入框里贴上论文链接（arXiv / DOI / 网址）。`
                  : missingPaper
                    ? '还没有论文：请上传论文文件、贴论文链接，或粘贴论文正文。'
                    : effectiveProjectId && !projects.data
                      ? projectsUnavailable
                        ? '资料库项目列表未能加载，无法确认所选资料库项目。请重试，或改为不使用项目资料库。'
                        : '正在加载资料库项目…'
                      : null
  const requestRef = useRef<AbortController | null>(null)
  useEffect(() => () => requestRef.current?.abort(), [])
  function beginRequest() {
    requestRef.current?.abort()
    requestRef.current = new AbortController()
  }

  function dropThread() {
    clearThread()
    setThread([])
    if (isFollowUp) {
      draft.discard()
      navigate('/', { replace: true })
    }
  }

  async function launch(
    finalQuery: string,
    clarified = false,
    override?: { template?: string; attachments?: typeof attachments.payloads },
  ) {
    setPhase('正在创建研究任务')
    const effectiveTemplate = override?.template ?? (activeTemplate ? activeTemplate.key : null)
    const effectiveAttachments = override?.attachments ?? (isDataTask ? [] : attachments.payloads)
    const effectiveParams =
      isPaperTask || effectiveTemplate === 'paperRead'
        ? Object.fromEntries(
            Object.entries(params).filter(([key]) => key !== 'require_corroboration'),
          )
        : params
    const hasParams = Object.values(effectiveParams).some((item) => item != null)
    const { run_id } = await createRun(
      {
        ...(finalQuery ? { query: finalQuery } : {}),
        ...(paperText ? { paper_text: paperText } : {}),
        params: hasParams ? effectiveParams : null,
        template: effectiveTemplate,
        strategy,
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
        attachments: effectiveAttachments,
      },
      requestRef.current?.signal,
      JSON.stringify({
        query,
        ...(paperText ? { paper_text: paperText } : {}),
        params: effectiveParams,
        projectId: effectiveProjectId,
        thread,
        templateKey: effectiveTemplate ?? templateKey,
        strategy,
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
        attachments: effectiveAttachments.map((item) => ({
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
    const message = cause instanceof Error ? cause.message : ''
    if (
      (cause as { code?: unknown } | null)?.code === 'project_not_found' ||
      /project not found/i.test(message)
    ) {
      // 项目在提交前一刻被删除：清掉无效选择，避免用户对着英文报错原样重试。
      draft.update({ project_id: '' })
      setError('所选资料库项目已不存在，已改为不使用项目资料库，请确认后重新提交')
    } else {
      setError(message || '提交失败，请重试')
    }
    setSubmitting(false)
  }

  async function start() {
    const value = query.trim()
    if ((!value && !hasPaperUpload && !paperText) || submitBlock || busy) return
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
    setClarifyHistory([])
    setSubmitting(true)
    setError(null)
    // 确认研究范围与建任务期间并行下载任务页分包，建好后即可直接进入
    prefetchPage('run')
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
    const previousState = clarify
    setClarifyHistory((prev) => [...prev, { label: answer.trim(), state: previousState }])
    setSubmitting(true)
    setError(null)
    try {
      await step(advance(clarify, answer))
    } catch (cause) {
      setClarifyHistory((prev) => prev.slice(0, -1))
      failed(cause)
    }
  }

  function rollbackClarification(stepIndex: number) {
    const entry = clarifyHistory[stepIndex]
    if (!entry || submitting) return
    requestRef.current?.abort()
    setClarify(entry.state)
    setClarifyHistory((prev) => prev.slice(0, stepIndex))
    setError(null)
  }

  async function skipClarification() {
    if (!clarify || submitting) return
    beginRequest()
    setClarifyHistory([])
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

  const draftLabel = {
    idle: '',
    restored: '已恢复上次草稿',
    saving: '正在保存草稿…',
    saved: '草稿已保存',
    unavailable: '草稿未能保存，请保持当前页面',
    cleared: '草稿已清除',
  }[draft.status]

  const submitLabel = submitting
    ? '提交中…'
    : templateOwnsWorkflow && activeTemplate
      ? `开始${activeTemplate.title}`
      : '开始研究'

  const attachHint = isDataTask
    ? '用于补充背景说明；统计数据表请从上方数据入口上传或直接粘贴。'
    : isPaperRead
      ? '上传论文即可开始精读，无需填写文字。也可直接打开 PDF 阅读器，不生成报告。'
    : templateKey === 'litReview' && strategy === 'none'
      ? '作为本次综述的指定文献，会逐份核对并引用。'
      : strategy === 'none' && ['slides', 'mindmap'].includes(templateKey)
        ? '仅使用这些文件与输入框中的指定链接，逐份读取，不补充外部资料。'
        : '支持拖拽 PDF、Word、CSV 等参考资料，与检索来源同权参与原文核验'

  const bentoExamples = useMemo<BentoExample[]>(() => {
    if (templateOwnsWorkflow && activeTemplate) {
      return activeTemplate.examples.map((example, index) =>
        toBentoExample(example, index, activeTemplate.title),
      )
    }
    return DEFAULT_BENTO_EXAMPLES
  }, [activeTemplate, templateOwnsWorkflow])

  // 从结果继续生成的模板名称取自服务端。
  const derivedTitles = (templates.data ?? [])
    .filter((item) => item.entry === 'derived')
    .map((item) => item.title)
  const derivedNames =
    derivedTitles.length > 1
      ? `${derivedTitles.slice(0, -1).join('、')}与${derivedTitles[derivedTitles.length - 1]}`
      : derivedTitles[0]

  async function submitPaperRead(attachmentId: string) {
    if (submitting) return
    const matched = attachments.payloads.find((item) => item.id === attachmentId)
    const fallbackName =
      uploadedPdfs.find((doc) => doc.id === attachmentId)?.filename ?? 'paper.pdf'
    const selectedAttachments = matched ? [matched] : [{ id: attachmentId, filename: fallbackName }]
    beginRequest()
    setClarifyHistory([])
    setSubmitting(true)
    setError(null)
    prefetchPage('run')
    try {
      await launch(query.trim(), true, {
        template: 'paperRead',
        attachments: selectedAttachments,
      })
    } catch (cause) {
      failed(cause)
    }
  }

  function showUploadedPaper(id: string | null, replace = false) {
    const next = new URLSearchParams(searchParams)
    next.set('template', 'paperRead')
    if (id) next.set('read', id)
    else next.delete('read')
    setSearchParams(next, { replace })
  }

  if (readId) {
    return (
      <Suspense fallback={<p role="status">正在打开 PDF 阅读器…</p>}>
        <UploadedPdfReader
          key={readId}
          documentId={readId}
          documents={uploadedPdfs}
          deepReadError={error}
          onStartDeepRead={submitPaperRead}
          onSelect={(id) => {
            setError(null)
            showUploadedPaper(id, true)
          }}
          onBack={() => showUploadedPaper(null, true)}
        />
      </Suspense>
    )
  }

  const heroVerse = PAGE_VOICE.home.verse
  const verseSplitIndex = heroVerse.indexOf('，')

  return (
    <div className="home-page">
      <header className="home-hero" ref={heroRef}>
        <p className="home-hero-eyebrow anim-reveal" aria-hidden="true">
          § 01 · 循证研究工作台
        </p>
        <h1 className="home-hero-title anim-reveal">
          <span className="visually-hidden">Science Research 实证研究工作台：</span>
          <span className="home-hero-verse">
            {verseSplitIndex >= 0 ? (
              <>
                {heroVerse.slice(0, verseSplitIndex + 1)}
                <span className="home-hero-accent">{heroVerse.slice(verseSplitIndex + 1)}</span>
              </>
            ) : (
              heroVerse
            )}
          </span>
        </h1>
        <p className="home-hero-sub anim-reveal">
          同时检索公开文献和你的资料库，逐句核对原文，生成带出处的报告。
        </p>
      </header>

      <fieldset className="composer-stage" disabled={submitting}>
        <div className="research-composer-body">
          {templatesUnavailable && (
            <div className="alert error home-load-error" role="alert">
              <AppIcon name="circle-x" size={15} aria-hidden="true" />
              <span>
                任务类型加载失败
                {templates.error instanceof Error ? `：${templates.error.message}` : ''}
                。重新加载成功前暂不能开始任务，已填写的内容会保留。
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                aria-label="重试加载任务类型"
                disabled={templates.isFetching}
                aria-busy={templates.isFetching}
                onClick={() => void templates.refetch()}
              >
                <AppIcon
                  name={templates.isFetching ? 'loader' : 'refresh'}
                  size={14}
                  className={templates.isFetching ? 'spin' : ''}
                  aria-hidden="true"
                />
                重试
              </button>
            </div>
          )}

          {(modelUnready || (searchUnready && preflight?.ok === false)) && (
            <section
              className={`composer-readiness-banner${modelUnready ? ' is-blocking' : ' is-caution'}`}
              role="alert"
              aria-label={modelUnready ? '模型凭据未就绪' : '检索凭据未就绪'}
            >
              <div className="composer-readiness-copy">
                <span className={`stamp ${modelUnready ? 'stamp-errata' : 'stamp-caution'}`}>
                  {modelUnready ? '缺少模型凭据' : '缺少检索凭据'}
                </span>
                <p>
                  {modelUnready
                    ? isAdmin
                      ? '尚未配置可用的语言模型凭据，研究任务暂无法启动。请前往「角色与模型」添加 API Key 并测试连接。'
                      : '当前工作区尚未配置可用的语言模型凭据，请联系工作区管理员完成模型与检索连接配置。'
                    : isAdmin
                      ? (preflight?.errors[0] ??
                        '当前联网检索策略缺少可用 API Key，请补充检索凭据或切换至仅指定文献。')
                      : '当前联网检索策略缺少可用凭据，请联系工作区管理员补充配置。'}
                </p>
              </div>
              {isAdmin && (
                <div className="composer-readiness-actions">
                  <Link
                    className="btn btn-primary btn-sm"
                    to={modelUnready ? '/agents' : '/agents?tab=keys'}
                  >
                    {modelUnready ? '前往配置模型' : '配置检索凭据'}
                  </Link>
                  {modelUnready && (
                    <Link className="btn btn-secondary btn-sm" to="/settings">
                      快速设置
                    </Link>
                  )}
                </div>
              )}
            </section>
          )}

          <div
            className={`composer-monolith specular-card${monolithDrag ? ' is-dragging' : ''}`}
            onDropCapture={() => setMonolithDrag(false)}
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
            {primaryTemplates.length > 1 && thread.length === 0 && (
              <div className="monolith-mode-bar">
                <TaskTemplatePicker
                  templates={primaryTemplates}
                  value={templateKey}
                  disabled={busy}
                  onChange={(key) => {
                    setTemplateKey(key)
                    setPasteWarning(null)
                    setPasteDiverted(false)
                    const next = new URLSearchParams(searchParams)
                    if (key === DEFAULT_TEMPLATE) next.delete('template')
                    else next.set('template', key)
                    next.delete('read')
                    setSearchParams(next, { replace: true })
                  }}
                />
              </div>
            )}
            {thread.length > 0 && (
              <section className="monolith-thread" data-testid="thread-context">
                <div className="monolith-thread-head">
                  <span className="monolith-thread-title">
                    <AppIcon name="history" size={14} aria-hidden="true" />
                    追问上下文（{thread.length} 轮）
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={dropThread}
                  >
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
                {isPaperRead
                  ? '论文链接或关注点（上传后选填）'
                  : (activeTemplate?.input_label ?? '研究问题')}
              </label>

              <div className="monolith-head-right">
                {query.length >= QUERY_COUNT_FROM && (
                  <span
                    className={`composer-query-count${queryTooLong ? ' is-over' : ''}`}
                    aria-live="polite"
                  >
                    {query.length} / {QUERY_LIMIT} 字
                  </span>
                )}

                {draft.status === 'idle' && (
                  <span className="stamp monolith-gate-stamp" aria-hidden="true">
                    交付前自动核验引用与数据
                  </span>
                )}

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
                    {(query.trim() || pastedText.trim()) && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm icon-button"
                        disabled={busy}
                        title="清除草稿"
                        aria-label="清除草稿"
                        onClick={() => {
                          setPasteWarning(null)
                          setPasteDiverted(false)
                          draft.clear()
                        }}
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
            </div>

            <textarea
              ref={queryInputRef}
              id="query"
              className={`composer-query${isDataTask ? ' is-dataset' : ''}`}
              rows={isDataTask ? 5 : 3}
              value={query}
              maxLength={QUERY_LIMIT}
              disabled={busy}
              onPaste={(event) => {
                const pasted = event.clipboardData.getData('text/plain')
                if (!pasted) return
                if (isPaperTask && !pastedText.trim() && pasted.length > QUERY_LIMIT) {
                  event.preventDefault()
                  justPastedOverLimitRef.current = true
                  const diverted = pasted.slice(0, PAPER_DRAFT_MAX_CHARS)
                  draft.update({ paper_text: diverted })
                  setPaperTrayOpen(true)
                  setPasteDiverted(true)
                  setPasteWarning(
                    `已检测到 ${pasted.length.toLocaleString('zh-CN')} 字论文长文，自动分流填入下方「论文正文或摘要」原文槽；上方输入框可留空或补充关注点。`,
                  )
                  return
                }
                const input = event.currentTarget
                const start = input.selectionStart ?? query.length
                const end = input.selectionEnd ?? query.length
                const projected = query.length - (end - start) + pasted.length
                if (projected > QUERY_LIMIT) {
                  justPastedOverLimitRef.current = true
                  setPasteDiverted(false)
                  setPasteWarning(
                    isDataTask
                      ? `粘贴内容共 ${projected} 字，超过输入框 ${QUERY_LIMIT} 字上限，超长部分已被截断。较大表格请保存为 CSV / TSV / XLSX 后通过下方上传导入。`
                      : `粘贴内容共 ${projected} 字，超过输入框 ${QUERY_LIMIT} 字上限，超长部分已被截断。${isPaperTask ? '论文正文请粘贴到下方专用输入框。' : ''}`,
                  )
                } else if (pasteWarning) {
                  setPasteWarning(null)
                  setPasteDiverted(false)
                }
              }}
              onChange={(event) => {
                if (justPastedOverLimitRef.current) justPastedOverLimitRef.current = false
                else if (pasteWarning) {
                  setPasteWarning(null)
                  setPasteDiverted(false)
                }
                draft.update({ query: event.target.value })
              }}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void start()
                }
              }}
              spellCheck={!isDataTask}
              placeholder={
                thread.length
                  ? '接着上文追问，例如「那第二个呢」…'
                  : isPaperRead ? '上传论文后可留空，或填写想核对的问题；粘贴超 2000 字长文将自动分流至下方原文槽。'
                  : (activeTemplate?.input_placeholder ??
                    '输入具体研究命题、对比维度、时间范围或实验条件……')
              }
            />
            {pasteWarning && (
              <p
                className={`hint composer-paper-draft ${pasteDiverted ? 'is-diverted' : 'is-warning'}`}
                role={pasteDiverted ? 'status' : 'alert'}
              >
                {pasteWarning}
              </p>
            )}

            {isPaperTask && <details
              className="monolith-tray monolith-paper-tray"
              open={paperTrayOpen}
              onToggle={(event) => setPaperTrayOpen(event.currentTarget.open)}
            >
              <summary>粘贴论文正文（也可直接上传文件）</summary>
              <label htmlFor="paper-text" className="field-label">论文正文或摘要</label>
              <textarea id="paper-text" className="composer-query" rows={5} value={pastedText}
                maxLength={PAPER_DRAFT_MAX_CHARS} disabled={busy}
                onChange={event => draft.update({ paper_text: event.target.value })}
                placeholder="仅粘贴原文，最多 20 万字；关注点和评审要求请填在上方。" />
              {draft.paperStatus === 'too_large' && (
                <p className="hint composer-paper-draft is-warning" role="status">
                  正文过长，未存入草稿；提交前请不要关闭或刷新页面。
                </p>
              )}
              {draft.paperStatus === 'unavailable' && (
                <p className="hint composer-paper-draft is-warning" role="status">
                  浏览器未允许保存草稿，正文只保留在当前页面；提交前请不要关闭或刷新。
                </p>
              )}
            </details>}

            <div className="monolith-tray">
              {isDataTask ? (
                <DatasetPicker
                  value={dataset}
                  onChange={(next) => {
                    setDataset(next)
                    if (next) {
                      setPasteWarning(null)
                      setPasteDiverted(false)
                    }
                  }}
                  demo={demoData}
                  onDemoChange={setDemoData}
                  disabled={busy}
                />
              ) : (
                <AttachmentDropzone
                  items={attachments.items}
                  onAdd={(files) => {
                    setMonolithDrag(false)
                    attachments.add(files)
                  }}
                  onRetry={attachments.retry}
                  onRemove={attachments.remove}
                  onOpenPdf={(docId) => showUploadedPaper(docId)}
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
                  history={clarifyHistory.map((entry, index) => ({ index, answer: entry.label }))}
                  onRollback={rollbackClarification}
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
                    setClarifyHistory([])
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
                {strategies.length > 0 && (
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
                  <Select
                    id="research-project"
                    aria-label="资料库项目"
                    className="composer-project-select"
                    leadingIcon={<AppIcon name="library" size={14} />}
                    menuMinWidth={240}
                    value={projectId}
                    disabled={busy}
                    onChange={(event) => {
                      setProjectNotice('')
                      draft.update({ project_id: event.target.value })
                    }}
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
                  </Select>
                )}

                <div
                  ref={drawerRef}
                  className={`home-config-drawer${drawerOpen ? ' is-open' : ''}`}
                >
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm home-config-trigger"
                    aria-expanded={drawerOpen}
                    onClick={() => setDrawerOpen((prev) => !prev)}
                  >
                    <AppIcon name="sliders" size={14} aria-hidden="true" />
                    <span>契约调校</span>
                    {overrideCount > 0 && (
                      <span
                        className="stamp stamp-active home-config-count"
                        aria-label={`已改 ${overrideCount} 项`}
                      >
                        {overrideCount}
                      </span>
                    )}
                  </button>
                  {drawerOpen && (
                    <div className="home-config" aria-label="研究配置">
                      {/* 追问期间同样锁住设置；单独的 fieldset 不影响追问区 */}
                      <fieldset className="home-config-lock" disabled={busy}>
                        <SettingsPanel
                          value={params}
                          onChange={(next) => draft.update({ params: next })}
                          globalRequireCorroboration={config?.require_corroboration ?? false}
                          autoExpand={drawerOpen}
                          singlePaperMode={isPaperTask}
                          flat
                        />
                        <ResourcePreflightPanel
                          key={plannedWorkflow}
                          workflow={plannedWorkflow}
                          canManageResources={isAdmin}
                        />
                      </fieldset>
                    </div>
                  )}
                </div>
              </div>

              {supportsLibrary && projectsUnavailable && (
                <div className="alert error home-load-error" role="alert">
                  <AppIcon name="circle-x" size={15} aria-hidden="true" />
                  <span>
                    资料库项目列表加载失败
                    {projects.error instanceof Error ? `：${projects.error.message}` : ''}
                    。可重试，或本次不使用项目资料库。
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    aria-label="重试加载项目"
                    disabled={projects.isFetching}
                    aria-busy={projects.isFetching}
                    onClick={() => void projects.refetch()}
                  >
                    <AppIcon
                      name={projects.isFetching ? 'loader' : 'refresh'}
                      size={14}
                      className={projects.isFetching ? 'spin' : ''}
                      aria-hidden="true"
                    />
                    重试
                  </button>
                  {projectId && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onClick={() => draft.update({ project_id: '' })}
                    >
                      不使用项目资料库
                    </button>
                  )}
                </div>
              )}

              {projectNotice && supportsLibrary && (
                <p className="hint home-project-notice" role="status">
                  {projectNotice}
                </p>
              )}

              <div className={`home-actionbar${isPaperRead ? ' paper-actions' : ''}`}>
                {(submitting || attachments.uploading) && (
                  <span className="home-actionbar-phase" role="status">
                    <AppIcon name="loader" size={14} className="spin" aria-hidden="true" />
                    <span>{submitting ? phase : '正在解析附件…'}</span>
                  </span>
                )}
                {isPaperRead && (
                  <button
                    ref={openPdfReaderBtnRef}
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy || attachments.uploading || !uploadedPdfs.length}
                    onClick={() => {
                      if (uploadedPdfs[0]) showUploadedPaper(uploadedPdfs[0].id)
                    }}
                  >
                    <AppIcon name="book" size={14} aria-hidden="true" />
                    双栏精读（免建任务）
                  </button>
                )}
                <button
                  className="btn btn-primary btn-lg monolith-submit"
                  onClick={start}
                  disabled={busy || Boolean(submitBlock) || (!query.trim() && !hasPaperUpload && !paperText)}
                  aria-describedby={submitBlock && !attachments.uploading ? 'home-submit-reason' : undefined}
                  type="button"
                >
                  {submitLabel}
                  {!submitting && <AppIcon name="arrow-right" size={16} aria-hidden="true" />}
                </button>
              </div>

              {submitBlock && !attachments.uploading && !submitting && (
                <p className="hint home-submit-reason" id="home-submit-reason">
                  <AppIcon name="alert" size={13} aria-hidden="true" />
                  <span>{submitBlock}</span>
                </p>
              )}

              {isPaperRead && hasPaperUpload && !uploadedPdfs.length && !attachments.uploading && (
                <p className="hint">{attachments.items.some(item => item.summary?.kind === 'pdf')
                  ? '原版 PDF 暂不可打开，可重新上传；已解析的材料仍可用于精读。'
                  : '当前材料可用于精读。直接阅读需要上传 PDF。'}</p>
              )}

              {error && (
                <div className="home-actionbar-error" role="alert" ref={errorRef} tabIndex={-1}>
                  <AppIcon name="circle-x" size={15} aria-hidden="true" />
                  <span>{error}。输入已保留，可重新提交。</span>
                </div>
              )}
            </div>
          </div>

          {bentoExamples.length > 0 && thread.length === 0 && (
            <section className="home-examples-ledger anim-reveal" aria-label="示例问题">
              <div className="home-examples-head">
                <span>精选研究命题</span>
                <small>点击填入草稿，按需修订后发起</small>
              </div>
              <div className="home-examples example-grid" aria-label="示例输入">
                {bentoExamples.map((item) => (
                  <button
                    type="button"
                    key={item.query}
                    className="home-example example-tile specular-card"
                    data-tone={item.tone}
                    disabled={busy}
                    onClick={() => {
                      draft.update({ query: item.query })
                      if (isDataTask && !dataset) setDemoData(true)
                      requestAnimationFrame(() => queryInputRef.current?.focus())
                    }}
                  >
                    <span className="example-tile-top" aria-hidden="true">
                      <span className="example-kicker">
                        <i className="example-kicker-dot" />
                        {item.kicker}
                      </span>
                      <span className="example-arrow">
                        <AppIcon name="corner-down-left" size={13} />
                      </span>
                    </span>
                    <strong className="example-title">{item.title}</strong>
                    <span className="example-sub">{item.subtitle}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {thread.length === 0 &&
            (templateKey === 'autoResearch' || templateKey === 'litReview' || Boolean(derivedNames)) && (
              <p className="hint home-derived-note">
                {(templateKey === 'autoResearch' || templateKey === 'litReview') &&
                  '题目属于高光谱 / 计算光学成像时，课题调研与文献综述会自动按该学科口径取证，并在报告中附上由代码渲染的对照表。'}
                {(templateKey === 'autoResearch' || templateKey === 'litReview') && derivedNames && (
                  <br />
                )}
                {derivedNames &&
                  `${derivedNames}不单独新建：任务完成后，可在结果页的交付物区用本结果继续生成，不支持的任务会在那里说明原因。`}
              </p>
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
