import { act, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRouteFocus } from './useRouteFocus'

function Shell({ modal = false }: { modal?: boolean }) {
  const mainRef = useRef<HTMLElement>(null)
  const announcement = useRouteFocus(mainRef)
  const navigate = useNavigate()
  return (
    <>
      <nav>
        <button type="button" onClick={() => navigate('/history')}>
          任务记录
        </button>
        <button type="button" onClick={() => navigate('/plain')}>
          无标题页
        </button>
        <button type="button" onClick={() => navigate('/history', { replace: true })}>
          替换
        </button>
        <button type="button" onClick={() => navigate('/history#cite-2')}>
          锚点
        </button>
        <button type="button" onClick={() => navigate('/search')}>
          搜索页
        </button>
        <button type="button" onClick={() => navigate(-1)}>
          后退
        </button>
      </nav>
      {modal && <div role="dialog" aria-modal="true" />}
      <main ref={mainRef} tabIndex={-1} data-testid="main">
        <p aria-live="polite">{announcement}</p>
        <Routes>
          <Route path="/" element={<h1>工作台</h1>} />
          <Route path="/history" element={<h1>任务记录</h1>} />
          <Route path="/plain" element={<p>正文</p>} />
          <Route path="/search" element={<input aria-label="搜索" autoFocus />} />
        </Routes>
      </main>
    </>
  )
}

function renderShell(modal = false) {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Shell modal={modal} />
    </MemoryRouter>,
  )
}

async function flushFrame() {
  await act(async () => {
    vi.runAllTimers()
  })
}

describe('useRouteFocus', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    // jsdom 没有布局：让标题视为可见
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
      {} as DOMRect,
    ] as unknown as DOMRectList)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('leaves focus alone on the first page load', async () => {
    renderShell()
    await flushFrame()
    expect(document.body).toHaveFocus()
  })

  it('moves focus to the new page heading after navigation and on back', async () => {
    renderShell()
    act(() => screen.getByRole('button', { name: '任务记录' }).click())
    await flushFrame()
    const heading = screen.getByRole('heading', { name: '任务记录' })
    expect(heading).toHaveFocus()
    expect(heading).toHaveAttribute('tabindex', '-1')

    act(() => screen.getByRole('button', { name: '后退' }).click())
    await flushFrame()
    expect(screen.getByRole('heading', { name: '工作台' })).toHaveFocus()
  })

  it('falls back to the main region and announces the page when there is no heading', async () => {
    document.title = '正文页 · Science Research'
    renderShell()
    act(() => screen.getByRole('button', { name: '无标题页' }).click())
    await flushFrame()
    expect(screen.getByTestId('main')).toHaveFocus()
    expect(screen.getByText('已打开正文页')).toBeInTheDocument()
  })

  it('does not take focus for replace navigation, anchors or open modals', async () => {
    const replace = renderShell()
    const trigger = screen.getByRole('button', { name: '替换' })
    trigger.focus()
    act(() => trigger.click())
    await flushFrame()
    expect(trigger).toHaveFocus()
    replace.unmount()

    renderShell()
    const anchor = screen.getByRole('button', { name: '锚点' })
    anchor.focus()
    act(() => anchor.click())
    await flushFrame()
    expect(anchor).toHaveFocus()
  })

  it('respects focus that the new page placed itself', async () => {
    renderShell()
    act(() => screen.getByRole('button', { name: '搜索页' }).click())
    await flushFrame()
    expect(screen.getByRole('textbox', { name: '搜索' })).toHaveFocus()
  })

  it('keeps the modal focus trap intact', async () => {
    renderShell(true)
    const trigger = screen.getByRole('button', { name: '任务记录' })
    trigger.focus()
    act(() => trigger.click())
    await flushFrame()
    expect(trigger).toHaveFocus()
  })
})
