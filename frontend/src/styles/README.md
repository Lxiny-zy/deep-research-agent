# 前端设计系统（Apple Liquid Glass × Ink & Terracotta）

整站采用 **Apple HIG × Ink & Terracotta** 单向级联设计系统，基于 CSS `@layer` 显式层级（`@layer base, surfaces, primitives, shell, views, print;`），以 **工程蓝图网格（Blueprint Grid）+ B+1 白瓷微倒角实底面（Chamfered Porcelain）+ 液态玻璃浮层（Liquid Glass）** 构建兼具 Apple 触感与循证科研严谨度的界面秩序：

- **双色高对比秩序体系（已清退 `sepia`）**：
  - **亮色白瓷（`light`）**：`#F2F2F5` 蓝图案头 → `#E9E9ED` 内凹槽 → `#FFFFFF` 实底白瓷面，主墨 `#1D1D1F`，赤陶强调 `#C04328`（`--accent` / `--mark`），核验蓝 `#0066CC`（`--primary`）。
  - **暗色暖炭（`dark`）**：`#131210` 哑光暖炭底 → `#171614` 凹槽 → `#1D1C1A` 炭瓷面（零冷蓝污染），象牙主墨 `#F5F5F7`，暖赤陶 `#E57A60`，高明度核验蓝 `#52A5FF`。
  - `public/theme-init.js` 首帧解析双色主题并同步 `meta[name="theme-color"]`；全站通过 `ThemeSwitch` 切换明暗。
- **工程蓝图底纹与 B+1 白瓷微倒角**：`base.css` 以 `48px` 细网格与 `96px` 十字星标铺底（打印时自动剥离）；内容容器（`.atelier-sheet / .panel / .card / .manuscript-folio`）采用 **100% 不透明实底** 与物理顶亮/底暗倒角边（`--edge-top` / `--edge-bottom` / `--slab-shadow`），零毛玻璃污染长文阅读；交互卡片叠加 `.specular-card` 1px 指针追光外缘高光（遵循 `prefers-reduced-motion` 自动关闭）。
- **Liquid Glass 悬浮控件与三档阅读密度**：`60px` 三胶囊液态玻璃顶栏（品牌胶囊、弹簧滑块主导航、右侧研究灵动岛 `DynamicResearchIsland` / `CommandPalette` / `ThemeSwitch`）、浮动阅读控制舱（`.run-floating-dock` / `.cite-loupe`）、下拉菜单与胶囊通知（`.toast-item`）统一采用 `--glass-bg` + `--glass-rim` + `backdrop-filter` 液态玻璃工艺；支持 `compact`（`14.5px · 1.76`）/ `standard`（`15.5px · 1.84`）/ `relaxed`（`17px · 1.94`）三档阅读密度（`data-reading-density`）。
- **无障碍对比度与目标尺寸**：双主题文本与语义配对均满足 WCAG AA（≥ 4.5:1），输入框及控件边界使用 `--control-border`（≥ 3.5:1），键盘焦点统一使用 `--focus-outline`（2px 实线描边）配柔和光环。
- **CSS 级联与体积预算纪律（`D-10`）**：
  - `tokens.css` 为**未分层声明**，优先级高于任意 `@layer`；**视图层禁止覆盖 `:root` 设计令牌**。
  - `frontend/scripts/check-bundle.mjs` 强制限制：首屏 CSS gzip ≤ `30 KiB`，全站总 CSS gzip（不含延迟分片 `fonts-cjk`）≤ **`68 KiB`**（`69,632 B`）。

## 空间、原语与级联骨架

| 模块 / 层级 | 权威文件 | 核心规范 |
| --- | --- | --- |
| 设计令牌（未分层） | `tokens.css` | 双主题四级海拔、Apple 无衬线与长读衬线栈、同心圆角阶梯（`6/9/14/18/999px`）、B+1 倒角边线（`--edge-top/bottom` / `--slab-shadow` / `--rim-sheen`）、Liquid Glass 令牌（`--glass-*` / `--thumb-shadow`）、`--masthead-height: 60px` 与 `--z-*` 层级标尺 |
| 基础与底纹 | `base.css` | 盒模型重置、单层 `body::before` 合并 `48px` 蓝图网格与 `96px` 十字星标背景、Apple 紧凑标题字距、全局 `:focus-visible`、`apple-reveal` 与 `prefers-reduced-motion` / 打印保护 |
| 物理纸面层 | `surfaces.css` | Z2 实底白瓷微倒角 `.atelier-sheet / .panel / .card / .manuscript-folio`、`1px` 追光描边 `.specular-card`、Z3 液态玻璃 `.liquid-pill` 与 `.atelier-loupe` |
| 唯一控件原语 | `primitives.css` | Apple 触感胶囊按钮 `.btn`（`scale(0.965)` 弹簧按压）、凹槽分段控件（`.segmented / .tabs`）、`10px` 圆角表单与液态玻璃 `<Select>`、三阶循证引文胶囊（`.cite-ref` 中性未核验态 / `.is-corroborated` / `.is-single` / `.is-conflict`）与 Quick Look `.cite-loupe`（含 `.cite-loupe-note`）、圆角 `.booktabs` 表格、倒角弹窗与液态玻璃胶囊 `Toast` |
| 顶栏外壳 | `shell.css` | `60px` 悬浮三胶囊液态玻璃顶栏、`OpticalMark` 标徽、研究灵动岛 `DynamicResearchIsland`、Spotlight 全局检索 `CommandPalette` 与双态 `ThemeSwitch` |
| 视图与打印 | `views/*.css`、`print.css` | 按路由与延迟组件按需分包导入；`print.css` 独立承载屏幕 A4 预印本预览与物理打印 |
