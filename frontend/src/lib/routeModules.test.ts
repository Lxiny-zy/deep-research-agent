import { pageModuleForPath } from './routeModules'

describe('pageModuleForPath', () => {
  it.each([
    ['/', 'home'],
    ['/demo', 'demo'],
    ['/demo/', 'demo'],
    ['/demo/cassi-review', 'demoDetail'],
    ['/demo/cassi-review/', 'demoDetail'],
    ['/demo/dauhst-reading/read', 'demoReader'],
    ['/demo/dauhst-reading/read/', 'demoReader'],
    ['/runs/abc', 'run'],
    ['/runs/abc/', 'run'],
    ['/runs/abc/read', 'reader'],
    ['/history?q=x', 'history'],
    ['/qa', 'qa'],
    ['/qa/conv-1', 'qa'],
    ['/library', 'library'],
    ['/agents', 'agents'],
    ['/settings', 'settings'],
  ])('maps %s to the %s page chunk', (path, key) => {
    expect(pageModuleForPath(path)).toBe(key)
  })

  it('ignores paths without a page chunk', () => {
    expect(pageModuleForPath('/welcome')).toBeNull()
    expect(pageModuleForPath('/runs')).toBeNull()
    expect(pageModuleForPath('/unknown')).toBeNull()
  })
})
