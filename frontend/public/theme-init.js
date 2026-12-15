// 首帧前应用双色主题（亮色白瓷 / 暗色暖炭），避免用户看到首帧闪烁。
// 独立文件而非内联脚本：生产环境的 CSP 为 script-src 'self'。
;(function () {
  var theme = null
  try {
    theme = localStorage.getItem('sr_theme')
  } catch (error) {
    theme = null
  }
  if (theme === 'sepia') {
    theme = 'light'
  } else if (theme !== 'light' && theme !== 'dark') {
    try {
      theme =
        typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
    } catch (error) {
      theme = 'light'
    }
  }
  document.documentElement.dataset.theme = theme
  var themeColors = { light: '#F2F2F5', dark: '#131210' }
  var color = themeColors[theme]
  if (color) {
    var metas = document.querySelectorAll('meta[name="theme-color"]')
    for (var i = 0; i < metas.length; i++) {
      metas[i].setAttribute('content', color)
    }
  }
})()
