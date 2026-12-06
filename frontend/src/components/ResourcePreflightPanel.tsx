import { useContext, useEffect, useState } from 'react'
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { checkResourcePreflight } from '../api/client'
import { stepLabel } from '../lib/workbench'
import type { ResourcePreflight } from '../types'
import { AppIcon } from './AppIcon'

export default function ResourcePreflightPanel({
  workflow,
  canManageResources = true,
}: {
  workflow: string
  canManageResources?: boolean
}) {
  const targetWorkflow = workflow || 'deep'
  const [checked, setChecked] = useState(false)
  const contextQueryClient = useContext(QueryClientContext)
  const [fallbackQueryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  )
  const queryClient = contextQueryClient ?? fallbackQueryClient

  const query = useQuery<ResourcePreflight>(
    {
      queryKey: ['resource-preflight', targetWorkflow],
      queryFn: ({ signal }) => checkResourcePreflight(targetWorkflow, signal),
      enabled: checked,
      staleTime: 30_000,
      retry: false,
    },
    queryClient,
  )

  useEffect(() => {
    setChecked(false)
  }, [targetWorkflow])

  useEffect(() => {
    const invalidate = () => {
      void queryClient.invalidateQueries({ queryKey: ['resource-preflight'] })
    }
    window.addEventListener('dr:config-changed', invalidate)
    return () => window.removeEventListener('dr:config-changed', invalidate)
  }, [queryClient])

  function check() {
    if (!checked) {
      setChecked(true)
    } else {
      void query.refetch()
    }
  }

  const pending = checked && query.isFetching
  const error =
    checked && query.isError
      ? query.error instanceof Error
        ? query.error.message
        : '无法检查配置'
      : ''
  const result = checked ? (query.data ?? null) : null
  return (
    <section className="preflight" aria-label="运行前配置检查">
      <button
        type="button"
        className="btn btn-secondary btn-sm preflight-button"
        onClick={check}
        disabled={pending}
      >
        <AppIcon
          name={pending ? 'loader' : 'shield'}
          size={14}
          className={pending ? 'spin' : ''}
          aria-hidden="true"
        />
        {pending ? '正在检查配置…' : '检查角色与检索配置'}
      </button>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className={'preflight-result' + (result.ok ? ' is-ok' : ' is-bad')}>
          <p className="preflight-verdict" role="status">
            <AppIcon name={result.ok ? 'check-circle' : 'alert'} size={14} aria-hidden="true" />
            {result.ok ? '配置检查通过' : '配置需要修正'}
          </p>
          {result.errors.map((message) => (
            <p key={message} className="error-text">
              {message}
            </p>
          ))}
          <ul className="preflight-roles">
            {result.roles.map((role) => (
              <li key={role.role}>
                <strong>{stepLabel(role.role, role.role)}</strong>
                <span className="hint">
                  {role.model_profile} / {role.model}
                </span>
                {role.search_profiles.length > 0 && (
                  <p className="hint">
                    {role.inherits_search ? '继承默认检索：' : '专属检索：'}
                    {role.search_profiles
                      .map(
                        (p) =>
                          `${p.name}（${p.ready ? '已配置' : '不可用'}，${p.key_count} 个启用 Key）`,
                      )
                      .join('、')}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {result.warnings.map((message) => (
            <p className="hint" key={message}>
              {message}
            </p>
          ))}
          <p className="hint">结果仅代表本次检查；开始研究时会再次校验配置。</p>
          {canManageResources ? (
            <Link className="inline-link" to="/agents?tab=keys">
              管理检索资源
            </Link>
          ) : (
            <p className="hint">如需调整模型或检索凭据，请联系工作区管理员。</p>
          )}
        </div>
      )}
    </section>
  )
}
