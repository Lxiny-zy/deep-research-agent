import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

/**
 * 任务页的本页目录。
 *
 * 任务页从上到下是取证概览、研究流程、进展、报告、导览、验收、交付物、产物文件，
 * 桌面约四五屏、手机七八屏：报告在一千多像素之后，交付物更靠下，此前只能一路滚动。
 * 目录吸附在页眉下方，点一下到对应区块，并随滚动标出当前所在位置。
 *
 * 各区块由各自的组件按条件渲染（没有交付物时就没有那一块），所以这里不让页面逐项
 * 申报，而是到页面里找实际存在的区块，页面增减内容时目录自动跟着变。
 */
const SECTIONS = [
  { key: 'overview', label: '取证概览', selector: '.research-spectrum' },
  { key: 'workflow', label: '研究流程', selector: '.workflow-state-panel' },
  { key: 'progress', label: '进展', selector: '.run-left-pane' },
  { key: 'report', label: '研究报告', selector: '.run-report-card' },
  { key: 'reading', label: '阅读导览', selector: '.reading-map' },
  { key: 'acceptance', label: '人工验收', selector: '.acceptance-panel' },
  { key: 'deliverables', label: '交付物', selector: '.run-deliverables' },
  { key: 'files', label: '产物文件', selector: '.file-tree' },
] as const

type SectionKey = (typeof SECTIONS)[number]['key']

const SECTION_SELECTOR = SECTIONS.map((s) => s.selector).join(', ')

function touchesSection(records: MutationRecord[]): boolean {
  if (records.length === 0) return true
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element
        if (el.matches(SECTION_SELECTOR) || el.querySelector(SECTION_SELECTOR) !== null) {
          return true
        }
      }
    }
    for (const node of record.removedNodes) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element
        if (el.matches(SECTION_SELECTOR) || el.querySelector(SECTION_SELECTOR) !== null) {
          return true
        }
      }
    }
  }
  return false
}

/**
 * 目录吸附后其下沿所在的位置，再留一点间距；区块顶部越过这条线才算读到它。
 * 页面在顶部时目录还没吸附，位置比这低：按当时的位置算，跳转会多滚或少滚一截。
 */
function stickyOffset(nav: HTMLElement | null): number {
  if (!nav) return 0
  const stuckTop = parseFloat(getComputedStyle(nav).top)
  return (Number.isFinite(stuckTop) ? stuckTop : 0) + nav.offsetHeight + 12
}

/** 与报告左右并排、始终在旁边的面板（宽屏的进展与产物文件）不需要目录项。 */
function besideReport(node: HTMLElement, report: HTMLElement | null): boolean {
  if (!report || node === report) return false
  const a = node.getBoundingClientRect()
  const b = report.getBoundingClientRect()
  return a.right <= b.left + 1 || a.left >= b.right - 1
}

export default function RunSectionNav({ scope }: { scope: RefObject<HTMLElement | null> }) {
  const navRef = useRef<HTMLElement | null>(null)
  const [present, setPresent] = useState<SectionKey[]>([])
  const [active, setActive] = useState<SectionKey | null>(null)
  // 点选后的平滑滚动途中会经过别的区块，页面末尾的区块也滚不到目录下方：
  // 这段时间以点选的为准，之后用户自己滚动再按位置判断。
  const pinned = useRef<{ key: SectionKey; until: number } | null>(null)
  const stickyOffsetRef = useRef(0)

  const measureStickyOffset = useCallback(() => {
    const measured = stickyOffset(navRef.current)
    stickyOffsetRef.current = measured
    return measured
  }, [])

  const getStickyOffset = useCallback(
    () => stickyOffsetRef.current || measureStickyOffset(),
    [measureStickyOffset],
  )

  const find = useCallback(
    (key: SectionKey) => {
      const section = SECTIONS.find((item) => item.key === key)
      return section ? scope.current?.querySelector<HTMLElement>(section.selector) ?? null : null
    },
    [scope],
  )

  // 区块随数据到达陆续出现（报告、交付物在任务结束后才有），所以持续跟随页面内容。
  useEffect(() => {
    const root = scope.current
    if (!root) return
    const resolve = () => {
      const report = root.querySelector<HTMLElement>('.run-report-card')
      const next = SECTIONS.filter((item) => {
        const node = root.querySelector<HTMLElement>(item.selector)
        // 排除被隐藏的（如打印预览时的侧栏）和并排在报告旁边的。
        return Boolean(
          node && node.getClientRects().length > 0 && !besideReport(node, report),
        )
      }).map((item) => item.key)
      setPresent((current) =>
        current.length === next.length && current.every((key, index) => key === next[index])
          ? current
          : next,
      )
    }
    resolve()
    if (typeof MutationObserver === 'undefined') return
    let frame = 0
    const observer = new MutationObserver((records) => {
      if (frame || !touchesSection(records)) return
      frame = requestAnimationFrame(() => {
        frame = 0
        resolve()
      })
    })
    observer.observe(root, { childList: true, subtree: true })
    // 三栏在窄屏下改为上下排列，并排与否随窗口宽度变化。
    window.addEventListener('resize', resolve)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', resolve)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [scope])

  // 当前位置：顶部已越过目录下沿的最后一个区块；滚到页面末尾时就是最后一个区块。
  useEffect(() => {
    if (present.length === 0) return
    measureStickyOffset()
    let frame = 0
    const update = () => {
      frame = 0
      const pin = pinned.current
      if (pin && performance.now() < pin.until && present.includes(pin.key)) {
        setActive(pin.key)
        return
      }
      pinned.current = null
      const line = getStickyOffset() + 4
      const page = document.documentElement
      let current: SectionKey | null = present[0] ?? null
      if (window.scrollY > 0 && window.scrollY + window.innerHeight >= page.scrollHeight - 2) {
        current = present[present.length - 1] ?? current
      } else {
        for (const key of present) {
          const node = find(key)
          if (node && node.getBoundingClientRect().top <= line) current = key
        }
      }
      setActive(current)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    const handleResize = () => {
      measureStickyOffset()
      schedule()
    }
    // 用户自己滚动（滚轮、触摸、键盘）时立刻交还给位置判断，不等点选的保持时间过完。
    const release = () => {
      pinned.current = null
    }
    update()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', handleResize)
    window.addEventListener('wheel', release, { passive: true })
    window.addEventListener('touchmove', release, { passive: true })
    window.addEventListener('keydown', release)
    // 点选触发的滚动结束后同样交还（不支持 scrollend 的浏览器靠保持时间到期）
    window.addEventListener('scrollend', release)
    return () => {
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('wheel', release)
      window.removeEventListener('touchmove', release)
      window.removeEventListener('keydown', release)
      window.removeEventListener('scrollend', release)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [present, find, getStickyOffset, measureStickyOffset])

  // 窄屏下目录横向滚动，当前项要保持在可见范围内。
  useEffect(() => {
    if (!active) return
    const item = navRef.current?.querySelector<HTMLElement>(`[data-section="${active}"]`)
    const list = item?.parentElement?.parentElement
    if (!item || !list || list.scrollWidth <= list.clientWidth) return
    const left = item.offsetLeft - (list.clientWidth - item.offsetWidth) / 2
    list.scrollTo?.({ left: Math.max(0, left), behavior: 'auto' })
  }, [active])

  const jump = (key: SectionKey) => {
    const node = find(key)
    if (!node) return
    const reduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const top = window.scrollY + node.getBoundingClientRect().top - getStickyOffset()
    pinned.current = { key, until: performance.now() + (reduced ? 150 : 1200) }
    window.scrollTo({ top: Math.max(0, top), behavior: reduced ? 'auto' : 'smooth' })
    setActive(key)
    // 键盘与读屏用户跳转后从该区块继续，而不是回到目录。
    if (!node.hasAttribute('tabindex')) node.setAttribute('tabindex', '-1')
    node.focus({ preventScroll: true })
  }

  // 只有一两个区块时（任务刚开始）目录没有意义。
  if (present.length < 3) return null
  return (
    <nav className="run-section-nav atelier-loupe" aria-label="本页目录" ref={navRef}>
      <span className="run-section-nav-label" aria-hidden="true">
        <span className="run-section-nav-pin" />
        本页
      </span>
      <ol>
        {SECTIONS.filter((item) => present.includes(item.key)).map((item) => (
          <li key={item.key}>
            <button
              type="button"
              data-section={item.key}
              aria-current={active === item.key ? 'location' : undefined}
              onClick={() => jump(item.key)}
            >
              {item.label}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  )
}
