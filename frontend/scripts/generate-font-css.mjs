// 生成 src/styles/fonts-cjk.css：思源宋体（Noto Serif SC）的 unicode-range 分片索引。
// 只保留 woff2（现代浏览器均支持），省掉一半体积；字重只取 400 与 600，
// 更粗的请求由浏览器落到 600，不做合成。升级 @fontsource/noto-serif-sc 后重新运行：
//   node scripts/generate-font-css.mjs
import { readFile, writeFile } from 'node:fs/promises'

const pkg = new URL('../node_modules/@fontsource/noto-serif-sc/', import.meta.url)
let out =
  '/* 由 scripts/generate-font-css.mjs 生成，勿手改。思源宋体按 unicode-range 分片，\n' +
  '   浏览器只下载页面实际用到的字形分片。 */\n'
for (const weight of [400, 600]) {
  const css = await readFile(new URL(`${weight}.css`, pkg), 'utf8')
  for (const [, range, file] of css.matchAll(
    /@font-face\s*\{[^}]*?url\(\.\/files\/([^)]+\.woff2)\)[^}]*?unicode-range:\s*([^;]+);[^}]*\}/g,
  ).map((m) => [m[0], m[2], m[1]])) {
    out +=
      `@font-face{font-family:'Noto Serif SC';font-style:normal;font-display:swap;` +
      `font-weight:${weight};src:url(@fontsource/noto-serif-sc/files/${file}) format('woff2');` +
      `unicode-range:${range.replace(/\s+/g, '')}}\n`
  }
}
await writeFile(new URL('../src/styles/fonts-cjk.css', import.meta.url), out)
console.log(`fonts-cjk.css: ${(out.match(/@font-face/g) ?? []).length} faces, ${out.length} bytes`)
