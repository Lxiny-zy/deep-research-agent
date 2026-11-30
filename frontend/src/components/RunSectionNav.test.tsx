import { act, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RunSectionNav from './RunSectionNav'

/** jsdom 不做排版：按 data-top / data-left 给每个区块一个位置，滚动时整体上移。 */
function rect(node: Element): DOMRect {
  const data = (node as HTMLElement).dataset
  const top = Number(data.top ?? 0) - window.scrollY
  const left = Number(data.left ?? 0)
  const width = Number(data.width ?? 600)
  return {
    top, left, width, height: 200, bottom: top + 200, right: left + width, x: left, y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function Page({ wide = false, sections = true }: { wide?: boolean; sections?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null)
  return (
    <div ref={ref}>
      <RunSectionNav scope={ref} />
      <section className="research-spectrum" data-top="300" />
      <section className="workflow-state-panel" data-top="700" />
      {sections && (
        <>
          <aside className="run-left-pane" data-top="1100" data-left="0" data-width={wide ? 260 : 600} />
          <section
            className="run-report-card"
            data-top={wide ? 1100 : 1500}
            data-left={wide ? 280 : 0}
          />
          <section className="run-deliverables" data-top="3000" data-left={wide ? 280 : 0} />
        </>
      )}
    </div>
  )
}

let frames: FrameRequestCallback[] = []

function flushFrames() {
  const pending = frames
  frames = []
  pending.forEach((callback) => callback(0))
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(
    () => [{}] as unknown as DOMRectList,
  )
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return rect(this)
  })
  frames = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback))
  Object.defineProperty(window, 'scrollY', { value: 0, writable: true, configurable: true })
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    value: 5000, configurable: true,
  })
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
})

afterEach(() => {
  vi.restoreAllMocks()
})

function scrollPage(y: number) {
  act(() => {
    ;(window as unknown as { scrollY: number }).scrollY = y
    fireEvent.wheel(window)
    fireEvent.scroll(window)
    flushFrames()
  })
}

const labels = () =>
  screen.getAllByRole('button').map((button) => button.textContent)
const current = () =>
  screen.getAllByRole('button').find((button) => button.getAttribute('aria-current'))?.textContent

it('lists only the sections that are on the page, in page order', () => {
  render(<Page />)
  expect(screen.getByRole('navigation', { name: '本页目录' })).toBeInTheDocument()
  expect(labels()).toEqual(['取证概览', '研究流程', '进展', '研究报告', '交付物'])
})

it('stays out of the way while the task has only started', () => {
  render(<Page sections={false} />)
  expect(screen.queryByRole('navigation', { name: '本页目录' })).not.toBeInTheDocument()
})

it('leaves out panels that sit beside the report on wide screens', () => {
  // 三栏布局里进展始终在报告左侧，不需要跳转；窄屏上下排列时才列出
  render(<Page wide />)
  expect(labels()).toEqual(['取证概览', '研究流程', '研究报告', '交付物'])
})

it('marks the section being read as the page scrolls', () => {
  render(<Page />)
  expect(current()).toBe('取证概览')
  scrollPage(720)
  expect(current()).toBe('研究流程')
  scrollPage(1600)
  expect(current()).toBe('研究报告')
  // 页面末尾的区块滚不到目录下方，到底时仍应标为当前
  scrollPage(5000 - window.innerHeight)
  expect(current()).toBe('交付物')
})

it('jumps to a section and moves focus there', () => {
  const { container } = render(<Page />)
  fireEvent.click(screen.getByRole('button', { name: '研究报告' }))
  expect(window.scrollTo).toHaveBeenCalledWith(
    expect.objectContaining({ top: expect.any(Number) }),
  )
  const top = (vi.mocked(window.scrollTo).mock.calls[0][0] as ScrollToOptions).top ?? 0
  // 落点在区块顶部之上，留出吸附的页眉与目录
  expect(top).toBeLessThanOrEqual(1500)
  expect(top).toBeGreaterThan(1300)
  expect(current()).toBe('研究报告')
  expect(document.activeElement).toBe(container.querySelector('.run-report-card'))
  // 平滑滚动途中经过别的区块，当前项不来回跳
  act(() => {
    ;(window as unknown as { scrollY: number }).scrollY = 720
    fireEvent.scroll(window)
    flushFrames()
  })
  expect(current()).toBe('研究报告')
})

it('ignores deep non-section mutations inside the report while still tracking added sections', async () => {
  const { container } = render(<Page />)
  const getClientRectsSpy = vi.mocked(HTMLElement.prototype.getClientRects)
  const rafSpy = vi.mocked(window.requestAnimationFrame)
  getClientRectsSpy.mockClear()
  rafSpy.mockClear()

  // Deep non-section text/element update inside .run-report-card should NOT schedule layout scan
  const report = container.querySelector('.run-report-card')!
  const p = document.createElement('p')
  p.textContent = 'streaming chunk update'
  report.appendChild(p)
  await act(async () => {
    await Promise.resolve()
    flushFrames()
  })
  expect(rafSpy).not.toHaveBeenCalled()
  expect(getClientRectsSpy).not.toHaveBeenCalled()

  // Adding a real section container (.file-tree) MUST schedule scan and update nav
  const files = document.createElement('section')
  files.className = 'file-tree'
  files.dataset.top = '3600'
  container.firstElementChild!.appendChild(files)
  await act(async () => {
    await Promise.resolve()
    flushFrames()
  })
  expect(rafSpy).toHaveBeenCalled()
  expect(labels()).toContain('产物文件')
})
