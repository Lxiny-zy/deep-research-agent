# 前端设计系统（Atelier Monolith V2 · 精密学术编纂与循证勘误仪）

整站采用 **Atelier Monolith V2（Scholarly Press & Precision Collation Instrument）** 单向级联设计系统，基于 CSS `@layer` 显式级联层（`@layer base, surfaces, primitives, shell, views, print;`）围绕三大高频核心学术场景——**万字循证综述研读、逐句引文勘误、双栏学术 PDF 对勘精读**——构建零例外的统一视觉秩序：

- **三色温长时阅读抗疲劳体系**：宣石亮色（`light` `#F7F6F2 / #FFFFFF`）、散光友好暖羊皮（`sepia` `#EFE9DA / #FAF6EC`，碳褐实墨 `#221F1A` ~12.8:1 消除死白眩光）、黑曜暗室（`dark` `#0A0C10 / #11141B / #191E2A`，严格单调递增光学海拔），所有前景与背景配对均通过 WCAG AA（≥ 4.5:1）。
- **三档阅读密度（`data-reading-density`）**：支持 `compact`（审校紧凑）、`standard`（`16px · 1.85`）、`relaxed`（舒朗长读 `17px · 1.95`）。
- **精密倒角与零药丸/零内页毛玻璃纪律**：微倒角收敛于 `4px / 6px / 10px / 12px`；内页卸除常驻 `<CelestialCanvas />` 背景干扰与 Z2 毛玻璃，使用 `1px` 结构刻线与标准学术三线表（`.booktabs`）组织信息。

## 空间、原语与级联骨架

| 模块 / 层级 | 权威文件 | 核心规范 |
| --- | --- | --- |
| 设计令牌 | `tokens.css` | 三色温表面与墨色、`--cta-bg / --cta-fg` 快门主钮色、`--manuscript-measure: 42rem`、`--masthead-height: 52px`、`--z-*` 层级标尺（含 `--z-subnav: 25`、`--z-composer-open: 34`） |
| 基础与动效 | `base.css` | 盒模型重置、独立 `:focus-visible` 2px 焦点环、View Transitions 主题揭开与 `prefers-reduced-motion` 保护 |
| 物理纸面层 | `surfaces.css` | Z0 案头底、Z2 `.atelier-sheet / .panel / .manuscript-folio`（含四隅制版对位角标 `.has-crop-marks`）、Z3 `.atelier-loupe` |
| 唯一控件原语 | `primitives.css` | 唯一 `.btn`（`28/34/40px` × `primary/secondary/ghost/danger` `6px` 倒角）、`.rule-tabs` 底墨线页签、`.segmented` 内凹键帽、`.stamp` 方角墨点印章、`.booktabs` 无竖线三线表（含 `.is-pinned-row` 导读锁行）、`.cite-ref` 方角上标 `[1]`、屏幕端 `.katex` `1.05em` 归一 |
| 顶栏外壳 | `shell.css` | `52px` 通栏 `Editorial Masthead`（同轴 `OpticalMark`、`1.5px` 底墨线主导航、居中滚动书眉、空闲预取运行脉冲签、三色温切换器与方角身份铭牌） |
| 视图与打印 | `views/*.css`、`print.css` | 按路由与延迟组件按需分包导入；`print.css` 独立承载屏幕 A4 预印本预览与物理打印 |
