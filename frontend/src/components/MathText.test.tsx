import { render } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import MathText from './MathText'
import { preloadKatex } from '../lib/katexLoader'

// 公式与报告渲染器按需加载；先就绪，断言与线上预取后的同步渲染一致
beforeAll(async () => {
  await preloadKatex()
})

describe('MathText', () => {
  it('typesets formulas and drops LaTeX text commands instead of showing source', () => {
    const { container } = render(
      <MathText text={'\\textbf{Firstly}, HST uses a $conv3\\times3$ to map $\\mathbf{x}_k$ into \\[\\mathbf{X}_0\\in \\mathbb{R}^{H\\times W}\\]'} />,
    )
    expect(container.querySelectorAll('.katex').length).toBe(3)
    const visible = [...container.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join('')
    expect(visible).toContain('Firstly, HST uses a')
    expect(visible).not.toMatch(/\\textbf|\$|\\\[/)
  })

  it('leaves plain sentences alone', () => {
    const { container } = render(<MathText text="DOCX 交付文件尚未通过验收" />)
    expect(container.textContent).toBe('DOCX 交付文件尚未通过验收')
    expect(container.querySelector('.katex')).toBeNull()
  })
})
