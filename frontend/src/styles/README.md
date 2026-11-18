# 前端设计系统（Celestial Stage V2 · 无界星轨剧场 × 聚光灯创作舱）

整站采用 **Celestial Stage V2** 单层架构设计系统，彻底清退历史多代冲突覆盖层（`ui.css + pages/*.css + prism/*.css + journal/*.css`）以及传统后台管理系统的「L 型左侧边栏 + 通栏顶条 + 常驻双栏表单」骨架。视觉空间围绕 **无界生成式星轨画布 + 顶部悬浮灵动胶囊 Dock + 中央折射玻璃聚光灯创作舱** 构建，兼顾「凝脂画廊天穹」（Light）与「苍穹黑曜石」（Dark）双主题，所有前景与背景配对均满足 WCAG AA（≥ 4.5:1）。**界面与文案中严禁使用 emoji 或装饰性星芒图标**，统一使用 `OpticalMark`（精密星轨准直矢量标徽）、`CelestialCanvas`（60fps 生成式几何画布）与 `AppIcon`（lucide）。

实现以当前导入的样式与组件为准；线上发布记录见 [RELEASE.md](../../../docs/RELEASE.md)，已退役的旧前端方案见 [历史设计索引](../../../docs/archive/design/README.md)。

## 空间与材质骨架

| 层级 / 组件 | 令牌 / 实现 | 角色说明 |
| --- | --- | --- |
| `Z0` 无界天穹与星轨画布 | `--z0-desk` / `--z0-canvas` / `CelestialCanvas.tsx` | 凝脂瓷白（`#F3F6FC`）或深空午夜黑（`#05070E`）配柔和低对比度体积光漫射；全屏 `<canvas>` 采用超慢呼吸周期（~75–95s）随首页 7 种研究任务切换几何拓扑，并在工作台阅读态（`.is-ambient`）进一步雾化退让以避免视觉疲劳 |
| `Z3` 悬浮灵动胶囊 Dock | `.celestial-dock.sidebar`（`shell.css`） | 取代传统左侧菜单墙与通栏顶条；桌面端居中悬浮于视口顶部，整合导航胶囊、最近任务弹出浮层、全局搜索、主题虹膜切换与身份铭牌；窄屏自动收纳为无溢出顶部胶囊抽屉 |
| `Z2` 聚光灯一体式创作舱 | `.composer-monolith`（`views/composer.css`） | 取代散落的十余个表单框；将无边框沉浸书写区 `#query`、内联文献挂载胶囊、策略/规模/资料库微胶囊、按需弹出的 `高级调校` 抽屉（`.home-config-drawer`）与胶囊启动快门凝练为一体，首屏保留充足留白 |
| 专著与轻量实时思维链 | `primitives.css` / `views/run-stage.css` / `views/dialogue.css` | `RunPage` 采用无框杂志封面大标题与无框轻盈边注，聚焦中央实体书稿 `.run-report-card`；历史任务与历史问答不挂载长篇思考文本，实时流采用无外框套娃的 DeepSeek 式单行开关 + 左侧竖向引线流（`.deepseek-cot`） |
| 色彩语义 | `tokens.css` | 克莱因深海蓝 / 星芒蓝（`--primary`）用于主动作与当前位置；画廊朱砂（`--mark`）用于核心标记；香槟金（`--brass`）用于轨道辅线；循证四色严格对应核验通过（绿）、缺口（琥珀）、冲突（红）、溯源（蓝） |

## 唯一样式加载链（零覆盖层）

[`index.css`](index.css) 是唯一主样式入口，禁止再追加 `override/fix/theme-v2` 覆盖目录：

1. `fonts.css`：自托管拉丁字体（`Source Serif 4 Variable` + `Inter Variable`）；中文衬线分片 `fonts-cjk.css` 由 [`main.tsx`](../main.tsx) 异步加载，不阻塞首屏。
2. `tokens.css`：单一权威设计令牌（人文无衬线与典藏衬线字体栈、戏剧化字号梯度、空间圆角与明暗双主题折射玻璃变量）。
3. `base.css`：盒模型重置、自然中文字距与 `font-synthesis-weight: none`、View Transitions 圆形虹膜主题切换、细滚动条与无障碍规则。
4. `surfaces.css`：无界光场底台、`.celestial-canvas`、`.monolith-surface`、`.atelier-sheet`、`.run-report-card` 与 `.atelier-loupe`。
5. `primitives.css`：无界画廊刊头 `.page-header`、胶囊按键 `.btn`、表单与分段器、光圈头像 `.qa-avatar`、学术三线表 `.markdown-body`、弹窗与新手引导 `.welcome-tour`。
6. `shell.css`：悬浮灵动胶囊导航 Dock `.celestial-dock.sidebar`、最近任务浮层与启动校准屏。
7. `views/{welcome,composer,run-stage,dialogue,archive,studio}.css`：按领域拆分的 6 个视图专章。
8. `print.css`：标准单栏学术预印本版式（屏幕端 `.print-preview` 居中 A4 白纸页与 `@media print` 共享同一排版规则，完整隔离保护 `.katex` 公式树、上标 `[n]` 引文、标准学术三线表与悬挂缩进参考文献）。
