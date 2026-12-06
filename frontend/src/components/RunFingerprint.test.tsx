import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import RunFingerprint from './RunFingerprint'

describe('RunFingerprint (FE-VIS-09)', () => {
  it('renders a neutral empty state with zero fake barcode lines when spectrum is empty', () => {
    const { container } = render(
      <RunFingerprint spectrum={[]} finished={true} elapsed={120} totalTokens={8400} />,
    )
    expect(container.querySelectorAll('.run-print-line')).toHaveLength(0)
    expect(container.querySelector('.run-print.is-passive')).not.toBeNull()
    expect(container.querySelector('.run-print-count')).toHaveTextContent('—')
  })

  it('renders real coverage lines when spectrum data is present', () => {
    const { container } = render(<RunFingerprint spectrum={[2, 0, 1]} finished={true} />)
    expect(container.querySelectorAll('.run-print-line')).toHaveLength(3)
    expect(screen.getByRole('img', { name: /3 个子问题，2 项已核验/ })).toBeInTheDocument()
  })
})
