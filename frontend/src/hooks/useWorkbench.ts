import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { DeliverableRegistry } from '../types'
import {
  ApiError,
  getDeliverables,
  getNarrative,
  getRunTemplate,
  getWorkspace,
  getUsage,
  getQualitySchema,
  listTiers,
  listTemplates,
  previewContract,
} from '../api/client'

export function useTemplates() {
  return useQuery({
    queryKey: ['templates'],
    queryFn: ({ signal }) => listTemplates(signal),
    staleTime: 5 * 60_000,
  })
}

/** 轻量文本指纹：避免将 20 万字 paperText 直接序列化进 TanStack Query key 缓存。 */
function textFingerprint(text: string): string {
  if (!text) return ''
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b)
  }
  return `${text.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`
}

/** 任务契约预览：输入停顿 400ms 后再请求，避免每敲一个字都打一次接口。 */
export function useContractPreview(
  template: string,
  query: string,
  enabled: boolean,
  strategy?: string | null,
  paperText = '',
) {
  const trimmed = query.trim()
  const paperKey = textFingerprint(paperText)
  return useQuery({
    queryKey: ['contract-preview', template, trimmed, strategy ?? null, paperKey],
    queryFn: async ({ signal }) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 400)
        signal.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(signal.reason)
        })
      })
      return previewContract(template, trimmed, signal, strategy, paperText || undefined)
    },
    enabled: enabled && Boolean(template) && Boolean(trimmed || paperText),
    gcTime: paperText ? 0 : undefined,
    staleTime: 60_000,
    retry: false,
  })
}

export function useDeliverables(
  runId: string | undefined,
  finished: boolean,
  completionVersion?: string,
) {
  const client = useQueryClient()
  const version = completionVersion && /^[a-f0-9]{64}$/.test(completionVersion)
    ? completionVersion
    : undefined
  const queryKey = ['deliverables', runId, version]
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      if (!runId) throw new Error('缺少任务标识')
      try {
        return { current: await getDeliverables(runId, signal, undefined, undefined, true) }
      } catch (cause) {
        if (!version || !(cause instanceof ApiError) || cause.status !== 404 ||
          cause.code !== 'delivery_unpublished') throw cause
      }
      signal.throwIfAborted()
      const historical = await getDeliverables(runId, signal, undefined, version, true)
      if (historical.run_id !== runId || historical.content_version !== version) {
        throw new Error('历史交付清单与任务或版本不匹配，已停止加载。')
      }
      return { historical }
    },
    enabled: Boolean(runId) && finished,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: false,
  })
  return {
    ...query,
    // Only the delivery panel can consume a historical registry. A failed
    // refetch must not leave cached offers or downloads active.
    data: query.isError ? undefined : query.data?.current,
    historical: query.isError ? undefined : query.data?.historical,
    setRegistry: (registry: DeliverableRegistry) => {
      client.setQueryData(queryKey, { current: registry })
      void client.invalidateQueries({ queryKey: ['run-document', runId] })
      void client.invalidateQueries({ queryKey: ['workspace', runId] })
      void client.invalidateQueries({ queryKey: ['narrative', runId] })
      void client.invalidateQueries({ queryKey: ['run', runId] })
      void client.invalidateQueries({ queryKey: ['runs'] })
    },
  }
}

export function useRunTemplate(runId: string | undefined) {
  return useQuery({
    queryKey: ['run-template', runId],
    queryFn: ({ signal }) => getRunTemplate(runId as string, signal),
    enabled: Boolean(runId),
    staleTime: 30_000,
    retry: false,
  })
}

/** 人话进度：运行中每 5 秒刷新一次，终态后停止轮询。 */
export function useNarrative(runId: string | undefined, live: boolean) {
  return useQuery({
    // Keep an in-flight live response from replacing or deduplicating the
    // final request when persistence has already reached a terminal state.
    queryKey: ['narrative', runId, live ? 'live' : 'terminal'],
    queryFn: ({ signal }) => getNarrative(runId as string, signal),
    enabled: Boolean(runId),
    refetchInterval: live ? 5000 : false,
    // 运行中靠轮询自然恢复；终态不再轮询，偶发失败自动再试一次，其余交给界面上的「重试」。
    retry: live ? false : 1,
  })
}

/** 步骤与产物文件树：运行中每 6 秒刷新，终态后停止。 */
export function useWorkspace(runId: string | undefined, live: boolean) {
  return useQuery({
    queryKey: ['workspace', runId],
    queryFn: ({ signal }) => getWorkspace(runId as string, signal),
    enabled: Boolean(runId),
    refetchInterval: live ? 6000 : false,
    // 同上：终态失败自动再试一次，界面另给「重试」。
    retry: live ? false : 1,
  })
}

export function useTiers() {
  return useQuery({
    queryKey: ['tiers'],
    queryFn: ({ signal }) => listTiers(signal),
    staleTime: 10 * 60_000,
  })
}

export function useUsage() {
  return useQuery({
    queryKey: ['usage'],
    queryFn: ({ signal }) => getUsage(signal),
    staleTime: 30_000,
    retry: false,
  })
}

export function useQualitySchema() {
  return useQuery({
    queryKey: ['quality-schema'],
    queryFn: ({ signal }) => getQualitySchema(signal),
    staleTime: 30 * 60_000,
  })
}
