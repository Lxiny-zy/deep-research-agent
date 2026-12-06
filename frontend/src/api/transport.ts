/** A deadline covers both response headers and body consumption. SSE uses its own idle timer. */
export class RequestTimeoutError extends Error {
  constructor() {
    super('请求响应超时，请检查网络连接或稍后重试。')
    this.name = 'RequestTimeoutError'
  }
}

export class QaStreamInterruptedError extends Error {
  constructor() {
    super('回答连接中断，正在尝试找回已保存的结果。')
    this.name = 'QaStreamInterruptedError'
  }
}

const PROBE_URL_RE =
  /\/api\/(?:models\/(?:test-config|discover|[^/]+\/test)|search-(?:profiles|keys)\/[^/]+\/test)(?:$|\?)/

export function isBareNetworkError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const message = error instanceof Error ? error.message : ''
  if (/dynamically imported module/i.test(message)) return false
  if (error instanceof TypeError) return true
  return /^(?:Failed to fetch|Load failed|NetworkError\b|fetch failed|connection lost)/i.test(
    message.trim(),
  )
}

export function toNetworkRecoveryError(url: string, cause: unknown): Error {
  const error = new Error(
    PROBE_URL_RE.test(url)
      ? '无法连接后端服务完成模型或检索连通性探测，请确认服务已启动并检查网络或代理设置后重试。'
      : '无法连接后端服务，请检查网络连接或确认服务已启动后重试。',
    { cause },
  )
  error.name = 'NetworkRecoveryError'
  return error
}

export async function withResponse<T>(
  url: string,
  init: RequestInit | undefined,
  consume: (response: Response) => Promise<T>,
  timeoutMs = 30_000,
): Promise<T> {
  const controller = new AbortController()
  const cancel = () => controller.abort(init?.signal?.reason)
  let timedOut = false
  let rejectAbort: () => void = () => {}
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = () => reject(controller.signal.reason)
    controller.signal.addEventListener('abort', rejectAbort, { once: true })
  })
  if (init?.signal?.aborted) cancel()
  init?.signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    return await Promise.race([
      (async () => {
        controller.signal.throwIfAborted()
        return consume(await fetch(url, { ...init, signal: controller.signal }))
      })(),
      aborted,
    ])
  } catch (error) {
    if (timedOut) throw new RequestTimeoutError()
    if (!init?.signal?.aborted && !controller.signal.aborted && isBareNetworkError(error)) {
      throw toNetworkRecoveryError(url, error)
    }
    throw error
  } finally {
    clearTimeout(timer)
    init?.signal?.removeEventListener('abort', cancel)
    controller.signal.removeEventListener('abort', rejectAbort)
  }
}

export function verifyAccessKey(key: string | null, signal?: AbortSignal): Promise<void> {
  return withResponse(
    '/api/config',
    {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      signal,
    },
    async (response) => {
      if (!response.ok) {
        const retryHeader = Number(response.headers.get('Retry-After'))
        const retrySec =
          Number.isFinite(retryHeader) && retryHeader > 0 ? Math.ceil(retryHeader) : undefined
        const message =
          response.status === 401
            ? '访问密钥无效或已失效（HTTP 401），请核对后重新输入。'
            : response.status === 429
              ? retrySec
                ? `访问请求过于频繁（HTTP 429），请等待约 ${retrySec} 秒后重试。`
                : '访问请求过于频繁（HTTP 429），请稍候片刻后重试。'
              : [502, 503, 504].includes(response.status)
                ? `无法加载服务配置（HTTP ${response.status}），后端服务暂时繁忙或正在启动，请稍后重试。`
                : `无法加载服务配置（HTTP ${response.status}），请检查服务状态后重试。`
        const error = new Error(message)
        Object.assign(error, { status: response.status, retryAfterSeconds: retrySec })
        throw error
      }
      await response.text()
    },
  )
}
