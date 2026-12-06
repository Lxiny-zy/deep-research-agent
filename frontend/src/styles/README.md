# 前端设计系统（Atelier Monolith V2 · 精密学术编纂与循证勘误仪）

整站采用 **Atelier Monolith V2（Scholarly Press & Precision Collation Instrument）** 单向级联设计系统，基于 CSS `@layer` 显式级联层（`@layer base, surfaces, primitives, shell, views, print;`）围绕三大高频核心学术场景——**万字循证综述研读、逐句引文勘误、双栏学术 PDF 对勘精读**——构建统一视觉秩序：

- **三色温主题体系（亮色 / 暖色 / 暗色）**：亮色宣石（`light` `#F7F6F2 / #FFFFFF`）、暖色羊皮纸（`sepia` `#EFE9DA / #FAF6EC`，碳褐实墨 `#221F1A` ~12.8:1）、暗色黑曜（`dark` `#0A0C10 / #11141B / #191E2A`，严格单调递增光学海拔）。`public/theme-init.js` 首帧解析三档主题并同步 `meta[name="theme-color"]`，消除暖色主题首帧闪烁；全站统一通过 `ThemeSwitch` 组件切换色温。
- **三档阅读密度（`data-reading-density`）**：支持 `compact`（审校紧凑）、`standard`（`16px · 1.85`）、`relaxed`（舒朗长读 `17px · 1.95`）。
- **52px 通栏顶栏外壳（`D-06 = B` 裁决确认）**：固定采用 52px 通栏 `Editorial Masthead` 顶栏；历史遗留的内页 `<CelestialCanvas />` 画布及其样式/副作用已彻底清退，内页零 Z2 毛玻璃，以 `1px` 结构刻线与标准学术三线表（`.booktabs`）组织信息。
- **无障碍对比度与目标尺寸**：三档主题文本与语义配对满足 WCAG AA（≥ 4.5:1），非文本控件边框使用 `--control-border`（≥ 3:1），键盘焦点使用 `--focus-outline`（2px 实线描边，≥ 3:1），顶栏交互按钮最小目标 ≥ 24px。
- **CSS 级联与体积预算纪律（`D-10`）**：
  - `tokens.css` 是**未分层声明**（不包在 `@layer` 中），按 CSS 级联优先级高于任意 `@layer` 规则；**视图层禁止在 `:root` 上覆盖设计令牌**，需要调整主题或柔光滤镜值必须直接修改 `tokens.css`。
  - 经 `frontend/scripts/check-bundle.mjs` 强制约束：首屏 CSS gzip ≤ `30 KiB`，全站总 CSS gzip（不含延迟分片 `fonts-cjk`）≤ **`66 KiB`**（`67,584 B`），且后续改动不得净增。

## 空间、原语与级联骨架

| 模块 / 层级 | 权威文件 | 核心规范 |
| --- | --- | --- |
| 设计令牌（未分层） | `tokens.css` | 三色温表面与墨色、`--control-border` / `--focus-outline` 无障碍令牌、`--paper-white` / `--pdf-page-filter` PDF 柔光令牌、`--cta-bg / --cta-fg` 快门主钮色、`--manuscript-measure: 42rem`、`--masthead-height: 52px`、`--z-*` 层级标尺（微倒角收敛至 `--radius-xs / sm / md / lg`，4/6/10/12px） |
| 基础与动效 | `base.css` | 盒模型重置、全局 `:focus-visible` 2px 焦点环、非聚焦零阴影 `.skip-link`、View Transitions 主题揭开与 `prefers-reduced-motion` 保护 |
| 物理纸面层 | `surfaces.css` | Z2 `.atelier-sheet / .panel / .manuscript-folio`（含四隅制版对位角标 `.has-crop-marks`）、Z3 `.atelier-loupe` |
| 唯一控件原语 | `primitives.css` | 唯一 `.btn`（`28/34/40px` × `primary/secondary/ghost/danger` `6px` 倒角）、`.rule-tabs` 底墨线页签、`.segmented` / `.segmented-sm` 内凹键帽、`.stamp` 方角墨点印章、`.booktabs` 无竖线三线表（含 `.is-pinned-row` 导读锁行）、`.cite-ref` 方角上标 `[1]`、屏幕端 `.katex` `1.05em` 归一 |
| 顶栏外壳 | `shell.css` | `52px` 通栏 `Editorial Masthead`（同轴 `OpticalMark`、`1.5px` 底墨线主导航、961–1320px 分级自适应防溢出、居中滚动书眉、运行脉冲签、统一 `ThemeSwitch` 色温切换器与方角身份铭牌） |
| 视图与打印 | `views/*.css`、`print.css` | 按路由与延迟组件按需分包导入；`print.css` 独立承载屏幕 A4 预印本预览与物理打印 |
