import { isRouteErrorResponse, Link, useRouteError } from 'react-router-dom'
import { AppIcon } from '../components/AppIcon'
import OpticalMark from '../components/OpticalMark'

export function NotFoundPage() {
  return (
    <section className="route-state atelier-sheet has-crop-marks" role="status">
      <span className="route-state-emblem" aria-hidden="true">
        <OpticalMark size={36} variant="glyph" />
      </span>
      <span className="route-state-code" aria-hidden="true">
        404
      </span>
      <span className="route-state-rubric" aria-hidden="true">
        § 路由越界 · 未找到页面
      </span>
      <h1>页面不存在</h1>
      <p>
        所请求的案卷路径超出当前工作台索引范围，链接可能已变更或归档。可返回研究工作台发起新课题，或查阅历次任务总账。
      </p>
      <div className="route-state-actions">
        <Link className="btn btn-primary" to="/">
          <AppIcon name="arrow-left" size={16} aria-hidden="true" />
          回到工作台
        </Link>
        <Link className="btn" to="/history">
          查看任务记录
        </Link>
      </div>
    </section>
  )
}

/**
 * 发布新版本后，旧页面里尚未下载的分包已从服务器下线，按需加载会失败。
 * 这不是渲染故障：告诉用户重新载入即可，而不是笼统地报「运行期中断」。
 */
function isStaleChunkError(error: unknown) {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(
    message,
  )
}

function StaleVersionPage() {
  return (
    <main className="route-state-page">
      <section className="route-state atelier-sheet has-crop-marks" role="alert">
        <span className="route-state-emblem" aria-hidden="true">
          <OpticalMark size={36} variant="glyph" />
        </span>
        <span className="route-state-rubric" aria-hidden="true">
          § 版本更替 · 旧卷已换新编
        </span>
        <h1>工作台已更新</h1>
        <p>
          当前页面仍是更新前的版本，所需文件已被新版本替换。重新加载即可进入最新版本；已提交的科研任务不受影响。
        </p>
        <div className="route-state-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => window.location.reload()}
          >
            <AppIcon name="refresh" size={15} aria-hidden="true" />
            重新加载
          </button>
        </div>
      </section>
    </main>
  )
}

export default function ErrorPage() {
  const error = useRouteError()
  if (isRouteErrorResponse(error) && error.status === 404) {
    return (
      <main className="route-state-page">
        <NotFoundPage />
      </main>
    )
  }
  if (isStaleChunkError(error)) return <StaleVersionPage />
  const statusCode = isRouteErrorResponse(error) ? String(error.status) : '500'
  return (
    <main className="route-state-page">
      <section className="route-state atelier-sheet has-crop-marks is-fault" role="alert">
        <span className="route-state-emblem is-fault" aria-hidden="true">
          <OpticalMark size={36} variant="glyph" />
        </span>
        <span className="route-state-code is-fault" aria-hidden="true">
          {statusCode}
        </span>
        <span className="route-state-rubric is-fault" aria-hidden="true">
          § 页面加载中断
        </span>
        <h1>页面暂时无法加载</h1>
        <p>
          当前视图渲染发生运行期中断，请刷新页面重新校准。后台已提交的科研任务不受影响，仍可在任务记录中持续追踪。
        </p>
        <div className="route-state-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => window.location.reload()}
          >
            <AppIcon name="refresh" size={15} aria-hidden="true" />
            重新加载
          </button>
          <a className="btn" href="/">
            回到工作台
          </a>
        </div>
      </section>
    </main>
  )
}
