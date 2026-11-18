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

export default function ErrorPage() {
  const error = useRouteError()
  if (isRouteErrorResponse(error) && error.status === 404) {
    return (
      <main className="route-state-page">
        <NotFoundPage />
      </main>
    )
  }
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
