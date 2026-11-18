> **归档状态（2026-11-17）**：历史设计方案，已不作为当前可执行规范；原文中的代码路径、行号和修改指令可能失效。
> 原位置：`docs/FRONTEND_EDITORIAL_REDESIGN_PLAN.md`。以下原文保留，用于追溯。
> 当前入口：[归档与实现关联](README.md) · [唯一主计划](../../IMPROVEMENT_PLAN.md) · [文档与配置索引](../../README.md)。

<!-- archived-original-below -->

# 前端主题重塑与页面渲染设计方案（Monograph Folio × Interferometric Astrolabe）

## 1. 问题复盘与美学重构方向

针对上一轮方案暴露出的典型「B 端后台模板与廉价 AI 拼贴感」缺陷（深黑侧边栏切换主题不变色且与主区割裂、单一企业蓝泛滥、满屏 1px 冷白线框、侧栏 7 枚冗余灰胶囊、斜纹虚线拖拽上传框、笨重柱状图），彻底推翻后台管理风，确立 **Stripe Press / Quanta Magazine / Nature Special Monograph** 级别的 **「典藏学术特刊 × 精密干涉星盘（Monograph Folio × Interferometric Astrolabe）」** 视觉体系。

### 五大设计支柱
1. **明暗同源全屏呼吸（Unified Materiality）**：
   - **浅色 · 温润棉麻手稿（Warm Vellum Folio）**：博物馆棉麻原稿底 `#EEE8DD` + 象牙浮起纸面 `#FCFAF6` + 同源亚麻书脊侧栏 `rgba(236, 230, 219, 0.78)` + 多光源琥珀/孔雀青环境光晕与分形纸张微肌理；
   - **深色 · 暗夜天文台（Nocturne Observatory）**：玄墨夜空 `#0B0B0F` + 暗曜石手稿面 `#14141B` + 同源暗曜书脊侧栏 `rgba(13, 14, 20, 0.78)` + 深空极光焦散与天文胶片微粒；
   - 切换深浅主题时，侧边栏、顶栏、纸面层次、主印章按钮与 Canvas 光丝全屏同步过渡，浑然一体。
2. **矿物质学术色盘（Mineral Pigment Palette）**：
   - 摒弃平庸企业蓝与刺眼霓虹彩虹，构建三极高辨识度器物色：**松烟浓墨 / 象牙反转主印章（`--ink: #181715 / #F1EDE4`）**、**深海孔雀墨青 / 天体青玉（`--primary: #1C4E5A / #6BC0CC`）**、**古董流金（`--gold: #9A6B25 / #DCA959`）**，辅以森林核验绿、存疑琥珀与辰砂珊瑚红。
3. **瑞士出版级书脊与版式节奏（Swiss Editorial Grid）**：
   - 清除侧边栏多余的圆角灰胶囊背景，采用通栏无圆角书签行 + 左缘 `2px` 流金细针线；
   - 清除全站重复堆砌的 4 处粗蓝竖条，改用「古铜微距眉题 + 人文衬线主张 + 克制正文说明」的三阶排版韵律；
   - 科研任务切换器升级为「典藏书签索引栏（Editorial Tab Ledger）」，无外框束缚，选中态展开古董流金底线；
   - 废除斜纹虚线上传框，升级为微凹亚麻实线档案槽（Recessed Folio Slot）；分段选择器升级为高对比浮起流金拨盘。
4. **三大原生光学渲染引擎重绘（Generative Scientific Graphics）**：
   - **欢迎页「三维浑天星盘与光学焦散剧场」**（`introRender.ts` + `intro.css`）：四角典藏装帧画框与天文坐标铭文 + 双极焦散柔光 + 144 齿铜版蚀刻双环浑天仪与三道自转椭圆星轨（配中央文字净空遮罩与十字星芒游星）+ 赤道双正弦驻波包络弦 + 主次分组的 44 道丝光经线与引文光子脉冲，精准收口于外镶 48 齿光圈冠环的星盘印章入口；
   - **全局画布「天文测绘手稿与浑天罗盘场」**（`spectrumRender.ts`）：刊头右侧净空区铜版浑天星盘罗盘（窥管指针随路由实时偏转）+ 手稿经纬坐标网格与十字准星 + 对角干涉引导丝线 + 底边 5 束谐振光谱羽流；
   - **运行页与历史页「实证经纬刻线图」**（`SpectrumStrip.tsx` + `prism/spectrum.css`）：高密度纤细矿物质刻线（已核验实心亮刻线 + 缺证据琥珀留白断口 + 检索中呼吸虚线）。
5. **智识凝练的实证治学文案（Empirical Editorial Voice）**：
   - 告别伪古文算命黑话与干瘪说明书腔，统一为有锋芒、重实证的学术特刊题记（如「立论必先穷源，落笔皆有实据」「审问慎思，孤证不立」「实据入册，存疑留白」「披文相质，逐句对勘」）。

---

## 2. 受控测试与布局不变量清单（不可破坏契约）

| 测试套件 / 脚本 | 关键选择器与几何契约 | 实现保障方案 |
| :--- | :--- | :--- |
| `controlled-layout.spec.ts` | `.home-config` 在 `width > 900 && height > 600` 时 `position === 'sticky'`；`.home-actionbar` `position === 'static'`；`width <= 760` 时 `.home-actionbar` `padding-left === '10px'`；`#research-project`、`#workflow`、`.preflight-button` 点击热区达标；无横向溢出 | 移除旧 `prism/spectrum.css` 对 `.home-actionbar` 的错误 `position: sticky` 覆盖，保持 `static` 流式布局与移动端 `10px` 内边距 |
| `controlled-workbench.spec.ts` | `1504×844` 与 `390×844` 视口下，`#query` 完整位于首屏 `0..844px` 高度内；横向溢出提示 `.task-scroll-hint` 正常触发 | 紧凑化 `.home-hero` 页头高度与间距，优化 `.task-grid` 横向单行胶囊滚动槽 |
| `controlled-qa.spec.ts` & `ReaderPage.test.tsx` | `.qa-avatar .brand-ring` 可见、`width/height > 16`、`backgroundImage !== 'none'`，流式态拥有 `.is-active` | 将 `.brand-ring` 重定义为普鲁士蓝 × 核验青双色精密环渐变，静态不转，仅 `.is-active` 时匀速运转 |
| `WelcomePage.test.tsx` & `controlled-identity.spec.ts` | `[data-testid="welcome"]`、`.intro-enter`、过渡类名 `is-leaving` / `is-gathering` 及计时器契约 | 保留状态机与 DOM 类名，底层替换为「引文拓扑网格」Canvas 渲染与优雅淡出揭幕过渡 |
| `OnboardingTour.test.tsx` | 直接静态导入 `../styles/prism/tour.css?raw` 与 `details.css?raw`，断言 `.welcome-tour { background: ... }`、`.welcome-tour-actions`、`.welcome-tour-progress` | 就地升级 `styles/prism/` 下各样式表实现，确保文件导出路径与选择器 100% 匹配 |
| `check-bundle.mjs` | Initial JS ≤ 600 KiB（gzip ≤ 180 KiB），CSS gzip ≤ 85 KiB，禁止把懒加载模块打入首包 | 纯原生 Canvas / SVG 渲染，不引入任何第三方图形库，精简冗余 CSS |

---

## 3. 分阶段具体实现方案与文件清单

### 阶段一：设计令牌、图标去廉价化与全局外壳重塑
1. **`frontend/index.html`**
   - 更新 `<meta name="theme-color" content="#111622" />` 对齐深石板墨蓝侧栏。
2. **`frontend/src/styles/tokens-layout.css`**
   - 重构 `--font-sans`、`--font-serif`、`--font-display` 字体栈；
   - 保留 `@property --iris-angle` 与 `--iris` 自定义属性机制，服务精密状态环。
3. **`frontend/src/styles/tokens.css` & `frontend/src/styles/tokens-dark.css`**
   - 建立浅色「学术原稿纸（Archival Paper）」：`--bg: #f4f5f7`、`--surface: #ffffff`、深石板侧栏 `--sidebar-bg: #111622`、普鲁士学术蓝 `--primary: #1e429f`；
   - 建立深色「深空黑曜石（Obsidian Lab）」：`--bg: #0b0e13`、`--surface: #121721`、侧栏 `--sidebar-bg: #080b10`、高亮学术蓝 `--primary: #7ca2ff`；
   - 将 `--iris-stops` 与 `--spectrum` 替换为学术蓝—核验青精密双色渐变。
4. **清除全站廉价四芒星 `sparkles` 图标**
   - `frontend/src/App.tsx`：工作台主导航图标改为 `flask`；
   - `frontend/src/pages/RunPage.tsx`：「继续追问」按钮图标改为 `chat`；
   - `frontend/src/components/OnboardingTour.tsx`：第一步引导图标改为 `flask`；
   - `frontend/src/lib/workbench.ts`：未知模板默认回退图标改为 `file-search`。
5. **`frontend/src/components/PageHeader.tsx` & 外壳样式（`prism/shell.css`, `prism/topbar.css`, `prism/surface.css`, `prism/glass.css`, `prism/buttons.css`, `prism/buttons-home.css`）**
   - 废除全局毛玻璃透色，统一为高对比实底面板与精细边框；
   - 修复 `PageHeader` 层级：`h1` 恢复为清晰主标题，`.page-verse` 作为带左侧细线的学术题记；
   - 重塑深色精密侧栏（静态双环徽标、紧凑胶囊导航 + 右侧阶段微标签）与清爽顶栏。

### 阶段二：图形渲染引擎重做（拓扑欢迎画布 + 静谧坐标背景 + 分段取证矩阵）
1. **欢迎页「引文溯源拓扑网格（Citation Lattice）」渲染**
   - 修改 `frontend/src/lib/introRender.ts`、`frontend/src/components/IntroSpectrum.tsx`、`frontend/src/styles/prism/intro.css`：
   - 以等距十字微标尺（Crosshair Grid）为底，绘制「研究命题 → 子问题节点 → 原文核验锚点」的有向学术网络，节点带核验绿/学术蓝微脉冲与指针引力交互；离场时向入口平滑聚拢揭开工作台。
2. **主工作区静谧背景（替代霓虹光谱带）**
   - 修改 `frontend/src/lib/spectrumRender.ts`、`frontend/src/components/SpectrumBackdrop.tsx`、`frontend/src/styles/prism/backdrop.css`：
   - 移除底部发光彩虹带，改为极淡的顶边刻度标尺（Calibration Rule）与静谧纸面微点阵，零视觉干扰。
3. **子问题取证矩阵与历史取证条重做**
   - 修改 `frontend/src/components/SpectrumStrip.tsx`、`frontend/src/components/ResearchSpectrum.tsx`、`frontend/src/styles/prism/spectrum.css`：
   - 将模糊发光竖线改为**精密实验室分段矩阵柱（Segmented Verification Matrix）**：
     - `lit`（已核验）：森林核验绿实心柱 + 顶部高亮刻度帽，高度/不透明度随核验证据数递进；
     - `dark`（缺证据）：琥珀警示色空心/短切柱 + 底边刻度槽，直观传达“已检索但证据留白”；
     - `pending`（检索中）：普鲁士蓝虚线框 + 柔和呼吸脉冲；
   - 历史列表 `RunFingerprint` 同步升级为三态语义色微型矩阵条 + 等宽计数。

### 阶段三：核心业务页面精修与全量回归验证
1. **工作台首页（`home-hero.css`, `home-tabs.css`, `home-form.css`）**
   - 打造紧凑清晰的刊头区、分段式科研任务切换胶囊栏、高聚焦度命题输入框与流式静态发射栏（修复 `.home-actionbar` 定位契约）。
2. **运行页报告排版与问答/精读/弹窗细节（`pages/run.css`, `ui.css`, `prism/qa.css`, `prism/tour.css`, `prism/overlays.css`, `prism/pages.css`, `prism/motion.css`, `styles/README.md`）**
   - 压缩 `RunPage` 顶部指标区纵向占用，升级 `.markdown-body` 期刊级正文与三线表渲染；
   - 去除 `QaPage` 糖果六色示例卡，统一为学术分类色标卡；
   - 去除换页 `blur(6px)` 眩晕滤镜，改为干脆的 `180ms` 微位移淡入。
3. **全套自动化验证**
   - 执行 `npm run lint`、`npx tsc --noEmit`、`npm test`（Vitest 全量单测）；
   - 执行 `npm run build` 与 `npm run check:bundle` 验证生产构建与体积预算；
   - 执行 Playwright 受控浏览器测试（`controlled-layout`、`controlled-workbench`、`controlled-qa`、`controlled-identity`、`controlled-composer`）验证多分辨率几何与交互。
