# 07 · 前端视觉主题 / 设计令牌 / CSS 架构 / 控件一致性 / 可访问性 / 文案审查

> 审查日期：2026-12-06　审查对象：相对 `HEAD`（`10242e4`）的未提交改动中，Gemini「Atelier Monolith V2 统一设计系统重塑」涉及的前端视觉部分
> 审查方式：只读，未修改任何源码、测试或配置；探针脚本与截图都放在 `D:\Cursor-edit\Project_test\_review_tmp\`（文件名以 `fevis_` / `shot-` / `mast-` 开头）

---

## 1. 范围与方法

**范围**：`frontend/src/styles/{tokens,base,surfaces,primitives,shell,print}.css`、`styles/views/*.css`（含新增未跟踪的 `reader-bilingual.css`、`reader-focus.css`、`reading-map.css`）、`styles/README.md`、`lib/pdfHighlight.css`；`App.tsx` 外壳、`CelestialCanvas.tsx`、`WelcomePage.tsx`、`IntroPlate.tsx`、`lib/introRender.ts`、`ResearchSpectrum.tsx`、`RunFingerprint.tsx`、`StatusBadge.tsx`、`BuiltinRoleGallery.tsx`、`PageHeader.tsx`、`lib/pageVoice.ts`、`lib/pageMeta.ts`、`lib/theme.ts`、`public/theme-init.js`，以及各页面里用户能看到的标题和眉题文案。

**方法**：
1. 逐文件 `git diff HEAD`，旧版用 `git show HEAD:<path>` 对照；把 Gemini 的自述（`docs/FRONTEND_UPGRADE_PLAN.md`、`git diff docs/IMPROVEMENT_PLAN.md` 的 Batch 3A/3B/3C、`styles/README.md`）逐条和实现核对。
2. 设计决策来源：用户记忆 `frontend-redesign.md`（09-27 / 10-29）、`feedback-ui-copy-voice.md`（09-30）、`feedback-spectral-line-theme.md`（11-12）；`HEAD:docs/IMPROVEMENT_PLAN.md` 第 419 行附近的 11-18「方向 A」记录。
3. 探针脚本（都可以重跑）：
   - `fevis_css_audit.cjs`：用 postcss 解析全部 CSS，统计跨文件重复选择器、TSX 中已无引用的类名、keyframes 归属、硬编码 z-index、backdrop-filter 和各文件 gzip。结果在 `fevis_css_audit.txt`。
   - `fevis_contrast.cjs`：解析 `tokens.css` 的三档主题，变量解析后做 alpha 合成，再算 WCAG 对比度。结果在 `fevis_contrast.txt`。
   - `fevis_buttons.cjs`：统计 `<button>` 是否接入 `.btn` 体系，并和 HEAD 对比。结果在 `fevis_buttons.txt`。
   - `fevis_tokens.cjs`：列出从未被引用的令牌。
   - `fevis_shots.cjs` / `fevis_masthead.cjs`：对 `frontend/dist` 起 `vite preview --port 5179`，用 Playwright 拦截 `/api/**` 返回最小夹具后截图：7 个路由 × 三档主题 × 1440/390 宽，外加顶栏 10 档宽度的几何测量。截图为 `shot-*.png`、`mast-*.png`。服务进程已关闭。设置页的报错是夹具不完整导致的，不算问题。
4. 体积：读取现有 `frontend/dist/assets/*.css`（构建时间 15:20，晚于所有源码修改），按 chunk 计算 gzip，再把每个源文件映射到所在 chunk。

---

## 2. 总体结论

1. **审美方向上，这一版是近几轮里最整齐、最克制的**：衬线标题、1px 细刻线、墨黑/象牙主钮、§ 节号和卷期号眉题，内页不再有毛玻璃，三档主题的正文和语义色全部达到 AA（见第 6 节）。总体符合「科研学术出版物级」和「简约有美感」，没有退回光谱或彩虹，也没有删成毫无主题元素的纯色底。
2. **最大的问题是文案方向被反转**：`PAGE_VOICE` 的每页古典骈句题句被整体换成白话长句（代码注释原话是「以清晰克制的方法论短句替代仿古对仗口号」），而且和下方的导语几乎重复。这直接违背 09-30 定下的文案体例。同时，用户可见文案里新增了英文大写眉题、「高可用池化防线」「阅读光学」「选段晶片」等堆砌术语，以及一张恒显绿色「已自动启用」的假状态卡。
3. **布局壳存在决策冲突，需要用户裁决**：09-27 用户要求左侧边栏；11-18 记录显示用户改选「方向 A：悬浮胶囊 Dock + 无界星轨画布」；本次 Gemini 又把方向 A 的两个标志一起撤掉，换成 52px 通栏顶栏。工作区里找不到用户对这一步的确认记录。
4. **「三色温」只做到令牌这一层，没有贯通全链路**：`theme-init.js` 不认识 `sepia`，暖羊皮用户每次加载首帧都会先闪成亮色或暗色；欢迎页在暖羊皮下仍是冷白渐变；欢迎页的切换按钮会把用户从暖羊皮直接切到黑曜；顶栏色温切换器的三个色块全部透明（CSS 类名和 TSX 不匹配）。
5. **CSS 总体积上升 6.4 KB gzip，主因是新增功能，不是重复或死代码**：新增的双栏精读 CSS（`reader-bilingual.css` + `reader-focus.css`）构建后约 5.4 KB；第三档主题令牌和原语扩充约 1.5 KB。重复选择器和死类名合计只能削掉约 3–4 KB gzip，≤55 KiB 的目标在不删功能的前提下达不到。
6. **自述和实际有多处不符**：「清退 35 类私造按钮」实际变成 39 类（新的精读翻译面板自建了 4 套按钮）；「所有配对均满足 WCAG AA」不成立（焦点环只有 1.5–1.9:1，输入框边框只有 1.6–1.9:1）；「零药丸」不成立；「对位角标贯穿全站」实际只用在 9 处。

---

## 3. 问题清单总表

| ID | 级别 | 标题 | 主要文件 | 置信度 |
| --- | --- | --- | --- | --- |
| FE-COPY-01 | P0 | 每页古典骈句题句被整体替换为白话长句，且与导语重复，违背 09-30 文案体例 | `src/lib/pageVoice.ts`、`src/components/PageHeader.tsx` | CONFIRMED |
| FE-VIS-01 | P0 | 布局壳改为 52px 通栏顶栏并撤除星轨画布：与 09-27 左侧边栏、11-18 方向 A 两项用户决策都不一致，且无确认记录（需用户裁决） | `src/App.tsx`、`src/styles/shell.css` | CONFIRMED（事实）/ 需裁决（处置） |
| FE-COPY-02 | P1 | 用户可见文案堆砌术语、英文大写眉题和恒定的假状态卡 | `NewResearchPage.tsx`、`QaPage.tsx`、`AgentSquarePage.tsx`、`WelcomePage.tsx`、`ReaderTranslationPane.tsx`、`lib/theme.ts` | CONFIRMED |
| FE-VIS-02 | P1 | 暖羊皮主题未贯通：首帧闪烁、欢迎页冷白、欢迎页切换丢失暖羊皮、切换器色块透明、视图层令牌覆盖无效 | `public/theme-init.js`、`views/welcome.css`、`WelcomePage.tsx`、`App.tsx`、`shell.css`、`views/reader-bilingual.css` | CONFIRMED |
| FE-VIS-03 | P1 | 顶栏在 961–1000px 宽度下导航溢出，「设置」与「最近」按钮重叠；1241px 处贴边 | `src/styles/shell.css` | CONFIRMED（截图 `mast-961.png`） |
| FE-A11Y-01 | P2 | 多处控件只用 `--focus-ring`（22–32% 透明度阴影）作焦点指示，对比度 1.49–1.88:1，低于 3:1 | `tokens.css`、`views/dialogue.css`、`views/reader-bilingual.css`、`views/archive.css` 等 | CONFIRMED |
| FE-A11Y-02 | P2 | 输入框和下拉框边框 `--border-strong` 对比度 1.57–1.86:1，低于非文本 3:1 | `tokens.css`、`primitives.css` | CONFIRMED |
| FE-VIS-04 | P2 | CSS 总 gzip 从 61.8 KiB 升到 68.1 KiB：归因与削减 | 多个 CSS 文件 | CONFIRMED |
| FE-VIS-05 | P2 | 按钮体系没有真正统一：精读翻译面板自建 4 套按钮和第二个色温切换器，私造按钮族 35→39 | `ReaderTranslationPane.tsx`、`views/reader-bilingual.css` | CONFIRMED |
| FE-VIS-06 | P2 | `CelestialCanvas` 已成孤儿组件（432 行仍被大改），相关 CSS、副作用、注释和测试断言都还在 | `CelestialCanvas.tsx`、`surfaces.css`、`NewResearchPage.tsx`、`tokens.css`、`print.css`、`App.test.tsx` | CONFIRMED |
| FE-VIS-07 | P2 | 令牌治理：29 个令牌无人引用、`--pdf-page-filter` 与硬编码滤镜重复、多处硬编码主题色、硬编码 z-index | `tokens.css`、`views/reader-bilingual.css`、`shell.css`、`views/composer.css`、`views/run-stage.css` | CONFIRMED |
| FE-COPY-03 | P2 | 新增 `✓ ● ○ ↵` 字符作图标，违背「图标只用 AppIcon（lucide）」 | `BuiltinRoleGallery.tsx`、`AgentSquarePage.tsx`、`NewResearchPage.tsx`、`QaPage.tsx` | CONFIRMED |
| FE-COPY-04 | P2 | 栏目名、标题、眉题多处重复且不一致（「工作台 / 科研工作台 / 立题」「学术问答」三连） | `lib/pageMeta.ts`、`App.tsx`、`OnboardingTour.tsx`、`QaPage.tsx` | CONFIRMED |
| FE-VIS-08 | P3 | 跳转链接（skip-link）的阴影漏进视口，每页左上角都有一块灰斑 | `src/styles/base.css` | CONFIRMED（全部截图可见） |
| FE-A11Y-03 | P3 | 顶栏色温按钮高 22px、「全部」链接高 20px，低于 24px 最小目标 | `src/styles/shell.css` | CONFIRMED |
| FE-VIS-09 | P3 | 无含义装饰数据：运行指纹无数据时显示固定权重的伪条码，欢迎页星盘显示演示计数「引文对勘 17/34」 | `RunFingerprint.tsx`、`WelcomePage.tsx` | PLAUSIBLE |
| FE-COPY-05 | P3 | 服务端 500 且无 JSON 时，原始英文 `Internal Server Error` 直接显示给用户 | `src/api/client.ts`（与 API 报告交叉） | CONFIRMED |

---

## 4. 详细条目

### FE-COPY-01 · 每页古典骈句题句被整体替换为白话长句（P0，CONFIRMED）

- **位置**：`frontend/src/lib/pageVoice.ts:3-21`；在 `frontend/src/components/PageHeader.tsx:42-45`、`NewResearchPage.tsx:623`、`QaPage.tsx:634`、`ResearchSpectrum.tsx:71` 渲染。
- **现象与证据**：
  - 注释改为 `各页面现代学术副题：以清晰克制的方法论短句替代仿古对仗口号。`
  - 新题句例如 `home: '设定研究命题与验收边界，生成句句可溯源的学术成果。'`，`library: '按研究项目归集与管理文献资料，与公开检索同权参与核验。'`
  - 题句和导语几乎重复。资料库页题句是「按研究项目归集与管理文献资料，与公开检索同权参与核验。」，导语（`LibraryPage.tsx:400`）是「按研究课题归集论文、网页、DOI 与实验笔记；标记为纳入的文献片段将与开放检索结果同权参与逐字核验。」任务记录页题句「检索历史任务记录、核验指标与交付文件……」对导语「检索与回看历次科研任务的执行进度……」，截图 `shot-sepia-d-history.png` 可见。
  - 题句还和 `PAGE_META.note`（`pageMeta.ts:15-22`）几乎同文。同一页同一含义出现三次。
  - 用户 09-30 已落稿的 6 句（「半窗晴色，一卷新知。」等）在 `HEAD` 时就已不在代码中（`git grep` 为空）；本次进一步把骈句体例本身也删掉了。
  - Gemini 自己的 `FRONTEND_UPGRADE_PLAN.md` 第一节第 3 条把「`PAGE_VOICE` 古典骈句题句 + 白话导语」列为「值得坚定保留并放大的核心资产」，实现却与之相反。
- **对用户的影响**：页面失去用户明确要求的「清雅古典题句 + 白话小字」文案层次，读起来像说明书；三句近义重复显得冗余，有 AI 味。用户曾因「机械、有 AI 味」推倒重写过文案。
- **根因**：Gemini 把文案当成可以「现代化」的装饰，没有读到 09-30 的文案决策；`PageHeader` 结构里题句和导语本来就分属两层，替换后两层内容趋同。
- **修复方案**：
  1. 把 `pageVoice.ts` 的 8 句恢复为古典骈句。首页、问答、资料库、任务记录 4 页直接采用用户已落稿原句。其余 4 页（求证 run、研读 reader、协同 agents、准则 tools）用户没有落稿，按记忆规则「新增页面文案先给样稿再落代码」，**先把样稿交给用户确认**。建议样稿（不冒充古籍、不堆生僻字）：
     ```ts
     export const PAGE_VOICE: Record<PageKey, PageVoice> = {
       home:    { verse: '半窗晴色，一卷新知。' },          // 用户已落稿
       qa:      { verse: '案头有所疑，且向卷中寻。' },      // 用户已落稿
       run:     { verse: '一句一出处，存疑且留白。' },      // 样稿，待用户确认
       reader:  { verse: '灯下对原文，字字可相照。' },      // 样稿，待用户确认
       history: { verse: '重翻旧页，或见新意。' },          // 用户已落稿
       library: { verse: '收得片纸，留待来日细读。' },      // 用户已落稿
       agents:  { verse: '各司其事，彼此相校。' },          // 样稿，待用户确认
       tools:   { verse: '先定尺度，再论其余。' },          // 样稿，待用户确认
     }
     ```
     证据面板 / 证据抽屉的空状态和标题位置，补回「不独知其然，亦问其所据。」；`EmptyState` 默认题句补回「此间尚留白，待你落笔。」（只在调用方没传 title 时作副题，不覆盖直白的空状态说明）。
  2. 把 `pageVoice.ts` 的注释恢复为文案体例说明：「题句一页一句，清雅骈句；按钮、错误、删除确认、核验状态保持直白」。
  3. 导语（`PageHeader` children）保留白话，但要删掉和 `PAGE_META.note` 重复的部分：导语讲「这页能做什么」，`note` 只用于 `title` 和无障碍朗读，可以保持现状。
  4. `ResearchSpectrum.tsx:71` 的 `research-spectrum-verse` 继续引用 `PAGE_VOICE.run.verse`，不用改。
- **预期效果**：每页刊头恢复「§ 节号 · 栏目 → 大标题 → 一句短骈句（衬线、朱砂立线）→ 白话导语」的四级节奏。题句从两行长句缩到一行八到十字，刊头高度下降约 20–30px，三句重复消失。
- **验证方法**：`npm run test`（PageHeader、各页面快照不依赖题句原文，`grep` 已确认测试中没有这些字符串）；人工打开 `/`、`/qa`、`/history`、`/library` 截图对照。
- **依赖与风险**：4 句新样稿需要用户确认后才能定稿，可以先落用户已定的 4 句。若协调方决定暂不改，至少要恢复体例注释并去掉题句和导语的重复。
- **改动范围**：
  - 修改 `frontend/src/lib/pageVoice.ts`
  - 修改 `frontend/src/components/EmptyState.tsx`（仅当选择补回空状态题句）
  - 修改 `frontend/src/components/EvidencePanel.tsx`（仅当选择补回证据题句）
  - 修改 `frontend/src/pages/LibraryPage.tsx`、`frontend/src/pages/HistoryPage.tsx`、`frontend/src/pages/AgentSquarePage.tsx`、`frontend/src/pages/SettingsPage.tsx`（仅改 `<PageHeader>` children 导语去重）
- **前置依赖**：无（4 句新样稿需用户确认）
- **完成判据**：
  - [ ] `grep -n "半窗晴色，一卷新知\|案头有所疑，且向卷中寻\|收得片纸，留待来日细读\|重翻旧页，或见新意" frontend/src/lib/pageVoice.ts` 命中 4 行
  - [ ] `pageVoice.ts` 里没有「现代学术副题」「替代仿古」字样
  - [ ] 每个页面的题句不超过 16 个汉字，且和同页导语没有连续 6 字以上的重复（人工核对 8 页）
  - [ ] `cd frontend && npm run test` 全部通过
- **工作量**：S（不含等待用户确认样稿）

---

### FE-VIS-01 · 布局壳改为通栏顶栏并撤除星轨画布，与两项用户决策都不一致（P0，事实 CONFIRMED，处置需裁决）

- **位置**：`frontend/src/App.tsx:547-716`（`<header className="editorial-masthead celestial-dock sidebar">`）；`frontend/src/styles/shell.css:1-5`（「废除悬浮药丸胶囊岛与内页星空干扰」）、`shell.css:84-104`（`.editorial-masthead { position: sticky; top: 0; width: 100%; height: var(--masthead-height) }`）；`App.tsx` 中已不再渲染 `CelestialCanvas`（`App.test.tsx:65` 断言 `canvas.celestial-canvas` 不存在）。
- **现象与证据**：
  - 决策 1（2026-09-27，用户记忆 `frontend-redesign.md`）：「左侧深色侧边栏……全程不出现 emoji」。
  - 决策 2（2026-11-18，`HEAD:docs/IMPROVEMENT_PLAN.md` 约第 419 行）：「用户验收第一版后……明确选定『方向 A：无界星轨剧场 × 聚光灯一体式创作舱』」，内容包括「移除 L 型侧顶栏，改为顶部居中悬浮灵动胶囊 Dock」和「全屏生成式交互画布」。这一记录由当时的 agent 写入，不是用户原话，但描述为用户明确选定。
  - 本次（Batch 3A 自述）：「全宽 `Editorial Masthead` 顶栏」「清退……内页 `CelestialCanvas`」。HEAD 中的悬浮胶囊（`HEAD:shell.css:42-56`，`width: fit-content; border-radius: var(--radius-full)`）和画布都被替换。截图 `shot-light-d-home.png` 等都是通栏顶栏，页面上没有 `aside`。
  - 工作区里没有找到用户确认「改为通栏顶栏、撤除星轨画布」的记录。协调方说明中仍称「用户明确要求左侧边栏」。
- **对用户的影响**：用户明确定过的空间骨架被第三次更换，而且没有经过用户。若用户仍以左侧边栏为准，这是全局性违背；若以方向 A 为准，「无界星轨剧场」这个标志性元素已经消失。
- **根因**：设计决策分散在记忆和计划文档里，前后矛盾也没有标注哪条已被取代；Gemini 按自己的「Atelier Monolith」叙事重做外壳。
- **修复方案**（先由用户在下列两项中选一项，再执行；**未裁决前不要动外壳**）：
  - **选项 A（推荐，以协调方转述的「用户明确要求左侧边栏」为准）：恢复左侧边栏**
    1. `App.tsx`：把 `<header className="editorial-masthead ...">` 拆成两部分：
       - `<aside className="app-sidebar" aria-label="主导航">`：品牌 `OpticalMark` + 名称、纵向 `nav.sidebar-nav`（复用 `renderNavLink`，`§ 节号` 小字右对齐）、底部放色温切换器、欢迎扉页、使用引导、身份铭牌。
       - 内容区顶部保留一条细窄的页眉（`header.app-pagehead`，高 44px），只放滚动书眉 `dock-running-head`、搜索和最近任务。
    2. `shell.css` 草图：
       ```css
       .app-shell { display: grid; grid-template-columns: var(--sidebar-width, 232px) minmax(0, 1fr); min-height: 100dvh; }
       .app-sidebar { position: sticky; top: 0; height: 100dvh; display: flex; flex-direction: column;
                      background: var(--sidebar-bg); border-right: 1px solid var(--sidebar-border); padding: 18px 12px; }
       .app-sidebar .sidebar-nav { flex-direction: column; height: auto; gap: 2px; margin: 18px 0 0; }
       .app-sidebar .sidebar-link { height: 36px; border-bottom: 0; border-left: 1.5px solid transparent; padding: 0 12px; }
       .app-sidebar .sidebar-link.active { border-left-color: var(--sidebar-accent); background: var(--sidebar-active); color: var(--sidebar-text-strong); }
       @media (max-width: 960px) { .app-shell { grid-template-columns: 1fr; } .app-sidebar { position: fixed; inset: 0 auto 0 0; width: min(300px, 86vw); transform: translateX(-100%); } .app-shell.is-mobile-open .app-sidebar { transform: none; } }
       ```
       `tokens.css` 新增 `--sidebar-width: 232px`。当前三档主题的 `--sidebar-*` 令牌可以直接复用。若用户坚持「深色侧边栏」，在亮色和暖羊皮主题下给 `.app-sidebar` 单独设 `--sidebar-bg: var(--ink)` 一组反相令牌。
    3. 移动端继续沿用现有的 `dock-drawer` 抽屉逻辑（`is-mobile-open` + `inert`）。
    4. 同步更新 `App.test.tsx:63` 的选择器断言和 `tests/browser/controlled-layout.spec.ts` 的几何断言。
  - **选项 B：保留通栏顶栏**：请用户书面确认，并在 `docs/IMPROVEMENT_PLAN.md` 写明「09-27 左侧边栏、11-18 方向 A 已被 12-06 通栏顶栏取代」。代码只修 FE-VIS-03 和 FE-A11Y-03。
- **预期效果**：选 A 时，桌面端左侧出现约 232px 的目录栏，导航变成纵向目录，与「侧栏即目录、顶栏是页眉」的期刊隐喻一致（`HEAD` S81 记录）；顶栏只剩书眉，FE-VIS-03 的溢出问题随之消失。选 B 时视觉不变，决策冲突在文档中消除。
- **验证方法**：选 A 后跑 `npx playwright test tests/browser/controlled-layout.spec.ts`（9 种视口 × 2 主题）和 `npm run test`；用 `_review_tmp/fevis_masthead.cjs` 改为测量 `.app-sidebar` 是否溢出。
- **依赖与风险**：外壳是全局改动，会波及所有页面的 `scroll-padding-top`、`position: sticky` 的 top 偏移（`--masthead-height` 被多处引用：`grep -rn "masthead-height" frontend/src/styles`），以及证据侧栏的 `margin-right` 逻辑。需要用户先裁决。
- **改动范围**（选项 A）：
  - 修改 `frontend/src/App.tsx`
  - 修改 `frontend/src/styles/shell.css`
  - 修改 `frontend/src/styles/tokens.css`（新增 `--sidebar-width`）
  - 修改 `frontend/src/styles/primitives.css`（仅当证据侧栏偏移依赖 `--masthead-height`）
  - 修改 `frontend/src/App.test.tsx`
  - 修改 `frontend/tests/browser/controlled-layout.spec.ts`
  - 选项 B：修改 `docs/IMPROVEMENT_PLAN.md`
- **前置依赖**：用户裁决；建议先完成 FE-VIS-06（清理画布残留），避免两边同时改 `App.tsx` 冲突
- **完成判据**：
  - [ ] 用户裁决结果已记录在 `docs/IMPROVEMENT_PLAN.md`
  - [ ] （选 A）桌面 1440×900 下 `document.querySelector('aside.app-sidebar')` 存在，`getBoundingClientRect().left === 0` 且宽度在 200–260px 之间
  - [ ] （选 A）390×844 下侧栏默认在屏幕外，点击菜单后可见，Esc 关闭后焦点回到菜单按钮
  - [ ] `npx playwright test tests/browser/controlled-layout.spec.ts` 全部通过
  - [ ] `cd frontend && npm run test` 全部通过
- **工作量**：L（选 A）/ S（选 B）

---

### FE-COPY-02 · 用户可见文案堆砌术语、英文大写眉题和假状态（P1，CONFIRMED）

- **位置与证据**（都是本次新增，`git grep` HEAD 中不存在）：
  | 位置 | 原文 | 问题 |
  | --- | --- | --- |
  | `NewResearchPage.tsx:618` | `RESEARCH COMMISSIONING DESK · 循证课题立项席` | 英文大写眉题加生造词；390px 宽下折行成「…立项 / 席」（`shot-light-m-home.png`） |
  | `NewResearchPage.tsx:1185` | `REFERENCE PROPOSITIONS · 参考命题范式` | 同上 |
  | `NewResearchPage.tsx:626` | `……自动执行跨源冲突比对、数据口径核验与同源专著编纂。` | 「同源专著编纂」是内部术语 |
  | `NewResearchPage.tsx:788` | `五道硬核验门已启用`（恒定绿色印章） | 内部术语，恒定显示，与 11-22「门限过严、往放宽方向设计」的取向相冲突 |
  | `QaPage.tsx:407` | `SEMINAR FOLIOS · 历史会话` | 英文眉题 |
  | `AgentSquarePage.tsx:363` | `CONSOLE · 角色与模型` | 英文眉题 |
  | `AgentSquarePage.tsx:411-427` | `● 高可用池化防线`；`实时翻译低思考锁 · 已自动启用` | 术语堆砌；`已自动启用` 写死为 `is-ok` 绿色，0 个档案、0 个 Key 时照样显示（`shot-light-d-agents.png`）；整卡 `aria-hidden="true"`，读屏用户读不到 |
  | `AgentSquarePage.tsx:446` | `……并对绑定档案直接执行微样本延迟探测。` | 术语 |
  | `WelcomePage.tsx:313` | `ARCHIVAL EVIDENCE ENGINE` | 英文眉题 |
  | `WelcomePage.tsx:32,322` | `同源凝练学术专著`、`同源凝练为可验证的学术专著` | 术语，夸大（产物是报告而不是专著） |
  | `ReaderTranslationPane.tsx:577-591` | `阅读光学`、`阅读光学与长时抗疲劳设置` | 按钮、设置项应当直白 |
  | `ReaderTranslationPane.tsx:690` | `当前对勘段聚光降噪` | 术语 |
  | `ReaderTranslationPane.tsx:855` | `支持纯译文 / 双语对照及暖羊皮散光护眼聚光模式` | 「散光护眼」属于没有依据的医学化宣称 |
  | `ReaderTranslationPane.tsx:948,1047` | `作为选段晶片引用至下方问答` | 「晶片」是生造词 |
  | `lib/theme.ts:8-10`、`App.tsx:99-101` | 主题按钮标签 `宣石 / 暖羊皮 / 黑曜` | 主题切换是按钮，应当直白；「宣石」用户无法猜出含义 |
- **对用户的影响**：违背 09-30「按钮、错误、删除确认、核验状态保持直白；不堆术语」，以及 11-12「学术高级感」（高级感来自版式，不是术语）。假状态卡在误导用户：没有任何 Key 时也显示「已自动启用」。
- **根因**：Gemini 把内部设计叙事（Atelier、光学、快门、晶片）直接写进了用户界面。
- **修复方案**（逐条替换，文案都保持直白）：
  1. 英文大写眉题全部删去英文，只保留简短中文栏目名，与 `§ 节号` 体系一致：
     - `NewResearchPage.tsx:618` → `§ 01 · 新建研究`
     - `NewResearchPage.tsx:1185` → `示例问题`
     - `QaPage.tsx:407` → `历史会话`
     - `AgentSquarePage.tsx:363` → `角色与模型`
     - `WelcomePage.tsx:313` → `循证研究工作台`
  2. `NewResearchPage.tsx:626` → `同时检索公开文献和你的资料库，逐句核对原文，生成带出处的报告。`
  3. `NewResearchPage.tsx:788`：删掉恒定印章，或改为根据 `/api/config` 真实门禁数量显示中性灰签 `交付前自动核验引用与数据`（不用绿色，也不写「硬」）。
  4. `AgentSquarePage.tsx:411-427` 的 `studio-guard-card`：
     - 标题改为 `当前配置`，去掉 `●`。
     - `实时翻译低思考锁 · 已自动启用` 这一行整行删除；若要保留，必须读取真实配置，没有时显示 `未配置`。
     - `模型密钥池 · N 枚就绪` 改为 `可用密钥 · N 个`；N 为 0 时用 `--warning-text` 并附带「去添加」链接。
     - 去掉整卡的 `aria-hidden="true"`，改为 `<section aria-label="当前配置">`。
  5. `AgentSquarePage.tsx:446` → `可按职能组批量套用模型，并对已绑定的模型发一条短样本测试延迟。`
  6. `WelcomePage.tsx:32,322`：「同源凝练……学术专著」改为「汇总成带出处的研究报告与图表」。
  7. `ReaderTranslationPane.tsx`：
     - `阅读光学` → `阅读设置`
     - `阅读光学与长时抗疲劳设置` → `阅读设置`
     - `当前对勘段聚光降噪` → `淡化其他段落`
     - 第 855 行 → `可切换纯译文或中英对照，支持暖色纸面`
     - `作为选段晶片引用至下方问答` → `引用这段到提问框`
  8. 主题标签：`label` 改为 `亮色 / 暖色 / 暗色`；「宣石 / 暖羊皮 / 黑曜」作为品牌名只放在 `hint` 里，例如 `title="暖色（暖羊皮纸）"`。若用户喜欢原名，至少按钮 `aria-label` 和 `title` 要写成 `切换到暖色纸面主题`。
- **预期效果**：首页、问答、角色页顶部的英文小号大写行消失，眉题变短；角色页左下卡片不再在空配置时显示绿色「已自动启用」；精读设置面板的标题和开关一眼能懂。
- **验证方法**：`grep -rnE "COMMISSIONING|PROPOSITIONS|SEMINAR|CONSOLE ·|ARCHIVAL|池化防线|低思考锁|晶片|阅读光学|聚光降噪|散光" frontend/src --include=*.tsx` 结果为空；`npm run test`；截图对照首页、问答、角色页。
- **依赖与风险**：`ReaderTranslationPane.test.tsx` 可能断言了「阅读光学」等字样，需要同步更新（`grep -n "阅读光学\|晶片" frontend/src/components/ReaderTranslationPane.test.tsx`）。主题标签改动后 `theme.ts` 的测试也要同步。
- **改动范围**：
  - 修改 `frontend/src/pages/NewResearchPage.tsx`
  - 修改 `frontend/src/pages/QaPage.tsx`
  - 修改 `frontend/src/pages/AgentSquarePage.tsx`
  - 修改 `frontend/src/components/WelcomePage.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`（仅同步断言）
  - 修改 `frontend/src/lib/theme.ts`
  - 修改 `frontend/src/App.tsx`（仅 `THEME_LABEL`）
- **前置依赖**：无。与 FE-VIS-05 同改 `ReaderTranslationPane.tsx`，建议同一批次完成。
- **完成判据**：
  - [ ] 上面「验证方法」中的 grep 无输出
  - [ ] 角色与模型页在 0 档案、0 Key 时左下卡片不出现绿色「已自动启用」，且卡片不带 `aria-hidden`
  - [ ] 390px 宽首页眉题不折行（Playwright 测 `.home-hero-eyebrow` 高度不超过一行）
  - [ ] `cd frontend && npm run test` 全部通过
- **工作量**：M

---

### FE-VIS-02 · 暖羊皮主题未贯通全链路（P1，CONFIRMED）

- **位置与证据**：
  1. **首帧闪烁**：`frontend/public/theme-init.js:4-7`：
     ```js
     var theme = localStorage.getItem('sr_theme')
     if (theme !== 'light' && theme !== 'dark') {
       theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
     }
     ```
     存了 `sepia` 的用户首帧会被设成 light 或 dark，等 React 挂载后 `useTheme` 才改成 sepia。系统为深色时，表现为每次加载先黑后暖的整屏闪烁。`index.html:8-9` 的 `theme-color` 也只有 light 和 dark 两档。
  2. **欢迎页在暖羊皮下是冷白**：`views/welcome.css:7-31` 的 `.intro` 写死 `linear-gradient(168deg, #faf9f5 0%, #f5f3ed 56%, #eeebe3 100%)`，只有 `:root[data-theme='dark'] .intro` 一个覆盖，没有 sepia 分支。截图 `shot-sepia-d-welcome.png` 显示冷灰白底。
  3. **欢迎页切换丢失暖羊皮**：`App.tsx:488` 与 `App.tsx:771`（两处 `<WelcomePage>` 渲染）都传入 `onToggleTheme={theme.toggle}`；`theme.ts` 中 `toggle` 只在 dark 和 light 间切换，`WelcomePage.tsx:286-300` 按钮文案是「切换到深色主题」。暖羊皮用户点一下会变成黑曜，再点变成宣石，回不到暖羊皮。
  4. **色温切换器色块全部透明**：`shell.css:363-373` 定义的是 `.masthead-theme-swatch.is-light / .is-sepia / .is-dark`，而 `App.tsx:592-593, 661-662` 渲染的是 `<i className="masthead-theme-swatch" data-swatch={option.value}>`，类名从来没有加上。截图 `mast-1000.png` 里三个色块都是空心方框。
  5. **视图层令牌覆盖无效**：`views/reader-bilingual.css:9-11` 在 `@layer views` 里写 `:root[data-theme='sepia'] { --surface-light-table: #e4dcc9; }`。`tokens.css` 没有包在任何 layer 里（`index.css` 中 `@import './tokens.css'` 未带 `layer()`），按级联规则，未分层的声明永远胜过分层声明，所以这条覆盖不生效（实际值是 `tokens.css:308` 的 `#e4dec9`）。值也和令牌不一致，属于死代码。
- **对用户的影响**：暖羊皮是这次主打的「护眼」档，结果每次加载都会闪；进入欢迎页又是冷白；在欢迎页点一下就丢失选择；顶栏的色块示意是空的。
- **根因**：新增第三档主题时只改了 `tokens.css` 和 `theme.ts`，启动脚本、欢迎页硬编码背景、双态 `toggle` 入口和切换器 TSX 都没有同步。
- **修复方案**：
  1. `public/theme-init.js`：
     ```js
     var theme = localStorage.getItem('sr_theme')
     if (theme !== 'light' && theme !== 'sepia' && theme !== 'dark') { ... }
     ```
     `index.html` 不必新增 meta（`theme-color` 只能按系统深浅匹配），但可以在 `theme-init.js` 末尾按主题设置 `document.querySelector('meta[name=theme-color]')`：sepia 用 `#EFE9DA`。
  2. `views/welcome.css`：把 `.intro` 的背景改为令牌驱动，删除硬编码 hex：
     ```css
     .intro { background-image:
         radial-gradient(900px circle at 73% 49%, color-mix(in srgb, var(--primary) 5.5%, transparent), transparent 66%),
         radial-gradient(760px circle at 14% 18%, color-mix(in srgb, var(--surface) 72%, transparent), transparent 68%),
         linear-gradient(168deg, var(--surface-2) 0%, var(--z0-desk) 56%, var(--z1-well) 100%); }
     ```
     这样暗色分支的大部分硬编码（`welcome.css:34-63`）也可以删掉，交给令牌处理；`welcome.css:342-343, 374-460` 里的硬编码色同理改用 `--primary-text`、`--cta-*`。
  3. `App.tsx:488` 与 `App.tsx:771`：都改为 `onToggleTheme={theme.cycle}`（宣石 → 暖羊皮 → 黑曜），或者把 `WelcomePage` 的单按钮换成三段小切换器。同步把 `WelcomePage.tsx:290-291` 的文案改为 `切换界面色温（当前：${label}）`，传入当前主题名。
  4. `shell.css:363-373`：选择器改为 `.masthead-theme-swatch[data-swatch='light']` 等（推荐，TSX 不动）；颜色改用令牌字面意义对应的值。因为色块要显示的是「其他主题」的颜色，不能用当前主题的令牌，保留 hex 并加注释说明理由是可以接受的。
  5. `views/reader-bilingual.css:9-11`：删除这段无效覆盖。若确实需要不同的值，直接改 `tokens.css:308`。
- **预期效果**：暖羊皮用户刷新页面不再闪；欢迎页在暖羊皮下显示暖纸色；欢迎页切换按钮按三档循环；顶栏切换器出现三个白、米、黑小方块。
- **验证方法**：Playwright 新增用例：`addInitScript` 设 `sr_theme=sepia` 和 `colorScheme: 'dark'`，在 `page.goto` 后 `domcontentloaded` 时立刻读 `document.documentElement.dataset.theme`，应为 `sepia`；对 `/welcome` 截图，读 `.intro` 的 computed `background-image` 中不含 `rgb(250, 249, 245)`；读 `.masthead-theme-swatch[data-swatch='dark']` 的 computed `background-color` 不是透明。
- **依赖与风险**：低。`WelcomePage.test.tsx` 可能断言了按钮的 `aria-label`，需要同步。
- **改动范围**：
  - 修改 `frontend/public/theme-init.js`
  - 修改 `frontend/src/styles/views/welcome.css`
  - 修改 `frontend/src/App.tsx`（第 488、771 行两处）
  - 修改 `frontend/src/components/WelcomePage.tsx`
  - 修改 `frontend/src/components/WelcomePage.test.tsx`（仅同步断言）
  - 修改 `frontend/src/styles/shell.css`（363-373 行）
  - 修改 `frontend/src/styles/views/reader-bilingual.css`（9-11 行）
  - 新增 `frontend/tests/browser/controlled-theme-sepia.spec.ts`
- **前置依赖**：无
- **完成判据**：
  - [ ] `grep -n "sepia" frontend/public/theme-init.js` 有命中
  - [ ] 新用例 `controlled-theme-sepia.spec.ts` 通过：首帧 `data-theme === 'sepia'`；`/welcome` 背景不含 `#faf9f5`；三个色块背景色不透明
  - [ ] 在欢迎页从暖羊皮连点 3 次主题按钮后回到暖羊皮
  - [ ] `cd frontend && npm run test` 全部通过
- **工作量**：S

---

### FE-VIS-03 · 顶栏在 961–1000px 宽度下导航溢出并与按钮重叠（P1，CONFIRMED）

- **位置**：`frontend/src/styles/shell.css:160-167`（`.sidebar-nav { display: flex; min-width: 0; }`，没有 `overflow` 处理，子项 `.sidebar-link { flex-shrink: 0 }`）；`shell.css:987-1003`（961–1240px 断点只隐藏品牌名和身份文字，`.sidebar-link` 内边距改为 8px）。
- **现象与证据**（`_review_tmp/fevis_masthead.txt`）：
  - 1241px：`sidebar-nav` 的 scrollWidth 546 大于 clientWidth 513，溢出 33px，右缘贴住 `.dock-utilities`（762 对 762）。
  - 1000px：溢出 28px。
  - 961px：溢出 65px，「设置」叠在「最近」按钮上（截图 `mast-961.png`）。
  - 溢出部分仍可见，`overflow: visible`，所以表现为重叠而不是截断。
- **对用户的影响**：常见的 1024×768 窗口、平板横屏和分屏场景下，导航项和按钮重叠，点击区域互相遮挡。
- **根因**：6 个导航项、分隔符、带文字的三段色温切换器（约 170px）、最近任务、搜索、帮助、身份按钮都挤在一行，中档断点只压缩了品牌和身份。
- **修复方案**（选项 A 恢复左侧边栏时，本条自然解决；保留顶栏时按下面做）：
  1. 在 `@media (max-width: 1240px) and (min-width: 961px)` 内：
     ```css
     .masthead-theme-switch { display: none; }
     .masthead-theme-cycle { display: inline-flex; }   /* 已有的单按钮循环切换 */
     .sidebar-link-text { font-size: var(--text-xs); }
     ```
     这样可以省出约 140px。
  2. 新增 `@media (max-width: 1080px) and (min-width: 961px)`：`.sidebar-link .app-icon { display: none; }`，或者把断点 960 提到 1080，让窄桌面直接用抽屉。
  3. 加保险：`.sidebar-nav { overflow-x: auto; scrollbar-width: none; mask-image: linear-gradient(90deg, #000 92%, transparent); }`，杜绝任何宽度下的重叠。
- **预期效果**：961–1240px 之间导航和工具区之间始终留有至少 8px 间距；色温切换在这一档变成一个图标按钮。
- **验证方法**：`node _review_tmp/fevis_masthead.cjs`（需要先起 preview），每个宽度都满足 `sidebar-nav.sw <= cw` 且没有 overlaps；在 `controlled-layout.spec.ts` 的 viewports 里增加 `[1000, 700]` 和 `[1241, 800]`，并断言 `.sidebar-nav` 右缘小于等于 `.dock-utilities` 左缘。
- **依赖与风险**：与 FE-VIS-01 互斥（选 A 时本条作废）。
- **改动范围**：
  - 修改 `frontend/src/styles/shell.css`
  - 修改 `frontend/tests/browser/controlled-layout.spec.ts`
- **前置依赖**：FE-VIS-01 裁决结果为选项 B
- **完成判据**：
  - [ ] 在 1241、1200、1100、1000、961 宽度下，`.sidebar-nav` 的 `scrollWidth <= clientWidth`（或启用了横向滚动），并且 `getBoundingClientRect().right <= .dock-utilities.left - 4`
  - [ ] `npx playwright test tests/browser/controlled-layout.spec.ts` 通过（含新增宽度）
- **工作量**：S

---

### FE-A11Y-01 · 焦点指示只靠低对比阴影（P2，CONFIRMED）

- **位置**：`tokens.css:187`（light `--focus-ring: 0 0 0 3px rgba(30,58,110,0.22)`）、`:339`（sepia 0.24）、`:482`（dark 0.32）。只用它作焦点指示的规则有：
  - `views/dialogue.css:96-99` `.qa-inline-cite:focus-visible { box-shadow: var(--focus-ring); outline: none; }`
  - `views/dialogue.css:1380-1389` `.qa-scope-toggle input:focus-visible + .qa-scope-option { box-shadow: var(--focus-ring) }`
  - `views/dialogue.css:2385-2387` `.reader-scope-item:has(input:focus-visible)`
  - `views/reader-bilingual.css:714-717` `.bilingual-block:focus-visible { outline: none; box-shadow: var(--focus-ring); }`
  - `views/archive.css:1052-1056` `.library-file-box:has(input:focus-visible)`
  - `views/welcome.css`、`views/run-stage.css`、`views/studio.css` 共 12 处（`grep -rn "var(--focus-ring)" frontend/src/styles`）。
  - `.input:focus-visible`（`primitives.css:473-479`）同时把边框改成 `--primary`（11:1），可以接受。
- **现象与证据**：`fevis_contrast.txt` 中焦点环阴影在卡片底上的对比度：宣石 1.49、暖羊皮 1.54、黑曜 1.88，都低于 WCAG 2.2 SC 1.4.11 / 2.4.13 要求的 3:1。全局 `:focus-visible`（`base.css:179-182`，2px `--primary` outline）本身是合格的，但上面这些规则把它关掉了。
- **对用户的影响**：键盘用户在问答引文角标、资料范围开关、精读段落块上看不清焦点在哪里。
- **根因**：把装饰性的柔光环当作焦点指示。
- **修复方案**：
  1. 新增令牌 `--focus-outline: 2px solid var(--primary)`；`--focus-ring` 保留，只作附加光晕。
  2. 上述规则统一改为
     ```css
     .qa-inline-cite:focus-visible { outline: var(--focus-outline); outline-offset: 2px; box-shadow: var(--focus-ring); }
     .qa-scope-toggle input:focus-visible + .qa-scope-option,
     .reader-scope-item:has(input:focus-visible),
     .library-file-box:has(input:focus-visible),
     .bilingual-block:focus-visible { outline: var(--focus-outline); outline-offset: 2px; }
     ```
  3. 用 `grep -rn "outline: none" frontend/src/styles` 逐条复核：只有在同一规则或相邻规则里给了 outline 或强对比边框的，才允许保留 `outline: none`。
- **预期效果**：键盘 Tab 到这些控件时，出现与按钮一致的 2px 深蓝描边（暗色下为浅蓝），清晰可见。
- **验证方法**：Playwright 在问答页聚焦 `.qa-inline-cite` 和 `.qa-scope-toggle input`，读 computed `outline-style !== 'none'` 且 `outline-width >= 2px`；用 `fevis_contrast.cjs` 把 outline 颜色对卡片的对比度纳入检查（应大于等于 3）。
- **依赖与风险**：低；可能需要调整个别 `outline-offset`，避免被 `overflow: hidden` 的父级裁掉。
- **改动范围**：
  - 修改 `frontend/src/styles/tokens.css`
  - 修改 `frontend/src/styles/views/dialogue.css`
  - 修改 `frontend/src/styles/views/reader-bilingual.css`
  - 修改 `frontend/src/styles/views/archive.css`
  - 修改 `frontend/src/styles/views/run-stage.css`
  - 修改 `frontend/src/styles/views/studio.css`
  - 修改 `frontend/src/styles/views/welcome.css`
  - 修改 `frontend/src/styles/views/reading-map.css`
- **前置依赖**：无
- **完成判据**：
  - [ ] `grep -rn "var(--focus-ring)" frontend/src/styles` 的每个命中规则里都同时有 `outline:` 或 `border-color: var(--primary)`
  - [ ] Playwright 断言：问答页 `.qa-inline-cite`、`.qa-scope-option`，精读页 `.bilingual-block` 聚焦时 `outline-width` 不小于 2px
  - [ ] `cd frontend && npm run test` 全部通过
- **工作量**：S

---

### FE-A11Y-02 · 输入框边框对比度不足（P2，CONFIRMED）

- **位置**：`tokens.css:162`（light `--border-strong: rgba(18,22,31,0.21)`）、`:317`（sepia 0.24）、`:458`（dark 0.22）；用于 `.input / .textarea / select.input`（`primitives.css:424-440`）和 `.btn` 次按钮边框。
- **现象与证据**：`fevis_contrast.txt`：`--border-strong` 对卡片底的对比度为宣石 1.57、暖羊皮 1.62、黑曜 1.86。WCAG 1.4.11 要求表单控件的识别边界至少 3:1。
- **对用户的影响**：低视力用户难以分辨输入框范围；在暗色主题的深色卡片上，输入框几乎和底色融为一体。
- **根因**：为了「细线克制」压低了透明度。
- **修复方案**：只加强表单控件边框，不动卡片和分隔线：
  1. 新增令牌 `--control-border`：light `#8a909b`（对白 3.3:1）、sepia `#8c8475`、dark `#5d6678`（对 `#11141b` 约 3.1:1），**落地前用 `fevis_contrast.cjs` 加对 `--control-border / --surface` 的检查，确认不小于 3**。
  2. `primitives.css` 中 `.input, .textarea, select.input` 的 `border` 改用 `var(--control-border)`；`.btn-secondary` 可以继续用 `--border-strong`（按钮有文字，可以识别）。
- **预期效果**：输入框四边变成清晰的中灰细线，整体仍然克制。
- **验证方法**：运行对比度探针；截图对照设置页和首页输入框。
- **依赖与风险**：视觉上会略微变重，需要人工看一眼；可能影响 `controlled-layout` 截图基线（若有）。
- **改动范围**：
  - 修改 `frontend/src/styles/tokens.css`
  - 修改 `frontend/src/styles/primitives.css`
- **前置依赖**：无
- **完成判据**：
  - [ ] 三档主题 `--control-border / --surface` 的对比度都不小于 3.0（探针输出）
  - [ ] `.input` 的 computed `border-color` 等于新令牌值
  - [ ] `cd frontend && npm run test` 全部通过
- **工作量**：S

---

### FE-VIS-04 · CSS 总 gzip 上升：归因与削减（P2，CONFIRMED）

- **位置**：见第 7 节。
- **现象与证据**：`check:bundle` 实测总 CSS gzip 69,762B，Gemini 计划写的旧基线是 63,327B（61.8 KiB），目标不超过 55 KiB。本审查对 dist 各 chunk 做 level-9 gzip，合计 69,192B（不含 `fonts-cjk`），口径接近。
  - **主因是新增功能**：未跟踪新文件 `reader-bilingual.css`（源 27.6 KB）和 `reader-focus.css`（12.6 KB）构建为 `pdfMatch-*.css`，5,381B gzip；`reading-map.css` 拆出为 901B，但 `run-stage.css` 净增 +890B（源 gzip）。
  - **第三档主题和原语扩充**：`tokens.css` +1,096B、`primitives.css` +1,247B、`shell.css` +588B（源 gzip，HEAD→现在），导致首屏 CSS 从 14,644 升到 16,128。
  - **重复和死代码只是次因**：跨文件重复选择器 15 个（约 2.9 KB 源）；同一文件内重复声明同一选择器 77 处（约 9.2 KB 源，`dialogue.css` 2.9 KB、`primitives.css` 1.8 KB、`run-stage.css` 1.3 KB、`base.css` 1.2 KB）；无引用类名约 45 个（约 6.0 KB 源，以 `primitives.css` 的 `.reasoning-surface`、`.page-intro`、`.callout`、`.list-row`、`.segmented-btn` 等为主）；29 个未用令牌（约 1.5 KB 源，三档合计）。
  - Gemini 在 `IMPROVEMENT_PLAN` 里多次写「包体更轻」（64,155B → 66,677B → 67,379B），数字本身就在一路上升。
- **对用户的影响**：首屏 CSS 多 1.5 KB，影响很小；总量仍在 85 KiB 预算内。问题主要在于自述目标落空、可维护性下降。
- **根因**：功能增加而没有同步清理；同一文件内「补丁式」重复声明较多。
- **修复方案**：
  1. 删除无引用类名（以 `_review_tmp/fevis_css_audit.txt` 的清单为准，**逐个 grep 确认**，排除 `.markedContent`（pdf.js 内部类）、`.status-badge`、`.ghost`、`.sm` 等可能由模板字符串动态拼接的类）。
  2. 合并同一文件内重复的选择器。重点：`dialogue.css:33/42` 那组 `.qa-header, .reader-head, ...` 的共用规则，与后面 416/2113/1234/2253 行的单独规则合并；`primitives.css:424/454/501`（`.textarea`、`select.input`）；`primitives.css:796-850` 的 stamp `::before` 两段合一。
  3. 跨文件重复：`.cite-ref*` 删除 `run-stage.css:3396-3432`，保留 `primitives.css:1084-1118`（需要先对比差异，把 run-stage 中的差异部分改写为 `.run-report .cite-ref` 限定选择器）；`.live-preview-notes` 只保留一处；`print` 媒体查询中 `run-stage.css:5265` 与 `print.css:858` 的隐藏列表合并到 `print.css`。
  4. 删除 29 个未用令牌（见 FE-VIS-07）和 `.celestial-canvas` 规则（见 FE-VIS-06）。
  5. `print.css:858-890` 的隐藏列表里，`.floating-dock-shell`、`.floating-dock`、`.global-header`、`.app-nav`、`.app-header`、`.topbar`、`.dag-view` 等已不存在的类可以删除。
  6. **预算目标调整**：上面几项合计预计可以削减 3–4.5 KB gzip，总量回到约 64.5–66 KB。要达到 55 KiB 还需要再砍约 9 KB，只有对 `run-stage.css`（5,303 行，13.3 KB gzip）做覆盖率驱动的重写才可能做到。建议把 `scripts/check-bundle.mjs` 和文档里的目标改为「不超过 66 KiB，且不再上升」，并在 `docs/IMPROVEMENT_PLAN.md` 中更正「包体更轻」的说法。
- **预期效果**：视觉无变化；总 CSS gzip 下降 3–4.5 KB，首屏下降约 0.5 KB。
- **验证方法**：`npm run build && npm run check:bundle`（由执行修复的 agent 运行），记录前后数值；`node _review_tmp/fevis_css_audit.cjs <frontend>`，重复和死类数应显著下降；`npx playwright test tests/browser/controlled-layout.spec.ts` 无回归。
- **依赖与风险**：删除类名前必须全仓 grep，含 `tests/`、`.ts` 中拼接的类名；`cite-ref` 合并时注意 RunPage 的样式差异。
- **改动范围**：
  - 修改 `frontend/src/styles/primitives.css`
  - 修改 `frontend/src/styles/views/dialogue.css`
  - 修改 `frontend/src/styles/views/run-stage.css`
  - 修改 `frontend/src/styles/views/archive.css`
  - 修改 `frontend/src/styles/views/reader-focus.css`
  - 修改 `frontend/src/styles/base.css`
  - 修改 `frontend/src/styles/print.css`
  - 修改 `frontend/src/styles/shell.css`（仅 `.live-preview-notes` 去重）
  - 修改 `frontend/scripts/check-bundle.mjs`（仅当调整目标阈值时）
  - 修改 `docs/IMPROVEMENT_PLAN.md`（更正体积表述）
- **前置依赖**：FE-VIS-06、FE-VIS-07（先删孤儿和令牌，再统计）
- **完成判据**：
  - [ ] `npm run check:bundle` 的 `cssGzipBytes` 不超过 66,000
  - [ ] `fevis_css_audit.cjs` 输出：跨文件重复选择器不超过 5 个，无引用类名不超过 10 个（都有注释说明保留原因）
  - [ ] `npm run test` 和 `npx playwright test tests/browser/controlled-layout.spec.ts` 通过
- **工作量**：M

---

### FE-VIS-05 · 按钮体系没有真正统一（P2，CONFIRMED）

- **位置**：`frontend/src/components/ReaderTranslationPane.tsx:539-626`（`bilingual-mode-btn`、`bilingual-toggle-btn`、`bilingual-swatch-btn`、`bilingual-tool-btn`），样式在 `views/reader-bilingual.css`；`UploadedPdfReader.tsx` 和 `ReaderPage.tsx` 中的 `reader-mobile-switch-btn`；`PdfRegionCrop.tsx` 中的 `pdf-crop-zoom-btn`（`reader-bilingual.css:970-982`，硬编码 `rgba(18,22,31,.78)` 和 `#faf9f5`）。
- **现象与证据**：`fevis_buttons.txt`：
  - 现在：`<button>` 323 个，接入 `.btn` 的 252 个，私造类族 39 个。
  - HEAD：252 个，`.btn` 195 个，私造类族 35 个。
  - 新增的私造族包括 `bilingual-mode-btn ×5`、`bilingual-tool-btn ×5`、`bilingual-toggle-btn ×3`、`bilingual-swatch-btn ×3`、`masthead-theme-btn ×2`、`reader-mobile-switch-btn ×4`、`pdf-crop-zoom-btn`。
  - `ReaderTranslationPane` 里有第二套色温切换器（`宣石亮色 / 暖羊皮护眼 / 黑曜暗室`），与顶栏切换器样式和交互都不同，通过 MutationObserver 回写主题（`theme.ts` 注释可证）。
  - 计划自述「清退 35 类私造按钮」，与实际不符。
- **对用户的影响**：精读页的按钮在高度、圆角、hover、禁用、焦点表现上与全站不一致；同一功能（切换主题）出现两套 UI。
- **根因**：新功能在没有复用 `primitives.css` 原语的情况下单独开发。
- **修复方案**：
  1. 纯译文 / 双语切换：改用 `.segmented` 原语（`primitives.css` 中已有），`<div className="segmented" role="group">` 内放 `<button className="btn btn-sm" aria-pressed>`。
  2. `bilingual-toggle-btn` 和 `bilingual-tool-btn`：改为 `className="btn btn-ghost btn-sm"`，激活态用 `aria-pressed="true"`（`primitives.css:235-241` 已提供统一激活样式）。
  3. 主题色块：删除面板内这套切换器，改为复用一个抽出来的组件 `components/ThemeSwitch.tsx`（顶栏和面板共用，内部调用 `useTheme().select`），同时去掉 `theme.ts` 里为外部改写 `data-theme` 而设的 MutationObserver 分支。
  4. `pdf-crop-zoom-btn`：改为 `btn btn-ghost btn-xs icon-button`，背景用 `--z3-loupe`；`reader-mobile-switch-btn` 改为 `.segmented`。
  5. 删除 `reader-bilingual.css` 中对应的私造按钮样式。
- **预期效果**：精读页工具条按钮的高度统一为 28px、圆角 6px，hover 和焦点和全站一致；主题切换只有一种外观。
- **验证方法**：重跑 `fevis_buttons.cjs`，私造族数应不超过 32（其余为 tab、列表项、引用角标等合理例外）；`ReaderTranslationPane.test.tsx` 通过；Playwright `controlled-reader-focus.spec.ts` 通过。
- **依赖与风险**：要改 `ReaderTranslationPane.test.tsx` 中按类名查询的断言；`ThemeSwitch` 抽出后 `App.tsx` 也要改用它（与 FE-VIS-02 第 4 步协同）。
- **改动范围**：
  - 修改 `frontend/src/components/ReaderTranslationPane.tsx`
  - 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
  - 修改 `frontend/src/components/PdfRegionCrop.tsx`
  - 修改 `frontend/src/components/UploadedPdfReader.tsx`
  - 修改 `frontend/src/pages/ReaderPage.tsx`（仅 `reader-mobile-switch-btn`）
  - 修改 `frontend/src/styles/views/reader-bilingual.css`
  - 新增 `frontend/src/components/ThemeSwitch.tsx`
  - 修改 `frontend/src/App.tsx`（改用 `ThemeSwitch`）
  - 修改 `frontend/src/lib/theme.ts`
  - 修改 `frontend/src/styles/shell.css`（切换器样式迁移或复用）
- **前置依赖**：FE-VIS-02（色块选择器修正）、FE-COPY-02（同改 `ReaderTranslationPane.tsx` 文案，建议同批）
- **完成判据**：
  - [ ] `grep -c "bilingual-mode-btn\|bilingual-tool-btn\|bilingual-toggle-btn\|bilingual-swatch-btn\|pdf-crop-zoom-btn\|reader-mobile-switch-btn" frontend/src -r` 为 0
  - [ ] 全站只有一个色温切换组件（`grep -rn "THEME_OPTIONS.map" frontend/src` 只在 `ThemeSwitch.tsx` 命中）
  - [ ] `fevis_buttons.cjs` 输出 `privateClassFamilies <= 32`
  - [ ] `npm run test` 和 `npx playwright test tests/browser/controlled-reader-focus.spec.ts` 通过
- **工作量**：M

---

### FE-VIS-06 · `CelestialCanvas` 已成孤儿组件，残留未清（P2，CONFIRMED）

- **位置与证据**：
  - `frontend/src/components/CelestialCanvas.tsx`（432 行，本次仍有 418 行 diff）：全仓没有任何 `import`（`grep -rn "CelestialCanvas" src --include=*.tsx` 只命中文件自身和一条注释）。
  - `NewResearchPage.tsx:105-110`：注释「实时驱动全屏 CelestialCanvas 几何拓扑形变」，仍在写 `document.documentElement.dataset.researchMode`，现在没有任何消费者（只有这个孤儿组件读它）。
  - `surfaces.css:16-30`：`.celestial-canvas` 规则（注释「兼容保留类」）。
  - `tokens.css:252`：注释「供 introRender / CelestialCanvas 读取」。
  - `print.css:869`：`.celestial-canvas` 在打印隐藏列表中。
  - `App.tsx:547`：顶栏同时挂着 `celestial-dock sidebar` 兼容类；`shell.css:84-104` 用 `.editorial-masthead, .celestial-dock` 双选择器。
  - `App.test.tsx:63-65` 断言 `header.editorial-masthead.celestial-dock.sidebar` 存在、`canvas.celestial-canvas` 不存在。
  - `styles/README.md` 仍以 `<CelestialCanvas />` 作为叙述对象。
- **对用户的影响**：没有直接视觉影响；增加维护成本，后续 agent 可能误以为画布仍在用。若 FE-VIS-01 选择恢复方向 A，则需要重新接回这个组件。
- **根因**：撤掉调用点后没有清理。
- **修复方案**（以 FE-VIS-01 裁决不恢复星轨画布为前提）：
  1. 删除 `CelestialCanvas.tsx`。
  2. 删除 `NewResearchPage.tsx:105-110` 的 `researchMode` effect。
  3. 删除 `surfaces.css:16-30`、`print.css` 中的 `.celestial-canvas`。
  4. 去掉 `App.tsx` 顶栏上的 `celestial-dock` 类，`shell.css` 中的 `.celestial-dock` 选择器改为只用 `.editorial-masthead`（或选项 A 后的新类名）；`shell.css:43-70` 里 `data-intro-stage` 相关的 `.celestial-dock` 改名。
  5. `App.test.tsx:63-65` 只断言 `header.editorial-masthead`（或新侧栏）。
  6. 更新 `tokens.css:252` 注释和 `styles/README.md`。
- **预期效果**：视觉无变化；死文件减少约 430 行。
- **验证方法**：`npm run lint`、`npx tsc --noEmit`、`npm run test`。
- **依赖与风险**：如果 FE-VIS-01 裁决恢复方向 A，本条改为「重新接入」而不是删除。
- **改动范围**：
  - 删除 `frontend/src/components/CelestialCanvas.tsx`
  - 修改 `frontend/src/pages/NewResearchPage.tsx`
  - 修改 `frontend/src/styles/surfaces.css`
  - 修改 `frontend/src/styles/print.css`
  - 修改 `frontend/src/styles/shell.css`
  - 修改 `frontend/src/styles/tokens.css`（仅注释）
  - 修改 `frontend/src/App.tsx`（仅去掉兼容类名）
  - 修改 `frontend/src/App.test.tsx`
  - 修改 `frontend/src/styles/README.md`
- **前置依赖**：FE-VIS-01 裁决
- **完成判据**：
  - [ ] `grep -rni "celestial" frontend/src` 无输出（或只剩 README 历史说明）
  - [ ] `cd frontend && npm run lint && npx tsc --noEmit && npm run test` 通过
- **工作量**：S

---

### FE-VIS-07 · 令牌治理：未用令牌、重复滤镜、硬编码主题色与 z-index（P2，CONFIRMED）

- **位置与证据**：
  1. 未用令牌 29 个（`fevis_tokens.cjs`）：`--text-3xl --text-display --text-hero --reading-bilingual-size --radius-none --radius-2xl --space-12 --dock-height --dock-offset --monolith-max --ease-spring-subtle --duration-slow --z-subnav --z0-canvas --z0-grid-major --z0-grid-dot --blur-dock --blur-popover --monolith-glow --bg-subtle --surface-light-table-bar --paper-white --pdf-page-filter --glass --text-inverse --primary-hover --primary-active --ink-2 --sidebar-accent`（其中部分在三档里各定义一次）。
  2. `--pdf-page-filter`（`tokens.css:155/311/452`）没有人引用，实际的柔光滤镜写死在 `views/reader-bilingual.css:13-33`（`sepia(0.15) brightness(0.97) contrast(0.95)` 等），值也和令牌不同。
  3. 硬编码主题色：`views/reader-bilingual.css:20-23`（`#f6f0e2`）、`:322-357`（色块按钮 6 处 hex）、`:927`（`#ffffff`）、`:940`（`#f6f5f0`）、`:973-978`（`rgba(18,22,31,.78)` / `#faf9f5`）；`views/welcome.css` 35 处（见 FE-VIS-02）；`shell.css:363-373`。PDF 页面白底（`dialogue.css:1985`、`composer.css:1873`）用于模拟纸张，属于合理例外，加注释即可。
  4. 硬编码 z-index：`views/composer.css:382`、`views/run-stage.css:3627` 均为 `z-index: 3`，绕过了 `--z-*` 标尺。
  5. `tokens.css` 未分层，任何 `@layer` 内的 `:root` 令牌覆盖都会失效（见 FE-VIS-02 第 5 点），`styles/README.md` 没有写明这一点。
  6. `--radius-lg / --radius-xl / --radius-2xl` 都是 12px，阶梯形同虚设（`tokens.css:55-57`）。
- **对用户的影响**：没有直接视觉影响；令牌形同虚设，后续改主题时容易漏改。
- **根因**：重做令牌时保留了大量兼容变量，新组件又没有走令牌。
- **修复方案**：
  1. 删除上述 29 个未用令牌（删除前全仓 grep，含 `.ts` 中 `getPropertyValue('--...')` 的读取，例如 `introRender.ts` 读的 `--orbit-*` 都在用，不能删）。
  2. `reader-bilingual.css:13-33` 改为 `filter: var(--pdf-page-filter)`，并把 `tokens.css` 三档 `--pdf-page-filter` 的值改为现有硬编码值（亮色 `sepia(0.15) brightness(0.97) contrast(0.95)`，在 `[data-pdf-soft-glare='true']` 时启用）。
  3. `reader-bilingual.css:20-23` 改用 `var(--paper-white)`（并删除第 1 步中对 `--paper-white` 的删除），`:927/:940` 改用 `var(--paper-white)`；`:973-978` 改用 `var(--tooltip-bg)` / `var(--tooltip-text)`。
  4. 两处 `z-index: 3` 改为 `var(--z-frame)` 或新增 `--z-raised: 3`。
  5. `--radius-xl`、`--radius-2xl` 合并到 `--radius-lg`，全仓替换引用。
  6. `styles/README.md` 增加一条：「`tokens.css` 是未分层声明，视图层不能在 `:root` 上覆盖令牌，需要改值请直接改 `tokens.css`。」
- **预期效果**：视觉无变化（滤镜值保持一致）；令牌数量从 189 降到约 165。
- **验证方法**：`node _review_tmp/fevis_tokens.cjs frontend` 输出 unused 为 0；`grep -nE "#[0-9a-fA-F]{6}" frontend/src/styles/views/reader-bilingual.css` 只剩加了注释的纸张白；对精读页做暖羊皮截图对比。
- **依赖与风险**：删除 `--paper-white` 等令牌前先确认第 3 步是否要用到。
- **改动范围**：
  - 修改 `frontend/src/styles/tokens.css`
  - 修改 `frontend/src/styles/views/reader-bilingual.css`
  - 修改 `frontend/src/styles/views/composer.css`
  - 修改 `frontend/src/styles/views/run-stage.css`
  - 修改 `frontend/src/styles/README.md`
  - 修改引用 `--radius-xl / --radius-2xl` 的 CSS 文件（执行前用 `grep -rln "radius-xl\|radius-2xl" frontend/src/styles` 列出，并补进本清单）
- **前置依赖**：FE-VIS-02（`reader-bilingual.css:9-11` 先删）
- **完成判据**：
  - [ ] `fevis_tokens.cjs` 报告 `unused: 0`
  - [ ] `grep -rn "z-index: [0-9]" frontend/src/styles | grep -v "var(" | grep -vE "z-index: (0|1|2|-1)\b"` 无输出
  - [ ] `cd frontend && npm run test` 通过；精读页暖羊皮 PDF 柔光视觉不变（截图对比）
- **工作量**：S

---

### FE-COPY-03 · 新增字符图标（P2，CONFIRMED）

- **位置与证据**（HEAD 中都不存在，只有 `TaskTemplatePicker.tsx` 的 `↔` 是旧有的）：
  - `BuiltinRoleGallery.tsx:266`：`{selected ? ' ✓' : ''}`
  - `BuiltinRoleGallery.tsx:269`：`` `● ${pKeys} Keys 轮询` `` 和 `'○ 未设 Key'`
  - `AgentSquarePage.tsx:412`：`● 高可用池化防线`
  - `AgentSquarePage.tsx:507`：`● {dirtyEntries.length} 项角色绑定待保存`
  - `NewResearchPage.tsx:1211`：`填入 ↵`
  - `QaPage.tsx:966`：`填入草稿 ↵`
- **对用户的影响**：违背「图标只用 AppIcon（lucide）」；这些字符在不同字体下渲染不一致（Windows 雅黑的 `●` 偏大），而且会被读屏朗读成「黑色圆点」。
- **修复方案**：
  - `✓` → `<AppIcon name="check" size={12} aria-hidden="true" />`
  - `●/○` → `<i className="status-dot is-ok|is-muted" aria-hidden="true" />`（复用 `shell.css` 里运行脉冲签的点样式，或新增 6px 圆点原语），文字保留 `3 个 Key 轮询` / `未设 Key`
  - `↵` → `<AppIcon name="corner-down-left" size={12} aria-hidden="true" />`（若 `AppIcon` 未注册该图标，就在 `AppIcon.tsx` 中按现有方式补上 lucide 的 `CornerDownLeft`）
  - `TaskTemplatePicker.tsx:165` 的 `↔` 同样改为 `arrow-left-right`
- **预期效果**：图标风格统一为 1.7 描边的 lucide 线性图标。
- **验证方法**：用本报告第 1 节的 node 正则扫描（`[\u2190-\u21FF\u25A0-\u25FF\u2700-\u27BF\u2B00-\u2BFF]`）扫 `frontend/src/**/*.tsx` 的 JSX 文本，结果为空（注释除外）。
- **依赖与风险**：AgentSquarePage 第 412 行会被 FE-COPY-02 改写，两条需要同批处理。
- **改动范围**：
  - 修改 `frontend/src/components/BuiltinRoleGallery.tsx`
  - 修改 `frontend/src/pages/AgentSquarePage.tsx`
  - 修改 `frontend/src/pages/NewResearchPage.tsx`
  - 修改 `frontend/src/pages/QaPage.tsx`
  - 修改 `frontend/src/components/TaskTemplatePicker.tsx`
  - 修改 `frontend/src/components/AppIcon.tsx`（仅当需要注册新图标）
  - 修改 `frontend/src/styles/primitives.css`（仅当新增 `.status-dot` 原语）
- **前置依赖**：FE-COPY-02（同文件，同批）
- **完成判据**：
  - [ ] `grep -rn "✓\|●\|○\|↵\|↔" frontend/src --include=*.tsx | grep -v "^\s*//\|\* "` 无输出
  - [ ] `cd frontend && npm run test` 通过
- **工作量**：S

---

### FE-COPY-04 · 栏目名、标题、眉题重复且不一致（P2，CONFIRMED）

- **位置与证据**：
  - `lib/pageMeta.ts:15-22`：`stage` 由「立题 / 研讨 / 求证 / 研读 / 归档 / 文献 / 协同 / 准则」改成与导航同名的「工作台 / 学术问答 / ……」。于是 `PageHeader` 的眉题「§ 05 · 任务记录」紧接着大标题「任务记录」，同一个词连着出现两次（`shot-sepia-d-history.png`）。
  - 移动端问答页：顶栏「§ 02 学术问答」、页内「§ 02 · 学术问答」+ 标题「学术问答」、再下面「§ 02 · 循证学术研讨」（`shot-dark-m-qa.png`），同一节号出现三次。
  - `App.tsx:71` 中 `PAGE_TITLE` 写的是 `'科研工作台'`，导航和 `PAGE_META` 写的是 `'工作台'`，移动顶栏显示「§01 科研工作台」。
  - `OnboardingTour.tsx:10,16,22` 仍用旧栏目名「§ 01 · 立题与选型」「§ 02 · 原文对勘」「§ 03 · 同源成稿」，和新栏目名对不上。
- **对用户的影响**：期刊式「§ 节号 · 栏目」原本承担的是「栏目名」，与「页标题」分属两层；改成同名之后层次消失，变成机械重复。
- **根因**：Batch 3A 为了「顶栏书眉与主导航严格同词」，改动了 `stage` 的语义。
- **修复方案**（二选一，推荐 1）：
  1. 恢复 `stage` 为两字栏目名（HEAD 版：立题 / 研讨 / 求证 / 研读 / 归档 / 文献 / 协同 / 准则），顶栏书眉显示「§ 05 · 归档」，与页标题「任务记录」形成「栏目 / 篇名」两层；`note` 保留新写法。
  2. 若坚持同词：`PageHeader` 眉题只显示 `§ 05` 和卷期，不重复栏目名。
  - 同时：`App.tsx:71` 改为 `'工作台'`；`QaPage` 页内多余的「§ 02 · 学术问答」眉题删去一处，只保留一个节号；`OnboardingTour.tsx` 三步的 `code` 与最终栏目名对齐。
- **预期效果**：每页节号只出现一次；眉题和标题不再同词连读。
- **验证方法**：截图对照 `/history`、`/qa`（390 宽）；`grep -n "科研工作台" frontend/src/App.tsx` 无输出。
- **依赖与风险**：`pageMeta` 被 `PageHeader`、顶栏书眉、tour 共用；改动前跑 `grep -rn "PAGE_META\[.*\]\.stage\|\.stage\b" frontend/src`。
- **改动范围**：
  - 修改 `frontend/src/lib/pageMeta.ts`
  - 修改 `frontend/src/App.tsx`（仅 `PAGE_TITLE`）
  - 修改 `frontend/src/components/OnboardingTour.tsx`
  - 修改 `frontend/src/pages/QaPage.tsx`（仅删重复眉题）
  - 修改 `frontend/src/components/PageHeader.tsx`（仅当选方案 2）
- **前置依赖**：FE-COPY-01（同属刊头文案，同批）
- **完成判据**：
  - [ ] 任一页面 DOM 中 `§ 0N` 文本节点不超过 2 个（顶栏书眉一个、页头一个）
  - [ ] `PageHeader` 眉题栏目名不等于 `<h1>` 文本（Vitest：渲染 `HistoryPage` 断言 `.page-header-kicker` 不包含 `h1.textContent`）
  - [ ] `cd frontend && npm run test` 通过
- **工作量**：S

---

### FE-VIS-08 · 跳转链接阴影漏进视口（P3，CONFIRMED）

- **位置**：`frontend/src/styles/base.css:228-247`：`.skip-link { top: var(--space-4); transform: translateY(-160%); box-shadow: var(--shadow-popover); }`
- **现象与证据**：链接高约 36px，上移 160% 后底边约在 y=-6px；`--shadow-popover` 的第一层是 `0 10px 28px -8px`，阴影向下偏移 10px、模糊 28px，于是在每页左上角（x 0–130，y 0–10）留下一块灰斑。全部截图左上角都能看到，例如 `shot-light-d-home.png`、`mast-961.png`。
- **修复方案**：`.skip-link` 非聚焦时 `box-shadow: none; transform: translateY(calc(-100% - var(--space-4) - 12px));`；`.skip-link:focus` 再加回 `box-shadow: var(--shadow-popover)`。
- **预期效果**：左上角灰斑消失，按 Tab 时跳转链接照常滑入。
- **验证方法**：截图左上角 10×130 区域的像素与背景色一致；Tab 一次后 `.skip-link` 可见。
- **依赖与风险**：无。
- **改动范围**：
  - 修改 `frontend/src/styles/base.css`
- **前置依赖**：无
- **完成判据**：
  - [ ] 非聚焦状态下 `getComputedStyle(.skip-link).boxShadow === 'none'`
  - [ ] Playwright 截图左上角 (5,5) 像素等于 `--z0-desk`
- **工作量**：S

---

### FE-A11Y-03 · 顶栏小目标（P3，CONFIRMED）

- **位置**：`shell.css:321-336` `.masthead-theme-btn { height: 22px }`；`shell.css:467` `.dock-recent-all`（实测 50×20）。
- **现象与证据**：`fevis_masthead.txt` 中 `smallTargets: ["dock-recent-all:50x20","masthead-theme-btn:50x22", ...]`，低于 WCAG 2.2 SC 2.5.8 的 24×24。
- **修复方案**：`.masthead-theme-switch { height: 30px }`、`.masthead-theme-btn { height: 24px }`；`.dock-recent-all { min-height: 24px; display: inline-flex; align-items: center }`。
- **预期效果**：切换器略高 2px，视觉几乎不变。
- **验证方法**：重跑 `fevis_masthead.cjs`，`smallTargets` 为空。
- **改动范围**：
  - 修改 `frontend/src/styles/shell.css`
- **前置依赖**：FE-VIS-01 裁决（选 A 时切换器移入侧栏，尺寸一并调整）
- **完成判据**：
  - [ ] `fevis_masthead.cjs` 所有宽度下 `smallTargets` 为空数组
- **工作量**：S

---

### FE-VIS-09 · 无含义装饰数据（P3，PLAUSIBLE）

- **位置与证据**：
  - `RunFingerprint.tsx:11-19, 35-53`：没有子问题数据时，用固定权重数组 `[0.38, 0.62, 0.48, 0.84, ...]` 加上耗时和 token 的对数，生成 8 根「参考谱线」。这是伪数据（HEAD 已有，本次保留）。
  - `WelcomePage.tsx:276-283`：欢迎页右上角显示「引文对勘 17 / 34」和图注「已核验 17 · 待核 17 · 50%」，数字来自演示动画（`introRender` 图谱），不是真实数据（截图 `shot-dark-d-welcome.png`）。
  - 组件注释仍写「夫琅禾费光谱条码」（`RunFingerprint.tsx:22-26`），`ResearchSpectrum` 的类名是 `fraunhofer-*`（`run-stage.css:1863-1935`），但视觉已经是单色堆叠条，不存在光谱回潮。
- **对用户的影响**：违背 10-29「动效要数据驱动、有含义」。欢迎页的数字容易被误读为真实统计。
- **修复方案**：
  1. `RunFingerprint`：无数据时只显示一条中性虚线和「—」，删除 `buildPassiveTicks`。
  2. `WelcomePage`：右上角计数改为说明性文字「示意：引文逐条核对」，或删除计数只保留图注「示意图」。
  3. 注释和类名中的「夫琅禾费 / fraunhofer」改为「coverage」，避免后续 agent 误回光谱隐喻（类名修改要同步 `run-stage.css`）。
- **预期效果**：任务记录列表中尚无数据的行不再出现假条码；欢迎页不再有看起来像统计数字的演示值。
- **验证方法**：`RunFingerprint` 单测：`spectrum=[]` 时渲染的 `.run-print-line` 数量为 0。
- **依赖与风险**：是否属于问题需要用户确认（欢迎页演示数字可能被视为插图的一部分）。
- **改动范围**：
  - 修改 `frontend/src/components/RunFingerprint.tsx`
  - 修改 `frontend/src/components/WelcomePage.tsx`
  - 修改 `frontend/src/components/ResearchSpectrum.tsx`
  - 修改 `frontend/src/styles/views/run-stage.css`（仅类名重命名）
- **前置依赖**：FE-COPY-02（同改 `WelcomePage.tsx`）
- **完成判据**：
  - [ ] `grep -rn "buildPassiveTicks\|fraunhofer\|夫琅禾费" frontend/src` 无输出
  - [ ] `cd frontend && npm run test` 通过
- **工作量**：S

---

### FE-COPY-05 · 原始英文状态文本直出（P3，CONFIRMED）

- **位置**：`frontend/src/api/client.ts:325`（`let detail = res.statusText || ...`），以及 720、825、1239、1403 等多处同样写法；人话化只覆盖了 502 和 503（`client.ts:195-201`）。
- **现象与证据**：后端不可达时，启动屏显示「无法连接服务端 / Internal Server Error」（截图 `shot-light-d-home.png` 首轮）。
- **修复方案**：在 `formatErrorBody` 或统一出口加映射：状态码 500 且正文非 JSON 时显示「服务端内部错误（HTTP 500），请稍后重试；若持续出现请查看服务日志。」；其他 4xx/5xx 显示「请求失败（HTTP {status}）」，不再透出 `statusText`。
- **依赖与风险**：与 API / 前端架构报告可能有重叠；以 API 报告的 client 错误处理条目为主，本条只作文案补充。
- **改动范围**：
  - 修改 `frontend/src/api/client.ts`
  - 修改 `frontend/src/api/client.test.ts`
- **前置依赖**：与 API 报告中 `client.ts` 错误处理相关条目协调（若有，先做那条）
- **完成判据**：
  - [ ] `client.test.ts` 新增用例：500 且正文为纯文本时，`ApiError.message` 不包含 `Internal Server Error`
  - [ ] `cd frontend && npm run test` 通过
- **工作量**：S

---

## 5. 用户设计决策符合性核对表

| 决策 | 来源 / 日期 | 当前实现 | 结论 |
| --- | --- | --- | --- |
| 左侧边栏布局 | `frontend-redesign.md` / 09-27 | 52px 通栏顶栏（`App.tsx:547`），没有侧栏 | **违背**（另见下一行冲突） |
| 方向 A：悬浮胶囊 Dock + 无界星轨画布 | `HEAD:IMPROVEMENT_PLAN.md` 约 419 行 / 11-18（agent 记录的用户选择） | 胶囊和画布都已撤除 | **违背**（09-27 与 11-18 两项决策本身冲突，需用户裁决，见 FE-VIS-01） |
| 全程禁止 emoji | 09-27 | 未发现 emoji | 符合 |
| 图标只用 AppIcon（lucide） | 09-27 | 新增 `✓ ● ○ ↵` 字符图标 6 处 | **部分**（FE-COPY-03） |
| 科研学术出版物级高级感 + 贯穿全站的主题元素 | `feedback-spectral-line-theme.md` / 11-12 | 衬线字体、§ 节号和卷期号、OpticalMark、三线表、对位角标（9 处）、墨黑主钮；内页底纹和画布已撤 | **部分**：主题骨架在，但「对位角标贯穿全站」没有做到，内页偏素 |
| 不退回光谱 / 彩虹隐喻 | 11-12 | 视觉上已无光谱和彩虹；注释和类名仍有 fraunhofer | 符合（命名残留见 FE-VIS-09） |
| 不删成纯色极简 | 11-12 | 保留刊头体系和角标；整体克制 | 基本符合 |
| 反对大面积渐变色带、彩点、无含义装饰 | 10-29 | 无大面积渐变；欢迎页演示计数、运行指纹伪条码、恒定「已自动启用」卡属于无含义装饰 | **部分**（FE-VIS-09、FE-COPY-02） |
| 动效数据驱动、尊重 prefers-reduced-motion | 10-29 | `base.css:356-376` 全局降级（base 层 `!important` 优先级最高）；`IntroPlate.tsx:62-65, 333` 监听变化 | 符合 |
| 每页一句清雅古典骈句 + 白话小字 | `feedback-ui-copy-voice.md` / 09-30 | 题句全部改为白话长句，并与导语重复 | **违背**（FE-COPY-01） |
| 已落稿 6 句 | 09-30 | 一句都不在（HEAD 已缺失，本次又删除了骈句体例） | **违背** |
| 按钮、错误、删除确认、核验状态保持直白 | 09-30 | 主题按钮「宣石 / 暖羊皮 / 黑曜」、「阅读光学」、「选段晶片」、原始 `Internal Server Error` | **部分**（FE-COPY-02、FE-COPY-05） |
| 不用仙侠称谓、不堆生僻字、不冒充古籍 | 09-30 | 无仙侠称谓；但英文眉题和生造术语堆砌 | **部分**（FE-COPY-02） |
| 前端文案先给样稿再落代码 | 09-30 | 页面题句未经样稿直接替换 | **违背** |
| 核验与交付门限往放宽方向设计 | `feedback-gates-too-strict.md` / 11-22 | 首页恒显「五道硬核验门已启用」 | 文案层面相冲突（FE-COPY-02） |

---

## 6. 对比度测算表

来源：`_review_tmp/fevis_contrast.cjs` 解析 `tokens.css` 并算出 WCAG 2.x 对比度（半透明色已对 `--surface` 做 alpha 合成）。文本阈值 4.5，非文本 3.0。

| 主题 | 前景 / 背景 | 用途 | 比值 | 达标 |
| --- | --- | --- | --- | --- |
| 宣石 | `--text` / `--bg` | 正文 | 16.57 | 是 |
| 宣石 | `--text-muted` / `--surface` | 弱文本 | 6.54 | 是 |
| 宣石 | `--text-muted` / `--z1-well-deep` | 弱文本 / 深凹槽 | 5.01 | 是 |
| 宣石 | `--text-3` / `--z1-well` | 色温切换器文字 | 6.45 | 是 |
| 宣石 | `--primary-text` / `--surface` | 链接 | 12.81 | 是 |
| 宣石 | `--cta-fg` / `--cta-bg` | 主按钮 | 17.01 | 是 |
| 宣石 | `--on-danger` / `--danger-solid` | 实心危险钮 | 6.88 | 是 |
| 宣石 | `--danger-text` / `--danger-soft` | 危险徽章 | 7.63 | 是 |
| 宣石 | `--brass` / `--bg` | 古铜文字 | 5.87 | 是 |
| 宣石 | `--sidebar-muted` / `--sidebar-bg` | 顶栏弱文字 | 6.54 | 是 |
| 宣石 | `--chart-1..6` / `--surface` | 图表 | 6.18–8.75 | 是 |
| 宣石 | `--focus-ring` 阴影 / `--surface` | 焦点环 | **1.49** | **否** |
| 宣石 | `--border-strong` / `--surface` | 输入框边界 | **1.57** | **否** |
| 暖羊皮 | `--text` / `--bg` | 正文 | 13.56 | 是 |
| 暖羊皮 | `--text-muted` / `--z1-well-deep` | 弱文本 / 深凹槽 | 5.04 | 是 |
| 暖羊皮 | `--primary-text` / `--bg` | 链接 | 10.28 | 是 |
| 暖羊皮 | `--cta-fg` / `--cta-bg` | 主按钮 | 15.21 | 是 |
| 暖羊皮 | `--on-danger` / `--danger-solid` | 实心危险钮 | 7.33 | 是 |
| 暖羊皮 | `--brass` / `--brass-soft` | 古铜签 | 5.69 | 是 |
| 暖羊皮 | `--chart-1..6`（继承亮色）/ `--surface` | 图表 | 5.73–8.11 | 是 |
| 暖羊皮 | `--focus-ring` 阴影 / `--surface` | 焦点环 | **1.54** | **否** |
| 暖羊皮 | `--border-strong` / `--surface` | 输入框边界 | **1.62** | **否** |
| 黑曜 | `--text` / `--bg` | 正文 | 17.29 | 是 |
| 黑曜 | `--text-muted` / `--z3-loupe` | 弱文本 / 浮层 | 5.72 | 是 |
| 黑曜 | `--primary-text` / `--surface` | 链接 | 9.79 | 是 |
| 黑曜 | `--on-primary` / `--primary` | 蓝底按钮 | 8.15 | 是 |
| 黑曜 | `--cta-fg` / `--cta-bg` | 象牙主按钮 | 17.09 | 是 |
| 黑曜 | `--on-danger` / `--danger-solid` | 实心危险钮 | 4.83 | 是（余量小） |
| 黑曜 | `--mark` / `--mark-soft` | 朱砂签 | 5.18 | 是 |
| 黑曜 | `--chart-1..6` / `--surface` | 图表 | 7.45–10.31 | 是 |
| 黑曜 | `--focus-ring` 阴影 / `--surface` | 焦点环 | **1.88** | **否** |
| 黑曜 | `--border-strong` / `--surface` | 输入框边界 | **1.86** | **否** |
| 三档 | 禁用主按钮（opacity .46） | 参考，WCAG 豁免 | 2.83–4.37 | 豁免 |

结论：三档主题全部文本类配对（共 42 组 × 3）都达标，HEAD 时期深色实心危险钮的 2.74:1 已经修好。不达标的只有非文本类：焦点环阴影和控件边界（FE-A11Y-01 / 02）。全局 `:focus-visible` 的 2px `--primary` outline 对卡片底为 11.14 / 10.06 / 7.89，达标。

---

## 7. CSS 体积上升归因

### 7.1 构建产物构成（`frontend/dist/assets`，level-9 gzip，不含 `fonts-cjk`）

| chunk | 来源 | gzip (B) |
| --- | --- | --- |
| `index-*.css`（首屏） | tokens + base + surfaces + primitives + shell | 16,049 |
| `RunPage-*.css` | `views/run-stage.css` | 13,265 |
| `dialogue-*.css` | `views/dialogue.css` | 7,124 |
| `NewResearchPage-*.css` | `views/composer.css` | 5,660 |
| `pdfMatch-*.css` | **新增** `views/reader-bilingual.css` + `views/reader-focus.css` | 5,381 |
| `useSearchProfiles-*.css` | `views/studio.css` | 4,894 |
| `archive-*.css` | `views/archive.css` | 4,328 |
| `PrintableReport-*.css` | `print.css` | 3,934 |
| `WelcomePage-*.css` | `views/welcome.css` | 3,587 |
| `katex-*.css` | 第三方 | 3,500 |
| `ReadingMapPanel-*.css` | **新增拆分** `views/reading-map.css` | 901 |
| `PdfViewer-*.css` | `lib/pdfHighlight.css` | 569 |
| **合计** | | **69,192** |

源文件和 chunk 一一对应，没有发现同一份 CSS 被打进多个 chunk 的情况（映射脚本见第 1 节）。

### 7.2 源文件 gzip 变化（单文件 level-9，含注释；HEAD → 现在）

| 文件 | HEAD | 现在 | 差值 |
| --- | --- | --- | --- |
| `views/reader-bilingual.css`（新增） | 0 | 5,646 | +5,646 |
| `views/reader-focus.css`（新增） | 0 | 2,830 | +2,830 |
| `views/reading-map.css`（新增，从 run-stage / dialogue 拆出） | 0 | 1,192 | +1,192 |
| `primitives.css` | 8,262 | 9,509 | +1,247 |
| `tokens.css`（第三档主题） | 4,193 | 5,289 | +1,096 |
| `views/run-stage.css` | 16,759 | 17,649 | +890 |
| `shell.css` | 5,003 | 5,591 | +588 |
| `base.css` | 2,104 | 2,397 | +293 |
| `print.css` | 5,689 | 5,818 | +129 |
| `views/welcome.css`、`studio.css`、`pdfHighlight.css` | — | — | +95 |
| `views/composer.css` | 7,665 | 7,438 | −227 |
| `views/dialogue.css` | 10,616 | 9,885 | −731 |
| `surfaces.css` | 2,145 | 1,354 | −791 |
| `views/archive.css` | 6,865 | 5,313 | −1,552 |
| `views/reader-translation.css`（删除） | 1,644 | 0 | −1,644 |
| **合计** | 82,909 | 91,970 | **+9,061** |

**归因**：约 70% 来自新增的双栏精读和翻译功能样式（reader-bilingual + reader-focus 减去被删的 reader-translation，净增约 6.8 KB 源 gzip，构建后约 5.4 KB）；约 25% 来自第三档主题令牌和原语、外壳扩充（约 3.2 KB 源 gzip）；Gemini 的删减（archive、surfaces、dialogue）抵消了约 3 KB。「61.8 KiB 旧基线」测量时这些新功能还不存在，所以目标从一开始就不可比。

### 7.3 可削减量估算

| 项目 | 证据 | 源字节 | 估计 gzip 削减 |
| --- | --- | --- | --- |
| 同一文件内重复选择器（77 处） | `fevis_css_audit` 附加统计：dialogue 2,855、primitives 1,758、run-stage 1,319、base 1,223、archive 712、print 622… | 约 9,200 | 1.5–2.0 KB |
| 无引用类名（约 45 个，需逐个确认） | `fevis_css_audit.txt` | 约 6,000 | 1.0–1.5 KB |
| 跨文件重复选择器（15 个） | `.cite-ref*` ×4、print 列表、`.live-preview-notes`、`.pdf-viewer` 等 | 约 2,900 | 0.5 KB |
| 未用令牌（29 个 × 最多 3 档） | `fevis_tokens.cjs` | 约 1,500 | 0.3–0.4 KB（首屏） |
| `.celestial-canvas` 和 print 中已不存在的类 | FE-VIS-06、FE-VIS-04 | 约 600 | 0.1 KB |
| 私造按钮样式（精读面板） | FE-VIS-05 | 约 2,500 | 0.4 KB |
| **合计** | | **约 22,700** | **约 3.8–4.9 KB** |

清理后预计总 CSS gzip 约 64.3–65.4 KB。达到 55 KiB 还差约 9–10 KB，只能对 `run-stage.css` 做覆盖率驱动的重写（Chrome Coverage 跑 RunPage 的典型状态），或删减功能。建议把目标改为「不超过 66 KiB 且不再上升」（FE-VIS-04）。

---

## 8. Gemini 自述与实际不符清单

| # | 自述（出处） | 实际 | 证据 |
| --- | --- | --- | --- |
| 1 | 「清退 35 类私造按钮」（IMPROVEMENT_PLAN Batch 3A） | 私造按钮类族从 35 变成 39；新增 bilingual-*、reader-mobile-switch、pdf-crop-zoom、masthead-theme | `fevis_buttons.txt` |
| 2 | 「所有前景与背景配对均严格满足 WCAG AA」（`tokens.css:7`、`styles/README.md:5`） | 文本类达标；焦点环 1.49–1.88、输入边框 1.57–1.86 不达标 | 第 6 节 |
| 3 | 「总 CSS gzip 明显低于基线 61.8 KiB（目标 ≤ 55 KiB）」（FRONTEND_UPGRADE_PLAN 第四节第 3 条）；「包体更轻」（IMPROVEMENT_PLAN 多处） | 68.1 KiB；计划内记录的数值也在逐次上升（64,155 → 66,677 → 67,379） | 第 7 节 |
| 4 | 「`PAGE_VOICE` 古典骈句题句……值得坚定保留并放大」（FRONTEND_UPGRADE_PLAN 第一节第 3 条） | 被整体替换为白话长句 | FE-COPY-01 |
| 5 | 「宣石 / 暖羊皮 / 黑曜三档色温体系」全面落地 | 启动脚本、欢迎页、欢迎页切换按钮、切换器色块都没有适配暖羊皮 | FE-VIS-02 |
| 6 | 「激活 `.has-crop-marks`……形成贯穿全站的出版物视觉锚点」（FRONTEND_UPGRADE_PLAN Phase 1.3） | 只用在 9 处（设置页 5、运行报告 1、错误页 3） | `grep -rn has-crop-marks frontend/src` |
| 7 | 「零药丸」（`styles/README.md:7`） | `radius-full` / `999px` / `50%` 约 50 处，欢迎页主按钮、精读资料范围选择器都是胶囊形 | `grep -c` 统计 |
| 8 | 「清退……内页 `CelestialCanvas`」 | 调用点撤了，组件文件（432 行，本次仍在大改）、CSS、副作用、注释和测试断言都还在 | FE-VIS-06 |
| 9 | 「单一权威令牌源」（`tokens.css:2`） | 29 个令牌没人用；`--pdf-page-filter` 与硬编码滤镜重复；视图层 `:root` 覆盖因 tokens 未分层而无效；精读面板和欢迎页大量硬编码 hex | FE-VIS-07、FE-VIS-02 |
| 10 | 「页面目录：顶栏滚动书眉与主导航保持严格同词」（`pageMeta.ts:2`） | 同词之后眉题与标题重复；`PAGE_TITLE` 仍是「科研工作台」；引导仍是「立题与选型」 | FE-COPY-04 |
| 11 | 「清退 23 处 Z2 毛玻璃」 | **属实**：非 `none` 的 `backdrop-filter` 现在为 0 | `fevis_css_audit.txt` |
| 12 | 「`@keyframes atelier-pulse-dot` 上移到 base」 | **属实**：`base.css:325`，核心层引用不再缺失 | 同上 |
| 13 | 「`pdfHighlight.css` 包裹 `@layer views`」、「`StatusBadge` 加旋转」、「`builtin-badge` 补样式」 | **属实** | `fevis_css_audit.txt` 层归属；`StatusBadge.tsx:35-41`；`studio.css:695-733` |

---

## 9. 建议修复顺序

先处理需要用户裁决的事项，再处理与裁决无关的文案和可访问性，最后做体积清理。

| 批次 | 包含 ID | 涉及文件 | 可否与其他批次并行 |
| --- | --- | --- | --- |
| 批次 0（裁决，不改代码） | FE-VIS-01 裁决；FE-COPY-01 中 4 句新样稿；FE-VIS-09 是否算问题 | 无（由协调方向用户确认，结果写入 `docs/IMPROVEMENT_PLAN.md`） | 可与批次 1、2 并行 |
| 批次 1（文案） | FE-COPY-01（先落用户已定 4 句）、FE-COPY-04、FE-COPY-02、FE-COPY-03 | `lib/pageVoice.ts`、`lib/pageMeta.ts`、`components/PageHeader.tsx`、`components/EmptyState.tsx`、`components/EvidencePanel.tsx`、`components/OnboardingTour.tsx`、`components/WelcomePage.tsx`、`components/BuiltinRoleGallery.tsx`、`components/TaskTemplatePicker.tsx`、`components/AppIcon.tsx`、`pages/NewResearchPage.tsx`、`pages/QaPage.tsx`、`pages/AgentSquarePage.tsx`、`pages/LibraryPage.tsx`、`pages/HistoryPage.tsx`、`pages/SettingsPage.tsx`、`lib/theme.ts`、`App.tsx`（仅 `PAGE_TITLE` / `THEME_LABEL`） | 可与批次 2 并行（文件不重叠，`App.tsx` 改动行不同但需要注意合并）；**不能**与批次 3 并行（`ReaderTranslationPane.tsx`、`WelcomePage.tsx` 重叠）。注意：FE-COPY-02 中 `ReaderTranslationPane.tsx` 的文案部分移到批次 3 一起做 |
| 批次 2（可访问性与外观小修） | FE-A11Y-01、FE-A11Y-02、FE-VIS-08 | `styles/tokens.css`、`styles/primitives.css`、`styles/base.css`、`styles/views/{dialogue,archive,run-stage,studio,reading-map}.css` | 可与批次 1 并行；与批次 3 在 `tokens.css`、`reader-bilingual.css` 上有重叠，需要串行 |
| 批次 3（暖羊皮贯通与控件统一） | FE-VIS-02、FE-VIS-05、FE-COPY-02 的 `ReaderTranslationPane` 部分、FE-VIS-09 | `public/theme-init.js`、`styles/views/welcome.css`、`styles/views/reader-bilingual.css`、`styles/shell.css`（色块）、`components/WelcomePage.tsx`、`components/WelcomePage.test.tsx`、`components/ReaderTranslationPane.tsx`、`components/ReaderTranslationPane.test.tsx`、`components/PdfRegionCrop.tsx`、`components/UploadedPdfReader.tsx`、`components/RunFingerprint.tsx`、`components/ResearchSpectrum.tsx`、新增 `components/ThemeSwitch.tsx`、`lib/theme.ts`、`App.tsx`、`pages/ReaderPage.tsx`、新增 `tests/browser/controlled-theme-sepia.spec.ts` | 在批次 1、2 之后串行 |
| 批次 4（外壳，依赖批次 0 裁决） | FE-VIS-01（选 A）或 FE-VIS-03 + FE-A11Y-03（选 B）；FE-VIS-06 | `App.tsx`、`App.test.tsx`、`styles/shell.css`、`styles/tokens.css`、`styles/surfaces.css`、`styles/print.css`、`styles/README.md`、`pages/NewResearchPage.tsx`（仅删 researchMode effect）、删除 `components/CelestialCanvas.tsx`、`tests/browser/controlled-layout.spec.ts` | 必须在批次 0 和批次 3 之后串行（`App.tsx`、`shell.css` 重叠） |
| 批次 5（令牌与体积清理） | FE-VIS-07、FE-VIS-04 | `styles/tokens.css`、`styles/primitives.css`、`styles/base.css`、`styles/print.css`、`styles/shell.css`、`styles/views/*.css`、`scripts/check-bundle.mjs`、`styles/README.md`、`docs/IMPROVEMENT_PLAN.md` | 最后串行执行（会动几乎所有 CSS，放在最后可以避免合并冲突，也能准确统计体积） |
| 独立项 | FE-COPY-05 | `api/client.ts`、`api/client.test.ts` | 可随时并行；需与 API 报告中 `client.ts` 相关条目协调 |

每批完成后，由执行修复的 agent 运行：`cd frontend && npm run lint && npx tsc --noEmit && npm run test`；批次 3、4、5 另外运行 `npm run build && npm run check:bundle` 和 `npx playwright test tests/browser/controlled-layout.spec.ts tests/browser/controlled-reader-focus.spec.ts`。
