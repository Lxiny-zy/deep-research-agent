import { act, render, screen } from '@testing-library/react'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom'
import RouteProgress from './RouteProgress'

describe('RouteProgress', () => {
  it('shows only while the next page chunk is loading', async () => {
    let finish!: () => void
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <>
              <RouteProgress />
              <Outlet />
            </>
          ),
          children: [
            { index: true, element: <p>home</p> },
            {
              path: 'next',
              lazy: () =>
                new Promise((resolve) => {
                  finish = () => resolve({ Component: () => <p>next page</p> })
                }),
            },
          ],
        },
      ],
      { initialEntries: ['/'] },
    )
    render(<RouterProvider router={router} />)
    expect(await screen.findByText('home')).toBeInTheDocument()
    expect(screen.queryByText('正在打开页面…')).not.toBeInTheDocument()

    act(() => void router.navigate('/next'))
    expect(await screen.findByText('正在打开页面…')).toBeInTheDocument()
    expect(screen.getByText('home')).toBeInTheDocument()

    await act(async () => finish())
    expect(await screen.findByText('next page')).toBeInTheDocument()
    expect(screen.queryByText('正在打开页面…')).not.toBeInTheDocument()
  })
})
