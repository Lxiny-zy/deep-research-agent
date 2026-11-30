import { act, render, screen } from '@testing-library/react'
import { Suspense, useState } from 'react'
import { lazyWithPreload } from './lazyWithPreload'

function Counter({ label }: { label: string }) {
  const [count, setCount] = useState(0)
  return (
    <button type="button" onClick={() => setCount((value) => value + 1)}>
      {label} {count}
    </button>
  )
}

describe('lazyWithPreload', () => {
  it('renders synchronously without a fallback once preloaded', async () => {
    const Panel = lazyWithPreload(async () => ({ default: Counter }))
    await Panel.preload()
    render(
      <Suspense fallback={<p>loading</p>}>
        <Panel label="ready" />
      </Suspense>,
    )
    expect(screen.getByRole('button', { name: 'ready 0' })).toBeInTheDocument()
    expect(screen.queryByText('loading')).not.toBeInTheDocument()
  })

  it('keeps component state after the module arrives', async () => {
    let resolve!: (value: { default: typeof Counter }) => void
    const Panel = lazyWithPreload(
      () => new Promise<{ default: typeof Counter }>((done) => (resolve = done)),
    )
    const view = render(
      <Suspense fallback={<p>loading</p>}>
        <Panel label="late" />
      </Suspense>,
    )
    expect(screen.getByText('loading')).toBeInTheDocument()
    await act(async () => resolve({ default: Counter }))
    act(() => screen.getByRole('button', { name: 'late 0' }).click())
    view.rerender(
      <Suspense fallback={<p>loading</p>}>
        <Panel label="late" />
      </Suspense>,
    )
    expect(screen.getByRole('button', { name: 'late 1' })).toBeInTheDocument()
  })

  it('retries the import after a failed preload', async () => {
    const load = vi
      .fn<() => Promise<{ default: typeof Counter }>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ default: Counter })
    const Panel = lazyWithPreload(load)
    await expect(Panel.preload()).rejects.toThrow('offline')
    await expect(Panel.preload()).resolves.toEqual({ default: Counter })
    expect(load).toHaveBeenCalledTimes(2)
  })
})
