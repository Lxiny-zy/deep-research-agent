# 06 · 前端 PDF 精读全链路审查（Gemini 大版本改动）

审查日期：2026-12-06　审查对象：相对 `HEAD 10242e4` 的未提交改动　审查方式：只读，未改任何源码、测试或配置

---

## 1. 范围与方法

**范围**（前端 PDF 精读全链路）：

- 新增：`frontend/src/components/UploadedPdfReader.tsx`、`ReaderTranslationPane.tsx`、`PdfRegionCrop.tsx`、`frontend/src/hooks/usePdfPageLocation.ts`、`styles/views/reader-bilingual.css`、`reader-focus.css`、`reading-map.css`、`tests/browser/controlled-reader-focus.spec.ts`
- 修改：`pages/ReaderPage.tsx`（+685）、`components/PdfViewer.tsx`、`PdfWordLookup.tsx`、`ReaderDockBar.tsx`、`ReaderTextView.tsx`、`lib/pdfHighlight.css`、`pages/NewResearchPage.tsx`（只看阅读器入口）
- 删除：`UploadedPaperReader.tsx`、`ReaderTranslationPanel.tsx`（含 `.test.tsx`）、`ReaderTranslationPassages.tsx`、`ReaderViewSwitch.tsx`、`hooks/usePdfTranslationLocation.ts`、`styles/views/reader-translation.css`、`tests/browser/controlled-reader-translation.spec.ts`（586 行）
- 后端契约只核对前端用到的部分：`deep_research/workbench/reader_api.py`、`reader_translation.py`、`translation_page.py`、`qa_reader_focus.py`（`ReaderQuestionContext` 校验）、`deep_research/http/errors.py`（422 格式）

**方法**：

1. 逐个文件读 `git diff HEAD` 和 `git show HEAD:<path>`，把旧组件的能力逐项对到新实现上。
2. 对照后端 Pydantic 模型核对请求和返回字段、错误码、`force` 语义。
3. 跑基线：`npx vitest run` 跑了 5 个相关文件，**55 个用例通过**；`npx playwright test tests/browser/controlled-reader-focus.spec.ts` **5 个通过**。
4. **真实浏览器探针**（Playwright + Chromium，复用仓库受控夹具，探针放在 `D:\Cursor-edit\Project_test\_review_tmp\pw\reader.probe.ts`，配置 `probe.config.ts`；运行命令：在 `frontend` 目录执行 `npx playwright test --config ../../_review_tmp/pw/probe.config.ts`）。7 个探针全部运行完成，结果如下（标「探针」的结论都来自实测）：

| 探针 | 实测结果 |
|---|---|
| A 长译段「提问」 | 发出的 `reader_context.selected_translation` 长 **1200** 字（后端上限 1000） |
| B 键盘 Enter 触发段内「提问」 | 引用晶片数量 **0**，只把段落钉住了，提问没有执行 |
| C 原文 → 精读报告 → 原文 | 已译文本数量 **0**，「翻译第 1 页」按钮重新出现 |
| D 390px 译文视图点按译段 | `.bilingual-pane` 被**隐藏**，强制切回 PDF 视图 |
| E 点「宽幅原文」 | 问答输入框 `isVisible = false` |
| F 黑曜（dark）主题 | `.pdf-page` 背景 `rgb(255,255,255)`，canvas `filter: none`，`data-pdf-soft-glare = null` |
| G 存了 72% 栏宽，在 1024px 下 | 列宽 `607px 1px 340px`，**没有溢出**（所以这一点不立为问题） |

置信度：**CONFIRMED** = 代码证据加上实测或确定的推导；**PLAUSIBLE** = 代码上成立，但还缺运行验证。

---

## 2. 总体结论

新版双栏精读台在**视觉保真**（公式、图表原页裁图）、**左右坐标双向联动**和**就近查词卡**上确实比旧版强，基线测试也都通过。但它是推倒重写，并没有在旧能力上增量改，**旧版的几项关键能力被静默丢掉了**：翻译全文批处理、选句提问（含 1000 字保护）、凭据清除后清空私有译文、翻页后译文回到顶部、切换精读报告时保住译文缓存。另外，「精读 → 问答」这条主链路上有 **4 个已实测的 P1**：键盘无法触发段内「提问」；长段落提问超过后端 1000 字上限会 422；切到报告再回来，已译页全部丢失；窄屏点任何译段都会被强制切回 PDF。暗色主题下柔光默认不开，原页仍是纯白。被删的 586 行浏览器回归里，有 5 类场景（多文档切换、迟到回包竞态、选句上下文精确断言、移动端译文视图、暗色主题）在新 spec 里没有对应覆盖。建议先修 P1（第 1 批），再补回丢失的能力和回归测试。

---

## 3. 问题清单总表

| ID | 级别 | 标题 | 主要文件 | 置信度 |
|---|---|---|---|---|
| FE-READ-01 | P1 | 键盘按 Enter/Space 无法触发译段内「提问 / 复制 / 定位」（父级 role=button 吞掉按键） | ReaderTranslationPane.tsx | CONFIRMED（探针 B） |
| FE-READ-02 | P1 | 段落「提问」把整段译文塞进 `selected_translation`，超过 1000 字后端 422，提问失败 | ReaderPage.tsx | CONFIRMED（探针 A + 后端 schema） |
| FE-READ-03 | P1 | 切到「精读报告 / 阅读导览」再回原文，已译页全部丢失（译文面板被卸载） | ReaderPage.tsx / ReaderTranslationPane.tsx | CONFIRMED（探针 C） |
| FE-READ-04 | P1 | 窄屏下点按译段、按 J/K、开聚光，都会强制切回原版 PDF 视图 | ReaderTranslationPane.tsx / ReaderPage.tsx / UploadedPdfReader.tsx | CONFIRMED（探针 D） |
| FE-READ-05 | P1 | 「翻译全文」整篇批处理能力丢失（暂停/继续/停止、跳过无文字层页、429 退避） | ReaderTranslationPane.tsx | CONFIRMED（diff） |
| FE-READ-06 | P2 | 选句级引用丢失：只能整块引用，划选译文中的一句提问已不可行；晶片不显示引文 | ReaderTranslationPane.tsx / ReaderPage.tsx | CONFIRMED |
| FE-READ-07 | P2 | 「宽幅原文」把整个右栏连同页边问答输入框一起隐藏（移动端同样） | ReaderPage.tsx / reader-bilingual.css | CONFIRMED（探针 E） |
| FE-READ-08 | P2 | 翻页后译文区不回顶，残留上一页的滚动位置 | ReaderTranslationPane.tsx | CONFIRMED |
| FE-READ-09 | P2 | 在途翻译被静默取消、没有任何指示；自动跟页 450ms 防抖导致略读也会计费 | ReaderTranslationPane.tsx | CONFIRMED |
| FE-READ-10 | P2 | 失败重试用 `force:true` 绕过服务端在途去重，可能重复计费；429 提示重复且没有倒计时；不可重试错误仍给「重新尝试」 | ReaderTranslationPane.tsx | CONFIRMED |
| FE-READ-11 | P2 | `dr:credentials-cleared` 后私有译文缓存不清空（旧版会清） | ReaderTranslationPane.tsx | CONFIRMED |
| FE-READ-12 | P2 | 暗色主题原页仍是纯白「白灯泡」；`--pdf-page-filter` 是死令牌；独立阅读器收起译文后柔光失效、入口消失 | reader-bilingual.css / ReaderTranslationPane.tsx / UploadedPdfReader.tsx | CONFIRMED（探针 F） |
| FE-READ-13 | P2 | 拖中缝或改窗口时，整份 PDF 和全部裁图每 3–4px 重渲染一次，没有防抖（自述有 120ms 防抖） | PdfViewer.tsx / PdfRegionCrop.tsx | CONFIRMED |
| FE-READ-14 | P2 | PdfRegionCrop 每个公式/图表各做一次整页光栅化，公式密集页成本成倍增加 | PdfRegionCrop.tsx | CONFIRMED |
| FE-READ-15 | P2 | 无障碍：灯箱 `aria-modal` 但焦点不移入、不困住、不归还；译段 `aria-label` 覆盖正文；嵌套交互元素 | ReaderTranslationPane.tsx | CONFIRMED |
| FE-READ-16 | P2 | 独立阅读器「转入深度精读与问答」没接 `onStartDeepRead`，实际只是返回首页并聚焦输入框 | NewResearchPage.tsx / UploadedPdfReader.tsx | CONFIRMED |
| FE-READ-17 | P2 | 窄屏「对照译文」视图里没法翻页，只能来回切到 PDF 去滚动 | ReaderTranslationPane.tsx / PdfViewer.tsx | CONFIRMED |
| FE-READ-18 | P2 | 旋转页（/Rotate 90/270）坐标框与裁图没有端到端验证 | PdfViewer.tsx / PdfRegionCrop.tsx（依赖后端） | PLAUSIBLE |
| FE-READ-19 | P3 | 聚光模式下，鼠标在左侧 PDF 上移动会让右栏整体明暗闪动；暗色下 0.44 透明度对比度不足 | ReaderTranslationPane.tsx / reader-bilingual.css | CONFIRMED（闪动）/ PLAUSIBLE（对比度） |
| FE-READ-20 | P3 | 返回结果没有核对 page / source_sha256 是否与请求一致（旧版会校验） | ReaderTranslationPane.tsx | CONFIRMED |
| FE-READ-21 | P3 | 非 PDF 视图（精读报告/导览/无 PDF/只读）也渲染「调整原文与译文宽度比例」分隔条 | ReaderPage.tsx | CONFIRMED |
| FE-READ-22 | P3 | 「段落 #N」编号把标题/图表也算进去；只读文案「可离线划词」在 ReaderPage 里根本不会出现 | ReaderPage.tsx / ReaderTranslationPane.tsx | CONFIRMED |
| FE-READ-23 | P3 | `toggleFocusSpotlight` 在 setState updater 里做副作用（调父级 setState、写 localStorage） | ReaderTranslationPane.tsx | PLAUSIBLE |
| FE-READ-24 | P3 | 查词卡位置在选中那一刻冻结，滚动 ≤120px 或缩放后与原词错位 | PdfWordLookup.tsx | CONFIRMED |

P0：无。没有发现会让精读核心流程完全不可用或丢数据的问题。PDF 能打开、能逐页翻译、能按页提问。

---

## 4. 详细条目

> 行号以审查时工作区为准。下文的「面板」指 `ReaderTranslationPane`，「任务精读页」指 `ReaderPage`，「独立阅读器」指 `UploadedPdfReader`。

### FE-READ-01 · P1 · 键盘无法触发译段内「提问 / 复制 / 定位」

- **位置**：`frontend/src/components/ReaderTranslationPane.tsx:901-925`（译段容器）、`:1016-1060`（工具条）、`:931-961`（图表板工具）
- **现象与证据**：译段容器是 `role="button" tabIndex={0}`，带 `onKeyDown`，按 Enter 或 Space 时无条件执行 `event.preventDefault(); pinBlock(block)`。工具条只拦了 `onClick` 冒泡，没有拦 `onKeyDown`：
  ```tsx
  onKeyDown={(event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()   // 子按钮的 keydown 冒泡到这里，原生 click 被取消
      pinBlock(block)
    }
  }}
  ...
  <div className="bilingual-block-tools" onClick={(event) => event.stopPropagation()}>
  ```
  `<button>` 的 Enter 激活是 keydown 的默认行为，被父级 `preventDefault` 取消后不会产生 click。**探针 B**：聚焦段内「提问」按 Enter，引用晶片数量为 0，译段只是变成 `is-pinned`。
- **对用户的影响**：只用键盘的用户、屏幕阅读器用户和高频键盘用户都无法用「提问」把译段带进问答（核心「转精读问答」动作），也无法「复制」，PdfRegionCrop 的「放大查看」同样失效。
- **根因**：父容器的键盘激活逻辑没有判断事件目标，嵌套交互元素冲突。
- **修复方案**：
  1. 父容器 `onKeyDown` 只处理容器自身的事件：
     ```tsx
     onKeyDown={(event) => {
       if (event.target !== event.currentTarget) return
       if (event.key === 'Enter' || event.key === ' ') {
         event.preventDefault()
         pinBlock(block)
       }
     }}
     ```
  2. 工具条 `div` 和 `.bilingual-plate-actions` 都补上 `onKeyDown={(e) => e.stopPropagation()}`，与 `onClick` 对称。
  3. 文档级 J/K 监听（`:361-385`）增加判断：`if ((event.target as HTMLElement)?.closest?.('button, a, [role="radio"], [role="switch"]')) return`，避免焦点在按钮上时被劫持。
- **预期效果**：Tab 到「提问」后按 Enter 或 Space，下方出现「引用：第 N 页 · 段落 #k」晶片，输入框获得焦点；「复制」显示「已复制」。
- **验证方法**：
  - vitest `ReaderTranslationPane.test.tsx` 新增 `it('keyboard Enter on inner ask button calls onAskBlock and does not just pin')`：用 `userEvent.tab()` 聚焦后按 `{Enter}`，断言 `onAskBlock` 被调用 1 次。
  - Playwright 新 spec（见第 6 节）里加键盘提问用例。
- **依赖与风险**：与 FE-READ-15 改的是同一段 JSX，建议同一个 agent 先后完成。风险低。
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] `npx vitest run src/components/ReaderTranslationPane.test.tsx` 通过，含新用例 `keyboard Enter on inner ask button calls onAskBlock`
  - [ ] 在真实浏览器里 Tab 到段内「提问」按 Enter，出现 `.reader-selection-chip`
  - [ ] 焦点在段内按钮上时按 J 不改变钉住的段落
- **工作量**：S

---

### FE-READ-02 · P1 · 长译段「提问」超过后端 1000 字上限导致 422

- **位置**：`frontend/src/pages/ReaderPage.tsx:356-380`（`handleAskBlock`）；后端 `deep_research/workbench/qa_reader_focus.py:41`（`selected_translation: str | None = Field(default=None, max_length=1000)`）
- **现象与证据**：
  ```ts
  ...(block.translated ? { selected_translation: block.translated } : {}),
  ```
  没有任何长度保护。旧版 `ReaderTranslationPassages.tsx` 明确写了 `Array.from(text).length <= MAX_SELECTION ? { selected_translation: text } : {}`，注释写着「不要静默截断后当作用户选的原文」。**探针 A**：对 1200 字译段点「提问」后提交，请求体 `selected_translation.length = 1200`。后端 `RequestValidationError` → 422，`code: validation_error`。
- **对用户的影响**：摘要、引言、方法这类长段落（中文译文常有 600–1500 字）点「提问」后，问题无法发出，抽屉里报字段校验错误。这正好是精读最常问的段落。
- **根因**：重写时丢掉了旧版的 1000 码点上限保护。
- **修复方案**：
  1. 在 `ReaderPage.tsx` 顶部加常量 `const MAX_SELECTED_TRANSLATION = 1000 // 与 qa_reader_focus.ReaderQuestionContext 一致，按 Unicode 码点计`。
  2. `handleAskBlock` 改成：
     ```ts
     const quote = block.translated?.trim() ?? ''
     const fits = quote.length > 0 && Array.from(quote).length <= MAX_SELECTED_TRANSLATION
     setSelectedPassage({
       ...,
       paragraph_index: block.index,
       ...(layoutDigest ? { layout_sha256: layoutDigest } : {}),
       ...(fits ? { selected_translation: quote } : {}),   // 超长只发 index，后端按 layout_sha256 + index 取原文
       kindLabel: blockChipLabel(block.kind),
     })
     ```
  3. 不要截断后再发（截断后的文本会被当成「用户选中的译文」写进提示词，违背旧契约）。
- **预期效果**：长段落提问正常发出，后端按 `layout_sha256 + paragraph_index` 冻结原文段落，回答引用正确。
- **验证方法**：
  - vitest `ReaderPage.test.tsx` 新增 `it('omits selected_translation for blocks longer than 1000 code points but keeps paragraph_index and layout_sha256')`。
  - 可选：后端加一个契约测试，断言 1001 字返回 422，防止前后端上限漂移。
- **依赖与风险**：如果之后做了 FE-READ-06（选句），选句同样要套这个上限。风险低。
- **改动范围**：
  - 修改 `frontend/src/pages/ReaderPage.tsx`
  - 修改 `frontend/src/pages/ReaderPage.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] `npx vitest run src/pages/ReaderPage.test.tsx` 通过，含新用例 `omits selected_translation for blocks longer than 1000 code points`
  - [ ] 重跑探针 A：`selected_translation` 不存在，`paragraph_index` 和 `layout_sha256` 都在
- **工作量**：S

---

### FE-READ-03 · P1 · 切到精读报告再回原文，已译页全部丢失

- **位置**：`frontend/src/pages/ReaderPage.tsx:940-955`（`{showBilingualPane && current && <ReaderTranslationPane key={current.id} …/>}`）、`:282`（`pdfFocus` 要求 `pane === 'pdf'`）；`ReaderTranslationPane.tsx:127`（缓存是组件内 `useState`）
- **现象与证据**：`showBilingualPane = pdfFocus`，切到「精读报告」或「阅读导览」时 `pane !== 'pdf'`，面板被卸载，`cache` 和 `autoFollow` 一起丢失。旧版 `ReaderTranslationPanel` 一直挂载，`active=false` 时只 `return null`，结果都保留。**探针 C**：翻译第 1 页 → 精读报告 → 原文，译文数量为 0，「翻译第 1 页」重新出现。
- **对用户的影响**：精读时在报告和原文之间来回对照是高频操作。每回来一次，已经翻过的十几页都要逐页重新点击（服务端 LRU 能命中时快一些，但仍要点；被淘汰或模型签名变了就会重新计费），「自动跟页」也被关掉。
- **根因**：译文缓存放在会被条件卸载的组件里。
- **修复方案**（缓存移到组件外，顺便为 FE-READ-05、09、11 打基础）：
  1. 新增 `frontend/src/lib/readerTranslationCache.ts`：
     ```ts
     import type { ReaderPageTranslation } from '../types'
     const MAX = 80
     const store = new Map<string, ReaderPageTranslation>()
     export const translationKey = (runId: string | null, documentId: string, sha: string, page: number) =>
       JSON.stringify([runId, documentId, sha, page])
     export function getTranslation(key: string) { const v = store.get(key); if (v) { store.delete(key); store.set(key, v) } return v ?? null }
     export function putTranslation(key: string, value: ReaderPageTranslation) {
       store.delete(key); store.set(key, value)
       while (store.size > MAX) store.delete(store.keys().next().value!)
     }
     export function countFor(prefix: (k: string) => boolean) { let n = 0; for (const k of store.keys()) if (prefix(k)) n++; return n }
     const listeners = new Set<() => void>()
     export function subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn) }
     export function clearAll() { store.clear(); listeners.forEach((fn) => fn()) }
     if (typeof window !== 'undefined') window.addEventListener('dr:credentials-cleared', clearAll)
     ```
  2. 面板里 `cache` 的 state 改为读这个模块（用 `useSyncExternalStore` 或「本地 version 计数 + subscribe」触发重渲染）。`cacheKeyOf` 改用 `translationKey(runId, documentId, sha, page)`，**必须带上 runId 和 documentId**，现在的 key 只有 `sha:page`。`translatedPageCount` 改成只统计当前文档。
  3. `autoFollow` 按文档存一个 `Map<docKey, boolean>`（也放这个模块），或者 sessionStorage。
  4. 不改挂载策略：继续在 `pane !== 'pdf'` 时卸载面板，这样隐藏时不会残留 J/K 文档级监听。
- **预期效果**：报告和原文来回切，已译页立即显示，不再发请求，「已缓存 N 页」计数保持。
- **验证方法**：
  - vitest `ReaderTranslationPane.test.tsx` 新增 `it('restores translated pages after unmount/remount for the same run+document+sha')`：先 render、翻译、unmount，再 render，断言译文可见且 `translateReaderPage` 只调用 1 次。
  - Playwright 第 6 节用例「报告页往返保留译文」。
- **依赖与风险**：FE-READ-11 由这个模块的 `clearAll` 一并解决。风险：注意 key 必须包含 runId，防止不同任务里同名 `paper-0` 串号。
- **改动范围**：
  - 新增 `frontend/src/lib/readerTranslationCache.ts`
  - 新增 `frontend/src/lib/readerTranslationCache.test.ts`
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] `npx vitest run src/components/ReaderTranslationPane.test.tsx src/lib/readerTranslationCache.test.ts` 通过
  - [ ] 重跑探针 C：往返后 `标题译文` 可见，翻译请求只有 1 次
  - [ ] 切换文档后不显示上一文档的译文（key 含 documentId）
- **工作量**：M

---

### FE-READ-04 · P1 · 窄屏点按译段 / J/K / 开聚光会强制切回 PDF

- **位置**：`ReaderTranslationPane.tsx:329-342`（`pinBlock`）、`:915`（译段 `onClick={() => pinBlock(block)}`）、`:354`（聚光开启时 `pinBlock(blocks[0])`）、`:379`（J/K）；`ReaderPage.tsx:349-355`、`UploadedPdfReader.tsx:107-113`（`handlePinRegion`：`if (window.innerWidth <= 960) setMobileView('pdf')`）
- **现象与证据**：所有钉住动作都经过 `onBlockPin`，父级在窄屏下一律 `setMobileView('pdf')`。**探针 D**：390px 下切到「对照译文」→ 翻译 → 点译段正文，`.bilingual-pane` 被隐藏，PDF 显示出来。
- **对用户的影响**：手机或窄窗口上读译文时，手指一碰段落（想选字、想复制、误触）就被甩回原版 PDF，得重新点「对照译文」，基本没法连续阅读译文。开「聚光」开关也会立刻跳走。
- **根因**：「钉住高亮」和「切到 PDF 去看」两个意图没有区分。
- **修复方案**：
  1. 面板 props 改为 `onBlockPin?: (region: PdfRegionHighlight, intent: { reveal: boolean }) => void`。
  2. `pinBlock(block, reveal = false)`：只有「定位」按钮（`bilingual-tool-btn` 的「定位」）传 `true`；容器点击、J/K、聚光传 `false`。
  3. `ReaderPage.handleTranslationPin` 和 `UploadedPdfReader.handlePinRegion` 改成：
     ```ts
     (region, { reveal }) => {
       setHoverRegion(null); setPinRegion(region)
       if (reveal && window.matchMedia('(max-width: 960px)').matches) setMobileView('pdf')
     }
     ```
  4. 可选：容器点击时如果 `getSelection()` 非空（用户在选字），不钉住。
- **预期效果**：窄屏点段落只会高亮这一段，不跳视图；只有点「定位」才切到原版 PDF 并滚动到对应位置。
- **验证方法**：
  - vitest `ReaderTranslationPane.test.tsx` 新增 `it('only the locate button requests reveal; block click, J/K and spotlight do not')`。
  - Playwright 第 6 节「移动端译文视图」用例：点段落后 `.bilingual-pane` 仍可见；点「定位」后 `.pdf-scroller` 可见。
- **依赖与风险**：签名变化要同时改两个父组件，以及 `ReaderPage.test.tsx` 和 `UploadedPdfReader.test.tsx` 里的 mock。
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
  - 修改 `frontend/src/pages/ReaderPage.tsx`
  - 修改 `frontend/src/components/UploadedPdfReader.tsx`
  - 修改 `frontend/src/components/UploadedPdfReader.test.tsx`
- **前置依赖**：FE-READ-01（同一文件同一片 JSX，避免冲突）
- **完成判据**：
  - [ ] vitest 新用例 `only the locate button requests reveal` 通过
  - [ ] 重跑探针 D：点译段后 `.bilingual-pane` 仍可见
  - [ ] 390px 下点「定位」切到 PDF，并出现 `.pdf-sync-box.is-pin`
- **工作量**：S

---

### FE-READ-05 · P1 · 「翻译全文」整篇批处理能力丢失

- **位置**：旧 `git show HEAD:frontend/src/components/ReaderTranslationPanel.tsx` 的 `runBatch / translateAll / pauseAll / resumeAll / stopAll / BUSY_WAITS / SKIPPABLE`；新 `ReaderTranslationPane.tsx` 里没有对应实现
- **现象与证据**：旧版能从当前页开始逐页串行翻译整篇；优先翻用户正在看的页；429 按 15/30/60/60 秒退避；`translation_no_text / translation_broken_text / translation_page_limit / translation_model_capacity` 自动跳过并列出页码；支持暂停、继续、停止；切文档、切版本或加载出错时终止。新版只有单页翻译加「自动跟页」，没有任何整篇入口。旧版单测 `ReaderTranslationPanel.test.tsx` 第 168–297 行的 6 个用例也一起删了。自述（IMPROVEMENT_PLAN 方案 B 段）没有说明删掉这个功能。
- **对用户的影响**：科研用户精读一篇 12–20 页的论文时，常见做法是先一键整篇翻完再读。现在只能逐页点或开「自动跟页」边滚边等，体验明显退化。
- **根因**：重写时没有迁移这部分功能。
- **修复方案**：
  1. 新增 `frontend/src/hooks/useWholePaperTranslation.ts`，把旧版 `runBatch` 状态机原样迁移过来（`Job / Phase / halt / sleep / show` 结构可以直接照搬），请求改走面板现有的 `translateReaderPage` 加 FE-READ-03 的缓存模块：
     ```ts
     export function useWholePaperTranslation(opts: {
       runId: string | null; documentId: string; location: PdfPageLocation | null; enabled: boolean
       request: (page: number, signal: AbortSignal) => Promise<ReaderPageTranslation>
     }): { view: BatchView | null; start(): void; pause(): void; resume(): void; stop(): void }
     ```
  2. 可跳过的错误码按**当前后端**更新：`SKIPPABLE = new Set(['translation_no_text','translation_broken_text','translation_page_limit','reader_translation_capacity'])`。旧码 `translation_model_capacity` 后端已改成 `reader_translation_capacity`。
  3. 429 优先用 `ApiError.retryAfterSeconds`（后端现在会透传 `Retry-After`），没有时才按 `[15,30,60,60]` 退避。
  4. 面板 `bilingual-bar-actions` 加「翻译全文」按钮；运行中显示「暂停 / 停止」，暂停或失败后显示「继续 / 停止」；状态行 `role="status"` 复用旧版 `progress()` 的文案（「已完成 x/y 页，正在翻译第 n 页…」）。
  5. 批处理运行时禁用「自动跟页」和单页「翻译」按钮，保证同一时间只有一个在途请求（旧版语义）。
  6. 文档、sha 变化，`locationError`，或面板卸载时 `halt`。
- **预期效果**：一键整篇翻译，可暂停、继续、停止；扫描页自动跳过并告知页码；限流时等待后自动继续。
- **验证方法**：把旧版 6 个批处理用例迁移到新增的 `frontend/src/hooks/useWholePaperTranslation.test.ts`：`runs one page at a time from the current page`、`translates the page the reader scrolled to next`、`pauses by cancelling the page in flight`、`marks pages without a text layer as skipped`、`waits after a rate limit and then retries the same page`、`stops when the document changes`。
- **依赖与风险**：依赖 FE-READ-03 的缓存模块。需要产品确认是否恢复；如果确认不恢复，也要在 IMPROVEMENT_PLAN 里写明删除理由。
- **改动范围**：
  - 新增 `frontend/src/hooks/useWholePaperTranslation.ts`
  - 新增 `frontend/src/hooks/useWholePaperTranslation.test.ts`
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/styles/views/reader-bilingual.css`
- **前置依赖**：FE-READ-03
- **完成判据**：
  - [ ] `npx vitest run src/hooks/useWholePaperTranslation.test.ts` 6 个迁移用例全部通过
  - [ ] 面板出现「翻译全文」，运行中可暂停、停止，状态行文案正确
  - [ ] 批处理期间同时最多 1 个 `/translation` 请求在途
- **工作量**：L

---

### FE-READ-06 · P2 · 选句级引用丢失，晶片不显示引文

- **位置**：旧 `ReaderTranslationPanel` 的 `ReaderTranslationPassages.tsx`（`readSelection` / 「问选句」/ 跨段选择报错）；旧 `ReaderPage` 的 `reader-pinned-text`「…」；新 `ReaderPage.tsx:1126-1142`（晶片只显示「引用：第 N 页 · 段落 #k」）
- **现象与证据**：新版只能整块引用。用户划选译文中的一句后，没有入口把这一句作为 `selected_translation` 带进问答；晶片也看不到引用内容。旧版 Playwright `selectPhrase → '问 AI：选中译文'` 断言 `selected_translation: '观察时间'`，这条用例已随 spec 一起删除。
- **对用户的影响**：精读常见的「这一句什么意思」只能退化为「这一整段」，回答焦点变散；提交前无法确认引用的是哪段文字。
- **根因**：重写时丢掉了 selectionchange 读取和按段校验逻辑。
- **修复方案**：
  1. 面板里给 `.bilingual-sheet` 加一个文档级 `selectionchange` 监听，复用旧版 `readSelection` 思路：起止点都在同一个 `[data-block-index]` 元素内，才算有效选择；跨块时提示「请在同一段译文内选择要提问的句子。」；超过 1000 码点时提示，不截断。
  2. 每个 `.bilingual-zh / .bilingual-caption / .bilingual-heading` 加 `data-block-index={block.index}`。
  3. 有有效选择时，该块工具条的「提问」显示为「问选句」，`onAskBlock(block, page, digest, selectedText)`；按钮 `onPointerDown` 时如果存在选择就 `preventDefault`，保住选区（旧版写法）。
  4. `ReaderPage.handleAskBlock` 增加第 4 个参数 `selected?: string`，优先用它作 `selected_translation`（同样套 FE-READ-02 的上限）。
  5. 晶片下方加一行 `<p className="reader-pinned-text" title={quote}>「{quote}」</p>`，单行省略显示。
- **预期效果**：划选一句后点「问选句」，晶片显示「引用：第 2 页 · 段落 #5」和「观察时间」，请求体带 `selected_translation: '观察时间'`。
- **验证方法**：
  - vitest `ReaderTranslationPane.test.tsx` 新增 `it('asks about an exact DOM selection within one block and rejects cross-block selection')`。
  - Playwright 第 6 节「选句提问」用例，迁移旧版 `selectPhrase`。
- **依赖与风险**：依赖 FE-READ-01、02。风险：`selectionchange` 不能与 PdfWordLookup 冲突，两边都要先判断选区是否在自己的容器里。
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
  - 修改 `frontend/src/pages/ReaderPage.tsx`
  - 修改 `frontend/src/pages/ReaderPage.test.tsx`
  - 修改 `frontend/src/styles/views/reader-focus.css`
- **前置依赖**：FE-READ-01、FE-READ-02
- **完成判据**：
  - [ ] vitest 新用例 `asks about an exact DOM selection within one block` 通过
  - [ ] 浏览器中划选一句并点「问选句」，请求体 `selected_translation` 等于所选文本
  - [ ] 跨两个译段选择时显示「请在同一段译文内选择要提问的句子。」
- **工作量**：M

---

### FE-READ-07 · P2 · 「宽幅原文」连同页边问答一起隐藏

- **位置**：`ReaderPage.tsx:567`（`data-wide-pdf`）；`reader-bilingual.css` 中 `.reader-layout[data-wide-pdf] > .reader-chat { display: none }`
- **现象与证据**：`.reader-chat` 里同时有译文面板（`.reader-context-surface`）和问答坞（`.reader-ai-dock`），宽幅模式把两者一起隐藏。**探针 E**：点「宽幅原文」后问答输入框 `isVisible = false`。窄屏上「宽幅原文」按钮同样可见，点了以后移动端切换按钮和问答也都消失。
- **对用户的影响**：按钮提示是「收起右侧专注阅读原版 PDF」，用户以为只是收起译文，结果提问入口也没了，需要退出宽幅才能提问。
- **根因**：隐藏粒度太粗。
- **修复方案**：
  1. CSS 改为只隐藏译文面板，把问答坞改成全宽底栏：
     ```css
     .reader-layout[data-wide-pdf] { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) auto; }
     .reader-layout[data-wide-pdf] > .reader-split-divider { display: none; }
     .reader-layout[data-wide-pdf] > .reader-chat { display: contents; }
     .reader-layout[data-wide-pdf] .reader-context-surface { display: none; }
     .reader-layout[data-wide-pdf] > .reader-pane { grid-area: 1 / 1; }
     .reader-layout[data-wide-pdf] .reader-ai-dock { grid-area: 2 / 1; border-top: 1px solid var(--border); }
     .reader-layout[data-wide-pdf][data-dock-open] { grid-template-rows: minmax(0, 1fr) var(--reader-dock-size, 36%); }
     ```
  2. `≤960px` 下隐藏「宽幅原文」按钮（窄屏已有「原版 PDF / 对照译文」切换，宽幅没有意义）：给按钮加 `className="reader-tab reader-wide-toggle"`，在 `@media (max-width: 960px)` 里 `.reader-wide-toggle { display: none }`。
  3. 宽幅状态写进 localStorage `sr_reader_wide_pdf`（可选）。
- **预期效果**：宽幅模式下原文占满宽度，底部仍保留「页边问答」，可以照常提问；手机上不再出现这个按钮。
- **验证方法**：Playwright 第 6 节用例「宽幅模式仍可提问」：点「宽幅原文」后 `getByPlaceholder('问这篇论文…')` 可见并可提交。
- **依赖与风险**：要确认 `display: contents` 下 `.reader-ai-dock` 的 `hidden` 子元素和抽屉高度变量照常生效。风险中等，需要截图核对 1440 和 1024 两种宽度。
- **改动范围**：
  - 修改 `frontend/src/styles/views/reader-bilingual.css`
  - 修改 `frontend/src/pages/ReaderPage.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] 重跑探针 E：宽幅模式下问答输入框 `isVisible = true`
  - [ ] 390px 下不显示「宽幅原文」按钮
  - [ ] `npx playwright test tests/browser/controlled-reader-focus.spec.ts` 仍全部通过
- **工作量**：S

---

### FE-READ-08 · P2 · 翻页后译文区不回顶

- **位置**：`ReaderTranslationPane.tsx:737`（`.bilingual-scroll` 滚动容器）；旧版 `useEffect(() => { if (active && readingPane.current) readingPane.current.scrollTop = 0 }, [active, key])`
- **现象与证据**：新版没有任何在 `currentKey` 变化时重置 `.bilingual-scroll.scrollTop` 的逻辑。
- **对用户的影响**：在第 3 页译文读到底部，翻到第 4 页时右栏仍停在底部附近，用户要先手动滚回顶部才能从标题读起，对照也容易错位。
- **根因**：迁移遗漏。
- **修复方案**：
  ```tsx
  const scrollRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [currentKey])
  <div className="bilingual-scroll" ref={scrollRef}>
  ```
  如果切换后有钉住的块（`externalPin`），由 `scrollToBlockNode` 再滚过去，两者不冲突。
- **预期效果**：每次翻到新页，译文都从页首开始显示。
- **验证方法**：vitest 新增 `it('resets translation scroll to top when the page changes')`（jsdom 可直接断言 `scrollTop`）。
- **依赖与风险**：无
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] vitest 用例 `resets translation scroll to top when the page changes` 通过
- **工作量**：S

---

### FE-READ-09 · P2 · 在途翻译静默取消、没有指示；略读也会计费

- **位置**：`ReaderTranslationPane.tsx:387-444`（`requestTranslation` 开头 `abortRef.current?.abort()`）、`:163`（`isLoading` 只看当前页）、`:446-455`（自动跟页 450ms 防抖）
- **现象与证据**：
  1. 在第 3 页点「翻译」后滚到第 4 页，`isLoading` 变成 false，「取消」按钮和骨架屏都消失，第 3 页的请求还在跑却没有任何提示。
  2. 这时在第 4 页点「翻译」，会直接 `abort()` 第 3 页的请求。服务端有 `asyncio.shield` 在途去重，会继续算完并计费，前端却丢掉了结果。旧版会禁用按钮并提示「上一项翻译仍在进行；完成后即可翻译本页。」
  3. 自动跟页的防抖只有 450ms。用户慢速滚动略读时，每页停留超过 0.45 秒就会触发一次计费的整页翻译，而且翻到下一页时上一页请求被前端 abort（服务端仍计费）。
- **对用户的影响**：费用不可控；用户以为第 3 页没翻译，又重复点击。
- **根因**：单一 `abortRef` 加「新请求取消旧请求」的策略，没有考虑服务端不可取消。
- **修复方案**：
  1. 手动翻译**不主动取消**旧请求：如果已有在途请求且属于其他页，第 4 页的按钮禁用，并显示 `<p role="status" className="hint">第 {loadingPage} 页正在翻译，完成后即可翻译本页。<button onClick={cancelInflight}>取消第 {loadingPage} 页</button></p>`。
  2. 在 `bilingual-bar-meta` 加一个全局在途指示：`loadingKey && loadingKey !== currentKey` 时显示「第 N 页翻译中…」。
  3. 被 abort 的请求，结果仍由服务端缓存，再次请求（不带 force）会命中缓存或在途去重。这个语义在提示里说明即可。
  4. 自动跟页：防抖改为 `1500ms`，并且要求页码在这段时间内稳定；有在途请求时不触发新请求，而是排队只保留最后一页（`pendingAutoPage` ref），当前请求完成后再发。
- **预期效果**：同时最多一个翻译请求；离开在翻译的页面后有明确提示；略读不会逐页计费。
- **验证方法**：vitest 新增：
  - `it('does not abort an in-flight page when another page is requested; shows which page is busy')`
  - `it('auto-follow waits 1500ms of a stable page and queues only the latest page')`（用 fake timers）
- **依赖与风险**：如果先做了 FE-READ-05，批处理与这里共用「单在途」约束，建议合并成同一个请求层。
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
- **前置依赖**：FE-READ-03
- **完成判据**：
  - [ ] 上面两个 vitest 新用例通过
  - [ ] 浏览器中第 3 页翻译中翻到第 4 页，状态栏显示「第 3 页翻译中…」，第 4 页的「翻译」按钮不可用
- **工作量**：M

---

### FE-READ-10 · P2 · 失败重试用 force 绕过去重；429 提示重复、无倒计时；不可重试错误仍给重试

- **位置**：`ReaderTranslationPane.tsx:724-731`、`:784-791`（错误态「重试第 N 页 / 重新尝试」调用 `requestTranslation(pageLocation, { force: true })`）、`:779-781`（`建议等待约 {retryAfter} 秒后重试`）；后端 `reader_translation.py:514`、`:551`（`if not body.force:` 同时跳过缓存和 `_PAGE_INFLIGHT` 在途去重）
- **现象与证据**：
  1. 失败后重试带 `force: true`。场景：前端 105 秒超时（`translateReaderPage` 的 timeout）或网关 504，服务端其实还在算；用户点「重新尝试」后，服务端因为 force 跳过在途去重，**并行发起第二次计费调用**。
  2. 429 时 `formatHttpRecoveryMessage` 已经拼好了「请等待约 N 秒后重试。」，面板又追加一行「建议等待约 N 秒后重试。」，文案重复；按钮不禁用也没有倒计时，用户可以连点，换来更多 429。
  3. 422 `translation_no_text`（扫描页）、`translation_pdf_locked`、`translation_page_range` 这类错误是确定性的，仍显示「重新尝试」，点了必然再次失败。
  4. 自动跟页遇到 429/503/403 后静默关闭（`setAutoFollow(false)`），用户不知道原因。
- **对用户的影响**：可能重复计费；限流时连点无效；扫描页一直有「重试」的误导。
- **根因**：把「重译」（强制刷新）和「失败重试」混成同一个 force 语义。
- **修复方案**：
  1. 失败重试改为 `requestTranslation(pageLocation)`（不带 force）。服务端不会缓存失败结果，所以不需要 force；只有已经有译文时的「重译」才用 `force: true`。
  2. 删掉 `:779-781` 那行重复提示。改为倒计时：`retryAfter` 存在时记 `retryAt = Date.now() + s*1000`，按钮禁用并显示「{剩余}s 后可重试」，每秒刷新一次（`setInterval`，卸载时清理）。
  3. 用 `ApiError.retryable`（422 时为 false）和 `code` 判断：不可重试时不渲染重试按钮，改为提示「本页无法翻译：{message}」。
  4. 自动跟页被暂停时，`setErrorState` 追加 `autoPaused: true`，错误卡显示「已暂停自动跟页」。
- **预期效果**：失败重试不会重复计费；限流时按钮倒计时；扫描页明确提示无法翻译。
- **验证方法**：vitest：
  - 修改现有 `shows retry-after guidance on 429 and retries with force=true`，期望改为 `force: false`，并断言倒计时期间按钮禁用
  - 新增 `it('does not offer retry for non-retryable 422 translation_no_text')`
  - 新增 `it('announces when auto-follow is paused by rate limiting')`
- **依赖与风险**：注意 FE-READ-05 批处理的 429 退避与这里的倒计时共用同一套 `retryAfter` 解析。
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] 错误态重试请求体 `force === false`（vitest 断言）
  - [ ] 429 时页面只出现一次「秒后重试」文案，按钮倒计时期间 `disabled`
  - [ ] 422 `translation_no_text` 不渲染重试按钮
- **工作量**：S

---

### FE-READ-11 · P2 · 凭据清除后私有译文缓存不清空

- **位置**：`ReaderTranslationPane.tsx`（没有监听 `dr:credentials-cleared`）；旧版 `ReaderTranslationPanel` 的 `clearPrivateResults`；`api/client.ts:284`（`clearWorkspaceState` 会广播该事件）
- **现象与证据**：旧版收到事件后会中止请求、清空 `results`、停止批处理（旧单测 `drops previous-identity requests and completed private results on credentials change`）。新版面板和独立阅读器都不监听；ReaderPage 的 `resetReaderReference` 只清页码和区域状态，不清面板缓存。
- **对用户的影响**：共用浏览器时，A 退出或换密钥后，B 在同一个未刷新页面里仍能看到 A 的译文（私有数据）。
- **根因**：迁移遗漏。
- **修复方案**：由 FE-READ-03 的 `readerTranslationCache.ts` 在模块里监听事件并 `clearAll()`。面板里再加：
  ```ts
  useEffect(() => {
    const onCleared = () => { cancelInflight(); setErrorState(null); setPinned(null); setAutoFollow(false) }
    window.addEventListener('dr:credentials-cleared', onCleared)
    return () => window.removeEventListener('dr:credentials-cleared', onCleared)
  }, [cancelInflight])
  ```
- **预期效果**：清除凭据后，右栏立即回到「待翻译」状态，在途请求被中止。
- **验证方法**：把旧用例迁移到新增的 `it('drops in-flight requests and cached private translations on dr:credentials-cleared')`。
- **依赖与风险**：依赖 FE-READ-03。
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/lib/readerTranslationCache.ts`（FE-READ-03 新增的文件）
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
- **前置依赖**：FE-READ-03
- **完成判据**：
  - [ ] vitest 用例 `drops in-flight requests and cached private translations on dr:credentials-cleared` 通过
- **工作量**：S

---

### FE-READ-12 · P2 · 暗色主题原页纯白；柔光入口与生效范围不对

- **位置**：`ReaderTranslationPane.tsx:72-77`（`initialSoftGlare` 只在 sepia 主题下默认开启）、`:199-211`（`data-pdf-soft-glare` 只在面板挂载期间投射到 root，卸载时删除）；`tokens.css:155/311/452`（定义了 `--pdf-page-filter`，但全仓没有 `var(--pdf-page-filter)` 的使用处）；`dialogue.css`（`.pdf-page { background:#ffffff }`）；`UploadedPdfReader.tsx:237`（`showTranslation && <ReaderTranslationPane/>`）
- **现象与证据**：**探针 F**：dark 主题下 `.pdf-page` 背景是 `rgb(255,255,255)`，canvas `filter: none`，`data-pdf-soft-glare = null`。独立阅读器点「收起译文」后面板卸载，`delete root.dataset.pdfSoftGlare`，柔光随之消失，而「阅读光学」入口只在面板里，用户无法在纯 PDF 模式下再打开。
- **对用户的影响**：「黑曜暗室」主题下左侧原页是整块纯白，夜间长时间阅读刺眼；这正是自述要解决的「白灯泡」问题，默认却没有生效。
- **根因**：柔光状态归属于译文面板，没有归属于阅读器外壳；主题令牌定义了却没有被消费。
- **修复方案**：
  1. 新增 `frontend/src/hooks/useReaderOptics.ts`，把 `paperTheme / readingDensity / pdfSoftGlare / focusSpotlight` 的状态、localStorage 读写和 root 投射从面板里搬出来；由**阅读器外壳**（ReaderPage 的 `ReaderWorkspace`、UploadedPdfReader）调用，通过 props 传给面板和光学浮层。
  2. 默认值：`initialSoftGlare = stored ?? (theme !== 'light')`，即 sepia 和 dark 默认开启。
  3. 让令牌真正生效（只读审查，建议放进 `reader-bilingual.css` 的 views 层）：
     ```css
     .pdf-page-shell canvas, .pdf-crop-canvas { filter: var(--pdf-page-filter, none); }
     ```
     原有 `[data-pdf-soft-glare]` 规则保留并覆盖它。
  4. 把「阅读光学」按钮也放进独立阅读器 header，以及 ReaderPage 的 `reader-tabs`，收起译文后仍然可用。
- **预期效果**：切到黑曜主题后，原页自动降亮、降对比；收起译文后柔光保持；光学设置随时可调。
- **验证方法**：
  - vitest 新增 `frontend/src/hooks/useReaderOptics.test.ts`：dark 主题且无存储时 `pdfSoftGlare === true`；外壳卸载时才清除 root 属性。
  - Playwright（重跑探针 F 的断言）：dark 下 canvas `filter` 不为 `none`。
- **依赖与风险**：改动面中等，面板 props 会变。注意保持 `useTheme` 的 MutationObserver 同步逻辑不变。
- **改动范围**：
  - 新增 `frontend/src/hooks/useReaderOptics.ts`
  - 新增 `frontend/src/hooks/useReaderOptics.test.ts`
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
  - 修改 `frontend/src/components/UploadedPdfReader.tsx`
  - 修改 `frontend/src/pages/ReaderPage.tsx`
  - 修改 `frontend/src/styles/views/reader-bilingual.css`
- **前置依赖**：FE-READ-04（同一 props 区域）
- **完成判据**：
  - [ ] `npx vitest run src/hooks/useReaderOptics.test.ts` 通过
  - [ ] dark 主题下 `.pdf-page canvas` 的计算 `filter` 不为 `none`
  - [ ] 独立阅读器「收起译文」后 `html[data-pdf-soft-glare]` 仍存在，「阅读光学」按钮仍可见
- **工作量**：M

---

### FE-READ-13 · P2 · 拖中缝或改窗口时整份 PDF 与裁图高频重渲染

- **位置**：`PdfViewer.tsx:434-452`（ResizeObserver，宽度变化超过 3px 就 `setWidth`，然后 fitScale 变化，所有可见页 `useEffect` 取消并重渲染，`PdfSelectableText` 也重建）；`PdfRegionCrop.tsx:36-44`（超过 4px 就 `setContainerWidth`，然后整块裁图重渲染）；`UploadedPdfReader.tsx:269-278` 和 `ReaderPage.tsx` 拖拽时逐帧改 `--reader-split-left`
- **现象与证据**：拖动中缝的每一帧都改变左右栏宽度，fit-width 模式下 `scale` 随之变化。可见页（加上 800px 预渲染边距，通常 2–4 页）每 3px 就做一次 `page.render` 取消和重启，右栏所有裁图每 4px 重渲染一次。`docs/FRONTEND_UPGRADE_PLAN.md` 第 166 行自述「ResizeObserver 宽度变更 120ms 防抖」，代码里没有。
- **对用户的影响**：拖动中缝时卡顿、风扇转，低配笔记本上拖拽掉帧明显，文字层也会跟着闪。
- **根因**：用阈值代替了防抖。
- **修复方案**：
  1. `PdfViewer` 的 `measure` 加尾随防抖：
     ```ts
     let timer: number | undefined
     const schedule = () => { window.clearTimeout(timer); timer = window.setTimeout(measure, 120) }
     measure()
     const observer = new ResizeObserver(schedule)
     return () => { observer.disconnect(); window.clearTimeout(timer) }
     ```
  2. 拖拽期间冻结 fit：父组件在 `pointerdown` 时给 `.reader-layout` 加 `data-resizing`，`pointerup` 时去掉；`PdfViewer` 读 `scroller.closest('[data-resizing]')`，存在时跳过 `setWidth`，`pointerup` 后由防抖统一测量一次。canvas 本身是 `width:100%`，拖拽中只做 CSS 拉伸，不重新光栅化。
  3. `PdfRegionCrop` 同样做 150ms 尾随防抖。
- **预期效果**：拖动中缝时页面平滑缩放，松手约 120ms 后清晰重绘一次。
- **验证方法**：vitest `PdfViewer.test.tsx` 新增 `it('debounces fit-width re-measure so a burst of resizes renders once')`：mock `ResizeObserver` 连续回调 10 次，`advanceTimersByTime(120)` 后断言 `page.render` 每页只调用 1 次。
- **依赖与风险**：注意 `PdfViewer.test.tsx` 现有「抽屉改变视口后引文居中」用例依赖 `height` 和 `width` 的测量时机，需要在测试里推进 fake timers。
- **改动范围**：
  - 修改 `frontend/src/components/PdfViewer.tsx`
  - 修改 `frontend/src/components/PdfViewer.test.tsx`
  - 修改 `frontend/src/components/PdfRegionCrop.tsx`
  - 修改 `frontend/src/components/UploadedPdfReader.tsx`
  - 修改 `frontend/src/pages/ReaderPage.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] vitest 用例 `debounces fit-width re-measure` 通过，`PdfViewer.test.tsx` 原有 14 个用例仍通过
  - [ ] 拖动中缝期间 Performance 面板里 `render` 调用只在松手后出现
- **工作量**：M

---

### FE-READ-14 · P2 · PdfRegionCrop 每个裁图做一次整页光栅化

- **位置**：`PdfRegionCrop.tsx:73-123`
- **现象与证据**：每个裁图都执行 `doc.getPage(page)`，再用 `page.render({ viewport: 整页, transform: 平移 })` 画进只有裁剪区域大小的画布。pdf.js 仍会执行整页的绘制指令（只是画在画布外的部分被裁掉）。一页有 8 个公式时就是 8 次整页绘制，加上左侧本页的渲染一共 9 次；`containerWidth` 或 `visible` 变化时全部重来。
- **对用户的影响**：公式密集的推导页（高光谱重建论文很常见）翻译完成后，右栏裁图要好几秒才陆续出现，滚动也会卡。
- **根因**：没有复用同一页同一缩放下的位图。
- **修复方案**：
  1. 新增 `frontend/src/lib/pdfPageBitmap.ts`：按 `(doc, page, scale)` 缓存一张整页离屏位图，用 `Promise` 去重，LRU 保留 6 页，`doc` 销毁时清理（`WeakMap<PDFDocumentProxy, Map<…>>`）。
  2. `PdfRegionCrop` 改为 `const bitmap = await getPageBitmap(doc, page, cssScale * dpr)`，然后 `ctx.drawImage(bitmap, cropX*dpr, cropY*dpr, cropW*dpr, cropH*dpr, 0, 0, w, h)`。
  3. 同一页的裁图统一用这一页里最大的 `cssScale`，保证缓存能命中。
- **预期效果**：一页 8 个公式只做 1 次整页光栅化，裁图几乎同时出现。
- **验证方法**：vitest 新增 `frontend/src/lib/pdfPageBitmap.test.ts`：同一页、同一 scale 并发请求 8 次，`page.render` 只调用 1 次。
- **依赖与风险**：离屏位图会占内存，需要限制总像素（例如每张不超过 16MP，最多 6 张）。
- **改动范围**：
  - 新增 `frontend/src/lib/pdfPageBitmap.ts`
  - 新增 `frontend/src/lib/pdfPageBitmap.test.ts`
  - 修改 `frontend/src/components/PdfRegionCrop.tsx`
- **前置依赖**：无（可与 FE-READ-13 并行，但两者都改 `PdfRegionCrop.tsx`，建议同一 agent 做）
- **完成判据**：
  - [ ] `npx vitest run src/lib/pdfPageBitmap.test.ts` 通过
  - [ ] Playwright 现有用例里 `.pdf-crop-canvas` 宽度仍大于 100
- **工作量**：M

---

### FE-READ-15 · P2 · 无障碍：灯箱焦点、译段标签、嵌套交互

- **位置**：`ReaderTranslationPane.tsx:1070-1106`（灯箱）、`:901-918`（译段 `role="button"` + `aria-label="定位第 N 页正文块 k"`）
- **现象与证据**：
  1. 灯箱声明了 `role="dialog" aria-modal="true"`，但打开时焦点不移进去，Tab 能跑到背后的页面，关闭后焦点也不回到「放大查看」按钮。项目里已有 `hooks/useFocusTrap.ts`，没有用上。
  2. 译段容器用 `aria-label` 覆盖了全部内容，读屏用户 Tab 到译段时只听到「定位第 1 页正文块 2」，听不到译文本身。
  3. `role="button"` 里面又嵌了按钮，违反 ARIA 规则（不能嵌套交互元素），读屏会把内部按钮读乱。
- **对用户的影响**：读屏和键盘用户基本无法使用右栏。
- **根因**：把「可点击的卡片」直接做成了按钮语义。
- **修复方案**：
  1. 译段容器改为 `<article tabIndex={-1} aria-labelledby={textId} data-block-index>`，去掉 `role="button"` 和 `aria-label`；「定位」动作交给工具条里已有的「定位」按钮（它本来就存在）；鼠标点击容器仍然钉住（保留 `onClick`，与 FE-READ-04 的 `reveal=false` 一致）。J/K 导航时 `node.focus({ preventScroll: true })`，让焦点跟随。
  2. 工具条按钮在 `:focus-visible` 时一直可见（CSS 已有 `:focus-within`，确认即可）。
  3. 灯箱接入 `useFocusTrap(dialogRef, { active: Boolean(inspectBlock), onEscape: close, returnFocus: true })`（按现有 hook 的签名调整）；打开时聚焦关闭按钮。
- **预期效果**：读屏 Tab 到每段能读出译文；灯箱打开后焦点在里面，关闭后回到原按钮。
- **验证方法**：vitest：
  - `it('lightbox traps focus and restores it to the inspect button')`
  - `it('translated blocks expose their text, not a locate label, to assistive tech')`：断言 `getByRole('article', { name: /首先写明/ })`
  - 可选：Playwright 里加 `@axe-core/playwright`，扫描 `.bilingual-pane` 无 `nested-interactive` 违规（需要新依赖，先确认）
- **依赖与风险**：与 FE-READ-01 改的是同一处，建议 01 先做，这里接着重构。注意 Playwright 现有选择器 `getByRole('button', { name: /定位第 1 页正文块 2/ })`（`controlled-reader-focus.spec.ts`）需要同步改成工具条的「定位」按钮。
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
  - 修改 `frontend/src/styles/views/reader-bilingual.css`
  - 修改 `frontend/tests/browser/controlled-reader-focus.spec.ts`
- **前置依赖**：FE-READ-01、FE-READ-04
- **完成判据**：
  - [ ] 上面两个 vitest 新用例通过
  - [ ] `npx playwright test tests/browser/controlled-reader-focus.spec.ts` 通过（选择器已更新）
  - [ ] 译段容器不再有 `role="button"`
- **工作量**：M

---

### FE-READ-16 · P2 · 独立阅读器「转入深度精读与问答」只是返回

- **位置**：`frontend/src/pages/NewResearchPage.tsx:608-609`（`<UploadedPdfReader … onSelect onBack />`，没有传 `onStartDeepRead`）；`UploadedPdfReader.tsx:115-124`（回退逻辑：`onBack()` 后 60ms 聚焦 `#query`）
- **现象与证据**：按钮 `title` 写的是「携当前已上传 PDF 转入文献精读立项与问答工作台」，实际行为只是返回上传页并聚焦输入框，不会建任务，也不带页码和选段。自述「独立阅读器一键转精读问答」与实际不符。
- **对用户的影响**：用户以为会直接进入能问答的精读工作台，结果回到原页面还得自己点「开始论文精读」，然后等任务完成才能进入 ReaderPage，体验割裂。
- **根因**：回调没有接上。
- **修复方案**（二选一，需产品确认）：
  - **方案 A（诚实文案，S）**：按钮文案改为「返回并开始论文精读」，`title` 改为「返回上传页，用这份 PDF 新建论文精读任务（需要等导入完成后才能问答）」，并且滚动到「开始论文精读」按钮并聚焦它，而不是聚焦 `#query`。
  - **方案 B（一键建任务，M）**：`NewResearchPage` 传入 `onStartDeepRead={(id) => { showUploadedPaper(null, true); submitPaperRead({ attachments: [{ id }] }) }}`，复用页面现有的「开始论文精读」提交函数（只读审查未定位具体函数名，接力 agent 需要在 `NewResearchPage.tsx` 里找到 `start` 按钮的 onClick 并抽出来），提交成功后跳转任务页。
- **预期效果**：按钮做的事与文案一致。
- **验证方法**：在 Playwright `controlled-reader-focus.spec.ts` 的上传用例里补一步：点按钮后断言（A）`开始论文精读` 按钮获得焦点，或（B）`/api/runs` 收到 `{template:'paperRead', attachments:[{id}]}`。
- **依赖与风险**：方案 B 会触发建任务和计费，需要防止重复点击。
- **改动范围**：
  - 修改 `frontend/src/components/UploadedPdfReader.tsx`
  - 修改 `frontend/src/components/UploadedPdfReader.test.tsx`
  - 修改 `frontend/src/pages/NewResearchPage.tsx`（仅方案 B）
  - 修改 `frontend/tests/browser/controlled-reader-focus.spec.ts`
- **前置依赖**：无
- **完成判据**：
  - [ ] `npx vitest run src/components/UploadedPdfReader.test.tsx` 通过，含新用例 `transfer button does what its label says`
  - [ ] Playwright 上传用例的新断言通过
- **工作量**：S（A）/ M（B）

---

### FE-READ-17 · P2 · 窄屏「对照译文」视图里无法翻页

- **位置**：`ReaderTranslationPane.tsx:521-533`（顶栏只显示「第 N / M 页」，没有翻页控件）；`PdfViewer.tsx`（没有对外的「跳到第 N 页」接口）
- **现象与证据**：窄屏切到译文视图后 PDF 被 `display:none`，页码只能靠 PDF 滚动驱动。想读下一页的译文，必须切回 PDF、滚动、再切回来。
- **对用户的影响**：手机上没法连续读译文。
- **根因**：页码来源只有 PDF 滚动。
- **修复方案**：
  1. `PdfViewer` 加 prop `goToPage?: { page: number; token: number } | null`，用 `useLayoutEffect` 根据 `pageRefs` 把 scroller 滚到对应页顶部（复用 `fallbackPage` 的滚动逻辑）。PDF 隐藏时 `getBoundingClientRect` 为 0，需要在 PDF 可见时再执行；或者直接用 `pageRefs[n].offsetTop` 计算 `scrollTop`，`offsetTop` 在 `display:none` 下也是 0，所以要把待跳页存进 `pendingGoTo` ref，等 ResizeObserver 检测到宽度恢复后再执行。
  2. 更简单的做法：`usePdfPageLocation` 提供一个「虚拟页码」覆盖。面板发出 `onRequestPage(n)`，父级把 `pdfLocation` 先改成 `{ page: n, total, sourceSha256 }`（sha 不变），同时设置 `goToPage`，等 PDF 再次可见时滚过去。
  3. 面板顶栏加「上一页 / 下一页」两个 `btn-ghost btn-xs` 按钮（lucide `chevron-left / chevron-right`，通过 AppIcon），首页和末页时禁用。
- **预期效果**：窄屏在译文视图里点「下一页」直接看到下一页译文（或它的待译卡片），切回 PDF 时已在对应页。
- **验证方法**：Playwright 第 6 节「移动端译文视图」用例：在译文视图点「下一页」，`第 2 / 2 页` 可见，切回 PDF 时第 2 页在视口中央。
- **依赖与风险**：要确认页码变化后 FE-READ-08 的回顶逻辑、自动跟页逻辑都按新页执行。风险中等。
- **改动范围**：
  - 修改 `frontend/src/components/PdfViewer.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/pages/ReaderPage.tsx`
  - 修改 `frontend/src/components/UploadedPdfReader.tsx`
  - 修改 `frontend/src/components/PdfViewer.test.tsx`
- **前置依赖**：FE-READ-04、FE-READ-13（都改 PdfViewer 或父组件）
- **完成判据**：
  - [ ] vitest `PdfViewer.test.tsx` 新增 `it('scrolls to a requested page once the viewer becomes visible')` 通过
  - [ ] 390px 下译文视图点「下一页」，页码变为 2
- **工作量**：M

---

### FE-READ-18 · P2 · 旋转页坐标未验证（PLAUSIBLE）

- **位置**：前端 `PdfViewer.tsx:274-286`（`.pdf-sync-box` 按页面百分比定位）、`PdfRegionCrop.tsx:77-88`（按 `getViewport({scale})` 的宽高取比例）；后端 `translation_page.py:222-262`（`_page_viewport` 按旋转后的 cropbox 宽高做归一化）
- **现象与证据**：pdf.js 的 `getViewport` 会应用 `/Rotate`；后端归一化使用旋转后的 `page.rect` 宽高，但 `get_text('dict')` 返回的坐标是否已经在旋转后的坐标系里，取决于 PyMuPDF 的行为，代码里没有显式的 `rotation_matrix` 换算。现有测试 `tests/test_wave1b_reader_layout_and_translation.py:214` 只覆盖 `rotation=0`，前端也没有旋转页用例。
- **对用户的影响**：如果坐标系不一致，补充材料里常见的横排大表（/Rotate 90）的同步框和裁图会错位，裁出空白或别的区域。
- **根因**：缺少端到端验证。
- **修复方案**：
  1. 先补测试再判断：后端加一个 `/Rotate 90` 的合成 PDF 用例，断言表格块 box 落在横排后的表格区域；前端在 Playwright 夹具里加一个旋转页，断言 `.pdf-sync-box` 的包围盒与表格文字层 span 的包围盒有重叠。
  2. 如果后端坐标确实是未旋转坐标，由后端在 `_norm_box` 之前用 `page.rotation_matrix` 换算（属于后端改动，由后端审查报告接手）。前端不要做补偿，以免双重换算。
- **预期效果**：横排表格的同步框和裁图准确。
- **验证方法**：见修复方案第 1 步。
- **依赖与风险**：需要后端审查报告确认（后端审查若有「版面坐标 / rotation」条目，填其 BE- 编号）。
- **改动范围**：
  - 新增 `frontend/tests/browser/controlled-reader-rotation.spec.ts`
  - （后端测试与修复由后端条目负责，不在本条范围内）
- **前置依赖**：后端对应 BE- 条目（如有）
- **完成判据**：
  - [ ] `npx playwright test tests/browser/controlled-reader-rotation.spec.ts` 通过：旋转页上同步框与文字层重叠率大于 50%
- **工作量**：M

---

### FE-READ-19 · P3 · 聚光模式闪动与对比度

- **位置**：`ReaderTranslationPane.tsx:506-511`（`activeSpotlightOnSheet` 在 `externalHoverIndex !== null` 时为真）；`reader-bilingual.css:702-704`（`opacity: 0.44`）
- **现象与证据**：开启聚光且没有钉住段落时，鼠标在左侧 PDF 上移动，每进出一个块的命中区域，右栏就整体在「全部 0.44 透明度」和「全部正常」之间切换一次。0.44 透明度叠加暗色主题的 `--text`，对比度大约只有 3:1（PLAUSIBLE，未实测）。
- **对用户的影响**：右栏闪动分散注意力，弱化段落难以辨认。
- **修复方案**：
  1. 聚光只由钉住的段落驱动：`activeSpotlightOnSheet = focusSpotlight && pinned?.key === currentKey`，左侧悬停只给对应段加 `is-linked-hover`，不触发整体变暗。
  2. 弱化改为 `opacity: 0.6`，或者改 `color: var(--text-3)` 并保证 4.5:1；暗色主题单独设置。
- **预期效果**：聚光稳定，不闪；弱化段落仍可读。
- **验证方法**：vitest 新增 `it('PDF hover alone does not activate spotlight dimming')`。
- **依赖与风险**：无
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/styles/views/reader-bilingual.css`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] vitest 用例 `PDF hover alone does not activate spotlight dimming` 通过
- **工作量**：S

---

### FE-READ-20 · P3 · 返回结果未校验页码与版本

- **位置**：`ReaderTranslationPane.tsx:400-421`
- **现象与证据**：旧版拒绝 `reply.page !== page || reply.source_sha256 !== sha` 以及格式不合法的返回（提示「返回的译文不完整，或与这份原文的页码、版本不符，未显示。」）。新版直接按请求的 key 写入缓存。
- **对用户的影响**：极端情况下（代理缓存或后端 bug），会把错页译文显示在当前页。概率低，但这是「来源版本冲突」这道硬安全门在前端的最后一道检查。
- **修复方案**：
  ```ts
  if (result.page !== target.page || result.source_sha256 !== target.sourceSha256 || !Array.isArray(result.blocks)) {
    throw new Error('返回的译文与这份原文的页码或版本不符，未显示。')
  }
  ```
- **验证方法**：vitest 新增 `it('rejects a reply whose page or source digest does not match the request')`。
- **依赖与风险**：无
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] vitest 用例 `rejects a reply whose page or source digest does not match` 通过
- **工作量**：S

---

### FE-READ-21 · P3 · 非 PDF 视图也显示宽度分隔条

- **位置**：`ReaderPage.tsx:284`（`const showSplitSpine = !widePdf`，没有用 `pdfFocus` 限定）、`:824`（`aria-label="调整原文与译文宽度比例"`）
- **现象与证据**：在「精读报告」「阅读导览」、无 PDF 文档、只读角色下，右栏都不是译文，却仍然渲染分隔条，标签也写着「原文与译文」。
- **修复方案**：`const showSplitSpine = pdfFocus && !widePdf`；非 PDF 视图回退到旧网格。如果仍希望可调宽，就把 `aria-label` 改为「调整左右栏宽度」。
- **验证方法**：vitest `ReaderPage.test.tsx` 新增 `it('renders the split separator only in the PDF bilingual view')`。
- **依赖与风险**：注意非 PDF 视图回到旧网格时的列宽，需要截图核对。
- **改动范围**：
  - 修改 `frontend/src/pages/ReaderPage.tsx`
  - 修改 `frontend/src/pages/ReaderPage.test.tsx`
- **前置依赖**：FE-READ-07（同一片 layout 代码）
- **完成判据**：
  - [ ] vitest 用例 `renders the split separator only in the PDF bilingual view` 通过
- **工作量**：S

---

### FE-READ-22 · P3 · 段落编号含标题/图表；只读文案不可达

- **位置**：`ReaderPage.tsx:1131`（`#{activePassage.paragraph_index + 1}`，`paragraph_index` 是 block.index，包含标题、公式、图表）；`ReaderTranslationPane.tsx:871-873`（只读文案）；`ReaderPage.tsx:282`（只读角色 `pdfFocus=false`，面板和划词都不渲染）
- **现象与证据**：晶片显示「段落 #7」，但用户数正文第 7 段时数不到这里。只读角色在 ReaderPage 里既没有译文面板也没有划词（`enableWordLookup={showBilingualPane}`），所以面板里「可自由阅读原版 PDF 与离线划词」的文案永远不会出现；`allowModelExplain={access?.role !== 'reader'}` 在 ReaderPage 里也是死分支。
- **修复方案**：
  1. 晶片按类型显示：「引用：第 2 页 · 正文第 3 段」。前端按同类块计数：`const ordinal = blocks.filter(b => b.kind === block.kind && b.index <= block.index).length`，在 `handleAskBlock` 时一并存入 `selectedPassage.ordinal`。请求体仍发 `paragraph_index = block.index`，契约不变。
  2. 只读角色：`enableWordLookup={Boolean(current?.pdf) && pane === 'pdf'}`，让只读用户也能用本地查词（`allowModelExplain=false` 已经能阻止模型调用）。
- **验证方法**：vitest `ReaderPage.test.tsx` 新增 `it('chip shows a per-kind ordinal while sending the raw block index')` 和 `it('reader role still gets offline word lookup without model explain')`。
- **依赖与风险**：依赖 FE-READ-02（同一函数）。
- **改动范围**：
  - 修改 `frontend/src/pages/ReaderPage.tsx`
  - 修改 `frontend/src/pages/ReaderPage.test.tsx`
- **前置依赖**：FE-READ-02
- **完成判据**：
  - [ ] 上面两个 vitest 用例通过
- **工作量**：S

---

### FE-READ-23 · P3 · 聚光开关在 setState updater 里做副作用（PLAUSIBLE）

- **位置**：`ReaderTranslationPane.tsx:344-358`
- **现象与证据**：`setFocusSpotlight((prev) => { …writeStoredString…; pinBlock(…) /* 内部调用父级 onBlockPin → setPinRegion */; return next })`。updater 应该是纯函数：在 StrictMode 或并发渲染下可能执行两次，或在渲染阶段执行，进而触发「Cannot update a component while rendering a different component」警告，`pinTokenRef` 也会被加两次。
- **修复方案**：
  ```ts
  const toggleFocusSpotlight = useCallback(() => {
    const next = !focusSpotlight
    setFocusSpotlight(next)
    writeStoredString(SPOTLIGHT_STORAGE_KEY, String(next))
    if (next && currentTranslation?.blocks.length && (!pinned || pinned.key !== currentKey)) pinBlock(currentTranslation.blocks[0])
  }, [focusSpotlight, currentTranslation, currentKey, pinned, pinBlock])
  ```
  如果 FE-READ-12 已把状态移进 `useReaderOptics`，就在那里实现。
- **验证方法**：vitest 用 `<StrictMode>` 包一层，开聚光后断言 `onBlockPin` 只调用 1 次。
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
- **前置依赖**：FE-READ-12（如已执行）
- **完成判据**：
  - [ ] StrictMode 下开聚光，`onBlockPin` 调用次数为 1
- **工作量**：S

---

### FE-READ-24 · P3 · 查词卡位置冻结

- **位置**：`PdfWordLookup.tsx:182-191`（只在 `selectionchange` 时计算 `anchor`）、`:211-216`（滚动超过 120px 才关闭）
- **现象与证据**：选中单词后滚动 0–120px，卡片停在原来的位置，单词已经移开；缩放（+/-）时也不重新计算位置。
- **修复方案**：在 `onScroll` 里，滚动量没超过 120px 时用 `requestAnimationFrame` 重新计算：`const sel = getSelection(); if (sel?.rangeCount) setSelection(p => p && { ...p, anchor: computeAnchorPlacement(sel.getRangeAt(0), scrollerEl) })`；如果卡片已钉住（选区可能已折叠），就在钉住时保存 `range.cloneRange()`，之后用它重算。
- **验证方法**：vitest `PdfWordLookup.test.tsx` 新增 `it('re-anchors the card while scrolling within the dismiss threshold')`。
- **改动范围**：
  - 修改 `frontend/src/components/PdfWordLookup.tsx`
  - 修改 `frontend/src/components/PdfWordLookup.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] vitest 用例 `re-anchors the card while scrolling within the dismiss threshold` 通过
- **工作量**：S

---

## 5. 旧阅读器 → 新阅读器功能对照表

| 功能 | 旧实现位置（HEAD） | 新实现位置 | 状态 |
|---|---|---|---|
| 单页显式翻译（不自动调用） | `ReaderTranslationPanel.translate()` | `ReaderTranslationPane.requestTranslation` | 增强（版面保真：公式/图表裁图、双语模式） |
| 翻译全文批处理（暂停/继续/停止、跳过、429 退避） | `ReaderTranslationPanel.runBatch` 等 | 无 | **丢失**（FE-READ-05） |
| 单一在途请求互斥与提示 | `flight` + 「上一项翻译仍在进行…」 | `abortRef` 静默取消 | **退化**（FE-READ-09） |
| 迟到回包只归属请求页 | `requestPage` `flight.current !== request` | 按请求 key 写缓存 | 保留 |
| 返回结果校验 page / sha / 格式 | `requestPage` 校验 | 无 | **丢失**（FE-READ-20） |
| 凭据清除时清空私有译文 | `clearPrivateResults` | 无 | **丢失**（FE-READ-11） |
| 切到报告时保留译文 | 组件常驻，`active=false` 时 return null | 条件卸载 | **丢失**（FE-READ-03） |
| 翻页时译文区回顶 | `readingPane.scrollTop = 0` | 无 | **丢失**（FE-READ-08） |
| 每段「问 AI」 | `ReaderTranslationPassages` | 段工具条「提问」 | 保留但**退化**（键盘不可用 FE-READ-01，超长 422 FE-READ-02） |
| 选句「问选句」+ 跨段报错 + 1000 字保护 | `ReaderTranslationPassages.readSelection` | 无 | **丢失**（FE-READ-06） |
| 问答坞显示所选引文「…」 | `reader-pinned-text` | 晶片只显示页码和段号 | **退化**（FE-READ-06） |
| 清除选段 | `ReaderDockBar onUnpin`（「清除选段」） | 晶片的 × 按钮 | 保留 |
| 页范围问答绑定可见页 + sha | `usePdfTranslationLocation` | `usePdfPageLocation`（同一实现改名） | 保留 |
| 移动端原文 / 译文切换 | `ReaderViewSwitch`（查看原文/查看译文） | `.reader-mobile-switch`（原版 PDF/对照译文） | 保留但**退化**（点段即跳回 FE-READ-04；译文视图不能翻页 FE-READ-17） |
| 划词本地查词 | `PdfWordLookup`（流内） | `PdfWordLookup`（就近锚定、关闭、Esc、换页关闭） | 增强（位置冻结 FE-READ-24） |
| 划词「按语境译本句」 | 仅在未收录时 | 收录与未收录都可点 | 增强 |
| 左右坐标双向联动 | 无 | `pdf-sync-box` + `hitTestBlock` | 新增 |
| 公式/图表原页裁图 + 放大 | 无 | `PdfRegionCrop` + 灯箱 | 新增（性能 FE-READ-14，无障碍 FE-READ-15） |
| 可拖拽中缝 | 无 | `.reader-split-divider` | 新增（重渲染 FE-READ-13） |
| 宽幅原文 | 无 | `widePdf` | 新增（隐藏问答 FE-READ-07） |
| 阅读光学（色温/密度/柔光/聚光） | 无 | 面板内浮层 | 新增（暗色默认不生效 FE-READ-12；聚光闪动 FE-READ-19） |
| 自动跟页 | 无（旧版明确「翻页不会自动翻译」） | 默认关的开关 | 新增（计费风险 FE-READ-09） |
| PDF 缩放快捷键 +/-/0 | 无 | `PdfViewer onKeyDown` | 新增 |
| 独立阅读器转精读 | 无 | 按钮存在，但只是返回 | 名不副实（FE-READ-16） |

---

## 6. 被删浏览器回归的覆盖缺口

旧 `controlled-reader-translation.spec.ts` 共 7 组场景（9 个用例，含参数化），与新 `controlled-reader-focus.spec.ts`（5 个用例）对照：

| # | 旧场景 | 新 spec 覆盖 | 缺口 |
|---|---|---|---|
| 1 | 先上传，再选双栏阅读或建精读任务（1440/390），**在独立阅读器里实际翻译并显示** | 部分：上传、打开、查词、建任务都覆盖了，但**不点翻译** | `/api/reader/uploads/{id}/translation` 端点的请求体与渲染没有浏览器覆盖 |
| 2 | 多份上传切换真实来源；刷新后只重开选中的 PDF；译文不串档 | **无** | 多文档切换、刷新恢复、跨文档译文隔离 |
| 3 | 滚走之后，迟到的翻译回包不能替换当前页 | **无** | 迟到回包竞态（新代码按 key 写缓存，大概率正确，但没有回归保护） |
| 4 | 默认双栏下问答坞折叠、不调用模型（1440 light / **390 dark**） | 部分：1440 不调用模型 + 坞展开几何 | 暗色主题、390 下译文视图 |
| 5 | 桌面展开坞并翻译时两栏几何不变；坞**键盘 ArrowUp → aria-valuenow 41**；「放大对话」；回到已译页**不重复请求** | 部分：坞展开几何 + 位图哈希不变 | 坞键盘调节、放大对话、已译页缓存命中（正对 FE-READ-03） |
| 6 | 钉住选段 + 在途回答保持原页；**reader_context 精确断言**（paragraph_index、layout_sha256、selected_translation） | **无**（只有 jsdom 的 `ReaderPage.test.tsx` 断言晶片上下文） | 真实流式问答 + 块引用上下文的端到端；选句（FE-READ-06） |
| 7 | 触屏：原文与译文共用抽屉、页码、草稿；移动端「问 AI：第 5 段」；清除选段 | 部分：移动端只在 PDF 视图提问 | **从未切到「对照译文」视图**；移动端块提问；点段跳视图（FE-READ-04） |

**建议新增 spec**：`frontend/tests/browser/controlled-reader-bilingual.spec.ts`，复用 `controlled-reader-focus.spec.ts` 的 `notebookPdf / openFocusedReader / viewPage`（建议把这三个函数抽到 `tests/browser/readerFixtures.ts`），覆盖：

1. `uploaded reader translates a page via /api/reader/uploads/{id}/translation and renders blocks`（场景 1）
2. `switching between uploaded PDFs never shows the previous document's translation; reload reopens the selected PDF`（场景 2）
3. `a late translation reply after scrolling does not replace the visible page`（场景 3，用 `delayPageTwo` Promise）
4. `report tab round trip keeps translated pages without another request`（场景 5 和 FE-READ-03）
5. `dock keyboard resize and enlarge keep the PDF bitmap unchanged`（场景 5）
6. `block ask via keyboard sends paragraph_index + layout_sha256, and selected_translation only when <= 1000 code points`（场景 6、FE-READ-01、FE-READ-02）
7. `exact sentence selection asks with selected_translation`（场景 6、FE-READ-06，FE-READ-06 完成后启用）
8. `touchscreen: translation view keeps reading after tapping a block; locate reveals the PDF; next page works`（场景 7、FE-READ-04、FE-READ-17）
9. `dark theme: PDF page is soft-glared by default`（场景 4、FE-READ-12）
10. `wide PDF mode still allows asking`（FE-READ-07）

探针脚本 `D:\Cursor-edit\Project_test\_review_tmp\pw\reader.probe.ts` 里的 A–F 可以直接作为 4、6、8、9、10 的起点（断言需要改成修复后的期望）。

---

## 7. 精读用户旅程走查

| 步骤 | 当前体验 | 问题 |
|---|---|---|
| **上传** | 首页选论文精读，上传 PDF 后出现「开始论文精读」和「双栏精读（免建任务）」。文案清楚，免建任务不计费。 | 独立阅读器「转入深度精读与问答」名不副实（FE-READ-16） |
| **阅读** | PDF.js 渲染，有下载进度和解析超时重试；单页失败有「重试这一页」；+/-/0 缩放；中缝可拖、可键盘调、双击复位。 | 拖拽卡顿（FE-READ-13）；暗色下原页纯白（FE-READ-12）；首次进入没有「怎么用」的引导，只有右栏空态卡片里的三条特性说明，缺少「划词查词 / 点段落定位 / J·K 逐段」的操作提示（可在空态卡片的 `bilingual-feature-list` 里补一句操作说明，非独立问题） |
| **翻译** | 右栏空态卡片引导「翻译第 N 页」；骨架屏；可取消；纯译文/双语；公式图表裁图；已缓存标签。 | 没有翻译全文（FE-READ-05）；翻页不回顶（FE-READ-08）；在途请求静默取消、略读计费（FE-READ-09）；失败重试重复计费、429 文案重复、扫描页仍可重试（FE-READ-10）；切报告丢译文（FE-READ-03）；窄屏点段跳视图、不能翻页（FE-READ-04、FE-READ-17） |
| **查词** | 双击或划选英文词，卡片就近出现，本地词表优先，可显式「按语境译本句」，Esc 或 × 关闭，换页自动关闭。 | 卡片位置冻结（FE-READ-24）；只读角色在任务精读页用不了本地查词（FE-READ-22） |
| **框选 / 选段引用** | 悬停或点击译段，左侧出现坐标框；点左侧区域反选右侧译段；「提问」生成引用晶片，可 × 移除。 | 键盘无法提问（FE-READ-01）；长段 422（FE-READ-02）；只能整块、不能选句、晶片看不到引文（FE-READ-06）；段号含图表（FE-READ-22）；聚光闪动（FE-READ-19）；读屏不可用（FE-READ-15）；旋转页未验证（FE-READ-18） |
| **问答** | 底部「页边问答」坞：可展开、拖高、放大；参考范围标签；Ctrl/Cmd+Enter 发送；按冻结的上下文提交；历史失败可重试。 | 宽幅模式下问答消失（FE-READ-07）；长段提问失败时只显示字段校验错误（FE-READ-02） |

---

## 8. Gemini 自述与实际不符清单

| 自述（出处） | 实际 |
|---|---|
| 「双栏 PDF 原页同步暖羊皮柔光消眩光」（IMPROVEMENT_PLAN Batch 3B） | 柔光默认只在 sepia 主题开启；dark 主题原页纯白（探针 F）；`--pdf-page-filter` 令牌没有任何规则使用；独立阅读器收起译文后柔光失效、入口消失（FE-READ-12） |
| 「独立阅读器一键转精读问答」（Batch 3B） | `onStartDeepRead` 没接，按钮只是返回首页并聚焦输入框（FE-READ-16） |
| 「结构化选段引用晶片」（Batch 3B） | 晶片存在，但键盘无法生成（FE-READ-01），长段提交会 422（FE-READ-02），旧版选句能力被删（FE-READ-06） |
| 「`PdfViewer.tsx` & `ReaderDockBar.tsx`：ResizeObserver 宽度变更 120ms 防抖」（FRONTEND_UPGRADE_PLAN 第 166 行） | PdfViewer 只有 3px 阈值，没有防抖（FE-READ-13）。Dock 拖拽直接改 CSS 变量、pointerup 提交这部分确实实现了 |
| 「离屏清理时适度调用 `page.cleanup()`」（同上） | 全仓 `PdfViewer.tsx` / `PdfRegionCrop.tsx` 没有任何 `cleanup()` 调用（离屏只把 canvas 宽高置 0，这与 HEAD 相同） |
| 「聚焦阅读区支持 `+`/`-`/`0` 缩放、`PageUp`/`PageDown` 翻页」（FRONTEND_UPGRADE_PLAN 第 143 行） | +/-/0 已实现；PageUp/PageDown **没有显式实现**，只是因为新加了 `tabIndex=0`，聚焦滚动区后浏览器原生可以翻屏（按屏滚动，不是按页对齐） |
| 「彻底消除右栏空洞…按页前端缓存」（IMPROVEMENT_PLAN 方案 B） | 缓存随面板卸载丢失（FE-READ-03） |
| 「遇 429/503 自动暂停」（方案 B） | 已实现，但静默暂停、不告知用户（FE-READ-10） |
| 「不干扰拖拽划词查词」（方案 B） | PDF 侧确实做了判断；但译文侧点按（包括选字结束时的 click）会钉住并滚动左侧，窄屏还会跳视图（FE-READ-04） |
| 自述未提及 | 删除了「翻译全文」批处理、选句提问、凭据清除清缓存、返回结果校验、翻页回顶，以及 586 行浏览器回归（第 5、6 节） |
| 「真实浏览器 Playwright 5 passed」（方案 B 验证记录） | 属实：本次复跑 5 passed |

---

## 9. 建议修复顺序

原则：同一文件的条目放在同一批次、由同一 agent 串行完成，减少冲突；不同文件的批次可以并行。

| 批次号 | 包含 ID | 涉及文件 | 可否与其他批次并行 |
|---|---|---|---|
| 1 | FE-READ-01 → FE-READ-04 → FE-READ-02 → FE-READ-03 → FE-READ-11 → FE-READ-08 → FE-READ-20 | `frontend/src/components/ReaderTranslationPane.tsx`、`ReaderTranslationPane.test.tsx`、`frontend/src/pages/ReaderPage.tsx`、`ReaderPage.test.tsx`、`frontend/src/components/UploadedPdfReader.tsx`、`UploadedPdfReader.test.tsx`、新增 `frontend/src/lib/readerTranslationCache.ts`、`readerTranslationCache.test.ts` | 可与批次 3 并行；与批次 2、4 串行（同文件） |
| 2 | FE-READ-10 → FE-READ-09 → FE-READ-05 → FE-READ-12 → FE-READ-23 → FE-READ-19 | `ReaderTranslationPane.tsx`、`ReaderTranslationPane.test.tsx`、新增 `frontend/src/hooks/useWholePaperTranslation.ts`、`useWholePaperTranslation.test.ts`、新增 `frontend/src/hooks/useReaderOptics.ts`、`useReaderOptics.test.ts`、`frontend/src/styles/views/reader-bilingual.css`、`UploadedPdfReader.tsx`、`ReaderPage.tsx` | 须在批次 1 之后；可与批次 3 并行 |
| 3 | FE-READ-13 → FE-READ-14 → FE-READ-24 | `frontend/src/components/PdfViewer.tsx`、`PdfViewer.test.tsx`、`frontend/src/components/PdfRegionCrop.tsx`、新增 `frontend/src/lib/pdfPageBitmap.ts`、`pdfPageBitmap.test.ts`、`frontend/src/components/PdfWordLookup.tsx`、`PdfWordLookup.test.tsx`（FE-READ-13 另外会小改 `ReaderPage.tsx` 和 `UploadedPdfReader.tsx` 拖拽处加 `data-resizing`，建议放在批次 1 完成后再合并这两处，或交给批次 1 的 agent 顺带改） | 可与批次 1、2 并行（核心文件不同）；`data-resizing` 两处小改需要协调 |
| 4 | FE-READ-06 → FE-READ-15 → FE-READ-07 → FE-READ-21 → FE-READ-22 → FE-READ-16 → FE-READ-17 | `ReaderTranslationPane.tsx`、`ReaderTranslationPane.test.tsx`、`ReaderPage.tsx`、`ReaderPage.test.tsx`、`reader-bilingual.css`、`reader-focus.css`、`UploadedPdfReader.tsx`、`UploadedPdfReader.test.tsx`、`frontend/src/pages/NewResearchPage.tsx`（仅 FE-READ-16 方案 B）、`PdfViewer.tsx`、`PdfViewer.test.tsx`（FE-READ-17）、`frontend/tests/browser/controlled-reader-focus.spec.ts` | 须在批次 1、2 之后；FE-READ-17 须在批次 3 之后 |
| 5 | 浏览器回归补齐（第 6 节 10 个用例）+ FE-READ-18 | 新增 `frontend/tests/browser/controlled-reader-bilingual.spec.ts`、新增 `frontend/tests/browser/readerFixtures.ts`、修改 `frontend/tests/browser/controlled-reader-focus.spec.ts`（改为引用 readerFixtures）、新增 `frontend/tests/browser/controlled-reader-rotation.spec.ts` | 批次 1 完成后即可开始编写；各用例在对应条目完成后启用；FE-READ-18 依赖后端条目 |

每批完成后的统一检查（在 `frontend` 目录）：`npx tsc --noEmit`、`npm run lint`、`npx vitest run`、`npx playwright test tests/browser/controlled-reader-focus.spec.ts`（批次 5 之后加上新 spec）。
