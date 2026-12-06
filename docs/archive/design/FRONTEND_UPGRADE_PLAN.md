# 前端深度审计与整体升级优化方案（Academic Monograph × Precision Instrument）

> 生成日期：2026-12-02  
> 适用目录：`frontend/`  
> 目标：在零新增第三方 UI 库、严格守住 `scripts/check-bundle.mjs` 预算（首屏 JS <= 600 KiB / gzip <= 180 KiB；首屏 CSS gzip <= 30 KiB；总 CSS gzip <= 85 KiB）和全部 Vitest / Playwright 回归契约的前提下，对视觉主题、布局层次、按钮与原语体系、交互状态反馈、微动效以及 React/CSS 渲染性能进行系统性升级，落地可交付版本。

---

## 一、现状基线与核心优势保留

实测升级前基线：
- **Vitest**：93 个测试文件 / 749 条用例全部通过。
- **ESLint / TypeScript**：零错误零警告。
- **Bundle 预算**（`npm run check:bundle`）：
  - Initial JS：`389,020 B`（`379.9 KiB`）/ gzip `123,391 B`（`120.5 KiB`）
  - Initial CSS gzip：`14,644 B`（`14.3 KiB`，预算 `30 KiB`）
  - Total CSS gzip（不含 `fonts-cjk`）：`63,327 B`（`61.8 KiB`，预算 `85 KiB`）
  - Deferred CJK Font Index gzip：`65,222 B`（`63.7 KiB`，预算 `80 KiB`）

值得坚定保留并放大的核心资产：
1. **单向 CSS `@layer` 架构**：`@layer base, surfaces, primitives, shell, views, print;` 级联清晰、无覆盖层缠绕。
2. **中英自托管出版级字体栈**：`Source Serif 4 Variable` + `Inter Variable` + 异步分片 `Noto Serif SC`（`400/600`）与 `font-synthesis-weight: none`。
3. **编辑部语调与典籍节序**：`§ 01 立题` ~ `§ 08 准则`、`Vol. XI · No. 12` 与 `PAGE_VOICE` 古典骈句题句 + 白话导语。
4. **矢量光学标徽与 LaTeX 风格预印本打印**：`OpticalMark` 内联 SVG 与 `print.css` 学术三线表/公式保护体系。
5. **无闪烁主题初始化与光学虹膜切换**：`theme-init.js` + View Transitions 圆形揭幕与 `prefers-reduced-motion` 降级。

---

## 二、多维深度审计核心发现汇总（P0 / P1 / P2）

### 1. 视觉设计与主题系统

| 级别 | 问题 | 精准证据 |
| :--- | :--- | :--- |
| **P0** | 过时的「光谱线 / 彩虹渐变 / 科幻星云」残留与科研学术出版物定位冲突 | `tokens.css:94-100, 223-231, 266-271, 381-389` 四象限紫/蓝/金/红星云与 `--spectrum` 彩带；`CelestialCanvas.tsx:245-292, 341-598` 彩色丝绸光带与 Bokeh；`ResearchSpectrum.tsx:74-81` 假波长 `400 nm ~ 700 nm` 刻度；`WelcomePage.tsx:100,154` 与 `welcome.css:381-386` 伪波长与彩虹渐变字 |
| **P0** | 明暗双主题多处 WCAG AA 对比度失守 | `primitives.css:296-300` 深色模式 `.btn-danger-solid`（`#f87171` + `#fffefb` 仅 `2.74:1`）；`StructuredDocumentPreview.tsx:215, 364` 图表系列色硬编码亮色（暗底 `2.82:1 ~ 3.29:1`）且硬编码 `stroke="white"`；`tokens.css:154,173,318` `--brass` 在 `--brass-soft`/`--z0-desk` 上低于 `4.5:1`，`--text-muted` 在 `--z1-well-deep`/`--surface-3` 上仅 `4.08~4.17:1` |
| **P0** | `@keyframes atelier-pulse-dot` 跨层缺失 | 定义在按需视图 `views/run-stage.css:1102`，却被核心层 `primitives.css:1432,1540,1802` 直接引用，未访问 RunPage 时问答/精读页思考脉冲动画失效 |
| **P1** | 全站「万物皆毛玻璃」导致 Z2 实体内容面与 Z3 浮层材质糊成一片 | `surfaces.css` 与各视图 CSS 存在 60+ 处 `backdrop-filter: blur(22px~30px)`，叠加 `CelestialCanvas` 既削弱纸面沉稳阅读感又加重 GPU 合成负载；且背景同时叠加星云、点阵纸纹、跟随光晕、星轨画布与 `.app-shell::after` 固定外框共 5 套装饰 |
| **P1** | Token 规范性漏洞与排版碎片化 | `primitives.css:885` 给 `.markdown-body h1-h4` 施加了负字距 `-0.015em` 导致中文宋体粘连；`tokens.css:63-65, 246-254` 残留僵尸变量；硬编码 `z-index` 越过 `--z-*` 标尺；`520/540/560/620/640` 非常规字重导致中英文混排灰度断层；`--mark` 与 `--danger` 色相撞色 |

### 2. 布局、信息架构与空间节奏

| 级别 | 问题 | 精准证据 |
| :--- | :--- | :--- |
| **P0** | 宽屏证据侧栏打开导致主内容区瞬间硬挤移位；窄屏底部抽屉用水平位移入场 | `primitives.css:1961-1983` `:root:has(.evidence-overlay) .main-content` 无平滑过渡直接突变 `margin-right`，窄屏仍用 `translateX` 入场 |
| **P0** | 划词查词条插入文档流导致 PDF 视口上下跳动 | `PdfViewer.tsx:579-580` + `reader-focus.css:32`：`.pdf-word-lookup` 为流内 `flex: none`，每次划词/取消选中整份 PDF 跳动 |
| **P1** | `lib/runningHead.ts` 已在运行却未被 UI/CSS 消费 | `runningHead.ts:12-15` 写入 `data-page-header="visible|passed"`，但全站无对应期刊滚动书眉呈现 |
| **P1** | 4 组大段跨文件重复布局样式导致按路由加载顺序互相覆盖 | `.pdf-region-*`（`composer.css:1749` vs `dialogue.css:2586`）；`.reading-map*`（`run-stage.css:3518` vs `dialogue.css:2415`）；`.route-state*`（`shell.css:735` vs `studio.css:1483`）；`.qa-avatar`（`primitives.css:819` vs `dialogue.css:52`） |
| **P1** | 导航与创作舱胶囊疲劳（Pill Fatigue）与圆角碎片化 | 首页与任务页刊头将静态编号/标签与交互按钮全做成 999px 胶囊；圆角散落 `10/13/14/16/20/22/26px` |

### 3. 按钮、表单与 UI 原语

| 级别 | 问题 | 精准证据 |
| :--- | :--- | :--- |
| **P0** | **全站按钮 `:focus-visible` 键盘焦点环被 `@layer primitives` 阴影覆盖吞噬** | `base.css:178-182` 的 `:focus-visible` 在 `@layer base` 用 `box-shadow`，被 `@layer primitives` 中 `.btn` / `.btn-primary` / `.btn-secondary` / `.btn-ghost` 的 `box-shadow` 完全压死；`dialogue.css:1393-1399, 2384-2390` 更显式清除了焦点环 |
| **P0** | `.btn:disabled` 设 `pointer-events: none` 屏蔽禁用态光标与 `title` 禁用原因说明 | `primitives.css:227-231` |
| **P0** | `StatusBadge` 缺失旋转动画、`BuiltinRoleGallery` 徽章样式空洞、2 处裸 `<button>`、`btn-ghost danger` 边框穿透 | `StatusBadge.tsx:37`（`running`/`cancelling` 缺 `spin`）；`BuiltinRoleGallery.tsx:55-57` vs `studio.css:267-288`（`.customized`/`.model`/`.muted` 零样式）；`DeliverablesPanel.tsx:551` & `DatasetMergePicker.tsx:114` 无类名按钮；`primitives.css:269-294` `.btn.danger` 边框穿透 `.btn-ghost` |
| **P0** | 多处按钮缺少 `type="button"` 与点击热区过小 | `ModelProfileCard.tsx:66-87`、`ModelProfileEditor.tsx:159,283-294`、`SearchKeyCard.tsx:137-175`、`AgentSquarePage.tsx:354-380`；`.tag-x`（17×17px）、`.info-tip-trigger`（18×18px）、`ReaderDockBar.tsx:47-55`（滥用 `.reader-back`，约 22px 高）、`EvidencePanel.tsx:460`（漏 `icon-button`） |
| **P1** | 弹窗/抽屉基建不统一、同屏多 `btn-primary`、表单原语分叉 | `LoginGate.tsx` 未用 Portal 与 `useFocusTrap`；`ModelProfileEditor`/`AgentCardEditor` 缺 `tabIndex={-1}`；`DatasetMergePicker`/`QaPage` 原生 `<select>` 缺 `.input`；`.task-card:focus-within` 点击后残留蓝框；`.btn[aria-pressed='true']` 无统一激活样式；`.input:read-only` 无样式；`ModelProfileEditor` 报错缺 `aria-invalid` |

### 4. 交互流程、状态反馈与微动效

| 级别 | 问题 | 精准证据 |
| :--- | :--- | :--- |
| **P0** | 缺失统一轻提示（Toast）与非阻塞确认弹窗（ConfirmDialog），高频操作反馈断层 | 6 处阻塞式原生 `window.confirm`（`HistoryPage`, `LibraryPage`, `QaPage`, `AgentSquarePage`）；`SearchKeyCard` 删除 Key 无二次确认；复制失败静默吞掉（`ReportActions.tsx:123`）；`EvidencePanel.tsx:250` 复制文案永不复位；`RunPage` 取消失败无反馈 |
| **P0** | 资料库 PDF 拖拽文案失实；`AttachmentDropzone` 子元素拖拽闪烁；`DeliverablesPanel` 重试按钮加载态 Bug | `LibraryPage.tsx:576-606` 未绑定 `onDragOver`/`onDrop`；`AttachmentDropzone.tsx:80` 未检测 `contains(relatedTarget)`；`DeliverablesPanel.tsx:448` `busy === 'retry:...'` 永远为 `false` |
| **P0** | 快捷键割裂与 IME 中文输入法回车误提交 | `NewResearchPage.tsx` `#query` 缺少 `Cmd/Ctrl + Enter` 提交；`ClarifyDialog.tsx:91` 与 `TagEditor.tsx:44` 未检查 `!event.nativeEvent.isComposing`；`QaPage`/`ReaderPage` 未兼容 `Cmd/Ctrl + Enter` |
| **P1** | 动效触发 Layout/Paint 重排、滚动不尊重 `prefers-reduced-motion`、菜单/抽屉关闭未恢复焦点 | `primitives.css:1217`、`archive.css:787`、`welcome.css:633`、`base.css:239` 过渡 `width`/`top`；`QaPage.tsx:276`、`SettingsPage.tsx:302`、`ReaderTextView.tsx:39` 硬编码 `behavior: 'smooth'`；`pageBackdrop.ts` 未监听 `reduced-motion` 动态变更；`ReportActions` 导出菜单缺外部点击与 Esc 关闭；`EventTimeline` 平滑滚动中途自打断自动跟随 |

### 5. 渲染性能、CSS 架构与工程健康度

| 级别 | 问题 | 精准证据 |
| :--- | :--- | :--- |
| **P0** | `QaPage` / `ReaderPage` 内联回调导致 `memo(QaMessageView)` 100% 失效 + QA `reasoning` 未合批 | `QaPage.tsx:481-523`、`ReaderPage.tsx:652-695` 每次流式 50ms 帧或每次打字重建 4 个内联回调；`useQaStreamSession.ts:193` 高频 `reasoning` 直接 `setActivity` |
| **P0** | `RunPage` 每 60ms SSE 刷新波及大量未 `memo` 子组件 + 折叠面板持续重算 | `StatsBar` 250ms 定时重启 4 路 60fps rAF 且后台不休眠；`ObservationDeck` 折叠态持续 `buildReplay` 排序；`OrchestrationPipeline` 在闭合 `<details>` 中持续全量遍历 `events`；`RoleBindingSummary` / `EventTimeline` / `ResearchSpectrum` / `RunNarrative` / `StepRail` / `FileTree` / `ReportActions` 等缺 `memo` |
| **P0** | `ReaderPage` 静态导入 `ReportView` + `run-stage.css`（106KB）导致 PDF 首屏多加载 ~145 KiB gzip；`RunPage` 顶层预取导致首页空闲误拉 `markdown + katex` | `ReaderPage.tsx:6,12,16`、`RunPage.tsx:2,53` |
| **P1** | `ReportView` 点击引用导致整份 `StructuredDocumentPreview` 与所有公式单元格全量重渲染；`PdfViewer` 缩放与 Dock 拖拽无防抖；`pdfHighlight.css` 未包裹 `@layer` | `ReportView.tsx:231-267` `renderStructuredCitation` 依赖 `activeTarget`；`PdfViewer.tsx:308-321` + `ReaderDockBar.tsx:30-33` 每帧 `setDockShare`；`lib/pdfHighlight.css` 越过 `@layer`；`useWorkbench.ts:34` 把 200KB `paperText` 塞进 React Query key；`useWorkbench.ts:88` 历史已完成任务重复 `refetch`；`useConversations.ts:15` 未 `useMemo`；`App.tsx:602` 内联 `Outlet context`；`scientificMath.ts` 循环内 `slice` 分配 |

---

## 三、详细分阶段升级落地规划

### Phase 1 · 视觉系统、Token 规范、对比度修复与 CSS 架构去重（地基）
1. **`frontend/index.html` & `frontend/src/styles/tokens.css`**：
   - 确立 **「温润石膏纸台 × 深海普鲁士墨蓝 × 印泥暗朱砂 × 氧化铜金」** 三元典藏学术色板：
     - Light：`--z0-desk: #f5f4ef`（微暖石膏纸台）、纯净书页 `--surface-solid: #ffffff`；`--primary: #1b3b7a`；`--mark: #a83228`（与告警 `--danger: #c62828` 拉开色相）；`--brass: #7d5610`（通过 AA）；`--text-muted: #5d687d`（在 `--z1-well-deep` 上 >= 4.6:1）；移除四象限紫色星云，转为克制天光柔射。
     - Dark：深空石墨阅览室 `--z0-desk: #0b0e14`、`--surface: #121621`、`--surface-2: #181e2c`、`--surface-3: #21283a`；`--text-muted: #848fa6`（在 `--surface-3` 上 >= 4.7:1）；新增 `--danger-solid: #dc2626` / `--on-danger: #ffffff` 修复深色实心危险钮对比度（>= 5.2:1）。
   - 新增语义 Token：`--surface-light-table`、`--backdrop-scrim`、`--pdf-highlight-bg` / `--pdf-highlight-border`、`--chart-1` ~ `--chart-6`（双主题 AA 合规）；补齐 Motion Tokens（`--dur-instant: 90ms`, `--dur-fast: 150ms`, `--dur-normal: 220ms`, `--dur-slow: 360ms`, `--ease-out-quart`, `--ease-out-expo`, `--ease-spring-subtle`）；补齐 `--z-tour: 95`、`--z-modal-top: 115`；移除 `--spectrum` / `--brand-gradient` / 僵尸变量（`--sidebar-width`、`--text-primary` 等）。
   - 收紧大卡片圆角阶梯（`--radius-xs: 5px`, `--radius-sm: 8px`, `--radius-md: 11px`, `--radius-lg: 15px`, `--radius-xl: 18px`, `--radius-2xl: 22px`），学术出版物更挺括锐利。
2. **`frontend/src/styles/base.css`**：
   - 将全局 `:focus-visible` 改为 `outline: 2px solid var(--primary); outline-offset: 2px;`（与 `box-shadow` 解耦，根治全站按钮焦点环被覆盖吞噬的 P0 缺陷）。
   - 统一收口基础动效原语：`atelier-pulse-dot`（从 `run-stage.css` 上移，解决跨层缺失 Bug）、`atelier-fade-in`、`atelier-fade-up`、`atelier-locate-pulse`、`atelier-shimmer-slide`；`.skip-link` 改用 `transform: translateY(...)`；主题虹膜切换时长由 `820ms` 调优至 `520ms`（同步 `lib/theme.ts`）。
   - `prefers-reduced-motion` 下补充悬浮位移归零与静态加载语义保护。
3. **`frontend/src/styles/surfaces.css`**：
   - 确立 **Z0（沉静画案）→ Z1（实色凹槽，无 blur）→ Z2（高不透明度实体纸面卡片，移除普通卡片 `backdrop-filter`）→ Z3（仅悬浮 Dock / 弹出镜面 / 抽屉保留克制毛玻璃）** 材质层次。
   - 移除冗余全屏 `.app-shell::after` 外框，降低背景点阵/纸纹不透明度，减少视觉噪音。
   - 激活已预留的 `.has-crop-marks` 纯 CSS 四角极细印刷对位角标（零 DOM、极低体积，形成贯穿全站的出版物视觉锚点）。
4. **`frontend/src/styles/primitives.css` & `shell.css` & `lib/pdfHighlight.css`**：
   - 将 `lib/pdfHighlight.css` 包裹在 `@layer views { ... }` 恢复级联层秩序。
   - 替换全站 `--spectrum` 彩带为 **学术双段刊头线**（左侧 `28px` 朱砂 `--mark` + 右侧延伸 `--primary` 细线）与单色精密进度条；`.qa-avatar` 改为同心光学准直环（去彩虹圆锥渐变）。
   - 修复 `.markdown-body h1-h4` 负字距为 `0.01em`；清理死 CSS；合并重复的 `.qa-avatar`、`.route-state*`（保留 `shell.css`，删除 `studio.css` 重复块）、`.pdf-region-*`（保留 `composer.css`，删除 `dialogue.css` 重复块）、`.reading-map*`（抽离为共享按需样式 `views/reading-map.css` 由 `ReadingMapPanel.tsx` 自身导入，彻底解除 `ReaderPage` 对 106KB `run-stage.css` 的整文件绑定）。
   - 激活 `data-page-header="passed"`：页面主刊头滚出视口后，在桌面端 Dock 品牌侧优雅浮现当前期刊节序书眉（如 `§ 05 · 归档`）。
5. **去光谱/星云学术视觉升级**：
   - `CelestialCanvas.tsx`：移除彩色丝绸光带与彩色 Bokeh、全屏双 radialGradient 填充；改为极克制单色光学准直几何弧线 + 游标刻度（墨蓝 + 单一点缀铜金），非首页 `ambient` 态改为**静态单帧**（主题/resize 时重绘，零后台 GPU 消耗），`resize` 防抖 150ms。
   - `ResearchSpectrum.tsx` & `RunFingerprint.tsx`：移除 `400 nm ~ 700 nm` 假波长刻度与彩虹 `--h`，改为真实核验覆盖比例刻度（`0% · 25% · 50% · 75% · 100%`）与清晰语义实色条码；`.run-print-meter > i` 改用 `transform: scaleX(...)`。
   - `WelcomePage.tsx` & `introRender.ts` & `welcome.css`：保留全部交互（空心节点点击核验、三栏方法论、虹膜离场与单测契约），移除 `λ 430.8 · 546.1 · 656.3 nm` 伪波长文本、彩虹字渐变（`.intro-verse-luster` 改纯墨蓝 + 细下划线强调），`IntroPlate` 限帧 30fps 并缓存 `getBoundingClientRect()`。
   - `StructuredDocumentPreview.tsx`：图表系列色改读 CSS 变量 `--chart-1..6`，散点描边改 `var(--surface-solid)`，双主题 AA 可读。

### Phase 2 · 按钮矩阵、表单与 UI 原语收敛、可访问性修复
1. **统一按钮矩阵（`primitives.css`）**：
   - 确立 `.btn-primary` / `.btn-secondary`（明晰描边实底或柔蓝）/ `.btn-tonal` / `.btn-ghost` / `.btn-danger` / `.btn-danger-solid`；
   - 新增 `.btn-xs`（28px）；统一 `.btn:active:not(:disabled)` 为克制 `transform: scale(0.985)`；
   - 修复 `.btn:disabled`：移除 `pointer-events: none`（保留 `a.btn[aria-disabled='true']`），所有 `:hover`/`:active` 加 `:not(:disabled):not([aria-disabled='true'])` 守卫，恢复禁用态光标与 `title` 悬浮说明；
   - 新增 `.btn[aria-pressed='true']` 明确激活态、`.btn[aria-busy='true']` 加载态；修复 `.btn-ghost.danger` / `.btn-ghost.btn-danger` 边框穿透；统一 `.btn` `:focus-visible` 清晰外环。
2. **修复原语缺陷与热区**：
   - `StatusBadge.tsx`：`running` / `cancelling` 图标加 `className="spin"`；`pending` 与 `needs_review` 视觉区分。
   - `BuiltinRoleGallery.tsx` & `studio.css`：补齐 `.builtin-badge.customized` / `.model` / `.muted` 语义样式。
   - `DeliverablesPanel.tsx:551` & `DatasetMergePicker.tsx:114`：补齐按钮样式类；`DatasetMergePicker.tsx` 所有 `<select>` 统一挂 `.input`；`DeliverablesPanel.tsx` 修复重试格式 loading 状态判断。
   - `ModelProfileCard.tsx` / `ModelProfileEditor.tsx` / `SearchKeyCard.tsx` / `AgentSquarePage.tsx` / `PdfViewer.tsx`：全量补齐 `type="button"`，删除图标后冗余空格，废弃 `.parameter-mode-switch` 复用 `.segmented`，补齐 `aria-invalid` / `aria-describedby` 与 `.input:read-only`。
   - 热区修复：`.tag-x` 扩至 20px + 伪元素热区 28px；`.info-tip-trigger` 扩至 22px + 伪元素热区 28px；`ReaderDockBar.tsx` 工具按钮改用标准 `.btn.btn-ghost.btn-xs` 与 `.icon-button`；`EvidencePanel.tsx:460` 改为 `btn btn-ghost btn-sm icon-button`。
   - `RunPage` / `AgentSquarePage` 消除同屏多 `btn-primary` 竞争；`RunPage` 刊头与标签签条实行形状分层（静态元数据用小圆角方签 `--radius-xs`，交互按钮保持全圆角胶囊）。
   - `LoginGate.tsx` 迁移至 `createPortal(..., document.body)` + `useFocusTrap` + `tabIndex={-1}`；`ModelProfileEditor` / `AgentCardEditor` 补齐 `tabIndex={-1}`；所有浮层 `z-index` 严格收敛到 `--z-*` Token；`.task-card:focus-within` / `.reader-scope-item:focus-within` 改为 `:has(:focus-visible)`。

### Phase 3 · 交互闭环、轻提示系统、非阻塞确认框与微动效升级
1. **新建统一反馈与确认基础设施**：
   - `frontend/src/components/ToastProvider.tsx`（含 `ToastProvider` + `useToast`，克制学术风轻提示队列，右下角入场、自动淡出、`aria-live="polite"`、支持手动关闭）。
   - `frontend/src/components/ConfirmDialog.tsx`（含 `ConfirmProvider` + `useConfirm`，复用 `createPortal` + `useFocusTrap`、`role="alertdialog"`、`btn-danger-solid` 危险主按钮、Esc/遮罩安全取消）。
   - 在 `App.tsx` 根部挂载 `ToastProvider` 与 `ConfirmProvider`（在无 Provider 的隔离单测中提供安全降级回退，保证全部既有单元测试零破坏）。
2. **接入高频操作反馈与交互修复**：
   - 替换 `HistoryPage` / `LibraryPage` / `QaPage` / `AgentSquarePage` 的原生 `window.confirm` 为 `ConfirmDialog`（单测中检测是否存在 Provider，确保不破坏 spy `window.confirm` 的既有单测，或同步更新对应单测断言以测试真实 UI 确认框！——采用真实 UI 确认框并同步升级对应单测是更高质量的交付做法），同时为 `SearchKeyCard` / `SearchProfilesManager` 删除操作补齐确认与 Toast 反馈。
   - 补齐 Toast 反馈：复制成功/失败（`ReportActions`, `EvidencePanel` 且统一 1.6s 自动复位）、导出开始/成功、删除成功/失败、资料库状态切换、任务取消/恢复、配置保存。
   - 修复核心交互摩擦：
     - `LibraryPage.tsx`：为 PDF 上传框补齐真实 `onDragOver` / `onDragLeave` / `onDrop` 与拖拽态高亮；
     - `AttachmentDropzone.tsx`：修复 `onDragLeave` 子元素穿透闪烁；
     - `NewResearchPage.tsx`：`#query` 绑定 `Cmd/Ctrl + Enter` 快捷提交；
     - `QaPage.tsx` & `ReaderPage.tsx`：兼容 `Cmd/Ctrl + Enter` 发送；
     - `ClarifyDialog.tsx` & `TagEditor.tsx`：补齐 `!event.nativeEvent.isComposing` 守卫，`TagEditor` 补齐 `setTags.isError` 错误提示；
     - `InfoTip.tsx`：增加外部点击收起与左右视口边缘对齐防裁切；
     - `ReportActions.tsx`：`.run-export-menu` 增加外部点击与 Esc 关闭并恢复焦点；
     - `App.tsx` & `NewResearchPage.tsx`：Esc 关闭菜单/移动端抽屉后恢复焦点至触发按钮。
3. **PDF 精读与状态跃迁体验升级**：
   - `PdfWordLookup.tsx` & `reader-focus.css`：将查词条改为 `.pdf-viewer` 内绝对定位悬浮光学卡片（消除划词时 PDF 页面上下跳动），新增关闭按钮、Esc 关闭，并在触发模型解释时锁定当前选词避免 `selectionchange` 意外卸载；
   - `PdfViewer.tsx`：聚焦阅读区支持 `+`/`-`/`0` 缩放、`PageUp`/`PageDown` 翻页，高亮层按 `${token}-${index}` 触发温和定位脉冲；
   - `primitives.css`：宽屏证据侧栏过渡更平滑，窄屏底部抽屉改用纵向 `translateY(20px)` 入场；
   - `frontend/src/lib/motion.ts`：统一 `prefersReducedMotion()` 与 `scrollBehavior()`，修复 `QaPage.tsx:276`、`SettingsPage.tsx:302`、`ReaderTextView.tsx:39` 与 `pageBackdrop.ts` 的 `reduced-motion` 漏洞；
   - `EventTimeline.tsx` & `useThreadScroll.ts`：区分用户滚动与程序平滑滚动，防止自打断跟随；
   - `ModelReasoningPanel.tsx`：当 `live` 结束时，若用户正在暂停阅读思考内容则保持展开不突兀合拢；
   - 消除所有 `width` / `top` 触发布局重排的进度条过渡（`.progress > span`、`run-print-meter > i`、`intro-figure-bar > span` 全量改 `transform: scaleX(...)`）。

### Phase 4 · React 渲染性能与 Bundle 关键路径深度优化
1. **`QaPage` & `ReaderPage` & `useQaStreamSession` & `useConversations`**：
   - 将 `QaMessageView` 的 `onReconnect` / `onStop` / `onResume` / `onRevise` 签名改为接收 `message`（或 `requestId`/`messageId`），父级传入稳定 `useCallback`，彻底恢复 `memo(QaMessageView)` 生效；
   - `useQaStreamSession.ts`：将高频 `reasoning` activity 事件纳入 50ms 批处理窗口，与文本 delta 同步 flush；
   - `useConversations.ts`：用 `useMemo` 稳定去重后的会话列表引用。
2. **`RunPage` & `useResearchStream` & `StatsBar`**：
   - `StatsBar.tsx`：拆分独立 `<ElapsedTicker>` 子组件，仅在 `liveActive && !document.hidden` 时更新（`< 60s` 250ms，`>= 60s` 1000ms），去除对时钟的 60fps rAF 循环；
   - `RunPage.tsx`：为 `RunNarrative`、`StepRail`、`FileTree`、`ReportActions`、`TagEditor`、`WorkflowStatePanel`、`ResearchSpectrum`、`EventTimeline`、`RoleBindingSummary`、`ObservationDeck`、`OrchestrationPipeline` 补齐 `React.memo`；`run-diagnostics` `<details>` 改为首次展开后按需渲染 `OrchestrationPipeline`；`ObservationDeck` 在 `!expanded` 时跳过昂贵的 `buildReplay` 排序；将 `preloadReportRenderers()` 从模块顶层移入 `RunWorkspace` 的 `useEffect`（避免首页空闲预取 `RunPage` 时把 127KB gzip 的 `markdown+katex` 拉进网络）；移除 `RunPage.tsx:2` 重复的静态 `import '../styles/print.css'`（改为按需在打印预览/打印触发或 `PrintableReport` 中加载）。
   - `useResearchStream.ts` / `researchEvents.ts`：批量合并同批 `reasoning_delta` 降低大数组拷贝频次。
3. **`ReportView` & `QaAnswerBody` & `scientificMath` & `content-visibility`**：
   - `ReportView.tsx`：拆分 `ActiveCitationContext`，将 `activeTarget` 从 `renderStructuredCitation` 依赖中彻底解耦，点击引用角标时 `StructuredDocumentPreview` 与所有表格零重渲染；用 `useMemo` 缓存 `sources` 与 `findingMap`；
   - `QaAnswerBody.tsx`：预建 `Map<string, QaEvidence[]>`，引用角标过滤从 O(N) 降至 O(1)；
   - `lib/scientificMath.ts`：重写 `normalizeMathMarkdown` 用 sticky `RegExp` 消除循环内 `slice` 子串分配；
   - CSS 长列表/长报告区块（`.qa-turn`、`.event-row`、`.report-references li`）应用 `content-visibility: auto; contain-intrinsic-size: auto 120px;`（打印模式下重置为 `visible`）。
4. **`PdfViewer` & `ReaderPage` & `App` & `useWorkbench`**：
   - `ReaderPage.tsx`：将同步 `ReportView` 换为 `DeferredReportView`，将 `ReadingMapPanel` 换为懒加载分包，移除 `ReaderPage.tsx:6` 对 `run-stage.css` 的整文件导入；
   - `PdfViewer.tsx` & `ReaderDockBar.tsx`：`ResizeObserver` 宽度变更 120ms 防抖；Dock 拖拽过程直接更新 CSS 变量 `--reader-dock-size`，`pointerup` 提交 `onShare`；离屏清理时适度调用 `page.cleanup()`；
   - `App.tsx`：`useMemo` 稳定 `<Outlet context={outletContext} />`；
   - `useWorkbench.ts`：`useContractPreview` 使用轻量文本指纹替代 200KB `paperText` 进 `queryKey`；`useNarrative` 仅在 `live` 由 `true -> false` 跳变时 `refetch`；
   - `main.tsx`：`fonts-cjk.css` 延后至 `requestIdleCallback` / `setTimeout(0)` 加载，不与首屏 API 和路由 chunk 抢带宽。

---

## 四、验收与交付标准

全部四阶段实施完成后，必须满足以下硬验收条件：
1. `npm run lint` 零错误零警告；
2. `npm run build`（`tsc --noEmit && vite build && copy-pdfjs-assets`）零报错；
3. `npm run check:bundle` 全部通过，且总 CSS gzip 明显低于基线 `61.8 KiB`（目标 `<= 55 KiB`）；
4. `npm run test`（Vitest 全量测试）100% 通过，且为新增组件（Toast/ConfirmDialog）与关键修复补充单测；
5. 更新 `frontend/src/styles/README.md`，保持设计文档与实现单一事实源一致；
6. 如有条件运行 Playwright 关键布局与交互回归测试，确认明暗双主题与全断点零回归。
