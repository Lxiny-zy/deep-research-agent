import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement, useState } from 'react'
import { createMemoryRouter, Link, RouterProvider, useNavigate } from 'react-router-dom'
import { ConfirmProvider } from '../components/ConfirmDialog'
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard'

function GuardedPage({ ignoreSearch = false }: { ignoreSearch?: boolean }) {
  const [dirty, setDirty] = useState(false)
  const navigate = useNavigate()

  useUnsavedChangesGuard(dirty, '离开后未保存的修改将会丢失。', {
    title: '有未保存的更改',
    ignoreSearch,
  })

  return createElement(
    'div',
    null,
    createElement('h1', null, '编辑页'),
    createElement(
      'button',
      { type: 'button', onClick: () => setDirty(true) },
      '标为已修改',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => setDirty(false) },
      '标为已保存',
    ),
    createElement(Link, { to: '/other' }, '链接离开'),
    createElement(
      'button',
      { type: 'button', onClick: () => navigate('/other') },
      '按钮导航离开',
    ),
    createElement(
      'button',
      { type: 'button', onClick: () => navigate('/edit?tab=second', { replace: true }) },
      '切换页签',
    ),
  )
}

function renderGuarded(initialEntries = ['/prev', '/edit'], ignoreSearch = false) {
  const router = createMemoryRouter(
    [
      { path: '/prev', element: createElement('div', null, '上一页') },
      { path: '/edit', element: createElement(GuardedPage, { ignoreSearch }) },
      { path: '/other', element: createElement('div', null, '目标页') },
    ],
    { initialEntries, initialIndex: initialEntries.length - 1 },
  )
  render(
    createElement(
      ConfirmProvider,
      null,
      createElement(RouterProvider, { router }),
    ),
  )
  return router
}

describe('useUnsavedChangesGuard', () => {
  it('未修改时不拦截站内导航与 beforeunload', async () => {
    const router = renderGuarded()

    const unloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadEvent)
    expect(unloadEvent.defaultPrevented).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: '按钮导航离开' }))
    expect(await screen.findByText('目标页')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/other')
  })

  it('有未保存更改时拦截按钮式导航，取消留在本页、确认则离开', async () => {
    const router = renderGuarded()
    fireEvent.click(screen.getByRole('button', { name: '标为已修改' }))

    fireEvent.click(screen.getByRole('button', { name: '按钮导航离开' }))
    const dialog = await screen.findByRole('alertdialog', { name: '有未保存的更改' })
    expect(dialog).toHaveTextContent('离开后未保存的修改将会丢失。')

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
    expect(router.state.location.pathname).toBe('/edit')

    fireEvent.click(screen.getByRole('button', { name: '按钮导航离开' }))
    await screen.findByRole('alertdialog', { name: '有未保存的更改' })
    fireEvent.click(screen.getByRole('button', { name: '放弃更改并离开' }))
    expect(await screen.findByText('目标页')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/other')
  })

  it('有未保存更改时拦截浏览器后退（POP）', async () => {
    const router = renderGuarded(['/prev', '/edit'])
    fireEvent.click(screen.getByRole('button', { name: '标为已修改' }))

    await act(async () => {
      void router.navigate(-1)
    })

    await screen.findByRole('alertdialog', { name: '有未保存的更改' })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
    expect(router.state.location.pathname).toBe('/edit')

    await act(async () => {
      void router.navigate(-1)
    })
    await screen.findByRole('alertdialog', { name: '有未保存的更改' })
    fireEvent.click(screen.getByRole('button', { name: '放弃更改并离开' }))
    expect(await screen.findByText('上一页')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/prev')
  })

  it('有未保存更改时阻止 beforeunload', () => {
    renderGuarded()
    fireEvent.click(screen.getByRole('button', { name: '标为已修改' }))

    const unloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadEvent)
    expect(unloadEvent.defaultPrevented).toBe(true)
  })

  it('ignoreSearch=true 时同一路由 query 切换不拦截，跨路由仍拦截', async () => {
    const router = renderGuarded(['/edit'], true)
    fireEvent.click(screen.getByRole('button', { name: '标为已修改' }))

    fireEvent.click(screen.getByRole('button', { name: '切换页签' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(router.state.location.search).toBe('?tab=second')

    fireEvent.click(screen.getByRole('link', { name: '链接离开' }))
    await screen.findByRole('alertdialog', { name: '有未保存的更改' })
  })
})
