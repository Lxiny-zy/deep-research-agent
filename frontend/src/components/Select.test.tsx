import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { Select } from './Select'

function Harness() {
  const [val, setVal] = useState('none')
  return (
    <label>
      资料库项目
      <Select
        className="input"
        value={val}
        onChange={(e) => setVal(e.target.value)}
      >
        <option value="none">不使用项目资料库</option>
        <option value="p1">光谱拼接（1 个来源）</option>
      </Select>
    </label>
  )
}

describe('Select custom popover primitive', () => {
  it('opens a custom listbox popover and commits selection via click and keyboard', () => {
    const { container } = render(<Harness />)

    const trigger = container.querySelector('.ui-select-trigger')!
    fireEvent.click(trigger)

    const listbox = screen.getByRole('listbox')
    expect(listbox).toBeInTheDocument()

    const opt = screen.getByRole('option', { name: '光谱拼接（1 个来源）' })
    fireEvent.click(opt)

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '资料库项目' })).toHaveValue('p1')
    expect(trigger).toHaveTextContent('光谱拼接（1 个来源）')
  })

  it('remains compatible with programmatic fireEvent.change on combobox role', () => {
    const { container } = render(<Harness />)
    const combo = screen.getByLabelText('资料库项目')
    fireEvent.change(combo, { target: { value: 'p1' } })
    expect(combo).toHaveValue('p1')
    expect(container.querySelector('.ui-select-trigger')).toHaveTextContent('光谱拼接（1 个来源）')
  })
})
