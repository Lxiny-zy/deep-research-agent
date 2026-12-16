/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/**
 * KaTeX 0.16 默认声明 woff2 / woff / ttf 三套字体。现代浏览器（含 Electron/Chromium）
 * 均支持 woff2，剔除 legacy woff/ttf 可避免构建产物携带 40 个冗余字体文件。
 */
function stripKatexLegacyFonts(): Plugin {
  return {
    name: 'strip-katex-legacy-fonts',
    enforce: 'pre',
    transform(code, id) {
      const normalized = id.replaceAll('\\', '/').split('?', 1)[0]
      if (!normalized.endsWith('katex/dist/katex.min.css')) return null
      const stripped = code
        .replace(/\s*,\s*url\(fonts\/[^)]+\.woff\)\s*format\("woff"\)/g, '')
        .replace(/\s*,\s*url\(fonts\/[^)]+\.ttf\)\s*format\("truetype"\)/g, '')
      return { code: stripped, map: null }
    },
  }
}

/**
 * jsdom@25 内置的 cssstyle 不支持 CSS @layer 语法；仅在 Vitest 测试期展开
 * @layer 包裹层以消除无害解析噪声，dev/build/Playwright 仍保留原生 @layer。
 */
function unwrapCssLayers(code: string): string {
  let out = ''
  let depth = 0
  const layerDepths: number[] = []
  let quote: '"' | "'" | null = null
  let inComment = false

  for (let i = 0; i < code.length; ) {
    const ch = code[i]
    if (inComment) {
      if (ch === '*' && code[i + 1] === '/') {
        out += '*/'
        i += 2
        inComment = false
      } else {
        out += ch
        i += 1
      }
      continue
    }
    if (quote) {
      out += ch
      if (ch === '\\' && i + 1 < code.length) {
        out += code[i + 1]
        i += 2
      } else {
        if (ch === quote) quote = null
        i += 1
      }
      continue
    }
    if (ch === '/' && code[i + 1] === '*') {
      out += '/*'
      i += 2
      inComment = true
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
      i += 1
      continue
    }
    if (
      code.startsWith('@layer', i) &&
      !/[a-zA-Z0-9_-]/.test(code[i - 1] ?? '') &&
      /\s/.test(code[i + 6] ?? '')
    ) {
      let j = i + 6
      while (j < code.length && code[j] !== '{' && code[j] !== ';') j += 1
      if (code[j] === ';') {
        i = j + 1
        continue
      }
      if (code[j] === '{') {
        layerDepths.push(depth)
        depth += 1
        i = j + 1
        continue
      }
    }
    if (ch === '{') {
      depth += 1
      out += ch
      i += 1
      continue
    }
    if (ch === '}') {
      depth = Math.max(0, depth - 1)
      if (layerDepths.at(-1) === depth) {
        layerDepths.pop()
      } else {
        out += ch
      }
      i += 1
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function stripCssLayersForJsdom(): Plugin {
  return {
    name: 'strip-css-layers-for-jsdom',
    enforce: 'pre',
    transform(code, id) {
      if (process.env.VITEST !== 'true') return null
      const normalized = id.replaceAll('\\', '/').split('?', 1)[0]
      if (!normalized.endsWith('.css') || !code.includes('@layer')) return null
      return { code: unwrapCssLayers(code), map: null }
    },
  }
}

// 前端由后端同源托管在 '/'；开发期用 proxy 把 API/SSE 转发到 FastAPI(127.0.0.1:8000)，
// 因此前端 5173 与后端同源调用，无需 CORS。生产构建产物输出到 frontend/dist，
// 后端 api.py 会优先加载 dist/index.html。
export default defineConfig({
  plugins: [stripKatexLegacyFonts(), stripCssLayersForJsdom(), react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8000', changeOrigin: true },
      '/healthz': { target: 'http://127.0.0.1:8000', changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // 字体分片不内联成 base64：内联会让字体索引样式膨胀，且失去按需下载
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replaceAll('\\', '/')
          const cleanId = normalized.split('?', 1)[0]
          if (cleanId.includes('/src/styles/views/') && cleanId.endsWith('.css')) {
            return 'views-styles'
          }
          if (normalized.includes('pdfjs-dist')) return 'pdfjs'
          if (normalized.includes('node_modules/katex')) return 'katex'
          if (
            /node_modules\/(?:react-markdown|remark-|rehype-|micromark|mdast-|hast-|unified|unist-|vfile)/.test(
              normalized,
            )
          ) {
            return 'markdown'
          }
          if (
            normalized.includes('node_modules/react/') ||
            normalized.includes('node_modules/react-dom/') ||
            normalized.includes('node_modules/react-router') ||
            normalized.includes('node_modules/scheduler/')
          ) {
            return 'react-vendor'
          }
        },
      },
    },
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    css: true,
  },
})
