# 前端设计系统（Celestial Stage V2 · 无界星轨剧场 × 聚光灯创作舱）

整站采用 **Celestial Stage V2** 单层架构设计系统，基于 CSS `@layer` 显式级联层（`@layer base, surfaces, primitives, shell, views, print;`）彻底清退历史多代冲突覆盖层（`ui.css + pages/*.css + prism/*.css + journal/*.css`）以及传统后台管理系统的「L 型左侧边栏 + 通栏顶条 + 常驻双栏表单」骨架。视觉空间围绕 **无界生成式星轨画布 + 顶部悬浮灵动胶囊 Dock + 中央折射玻璃聚光灯创作舱** 构建，兼顾「凝脂画廊天穹」（Light）与「苍穹黑曜石」（Dark）双主题，所有前景与背景配对均满足 WCAG AA（≥ 4.5:1）。**界面与文案中严禁使用 emoji 或装饰性星芒图标**，统一使用 `OpticalMark`（精密星轨准直矢量标徽）、`CelestialCanvas`（生成式几何画布）与 `AppIcon`（lucide）。

实现以当前导入的样式与组件为准；线上发布记录见 [RELEASE.md](../../../docs/RELEASE.md)，已退役的旧前端方案见 [历史设计索引](../../../docs/archive/design/README.md)。

## 空间与材质骨架

| 层级 / 组件 | 令牌 / 实现 | 角色说明 |
| --- | --- | --- |
| `Z0` 无界天穹、跟随光晕与星轨画布 | `--z0-desk` / `--z0-canvas` / `.backdrop-lamp` / `CelestialCanvas.tsx` | 凝脂瓷白（`#F3F6FC`）或深空午夜黑（`#05070E`）配柔和体积光漫射；指针跟随光晕采用合成层 `.backdrop-lamp`（`translate3d` + `opacity`，零主线程背景重绘）；`<canvas>` 随任务切换几何拓扑，并在后台标签页、欢迎页遮罩（`paused`）及 `prefers-reduced-motion` 下自动休眠 |
| `Z-Index` 统一标尺 | `--z-canvas` .. `--z-skip`（`tokens.css`） | 统一管理 `--z-canvas: 0`、`--z-content: 1`、`--z-frame: 2`、`--z-sticky: 15`、`--z-scrim: 38`、`--z-dock: 40`、`--z-drawer: 50`、`--z-popover: 60`、`--z-overlay: 75`、`--z-welcome: 90`、`--z-modal: 100`、`--z-skip: 200` |
| `Z3` 悬浮灵动胶囊 Dock | `.celestial-dock.sidebar`（`shell.css`） | 桌面端居中悬浮于视口顶部，毛玻璃背景挂于 `::before` 伪元素以保证子级 `.dock-recent-menu` 与移动端 `.dock-drawer` 直接模糊底层画布；整合导航胶囊、按需请求最近任务浮层、全局搜索、主题虹膜切换与身份铭牌 |
| `Z2` 聚光灯一体式创作舱 | `.composer-monolith`（`views/composer.css`） | 将无边框沉浸书写区 `#query`、内联文献挂载胶囊、策略/规模/资料库微胶囊、按需弹出的 `高级调校` 抽屉（`.home-config-drawer`）与胶囊启动快门凝练为一体，首屏保留充足留白 |
| 专著与轻量实时思维链 | `primitives.css` / `views/run-stage.css` / `views/dialogue.css` | `RunPage` 采用无框杂志封面大标题与独立可滚动无框轻盈边注，聚焦中央实体书稿 `.run-report-card`；证据核查抽屉 `.evidence-drawer` 收敛于 `primitives.css` 供报告与问答/精读共用；实时流采用 DeepSeek 式单行开关 + 左侧竖向引线流（`.deepseek-cot`） |
| 色彩语义 | `tokens.css` | 克莱因深海蓝 / 星芒蓝（`--primary`）用于主动作与当前位置；画廊朱砂（`--mark`）用于核心标记；香槟金（`--brass`）用于轨道辅线；循证四色严格对应核验通过（绿）、缺口（琥珀）、冲突（红）、溯源（蓝） |

## 级联层与按路由分包加载链（零覆盖层）

[`index.css`](index.css) 声明全局 `@layer base, surfaces, primitives, shell, views, print;` 并仅同步加载核心外壳层，视图专章与打印版式随路由组件按需分包导入：

1. `fonts.css`：自托管拉丁字体（`Source Serif 4 Variable` + `Inter Variable`）；中文衬线分片 `fonts-cjk.css` 由 [`main.tsx`](../main.tsx) 异步加载，不阻塞首屏。
2. `tokens.css`：单一权威设计令牌（字体栈、字号梯度、`--z-*` 层级标尺、空间圆角与明暗双主题折射玻璃变量）。
3. `base.css`（`@layer base`）：盒模型重置、自然中文字距与 `font-synthesis-weight: none`、View Transitions 圆形虹膜主题切换、细滚动条与无障碍规则。
4. `surfaces.css`（`@layer surfaces`）：无界光场底台、`.backdrop-lamp`、`.celestial-canvas`、`.monolith-surface`、`.atelier-sheet`、`.run-report-card` 与 `.atelier-loupe`。
5. `primitives.css`（`@layer primitives`）：无界画廊刊头 `.page-header`、胶囊按键 `.btn`、表单与分段器、学术三线表 `.markdown-body`、共享引文证据抽屉 `.evidence-drawer`、轻量思维链 `.deepseek-cot`、弹窗与新手引导 `.welcome-tour`。
6. `shell.css`（`@layer shell`）：悬浮灵动胶囊导航 Dock `.celestial-dock.sidebar`、最近任务浮层与启动校准屏。
7. `views/{welcome,composer,run-stage,dialogue,archive,studio}.css`（`@layer views`）：由对应路由页面（`WelcomePage`、`NewResearchPage`、`RunPage`、`QaPage`、`ReaderPage`、`HistoryPage`、`LibraryPage`、`AgentSquarePage`、`SettingsPage` 等）按需导入，无需 `!important` 即可自然覆盖底层规则。
8. `print.css`（`@layer print`）：由 `RunPage` 按需导入的标准单栏学术预印本版式（屏幕端 `.print-preview` 居中 A4 白纸页与 `@media print` 共享同一排版规则，完整隔离保护 `.katex` 公式树、上标 `[n]` 引文、标准学术三线表与悬挂缩进参考文献）。
