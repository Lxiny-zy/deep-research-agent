let tourMemoryFallback = false

export function hasSeenTour() {
  if (tourMemoryFallback) return true
  try {
    return localStorage.getItem('dr_welcome_tour_seen') === '1'
  } catch {
    return tourMemoryFallback
  }
}

export function markTourSeen() {
  try {
    localStorage.setItem('dr_welcome_tour_seen', '1')
  } catch {
    tourMemoryFallback = true
  }
}

// 欢迎扉页：首次访问展示一次，跨会话持久化于 localStorage，同时兼容旧会话与测试的 sessionStorage 标记
let introMemoryFallback = false

export function hasSeenIntro() {
  if (introMemoryFallback) return true
  try {
    return (
      localStorage.getItem('sr_intro_seen') === '1' ||
      sessionStorage.getItem('sr_intro_seen') === '1'
    )
  } catch {
    return introMemoryFallback
  }
}

export function markIntroSeen() {
  try {
    localStorage.setItem('sr_intro_seen', '1')
    sessionStorage.setItem('sr_intro_seen', '1')
  } catch {
    // 存储不可用时本页内仍然只展示一次
    introMemoryFallback = true
  }
}
