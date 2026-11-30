import { readFile, readdir, stat } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'

const dist = new URL('../dist/', import.meta.url)
const html = await readFile(new URL('index.html', dist), 'utf8')
const initial = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^" ]+\.js)"/g)].map(m => m[1]))]
if (!initial.length) throw new Error('No initial JavaScript assets found')
let initialBytes = 0
let initialGzipBytes = 0
for (const asset of initial) {
  if (/markdown|pdfjs|katex|introRender|WelcomePage/i.test(asset)) {
    throw new Error(`A deferred feature was added to the initial load: ${asset}`)
  }
  const content = await readFile(new URL(asset.slice(1), dist))
  initialBytes += content.length
  initialGzipBytes += gzipSync(content).length
}

const initialCss = [
  ...new Set(
    [...html.matchAll(/<link\b[^>]*>/gi)]
      .filter((m) => /\brel="stylesheet"/i.test(m[0]))
      .map((m) => m[0].match(/\bhref="(\/assets\/[^" ]+\.css)"/i)?.[1])
      .filter(Boolean),
  ),
]
let initialCssGzipBytes = 0
for (const asset of initialCss) {
  if (/^\/assets\/fonts-cjk-/.test(asset)) continue
  const content = await readFile(new URL(asset.slice(1), dist))
  initialCssGzipBytes += gzipSync(content).length
}

let cssGzipBytes = 0
// 思源宋体的分片索引（fonts-cjk）在首屏之后才加载，不阻塞渲染，单独计预算
let fontIndexGzipBytes = 0
let katexWoff2Count = 0
for (const asset of await readdir(new URL('assets/', dist))) {
  const target = new URL(`assets/${asset}`, dist)
  if (/^KaTeX_.*\.(ttf|woff)$/.test(asset)) {
    throw new Error(`Legacy KaTeX font asset must not be emitted: ${asset}`)
  }
  if (/^KaTeX_.*\.woff2$/.test(asset)) {
    katexWoff2Count += 1
  }
  if (asset.endsWith('.css')) {
    const size = gzipSync(await readFile(target)).length
    if (/^fonts-cjk-/.test(asset)) fontIndexGzipBytes += size
    else cssGzipBytes += size
  }
  if (asset.endsWith('.js') || asset.endsWith('.mjs')) {
    const size = (await stat(target)).size
    const isPdfWorker = /pdf\.worker.*\.mjs$/i.test(asset)
    const maxBytes = isPdfWorker ? 1500 * 1024 : 650 * 1024
    if (size > maxBytes) {
      throw new Error(
        `JavaScript chunk exceeds ${Math.round(maxBytes / 1024)} KiB: ${asset} (${size} bytes)`,
      )
    }
  }
}
if (katexWoff2Count === 0) {
  throw new Error('Expected at least one KaTeX_.*.woff2 font asset in dist/assets/')
}
const report = {
  initial,
  initialBytes,
  initialGzipBytes,
  initialCss,
  initialCssGzipBytes,
  cssGzipBytes,
  fontIndexGzipBytes,
  katexWoff2Count,
}
console.log(JSON.stringify(report, null, 2))
if (
  initialBytes > 600 * 1024 ||
  initialGzipBytes > 180 * 1024 ||
  initialCssGzipBytes > 30 * 1024 ||
  cssGzipBytes > 85 * 1024
) {
  throw new Error(
    'Bundle budget exceeded (initial JS 600 KiB / gzip 180 KiB; initial CSS gzip 30 KiB; total CSS gzip 85 KiB)',
  )
}
if (fontIndexGzipBytes > 80 * 1024) {
  throw new Error('Deferred font index exceeds 80 KiB gzip')
}
if (/fonts-cjk-/.test(html)) {
  throw new Error('The CJK font index must not be render-blocking')
}
