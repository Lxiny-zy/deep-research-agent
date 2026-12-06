import { AppIcon } from './AppIcon'

export default function RouteFallback() {
  return (
    <div className="spinner-container" role="status" aria-label="正在加载页面">
      <AppIcon name="loader" size={18} className="spin" aria-hidden="true" />
      <span>正在加载页面…</span>
    </div>
  )
}
