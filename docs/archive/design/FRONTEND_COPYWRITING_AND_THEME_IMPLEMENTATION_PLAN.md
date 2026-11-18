> **归档状态（2026-11-17）**：历史设计方案，已不作为当前可执行规范；原文中的代码路径、行号和修改指令可能失效。
> 原位置：`docs/FRONTEND_COPYWRITING_AND_THEME_IMPLEMENTATION_PLAN.md`。以下原文保留，用于追溯。
> 当前入口：[归档与实现关联](README.md) · [唯一主计划](../../IMPROVEMENT_PLAN.md) · [文档与配置索引](../../README.md)。

<!-- archived-original-below -->

# 前端文案体系重构与主题渲染实现方案（Agent 可执行规范）

> **文档状态**：可执行实现规范（Implementation Specification）  
> **适用仓库**：`deep-research-agent` (`frontend/`)  
> **设计目标**：结合本项目**「面向技术调研与科学文献审查的实证研究工作台（含快照式高光谱成像 CASSI / AI4S 学科基因 + 确定性逐字证据核验）」**的核心定位，系统性重构前端文案体系、色彩令牌（Tokens）、Canvas/SVG 光谱主题渲染与页面排版层级。  
> **约束说明**：本文档仅作为落库修改方案，未修改任何现有源码文件；后续 Coding Agent 可直接按本文档的逐文件替换清单与代码块执行修改。

---

## 目录

1. [项目定位与现有前端问题诊断](#一项目定位与现有前端问题诊断)
2. [全新设计母题：夫琅禾费谱线（Fraunhofer Lines）× 实证认识论](#二全新设计母题夫琅禾费谱线fraunhofer-lines-实证认识论)
3. [全量前端文案逐文件替换清单（含行号与前后对照）](#三全量前端文案逐文件替换清单含行号与前后对照)
4. [前端主题渲染与视觉系统升级方案（CSS Tokens + Canvas + SVG）](#四前端主题渲染与视觉系统升级方案css-tokens--canvas--svg)
5. [测试兼容与受控布局不变量（Vitest + Playwright 零破坏保障）](#五测试兼容与受控布局不变量vitest--playwright-零破坏保障)
6. [分阶段执行步骤与交接 Prompt（供下游 Coding Agent 直接执行）](#六分阶段执行步骤与交接-prompt供下游-coding-agent-直接执行)

---

## 一、项目定位与现有前端问题诊断

### 1.1 项目核心定位提炼
通过对 `README.md`、`CLAUDE.md`、`docs/RESEARCH_WORKBENCH.md` 及前后端代码的梳理，本项目的核心定位并非“通用 AI 聊天/写作助手”，而是**确定性科学实证研究工作台（Evidence-Grounded Scientific Workbench）**：
1. **核心工作流**：`问题拆解（Planner DAG） → 多源并发检索（Tavily / OpenAlex / arXiv + 私域资料库 + 任务附件） → 来源安全门禁（Guardrails） → 原文逐字匹配与内容哈希留证（EvidenceVerifier） → 跨源独立性与矛盾检测（Corroboration & Conflict Gate） → 反思补洞（Reflector） → 同源多格式交付（DOCX / PDF / PPTX / XLSX / Mindmap HTML）`。
2. **学科基因**：内置基准与示例深度聚焦于**快照式高光谱成像（CASSI）、衍射光学元件（DOE）、深度展开网络（Deep Unfolding）与光谱重建（Spectral Reconstruction）**。
3. **核心方法论**：**不掩盖证据空白与学术争议**——只有 `verified`（归一化逐字匹配）且 `supported`（语义支持）的论断能进入报告；无实据处显式留暗，来源冲突处显式标注 `conflicted`。

### 1.2 现有前端文案与主题渲染的四大病灶

| 维度 | 涉及文件与行号 | 现状问题诊断 |
| :--- | :--- | :--- |
| **1. 机械四字伪骈文（LLM 口号腔）** | `src/lib/pageVoice.ts:15-25`<br>`src/components/WelcomePage.tsx:98-100`<br>`src/lib/spectralLines.ts:40-50` | 全站 9 个页面充斥着 `思有千线，终汇一谱`、`亮处已证，暗处待问`、`片纸皆光，待问而明`、`各执一线，同成一谱` 等同构四字对仗句。句式高度机械，属于典型的 LLM 生成“伪古风口号”，缺乏真正的文献考据学（训诂/对勘/阙疑）骨力与科学哲学深度。 |
| **2. 说教腔调与隐喻过度解释** | `src/components/WelcomePage.tsx:102-104`<br>`src/pages/NewResearchPage.tsx:374-376, 703`<br>`src/pages/HistoryPage.tsx:204, 315` | 欢迎页使用 `交给你的不只是一篇报告，而是…` 的典型 AI 说教句式；全站反复解释“亮线是已证之事，暗线是未解之问”（欢迎页、侧栏底部、历史页头、图例重复 4 次）；空状态与按钮旁出现 `此处尚无谱线，待你放入第一束光`、`放入第一束光` 等矫揉造作的抒情文案，与严肃科研工具语境脱节。 |
| **3. 通用 AI 视觉符号与马卡龙配色** | `src/App.tsx:46`<br>`src/styles/tokens.css:54-56`<br>`src/styles/prism/shell.css:17-34`<br>`src/styles/prism/topbar.css:58-96` | ① 工作台主导航、新手引导首步、运行页“继续追问”及模板回退图标滥用 `sparkles`（仙女棒四芒星）；<br>② `.sidebar-logo` 与 `.identity-avatar` 采用高饱和度糖果粉紫（`#ff9fc2`, `#b28cff`, `#8fe3c8`）`conic-gradient` 24 小时无限旋转（`iris-spin`），像消费级套壳 AI 应用；<br>③ 光谱组件缺乏波长刻度（nm ticks）与分光仪测量感。 |
| **4. 页头排版主次倒置与样式冲突** | `src/styles/prism/surface.css:35-61`<br>`src/styles/prism/spectrum.css:487` | ① `.page-header:has(.page-verse) h1` 将真正的页面标题（如“资料库”、“任务记录”）压成 `13px` 灰字，却把四字口号 `.page-verse` 放大到 `24px–32px` 粗体，喧宾夺主；<br>② `prism/spectrum.css:487` 将 `.home-actionbar` 设为 `position: sticky`，与 `pages/workbench-home.css:766` 的静态占位设计及 `controlled-layout.spec.ts:56` 的 `expect(layout.footerPosition).toBe('static')` 断言直接冲突。 |

---

## 二、全新设计母题：夫琅禾费谱线（Fraunhofer Lines）× 实证认识论

### 2.1 设计哲学升维
我们将前端的“谱线”概念从空泛的抒情比喻，锚定到真实的**物理光学史（1814 年夫琅禾费太阳光谱暗线定标）**与**实证认识论（无征不信 · 多闻阙疑）**：
- **物理原型**：连续彩虹光谱虽美，却无法传递物质信息；唯有精密分光仪（Spectroscope）下的**发射亮线（特征波长）**与**夫琅禾费吸收暗线（被吸收的波段切口）**，以及不可篡改的**纳米波长标尺（nm Calibration）**，才能作为物质的真实指纹。
- **科研映射**：
  - **色散（Dispersion）**：将混沌的复杂命题拆解为可独立检索、可证伪的子问题波段；
  - **显影（Emission Line）**：经原文逐字比对（`verified`）与语义支持（`supported`）的论断，在对应波长处点亮；
  - **夫琅禾费暗线（Absorption Line）**：已检索但无可靠原文支撑、或来源间存在矛盾的缺口，不在报告中强行编造，而是如实刻下垂直暗缝（留白存疑）。

### 2.2 九大页面光学定标与认识论命名体系
保持 `PAGE_SPECTRA` 原有波长数值（`425nm` → `668nm` 严格单调递增，确保 `spectralLines.test.ts` 断言 100% 通过），为其赋予真实的**夫琅禾费特征谱线代号（Fraunhofer Designation）**、**考据学阶段名**与**冷隽认识论题记**：

| 页面 Key | 路由 | 波长 (`nm`) | 谱线代号 (`lineCode`) | 阶段名 (`stage`) | 页头题记 (`pageVoice.ts` `verse`) | 阶段说明 (`spectralLines.ts` `note`) |
| :--- | :--- | :---: | :---: | :---: | :--- | :--- |
| `home` | `/` | `425` | `Ca I · 425 nm` | **立问** | 问题一旦拆解得当，答案便已浮现过半。 | 界定研究命题与边界，将其色散为可独立检索、可证伪的子问题序列。 |
| `qa` | `/qa` | `462` | `Sr I · 462 nm` | **诘问** | 孤证不立，每一句回答都应当交出它的底本。 | 围绕概念、方法与实验细节连续追问；所有论断均绑定原文出处与核验状态。 |
| `run` | `/runs/:id` | `500` | `[O III] · 500 nm` | **核验** | 宁留未解之暗，不作无据之言。 | 实时观测子问题并发检索、原文逐字比对、跨源冲突检测与反思补洞全过程。 |
| `reader` | `/runs/:id/read` | `530` | `Fe E · 530 nm` | **对勘** | 回到第一手文本，在上下文的缝隙里核对原意。 | 引文、证据摘录与原版 PDF 逐页对勘，避免二手综述在转述中失真。 |
| `history` | `/history` | `560` | `Mg b · 560 nm` | **归档** | 昨日未竟的缺口，往往是下一项研究的起点。 | 归档历次研究的完整检索快照、核验指标与交付产物，支持跨周期复现与续跑。 |
| `library` | `/library` | `585` | `Na D · 585 nm` | **备考** | 先治信史，后立论断。 | 按课题归集私域文献、DOI 与实验文档；经审核纳入的切片与公网来源同权参验。 |
| `workflows` | `/workflows` | `612` | `Ca I · 612 nm` | **法度** | 博学之，审问之，慎思之，明辨之，笃行之。（《中庸》） | 定义检索、核验、反思与成文的拓扑法度；用确定性的工程管线约束模型推理。 |
| `agents` | `/agents` | `640` | `Hα · 640 nm` | **席位** | 术业有专攻，审辩忌同声。 | 配置规划、检索、批判复核与成文角色，并为不同席位绑定独立的模型与检索源。 |
| `tools` | `/settings` | `668` | `He I · 668 nm` | **定标** | 度衡量准，而后百物可推。 | 标定全局模型端点、并发配额、双源印证门限与交付物机械验收标准。 |

---

## 三、全量前端文案逐文件替换清单（含行号与前后对照）

### 3.1 `frontend/src/lib/spectralLines.ts`
- **修改目标**：为 `PageSpectrum` 接口新增可选字段 `code?: string`（谱线代号），并将 `PAGE_SPECTRA` 的 `stage` 与 `note` 升级为专业实证认识论表述（保留 `nm` 数值不变以兼容单调性单测）。
- **替换代码块（第 21–51 行）**：

```ts
export interface PageSpectrum {
  /** 这一页在研究流程中的一步：立问、诘问…… */
  stage: string
  /** 这一步在光谱上的位置（nm） */
  nm: number
  /** 物理特征谱线代标（用于页头与顶栏精密刻度展示） */
  code?: string
  /** 这一步在研究里做什么：一句话，供提示与无障碍说明 */
  note: string
}

export const VISIBLE_MIN = 380
export const VISIBLE_MAX = 780

/** 夫琅禾费吸收暗线：在背景与欢迎画面的连续光谱带上刻出物理暗缝。 */
export const DARK_LINES: SpectralLine[] = [
  { nm: 452, strength: 0.5, kind: 'absorption' },
  { nm: 553, strength: 0.6, kind: 'absorption' },
  { nm: 688, strength: 0.75, kind: 'absorption' },
]

export const PAGE_SPECTRA = {
  home: {
    stage: '立问',
    nm: 425,
    code: 'Ca I · 425 nm',
    note: '界定研究命题与边界，将其色散为可独立检索、可证伪的子问题序列。',
  },
  qa: {
    stage: '诘问',
    nm: 462,
    code: 'Sr I · 462 nm',
    note: '围绕概念、方法与实验细节连续追问；所有论断均绑定原文出处与核验状态。',
  },
  run: {
    stage: '核验',
    nm: 500,
    code: '[O III] · 500 nm',
    note: '实时观测子问题并发检索、原文逐字比对、跨源冲突检测与反思补洞全过程。',
  },
  reader: {
    stage: '对勘',
    nm: 530,
    code: 'Fe E · 530 nm',
    note: '引文、证据摘录与原版 PDF 逐页对勘，避免二手综述在转述中失真。',
  },
  history: {
    stage: '归档',
    nm: 560,
    code: 'Mg b · 560 nm',
    note: '归档历次研究的完整检索快照、核验指标与交付产物，支持跨周期复现与续跑。',
  },
  library: {
    stage: '备考',
    nm: 585,
    code: 'Na D · 585 nm',
    note: '按课题归集私域文献、DOI 与实验文档；经审核纳入的切片与公网来源同权参验。',
  },
  workflows: {
    stage: '法度',
    nm: 612,
    code: 'Ca I · 612 nm',
    note: '定义检索、核验、反思与成文的拓扑法度；用确定性的工程管线约束模型推理。',
  },
  agents: {
    stage: '席位',
    nm: 640,
    code: 'Hα · 640 nm',
    note: '配置规划、检索、批判复核与成文角色，并为不同席位绑定独立的模型与检索源。',
  },
  tools: {
    stage: '定标',
    nm: 668,
    code: 'He I · 668 nm',
    note: '标定全局模型端点、并发配额、双源印证门限与交付物机械验收标准。',
  },
} satisfies Record<string, PageSpectrum>
```

---

### 3.2 `frontend/src/lib/pageVoice.ts`
- **修改目标**：全面替换原有的 8 句机械四字伪骈文，改为冷隽、耐读的科学认识论与文献考据短句。
- **完整文件替换代码**：

```ts
import type { SpectrumKey } from './spectralLines'

/**
 * 各页书眉题记（Epigraph）：一页一句，克制陈述科学方法论与证据边界。
 *
 * 自拟题记采用现代考据与科学认识论语体，不仿造机械四字骈文；
 * 引用传世典籍原句时注明出处。按钮、错误、确认与核验状态保持直白。
 */
export interface PageVoice {
  verse: string
  /** 题句引自典籍时的出处，如「《中庸》」；自拟的题句不写 */
  source?: string
}

export const PAGE_VOICE: Record<SpectrumKey, PageVoice> = {
  home: { verse: '问题一旦拆解得当，答案便已浮现过半。' },
  qa: { verse: '孤证不立，每一句回答都应当交出它的底本。' },
  run: { verse: '宁留未解之暗，不作无据之言。' },
  reader: { verse: '回到第一手文本，在上下文的缝隙里核对原意。' },
  history: { verse: '昨日未竟的缺口，往往是下一项研究的起点。' },
  library: { verse: '先治信史，后立论断。' },
  workflows: { verse: '博学之，审问之，慎思之，明辨之，笃行之。', source: '《中庸》' },
  agents: { verse: '术业有专攻，审辩忌同声。' },
  tools: { verse: '度衡量准，而后百物可推。' },
}
```

---

### 3.3 组件与页面文案全量对照表

| 文件路径 | 行号 | 现有代码 / 文案 | 目标替换代码 / 文案 | 设计理由与测试影响 |
| :--- | :---: | :--- | :--- | :--- |
| `src/components/WelcomePage.tsx` | `74` | `Science Research · 科研工作台` | `Science Research · 实证研究工作台` | 强化“实证（Evidence-Grounded）”属性，保留 `Science Research` 前缀以维持全站品牌一致性。 |
| `src/components/WelcomePage.tsx` | `93-96` | `一个问题，拆开来是许多条思路；<br />每一条，都要拿证据去照亮。` | `未经折散的白光只是混沌；<br />未经核验的共识只是传闻。` | 以物理光学色散对仗科学方法论，消除口水话。 |
| `src/components/WelcomePage.tsx` | `98-101` | `<span>一问一谱，</span><span>明暗皆真。</span>` | `<span>析问入微，</span><span>立据存疑。</span>` | “析问入微”对应子问题拆解，“立据存疑”对应逐字核验与暗线留白。 |
| `src/components/WelcomePage.tsx` | `102-104` | `有证据的地方亮起，找不到的地方如实留暗。交给你的不只是一篇报告，而是这个问题此刻真实的明暗。` | `将复杂命题色散为可独立检验的子问题。经原文快照核验的论断在此显影；尚无实据或学界存疑之处，如实留白。` | 彻底移除“交给你的不只是…而是…”的典型 AI 腔调。 |
| `src/components/WelcomePage.tsx` | `117-118` | `<span className="intro-enter-cn">进入</span>`<br>`<span className="intro-enter-en">开始读谱</span>` | `<span className="intro-enter-cn">进入</span>`<br>`<span className="intro-enter-en">展开谱系</span>` | 保留 `进入`（兼容 `WelcomePage.test.tsx:30` `getByRole('button', { name: /进入/ })`），将生造词“读谱”改为“展开谱系”。 |
| `src/components/WelcomePage.tsx` | `122` | `<span>亮线是已证之事，暗线是未解之问。</span>` | `<span>有一分证据，显一寸谱线；于无据处缄默，亦是科学。</span>` | 化用考据学“有一分证据说一分话”与科学哲学边界意识。 |
| `src/App.tsx` | `46` | `icon: 'sparkles'` | `icon: 'compass'`（或 `'radar'`） | 移除廉价 AI 仙女棒图标，改为更具方向与精密仪器感的图标。 |
| `src/App.tsx` | `383-387` | `亮线是已证之事，<br />暗线是未解之问。` | `有据成线，<br />无据留白。` | 侧栏底部铭文精简为八字格言，避免与欢迎页重复啰嗦。 |
| `src/App.tsx` | `428-431` | `<small title={pageLine.note}><i className="topbar-line" aria-hidden="true" />{pageLine.stage}</small>` | `<small title={pageLine.note}><i className="topbar-line" aria-hidden="true" />{pageLine.code ? `${pageLine.code} · ${pageLine.stage}` : pageLine.stage}</small>` | 在顶栏等宽字体区域展示 `Ca I · 425 nm · 立问`，强化实验室分光仪质感。 |
| `src/pages/NewResearchPage.tsx` | `374-376` | `从一个问题出发：拆成可以检索的子问题，逐条取证，补上暗线，再汇成一份有出处的研究。` | `拆解子问题 → 多源并发检索 → 原文逐字核验 → 反思补全盲区 → 同源生成可溯源交付物。` | 用五步确定性管线替代散文化描述，且保持单行高度以确保首屏 `#query` 完整可见（`controlled-workbench.spec.ts`）。 |
| `src/pages/NewResearchPage.tsx` | `475` | `'写下你正在思考的问题……'` | `'输入待研究的技术命题、待审阅的论文链接或调研范围……'` | 直接引导科研用户的真实输入类型。 |
| `src/pages/NewResearchPage.tsx` | `703` | `<span aria-hidden="true">放入第一束光</span>` | `<span aria-hidden="true">启动实证管线</span>` | 去掉矫情的“放入第一束光”，改为冷峻干练的操作副标。 |
| `src/pages/HistoryPage.tsx` | `204` | `查看任务进度，回看研究报告与引用来源。每条任务下的谱纹，亮线是已证的思路，暗线是仍待补的缺口。` | `归档历次研究的检索快照、核验谱系与多格式交付产物；支持按状态与标签筛选、跨周期复现及断点续跑。` | 不再重复唠叨“亮线/暗线”，直接交代任务记录页的核心工程价值。 |
| `src/pages/HistoryPage.tsx` | `315, 321` | `title: '此处尚无谱线，待你放入第一束光。'`<br>`description: '创建第一个研究任务，或回到工作台选一个示例问题。'` | `title: '尚无归档的研究记录'`<br>`description: '从工作台发起一项课题调研、文献综述或论文精读，运行全过程的检索快照与核验谱系将归档于此。'` | 空状态回归专业软件的克制与清晰。 |
| `src/pages/HistoryPage.tsx` | `356` | `研究谱` | `核验谱系` | 表头列名明确表达 `已核实/总子问题数` 的认识论含义。 |
| `src/components/ResearchSpectrum.tsx` | `6, 46-52, 92-96` | `STATE_TEXT = { lit: '已证', dark: '暗线', pending: '待显' }`<br>`.panel-kicker`: `本题之谱`<br>`h2`: `{lines.length} 条思路` | `STATE_TEXT = { lit: '已证', dark: '存疑', pending: '待检' }`<br>`.panel-kicker`: `子问题核验谱系 · EVIDENCE SPECTRUM`<br>`h2`: `{lines.length} 项子问题`<br>图例：`亮线（已证）· 含通过逐字与语义核验的原文证据` / `暗线（存疑）· 已检索但尚无可靠原文支撑` / `待检 · 正在队列中检索与比对` | 将文学隐喻词升级为清晰的科研实证状态词。 |
| `src/components/OnboardingTour.tsx` | `6-22` | `icon: 'sparkles'`<br>`title: '放入一个问题'`<br>`title: '亮线有据，暗线可补'`<br>`title: '带走整张光谱'` | `icon: 'compass'`<br>`title: '确立命题与任务契约'`<br>`title: '原文逐字核验与盲区补全'`<br>`title: '同源多格式可溯源交付'` | 让新手引导三步曲在 10 秒内清晰传递核心架构优势（注：同步更新 `OnboardingTour.test.tsx:14` 的标题断言）。 |
| `src/pages/QaPage.tsx` | `622-626` | `言必有据，<br />如线必有其源。` | `言必有征，<br />孤证不立。` | 右栏底部题铭改用经典考据学格言，消除生造比喻“如线必有其源”。 |
| `src/components/EvidencePanel.tsx` | `527` | `<p className="evidence-verse">谱线不可伪造，结论必有其源。</p>` | `<p className="evidence-verse">摘录经快照哈希锁定，结论须与原文逐字相符。</p>` | 在证据抽屉内直接陈述 SHA-256 快照哈希与逐字匹配的硬核机制。 |
| `src/pages/RunPage.tsx` | `406` | `<AppIcon name="sparkles" size={14} aria-hidden="true" />`（继续追问按钮） | `<AppIcon name="chat" size={14} aria-hidden="true" />` | “继续追问”跳转到 `/qa`，使用 `chat` 图标语义更准确，彻底清除界面上的 `sparkles`。 |
| `src/lib/workbench.ts` | `73` | `return TEMPLATE_ICONS.has(...) ? ... : 'sparkles'` | `return TEMPLATE_ICONS.has(...) ? ... : 'compass'` | 未知任务模板回退图标改为 `compass`。 |
| `src/pages/WorkflowBuilderPage.tsx` | `185, 247` | `研究的次第：广泛检索，追问来源，反思补洞，逐字核验，落笔成文…`<br>空状态：`为你的研究，保存一套策略` | `配置检索、核验、反思与成文的执行策略。日常任务可直接选用内置策略；底层流程图供管理员调试与扩展。`<br>空状态：`尚无自定义研究策略` | 去除空状态与页头中的推销口吻。 |
| `src/pages/AgentSquarePage.tsx` | `255, 380` | 空状态：`把研究经验，交给专属角色`<br>空状态：`连接适合你的研究模型` | 空状态：`尚无自定义研究角色`<br>空状态：`尚无模型档案` | 保持管理后台空状态简洁克制。 |

---

## 四、前端主题渲染与视觉系统升级方案（CSS Tokens + Canvas + SVG）

本节提供前端主题渲染（亮色「光学善本 · 棱镜纸」与深色「暗室分光 · 墨夜」）、Canvas 动态光谱背景、SVG 研究谱组件以及外壳排版的具体代码实现方案。

### 4.1 颜色令牌升级：`frontend/src/styles/tokens.css` 与 `tokens-dark.css`
- **问题根因**：现有 `--spectrum` 和 `--iris-stops` 使用了 `#ff9fc2`（糖果粉）、`#b28cff`（粉紫）、`#8fe3c8`（薄荷绿），在暖白宣纸底色上显得轻浮且带有通用 AI 模板感。
- **改造方案**：将光谱色标收敛为**光学干涉镀膜与学院矿物色系（群青 Ultramarine `#3b5bdb` → 青金 Cyan-Lapis `#0c8599` → 翠绿 Viridian `#2b8a3e` → 琥珀金 Amber-D3 `#d97706` → 氢红 H-alpha `#c92a2a`）**，并在令牌中新增刻度尺专用色 `--spectrum-ruler` 与吸收线切口色 `--spectrum-notch`。
- **`frontend/src/styles/tokens.css` 关键修改段落（第 53–58 行）**：

```css
  /* 光学干涉光谱：学院矿物色标（群青 → 青金 → 翠绿 → 琥珀 → 氢红），告别马卡龙糖果色 */
  --spectrum: linear-gradient(
    100deg,
    #3b5bdb 0%,
    #1971c2 22%,
    #0c8599 44%,
    #2b8a3e 64%,
    #d97706 82%,
    #c92a2a 100%
  );
  --iris-stops: #3b5bdb, #0c8599, #2b8a3e, #d97706, #c92a2a, #6741d9, #3b5bdb;
  --spectrum-ruler: rgba(22, 21, 26, 0.28);
  --spectrum-ruler-tick: rgba(22, 21, 26, 0.16);
```

- **`frontend/src/styles/tokens-dark.css` 关键修改段落（第 49–52 行）**：

```css
  --spectrum: linear-gradient(
    100deg,
    #5c7cfa 0%,
    #3bc9db 26%,
    #51cf66 50%,
    #fcc419 76%,
    #ff6b6b 100%
  );
  --spectrum-ruler: rgba(243, 241, 235, 0.34);
  --spectrum-ruler-tick: rgba(243, 241, 235, 0.18);
```

---

### 4.2 外壳与顶栏去 AI 化：`frontend/src/styles/prism/shell.css` 与 `topbar.css`
- **问题根因**：
  1. `.sidebar-logo` 常驻 `iris-spin 14s linear infinite` 旋转霓虹环；
  2. `.identity-avatar` 顶着 `var(--iris)` 七彩环且悬停 3s 旋转；
  3. **测试约束注意**：`frontend/tests/browser/integration-main.spec.ts:161` 断言 `await expect(page.locator('.qa-avatar .brand-ring')).toBeVisible()`，因此 `.brand-ring` 类名与可见尺寸**必须保留**，不能设为 `display: none`。
- **改造方案**：
  - 将 `.sidebar-logo` 与 `.brand-ring` 从“常驻旋转的七彩霓虹圈”改造为**静态精密光学孔径环（Optical Aperture Ring）**：采用墨色/古铜金与本页特征波长 `--line` 的双层精密刻度环，仅在 `.brand-ring.is-active`（问答流式生成中）时做低频呼吸或缓慢旋转。
  - 将 `.identity-avatar` 改为沉稳的 `1px solid var(--border-strong)` 学术徽章样式，移除悬停旋转。
- **`frontend/src/styles/prism/shell.css` 第 16–35 行替换为**：

```css
/* 品牌标：精密分光孔径环（静态定标，仅在任务流式激活时旋转） */
.sidebar-logo,
.brand-ring {
  background: conic-gradient(
    from 135deg,
    var(--primary) 0deg,
    var(--gold) 120deg,
    var(--info) 240deg,
    var(--primary) 360deg
  );
  border-radius: 50%;
  box-shadow: inset 0 0 0 1px var(--border-strong);
  height: 36px;
  -webkit-mask: radial-gradient(farthest-side, transparent 76%, #000 79%, #000 92%, transparent 95%);
  mask: radial-gradient(farthest-side, transparent 76%, #000 79%, #000 92%, transparent 95%);
  position: relative;
  width: 36px;
}

.brand-ring.is-active {
  animation: iris-spin 9s linear infinite;
}
```

- **`frontend/src/styles/prism/topbar.css` 第 58–96 行替换为**：

```css
.identity-avatar {
  background: var(--surface-2);
  border: 1px solid var(--border-strong);
  border-radius: 50%;
  display: grid;
  height: 34px;
  padding: 2px;
  place-items: center;
  transition: border-color var(--duration) var(--ease);
  width: 34px;
}

.identity-avatar .app-icon {
  background: var(--ink);
  border-radius: 50%;
  box-sizing: content-box;
  color: var(--ink-text);
  padding: 6px;
}

.identity-text {
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.identity-text strong {
  font-family: var(--font-serif);
  font-size: var(--text-sm);
  font-weight: 600;
}

.identity-text small {
  color: var(--text-3);
  font-family: var(--font-display);
  font-size: 11px;
}

.identity-chip:hover .identity-avatar {
  border-color: var(--gold);
}
```

---

### 4.3 页头排版层级扶正：`frontend/src/components/PageHeader.tsx` 与 `frontend/src/styles/prism/surface.css`
- **问题根因**：
  - 当前 `prism/surface.css:35-61` 把 `h1` 缩小为 `13px` 的灰色眉题，而把 `.page-verse` 放大为 `clamp(24px, 2.4vw, 32px)` 的大字口号。
  - `NewResearchPage.tsx` 的 `.home-hero-verse` 也高达 `clamp(26px, 3.2vw, 40px)`，且 `letter-spacing: 0.14em` 针对四字骈文设计，换成认识论长短句后会撑高首屏或断行碎片化。
- **改造方案**：
  1. 在 `PageHeader.tsx` 中，保留 `<h1>{title}</h1>` 为第一主标题，并在 `h1` 旁展示本页物理谱线代标（如 `Mg b · 560 nm`），下方 `.page-verse` 作为带左侧谱线色竖线的**书眉铭文（Epigraph）**；
  2. 在 `prism/surface.css` 与 `prism/home-hero.css` 中，恢复 `h1` 的主标题字重与字号（`clamp(22px, 2.2vw, 28px)`），将 `.page-verse` 调整为 `14px` 衬线引文样式，并收紧 `.home-hero` 高度以保证 844px 视口下 `#query` 完全处于首屏内。

- **`frontend/src/components/PageHeader.tsx` 完整替换代码**：

```tsx
import type { ReactNode } from 'react'
import { PAGE_VOICE } from '../lib/pageVoice'
import { PAGE_SPECTRA, type SpectrumKey } from '../lib/spectralLines'

/**
 * 页头：h1 为功能主标题，右侧附本页特征波长定标；
 * 题记（.page-verse）作为书眉引文立于标题之下，再下为功能说明。
 */
export default function PageHeader({
  page,
  title,
  children,
  actions,
}: {
  page: SpectrumKey
  title: string
  children: ReactNode
  actions?: ReactNode
}) {
  const voice = PAGE_VOICE[page]
  const spectrum = PAGE_SPECTRA[page]
  return (
    <header className="page-header">
      <div>
        <div className="page-header-title-row">
          <h1>{title}</h1>
          <span className="page-header- calibration" aria-hidden="true">
            {spectrum.code ?? `${spectrum.nm} nm`} · {spectrum.stage}
          </span>
        </div>
        <p className="page-verse">
          {voice.verse}
          {voice.source && <cite className="page-verse-source">{voice.source}</cite>}
        </p>
        <p>{children}</p>
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  )
}
```

- **`frontend/src/styles/prism/surface.css` 第 19–62 行替换为**：

```css
.page-header-title-row {
  align-items: baseline;
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.page-header-calibration {
  border: 1px solid color-mix(in srgb, var(--line, var(--primary)) 35%, var(--border));
  border-radius: var(--radius-sm);
  color: var(--text-3);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.04em;
  line-height: 1.4;
  padding: 1px 7px;
}

/* 有题记的页头：h1 保持清晰的页面主标题地位，不再缩成 13px 小字 */
.page-header:has(.page-verse) h1 {
  align-items: center;
  color: var(--text);
  display: inline-flex;
  font-family: var(--font-serif);
  font-size: clamp(22px, 2.2vw, 28px);
  font-weight: 700;
  gap: 10px;
  letter-spacing: 0.02em;
  line-height: 1.25;
}

.page-header:has(.page-verse) h1::before {
  background: var(--line, var(--primary));
  border-radius: 1px;
  content: '';
  height: 18px;
  opacity: 0.9;
  width: 3px;
}

/* 页头题记：书眉铭文样式，左侧一道细线，内敛耐读 */
.page-header .page-verse,
.evidence-verse {
  border-left: 2px solid color-mix(in srgb, var(--line, var(--primary)) 55%, var(--border-strong));
  color: var(--text-2);
  font-family: var(--font-serif);
  font-size: var(--text-base);
  font-weight: 500;
  letter-spacing: 0.04em;
  line-height: 1.6;
  margin: 8px 0 4px;
  padding-left: 10px;
}

.evidence-verse {
  font-size: var(--text-sm);
  margin: 0 0 var(--space-2);
}
```

- **`frontend/src/styles/prism/home-hero.css` 完整替换代码**：

```css
/* 首页题头：紧凑书眉布局，确保 844px 高度视口下首屏完整露出 #query 输入框 */

.home-page .home-hero {
  align-items: start;
  animation: rise-in 700ms var(--ease-out) both;
  background: none;
  border: 0;
  box-shadow: none;
  display: grid;
  gap: var(--space-2);
  grid-template-columns: minmax(0, 1fr);
  min-height: 0;
  padding: 2px 0 0;
}

.home-hero-title {
  margin: 0;
}

.home-hero-verse {
  display: block;
  font-family: var(--font-serif);
  font-size: clamp(20px, 2.2vw, 28px);
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 1.3;
}

.home-page .home-hero-sub {
  color: var(--text-2);
  font-family: var(--font-serif);
  font-size: var(--text-sm);
  letter-spacing: 0.02em;
  margin: 4px 0 0;
}

.home-hero .home-draft {
  grid-column: 1 / -1;
}
```

---

### 4.4 Canvas 全局背景与欢迎页光谱的“分光仪刻度化”升级
- **改造目标**：在 `frontend/src/lib/spectrumRender.ts` 的 `drawSpectralLines` 中，于地平线光谱带下方绘制微弱的**纳米波长标尺刻度线（每 20nm 一道短刻度，每 100nm 一道主刻度）**，并在当前页面激活谱线（`f.lines`）顶端绘制一枚精密十字准星/刻度游标，使背景从“模糊彩虹光晕”升级为“精密光学干涉仪”。
- **`frontend/src/lib/spectrumRender.ts` 第 78–118 行增强代码**：

```ts
  // 分光仪波长标尺刻度（380nm - 780nm，每 20nm 一道微刻度，每 100nm 一道主刻度）
  ctx.globalCompositeOperation = 'source-over'
  ctx.strokeStyle = dark ? 'rgba(243, 241, 235, 0.14)' : 'rgba(22, 21, 26, 0.12)'
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let nm = 400; nm <= 760; nm += 20) {
    const tx = Math.round(xOf(nm)) + 0.5
    const major = nm % 100 === 0
    ctx.moveTo(tx, bandY + 4)
    ctx.lineTo(tx, bandY + (major ? 10 : 7))
  }
  ctx.stroke()

  // 夫琅禾费吸收线：在光谱带上刻出锐利暗缝
  ctx.globalCompositeOperation = 'destination-out'
  for (const line of f.absorption) {
    const x = xOf(line.nm)
    ctx.fillStyle = `rgba(0, 0, 0, ${(0.88 * line.strength).toFixed(3)})`
    ctx.fillRect(x - 1.5, bandY - 14, 3, 28)
  }

  // 发射谱线：从光谱带向上升起，准直度更高（减小无意义的摆动幅度）
  ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over'
  f.lines.forEach((line, index) => {
    if (line.strength < 0.01) return
    const x0 = xOf(line.nm)
    const rgb = tone(wavelengthToRgb(line.nm), dark)
    const near = pointer.s * gaussian(x0, pointer.x, 90) * gaussian(pointer.y, bandY, H * 0.3)
    const alpha = Math.min(1, line.strength * (dark ? 0.58 : 0.48) + near * 0.35)
    const rise = Math.min(bandY, H * (0.028 + 0.025 * line.strength) * (1 + near * 0.8))
    const top = bandY - rise
    const grad = ctx.createLinearGradient(0, top, 0, bandY)
    grad.addColorStop(0, rgbCss(rgb, 0))
    grad.addColorStop(1, rgbCss(rgb, alpha))
    ctx.strokeStyle = grad
    ctx.lineWidth = 1.25
    ctx.beginPath()
    for (let y = bandY; y >= top; y -= STEP) {
      const reach = (bandY - y) / Math.max(1, rise)
      const sway = 1.5 * reach * reach * Math.sin(y * 0.02 + time * 0.0004 + index * 1.3)
      if (y === bandY) ctx.moveTo(x0, y)
      else ctx.lineTo(x0 + sway, y)
    }
    ctx.stroke()

    // 谱线与光谱带的交点：光学游标与微光核
    const glow = ctx.createRadialGradient(x0, bandY, 0, x0, bandY, 9)
    glow.addColorStop(0, rgbCss(rgb, Math.min(1, alpha * 1.6)))
    glow.addColorStop(1, rgbCss(rgb, 0))
    ctx.fillStyle = glow
    ctx.fillRect(x0 - 9, bandY - 9, 18, 18)
  })
  ctx.globalCompositeOperation = 'source-over'
```

---

### 4.5 SVG 研究谱组件升级：`frontend/src/components/SpectrumStrip.tsx` 与 `prism/spectrum.css`
- **改造目标**：
  1. 在 `SpectrumStrip.tsx` 的 SVG 中增加顶部与底部的**物理波长标尺刻度（400 nm – 700 nm，每 50 nm 主刻度带数值，每 10 nm 副刻度）**，由于外层 SVG 默认 `aria-hidden="true"` 或通过 `<g aria-hidden="true">` 包裹刻度文字，完全不影响无障碍读屏测试；
  2. 强化 `state === 'dark'`（存疑/无实据暗线）的几何造型：除了刻断连续光谱带的墨色吸收狭缝外，在狭缝上下方绘制 `1px` 虚线定位标（Fraunhofer Bracket），使色觉障碍用户无需依赖颜色即可一眼区分 `lit`（贯穿全高的亮线发射峰）、`dark`（截断光谱带的吸收暗缝）和 `pending`（细虚线待检脉冲）。
  3. **修复 `prism/spectrum.css:487` 的 `.home-actionbar` 定位回归**：移除 `prism/spectrum.css` 末尾的 `.home-actionbar { position: sticky; ... }`，恢复 `pages/workbench-home.css` 的静态流式占位，确保 `controlled-layout.spec.ts` 通过。

- **`frontend/src/components/SpectrumStrip.tsx` 完整替换代码**：

```tsx
import { useId, type CSSProperties } from 'react'
import { rgbCss, wavelengthToRgb, type RGB } from '../lib/spectralLines'
import {
  lineGlow,
  STRIP_FROM,
  STRIP_TO,
  stripX,
  thoughtNm,
  type StripLine,
} from '../lib/thoughtLines'

const G = { width: 1000, height: 120, bandY: 52, bandH: 16, litW: 3.2, darkW: 6 } as const

/** 波长标尺刻度：400..700 nm，每 10 nm 一格，每 50 nm 标数字 */
const TICKS = Array.from({ length: 31 }, (_, i) => {
  const nm = STRIP_FROM + i * 10
  const x = ((nm - STRIP_FROM) / (STRIP_TO - STRIP_FROM)) * G.width
  return { nm, x, major: nm % 50 === 0 }
})

/** 浅色底上把谱线颜色压暗一些，保证对比度。 */
const toned = ([r, g, b]: RGB): RGB => [
  Math.round(r * 0.75),
  Math.round(g * 0.68),
  Math.round(b * 0.8),
]

/**
 * 核验谱系：每个子问题对应光谱上的一道特征线。
 * - lit（已核实）：贯穿光谱带的发射亮线；
 * - dark（存疑/无实据）：截断连续光谱带的夫琅禾费吸收暗缝；
 * - pending（待检）：呼吸脉动的准直虚线。
 */
export default function SpectrumStrip({
  lines,
  live = false,
  active = null,
  label,
  className = '',
}: {
  lines: readonly StripLine[]
  /** 运行中：待检的线缓慢明灭 */
  live?: boolean
  /** 当前悬停或聚焦的那一条 */
  active?: number | null
  /** 无障碍说明；不给时整幅图对读屏隐藏（由外层文字说明） */
  label?: string
  className?: string
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const stops = Array.from({ length: 11 }, (_, i) => {
    const t = i / 10
    return { offset: t, color: rgbCss(wavelengthToRgb(STRIP_FROM + t * (STRIP_TO - STRIP_FROM))) }
  })

  return (
    <svg
      className={`spectrum-strip${live ? ' is-live' : ''}${className ? ` ${className}` : ''}`}
      viewBox={`0 0 ${G.width} ${G.height}`}
      preserveAspectRatio="none"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <defs>
        <linearGradient id={`${uid}-band`} x1="0" x2="1" y1="0" y2="0">
          {stops.map((stop) => (
            <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
          ))}
        </linearGradient>
        <linearGradient id={`${uid}-fade`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="1" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <mask
          id={`${uid}-mask`}
          maskUnits="userSpaceOnUse"
          x="0"
          y="0"
          width={G.width}
          height={G.height}
        >
          <rect x="0" y="0" width={G.width} height={G.height} fill={`url(#${uid}-fade)`} />
        </mask>
        <filter id={`${uid}-glow`} x="-200%" y="-10%" width="500%" height="120%">
          <feGaussianBlur stdDeviation="5" />
        </filter>
      </defs>

      {/* 物理波长标尺刻度（对读屏隐藏） */}
      <g className="strip-ruler" aria-hidden="true">
        {TICKS.map((tick) => (
          <line
            key={tick.nm}
            className={tick.major ? 'strip-tick is-major' : 'strip-tick'}
            x1={tick.x}
            x2={tick.x}
            y1={G.bandY + G.bandH + 2}
            y2={G.bandY + G.bandH + (tick.major ? 9 : 5)}
          />
        ))}
      </g>

      <rect
        className="strip-band"
        x={0}
        y={G.bandY}
        width={G.width}
        height={G.bandH}
        fill={`url(#${uid}-band)`}
      />

      <g mask={`url(#${uid}-mask)`}>
        {lines.map((line, index) => {
          if (line.state !== 'lit') return null
          const nm = thoughtNm(index, lines.length)
          const x = stripX(index, lines.length) * G.width
          const rgb = wavelengthToRgb(nm)
          const style = {
            '--c': rgbCss(rgb),
            '--c-light': rgbCss(toned(rgb)),
            '--glow': lineGlow(line.verified),
          } as CSSProperties
          return (
            <g
              key={`lit-${index}`}
              className={`strip-line is-lit${active === index ? ' is-active' : ''}`}
              style={style}
            >
              <rect
                className="strip-halo"
                x={x - 10}
                y={4}
                width={20}
                height={G.height - 8}
                filter={`url(#${uid}-glow)`}
              />
              <rect
                className="strip-core"
                x={x - G.litW / 2}
                y={4}
                width={G.litW}
                height={G.height - 8}
              />
            </g>
          )
        })}
      </g>

      {lines.map((line, index) => {
        if (line.state === 'lit') return null
        const x = stripX(index, lines.length) * G.width
        const cls = `strip-line is-${line.state}${active === index ? ' is-active' : ''}`
        if (line.state === 'dark') {
          // 夫琅禾费吸收暗线：截断连续光谱带的深色狭缝 + 上下定位短刻线
          return (
            <g key={`dark-${index}`} className={cls}>
              <rect
                className="strip-notch"
                x={x - G.darkW / 2}
                y={G.bandY - 6}
                width={G.darkW}
                height={G.bandH + 12}
              />
              <line
                className="strip-notch-guide"
                x1={x}
                x2={x}
                y1={16}
                y2={G.bandY - 8}
              />
            </g>
          )
        }
        return (
          <line key={`pending-${index}`} className={cls} x1={x} x2={x} y1={22} y2={G.height - 22} />
        )
      })}
    </svg>
  )
}
```

- **`frontend/src/styles/prism/spectrum.css` 补充与修正规则**：
  1. 在 `.strip-line.is-dark` 处（第 37–41 行）补充 `.strip-tick` 与 `.strip-notch` 样式：
     ```css
     .strip-tick {
       stroke: var(--spectrum-ruler-tick, rgba(22, 21, 26, 0.16));
       stroke-width: 1;
       vector-effect: non-scaling-stroke;
     }

     .strip-tick.is-major {
       stroke: var(--spectrum-ruler, rgba(22, 21, 26, 0.28));
     }

     .strip-line.is-dark,
     .strip-line.is-dark .strip-notch {
       fill: var(--strip-ink);
       opacity: 0.88;
     }

     .strip-line.is-dark .strip-notch-guide {
       opacity: 0.45;
       stroke: var(--text-3);
       stroke-dasharray: 2 2;
       stroke-width: 1;
       vector-effect: non-scaling-stroke;
     }
     ```
  2. **删除** `frontend/src/styles/prism/spectrum.css` 第 486–491 行的 `.home-actionbar` 块（因其将 `.home-actionbar` 改为 `position: sticky`，破坏了 `controlled-layout.spec.ts:56` 对 `position: static` 的严格几何测试）。

---

## 五、测试兼容与受控布局不变量（Vitest + Playwright 零破坏保障）

在执行上述文案与主题渲染改造时，以下测试断言与几何不变量必须严格遵守：

### 5.1 需要同步更新字面量的单元测试（仅 1 处）
1. **`frontend/src/components/OnboardingTour.test.tsx:14`**：
   - 原代码：`expect(screen.getByRole('dialog', { name: '放入一个问题' })).toBeInTheDocument()`
   - 更新为：`expect(screen.getByRole('dialog', { name: '确立命题与任务契约' })).toBeInTheDocument()`

### 5.2 必须保持不变的测试契约（切勿误改）
1. **`frontend/src/lib/spectralLines.test.ts`**：
   - 断言 `PAGE_SPECTRA` 的所有 `stage` 互不相同（`立问 / 诘问 / 核验 / 对勘 / 归档 / 备考 / 法度 / 席位 / 定标` 共 9 个互异值，满足）；
   - 断言所有 `nm` 在 `[400, 700]` 之间，且 `['home', 'qa', 'history', 'library', 'workflows', 'agents', 'tools']` 的 `nm` 严格单调递增（保持 `425, 462, 560, 585, 612, 640, 668` 不变，满足）。
2. **`frontend/src/components/WelcomePage.test.tsx`**：
   - 断言 `screen.getByRole('button', { name: /进入/ })`、`'切换到浅色主题'`、`data-testid="welcome"` 以及 `.is-leaving` / `.is-gathering` 类名（方案保留 `.intro-enter-cn` 为 `进入`，完全兼容）。
3. **`frontend/src/pages/NewResearchPage.test.tsx`**：
   - 断言 `getByLabelText(/研究问题/)`、`getByRole('button', { name: '开始研究' })`、`getByRole('button', { name: /高级设置/ })`、`getByRole('switch', { name: '本次研究启用严格双源门禁' })`（方案未改动这些表单控件 label，完全兼容）。
4. **`frontend/tests/browser/controlled-workbench.spec.ts`**：
   - 断言在 `1504×844` 与 `390×844` 视口下，`#query` 的 `y + height <= 844`（方案将 `.home-hero-verse` 字号从 `clamp(26px, 3.2vw, 40px)` 收紧为 `clamp(20px, 2.2vw, 28px)` 且减小间距，首屏余量更充裕）；
   - 断言 `.task-scroll-hint` 文本为 `'左右滑动查看更多任务 ↔'`（方案不改动 `TaskTemplatePicker.tsx`）。
5. **`frontend/tests/browser/controlled-layout.spec.ts`**：
   - 断言 `.home-actionbar` 的 `getComputedStyle(footer).position === 'static'`（删除 `prism/spectrum.css:487` 的 `position: sticky` 后即可确保 100% 通过）。
6. **`frontend/tests/browser/integration-main.spec.ts`**：
   - 断言 `.intro-enter`、`'访问密钥'`、`'验证并进入'`、`'当前身份没有此操作权限'` 以及 `.qa-avatar .brand-ring` 可见（方案完全保留这些选择器与可访问名称）。

---

## 六、分阶段执行步骤与交接 Prompt（供下游 Coding Agent 直接执行）

您可以将以下提示词直接交给后续执行的 Coding Agent：

```markdown
请严格按照 `docs/FRONTEND_COPYWRITING_AND_THEME_IMPLEMENTATION_PLAN.md` 中的设计方案，对 `frontend/` 进行前端文案重构与主题渲染升级。

执行步骤如下：
1. **更新谱线与题记核心配置**：
   - 修改 `frontend/src/lib/spectralLines.ts`（增加 `code` 字段，更新 `PAGE_SPECTRA` 的 `stage` 与 `note`，保持 `nm` 数值不变）；
   - 修改 `frontend/src/lib/pageVoice.ts`（更新 9 个页面的认识论题记）。
2. **更新页面与组件文案及图标**：
   - 按文档第三节的对照表，依次修改 `WelcomePage.tsx`、`App.tsx`、`PageHeader.tsx`、`NewResearchPage.tsx`、`HistoryPage.tsx`、`ResearchSpectrum.tsx`、`OnboardingTour.tsx`、`QaPage.tsx`、`EvidencePanel.tsx`、`RunPage.tsx`、`WorkflowBuilderPage.tsx`、`AgentSquarePage.tsx`、`lib/workbench.ts`；
   - 同步更新 `frontend/src/components/OnboardingTour.test.tsx` 第 14 行的对话框标题断言为 `'确立命题与任务契约'`。
3. **升级主题颜色令牌与光学仪器渲染**：
   - 按文档第四节修改 `frontend/src/styles/tokens.css` 与 `tokens-dark.css` 的 `--spectrum`、`--iris-stops` 与标尺令牌；
   - 修改 `frontend/src/styles/prism/shell.css` 与 `topbar.css`，收敛常驻无限旋转的霓虹光环（保留 `.brand-ring` 可见性）；
   - 修改 `frontend/src/styles/prism/surface.css` 与 `home-hero.css`，恢复 `h1` 主标题视觉权重并将 `.page-verse` 设为书眉铭文样式；
   - 修改 `frontend/src/lib/spectrumRender.ts`、`frontend/src/components/SpectrumStrip.tsx` 与 `frontend/src/styles/prism/spectrum.css`，加入分光仪纳米波长刻度线与夫琅禾费吸收暗线几何切口，并移除 `prism/spectrum.css` 末尾的 `.home-actionbar { position: sticky }`。
4. **执行验证**：
   - 在 `frontend/` 下运行 `npm test` 与 `npm run build`，确保所有 Vitest 单元测试与 TypeScript 编译 100% 通过。
```
