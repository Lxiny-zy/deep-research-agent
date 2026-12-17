import { randomId, sha256Hex } from '../lib/crypto'
// 类型化的 HTTP 客户端：统一错误处理，所有路径走 Vite proxy / 同源后端。
import type {
  ResourcePreflight,
  SearchResourceImpact,
  AgentCard,
  AttachmentUploadResult,
  AgentCardInput,
  AssessRequest,
  AssessResponse,
  Behavior,
  CancelRunResponse,
  ConfigUpdate,
  ConfigView,
  CreateRunRequest,
  CreateRunResponse,
  DerivedTemplate,
  ModelProfile,
  ModelProfileInput,
  ModelProbeInput,
  ModelDiscoveryResult,
  ResearchProject,
  Corpus,
  LibrarySource,
  LibrarySourceStatus,
  SourceChunk,
  ImportSourceInput,
  RoleInfo,
  ReportDocument,
  RunDetail,
  RunSummary,
  SearchKey,
  SearchKeyInput,
  SearchProfile,
  SearchProfileInput,
  PromptPreview,
  TagCount,
  TestResult,
  TaskTemplate,
  TaskContract,
  DeliverableRegistry,
  RunTemplateInfo,
  QaConversation,
  DatasetParseResult,
  DatasetMergeRequest,
  DatasetMergeResult,
  QaMessage,
  QaActivity,
  QaSourceOption,
  ReaderQuestionContext,
  RunNarrative,
  ReaderPassages,
  ReaderTermRequest,
  ReaderTermExplanation,
  ReaderPageTranslateRequest,
  ReaderPageTranslation,
  RunReader,
  RunWorkspace,
  TierSpec,
  UsageQuota,
  QualityField,
} from '../types'

export const checkResourcePreflight = (workflow: string, signal?: AbortSignal) =>
  request<ResourcePreflight>(`/api/resource-preflight?workflow=${encodeURIComponent(workflow)}`, {
    signal,
  })

export const getSearchResourceImpact = () =>
  request<SearchResourceImpact>('/api/search-resources/impact')
import { normalizeReportDocument } from '../lib/reportDocument'
import {
  isBareNetworkError,
  QaStreamInterruptedError,
  RequestTimeoutError,
  withResponse,
} from './transport'
import {
  cacheReaderPdf,
  cachedReaderPdf,
  clearReaderPdfCache,
  persistentReaderPdf,
  persistReaderPdf,
  readerPdfCacheGeneration,
} from '../lib/readerPdfCache'

export class ApiError extends Error {
  qaTerminal = false
  code?: string
  requestId?: string
  retryable?: boolean
  retryAfterSeconds?: number
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

// FastAPI 校验失败（422）时 detail 是对象数组；业务错误是字符串
interface ValidationItem {
  loc?: (string | number)[]
  msg?: string
}

function formatDetail(detail: unknown, fallback: string): string {
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    const parts = (detail as ValidationItem[])
      .map((d) => {
        const loc = Array.isArray(d.loc) ? d.loc.filter((x) => x !== 'body').join('.') : ''
        return loc && d.msg ? `${loc}: ${d.msg}` : (d.msg ?? '')
      })
      .filter(Boolean)
    if (parts.length > 0) return parts.join('；')
  }
  // 业务错误的对象形态（如 needs_clarification）：不认对象的话，
  // 用户只会看到一句「Unprocessable Entity」，完全不知道该怎么办。
  if (detail && typeof detail === 'object') {
    const obj = detail as { message?: unknown; question?: unknown }
    const message = typeof obj.message === 'string' ? obj.message : ''
    const question = typeof obj.question === 'string' ? obj.question : ''
    const combined = [message, question].filter(Boolean).join('：')
    if (combined) return combined
  }
  return fallback
}

/**
 * 错误响应体 → 给用户看的一句话。
 * 422 校验失败时后端在顶层给出整理好的中文 message，优先用它，
 * 免得把「query: …」这类内部字段名露给用户；其余情况按 detail 格式化。
 */
export function formatErrorBody(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object') return fallback
  const { code, message, detail } = body as { code?: unknown; message?: unknown; detail?: unknown }
  const topMessage = typeof message === 'string' ? message.trim() : ''
  if (code === 'validation_error' && topMessage) return topMessage
  if (detail != null) return formatDetail(detail, fallback)
  return topMessage || fallback
}

const CJK_RE = /[\u4e00-\u9fff]/
const GENERIC_HTTP_FALLBACK_RE = /^请求失败（HTTP \d+）$/

let viewerRole: 'admin' | 'researcher' | 'reader' | null = null

export function setViewerRole(role: 'admin' | 'researcher' | 'reader' | null): void {
  viewerRole = role
}

function parseRetryAfterSeconds(
  headerValue: string | null,
  payload?: Record<string, unknown>,
): number | undefined {
  const fromHeader = Number(headerValue)
  if (Number.isFinite(fromHeader) && fromHeader > 0) return Math.ceil(fromHeader)
  const fromBody = Number(payload?.retry_after ?? payload?.retryAfterSeconds)
  if (Number.isFinite(fromBody) && fromBody > 0) return Math.ceil(fromBody)
  return undefined
}

function apiErrorFrom(
  status: number,
  body: unknown,
  fallback: string,
  retryHeader: string | null,
  url?: string,
  requestIdHeader?: string | null,
): ApiError {
  const raw = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const payload =
    raw.detail && typeof raw.detail === 'object' && !Array.isArray(raw.detail)
      ? { ...raw, ...(raw.detail as Record<string, unknown>) }
      : raw
  const retryAfterSeconds = parseRetryAfterSeconds(retryHeader, payload)
  const error = new ApiError(
    status,
    formatHttpRecoveryMessage(status, formatErrorBody(body, fallback), retryAfterSeconds, url),
  )
  error.code = typeof payload.code === 'string' ? payload.code : undefined
  error.requestId =
    requestIdHeader ??
    (typeof payload.request_id === 'string' ? payload.request_id : undefined)
  error.retryable =
    typeof payload.retryable === 'boolean'
      ? payload.retryable
      : [408, 429, 502, 503, 504].includes(status)
  if (retryAfterSeconds !== undefined) error.retryAfterSeconds = retryAfterSeconds
  return error
}

/**
 * 将裸英文状态名（Unauthorized / Too Many Requests / Bad Gateway 等）及缺少等待指引的 429
 * 统一转化为包含明确可执行下一步的中文恢复提示，同时完整保留后端返回的中文业务诊断。
 */
export function formatHttpRecoveryMessage(
  status: number,
  rawMessage: string,
  retryAfterSeconds?: number,
  url?: string,
): string {
  const trimmed = rawMessage.trim()
  const isBareOrGeneric =
    !trimmed || !CJK_RE.test(trimmed) || GENERIC_HTTP_FALLBACK_RE.test(trimmed)
  const canManageModels = viewerRole === null || viewerRole === 'admin'

  if (status === 401) {
    return isBareOrGeneric
      ? '登录凭据已失效或未填写（HTTP 401），请重新输入访问密钥后再试。'
      : trimmed
  }
  if (status === 429) {
    const waitClause =
      retryAfterSeconds && retryAfterSeconds > 0
        ? `请等待约 ${retryAfterSeconds} 秒后重试。`
        : canManageModels
          ? '请稍等片刻后重试，或在「角色与模型」中补充备用 API Key。'
          : '请稍后重试；如持续出现，请联系管理员检查模型渠道。'
    if (isBareOrGeneric) {
      return `请求过于频繁（HTTP 429），${waitClause}`
    }
    if (retryAfterSeconds && retryAfterSeconds > 0 && !/\d+\s*秒/.test(trimmed)) {
      const base = trimmed.replace(
        /(?:[，,。；;\s]*(?:请稍后再试|请稍后重试|请稍候重试))?[。！!]?$/,
        '',
      )
      return `${base}，请等待约 ${retryAfterSeconds} 秒后重试。`
    }
    return trimmed
  }
  if (status === 500 && isBareOrGeneric) {
    return '服务端内部错误（HTTP 500），请稍后重试；若持续出现请查看服务日志。'
  }
  if (status === 502 && isBareOrGeneric) {
    if (url && /\/api\/(?:models|search-profiles|search-keys)/.test(url)) {
      return '上游模型或检索接口连通失败（HTTP 502），请检查接口地址（Base URL）、密钥权限与网络代理设置后重试。'
    }
    return canManageModels
      ? '上游模型或检索网关响应异常（HTTP 502），请稍后重试，或前往「角色与模型」检查渠道配置。'
      : '上游模型或检索网关响应异常（HTTP 502），请稍后重试；如持续出现，请联系管理员检查模型渠道。'
  }
  if (status === 503 && isBareOrGeneric) {
    return '服务暂时繁忙或正在维护（HTTP 503），请稍候片刻后重试。'
  }
  if (status === 504 && isBareOrGeneric) {
    return '上游模型或检索网关响应超时（HTTP 504），请稍后重试，或切换响应更快的模型档案。'
  }
  return trimmed || `请求失败（HTTP ${status}），请稍后重试。`
}

function normalizeProbeResult(result: TestResult): TestResult {
  if (result.ok || !result.detail || CJK_RE.test(result.detail)) return result
  return {
    ...result,
    detail: `无法连通目标接口（${result.detail.trim()}），请检查接口地址（Base URL）、API 密钥与网络代理设置后重试。`,
  }
}

const API_KEY_STORAGE = 'dr_api_key'
let memoryApiKey: string | null = null
const revisionRequests = new Map<string, string>()

// Existing tab sessions stay valid; remembered credentials survive reopening the browser.
export function getApiKey(): string | null {
  for (const storage of ['sessionStorage', 'localStorage'] as const) {
    try {
      const key = window[storage].getItem(API_KEY_STORAGE)
      if (key) return key
    } catch {
      // One storage may be blocked while the other remains available.
    }
  }
  return memoryApiKey
}

export function isApiKeyRemembered(): boolean {
  return getApiKeyStorage() === 'local'
}

export function getApiKeyStorage(): 'local' | 'session' | 'memory' | 'none' {
  for (const storage of ['sessionStorage', 'localStorage'] as const) {
    try {
      if (window[storage].getItem(API_KEY_STORAGE))
        return storage === 'localStorage' ? 'local' : 'session'
    } catch {
      /* Try the remaining storage. */
    }
  }
  return memoryApiKey ? 'memory' : 'none'
}

export function setApiKey(key: string, remember = false): 'local' | 'session' | 'memory' {
  clearApiKey()
  const value = key.trim()
  if (!value) return 'memory'
  const destinations = remember
    ? (['localStorage', 'sessionStorage'] as const)
    : (['sessionStorage'] as const)
  for (const storage of destinations) {
    try {
      window[storage].setItem(API_KEY_STORAGE, value)
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('dr:credentials-changed'))
      return storage === 'localStorage' ? 'local' : 'session'
    } catch {
      // Retain a usable login even when browser storage is disabled.
    }
  }
  memoryApiKey = value
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('dr:credentials-changed'))
  return 'memory'
}

export function clearApiKey(): void {
  memoryApiKey = null
  for (const storage of ['localStorage', 'sessionStorage'] as const) {
    try {
      window[storage].removeItem(API_KEY_STORAGE)
    } catch {
      /* Storage is optional. */
    }
  }
  clearWorkspaceState()
}

export function clearWorkspaceState(): void {
  revisionRequests.clear()
  void clearReaderPdfCache()
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('dr:credentials-cleared'))
  pendingSubmission = null
  try {
    window.sessionStorage.removeItem('dr_pending_run')
  } catch {
    /* Storage is optional. */
  }
  for (const storage of ['localStorage', 'sessionStorage'] as const) {
    try {
      for (const name of Object.keys(window[storage])) {
        if (/^dr_.*(?:draft|thread|pending_run|pending_qa)/.test(name))
          window[storage].removeItem(name)
      }
    } catch {
      // Storage access can be disabled by browser policy.
    }
  }
}

// 收到 401 时广播：App 监听后弹出密钥登录。仅浏览器环境派发。
function signalUnauthorized(rejectedKey: string | null): void {
  // A late response from a previous login must not discard a newly verified key.
  if (typeof window !== 'undefined' && rejectedKey === getApiKey()) {
    window.dispatchEvent(new Event('dr:unauthorized'))
  }
}

async function request<T>(url: string, init?: RequestInit, timeoutMs = 30_000): Promise<T> {
  const key = getApiKey()
  const headers = new Headers(init?.headers)
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (key && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${key}`)
  return withResponse(
    url,
    {
      ...init,
      headers,
    },
    async (res) => {
      if (!res.ok) {
        if (res.status === 401) signalUnauthorized(key)
        let body: unknown
        try {
          body = (await res.json()) as unknown
        } catch {
          // Non-JSON error bodies fall back to Chinese HTTP recovery messages instead of statusText.
        }
        throw apiErrorFrom(
          res.status,
          body,
          '',
          res.headers.get('Retry-After'),
          url,
          res.headers.get('X-Request-ID'),
        )
      }
      if (res.status === 204) return undefined as T
      return (await res.json()) as T
    },
    timeoutMs,
  )
}

// 用于 204 No Content（如 DELETE）：仅校验状态，不解析响应体
async function requestVoid(url: string, init?: RequestInit): Promise<void> {
  await request<void>(url, init)
}

interface PendingSubmission {
  body: string
  key: string
  identity?: string
}
let pendingSubmission: PendingSubmission | null = null

function submissionFor(body: CreateRunRequest, identity?: string): PendingSubmission {
  const serialized = JSON.stringify(body)
  const logicalIdentity = identity ?? serialized
  try {
    const saved = JSON.parse(
      window.sessionStorage.getItem('dr_pending_run') ?? 'null',
    ) as PendingSubmission | null
    if (
      (saved?.identity ?? saved?.body) === logicalIdentity &&
      typeof saved?.key === 'string' &&
      typeof saved?.body === 'string'
    )
      return saved
  } catch {
    /* Private browsing can disable storage. */
  }
  if (pendingSubmission?.identity === logicalIdentity) return pendingSubmission
  const key =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  pendingSubmission = { body: serialized, key, identity: logicalIdentity }
  try {
    window.sessionStorage.setItem('dr_pending_run', JSON.stringify(pendingSubmission))
  } catch {
    /* Retain in memory. */
  }
  return pendingSubmission
}

export async function createRun(
  body: CreateRunRequest,
  signal?: AbortSignal,
  logicalIdentity?: string,
): Promise<CreateRunResponse> {
  const submission = submissionFor(body, logicalIdentity)
  try {
    const result = await request<CreateRunResponse>('/api/runs', {
      method: 'POST',
      headers: { 'Idempotency-Key': submission.key },
      body: submission.body,
      signal,
    })
    forgetSubmission(submission)
    return result
  } catch (error) {
    // A rejected request can be edited. An uncertain outcome must reuse its original body/key.
    if (error instanceof ApiError && [400, 401, 403, 404, 409, 413, 422].includes(error.status))
      forgetSubmission(submission)
    throw error
  }
}

function forgetSubmission(submission: PendingSubmission): void {
  if (pendingSubmission?.key === submission.key) pendingSubmission = null
  try {
    const saved = JSON.parse(
      window.sessionStorage.getItem('dr_pending_run') ?? 'null',
    ) as PendingSubmission | null
    if (saved?.key === submission.key) window.sessionStorage.removeItem('dr_pending_run')
  } catch {
    /* Storage is optional. */
  }
}

/** 建 run 之前判断信息够不够。不够时返回追问与候选项，且**不会创建任何 run**。 */
export function assessIntent(body: AssessRequest, signal?: AbortSignal): Promise<AssessResponse> {
  return request<AssessResponse>('/api/intent/assess', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
}


export function listProjects(signal?: AbortSignal): Promise<ResearchProject[]> {
  return request<ResearchProject[]>('/api/projects', { signal })
}

export function createProject(body: {
  name: string
  description?: string
}): Promise<ResearchProject> {
  return request<ResearchProject>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function updateProject(
  projectId: string,
  body: { name: string; description?: string },
): Promise<ResearchProject> {
  return request<ResearchProject>(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
}

export function deleteProject(projectId: string): Promise<void> {
  return requestVoid(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  })
}

export function listCorpora(projectId: string, signal?: AbortSignal): Promise<Corpus[]> {
  return request<Corpus[]>(`/api/projects/${encodeURIComponent(projectId)}/corpora`, { signal })
}

export function createCorpus(
  projectId: string,
  body: { name: string; description?: string },
): Promise<Corpus> {
  return request<Corpus>(`/api/projects/${encodeURIComponent(projectId)}/corpora`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function updateCorpus(
  projectId: string,
  corpusId: string,
  body: { name: string; description?: string },
): Promise<Corpus> {
  return request<Corpus>(
    `/api/projects/${encodeURIComponent(projectId)}/corpora/${encodeURIComponent(corpusId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  )
}

export function deleteCorpus(projectId: string, corpusId: string): Promise<void> {
  return requestVoid(
    `/api/projects/${encodeURIComponent(projectId)}/corpora/${encodeURIComponent(corpusId)}`,
    { method: 'DELETE' },
  )
}

export function listLibrarySources(
  projectId: string,
  corpusId?: string,
  signal?: AbortSignal,
): Promise<LibrarySource[]> {
  const query = corpusId ? `?corpus_id=${encodeURIComponent(corpusId)}` : ''
  return request<LibrarySource[]>(
    `/api/projects/${encodeURIComponent(projectId)}/sources${query}`,
    { signal },
  )
}

export function importLibrarySource(
  projectId: string,
  body: ImportSourceInput,
): Promise<LibrarySource> {
  return request<LibrarySource>(
    `/api/projects/${encodeURIComponent(projectId)}/sources/import`,
    { method: 'POST', body: JSON.stringify(body) },
    120_000,
  )
}

export function listSourceChunks(
  projectId: string,
  sourceId: string,
  signal?: AbortSignal,
): Promise<SourceChunk[]> {
  return request<SourceChunk[]>(
    `/api/projects/${encodeURIComponent(projectId)}/sources/${encodeURIComponent(sourceId)}/chunks`,
    { signal },
  )
}

export function setLibrarySourceStatus(
  projectId: string,
  sourceId: string,
  status: LibrarySourceStatus,
): Promise<LibrarySource> {
  return request<LibrarySource>(
    `/api/projects/${encodeURIComponent(projectId)}/sources/${encodeURIComponent(sourceId)}`,
    { method: 'PATCH', body: JSON.stringify({ status }) },
  )
}

export function deleteLibrarySource(projectId: string, sourceId: string): Promise<void> {
  return requestVoid(
    `/api/projects/${encodeURIComponent(projectId)}/sources/${encodeURIComponent(sourceId)}`,
    { method: 'DELETE' },
  )
}

// ── 角色目录（角色广场的内置角色陈列）────────────────────────────────
export function listRoles(): Promise<RoleInfo[]> {
  return request<RoleInfo[]>('/api/roles')
}

export function listRuns(
  params: {
    limit?: number
    offset?: number
    status?: string
    q?: string
    tag?: string
  } = {},
  signal?: AbortSignal,
): Promise<RunSummary[]> {
  const query = new URLSearchParams()
  if (params.limit != null) query.set('limit', String(params.limit))
  if (params.offset != null) query.set('offset', String(params.offset))
  if (params.status) query.set('status', params.status)
  if (params.q) query.set('q', params.q)
  if (params.tag) query.set('tag', params.tag)
  const qs = query.toString()
  return request<RunSummary[]>(`/api/runs${qs ? `?${qs}` : ''}`, { signal })
}

export function getRun(id: string, signal?: AbortSignal): Promise<RunDetail> {
  return request<RunDetail>(`/api/runs/${encodeURIComponent(id)}`, { signal })
}

export interface GetRunDocumentOptions {
  version?: string
  includeHsiTables?: boolean
  signal?: AbortSignal
}

/** Fetch the server-owned structured report for a persisted run. */
export function getRunDocument(
  id: string,
  options: GetRunDocumentOptions = {},
): Promise<ReportDocument> {
  const query = new URLSearchParams()
  if (options.version) query.set('version', options.version)
  if (options.includeHsiTables !== undefined) {
    query.set('include_hsi_tables', String(options.includeHsiTables))
  }
  const suffix = query.toString() ? `?${query.toString()}` : ''
  return request<unknown>(`/api/runs/${encodeURIComponent(id)}/document${suffix}`, {
    signal: options.signal,
  }).then((payload) => {
    const document = normalizeReportDocument(payload)
    if (!document) throw new Error('Invalid structured report response')
    return document
  })
}

export type RunDocumentFormat =
  | 'md'
  | 'csv'
  | 'xlsx'
  | 'pdf'
  | 'tex'
  | 'bib'
  | 'bundle'
  | 'paper_pdf'
export type ReportExportProfile = 'academic' | 'technical' | 'executive' | 'appendix'
export type LatexTemplateName = 'ctexart' | 'ctexrep' | 'ieeetran' | 'acmart'

export interface RunDocumentExportOptions {
  version?: string
  requestId?: string
  includeHsiTables?: boolean
  tableId?: string
  profile?: ReportExportProfile
  template?: LatexTemplateName
  signal?: AbortSignal
}

export interface RunDocumentDownload {
  blob: Blob
  filename: string
}

function downloadFilename(header: string | null, fallback: string): string {
  if (!header) return fallback
  const encoded = header.match(/filename\*=(?:UTF-8'')?([^;]+)/i)?.[1]
  const quoted = header.match(/filename="([^"]+)"/i)?.[1]
  const raw = encoded ?? quoted ?? header.match(/filename=([^;]+)/i)?.[1]
  if (!raw) return fallback
  let value = raw.trim().replace(/^"|"$/g, '')
  if (encoded) {
    try {
      value = decodeURIComponent(value)
    } catch {
      // Keep the original header value when a server sends malformed escapes.
    }
  }
  const safe = value
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
  return safe || fallback
}

/** Download a server-rendered report export without exposing the API key in a URL. */
export async function downloadRunDocument(
  id: string,
  format: RunDocumentFormat,
  options: RunDocumentExportOptions = {},
): Promise<RunDocumentDownload> {
  const query = new URLSearchParams()
  if (options.version) query.set('version', options.version)
  if (options.includeHsiTables !== undefined) {
    query.set('include_hsi_tables', String(options.includeHsiTables))
  }
  if (options.profile && (format === 'tex' || format === 'paper_pdf')) {
    query.set('profile', options.profile)
  }
  if (options.profile && format === 'bundle') query.set('profile', options.profile)
  if (options.template && (format === 'tex' || format === 'paper_pdf' || format === 'bundle')) {
    query.set('template', options.template)
  }
  // 只有单表导出（CSV/XLSX）需要选表。md/pdf 渲染的是整份文档，给它们带
  // table_id 会让 URL 声明一个该端点并不遵守的约束。用白名单而不是排除法，
  // 这样将来新增格式默认不带，而不是默认带上。
  if (options.tableId && (format === 'csv' || format === 'xlsx')) {
    query.set('table_id', options.tableId)
  }
  const suffix = query.toString() ? `?${query.toString()}` : ''
  const encodedId = encodeURIComponent(id)
  const endpointByFormat: Record<RunDocumentFormat, string> = {
    md: 'md',
    csv: 'csv',
    xlsx: 'xlsx',
    pdf: 'pdf',
    tex: 'tex',
    bib: 'bib',
    bundle: 'bundle.zip',
    paper_pdf: 'paper.pdf',
  }
  const endpoint = endpointByFormat[format]
  // 与服务端 Content-Disposition 的 ASCII 文件名保持一致，头缺失时也不会得到 .bundle
  const suffixByFormat: Partial<Record<RunDocumentFormat, string>> = {
    bundle: '-bundle.zip',
    paper_pdf: '-paper.pdf',
  }
  const fileSuffix = suffixByFormat[format] ?? `.${format}`
  const fallback = `research-${id.replace(/[^A-Za-z0-9._-]/g, '_') || 'run'}${fileSuffix}`
  const key = getApiKey()
  return withResponse(
    `/api/runs/${encodedId}/document.${endpoint}${suffix}`,
    {
      headers: {
        Accept: 'application/octet-stream',
        ...(options.requestId ? { 'X-Render-Retry': options.requestId } : {}),
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      signal: options.signal,
    },
    async (res) => {
      if (!res.ok) {
        if (res.status === 401) signalUnauthorized(key)
        let body: unknown
        try {
          body = (await res.json()) as unknown
        } catch {
          // Error responses are allowed to be non-JSON.
        }
        throw apiErrorFrom(
          res.status,
          body,
          '',
          res.headers.get('Retry-After'),
          undefined,
          res.headers.get('X-Request-ID'),
        )
      }
      return {
        blob: await res.blob(),
        filename: downloadFilename(res.headers.get('Content-Disposition'), fallback),
      }
    },
    // 论文版 PDF 由服务端 XeLaTeX 编译，上限 120s；客户端再留出排队与传输余量，
    // 否则服务端还在编译时前端先报超时，用户重试又触发一次新的编译。
    format === 'paper_pdf' || format === 'bundle' ? 180_000 : 120_000,
  )
}

export function deleteRun(id: string): Promise<void> {
  return requestVoid(`/api/runs/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function cancelRun(id: string): Promise<CancelRunResponse> {
  return request<CancelRunResponse>(`/api/runs/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
  })
}

export function resumeRun(id: string): Promise<CreateRunResponse> {
  return request<CreateRunResponse>(`/api/runs/${encodeURIComponent(id)}/resume`, {
    method: 'POST',
  })
}

export function batchDeleteRuns(
  ids: string[],
): Promise<{ deleted: number; skipped: number; deleted_ids?: string[] }> {
  return request<{ deleted: number; skipped: number; deleted_ids?: string[] }>(
    '/api/runs/batch_delete',
    {
      method: 'POST',
      body: JSON.stringify({ ids }),
    },
  )
}

export function setTags(id: string, tags: string[]): Promise<RunDetail> {
  return request<RunDetail>(`/api/runs/${encodeURIComponent(id)}/tags`, {
    method: 'PUT',
    body: JSON.stringify({ tags }),
  })
}

export function listTags(): Promise<TagCount[]> {
  return request<TagCount[]>('/api/tags')
}

export async function streamRun(
  id: string,
  onMessage: (data: string, eventId?: string) => void,
  signal?: AbortSignal,
  lastEventId?: string,
): Promise<void> {
  signal?.throwIfAborted()
  const key = getApiKey()
  const controller = new AbortController()
  const cancel = () => controller.abort(signal?.reason)
  let rejectAbort: () => void = () => {}
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = () => reject(controller.signal.reason)
    controller.signal.addEventListener('abort', rejectAbort, { once: true })
  })
  if (signal?.aborted) cancel()
  signal?.addEventListener('abort', cancel, { once: true })
  let idleTimer: ReturnType<typeof setTimeout>
  const heartbeat = () => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => controller.abort(new RequestTimeoutError()), 45_000)
  }
  heartbeat()
  try {
    controller.signal.throwIfAborted()
    const res = await Promise.race([
      fetch(`/api/runs/${encodeURIComponent(id)}/stream`, {
        headers: {
          Accept: 'text/event-stream',
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
          ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
        },
        signal: controller.signal,
      }),
      aborted,
    ])
    if (!res.ok) {
      if (res.status === 401) signalUnauthorized(key)
      let body: unknown
      try {
        body = (await res.json()) as unknown
      } catch {
        // Non-JSON error bodies fall back to Chinese HTTP recovery messages.
      }
      throw apiErrorFrom(
        res.status,
        body,
        '',
        res.headers.get('Retry-After'),
        undefined,
        res.headers.get('X-Request-ID'),
      )
    }
    if (!res.body) throw new ApiError(0, '事件流响应为空，请稍后重试。')

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    const dispatchCompleteEvents = () => {
      let boundary = buffer.match(/\r?\n\r?\n/)
      while (boundary?.index != null) {
        const block = buffer.slice(0, boundary.index)
        buffer = buffer.slice(boundary.index + boundary[0].length)
        const id = block
          .split(/\r?\n/)
          .find((line) => line.startsWith('id:'))
          ?.slice(3)
          .trim()
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''))
          .join('\n')
        if (data) onMessage(data, id || undefined)
        boundary = buffer.match(/\r?\n\r?\n/)
      }
    }

    try {
      while (true) {
        const { done, value } = await Promise.race([reader.read(), aborted])
        if (done) break
        heartbeat()
        buffer += decoder.decode(value, { stream: true })
        if (buffer.length > 16_000_000) throw new ApiError(0, '事件内容过大，请重新连接')
        dispatchCompleteEvents()
      }
      buffer += decoder.decode()
      dispatchCompleteEvents()
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  } catch (error) {
    if (!signal?.aborted && controller.signal.aborted) throw new RequestTimeoutError()
    if (!signal?.aborted && !controller.signal.aborted && isBareNetworkError(error)) {
      const wrapped = new Error('实时事件流连接中断，正在尝试重新连接或检查网络状态。', {
        cause: error,
      })
      wrapped.name = 'NetworkRecoveryError'
      throw wrapped
    }
    throw error
  } finally {
    clearTimeout(idleTimer!)
    signal?.removeEventListener('abort', cancel)
    controller.signal.removeEventListener('abort', rejectAbort)
  }
}

export function getConfig(signal?: AbortSignal): Promise<ConfigView> {
  return request<ConfigView>('/api/config', { signal })
}

export function getCapabilities(
  signal?: AbortSignal,
): Promise<{ exports: Partial<Record<RunDocumentFormat, boolean>> }> {
  return request('/api/capabilities', { signal })
}

export function updateConfig(body: ConfigUpdate): Promise<ConfigView> {
  return request<ConfigView>('/api/config', {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

// ── 角色广场 catalog ──────────────────────────────────────────────────
export function listBehaviors(): Promise<Behavior[]> {
  return request<Behavior[]>('/api/behaviors')
}

export function listModels(): Promise<ModelProfile[]> {
  return request<ModelProfile[]>('/api/models')
}

export function createModel(body: ModelProfileInput): Promise<ModelProfile> {
  return request<ModelProfile>('/api/models', { method: 'POST', body: JSON.stringify(body) })
}

export function updateModel(id: string, body: ModelProfileInput): Promise<ModelProfile> {
  return request<ModelProfile>(`/api/models/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

export function deleteModel(id: string): Promise<void> {
  return requestVoid(`/api/models/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function testModel(id: string): Promise<TestResult> {
  return request<TestResult>(`/api/models/${encodeURIComponent(id)}/test`, {
    method: 'POST',
  }).then(normalizeProbeResult)
}

export function testModelConfig(body: ModelProbeInput): Promise<TestResult> {
  return request<TestResult>('/api/models/test-config', {
    method: 'POST',
    body: JSON.stringify(body),
  }).then(normalizeProbeResult)
}

export function discoverModels(body: ModelProbeInput): Promise<ModelDiscoveryResult> {
  return request<ModelDiscoveryResult>('/api/models/discover', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function listAgents(): Promise<AgentCard[]> {
  return request<AgentCard[]>('/api/agents')
}

export function createAgent(body: AgentCardInput): Promise<AgentCard> {
  return request<AgentCard>('/api/agents', { method: 'POST', body: JSON.stringify(body) })
}

export function updateAgent(id: string, body: AgentCardInput): Promise<AgentCard> {
  return request<AgentCard>(`/api/agents/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

export function deleteAgent(id: string): Promise<void> {
  return requestVoid(`/api/agents/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function listSearchProfiles(): Promise<SearchProfile[]> {
  return request<SearchProfile[]>('/api/search-profiles')
}

export function saveSearchProfile(body: SearchProfileInput, id?: string): Promise<SearchProfile> {
  return request<SearchProfile>(
    id ? `/api/search-profiles/${encodeURIComponent(id)}` : '/api/search-profiles',
    {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(body),
    },
  )
}

export function deleteSearchProfile(id: string): Promise<void> {
  return requestVoid(`/api/search-profiles/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function testSearchProfile(id: string): Promise<TestResult> {
  return request<TestResult>(`/api/search-profiles/${encodeURIComponent(id)}/test`, {
    method: 'POST',
  }).then(normalizeProbeResult)
}

export function previewRolePrompt(
  behavior: Behavior,
  system_prompt: string,
  prompt_mode: 'append' | 'replace',
): Promise<PromptPreview> {
  return request<PromptPreview>('/api/agents/prompt-preview', {
    method: 'POST',
    body: JSON.stringify({ behavior, system_prompt, prompt_mode }),
  })
}

export function listSearchKeys(): Promise<SearchKey[]> {
  return request<SearchKey[]>('/api/search-keys')
}

export function createSearchKey(body: SearchKeyInput): Promise<SearchKey> {
  return request<SearchKey>('/api/search-keys', { method: 'POST', body: JSON.stringify(body) })
}

export function updateSearchKey(id: string, body: SearchKeyInput): Promise<SearchKey> {
  return request<SearchKey>(`/api/search-keys/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

export function deleteSearchKey(id: string): Promise<void> {
  return requestVoid(`/api/search-keys/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function testSearchKey(id: string): Promise<TestResult> {
  return request<TestResult>(`/api/search-keys/${encodeURIComponent(id)}/test`, {
    method: 'POST',
  }).then(normalizeProbeResult)
}

// ---- 科研工作台 ------------------------------------------------------------

export function listTemplates(signal?: AbortSignal): Promise<TaskTemplate[]> {
  return request<TaskTemplate[]>('/api/templates', { signal })
}

export function previewContract(
  template: string,
  query: string,
  signal?: AbortSignal,
  strategy?: string | null,
  paperText?: string,
): Promise<TaskContract> {
  return request<TaskContract>('/api/templates/contract', {
    method: 'POST',
      body: JSON.stringify({ template, query, strategy: strategy ?? null, ...(paperText ? { paper_text: paperText } : {}) }),
    signal,
  })
}

export function getDeliverables(
  id: string,
  signal?: AbortSignal,
  retryToken?: string,
  version?: string,
  publishedOnly = false,
): Promise<DeliverableRegistry> {
  const params = new URLSearchParams()
  if (version) params.set('version', version)
  if (publishedOnly) params.set('published_only', 'true')
  return request<DeliverableRegistry>(
    `/api/runs/${encodeURIComponent(id)}/deliverables${params.size ? `?${params}` : ''}`,
    {
      signal,
      ...(retryToken ? { headers: { 'X-Render-Retry': retryToken } } : {}),
    },
  )
}

export interface RenderOperationRequest {
  kind: 'bundle' | 'retry' | 'export'
  request_id: string
  version?: string
  format?: string
  include_hsi_tables?: boolean
  table_id?: string
  profile?: ReportExportProfile
  template?: LatexTemplateName
}

export interface RenderOperationReceipt {
  id: string
  operation_id: string
  run_id: string
  kind: RenderOperationRequest['kind']
  request_id: string
  status: string
  input_version?: string
  content_version?: string
  status_url: string
  result_url?: string | null
  error?: string | { kind?: string; message?: string } | null
}

export function createRenderOperation(
  runId: string,
  body: RenderOperationRequest,
  signal?: AbortSignal,
) {
  return request<RenderOperationReceipt>(
    `/api/runs/${encodeURIComponent(runId)}/render-operations`,
    {
      method: 'POST',
      body: JSON.stringify({
        ...body,
        ...(body.format === 'paper_pdf' ? { format: 'paper-pdf' } : {}),
      }),
      signal,
    },
  )
}

export function getRenderOperation(
  runId: string,
  operationId: string,
  signal?: AbortSignal,
  requestId?: string,
) {
  return request<RenderOperationReceipt>(
    `/api/runs/${encodeURIComponent(runId)}/render-operations/${encodeURIComponent(operationId)}${requestId ? `?request_id=${encodeURIComponent(requestId)}` : ''}`,
    { signal },
  )
}

export function downloadRenderResult(
  runId: string,
  receipt: RenderOperationReceipt,
  signal?: AbortSignal,
): Promise<RunDocumentDownload> {
  const key = getApiKey()
  return withResponse(
    `/api/runs/${encodeURIComponent(runId)}/render-operations/${encodeURIComponent(receipt.operation_id || receipt.id)}/result`,
    {
      headers: {
        Accept: 'application/octet-stream',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      signal,
    },
    async (res) => {
      if (!res.ok) {
        if (res.status === 401) signalUnauthorized(key)
        throw new ApiError(res.status, '无法下载已提交的渲染结果，请重新连接。')
      }
      if (
        !receipt.content_version ||
        res.headers.get('X-Content-Version') !== receipt.content_version
      ) {
        throw new Error('下载结果与提交的内容版本不一致。')
      }
      const bytes = await res.arrayBuffer()
      const blob = new Blob([bytes], {
        type: res.headers.get('Content-Type') ?? 'application/octet-stream',
      })
      const hash = await sha256Hex(bytes)
      if (res.headers.get('X-Content-SHA256') !== hash) throw new Error('下载文件完整性核验失败。')
      return {
        blob,
        filename: downloadFilename(res.headers.get('Content-Disposition'), `research-${runId}`),
      }
    },
  )
}

export function reviseRunContent(
  runId: string,
  sourceVersion: string,
  mode: 'rewrite' | 'research' | DerivedTemplate = 'rewrite',
  signal?: AbortSignal,
): Promise<CreateRunResponse> {
  const key = `${runId}/${sourceVersion}/${mode}`
  const storageKey = `dr_pending_run_revision:${runId}${mode === 'rewrite' ? '' : `:${mode}`}`
  let requestId = revisionRequests.get(key)
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')
    if (
      saved?.version === sourceVersion &&
      typeof saved?.id === 'string' &&
      /^[A-Za-z0-9_-]{8,64}$/.test(saved.id)
    ) {
      requestId = saved.id
    }
  } catch {
    /* A tab can still retry using its in-memory identity. */
  }
  requestId ??= randomId()
  revisionRequests.set(key, requestId)
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({ version: sourceVersion, id: requestId }))
  } catch {
    /* Storage is optional. */
  }
  return request<CreateRunResponse>(
    `/api/runs/${encodeURIComponent(runId)}/revise`,
    {
      method: 'POST',
      body: JSON.stringify(
        mode === 'rewrite'
          ? { source_version: sourceVersion, request_id: requestId }
          : { source_version: sourceVersion, request_id: requestId, mode },
      ),
      signal,
    },
    120_000,
  )
}

export function getRunTemplate(id: string, signal?: AbortSignal): Promise<RunTemplateInfo> {
  return request<RunTemplateInfo>(`/api/runs/${encodeURIComponent(id)}/template`, { signal })
}

/** 取一份交付物的字节（带鉴权头，不把密钥放进 URL）。 */
export async function fetchDeliverable(
  id: string,
  name: string,
  signal?: AbortSignal,
  version?: string,
): Promise<RunDocumentDownload> {
  const key = getApiKey()
  const path = name.split('/').map(encodeURIComponent).join('/')
  return withResponse(
    `/api/runs/${encodeURIComponent(id)}/deliverables/${path}${version ? `?version=${encodeURIComponent(version)}` : ''}`,
    {
      headers: {
        Accept: 'application/octet-stream',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      signal,
    },
    async (res) => {
      if (!res.ok) {
        if (res.status === 401) signalUnauthorized(key)
        let body: unknown
        try {
          body = (await res.json()) as unknown
        } catch {
          // Error responses are allowed to be non-JSON.
        }
        throw apiErrorFrom(
          res.status,
          body,
          '',
          res.headers.get('Retry-After'),
          undefined,
          res.headers.get('X-Request-ID'),
        )
      }
      return {
        blob: await res.blob(),
        filename: downloadFilename(
          res.headers.get('Content-Disposition'),
          name.split('/').pop() ?? name,
        ),
      }
    },
    120_000,
  )
}

// ---- 学术问答 --------------------------------------------------------------

/** 不传 runId 时只列普通问答；传入时只列绑定到该精读任务的会话。 */
export function listConversations(
  signal?: AbortSignal, runId?: string, page?: { limit: number; before?: string },
): Promise<QaConversation[]> {
  const params = new URLSearchParams()
  if (runId) params.set('run_id', runId)
  if (page) params.set('limit', String(page.limit))
  if (page?.before) params.set('before', page.before)
  const query = params.size ? `?${params.toString()}` : ''
  return request<QaConversation[]>(`/api/qa/conversations${query}`, { signal })
}

export function createConversation(title = '', runId?: string): Promise<QaConversation> {
  return request<QaConversation>('/api/qa/conversations', {
    method: 'POST',
    body: JSON.stringify(runId ? { title, run_id: runId } : { title }),
  })
}

export function getConversation(id: string, signal?: AbortSignal): Promise<QaConversation> {
  return request<QaConversation>(`/api/qa/conversations/${encodeURIComponent(id)}`, { signal })
}

export function getQaRequest(
  id: string,
  requestId: string,
  signal?: AbortSignal,
): Promise<QaMessage> {
  return request<QaMessage>(
    `/api/qa/conversations/${encodeURIComponent(id)}/requests/${encodeURIComponent(requestId)}`,
    { signal },
  )
}

export function cancelQaRequest(id: string, requestId: string): Promise<QaMessage> {
  return request<QaMessage>(
    `/api/qa/conversations/${encodeURIComponent(id)}/requests/${encodeURIComponent(requestId)}/cancel`,
    { method: 'POST' },
  )
}

export function deleteConversation(id: string): Promise<void> {
  return requestVoid(`/api/qa/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/** 每轮显式选择额外参考来源；精读会话始终保留本论文。 */
export function askQuestion(
  id: string,
  query: string,
  signal?: AbortSignal,
  scope?: {
    sources: QaSourceOption[]
    answerMode?: 'direct' | 'verified'
    projectId?: string
    requestId?: string
    revisionMessageId?: string
    resumeMessageId?: string
    readerContext?: ReaderQuestionContext
  },
  onDelta?: (delta: string) => void,
  onActivity?: (activity: QaActivity) => void,
): Promise<QaMessage> {
  const body = scope
    ? {
        query,
        sources: scope.sources,
        answer_mode: scope.revisionMessageId || scope.resumeMessageId ? 'verified' : scope.answerMode ?? 'direct',
        ...(scope.projectId ? { project_id: scope.projectId } : {}),
        ...(scope.requestId ? { request_id: scope.requestId } : {}),
        ...(scope.revisionMessageId ? { revision_message_id: scope.revisionMessageId } : {}),
        ...(scope.resumeMessageId ? { resume_message_id: scope.resumeMessageId } : {}),
        ...(scope.readerContext ? { reader_context: scope.readerContext } : {}),
      }
    : { query }
  return askQuestionStream(id, body, signal, onDelta, onActivity)
}

async function askQuestionStream(
  id: string,
  body: {
    query: string
    sources?: QaSourceOption[]
    project_id?: string
    request_id?: string
    revision_message_id?: string
    resume_message_id?: string
    reader_context?: ReaderQuestionContext
  },
  signal?: AbortSignal,
  onDelta?: (delta: string) => void,
  onActivity?: (activity: QaActivity) => void,
): Promise<QaMessage> {
  const key = getApiKey()
  const controller = new AbortController()
  const cancel = () => controller.abort(signal?.reason)
  let timedOut = false
  let deltaTimer: ReturnType<typeof setTimeout> | undefined
  let deltaParts: string[] = []
  let deltaSize = 0
  const flushDeltas = () => {
    if (deltaTimer !== undefined) clearTimeout(deltaTimer)
    deltaTimer = undefined
    const text = deltaParts.join('')
    deltaParts = []
    deltaSize = 0
    if (text && !signal?.aborted) onDelta?.(text)
  }
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const refreshIdleTimer = () => {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, 45_000)
  }
  if (signal?.aborted) cancel()
  signal?.addEventListener('abort', cancel, { once: true })
  // Include connection setup and response headers in the idle deadline.
  refreshIdleTimer()
  try {
    const response = await fetch(
      body.revision_message_id && !body.resume_message_id
        ? `/api/qa/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(body.revision_message_id)}/revise/stream`
        : `/api/qa/conversations/${encodeURIComponent(id)}/messages/stream`,
      {
        method: 'POST',
        headers: {
          Accept: 'text/event-stream',
          'Content-Type': 'application/json',
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify(
          body.revision_message_id && !body.resume_message_id
            ? { request_id: body.request_id }
            : body,
        ),
        signal: controller.signal,
      },
    )
    if (!response.ok) {
      if (response.status === 401) signalUnauthorized(key)
      let body: unknown
      try {
        body = (await response.json()) as unknown
      } catch {
        // Non-JSON error bodies fall back to Chinese HTTP recovery messages.
      }
      throw apiErrorFrom(
        response.status,
        body,
        '',
        response.headers.get('Retry-After'),
        undefined,
        response.headers.get('X-Request-ID'),
      )
    }
    if (!response.body) throw new ApiError(0, '问答流没有响应内容')

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let rejectAbort: (() => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(new DOMException('Aborted', 'AbortError'))
      if (controller.signal.aborted) rejectAbort()
      else controller.signal.addEventListener('abort', rejectAbort, { once: true })
    })
    const parseJson = (raw: string): unknown => {
      try {
        return JSON.parse(raw) as unknown
      } catch {
        throw new QaStreamInterruptedError()
      }
    }
    const dispatchBlock = (block: string): QaMessage | null => {
      const event = block
        .split(/\r?\n/)
        .find((line) => line.startsWith('event:'))
        ?.slice(6)
        .trim()
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n')
      if (event === 'delta' && data) {
        const payload = parseJson(data) as { delta?: unknown }
        if (typeof payload.delta === 'string') {
          deltaParts.push(payload.delta)
          deltaSize += payload.delta.length
          if (deltaSize >= 2048) flushDeltas()
          else deltaTimer ??= setTimeout(flushDeltas, 60)
        }
      }
      if (event === 'complete' && data) {
        flushDeltas()
        return parseJson(data) as QaMessage
      }
      if (
        event &&
        ['reasoning', 'usage', 'status', 'cache', 'reset', 'model_call'].includes(event) &&
        data
      ) {
        const payload = parseJson(data) as Record<string, unknown>
        if (payload && typeof payload === 'object') {
          if (event === 'reset') flushDeltas()
          onActivity?.({ ...payload, type: event as QaActivity['type'] })
        }
      }
      if (event === 'error' && data) {
        const payload = parseJson(data) as { status?: number; detail?: unknown }
        const failure = apiErrorFrom(payload.status ?? 502, payload, '问答失败', null)
        failure.qaTerminal = true
        throw failure
      }
      return null
    }
    const dispatchBlocks = (flushTrailing = false): QaMessage | null => {
      let boundary = buffer.match(/\r?\n\r?\n/)
      while (boundary?.index != null) {
        const block = buffer.slice(0, boundary.index)
        buffer = buffer.slice(boundary.index + boundary[0].length)
        const completed = dispatchBlock(block)
        if (completed) return completed
        boundary = buffer.match(/\r?\n\r?\n/)
      }
      if (flushTrailing && buffer.trim()) {
        const trailing = buffer
        buffer = ''
        return dispatchBlock(trailing)
      }
      return null
    }
    refreshIdleTimer()
    try {
      while (true) {
        const { done, value } = await Promise.race([reader.read(), aborted])
        if (done) break
        refreshIdleTimer()
        buffer += decoder.decode(value, { stream: true })
        if (buffer.length > 16_000_000) throw new ApiError(0, '问答响应过大，请重新连接')
        const completed = dispatchBlocks(false)
        if (completed) return completed
      }
      buffer += decoder.decode()
      const completed = dispatchBlocks(true)
      if (completed) return completed
    } finally {
      if (rejectAbort) controller.signal.removeEventListener('abort', rejectAbort)
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    throw new QaStreamInterruptedError()
  } catch (error) {
    if (timedOut) throw new RequestTimeoutError()
    if (error instanceof TypeError && !signal?.aborted) throw new QaStreamInterruptedError()
    throw error
  } finally {
    flushDeltas()
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    signal?.removeEventListener('abort', cancel)
  }
}

export function getReader(runId: string, signal?: AbortSignal): Promise<RunReader> {
  return request<RunReader>(`/api/runs/${encodeURIComponent(runId)}/reader`, { signal })
}

/** No synthetic run for a standalone upload; the server checks the uploader's identity. */
function readerDocumentPath(runId: string | null, documentId: string) {
  const doc = encodeURIComponent(documentId)
  return runId === null ? `/api/reader/uploads/${doc}` : `/api/runs/${encodeURIComponent(runId)}/reader/${doc}`
}

/** User-triggered contextual translation for selected PDF text; no automatic provider call. */
export function explainReaderTerm(
  body: ReaderTermRequest,
  signal?: AbortSignal,
): Promise<ReaderTermExplanation> {
  return request('/api/reader/lookup', { method: 'POST', body: JSON.stringify(body), signal }, 60_000)
}

/** Explicit visual-fidelity page layout translation bound to the exact PDF digest. */
export function translateReaderPage(
  runId: string | null,
  documentId: string,
  body: ReaderPageTranslateRequest,
  signal?: AbortSignal,
): Promise<ReaderPageTranslation> {
  return request<ReaderPageTranslation>(
    `${readerDocumentPath(runId, documentId)}/translation`,
    { method: 'POST', body: JSON.stringify(body), signal },
    200_000,
  )
}

/** 没有原版 PDF 的文档：取回任务里冻结的正文片段（只读，不联网）。 */
export function getReaderPassages(
  runId: string,
  documentId: string,
  signal?: AbortSignal,
): Promise<ReaderPassages> {
  return request<ReaderPassages>(
    `/api/runs/${encodeURIComponent(runId)}/reader/${encodeURIComponent(documentId)}/passages`,
    { signal },
  )
}

/** 取回原版 PDF 的字节；由前端的 PDF.js 渲染，不交给浏览器内置阅读器。 */
export async function fetchReaderPdf(
  runId: string | null,
  documentId: string,
  signal?: AbortSignal,
  onProgress?: (loaded: number, total: number | null) => void,
): Promise<ArrayBuffer> {
  const key = getApiKey()
  const cacheKey = JSON.stringify([key, runId, documentId])
  const epoch = readerPdfCacheGeneration()
  signal?.throwIfAborted()
  const cached = runId === null ? null : cachedReaderPdf(cacheKey) ?? (await persistentReaderPdf(cacheKey, epoch))
  signal?.throwIfAborted()
  if (epoch !== readerPdfCacheGeneration() || key !== getApiKey()) {
    throw new DOMException('登录状态已改变', 'AbortError')
  }
  if (cached) {
    signal?.throwIfAborted()
    return cached
  }
  const bytes = await withResponse(
    `${readerDocumentPath(runId, documentId)}/pdf`,
    { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal },
    async (res) => {
      if (!res.ok) {
        if (res.status === 401) signalUnauthorized(key)
        let body: unknown
        try {
          body = (await res.json()) as unknown
        } catch {
          // Non-JSON error bodies fall back to Chinese HTTP recovery messages.
        }
        const error = apiErrorFrom(
          res.status,
          body,
          '',
          res.headers.get('Retry-After'),
          undefined,
          res.headers.get('X-Request-ID'),
        )
        if (res.status === 404) error.message = '原版 PDF 暂不可用'
        throw error
      }
      if (!res.body || !onProgress) return res.arrayBuffer()
      const length = Number(res.headers.get('Content-Length'))
      const total = Number.isFinite(length) && length > 0 ? length : null
      const reader = res.body.getReader()
      const chunks: Uint8Array[] = []
      let loaded = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          chunks.push(value)
          loaded += value.byteLength
          onProgress(loaded, total)
        }
      } finally {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
      const result = new Uint8Array(loaded)
      let offset = 0
      for (const chunk of chunks) {
        result.set(chunk, offset)
        offset += chunk.byteLength
      }
      return result.buffer
    },
    120_000,
  )
  signal?.throwIfAborted()
  if (epoch !== readerPdfCacheGeneration() || key !== getApiKey()) {
    throw new DOMException('登录状态已改变', 'AbortError')
  }
  if (runId !== null) {
    cacheReaderPdf(cacheKey, bytes)
    await persistReaderPdf(cacheKey, bytes, epoch)
  }
  signal?.throwIfAborted()
  if (epoch !== readerPdfCacheGeneration()) throw new DOMException('登录状态已改变', 'AbortError')
  return bytes
}

export function getNarrative(id: string, signal?: AbortSignal): Promise<RunNarrative> {
  return request<RunNarrative>(`/api/runs/${encodeURIComponent(id)}/narrative`, { signal })
}

export function getWorkspace(id: string, signal?: AbortSignal): Promise<RunWorkspace> {
  return request<RunWorkspace>(`/api/runs/${encodeURIComponent(id)}/workspace`, { signal })
}

/** 读取工作区中一个已登记的产物（文本），返回内容与是否被截断。 */
export async function readWorkspaceFile(
  id: string,
  path: string,
  signal?: AbortSignal,
): Promise<{ text: string; truncated: boolean }> {
  const key = getApiKey()
  const query = new URLSearchParams({ path })
  return withResponse(
    `/api/runs/${encodeURIComponent(id)}/workspace/file?${query.toString()}`,
    { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal },
    async (res) => {
      if (!res.ok) {
        if (res.status === 401) signalUnauthorized(key)
        let body: unknown
        try {
          body = (await res.json()) as unknown
        } catch {
          // Non-JSON error bodies fall back to Chinese HTTP recovery messages.
        }
        throw apiErrorFrom(
          res.status,
          body,
          '',
          res.headers.get('Retry-After'),
          undefined,
          res.headers.get('X-Request-ID'),
        )
      }
      return { text: await res.text(), truncated: res.headers.get('X-Truncated') === '1' }
    },
  )
}

export function listTiers(signal?: AbortSignal): Promise<TierSpec[]> {
  return request<TierSpec[]>('/api/tiers', { signal })
}

export function getUsage(signal?: AbortSignal): Promise<UsageQuota> {
  return request<UsageQuota>('/api/usage', { signal })
}

export function getQualitySchema(signal?: AbortSignal): Promise<QualityField[]> {
  return request<QualityField[]>('/api/config/quality-schema', { signal })
}

/** 解析待分析的表格文件（CSV / TSV / XLSX）：返回每张工作表的 CSV 与概况，不落盘。 */
export function parseDatasetFile(
  body: { filename: string; data_base64: string },
  signal?: AbortSignal,
): Promise<DatasetParseResult> {
  return request<DatasetParseResult>('/api/datasets', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
}

export function mergeDatasetTables(
  body: DatasetMergeRequest,
  signal?: AbortSignal,
): Promise<DatasetMergeResult> {
  return request<DatasetMergeResult>('/api/datasets/merge', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
}

/** 上传文件原始字节；保留旧 Base64 调用方兼容入口。PDF 原文件供精读页显示。 */
export function uploadAttachment(
  body: File | { filename: string; mime_type: string; data_base64: string },
  signal?: AbortSignal,
): Promise<AttachmentUploadResult> {
  if (body instanceof File) {
    return request<AttachmentUploadResult>(
      `/api/attachments/file?filename=${encodeURIComponent(body.name)}`,
      {
        method: 'POST',
        body,
        headers: { 'Content-Type': body.type || 'application/octet-stream' },
        signal,
      },
      120_000,
    )
  }
  return request<AttachmentUploadResult>(
    '/api/attachments',
    { method: 'POST', body: JSON.stringify(body), signal },
    120_000,
  )
}
