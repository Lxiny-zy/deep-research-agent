import { useNavigation } from 'react-router-dom'

/**
 * 页面切换进度：只在路由确实在等页面分包时出现。
 * 原先点击导航后旧页面静止不动、看不出是否响应；这条细线让等待有据可见。
 * 120ms 内完成的切换（分包已缓存或已预取）不会闪出进度条。
 */
export default function RouteProgress() {
  const navigation = useNavigation()
  if (navigation.state !== 'loading') return null
  return (
    <div className="route-progress" role="status" aria-live="polite">
      <span className="route-progress-bar" aria-hidden="true" />
      <span className="sr-only">正在打开页面…</span>
    </div>
  )
}
