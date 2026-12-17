import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import App from './App'
import RouteFallback from './components/RouteFallback'
import RouteProgress from './components/RouteProgress'
import { lazyPage } from './lib/routeModules'
import './styles/index.css'

// 思源宋体的分片索引独立成块以保持首屏 CSS 体积受控，并在模块就绪后立即异步挂载，消除衬线回退跳变
const loadCjkFonts = () => {
  void import('./styles/fonts-cjk.css')
}
if (typeof queueMicrotask === 'function') {
  queueMicrotask(loadCjkFonts)
} else {
  setTimeout(loadCjkFonts, 0)
}
import ErrorPage, { NotFoundPage } from './pages/ErrorPage'

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, retry: 1 } },
})

const router = createBrowserRouter([
  ...(import.meta.env.DEV
    ? [
        {
          path: '/preview/qa/:id',
          lazy: async () => ({ Component: (await import('./pages/QaPage')).default }),
        },
        {
          path: '/preview/reader/:id',
          lazy: async () => ({ Component: (await import('./pages/ReaderPage')).default }),
        },
        {
          path: '/preview/scientific-document',
          lazy: async () => ({
            Component: (await import('./pages/ScientificDocumentPreviewPage')).default,
          }),
        },
        {
          path: '/preview/live-telemetry',
          lazy: async () => ({
            Component: (await import('./pages/LiveTelemetryPreviewPage')).default,
          }),
        },
      ]
    : []),
  {
    path: '/',
    element: (
      <>
        <RouteProgress />
        <App />
      </>
    ),
    errorElement: <ErrorPage />,
    hydrateFallbackElement: <RouteFallback />,
    children: [
      {
        index: true,
        lazy: lazyPage('home'),
      },
      {
        path: 'welcome',
        lazy: lazyPage('home'),
      },
      {
        path: 'demo',
        lazy: lazyPage('demo'),
      },
      {
        path: 'demo/:slug/read',
        lazy: lazyPage('demoReader'),
      },
      {
        path: 'demo/:slug',
        lazy: lazyPage('demoDetail'),
      },
      {
        path: 'runs/:id',
        lazy: lazyPage('run'),
      },
      {
        path: 'runs/:id/read',
        lazy: lazyPage('reader'),
      },
      {
        path: 'history',
        lazy: lazyPage('history'),
      },
      {
        path: 'qa/:id?',
        lazy: lazyPage('qa'),
      },
      {
        path: 'library',
        lazy: lazyPage('library'),
      },
      {
        path: 'agents',
        lazy: lazyPage('agents'),
      },
      {
        path: 'settings',
        lazy: lazyPage('settings'),
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
])

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
