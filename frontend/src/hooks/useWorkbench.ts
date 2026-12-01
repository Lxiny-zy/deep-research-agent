import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import type { DeliverableRegistry } from '../types'
import {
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

/** 任务契约预览：输入停顿 400ms 后再请求，避免每敲一个字都打一次接口。 */
export function useContractPreview(
  template: string,
  query: string,
  enabled: boolean,
  strategy?: string | null,
  paperText = '',
) {
  const trimmed = query.trim()
  return useQuery({
    queryKey: ['contract-preview', template, trimmed, strategy ?? null, paperText],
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
    // The query key contains the source. Do not keep an inactive copy of every edited draft.
    gcTime: paperText ? 0 : undefined,
    staleTime: 60_000,
    retry: false,
  })
}

export function useDeliverables(runId: string | undefined, finished: boolean) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['deliverables', runId],
    queryFn: ({ signal }) => getDeliverables(runId as string, signal, undefined, undefined, true),
    enabled: Boolean(runId) && finished,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: false,
  })
  return {
    ...query,
    setRegistry: (registry: DeliverableRegistry) => {
      client.setQueryData(['deliverables', runId], registry)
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
  const query = useQuery({
    // Keep an in-flight live response from replacing or deduplicating the
    // final request when persistence has already reached a terminal state.
    queryKey: ['narrative', runId, live ? 'live' : 'terminal'],
    queryFn: ({ signal }) => getNarrative(runId as string, signal),
    enabled: Boolean(runId),
    refetchInterval: live ? 5000 : false,
    // 运行中靠轮询自然恢复；终态不再轮询，偶发失败自动再试一次，其余交给界面上的「重试」。
    retry: live ? false : 1,
  })
  const refetch = query.refetch
  useEffect(() => {
    // A terminal transition stops polling, but must first replace any cached
    // active phase with the durable final narrative.
    if (runId && !live) void refetch()
  }, [live, refetch, runId])
  return query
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
