// 首帧前应用主题，避免亮色/暖色/暗色用户看到首帧闪烁。
// 独立文件而非内联脚本：生产环境的 CSP 为 script-src 'self'。
try {
  var theme = localStorage.getItem('sr_theme')
  if (theme !== 'light' && theme !== 'sepia' && theme !== 'dark') {
    theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  document.documentElement.dataset.theme = theme
  var themeColors = { light: '#F5F4EF', sepia: '#EFE9DA', dark: '#0B0E14' }
  var color = themeColors[theme]
  if (color) {
    var metas = document.querySelectorAll('meta[name="theme-color"]')
    for (var i = 0; i < metas.length; i++) {
      metas[i].setAttribute('content', color)
    }
  }
} catch (error) {
  // 存储不可用时由应用启动后按系统主题设置
}
