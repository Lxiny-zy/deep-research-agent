import { lazy, useState, type ComponentType } from 'react'

/**
 * 可预取的懒加载组件。
 *
 * 模块已到达时直接渲染真实组件，不再经过 Suspense 回退，避免预取过的面板仍闪一下加载态；
 * 模块未到达时退回 React.lazy。每个实例在首次渲染时定下用哪一种，之后不再切换，
 * 防止加载完成后组件类型变化导致整块重挂载、丢失内部状态。
 */
export function lazyWithPreload<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
) {
  let loaded: ComponentType<P> | null = null
  let pending: Promise<{ default: ComponentType<P> }> | null = null
  const preload = () => {
    pending ??= load().then(
      (module) => {
        loaded = module.default
        return module
      },
      (error: unknown) => {
        pending = null
        throw error
      },
    )
    return pending
  }
  const Lazy = lazy(preload)

  function Preloadable(props: P) {
    const [Component] = useState<ComponentType<P>>(
      () => loaded ?? (Lazy as unknown as ComponentType<P>),
    )
    return <Component {...props} />
  }

  return Object.assign(Preloadable, { preload, isLoaded: () => loaded !== null })
}
