# Gemini 大版本改动 · 审查修复总执行计划

> 建立：2026-12-06 ｜ 状态：**修复进行中（D-01～D-14 与 C1 文案表已全部由用户拍板，第一波并行执行中）**
> 适用对象：接力执行修复的 agent 与人工复核者
> 本文件是本轮修复的**唯一进度入口**；`docs/IMPROVEMENT_PLAN.md` 中只保留一节摘要与链接（见 §9）。

---

## 0. 怎么用这份计划（接力 agent 必读）

1. **先看 §2 铁律、§3 待决策项。** 卡片上标了 `需决策 D-xx` 的，没有决策结果之前不要动手。
2. **按 §4 批次总表取任务。** 只取状态为「未开始」、前置批次已完成、决策已落定的批次。同一时间同一批次只能由一个 agent 执行。
3. **每个批次严格按 §6 的标准流程执行**：快照 → 改 → 验证 → 范围核对 → 更新状态与进度记录。
4. 每张批次卡（§5）只写**目标、范围、判据、验证**；问题的证据、根因、修复步骤和代码草图都在源报告里，按卡片上的 ID 去对应报告的 §4 查看：

| 报告 | 方向 | ID 前缀 | 状态 |
|---|---|---|---|
| [01-backend-orchestration.md](01-backend-orchestration.md) | 后端编排、终态判定、调度器、Key 池、配置同步 | `BE-ORCH-` | 已完成 |
| [02-backend-reader-qa.md](02-backend-reader-qa.md) | 页译、版面解析、精读问答、资料库 | `BE-READ-` | 已完成 |
| [03-backend-prompts-verification.md](03-backend-prompts-verification.md) | 提示词架构、核验链、写作—核验—修订三方、意图识别 | `BE-PROMPT-` | 已完成 |
| [04-api-contract-security.md](04-api-contract-security.md) | 前后端契约、权限边界、迁移、流式解析 | `API-` | 已完成 |
| [05-frontend-architecture-interaction.md](05-frontend-architecture-interaction.md) | 前端状态与数据流、交互流程、测试质量 | `FE-ARCH-` / `FE-UX-` | 已完成 |
| [06-frontend-pdf-reader.md](06-frontend-pdf-reader.md) | 前端 PDF 精读全链路、新旧阅读器对照 | `FE-READ-` | 已完成 |
| [07-frontend-visual-design.md](07-frontend-visual-design.md) | 视觉主题、CSS 架构、对比度、文案 | `FE-VIS-` / `FE-COPY-` / `FE-A11Y-` | 已完成 |

5. 改动范围用 [`scope_check.py`](scope_check.py) 机械核对（见 §7）。**不在批次卡范围清单里的文件，不要改。**确实需要改时，先在 §8 进度记录里写明原因，再改。

---

## 1. 总览

### 1.1 问题数量

| 报告 | P0 | P1 | P2 | P3 | 合计 |
|---|---|---|---|---|---|
| 01 后端编排 | 0 | 5 | 6 | 4 | 15 |
| 02 后端精读与问答 | 1 | 4 | 7 | 1 | 13 |
| 03 提示词与核验 | 1 | 4 | 8 | 5 | 18 |
| 04 契约与安全 | 0 | 1 | 3 | 6 | 10 |
| 05 前端架构与交互 | 1 | 2 | 8 | 8 | 19 |
| 06 前端 PDF 精读 | 0 | 5 | 13 | 6 | 24 |
| 07 视觉与文案 | 2 | 3 | 7 | 5 | 17 |
| **合计** | **5** | **24** | **52** | **35** | **116** |

五个 P0：

| ID | 一句话 |
|---|---|
| BE-PROMPT-REG-02 | `SUPPORT_POLICY_VERSION` 从 8 升到 9 后，所有历史任务的核验记录都被判为过期，交付缓存也一起失效。发布后历史任务一下载就重建交付，HTML/Word/PDF 被扣掉，只剩 md/png/xlsx（3 个回归用例） |
| BE-READ-01 | 页译的数值保真校验被删，模型改了数字、原样回显英文、把译文对错段落，结果都会以 200 返回并写进缓存。这触及「无依据数值」硬门 |
| FE-ARCH-01 | 角色矩阵一次保存 2 项以上变更，就会永久停在「正在保存…」，之后什么都存不了，只能刷新页面 |
| FE-COPY-01 | 各页古典骈句题句被整体换成白话长句，并和导语重复，违背 09-30 定下的文案体例 |
| FE-VIS-01 | 布局壳改成 52px 通栏顶栏，并撤掉了星轨画布，与用户既往的布局决策冲突，需用户裁决 |

### 1.2 修复前基线（2026-12-06 实测，作为对比起点）

| 项 | 结果 | 说明 |
|---|---|---|
| 后端 `python -m pytest -q -m "not pg"` | **10 failed / 4837 passed / 2 skipped** | 9 个失败在 HEAD 的干净 worktree 上通过，而且测试文件本身没改，确认是这次改动引入的回归；另 1 个是 Gemini 新增的测试与它自己的改名对不上（API-04）。根因归属：`test_reliability` ×2 → A1；`test_statistic_revalidation` ×3 → A6；`test_scientific_support_calibration` ×2 → A15；`test_math_delivery` ×1 → B20；`test_pipeline_design` ×1 → C7；`test_catalog_api` ×1 → B7 |
| 后端 `python -m mypy deep_research` | 通过（299 个文件） | |
| 后端 `python -m ruff check .` | 33 个错误 | **全部**在 `docs/validation/`、`docs/archive/` 下的旧探针脚本，与本次改动无关，不需要修 |
| 前端 `npx tsc --noEmit` / `npm run lint` | 0 错误 | |
| 前端 `npx vitest run` | 97 个文件 / 788 条全部通过 | 多份报告指出新交互只测了「存在」、没测行为（见 05 §6、06 §6） |
| 前端 `npm run build` + `check:bundle` | 通过 | initial JS 396,667 B（gzip 126,103 B）；initial CSS gzip 16,128 B；**总 CSS gzip 69,762 B**（Gemini 自定目标 ≤55 KiB、旧基线 61.8 KiB，实际上升，见 FE-VIS-04） |
| Playwright `controlled-reader-focus.spec.ts` | 5 passed | 旧的 586 行 `controlled-reader-translation.spec.ts` 已被删除，覆盖缺口见 06 §6 |
| 工作区快照树 | `70ca1582c1c69af8eff6534f81ca382ff1679058` | 修复开始前整个工作区（含未跟踪文件，不含 `docs/review/`）的 git tree 哈希，用于 `scope_check.py since-baseline` |

### 1.3 Gemini 自述与实际不符（汇总）

各报告 §7/§8 有完整清单，这里只列最影响判断的几条：

- **「联合验收通过」不成立。**全量回归有 10 个失败，其中 9 个是回归。
- **「多 Key 池单 Key 熔断/冷却控制」前后端都不存在**（BE-ORCH-10、05 §7）。「50 字微样本试跑探针」只是复用原有的 `testModel`。「实时翻译低思考锁 · 已自动启用」是写死的绿色状态卡（FE-UX-19 / FE-COPY-02）。
- **「cropbox 原点修正」和「资料库当前问题词项优先」在真实调用路径上基本不起作用**（BE-READ-04 / BE-READ-11）。
- **「防止瞬时失败固化」只做了一半**（BE-ORCH-06）。
- **「保留历史 checkpoint 与快照兼容」不成立**：策略版本递增让全部历史核验记录失效（BE-PROMPT-REG-02）。**「补齐思考预算」实际是下调**：修订、重规划被降到 `low`（BE-PROMPT-03）。**「F1..Fn 短令牌替代 64 位哈希」没有真正替代**（BE-PROMPT-07）。
- **未写进计划的行为变更**：对比类澄清正则放宽，正常问题被追问或 422 打回（BE-PROMPT-01）；段内括注译名让多个方法名互为别名，数值写到别的方法名下也能通过复核（BE-PROMPT-02）。
- **「120ms 防抖」「page.cleanup()」没有实现**（FE-READ-13）。
- **「清退 35 类私造按钮」实际变成 39 类；「三档主题全部满足 AA」不成立**（焦点环和输入框边框不达标）。
- **未声明就删掉的能力**：「翻译全文」批处理、选句提问、凭据清除时清空私有译文、页译数值保真、586 行浏览器回归（06 §5、02 §6）。

---

## 2. 执行铁律（所有批次通用）

1. **五类硬安全门不能放宽**：引用越界、无依据数值、来源版本冲突、文件损坏、权限边界。硬门的含义是「这部分内容不进交付物」，不是「整份不交付」。
2. **其余核验和交付门往「放宽、标注后交付」方向设计。**检出问题按这个顺序处理：检查规则误判 → 提示词矛盾 → 取证缺口 → 自动修订 → 最后才撤回，而且只撤确实没有依据的内容。**不能只标「待复核」就搁置，也不能因为局部问题扣住整份交付。**
3. **禁止用单任务累计 token 额度或固定模型请求总次数来强制停止任务。**限流一律做软限流。
4. **禁止用原始证据摘录替代正文写作来掩盖核验失败。**残缺的整页译文仍然返回 `502`、拒绝渲染。
5. `frontend/src/api/schema.d.ts` **只能通过 `npm run api:generate` 生成**，不许手改。改了后端 DTO 的批次，必须同时提交生成结果。
6. **不读、不提交 `.env`。**`build/`、`artifacts/`、`frontend/dist/`、`node_modules/` 是构建产物，不在里面改源码。
7. **git 只按路径暂存。**禁止 `git add .`、`git add -A`、`git add docs/`；`docs/validation/` 和 `apevon-*` 不入库。**用户没有明确要求，不提交、不推送、不部署。**
8. 前端：**禁止 emoji，图标只用 `AppIcon`（lucide）。**风格是学术出版物级的高级感，简约有美感；动效要有含义，并尊重 `prefers-reduced-motion`。文案每页一句古典骈句题句加白话小字；按钮、错误、删除确认、核验状态保持直白。新增或修改页面题句时，**先给样稿，经用户确认后再写进代码。**
9. 每个修复都要带**能复现原问题的测试**。改测试断言来「修」失败用例的，必须在进度记录里写明理由，并且对应的决策项已经由用户确认。
10. 进度、总结、提问一律用中文。
11. **禁止用 `git checkout -- <文件>`、`git restore`、`git stash`、`git reset --hard` 撤销改动。**Gemini 的改动全部未提交，这些命令会把文件打回 HEAD，连 Gemini 的改动一起抹掉（审查期间已经发生过一次，靠基线快照恢复）。要撤销某个批次的改动，用 `scope_check.py restore <批次号> <文件...>`；要回到修复前的状态，用 `scope_check.py restore baseline <文件...>`。

---

## 3. 待用户决策项

批次卡上标了 `需决策 D-xx` 的，必须先拿到结论。结论记录在本表的「结论」列，写明日期和原话摘要。

| 编号 | 问题 | 选项（★ 为审查建议） | 关联 | 阻塞批次 | 结论 |
|---|---|---|---|---|---|
| D-01 | 修复开始前，是否把 Gemini 当前的工作区先提交到一个独立分支作为基线？ | ★ A：提交到 `review/gemini-baseline` 分支，此后每批的改动用 `git diff` 就能看清；B：保持不提交，只用 `scope_check.py` 的快照核对范围（已能工作，但后续回退困难） | API-01 | 无（不影响开工，只影响回退便利性） | 2026-12-06 用户确认：「B + pin：不新建分支、不执行 git commit，仅运行 scope_check.py pin 固定基线树并用快照核对」（注：仓库此前已在 `review/gemini-baseline` 快照提交 `11c2bf48` 上，本次不再新建分支或新增 commit，已 pin `refs/review/gemini-baseline` → `f941030a`） |
| D-02 | `reader_translation` 角色的显示名用「论文对照翻译」（Gemini 新名）还是「划词语境解释」（原名）？ | ★ 按该角色现在的真实职能选名（04 API-04 有分析），选定后同步测试 | API-04 | B7 | 2026-12-06 用户确认按 ★ 执行：保留「论文对照翻译」并同步 `tests/test_catalog_api.py` |
| D-03 | 首页（文献综述/课题调研）的「高光谱领域档案」提示被 Gemini 删除，测试也被改成断言「不出现」。是否恢复？ | ★ A：恢复（与 11-21「高光谱改为领域档案」的产品结构一致）；B：维持删除 | FE-UX-09 | B14 | 2026-12-06 用户确认按 ★ 选 A：恢复提示与正向测试断言 |
| D-04 | 「翻译全文」整篇批处理（暂停/继续/停止、跳过扫描页、429 退避）是否恢复？ | ★ A：恢复（工作量 L，见 FE-READ-05 方案）；B：不恢复，但在界面上明确只能逐页翻译 | FE-READ-05 | A8 中的 FE-READ-05 子项 | 2026-12-06 用户确认选 A：恢复精读「翻译全文」批处理 |
| D-05 | Key 池「单 Key 熔断/冷却控制」：要不要真的实现按 Key 的状态查看与手动停用？ | ★ A：实现最小版（后端按 Key 状态 API + 设置页只读状态和停用开关，见 BE-ORCH-10）；B：不实现，删除相关宣称和写死的状态文案 | BE-ORCH-10、FE-UX-19、FE-COPY-02 | B3 | 2026-12-06 用户确认选 A：实现最小版按 Key 状态查看与手动停用开关 |
| D-06 | 外壳布局：恢复左侧边栏、保留 52px 顶栏，还是回到 11-18 的「方向 A」（悬浮胶囊 + 星轨画布）？ | A：恢复左侧边栏（工作量 L）；B：保留顶栏并书面确认，同时修溢出（S）；C：方向 A。审查方不替用户做选择，三种的影响见 FE-VIS-01 | FE-VIS-01、FE-VIS-03、FE-A11Y-03、FE-VIS-06 | C4 | 2026-12-06 用户明确拍板选 B：「保留当前 52px 通栏顶栏并书面确认，同时修复 961–1000px 导航重叠与 24px 触控目标」（并清理孤儿 `CelestialCanvas`） |
| D-07 | 07 报告给出的另外 4 个页面（未定稿）的骈句题句样稿是否采用？ | 用户逐句确认或改写 | FE-COPY-01 | A11 中「新样稿」子项（已定的 4 句不受阻塞） | 2026-12-06 用户授权符合主题设计并确认采用对照表 4 句样稿（run「一句一出处，存疑且留白。」/ reader「灯下对原文，字字可相照。」/ agents「各司其事，彼此相校。」/ tools「先定尺度，再论其余。」）及证据面板、空状态题句；同时确认 C1 文案替换表且主题按钮改为「亮色 / 暖色 / 暗色」 |
| D-08 | 运行指纹在无数据时显示的伪条码、欢迎页星盘上的演示计数「引文对勘 17/34」，算不算无含义装饰？ | ★ 算：无数据时显示空态或真实数据 | FE-VIS-09 | C3 中 FE-VIS-09 子项 | 2026-12-06 用户确认按 ★ 执行：无数据时显示空态或真实数据，去掉伪条码与演示计数 |
| D-09 | Reflector 摘要分组标题新增的「来自 N 篇来源」是否接受？ | ★ 接受，只改测试断言；不接受就回退 `reflector.py` 的三处新增 | BE-ORCH-REG-02 | C7 | 2026-12-06 用户确认按 ★ 执行：接受并同步 `tests/test_pipeline_design.py` |
| D-10 | 总 CSS gzip 预算：坚持 ≤55 KiB（要删功能才能做到），还是改成「≤66 KiB 且不再上升」？ | ★ 改为 ≤66 KiB 且不再上升，在 `check-bundle.mjs` 里加上限 | FE-VIS-04 | C5 | 2026-12-06 用户确认按 ★ 执行：总 CSS gzip ≤66 KiB 且不再上升，写入 `check-bundle.mjs`（`C5` 落定 `67,206 B`；后续应用户实站反馈追加 Z0–Z3 立体层级、键帽按钮与多列宽表重塑 `bd17783` 后，门禁上限同步调整为 `68 KiB = 69,632 B`，实测 `69,064 B` 仍低于审查基线 `69,762 B`） |
| D-11 | `docs/FRONTEND_UPGRADE_PLAN.md`（Gemini 写的前端方案）入库，还是移到 `docs/archive/`？ | ★ 移到 `docs/archive/design/` 并在索引里注明「自述，与实际不符处见本次审查」 | API-01 | D3 | 2026-12-06 用户确认按 ★ 执行：移入 `docs/archive/design/` 并注明审查勘误 |
| D-12 | 独立阅读器的「转入深度精读与问答」走方案 A（直接带 PDF 建精读任务）还是方案 B（见 FE-READ-16）？ | 见 06 FE-READ-16 | FE-READ-16 | B16 中 FE-READ-16 子项 | 2026-12-06 用户明确拍板选方案 B（06 FE-READ-16）：「点击后直接带当前上传 PDF 提交新建 paperRead 任务并跳转运行页」 |
| D-13 | LaTeX 导出遇到无法排版或危险的公式时，是静默转义后继续导出（Gemini 现状），还是拒绝导出？ | ★ A：保留降级，但在导出结果和界面上加告警，同时把测试改成断言「降级 + 告警 + 不含可执行原语」；B：遇到 `\input` 这类危险原语仍拒绝导出，测试保持原样 | BE-PROMPT-REG-03 | B20 | 2026-12-06 用户确认选 A：保留安全转义降级继续导出（确保不含可执行原语），补齐导出结果与界面告警，并更新 `test_math_delivery.py` |
| D-14 | 对比类问题的澄清策略：恢复 HEAD 的「宁可多跑一次也不打断用户」，还是保留 Gemini 放宽后的追问？ | ★ 恢复 HEAD 口径，只在确实无法确定对比对象时追问，并且后端不再 422 打回（见 BE-PROMPT-01） | BE-PROMPT-01 | A14 不阻塞（默认按 ★ 执行，用户有异议再调整） | 2026-12-06 用户确认按 ★ 执行：恢复 HEAD 放行口径，不再追问或 422 打回 |

---

## 4. 阶段与批次总表

**状态取值**：`未开始` / `进行中` / `已完成` / `阻塞（原因）` / `部分完成（说明）`。
**并行规则**：同一阶段内，「冲突」列没有交集的批次可以并行；有交集的必须串行（顺序看「前置」列）。热点文件冲突矩阵见 §4.2。

### 4.1 批次总表

| 批次 | 阶段 | 内容 | 包含 ID | 最高级别 | 工作量 | 前置 | 决策 | 状态 | 执行者 |
|---|---|---|---|---|---|---|---|---|---|
| A1 | A 止血 | 后端终态判定回归 | BE-ORCH-01、BE-ORCH-02、BE-ORCH-REG-01 | P1 | L | — | — | 已完成 | w1-orch-a1 |
| A2 | A 止血 | Key 池重放、分摊、402、租约 | BE-ORCH-03、04、09、11、12 | P1 | L | — | — | 已完成 | w1-pool-a2 |
| A3 | A 止血 | 页译数值保真硬门 | BE-READ-01 | **P0** | M | — | — | 已完成 | w1-read-a3 |
| A4 | A 止血 | 页面版面解析（单栏拆碎、表格吞并、旋转页、caption 误判） | BE-READ-02、03、04、09 | P1 | L | — | — | 已完成 | w1-layout-a4 |
| A5 | A 止血 | 页译调度与计费（后端） | BE-READ-06、05（后端部分）、07、08、API-06 | P1 | L | A3 | — | 已完成 | w2-be-read |
| A6 | A 止血 | 策略版本递增导致历史核验记录全部失效、历史交付缺格式 | BE-PROMPT-REG-02 | **P0** | M | — | — | 已完成 | w1-policy-a6 |
| A7 | A 止血 | 精读前端 P1（键盘提问、长段 422、切视图丢译文、窄屏跳视图） | FE-READ-01、04、02、03、11、08、20 | P1 | L | — | — | 已完成 | w1-feread-a7 |
| A8 | A 止血 | 精读前端翻译调度（重试、在途取消、翻译全文、暗色柔光） | FE-READ-10、09、05、12、23、19 + BE-READ-05 前端部分 | P1 | L | A7、A5 | D-04（只阻塞 FE-READ-05） | 已完成 | w2-fe-read |
| A9 | A 止血 | 角色矩阵保存卡死、停用卡复活、假状态卡 | FE-ARCH-01、FE-ARCH-02、FE-UX-19 | **P0** | M | — | D-05（只影响 FE-UX-19 的写法） | 已完成 | w1-matrix-a9 |
| A10 | A 止血 | 资料库「停止导入」 | FE-ARCH-03 | P1 | S | — | — | 已完成 | w1-libhist-a10 |
| A11 | A 止血 | 恢复页面骈句题句 | FE-COPY-01 | **P0** | S | — | D-07（只阻塞 4 句新样稿） | 已完成 | w2-fe-guard |
| A12 | A 止血 | 核验规则贴近硬门：括注译名互设别名、分析句子串匹配 | BE-PROMPT-02、BE-PROMPT-04 | P1 | M | A6 | — | 已完成 | w2-be-align |
| A13 | A 止血 | 模型调度与检索提示词：思考强度被降、强制「局限」检索、方法节数值正则、一致性分窗 | BE-PROMPT-03、08、10、14 | P1 | M | — | — | 已完成 | w1-prompt-a13 |
| A14 | A 止血 | 意图澄清误拦正常科研问题 | BE-PROMPT-01、BE-PROMPT-13 | P1 | M | A13（共用测试文件） | D-14（不阻塞） | 已完成 | w2-be-intent |
| A15 | A 止血 | 缩写白名单与提示词不同源、`RGB` 放行坏例、无契约写作邀请分析句 | BE-PROMPT-06、BE-PROMPT-REG-01、BE-PROMPT-05 | P1 | M | A6、A12 | — | 已完成 | w2-be-align |
| B1 | B 补齐 | 调度器瞬时异常、checkpoint 区分瞬时失败 | BE-ORCH-05、06 | P2 | L | A1 | — | 已完成 | w2-be-orch |
| B2 | B 补齐 | 写作进度指纹、多实例配置同步 | BE-ORCH-07、08 | P2 | M | A1 | — | 已完成 | w3-be-api |
| B3 | B 补齐 | Key 测试连接与按 Key 状态、PATCH 清空备用 Key | BE-ORCH-10、13 | P2 | M | A2 | D-05 | 已完成 | w2-be-pool |
| B4 | B 补齐 | 资料库检索当前问题优先 | BE-READ-11 | P2 | S | — | — | 已完成 | w2-be-misc |
| B5 | B 补齐 | 图表块精读问答依据 | BE-READ-10 | P2 | M | A4 | — | 已完成 | w2-be-read |
| B6 | B 补齐 | 补回被删的页译契约测试 | BE-READ-12 | P2 | S | A5 | — | 已完成 | w2-be-read |
| B7 | B 补齐 | LaTeX 链接二次编码、角色名测试、幂等键兼容 | API-02、API-04、API-09 | P2 | S | A5（`api.py`） | D-02 | 已完成 | w3-be-api |
| B8 | B 补齐 | 历史思维导图 CSP | API-07 | P3 | S | — | — | 已完成 | w2-be-misc |
| B9 | B 补齐 | 研究流 401 重连、错误对象、人话提示、契约手写副本、500 原文 | API-03、05、08、10、BE-READ-13(f)、FE-COPY-05 | P2 | M | A8（`client.ts`） | — | 已完成 | w3-fe-pages |
| B10 | B 补齐 | 任务记录「继续追问」「带入工作台」 | FE-UX-05、06 | P2 | S | — | — | 已完成 | w1-libhist-a10 |
| B11 | B 补齐 | 运行页遥测抽屉、TOC 跳转、右栏编号、刻度计数 | FE-UX-08、FE-ARCH-10、12、FE-UX-16 | P2 | M | B9（`RunPage.tsx`） | — | 已完成 | w3-fe-pages |
| B12 | B 补齐 | 前端杂项（欢迎扉页遮挡、证据面板断点、Toast、预检闪烁、问答抽屉、导出标签） | FE-UX-04、FE-ARCH-13、17、FE-UX-14、15、FE-UX-11 | P2 | M | B9（`App.tsx`） | — | 已完成 | w3-fe-pages |
| B13 | B 补齐 | 未保存变更保护、Ctrl+S 重复提交 | FE-ARCH-07、18 | P2 | M | A9 | — | 已完成 | w2-fe-guard |
| B14 | B 补齐 | 首页高光谱领域档案提示 | FE-UX-09 | P2 | S | B12 | D-03 | 已完成 | w3-fe-pages |
| B15 | B 补齐 | PDF 渲染性能（拖拽重渲染、整页光栅化、查词卡错位） | FE-READ-13、14、24 | P2 | M | — | — | 已完成 | w2-fe-read |
| B16 | B 补齐 | 精读体验补齐（选句引用、无障碍、宽幅问答、转精读、窄屏翻页） | FE-READ-06、15、07、21、22、16、17 | P2 | L | A7、A8、B15 | D-12（只阻塞 FE-READ-16） | 已完成 | w3-fe-read2 |
| B17 | B 补齐 | 精读浏览器回归补齐 + 旋转页端到端 | 06 §6 的 10 个用例、FE-READ-18 | P2 | M | A4、A7（各用例在对应修复完成后启用） | — | 已完成 | w3-fe-read2 |
| B18 | B 补齐 | 问答写作者纳入同源契约、清理残留异源文案（含 `BE-READ-13(d)`） | BE-PROMPT-09、BE-PROMPT-11、BE-READ-13(d) | P2 | M | A15 | — | 已完成 | w3-be-qa |
| B19 | B 补齐 | F1..Fn 短令牌真正替代哈希、增量核验缓存键 | BE-PROMPT-07、BE-PROMPT-12 | P2 | M | B18 | — | 已完成 | w3-be-qa |
| B20 | B 补齐 | LaTeX 公式降级策略 | BE-PROMPT-REG-03 | P2 | S | B7（`latex.py`） | **D-13** | 已完成 | w3-be-api |
| C1 | C 打磨 | 文案：术语堆砌、字符图标、栏目名不一致 | FE-COPY-02（`ReaderTranslationPane` 部分除外）、FE-COPY-03、FE-COPY-04 | P1 | M | A9、A10、A11、B10–B14 | — | 已完成 | w4-fe-copytheme |
| C2 | C 打磨 | 可访问性：焦点环、输入框边框、skip-link 灰斑 | FE-A11Y-01、02、FE-VIS-08 | P2 | S | — | — | 已完成 | w1-a11y-c2 |
| C3 | C 打磨 | 暖羊皮主题贯通、按钮体系统一、无含义装饰 | FE-VIS-02、FE-VIS-05、FE-COPY-02（`ReaderTranslationPane` 部分）、FE-VIS-09 | P1 | M | C1、C2、B16 | D-08（只阻塞 FE-VIS-09） | 已完成 | w4-fe-copytheme |
| C4 | C 打磨 | 外壳布局 | FE-VIS-01 或 FE-VIS-03 + FE-A11Y-03；FE-VIS-06 | **P0** | L / S | C3 | **D-06** | 已完成 | w4-fe-cssbulk |
| C5 | C 打磨 | 令牌治理与 CSS 体积 | FE-VIS-07、FE-VIS-04 | P2 | M | C1–C4 全部完成 | D-10 | 已完成 | w4-fe-cssbulk |
| C6 | C 打磨 | 精读后端杂项 | BE-READ-13（子项 f 已并入 B9，子项 d 移交 B18） | P3 | M | A5 | — | 已完成 | w3-be-c6 |
| C7 | C 打磨 | Reflector 摘要格式测试 | BE-ORCH-REG-02 | P3 | S | A13（同改 `reflector.py`） | D-09 | 已完成 | w2-be-intent |
| D1 | D 收尾 | 全量回归、浏览器回归、体积复测 | — | — | M | A–C 全部 | — | 已完成 | w4-be-d1 / w4-fe-cssbulk / coordinator |
| D2 | D 收尾 | 文档同步 | — | — | S | D1 | — | 已完成 | w4-docs-d2 / coordinator |
| D3 | D 收尾 | 入库完整性（未跟踪文件和删除文件按路径暂存） | API-01 | P1 | S | D1、D2 | D-01、D-11，**用户明确要求提交** | 已完成 | coordinator |
| D4 | D 收尾 | 部署 | — | — | — | D3 | **用户决定** | 已完成 | coordinator |

### 4.2 热点文件冲突矩阵

同一行的批次不能同时进行。表中顺序就是建议的串行顺序。

| 文件 | 涉及批次（按顺序） |
|---|---|
| `deep_research/orchestrator.py` | A1 → B1 → B2（各改不同函数，仍需串行合并） |
| `deep_research/workbench/support.py` | A6 → B18 → B19 |
| `deep_research/workbench/support_alignment.py` | A6（测试与策略口径）→ A12 → A15 |
| `deep_research/prompting.py`、`deep_research/workbench/writers.py` | A15 → B18 |
| `deep_research/agents/reflector.py` | A13 → C7 |
| `deep_research/guardrails.py` | A13（批次内 BE-PROMPT-10 → 14） |
| `deep_research/report/latex.py` | B7 → B20 |
| `tests/test_wave2b_writing_triangle_and_qa.py` | A6 → A12 → A15 → B18 → B19 |
| `tests/test_wave2a_prompts_and_extraction.py` | A13 → A14 |
| `deep_research/catalog/model_pool.py` | A2 → B3 |
| `deep_research/http/user_text.py` | A2 → B3 |
| `deep_research/workbench/reader_translation.py` | A3 → A5 → C6 |
| `deep_research/workbench/translation_page.py` | A4 → C6 |
| `deep_research/api.py` | A5 → B7 →（B2 如果选择改 `api.py`） |
| `tests/test_wave1b_reader_layout_and_translation.py` | A4 → A5 → B5 |
| `tests/test_catalog_api.py`、`tests/test_deep_audit_backend_fixes.py` | B3 → B7 → B8 |
| `frontend/src/api/client.ts` | A8 → B9 |
| `frontend/src/components/ReaderTranslationPane.tsx` | A7 → A8 → B16 → C3 |
| `frontend/src/pages/ReaderPage.tsx`、`frontend/src/components/UploadedPdfReader.tsx` | A7 → A8 → B15（只加 `data-resizing`）→ B16 → C3 |
| `frontend/src/pages/RunPage.tsx` | B9 → B11 |
| `frontend/src/App.tsx` | B9 → B12 → C1 → C3 → C4 |
| `frontend/src/pages/NewResearchPage.tsx` | B12 → B14 → B16（只在 FE-READ-16 选方案 B 时）→ C1 → C4 |
| `frontend/src/pages/AgentSquarePage.tsx` | A9 → A11 → B13 → C1 |
| `frontend/src/pages/LibraryPage.tsx`、`HistoryPage.tsx`、`SettingsPage.tsx` | A10 / B10 / B13 → A11（只改 `PageHeader` 导语）→ C1 |
| `frontend/src/styles/views/reader-bilingual.css` | A8 → B16 → C2 → C3 → C5 |
| `frontend/src/styles/tokens.css`、`shell.css` | C2 → C3 → C4 → C5 |

### 4.3 推荐的执行编排

- **第一波（可并行 8 路）**：A1、A2、A3、A4、A6、A7、A9、A13。另外 A10、A11 是小批次，可以穿插进任意一路。
- **第二波**：A5（A3 完成后）、A8（A5 和 A7 完成后）、A12（A6 完成后）、A14（A13 完成后）、B4、B8、B10、B15、C2。
- **第三波**：A15（A12 完成后）、B1、B2、B3、B5、B6、B7、B9、B13、B17（边写边启用）。
- **第四波**：B11、B12、B14、B16、B18、B20，然后 B19、C1、C3、C6、C7。
- **第五波**：C4（D-06 已决策后）、C5，然后 D1 → D2 → D3 → D4。


### 4.4 问题 → 批次索引（116 条，按级别排序）

每条问题都只归属一个批次（跨批次拆分的 3 条已注明）。接力 agent 可以用这张表反查：某个 ID 在哪个批次、去哪份报告看详情。

| ID | 级别 | 标题 | 报告 | 批次 |
|---|---|---|---|---|
| BE-READ-01 | P0 | 页译完整性门只查非空：篡改数字、英文回显、编号错位都会 200 并缓存（数值保真硬门回归） | 02 | A3 |
| BE-PROMPT-REG-02 | P0 | 策略版本递增使全部历史核验记录失效：历史任务重建交付时 HTML/Word/PDF 被扣，统计绑定迁移失效（3 个测试回归） | 03 | A6 |
| FE-ARCH-01 | P0 | 角色矩阵批量保存在 ≥2 项变更时永久卡死，且部分失败无任何提示 | 05 | A9 |
| FE-COPY-01 | P0 | 每页古典骈句题句被整体替换为白话长句，且与导语重复，违背 09-30 文案体例 | 07 | A11 |
| FE-VIS-01 | P0 | 布局壳改为 52px 通栏顶栏并撤除星轨画布：与 09-27 左侧边栏、11-18 方向 A 两项用户决策都不一致，且无确认记录（需用户裁决） | 07 | C4 |
| BE-ORCH-01 | P1 | 正文只修剪了问题段落，却被当作“证据摘录回退”，跳过复核并定为不可修订的失败 | 01 | A1 |
| BE-ORCH-02 | P1 | 无契约流程只要复核有任一单元不支持就落 `needs_review`，没有任何自动修订（HEAD 为 `done`） | 01 | A1 |
| BE-ORCH-03 | P1 | Key 池在生成中途失败（`retry_safe=False`）时仍切到下一个 Key 重放，可能重复计费 | 01 | A2 |
| BE-ORCH-04 | P1 | Key 池只按顺序尝试、不分摊负载：第一个 Key 饱和时最长排队 `provider_queue_seconds`（默认 1800s），备用 Key 闲置；30s 窗口超时后还会误标“限流”并发出误导性的切换事件 | 01 | A2 |
| BE-ORCH-REG-01 | P1 | 回归：单步（反思/补洞）失败被隔离后，无契约任务落 `needs_review` 而不是 `done`（`test_reliability.py` 两项失败） | 01 | A1 |
| BE-READ-02 | P1 | 单栏版式下段落末行、公式后连接词被拆成独立块 | 02 | A4 |
| BE-READ-03 | P1 | 表格行扩张链式吞并相邻小节标题与双栏正文，导致漏译 | 02 | A4 |
| BE-READ-04 | P1 | 旋转页按未旋转坐标解析却按旋转后尺寸归一化，坐标框与栏判定全错 | 02 | A4 |
| BE-READ-05 | P1 | 批次串行、无整页时限，超过前端 105 s；错误重试带 force 绕过在途去重，重复计费 | 02 | A5（后端）+ A8（前端重试） |
| BE-PROMPT-01 | P1 | 对比类澄清正则过宽，正常科研问题被追问或 422 打回 | 03 | A14 |
| BE-PROMPT-02 | P1 | 段内括注译名把多个方法名互设别名，主语错配（数值张冠李戴）不再被机械复核拦截 | 03 | A12 |
| BE-PROMPT-03 | P1 | 局部修订者 / 幻灯片与导图修订 / 重规划被降为 low 思考强度 | 03 | A13 |
| BE-PROMPT-REG-01 | P1 | `RGB` 等实现类词进入白名单，一线验收的真实坏例被机械复核放行（2 个测试回归） | 03 | A15 |
| API-01 | P1 | 0046 迁移与多个被引用的新文件未入库，线上库已是 0046，漏提交会导致启动失败 | 04 | D3 |
| FE-ARCH-02 | P1 | 矩阵绑定模型会静默重新启用已停用的自定义角色卡（含自定义指令） | 05 | A9 |
| FE-ARCH-03 | P1 | 资料库「停止导入」不终止服务端请求，进行中文件被误报为未导入并保留，重试导致重复入库 | 05 | A10 |
| FE-READ-01 | P1 | 键盘按 Enter/Space 无法触发译段内「提问 / 复制 / 定位」（父级 role=button 吞掉按键） | 06 | A7 |
| FE-READ-02 | P1 | 段落「提问」把整段译文塞进 `selected_translation`，超过 1000 字后端 422，提问失败 | 06 | A7 |
| FE-READ-03 | P1 | 切到「精读报告 / 阅读导览」再回原文，已译页全部丢失（译文面板被卸载） | 06 | A7 |
| FE-READ-04 | P1 | 窄屏下点按译段、按 J/K、开聚光，都会强制切回原版 PDF 视图 | 06 | A7 |
| FE-READ-05 | P1 | 「翻译全文」整篇批处理能力丢失（暂停/继续/停止、跳过无文字层页、429 退避） | 06 | A8 |
| FE-COPY-02 | P1 | 用户可见文案堆砌术语、英文大写眉题和恒定的假状态卡 | 07 | C1（主体）+ C3（`ReaderTranslationPane` 部分） |
| FE-VIS-02 | P1 | 暖羊皮主题未贯通：首帧闪烁、欢迎页冷白、欢迎页切换丢失暖羊皮、切换器色块透明、视图层令牌覆盖无效 | 07 | C3 |
| FE-VIS-03 | P1 | 顶栏在 961–1000px 宽度下导航溢出，「设置」与「最近」按钮重叠；1241px 处贴边 | 07 | C4 |
| BE-ORCH-05 | P2 | 调度器把子问题的瞬时异常改为整步让出：持续瞬时失败会让任务以 `no_progress` 失败；非托管运行会丢掉同步骤所有已完成子问题 | 01 | B1 |
| BE-ORCH-06 | P2 | `checkpointable` 不区分瞬时与确定性失败；步骤内瞬时失败不会被重试，只在中断恢复时重跑（自述“防止固化”只做了一半） | 01 | B1 |
| BE-ORCH-07 | P2 | 写作进度指纹因 `LLM.base_url` 新属性悄然改变（叠加研究员提示词与 SUPPORT_POLICY 变更），升级后在途任务已付费的研究与写作进度全部失效 | 01 | B2 |
| BE-ORCH-08 | P2 | 多实例配置同步只覆盖“创建任务”和 `GET /api/config`，问答、精读、查词等仍读旧的 `app.state.settings` | 01 | B2 |
| BE-ORCH-09 | P2 | 402（余额不足）在共享协调器中仍按“限流”记 30s 冷却，单 Key 档案的其他任务会长时间“等待供应商资源”，不明确失败 | 01 | A2 |
| BE-ORCH-10 | P2 | “测试连接”只要池中任一 Key 可用即报成功，掩盖坏 Key；失效 Key 每 300s 被重新试一次；没有任何按 Key 的状态 API（自述的“单 Key 熔断/冷却控制”未实现） | 01 | B3 |
| BE-READ-06 | P2 | 部分批次失败后整页重来，已成功批次被重复计费 | 02 | A5 |
| BE-READ-07 | P2 | 页译限流在缓存命中前计数；限流 429 不带 Retry-After | 02 | A5 |
| BE-READ-08 | P2 | 页译没有按用户的并发上限（HEAD 有），翻页后后台任务仍继续计费 | 02 | A5 |
| BE-READ-09 | P2 | 句首 "Table 2 shows / Figure 3 compares" 的正文被判成 caption | 02 | A4 |
| BE-READ-10 | P2 | 图表块 / 纯图页的精读问答冻结的是坐标占位文本，问答缺依据；hint 把图表块称为「第 N 段」 | 02 | B5 |
| BE-READ-11 | P2 | 资料库检索「当前问题词项优先」在问答实际路径中不生效 | 02 | B4 |
| BE-READ-12 | P2 | 被删测试覆盖缺口（数值保真、不写 run、上传页译归属、页译配额） | 02 | B6 |
| BE-PROMPT-04 | P2 | 分析句通道用子串匹配，专名可由句外引用的证据锚定，造成引用错位放行 | 03 | A12 |
| BE-PROMPT-05 | P2 | 无任务契约时写作者邀请写分析句，核验者与修订者按严格口径拒收（新引入的异源） | 03 | A15 |
| BE-PROMPT-06 | P2 | 「通用学科基础缩写可直接使用」与程序白名单不同源：白名单偏向 ML，借缩写引入的实现细节免于机械锚定 | 03 | A15 |
| BE-PROMPT-07 | P2 | F1..Fn 没有真正替代哈希：核验者仍看 64 位 id，要借旁路映射表反查短代号 | 03 | B19 |
| BE-PROMPT-08 | P2 | 规划与问答检索词被强制加「局限/失效」检索；反思员充分性门槛上调，多跑补洞轮次 | 03 | A13 |
| BE-PROMPT-09 | P2 | 问答写作者没有纳入同源契约（缺 VERBATIM_RULE 和缺失类写法），核验口径却已改变 | 03 | B18 |
| BE-PROMPT-10 | P2 | 方法节数值放行依赖偏 ML 的结果指标正则，SNR、光谱角、重建误差、耗时等结果数值会按「架构参数」入库 | 03 | A13 |
| BE-PROMPT-REG-03 | P2 | LaTeX 导出吞掉 `MathRenderError`，危险或无法排版的公式改为静默转义（1 个测试回归，属有意变更，需用户确认） | 03 | B20 |
| API-02 | P2 | LaTeX `\url` 转义二次编码 `%`、把 `#` 片段改成路径，导出链接失效 | 04 | B7 |
| API-03 | P2 | 实时研究流遇 4xx（含 401）永久停试，重新登录后不恢复，且无手动重连入口 | 04 | B9 |
| API-04 | P2 | `reader_translation` 角色名改为「论文对照翻译」后，`test_catalog_api` 用例失败 | 04 | B7 |
| FE-ARCH-07 | P2 | 未保存变更保护不完整：设置页只拦 `<a>`，顶栏按钮/浏览器后退不拦；角色矩阵完全无离开保护 | 05 | B13 |
| FE-ARCH-10 | P2 | 报告章节 TOC 以「下标」对齐 DOM 标题，回退分支与非常规标题下会跳错章节 | 05 | B11 |
| FE-UX-04 | P2 | 首访经深链进入的用户，会话中途点「工作台」被欢迎扉页整屏遮挡 | 05 | B12 |
| FE-UX-05 | P2 | 任务记录「继续追问」对访客与未完成任务也展示，访客点后进入权限拦截页 | 05 | B10 |
| FE-UX-06 | P2 | 任务记录「带入工作台」静默覆盖工作台已有草稿，且丢失原场景 | 05 | B10 |
| FE-UX-08 | P2 | 完成态默认折叠遥测抽屉，「任务摘要 / 工作流状态 / 领域档案」被隐藏；且 `hidden` 仍全量渲染 | 05 | B11 |
| FE-UX-09 | P2 | 首页删除高光谱领域档案提示，测试被反转为断言「不出现」 | 05 | B14 |
| FE-UX-11 | P2 | 导出菜单把所有可用文件标为「已验收正式交付」，忽略单项质量状态 | 05 | B12 |
| FE-READ-06 | P2 | 选句级引用丢失：只能整块引用，划选译文中的一句提问已不可行；晶片不显示引文 | 06 | B16 |
| FE-READ-07 | P2 | 「宽幅原文」把整个右栏连同页边问答输入框一起隐藏（移动端同样） | 06 | B16 |
| FE-READ-08 | P2 | 翻页后译文区不回顶，残留上一页的滚动位置 | 06 | A7 |
| FE-READ-09 | P2 | 在途翻译被静默取消、没有任何指示；自动跟页 450ms 防抖导致略读也会计费 | 06 | A8 |
| FE-READ-10 | P2 | 失败重试用 `force:true` 绕过服务端在途去重，可能重复计费；429 提示重复且没有倒计时；不可重试错误仍给「重新尝试」 | 06 | A8 |
| FE-READ-11 | P2 | `dr:credentials-cleared` 后私有译文缓存不清空（旧版会清） | 06 | A7 |
| FE-READ-12 | P2 | 暗色主题原页仍是纯白「白灯泡」；`--pdf-page-filter` 是死令牌；独立阅读器收起译文后柔光失效、入口消失 | 06 | A8 |
| FE-READ-13 | P2 | 拖中缝或改窗口时，整份 PDF 和全部裁图每 3–4px 重渲染一次，没有防抖（自述有 120ms 防抖） | 06 | B15 |
| FE-READ-14 | P2 | PdfRegionCrop 每个公式/图表各做一次整页光栅化，公式密集页成本成倍增加 | 06 | B15 |
| FE-READ-15 | P2 | 无障碍：灯箱 `aria-modal` 但焦点不移入、不困住、不归还；译段 `aria-label` 覆盖正文；嵌套交互元素 | 06 | B16 |
| FE-READ-16 | P2 | 独立阅读器「转入深度精读与问答」没接 `onStartDeepRead`，实际只是返回首页并聚焦输入框 | 06 | B16 |
| FE-READ-17 | P2 | 窄屏「对照译文」视图里没法翻页，只能来回切到 PDF 去滚动 | 06 | B16 |
| FE-READ-18 | P2 | 旋转页（/Rotate 90/270）坐标框与裁图没有端到端验证 | 06 | B17 |
| FE-A11Y-01 | P2 | 多处控件只用 `--focus-ring`（22–32% 透明度阴影）作焦点指示，对比度 1.49–1.88:1，低于 3:1 | 07 | C2 |
| FE-A11Y-02 | P2 | 输入框和下拉框边框 `--border-strong` 对比度 1.57–1.86:1，低于非文本 3:1 | 07 | C2 |
| FE-COPY-03 | P2 | 新增 `✓ ● ○ ↵` 字符作图标，违背「图标只用 AppIcon（lucide）」 | 07 | C1 |
| FE-COPY-04 | P2 | 栏目名、标题、眉题多处重复且不一致（「工作台 / 科研工作台 / 立题」「学术问答」三连） | 07 | C1 |
| FE-VIS-04 | P2 | CSS 总 gzip 从 61.8 KiB 升到 68.1 KiB：归因与削减 | 07 | C5 |
| FE-VIS-05 | P2 | 按钮体系没有真正统一：精读翻译面板自建 4 套按钮和第二个色温切换器，私造按钮族 35→39 | 07 | C3 |
| FE-VIS-06 | P2 | `CelestialCanvas` 已成孤儿组件（432 行仍被大改），相关 CSS、副作用、注释和测试断言都还在 | 07 | C4 |
| FE-VIS-07 | P2 | 令牌治理：29 个令牌无人引用、`--pdf-page-filter` 与硬编码滤镜重复、多处硬编码主题色、硬编码 z-index | 07 | C5 |
| BE-ORCH-11 | P3 | 租约释放 `except Exception: pass` 静默吞错；改用 anyio 屏蔽后不再保护原生 asyncio 的重复取消 | 01 | A2 |
| BE-ORCH-12 | P3 | `ModelKeyPool.stream` 在异步生成器里跨 `yield` 设置/重置 ContextVar：泄漏 fail-fast 标志到消费方，并可能在跨上下文关闭时抛 `ValueError` | 01 | A2 |
| BE-ORCH-13 | P3 | `PATCH /api/models/{id}` 只传 `api_key`（旧客户端语义）会清空全部备用 Key；全部 Key 冷却时抛出无状态的裸 `RuntimeError` | 01 | B3 |
| BE-ORCH-REG-02 | P3 | 回归（行为有意变更）：Reflector 摘要分组标题新增“来自 N 篇来源”，旧测试按旧格式断言失败（`test_pipeline_design.py` 一项） | 01 | C7 |
| BE-READ-13 | P3 | 杂项：同步哈希阻塞事件循环、冗余表达式、私有属性改写、续答 include_web 不一致、区间角标未清洗、SSE 429 未带 retryAfterSeconds 等 | 02 | C6（子项 f 在 B9） |
| BE-PROMPT-11 | P3 | 残留异源与陈旧文案：`_PAPER_TRIAGE`「写成待核查」、冻结契约里的「未核实」、quality 文案、「本文」二义 | 03 | B18 |
| BE-PROMPT-12 | P3 | 增量核验结论缓存键不含核验器配置，同一草稿内不同核验器可能串用结论 | 03 | B19 |
| BE-PROMPT-13 | P3 | HSI 意图守卫只看当前句，忽略上下文和领域方法名 | 03 | A14 |
| BE-PROMPT-14 | P3 | 一致性核查分窗后，跨窗矛盾会被漏检，而被检条目仍标 clear | 03 | A13 |
| BE-PROMPT-15 | P3 | SUPPORT_POLICY_VERSION 9 对在途任务和缓存的影响需要写进发布说明 | 03 | D2 |
| API-05 | P3 | 问答 SSE `error` 事件与流式/下载分支的错误对象缺 `retryAfterSeconds`/`code`，与 `request()` 不一致 | 04 | B9 |
| API-06 | P3 | 页译请求在缓存命中前就扣限流配额，并在事件循环上同步对最大 64 MiB 的 PDF 做 SHA-256 | 04 | A5 |
| API-07 | P3 | 思维导图 CSP 只放行当前脚本哈希，2026-10-06 前生成的导图内联预览中缩放/节点详情失效 | 04 | B8 |
| API-08 | P3 | 「人话」错误提示让非管理员去「角色与模型」页，但该页只有管理员能进 | 04 | B9 |
| API-09 | P3 | 幂等键旧格式兼容只覆盖 `local`/`admin` 两个 principal id | 04 | B7 |
| API-10 | P3 | 契约类型仍有手写副本（`ReaderTerm*`、`QaAnswerBody` 自带 `safeHref`），与「零手写、统一 safeHref」的自述不符 | 04 | B9 |
| FE-ARCH-12 | P3 | 右栏对勘页签显示「位置编号」而非正文中的文献编号；无 URL 的引用会切到空白右栏 | 05 | B11 |
| FE-ARCH-13 | P3 | 证据面板在宽/窄断点切换时 portal 容器变化，`useEvidenceFocus` 持有旧节点导致面板内点击即关闭 | 05 | B12 |
| FE-ARCH-17 | P3 | Toast 嵌套 live region 重复播报；被挤出队列的悬停 Toast 计时器条目残留 | 05 | B12 |
| FE-ARCH-18 | P3 | 设置页 Ctrl+S 在保存进行中可重复提交 | 05 | B13 |
| FE-UX-14 | P3 | 首页资源预检在每次窗口 focus 时先清空再请求，阻断提示闪烁、与预检面板重复请求 | 05 | B12 |
| FE-UX-15 | P3 | 问答页窄屏会话抽屉无 Esc 关闭与焦点管理 | 05 | B12 |
| FE-UX-16 | P3 | 运行页审定刻度条「核验文献/核验记录」计数口径混用（含未核验来源数） | 05 | B11 |
| FE-UX-19 | P3 | 角色控制台侧栏「实时翻译低思考锁 已自动启用」为写死文案，不反映真实配置 | 05 | A9 |
| FE-READ-19 | P3 | 聚光模式下，鼠标在左侧 PDF 上移动会让右栏整体明暗闪动；暗色下 0.44 透明度对比度不足 | 06 | A8 |
| FE-READ-20 | P3 | 返回结果没有核对 page / source_sha256 是否与请求一致（旧版会校验） | 06 | A7 |
| FE-READ-21 | P3 | 非 PDF 视图（精读报告/导览/无 PDF/只读）也渲染「调整原文与译文宽度比例」分隔条 | 06 | B16 |
| FE-READ-22 | P3 | 「段落 #N」编号把标题/图表也算进去；只读文案「可离线划词」在 ReaderPage 里根本不会出现 | 06 | B16 |
| FE-READ-23 | P3 | `toggleFocusSpotlight` 在 setState updater 里做副作用（调父级 setState、写 localStorage） | 06 | A8 |
| FE-READ-24 | P3 | 查词卡位置在选中那一刻冻结，滚动 ≤120px 或缩放后与原词错位 | 06 | B15 |
| FE-A11Y-03 | P3 | 顶栏色温按钮高 22px、「全部」链接高 20px，低于 24px 最小目标 | 07 | C4 |
| FE-COPY-05 | P3 | 服务端 500 且无 JSON 时，原始英文 `Internal Server Error` 直接显示给用户 | 07 | B9 |
| FE-VIS-08 | P3 | 跳转链接（skip-link）的阴影漏进视口，每页左上角都有一块灰斑 | 07 | C2 |
| FE-VIS-09 | P3 | 无含义装饰数据：运行指纹无数据时显示固定权重的伪条码，欢迎页星盘显示演示计数「引文对勘 17/34」 | 07 | C3 |

---

## 5. 批次卡

> 卡片里的「完成判据」写法：每个 ID 的详细判据见源报告 §4 对应条目中的复选框，**全部勾上才算该 ID 完成**；卡片只列批次级的附加判据。执行者在卡片上勾选，不要改源报告。
> 每张卡里 `scope:批次号` 开始标记与 `/scope` 结束标记（HTML 注释）之间是 `scope_check.py` 读取的允许改动清单，不要删这两行标记。

### A1 · 后端终态判定回归

- **目标**：只剪掉了问题段落的正文，不再被当成「证据摘录回退」直接判失败。无契约流程遇到个别单元不被支持时，先进自动修订，而不是整单落 `needs_review`。单步失败被隔离后，任务恢复为 `done`（与 HEAD 一致）。
- **包含**：BE-ORCH-01、BE-ORCH-02、BE-ORCH-REG-01 → 详见 01 报告 §4。三者同一根因、同一函数，一次提交修完。
- **前置 / 决策**：无。
- **允许改动**：
<!-- scope:A1 -->
- `deep_research/agents/synthesizer.py`
- `deep_research/agents/plan_executor.py`
- `deep_research/orchestrator.py`
- `deep_research/workbench/completion.py`
- `tests/test_wave1a_orchestration_and_config.py`
<!-- /scope -->
- **完成判据**：
  - [x] BE-ORCH-01 判据全部满足
  - [x] BE-ORCH-02 判据全部满足
  - [x] BE-ORCH-REG-01 判据全部满足
  - [x] `tests/test_reliability.py` 全部通过，且**没有改这个测试文件**
  - [x] 硬门回归：引用越界或无依据数值的段落仍然不会进交付物（用 01 报告里给的探针验证）
- **验证命令**：
  ```
  rtk bypass python -m pytest -q -p no:cacheprovider tests/test_reliability.py tests/test_wave1a_orchestration_and_config.py tests/test_quality.py
  python -m ruff check deep_research tests && python -m mypy deep_research
  ```

### A2 · Key 池重放、分摊、402、租约

- **目标**：生成已经开始后失败的请求，不再跨 Key 重放（避免重复计费）。第一个 Key 并发满时，请求分摊到备用 Key，不再排队最长 1800 秒，也不再误标「限流」。402 余额不足要明确失败，不再按 30 秒冷却反复等待。租约释放不再静默吞错，ContextVar 不再跨 `yield` 泄漏。
- **包含**：BE-ORCH-03、04、09、11、12 → 01 报告 §4。
- **前置 / 决策**：无。
- **允许改动**：
<!-- scope:A2 -->
- `deep_research/catalog/model_pool.py`
- `deep_research/provider_limits.py`
- `deep_research/tools/key_health.py`
- `deep_research/http/user_text.py`
- `tests/test_model_key_pool.py`
- `tests/test_provider_limits.py`
<!-- /scope -->
- **完成判据**：
  - [x] 5 个 ID 的判据全部满足
  - [x] 01 报告里的 6 并发探针：请求分布在多个 Key 上，没有任何请求排队超过 30 秒
  - [x] `retry_safe=False` 的失败不会出现第二次供应商调用（用测试断言调用次数）
- **验证命令**：
  ```
  rtk bypass python -m pytest -q -p no:cacheprovider tests/test_model_key_pool.py tests/test_provider_limits.py tests/test_wave1a_orchestration_and_config.py
  python -m ruff check deep_research tests && python -m mypy deep_research
  ```

### A3 · 页译数值保真硬门（P0）

- **目标**：恢复 HEAD 里页译对数字、公式、引用的遮蔽和逐块核对。模型篡改数值、原样回显英文、编号错位时，**不返回 200、不写缓存**：先有界补译一次，仍然不齐备就返回 `502`。
- **包含**：BE-READ-01 → 02 报告 §4。
- **前置 / 决策**：无。
- **允许改动**：
<!-- scope:A3 -->
- `deep_research/workbench/reader_translation.py`
- `tests/test_reader_translation_fidelity.py`
- `frontend/src/api/schema.d.ts`（只能由 `npm run api:generate` 生成）
<!-- /scope -->
- **完成判据**：
  - [x] BE-READ-01 判据全部满足
  - [x] 新测试覆盖三种篡改：数字被改（`Table 1` 变成「表 9」）、英文回显、块编号错位，三种都**不写缓存**
  - [x] `python ../_review_tmp/probe_page_blocks_compat.py`（02 报告的旧快照兼容探针）全部输出 SAME
- **验证命令**：
  ```
  rtk bypass python -m pytest -q -p no:cacheprovider tests/test_reader_translation_fidelity.py tests/test_wave1b_reader_layout_and_translation.py tests/test_pdf_reader_lookup.py
  cd frontend && npm run api:check
  ```

### A4 · 页面版面解析

- **目标**：单栏论文的段落末行、公式后的「where」不再被拆成独立块；表格识别不再链式吞掉下方的标题和正文；旋转页的坐标框和栏判断正确；「Table 2 shows…」这类正文不再被判成图表说明。
- **包含**：BE-READ-02、03、04、09 → 02 报告 §4。
- **前置 / 决策**：无。
- **允许改动**：
<!-- scope:A4 -->
- `deep_research/workbench/translation_page.py`
- `tests/test_wave1b_reader_layout_and_translation.py`
- `tests/fixtures/**`（只能新增版面测试用的 PDF 样本）
<!-- /scope -->
- **完成判据**：
  - [x] 4 个 ID 的判据全部满足
  - [x] 旧问答快照兼容探针全部 SAME（`layout_digest` 不变）
- **验证命令**：同 A3，另加 `tests/test_paper_reader.py tests/test_qa_reader_focus.py`

### A5 · 页译调度与计费（后端）

- **目标**：部分批次失败后，只补失败的批次，不整页重来、不重复计费。批次可以有界并发，整页有总时限，不超过前端的 105 秒。限流放在缓存命中之后才计数，429 带上 `Retry-After`。恢复按用户的并发上限，翻页后后台任务不再继续计费。大 PDF 的哈希放回线程池。
- **包含**：BE-READ-06 → BE-READ-05（后端部分）→ BE-READ-07 → BE-READ-08（按这个顺序），加上 API-06（与 BE-READ-07 是同一处，合并修）→ 02、04 报告 §4。
- **前置**：A3（同文件）。**BE-READ-05 的前端部分（重试不再带 `force`）放到 A8 做。**
- **允许改动**：
<!-- scope:A5 -->
- `deep_research/workbench/reader_translation.py`
- `deep_research/workbench/reader_api.py`
- `deep_research/api.py`
- `tests/test_wave1b_reader_layout_and_translation.py`
- `tests/test_pdf_reader_lookup.py`
- `frontend/src/api/schema.d.ts`（只能由生成命令产出）
<!-- /scope -->
- **完成判据**：
  - [x] BE-READ-06、05（后端部分）、07、08、API-06 的判据全部满足
  - [x] 模拟真实延迟的密集页测试：整页耗时低于前端超时，供应商调用次数等于批次数（没有重复）
- **验证命令**：02 报告 §8 的统一验收命令

### A6 · 策略版本递增导致历史核验全部失效（P0）

- **目标**：旧策略版本（8）形成的核验结论，在正文和证据都没变的情况下继续有效，不再被判为 `record_stale`。历史任务重建交付时，HTML/Word/PDF 不再被扣掉。统计绑定迁移恢复正常。只有核验规则真正改动、影响到的单元才重新核验。
- **包含**：BE-PROMPT-REG-02 → 03 报告 §4（含兼容集合的设计和代码草图）。这是**代码回归，修代码，不改测试**。
- **前置 / 决策**：无。**A12、A15、B18、B19 都依赖本批定下的兼容集合口径。**
- **允许改动**：
<!-- scope:A6 -->
- `deep_research/workbench/support.py`
- `deep_research/workbench/prose_review.py`
- `deep_research/workbench/tables.py`
- `deep_research/workbench/figure_review.py`
- `deep_research/workbench/mindmap_contract.py`
- `deep_research/workbench/issue_tiers.py`
- `tests/test_wave2b_writing_triangle_and_qa.py`
<!-- /scope -->
- **完成判据**：
  - [x] BE-PROMPT-REG-02 判据全部满足
  - [x] `tests/test_statistic_revalidation.py` 的 3 个用例全部通过，且**没有改这个测试文件**
  - [x] 交付文件格式恢复为 md/html/pdf/docx/xlsx 全部齐备
  - [x] 后续批次再改核验规则时，策略版本**整轮只递增一次**，并且同步更新兼容集合（在 §8 记录最终版本号）
- **验证命令**（03 批次的统一命令，A12–A15、B18–B20 都用这一组）：
  ```
  rtk bypass python -m pytest -q -p no:cacheprovider tests/test_wave2a_prompts_and_extraction.py tests/test_wave2b_writing_triangle_and_qa.py tests/test_guardrails.py tests/test_quality.py tests/test_intent*.py tests/test_scientific_support_calibration.py tests/test_statistic_revalidation.py tests/test_math_delivery.py
  python -m ruff check deep_research tests && python -m mypy deep_research
  ```

### A7 · 精读前端 P1

- **目标**：键盘能触发译段里的「提问 / 复制 / 定位」。提问时 `selected_translation` 不超过 1000 字，后端不再返回 422。切到报告或导览再回来，已译的页还在。窄屏点译段、按 J/K 不再强制跳回 PDF。清除凭据时同时清空私有译文缓存。翻页后译文区回到顶部。返回结果要核对页码和版本。
- **包含**：FE-READ-01 → 04 → 02 → 03 → 11 → 08 → 20 → 06 报告 §4。
- **前置 / 决策**：无。
- **允许改动**：
<!-- scope:A7 -->
- `frontend/src/components/ReaderTranslationPane.tsx`
- `frontend/src/components/ReaderTranslationPane.test.tsx`
- `frontend/src/pages/ReaderPage.tsx`
- `frontend/src/pages/ReaderPage.test.tsx`
- `frontend/src/components/UploadedPdfReader.tsx`
- `frontend/src/components/UploadedPdfReader.test.tsx`
- `frontend/src/lib/readerTranslationCache.ts`（新增）
- `frontend/src/lib/readerTranslationCache.test.ts`（新增）
<!-- /scope -->
- **完成判据**：
  - [x] 7 个 ID 的判据全部满足
  - [x] 06 报告的探针 A–D（`_review_tmp/pw/reader.probe.ts`）改成修复后的期望后全部通过
- **验证命令**：
  ```
  cd frontend && npx vitest run src/components/ReaderTranslationPane.test.tsx src/pages/ReaderPage.test.tsx src/components/UploadedPdfReader.test.tsx
  npx tsc --noEmit && npm run lint && npx playwright test tests/browser/controlled-reader-focus.spec.ts
  ```

### A8 · 精读前端翻译调度

- **目标**：失败重试不再带 `force:true` 去绕过服务端在途去重；429 显示倒计时；不可重试的错误不再给「重新尝试」。在途翻译被取消时要告诉用户，略读不触发计费（自动跟页加停留阈值）。暗色主题下原页默认柔光，`--pdf-page-filter` 真正生效。翻译全文按 D-04 的结论处理。
- **包含**：FE-READ-10 → 09 → 05 → 12 → 23 → 19，加上 BE-READ-05 的前端部分 → 06、02 报告 §4。
- **前置**：A7（同文件）、A5（重试语义依赖后端去重）。**D-04 只阻塞 FE-READ-05**，其余可以先做。
- **允许改动**：
<!-- scope:A8 -->
- `frontend/src/components/ReaderTranslationPane.tsx`
- `frontend/src/components/ReaderTranslationPane.test.tsx`
- `frontend/src/hooks/useWholePaperTranslation.ts`（新增，只在 D-04 选 A 时）
- `frontend/src/hooks/useWholePaperTranslation.test.ts`（新增，只在 D-04 选 A 时）
- `frontend/src/hooks/useReaderOptics.ts`（新增）
- `frontend/src/hooks/useReaderOptics.test.ts`（新增）
- `frontend/src/styles/views/reader-bilingual.css`
- `frontend/src/components/UploadedPdfReader.tsx`
- `frontend/src/pages/ReaderPage.tsx`
- `frontend/src/api/client.ts`
- `frontend/src/api/client.test.ts`
<!-- /scope -->
- **完成判据**：
  - [x] 6 个 FE-READ ID 的判据全部满足（FE-READ-05 按 D-04 的结论执行或标为「不做」）
  - [x] 重试测试断言请求体里没有 `force`，或者只在用户显式「强制重译」时才带
  - [x] 06 报告探针 F（暗色原页）通过
- **验证命令**：同 A7

### A9 · 角色矩阵（P0）

- **目标**：批量保存改为逐项 `mutateAsync` 并汇总结果，任意项数都能保存完成，部分失败时逐项提示。绑定模型不再把已停用的自定义卡重新启用。「实时翻译低思考锁」改为读取真实配置；D-05 选 B 时直接删掉这张卡。
- **包含**：FE-ARCH-01 → FE-ARCH-02 → FE-UX-19 → 05 报告 §4。
- **前置 / 决策**：无；D-05 只影响 FE-UX-19 的写法。
- **允许改动**：
<!-- scope:A9 -->
- `frontend/src/pages/AgentSquarePage.tsx`
- `frontend/src/components/BuiltinRoleGallery.tsx`
- `frontend/src/pages/AgentSquarePage.test.tsx`
<!-- /scope -->
- **完成判据**：
  - [x] 3 个 ID 的判据全部满足
  - [x] 新测试真的点击「保存」，覆盖 3 项变更全部成功、1 项失败两种情况
  - [x] `node ../_review_tmp/probe_mutate_callbacks.mjs` 用来说明根因；修复后的代码里不能再有在循环中调用 `mutate` 的写法
- **验证命令**：`cd frontend && npx vitest run src/pages/AgentSquarePage.test.tsx && npx tsc --noEmit && npm run lint`

### A10 · 资料库「停止导入」

- **目标**：「停止导入」真正中止进行中的上传请求，并且以服务端结果为准，区分已入库和未入库，重试时不会重复入库。
- **包含**：FE-ARCH-03 → 05 报告 §4。
- **允许改动**：
<!-- scope:A10 -->
- `frontend/src/pages/LibraryPage.tsx`
- `frontend/src/pages/LibraryPage.test.tsx`
<!-- /scope -->
- **完成判据**：
  - [x] FE-ARCH-03 判据全部满足
  - [x] 测试覆盖「停止时正在上传的文件，服务端已成功」这种情况，列表状态正确，重试不会重复上传
- **验证命令**：`cd frontend && npx vitest run src/pages/LibraryPage.test.tsx`

### A11 · 恢复页面骈句题句（P0）

- **目标**：恢复用户已定的 4 句题句：首页「半窗晴色，一卷新知。」、问答「案头有所疑，且向卷中寻。」、资料库「收得片纸，留待来日细读。」、任务记录「重翻旧页，或见新意。」。题句、导语、`PAGE_META.note` 三处不再重复。另外 4 页的新题句**等 D-07 确认后**再写入。
- **包含**：FE-COPY-01 → 07 报告 §4。
- **前置**：无。如果 A9、A10、B10、B13 正在改同一页面文件，先等它们完成，或者在同一个 agent 里串行做。
- **允许改动**：
<!-- scope:A11 -->
- `frontend/src/lib/pageVoice.ts`
- `frontend/src/components/EmptyState.tsx`
- `frontend/src/components/EvidencePanel.tsx`
- `frontend/src/pages/LibraryPage.tsx`
- `frontend/src/pages/HistoryPage.tsx`
- `frontend/src/pages/AgentSquarePage.tsx`
- `frontend/src/pages/SettingsPage.tsx`
- `frontend/src/**/*.test.tsx`（只改与题句文案相关的断言）
<!-- /scope -->
- **完成判据**：见 07 报告 FE-COPY-01 的 4 条判据。
- **验证命令**：`cd frontend && npx vitest run && npm run lint`

### A12 · 核验规则贴近硬门

- **目标**：段内括注译名不再让同一括号里的几个方法名互为别名。例如「基线（MST, CST）」里，MST 的数值写到 CST 名下时，程序复核要能拦住（恢复 HEAD 的行为）。分析句通道改成按词边界或分词匹配，专名不能再由句子外引用的证据来锚定。
- **包含**：BE-PROMPT-02、BE-PROMPT-04 → 03 报告 §4。**这两条紧贴「无依据数值」「引用越界」硬门，只能收紧，不能放宽。**
- **前置**：A6。
- **允许改动**：
<!-- scope:A12 -->
- `deep_research/workbench/support_alignment.py`
- `tests/test_wave2b_writing_triangle_and_qa.py`
<!-- /scope -->
- **完成判据**：
  - [x] 2 个 ID 的判据全部满足
  - [x] 03 报告的主语错配探针（MST 数值写到 CST 名下）在修复后被拦截
  - [x] 正常的「X（缩写）」单一译名仍然放行，不能因为收紧而新增误拦（用 03 报告给的正例集验证）
- **验证命令**：同 A6

### A13 · 模型调度与检索提示词

- **目标**：局部修订、幻灯片和导图修订、补检索重规划恢复沿用角色默认的思考强度，不再被固定降到 `low`（页译的 `low` 是有意设置，不在此列）。规划和问答的检索词不再被强制追加「局限/失效」类检索；反思员的充分性门槛回到不会无谓多跑补洞轮次的水平。方法节数值的放行正则覆盖 SNR、光谱角、重建误差、耗时等高光谱常用结果指标。一致性核查分窗后，要补上跨窗矛盾的检测。
- **包含**：BE-PROMPT-03、08、10、14（批次内 10 → 14 顺序做，因为都改 `guardrails.py`）→ 03 报告 §4。
- **前置 / 决策**：无。用户定过「模型调度和提示词决定体验」，这一批优先级按 P1 对待。
- **允许改动**：
<!-- scope:A13 -->
- `deep_research/generation_policy.py`
- `deep_research/agents/planner.py`
- `deep_research/agents/reflector.py`
- `deep_research/guardrails.py`
- `tests/test_wave2a_prompts_and_extraction.py`
<!-- /scope -->
- **完成判据**：
  - [x] 4 个 ID 的判据全部满足
  - [x] `guardrails.py` 中的注入检测规则属于防御性测试夹具，这一批**不改动其中的攻击样本**（见项目 CLAUDE.md）
  - [x] 没有引入按 token 总量或请求次数停止任务的逻辑
- **验证命令**：同 A6

### A14 · 意图澄清误拦

- **目标**：「比较 MST 的重建精度」这类正常科研问题不再被追问「想对比哪几个对象？」，绕过前端直接建任务也不再 422 打回。恢复模块注释里写明的「宁可多跑一次也不打断用户」。HSI 意图守卫要结合上下文和领域方法名，而不是只看当前这一句。
- **包含**：BE-PROMPT-01、BE-PROMPT-13 → 03 报告 §4。
- **前置**：A13（共用 `tests/test_wave2a_prompts_and_extraction.py`，或者分别追加独立的测试函数后再合并）。D-14 默认按 ★ 执行。
- **允许改动**：
<!-- scope:A14 -->
- `deep_research/intent/readiness.py`
- `deep_research/intent/clarify.py`
- `deep_research/intent/cascade.py`
- `deep_research/intent/rules.py`
- `tests/test_wave2a_prompts_and_extraction.py`
- `tests/test_intent_readiness.py`
<!-- /scope -->
- **完成判据**：
  - [x] 2 个 ID 的判据全部满足
  - [x] 03 报告的 9 句探针：误判数从 8 降到 0（或只剩确实缺少对比对象的那几句）
  - [x] `rules.py` 里的注入检测正则只允许为降低误报而调整，不扩写攻击样本
- **验证命令**：同 A6

### A15 · 缩写白名单与提示词同源

- **目标**：把「通用学科基础缩写可直接使用」这句提示词和程序里的缩写白名单统一到同一个来源，白名单不再偏向 ML。`RGB` 这类实现细节类词移出白名单，一线验收中抓到过的真实坏例重新被程序复核拦住。没有任务契约时，写作者不再被邀请去写核验者和修订者会拒收的分析句。
- **包含**：BE-PROMPT-06、BE-PROMPT-REG-01、BE-PROMPT-05 → 03 报告 §4。REG-01 是**代码回归，修代码，不改测试**。
- **前置**：A6、A12（同改 `support_alignment.py`）。
- **允许改动**：
<!-- scope:A15 -->
- `deep_research/prompting.py`
- `deep_research/workbench/support_alignment.py`
- `deep_research/workbench/writers.py`
- `tests/test_wave2b_writing_triangle_and_qa.py`
<!-- /scope -->
- **完成判据**：
  - [x] 3 个 ID 的判据全部满足
  - [x] `tests/test_scientific_support_calibration.py` 全部 16 个用例通过，且没有改这个测试文件
  - [x] 写作者、核验者、修订者三方对「缺失类表述」和「分析句」的要求一致（对照 03 报告 §5 的一致性矩阵逐行核对）
- **验证命令**：同 A6

### B1 · 调度器瞬时异常与 checkpoint

- **目标**：子问题持续瞬时失败时，把它标为未完成、任务照常交付（恢复 HEAD 行为），不再以 `no_progress` 失败；非托管运行不丢同一步骤里其他子问题的结果。`checkpointable` 区分瞬时失败和确定性失败，瞬时失败在步骤内有界重试。
- **包含**：BE-ORCH-05、06 → 01 报告 §4。
- **前置**：A1（`orchestrator.py`、测试文件）。
- **允许改动**：
<!-- scope:B1 -->
- `deep_research/scheduler.py`
- `deep_research/agents/researcher.py`
- `deep_research/agents/base.py`
- `deep_research/workbench/extraction_progress.py`
- `deep_research/orchestrator.py`（只改 `RunContext` 构造和 `_research_dag` 传参）
- `tests/test_wave1a_orchestration_and_config.py`
<!-- /scope -->
- **完成判据**：
  - [x] 2 个 ID 的判据全部满足
  - [x] 没有引入任何按 token 总量或请求总次数停止任务的逻辑
- **验证命令**：同 A1

### B2 · 写作进度指纹、多实例配置同步

- **目标**：升级后，在途任务已付费的研究与写作进度不再因为指纹变化而全部作废（指纹排除 `base_url`，或者带兼容迁移）。问答、精读、查词也读最新配置。
- **包含**：BE-ORCH-07、08 → 01 报告 §4。
- **前置**：A1。`http/auth.py` 与 API 相关改动顺序合并。
- **允许改动**：
<!-- scope:B2 -->
- `deep_research/workbench/writing_progress.py`
- `deep_research/orchestrator.py`（只改 `create_initial_execution` 和 `_LazyOwnedLLM`）
- `deep_research/http/auth.py`
- `deep_research/api.py`
- `docs/RELEASE.md`
- `tests/test_writing_progress.py`
- `tests/test_wave1a_orchestration_and_config.py`
<!-- /scope -->
- **完成判据**：2 个 ID 的判据全部满足。
- **验证命令**：同 A1，另加 `tests/test_writing_progress.py`

### B3 · Key 测试连接与按 Key 状态

- **目标**：「测试连接」逐个 Key 报告结果，不再因为有一个 Key 可用就整体报成功。失效 Key 不再每 300 秒被重新试一次。`PATCH` 只传 `api_key` 时不会清空备用 Key。全部 Key 冷却时返回带状态的错误。D-05 选 A 时，加上按 Key 的状态 API 和设置页的只读状态与停用开关。
- **包含**：BE-ORCH-10、13 → 01 报告 §4。
- **前置**：A2；**D-05**。
- **允许改动**：
<!-- scope:B3 -->
- `deep_research/catalog_api.py`
- `deep_research/catalog/model_pool.py`
- `deep_research/catalog/repository.py`
- `deep_research/catalog/dto.py`（只在 D-05 选 A 时）
- `deep_research/http/user_text.py`
- `frontend/src/api/schema.d.ts`（只能由生成命令产出）
- `frontend/src/components/ModelProfileEditor.tsx`（只在 D-05 选 A 时）
- `frontend/src/components/ModelProfileEditor.test.tsx`（只在 D-05 选 A 时）
- `tests/test_catalog_api.py`
- `tests/test_model_key_pool.py`
- `tests/test_deep_audit_backend_fixes.py`
<!-- /scope -->
- **完成判据**：2 个 ID 的判据全部满足；`npm run api:check` 通过。
- **验证命令**：01 报告 §6 的统一命令，另加 `cd frontend && npm run api:check`

### B4 · 资料库检索当前问题优先

- **包含**：BE-READ-11 → 02 报告 §4。
- **允许改动**：
<!-- scope:B4 -->
- `deep_research/workbench/qa_direct.py`
- `deep_research/library/search.py`
- `tests/test_qa_direct.py`
- `tests/test_research_library.py`
<!-- /scope -->
- **完成判据**：BE-READ-11 判据全部满足（测试必须走问答的真实调用路径，不能只测 `search.py` 的单元）。
- **验证命令**：`rtk bypass python -m pytest -q -p no:cacheprovider tests/test_qa_direct.py tests/test_research_library.py`

### B5 · 图表块精读问答依据

- **目标**：图表块和纯图页的精读问答，冻结的是真实的说明文字或裁图描述，而不是坐标占位文本。提示里不再把图表块称为「第 N 段」。
- **包含**：BE-READ-10 → 02 报告 §4。
- **前置**：A4（依赖 BE-READ-09）。
- **允许改动**：
<!-- scope:B5 -->
- `deep_research/workbench/qa_reader_focus.py`
- `tests/test_wave1b_reader_layout_and_translation.py`
<!-- /scope -->
- **完成判据**：BE-READ-10 判据全部满足；旧快照兼容探针全部 SAME。

### B6 · 补回被删的页译契约测试

- **目标**：补回被删的 `test_reader_translation.py` 所保护的四类行为：数值保真、翻译不写入任务数据、上传 PDF 翻译的跨用户隔离（硬门）、页译配额独立。
- **包含**：BE-READ-12 → 02 报告 §4、§6。
- **前置**：A5。
- **允许改动**：
<!-- scope:B6 -->
- `tests/test_reader_translation_contract.py`（新增）
<!-- /scope -->
- **完成判据**：BE-READ-12 判据全部满足；**用户 A 读取用户 B 上传 PDF 的译文返回 403 或 404**，有专门用例。

### B7 · LaTeX 链接、角色名测试、幂等键兼容

- **包含**：API-02、API-04、API-09 → 04 报告 §4。
- **前置**：A5（`api.py`）；**D-02**（只阻塞 API-04）。
- **允许改动**：
<!-- scope:B7 -->
- `deep_research/report/latex.py`
- `deep_research/api.py`
- `tests/test_deep_audit_backend_fixes.py`
- `tests/test_catalog_api.py`
- `tests/test_idempotency_compatibility.py`
<!-- /scope -->
- **完成判据**：
  - [x] 3 个 ID 的判据全部满足
  - [x] `tests/test_catalog_api.py::test_translation_role_is_available_as_a_separate_builtin` 通过，并且角色名与 D-02 的结论一致

### B8 · 历史思维导图 CSP

- **包含**：API-07 → 04 报告 §4。
- **允许改动**：
<!-- scope:B8 -->
- `deep_research/workbench/delivery/mindmap.py`
- `deep_research/workbench/api.py`
- `tests/test_workbench.py`
<!-- /scope -->
- **完成判据**：API-07 判据全部满足（2026-10-06 之前生成的导图，内联预览的缩放和节点详情可用）。

### B9 · 研究流重连与前端错误对象

- **目标**：重新登录后，运行页的实时流自动恢复，并提供手动「重新连接」入口。问答 SSE 和下载分支的错误对象带上 `retryAfterSeconds` 和 `code`。非管理员看到的错误提示不再把他们引到只有管理员能进的页面。手写的契约类型改为从生成的 schema 派生，`QaAnswerBody` 改用统一的 `safeHref`。500 且没有 JSON 时，显示中文提示，而不是原始的 `Internal Server Error`。
- **包含**：API-03、05、08、10，BE-READ-13 的子项 f，FE-COPY-05 → 04、02、07 报告 §4。
- **前置**：A8（`client.ts`）。
- **允许改动**：
<!-- scope:B9 -->
- `frontend/src/hooks/useResearchStream.ts`
- `frontend/src/hooks/useResearchStream.test.ts`
- `frontend/src/pages/RunPage.tsx`
- `frontend/src/pages/RunPage.test.tsx`
- `frontend/src/api/client.ts`
- `frontend/src/api/client.test.ts`
- `frontend/src/App.tsx`
- `frontend/src/types.ts`
- `frontend/src/components/QaAnswerBody.tsx`
- `frontend/src/components/QaAnswerBody.test.tsx`（API-10 切统一 `safeHref` 后 URL 规范化断言同步）
<!-- /scope -->
- **完成判据**：6 项的判据全部满足；04 报告的 401 重连探针在修复后能恢复实时流。
- **验证命令**：`cd frontend && npx vitest run src/hooks/useResearchStream.test.ts src/api/client.test.ts src/pages/RunPage.test.tsx && npx tsc --noEmit && npm run lint && npm run api:check`

### B10 · 任务记录

- **包含**：FE-UX-05 → FE-UX-06 → 05 报告 §4。
- **允许改动**：
<!-- scope:B10 -->
- `frontend/src/pages/HistoryPage.tsx`
- `frontend/src/pages/HistoryPage.test.tsx`
<!-- /scope -->
- **完成判据**：2 个 ID 的判据全部满足；「带入工作台」遇到已有草稿时先确认，并保留原来的场景。

### B11 · 运行页

- **包含**：FE-UX-08 → FE-ARCH-10 → FE-ARCH-12 → FE-UX-16 → 05 报告 §4。
- **前置**：B9（`RunPage.tsx`）。
- **允许改动**：
<!-- scope:B11 -->
- `frontend/src/pages/RunPage.tsx`
- `frontend/src/pages/RunPage.test.tsx`
- `frontend/src/pages/RunPage.layout.test.tsx`
- `frontend/src/components/ReportView.tsx`
- `frontend/src/components/ReportView.test.tsx`
<!-- /scope -->
- **完成判据**：4 个 ID 的判据全部满足；终态下「任务摘要 / 工作流状态 / 领域档案」默认可见；TOC 点击跳转有测试，并断言跳到了正确的标题。

### B12 · 前端杂项

- **包含**：FE-UX-04、FE-ARCH-13、FE-ARCH-17、FE-UX-14、FE-UX-15、FE-UX-11 → 05 报告 §4。这 6 项互不同文件，可以在批次内拆给多个 agent。
- **前置**：B9（`App.tsx`）。
- **允许改动**：
<!-- scope:B12 -->
- `frontend/src/App.tsx`
- `frontend/src/App.test.tsx`
- `frontend/src/hooks/useEvidenceFocus.ts`
- `frontend/src/components/EvidencePanel.test.tsx`
- `frontend/src/components/ToastProvider.tsx`
- `frontend/src/components/FeedbackProviders.test.tsx`
- `frontend/src/pages/NewResearchPage.tsx`
- `frontend/src/pages/NewResearchPage.guards.test.tsx`
- `frontend/src/components/ResourcePreflightPanel.tsx`
- `frontend/src/pages/QaPage.tsx`
- `frontend/src/pages/QaPage.test.tsx`
- `frontend/src/components/ReportActions.tsx`
- `frontend/src/components/ReportActions.test.tsx`
- `frontend/src/lib/deliverableStatus.ts`
- `frontend/src/components/DeliverablesPanel.tsx`
<!-- /scope -->
- **完成判据**：6 个 ID 的判据全部满足；至少一个页面（HistoryPage 删除流程）有**挂载了 `ConfirmProvider` 的真实确认框集成测试**（补上 05 §6 第一行指出的缺口）。

### B13 · 未保存变更保护

- **包含**：FE-ARCH-07 → FE-ARCH-18 → 05 报告 §4。
- **前置**：A9。
- **允许改动**：
<!-- scope:B13 -->
- `frontend/src/hooks/useUnsavedChangesGuard.ts`（新增）
- `frontend/src/hooks/useUnsavedChangesGuard.test.ts`（新增）
- `frontend/src/pages/SettingsPage.tsx`
- `frontend/src/pages/SettingsPage.test.tsx`
- `frontend/src/pages/AgentSquarePage.tsx`
- `frontend/src/pages/AgentSquarePage.test.tsx`
<!-- /scope -->
- **完成判据**：2 个 ID 的判据全部满足；设置页和角色矩阵在顶栏导航、浏览器后退、关闭标签页三种离开方式下都有拦截。

### B14 · 首页高光谱领域档案提示

- **包含**：FE-UX-09 → 05 报告 §4。
- **前置**：B12（`NewResearchPage.tsx`）；**D-03**。
- **允许改动**：
<!-- scope:B14 -->
- `frontend/src/pages/NewResearchPage.tsx`
- `frontend/src/pages/NewResearchPage.test.tsx`
- `frontend/src/pages/NewResearchPage.workbench.test.tsx`（判据要求恢复的 `keeps a primary deep link...` 用例所在测试文件）
<!-- /scope -->
- **完成判据**：按 D-03 的结论执行；选择恢复时，「keeps a primary deep link…」等用例改回断言「出现」。

### B15 · PDF 渲染性能

- **包含**：FE-READ-13 → 14 → 24 → 06 报告 §4。
- **允许改动**：
<!-- scope:B15 -->
- `frontend/src/components/PdfViewer.tsx`
- `frontend/src/components/PdfViewer.test.tsx`
- `frontend/src/components/PdfRegionCrop.tsx`
- `frontend/src/lib/pdfPageBitmap.ts`（新增）
- `frontend/src/lib/pdfPageBitmap.test.ts`（新增）
- `frontend/src/components/PdfWordLookup.tsx`
- `frontend/src/components/PdfWordLookup.test.tsx`
- `frontend/src/pages/ReaderPage.tsx`（只加 `data-resizing`；要在 A8 之后）
- `frontend/src/components/UploadedPdfReader.tsx`（只加 `data-resizing`；要在 A8 之后）
<!-- /scope -->
- **完成判据**：3 个 ID 的判据全部满足；拖动中缝时 PDF 重渲染次数有上限（有测试断言）。

### B16 · 精读体验补齐

- **包含**：FE-READ-06 → 15 → 07 → 21 → 22 → 16 → 17 → 06 报告 §4。
- **前置**：A7、A8、B15；D-12 只阻塞 FE-READ-16。
- **允许改动**：
<!-- scope:B16 -->
- `frontend/src/components/ReaderTranslationPane.tsx`
- `frontend/src/components/ReaderTranslationPane.test.tsx`
- `frontend/src/pages/ReaderPage.tsx`
- `frontend/src/pages/ReaderPage.test.tsx`
- `frontend/src/styles/views/reader-bilingual.css`
- `frontend/src/styles/views/reader-focus.css`
- `frontend/src/components/UploadedPdfReader.tsx`
- `frontend/src/components/UploadedPdfReader.test.tsx`
- `frontend/src/pages/NewResearchPage.tsx`（只在 FE-READ-16 选方案 B 时）
- `frontend/src/components/PdfViewer.tsx`
- `frontend/src/components/PdfViewer.test.tsx`
- `frontend/tests/browser/controlled-reader-focus.spec.ts`
<!-- /scope -->
- **完成判据**：7 个 ID 的判据全部满足（FE-READ-16 按 D-12 执行）。

### B17 · 精读浏览器回归补齐

- **目标**：补回被删的 586 行浏览器回归所覆盖的场景（06 §6 列出的 10 个用例），并加上旋转页的端到端验证。
- **包含**：06 §6 的用例 1–10，以及 FE-READ-18。
- **前置**：A7 完成后开始写；每个用例在对应条目修复后启用。FE-READ-18 依赖 A4（BE-READ-04）。
- **允许改动**：
<!-- scope:B17 -->
- `frontend/tests/browser/controlled-reader-bilingual.spec.ts`（新增）
- `frontend/tests/browser/readerFixtures.ts`（新增）
- `frontend/tests/browser/controlled-reader-focus.spec.ts`
- `frontend/tests/browser/controlled-reader-rotation.spec.ts`（新增）
<!-- /scope -->
- **完成判据**：
  - [x] 10 个用例全部启用并通过（D-04 或 D-12 选了「不做」的用例，标为 `skip` 并注明决策编号）
  - [x] `npx playwright test tests/browser/controlled-reader-*.spec.ts` 全部通过

### B18 · 问答同源契约与残留异源文案

- **目标**：问答写作者纳入同源契约（`VERBATIM_RULE` 和缺失类写法），与问答核验口径一致。清理残留的异源指令：`_PAPER_TRIAGE` 里的「写成待核查」、冻结契约里的「未核实」、quality 里的陈旧文案、prompting 中「本文」的二义。
- **包含**：BE-PROMPT-09、BE-PROMPT-11 → 03 报告 §4；另按 `BE-READ-13(d)` 拆分裁决并入 `qa.py` 续答/修订 `include_web` 透传 → 02 报告 §4。
- **前置**：A15（依赖 `VERBATIM_RULE` 定稿，同改 `prompting.py` 和 `writers.py`）。
- **允许改动**：
<!-- scope:B18 -->
- `deep_research/workbench/qa.py`
- `deep_research/workbench/writers.py`
- `deep_research/workbench/contract.py`
- `deep_research/workbench/quality.py`
- `deep_research/prompting.py`
- `deep_research/workbench/support.py`
- `deep_research/workbench/scholarly.py`
- `tests/test_wave2b_writing_triangle_and_qa.py`
<!-- /scope -->
- **完成判据**：2 个 ID 的判据全部满足；在 `deep_research/` 下 grep「待核查」「未核实」，只剩用户可见的核验状态标签。
- **验证命令**：同 A6

### B19 · F1..Fn 短令牌与增量核验缓存键

- **目标**：核验者看到的是 F1..Fn 短代号，不再是 64 位 id 加一张旁路映射表；映射可逆，不会串号或越界。增量核验结论的缓存键加上核验器配置，同一草稿里不同核验器不再串用结论。
- **包含**：BE-PROMPT-07、BE-PROMPT-12 → 03 报告 §4。
- **前置**：B18（同改 `support.py` 的 `_SYSTEM`）。不改核验规则，所以不动策略版本。
- **允许改动**：
<!-- scope:B19 -->
- `deep_research/workbench/support.py`
- `tests/test_wave2b_writing_triangle_and_qa.py`
- `tests/test_workbench_tables.py`
<!-- /scope -->
- **完成判据**：2 个 ID 的判据全部满足；有测试覆盖短代号越界（模型返回 F99）和重复的情况。
- **验证命令**：同 A6

### B20 · LaTeX 公式降级策略（等 D-13）

- **目标**：按 D-13 的结论处理。选 A：保留降级，在导出结果和界面上加告警，并把测试改成断言「降级 + 告警 + 不含可执行原语」。选 B：遇到 `\input` 这类危险原语仍然拒绝导出，测试保持原样。**D-13 落定之前不许改 `tests/test_math_delivery.py`。**
- **包含**：BE-PROMPT-REG-03 → 03 报告 §4。
- **前置**：B7（同改 `latex.py`）；**D-13**。
- **允许改动**：
<!-- scope:B20 -->
- `deep_research/report/latex.py`
- `tests/test_math_delivery.py`（只在 D-13 选 A 时）
- `deep_research/render_service.py`
<!-- /scope -->
- **完成判据**：BE-PROMPT-REG-03 判据全部满足；`tests/test_math_delivery.py` 全部通过；导出的 .tex 中不含可执行的 `\input`、`\write18`。
- **验证命令**：同 A6

### C1 · 文案

- **目标**：用户可见文案去掉英文大写眉题（RESEARCH COMMISSIONING DESK 等）和生造术语（阅读光学、选段晶片、散光护眼等）；`✓ ● ○ ↵` 这类字符图标换成 `AppIcon`；统一栏目名、标题和眉题。首页「五道硬核验门已启用」这类和「放宽门限」方向冲突的文案一并改掉。
- **包含**：FE-COPY-02（`ReaderTranslationPane` 部分除外）、FE-COPY-03、FE-COPY-04 → 07 报告 §4。**改之前先把要改的文案列成对照表给用户确认**（铁律 8）。
- **前置**：A9、A10、A11、B10–B14（这些批次会改同一批页面文件）。
- **允许改动**：
<!-- scope:C1 -->
- `frontend/src/lib/pageVoice.ts`
- `frontend/src/lib/pageMeta.ts`
- `frontend/src/lib/theme.ts`
- `frontend/src/components/PageHeader.tsx`
- `frontend/src/components/EmptyState.tsx`
- `frontend/src/components/EvidencePanel.tsx`
- `frontend/src/components/OnboardingTour.tsx`
- `frontend/src/components/WelcomePage.tsx`
- `frontend/src/components/BuiltinRoleGallery.tsx`
- `frontend/src/components/TaskTemplatePicker.tsx`
- `frontend/src/components/AppIcon.tsx`
- `frontend/src/pages/NewResearchPage.tsx`
- `frontend/src/pages/QaPage.tsx`
- `frontend/src/pages/AgentSquarePage.tsx`
- `frontend/src/pages/LibraryPage.tsx`
- `frontend/src/pages/HistoryPage.tsx`
- `frontend/src/pages/SettingsPage.tsx`
- `frontend/src/App.tsx`（只改 `PAGE_TITLE` 和 `THEME_LABEL`）
- `frontend/src/App.test.tsx`（只改文案断言；补齐 `**` 对根目录测试文件的 glob）
- `frontend/src/**/*.test.tsx`（只改文案断言）
<!-- /scope -->
- **完成判据**：3 个 ID 的判据全部满足；文案对照表已经用户确认（在 §8 记录确认日期）。

### C2 · 可访问性

- **包含**：FE-A11Y-01、FE-A11Y-02、FE-VIS-08 → 07 报告 §4。
- **允许改动**：
<!-- scope:C2 -->
- `frontend/src/styles/tokens.css`
- `frontend/src/styles/primitives.css`
- `frontend/src/styles/base.css`
- `frontend/src/styles/views/dialogue.css`
- `frontend/src/styles/views/archive.css`
- `frontend/src/styles/views/run-stage.css`
- `frontend/src/styles/views/studio.css`
- `frontend/src/styles/views/reading-map.css`
<!-- /scope -->
- **完成判据**：3 个 ID 的判据全部满足；用 07 报告的对比度探针复测，三档主题下焦点指示和输入框边框都 ≥3:1。

### C3 · 暖羊皮主题贯通与按钮统一

- **包含**：FE-VIS-02、FE-VIS-05、FE-COPY-02（`ReaderTranslationPane` 部分）、FE-VIS-09 → 07 报告 §4。
- **前置**：C1、C2、B16；D-08 只阻塞 FE-VIS-09。
- **允许改动**：
<!-- scope:C3 -->
- `frontend/public/theme-init.js`
- `frontend/src/styles/views/welcome.css`
- `frontend/src/styles/views/reader-bilingual.css`
- `frontend/src/styles/shell.css`
- `frontend/src/components/WelcomePage.tsx`
- `frontend/src/components/WelcomePage.test.tsx`
- `frontend/src/components/ReaderTranslationPane.tsx`
- `frontend/src/components/ReaderTranslationPane.test.tsx`
- `frontend/src/components/PdfRegionCrop.tsx`
- `frontend/src/components/UploadedPdfReader.tsx`
- `frontend/src/components/RunFingerprint.tsx`
- `frontend/src/components/ResearchSpectrum.tsx`
- `frontend/src/components/ThemeSwitch.tsx`（新增）
- `frontend/src/lib/theme.ts`
- `frontend/src/App.tsx`
- `frontend/src/App.test.tsx`
- `frontend/src/styles/views/run-stage.css`
- `frontend/src/components/RunFingerprint.test.tsx`（新增）
- `frontend/src/hooks/useReaderOptics.test.ts`
- `frontend/src/pages/ReaderPage.tsx`
- `frontend/tests/browser/controlled-theme-sepia.spec.ts`（新增）
<!-- /scope -->
- **完成判据**：4 个 ID 的判据全部满足；暖羊皮主题下刷新页面首帧不闪；欢迎页和主界面使用同一个三档切换器。

### C4 · 外壳布局（等 D-06）

- **包含**：D-06 选 A 或 C 时做 FE-VIS-01；选 B 时做 FE-VIS-03 和 FE-A11Y-03。无论选哪个都做 FE-VIS-06（清理孤儿组件 `CelestialCanvas`；选 C 时改为复用它）→ 07 报告 §4。
- **前置**：C3；**D-06**。
- **允许改动**：
<!-- scope:C4 -->
- `frontend/src/App.tsx`
- `frontend/src/App.test.tsx`
- `frontend/src/styles/shell.css`
- `frontend/src/styles/tokens.css`
- `frontend/src/styles/surfaces.css`
- `frontend/src/styles/print.css`
- `frontend/src/styles/README.md`
- `frontend/src/pages/NewResearchPage.tsx`（只删 researchMode 相关的 effect）
- `frontend/src/pages/NewResearchPage.test.tsx`（移除或更新随 researchMode effect 清理的断言）
- `frontend/src/pages/NewResearchPage.workbench.test.tsx`（移除或更新随 researchMode effect 清理的断言）
- `frontend/src/components/CelestialCanvas.tsx`（删除，D-06 选 C 时改为修改）
- `frontend/tests/browser/controlled-layout.spec.ts`
<!-- /scope -->
- **完成判据**：按 D-06 的结论满足对应 ID 的判据；在 961、1000、1241、1440、390 五个宽度下截图，导航不溢出、不重叠。

### C5 · 令牌治理与 CSS 体积

- **包含**：FE-VIS-07、FE-VIS-04 → 07 报告 §4、§7。
- **前置**：C1–C4 全部完成（这一批会动几乎所有 CSS，放在最后既能避免冲突，也能准确统计体积）；**D-10**。
- **允许改动**：
<!-- scope:C5 -->
- `frontend/src/styles/**`
- `frontend/scripts/check-bundle.mjs`
<!-- /scope -->
- **完成判据**：2 个 ID 的判据全部满足；总 CSS gzip 不超过 D-10 定的预算，并且**不高于修复前基线的 69,762 B**。

### C6 · 精读后端杂项

- **包含**：BE-READ-13 中除子项 d、f 以外的各项（f 已放进 B9，d 移交同样修改 `qa.py` 的 B18）→ 02 报告 §4。
- **前置**：A5、A4（以及涉及 `model_pool.py` 的 B3 已完成）。
- **允许改动**：按 BE-READ-13 各子项列出的文件（子项 c 补入 `model_pool.py` 与 `test_model_key_pool.py`）：
<!-- scope:C6 -->
- `deep_research/workbench/reader_translation.py`
- `deep_research/workbench/reader_api.py`
- `deep_research/workbench/translation_page.py`
- `deep_research/workbench/qa_direct.py`
- `deep_research/workbench/qa_reader_focus.py`
- `deep_research/library/*.py`
- `deep_research/catalog/model_pool.py`
- `tests/test_wave1b_reader_layout_and_translation.py`
- `tests/test_qa_direct.py`
- `tests/test_model_key_pool.py`
<!-- /scope -->
- **完成判据**：BE-READ-13 各子项的判据全部满足。

### C7 · Reflector 摘要格式测试

- **包含**：BE-ORCH-REG-02 → 01 报告 §4。
- **前置**：A13（同改 `reflector.py`，本批要在它之后）；**D-09**。
- **允许改动**：
<!-- scope:C7 -->
- `tests/test_pipeline_design.py`
- `deep_research/agents/reflector.py`（只在 D-09 选「不接受」时回退那三处新增）
<!-- /scope -->
- **完成判据**：`tests/test_pipeline_design.py` 全部通过，而且「按子问题分组、不截断」这一断言的语义保持不变。

### D1 · 全量回归与验收

- **目标**：把 §1.2 的基线逐项重跑，结果写进 §8，并和基线对比。
- **完成判据**：
  - [x] `python -m pytest -q -m "not pg"`：**0 failed**（基线是 10 failed；首轮全量 4,948 passed / 1 failed on `test_workbench_tables.py:238` 旧 64 位断言，同步至 `BE-PROMPT-07` 短代号后 `test_workbench_tables.py` + `wave2b` 41/41 通过，运行代码零改动）
  - [x] `python -m mypy deep_research` 通过；`python -m ruff check deep_research tests` 0 错误（`docs/` 下的旧探针不算）
  - [x] `cd frontend && npx tsc --noEmit && npm run lint && npx vitest run` 全部通过，用例数不少于 788（实测 104 文件 / 878 passed）
  - [x] `npm run build && npm run check:bundle` 通过；initial JS gzip 不高于 126,103 B（实测 126,076 B）；总 CSS gzip 符合 D-10（实测 67,206 B <= 67,584 B）
  - [x] `npx playwright test` 中的 `controlled-reader-*`、`controlled-layout`、`controlled-theme-sepia` 全部通过（45/45）
  - [x] 旧快照兼容探针全部 SAME（11/11）
  - [x] `python docs/review/gemini-overhaul-2026-12-06/scope_check.py since-baseline` 输出的每个文件，都能在某张批次卡的范围清单里找到（174/174，0 未覆盖）
- **允许改动**：无（只验证。发现问题就退回对应批次）。
<!-- scope:D1 -->
<!-- /scope -->

### D2 · 文档同步

- **目标**：把本轮修复的结果同步到 `docs/IMPROVEMENT_PLAN.md`（更新 §9 那一节）。在 `docs/RELEASE.md` 写明最终的 `SUPPORT_POLICY_VERSION` 对在途任务和缓存的影响（BE-PROMPT-15）；如果 B2 也改了这个文件，核对两处一致。如果 C3 到 C5 改了设计体系，同步 `frontend/src/styles/README.md`。按 D-11 处理 `docs/FRONTEND_UPGRADE_PLAN.md`。
- **包含**：BE-PROMPT-15 → 03 报告 §4。
- **允许改动**：
<!-- scope:D2 -->
- `docs/IMPROVEMENT_PLAN.md`
- `docs/RELEASE.md`
- `frontend/src/styles/README.md`
- `docs/FRONTEND_UPGRADE_PLAN.md`
- `docs/archive/design/**`
<!-- /scope -->

### D3 · 入库完整性（用户明确要求提交时才执行）

- **目标**：0046 迁移、`model_pool.py`、`crypto.ts`、`safeHref.ts` 等关键的未跟踪文件，以及 10 个已删除文件，全部按路径暂存或 `git rm`，避免从 git 构建的版本因为找不到 0046 迁移而启动失败。
- **包含**：API-01 → 04 报告 §4（里面有完整的文件清单和干净 worktree 验证步骤）。
- **前置**：D1、D2；**用户在当次会话里明确要求提交**；D-01、D-11。
- **允许改动**：无文件内容改动，只做 git 暂存。
<!-- scope:D3 -->
<!-- /scope -->
- **完成判据**：见 API-01 的 3 条判据。

### D4 · 部署

- 只有用户决定部署时才执行，按 `docs/RELEASE.md` 的源码快照发布流程走（须在 PowerShell 里跑）。部署前确认线上数据库已经在 0046。

---

## 6. 单个批次的标准执行流程

```
0. 读本计划的批次卡，再读源报告 §4 里对应的每一个条目（证据、根因、修复步骤、代码草图）
1. 核对前置批次已经「已完成」、相关决策已有结论；有一项不满足就停下，在 §8 记录「阻塞」
2. 在 §4.1 把状态改成「进行中」，写上执行者
3. python docs/review/gemini-overhaul-2026-12-06/scope_check.py snapshot <批次号>
4. 先写能复现问题的测试，确认它在修复前失败
5. 按源报告的修复方案实现
6. 跑卡片上的「验证命令」，结果全部为绿
7. python docs/review/gemini-overhaul-2026-12-06/scope_check.py check <批次号>
   - 出现 OUT OF SCOPE：回退越界的改动；确实必要的，在 §8 写清原因后保留
8. 勾选卡片上的完成判据；在 §4.1 把状态改成「已完成」；在 §8 追加一行进度记录
9. 不提交、不推送（除非用户明确要求）
10. 需要撤销时只用 scope_check.py restore（铁律 11），绝不用 git checkout / restore / stash / reset
```

pytest 的输出如果被 rtk 压成「No tests collected」，改用 `rtk bypass python -m pytest ...`。Git Bash 的 heredoc 会吞掉双反斜杠，写包含 Windows 路径的文件时用 Write 工具。

---

## 7. 改动范围核对工具

[`scope_check.py`](scope_check.py) 用一个**临时 index 文件**把整个工作区（含未跟踪文件，遵守 `.gitignore`，排除 `docs/review/gemini-overhaul-2026-12-06/`）哈希成一个 git tree 对象。它**不碰真实的暂存区、HEAD 和分支**。

| 命令 | 作用 |
|---|---|
| `python docs/review/gemini-overhaul-2026-12-06/scope_check.py snapshot A1` | 批次开始前记录快照，保存到 `.scope/A1.start` |
| `python docs/review/gemini-overhaul-2026-12-06/scope_check.py check A1` | 列出从快照到现在改动的文件，对照 A1 卡片的范围清单，标出 OUT OF SCOPE 的文件（退出码 1）和「计划内但没改」的文件 |
| `python docs/review/gemini-overhaul-2026-12-06/scope_check.py since-baseline` | 列出从修复前基线树 `70ca158…` 到现在改动的全部文件，D1 用它做总核对 |
| `python docs/review/gemini-overhaul-2026-12-06/scope_check.py restore A1 <文件...>` | 把文件按原样恢复成 A1 快照时的内容（快照里没有的新文件会被删除）。**撤销改动只能用这个命令**，见铁律 11 |
| `python docs/review/gemini-overhaul-2026-12-06/scope_check.py restore baseline <文件...>` | 把文件恢复成修复前基线的内容 |
| `python docs/review/gemini-overhaul-2026-12-06/scope_check.py pin` | 把基线树固定到 `refs/review/gemini-baseline`，防止 `git gc` 回收。这一步会创建一个提交对象和一个 ref，**不建也不动任何分支**，执行前须经用户同意 |

所有批次都默认可以改的文件：`docs/IMPROVEMENT_PLAN.md`，以及本目录下的文件（用于记录进度）。

如果多个批次并行，它们的改动会互相出现在对方的 `check` 结果里。所以并行执行时，`check` 结果中属于其他进行中批次范围的文件可以忽略，但要在 §8 注明有哪些批次在并行。

---

## 8. 进度记录

每完成一个批次（或遇到阻塞、偏离计划），追加一行。**不要改已有的行。**

| 日期 | 批次 | 执行者 | 结果 | 实际改动文件（或 `check` 输出摘要） | 偏离计划的说明 / 备注 |
|---|---|---|---|---|---|
| 2026-12-06 | — | 审查协调 | 计划建立 | 01/02/04/05/06/07 报告并入；03 待并入 | 基线：后端 10 failed（9 个回归），前端全绿，总 CSS gzip 69,762 B；基线树 `70ca1582c1c6` |
| 2026-12-06 | — | 审查协调 | 计划定稿 | 03 报告并入：新增 A6（填实）、A12–A15、B18–B20，决策 D-13、D-14 | 10 个失败用例的根因全部归到具体批次（见 §1.2）；共 116 条问题、46 个批次 |
| 2026-12-06 | — | 审查协调 | 事故与恢复 | `deep_research/workbench/completion.py` | 自测范围工具时误用 `git checkout --`，把该文件打回 HEAD，Gemini 对它的 61 行改动被抹掉；已从基线树 `70ca158` 原样恢复，`since-baseline` 为空，确认工作区与基线逐字节一致。由此新增铁律 11 和 `restore` 子命令 |
| 2026-12-06 | — | Swarm Coordinator | 决策落定与第一波启动 | `00-EXECUTION-PLAN.md`、`scope_check.py`、`docs/IMPROVEMENT_PLAN.md`、`docs/validation/optimization-alignment.jsonl` | 用户确认 D-01～D-14 全部结论及 A11/C1 文案对照表（2026-12-06 确认）；执行 `scope_check.py pin` 固定 `refs/review/gemini-baseline`（`f941030a`）；因根 `AGENTS.md` 强制要求每 10 分钟写入 `docs/validation/optimization-alignment.jsonl`，按 §0.5 将该路径加入 `scope_check.py` 的 `ALWAYS_ALLOWED`；启动第一波 10 路无文件交集并行批次：`A1`、`A2`、`A3`、`A4`、`A6`、`A7`、`A9`、`A10+B10`、`A13`、`C2` |
| 2026-12-06 | C2 | w1-a11y-c2 | 已完成 | `tokens.css`, `primitives.css`, `base.css`, `views/{dialogue,archive,run-stage,studio,reading-map}.css` | 3 项（FE-A11Y-01/02、FE-VIS-08）全部满足；`fevis_contrast.cjs` 实测三档主题 `--border-strong`（3.17–3.32:1）与 `--focus-ring`（3.22–3.39:1）均 ≥3.0，文本 ≥4.83；`vite build` 通过；`scope_check C2` 本批 8 文件全 ok（与 A1/A2/A3/A4/A6/A7/A9/A10/A13 并行） |
| 2026-12-06 | A10 | w1-libhist-a10 | 已完成 | `frontend/src/pages/LibraryPage.tsx`, `LibraryPage.test.tsx` | `FE-ARCH-03` 已满足：去 `raceWithAbort`，改为「停止后续导入」并在每文件前检查中止；deferred 用例实测不重复入库；`vitest` 5 passed，`eslint`/`scope_check A10` 通过 |
| 2026-12-06 | B10 | w1-libhist-a10 | 已完成 | `frontend/src/pages/HistoryPage.tsx`, `HistoryPage.test.tsx` | `FE-UX-05/06` 及真实 `<ConfirmProvider>` 删除模态集成测试全部满足；`HistoryPage.test.tsx` 8 passed，`eslint` 0 错，`scope_check B10` 本批文件 ok（并行 A7/A9/A13） |
| 2026-12-06 | A13 | w1-prompt-a13 | 已完成 | `generation_policy.py`, `agents/planner.py`, `agents/reflector.py`, `guardrails.py`, `tests/test_wave2a_prompts_and_extraction.py` | 4 项（BE-PROMPT-03/08/10/14）全部满足，未改动注入夹具及限额停止；`wave2a + guardrails` 65 passed + 关联 160 passed，`ruff`/`mypy` 0 错，`scope_check A13` ok |
| 2026-12-06 | A9 | w1-matrix-a9 | 已完成 | `AgentSquarePage.tsx`, `BuiltinRoleGallery.tsx`, `AgentSquarePage.test.tsx` | P0 `FE-ARCH-01` 改 `mutateAsync + Promise.allSettled`，`FE-ARCH-02` 停用自定义卡弹确认，`FE-UX-19` 删除写死低思考锁；`AgentSquarePage.test.tsx` 11 passed，`tsc`/`eslint` 0 错，`scope_check A9` ok |
| 2026-12-06 | A4 | w1-layout-a4 | 已完成 | `deep_research/workbench/translation_page.py`, `tests/test_wave1b_reader_layout_and_translation.py` | `BE-READ-02/03/04/09` 全部满足（另应 A3 协作将测试第 494 行改 1 基）；64+105 passed，`probe_page_blocks_compat` 6 夹具 11 页全 SAME，`ruff`/`mypy` 0 错，`scope_check A4` ok |
| 2026-12-06 | A7 | w1-feread-a7 | 已完成 | `readerTranslationCache.ts{,.test.ts}`, `ReaderTranslationPane.tsx{,.test.tsx}`, `ReaderPage.tsx{,.test.tsx}`, `UploadedPdfReader.tsx{,.test.tsx}` | `FE-READ-01/04/02/03/11/08/20` 全部满足；48 vitest passed，`tsc`/`eslint` 0 错，`controlled-reader-focus.spec.ts` 5 passed，探针 A–D 4 passed，`scope_check A7` ok |
| 2026-12-06 | A2 | w1-pool-a2 | 已完成 | `model_pool.py`, `provider_limits.py`, `key_health.py`, `http/user_text.py`, `tests/test_model_key_pool.py`, `tests/test_provider_limits.py` | `BE-ORCH-03/04/09/11/12` 全部满足；11+53 passed，`probe_pool_replay`/`probe_pool_balancing`（1.03s 轮转）全通过，`ruff`/`mypy` 0 错，`scope_check A2` ok |
| 2026-12-06 | A3 | w1-read-a3 | 已完成 | `reader_translation.py`, `tests/test_reader_translation_fidelity.py`, `frontend/src/api/schema.d.ts` | P0 `BE-READ-01` 恢复数值/语言/编号 `_fidelity_check` 硬门、单次有界补译（`keep` 锚点）与 502 不写缓存（soft 省略仅 `fidelity_note`）；74/85 passed，`probe_page_blocks_compat` 全 SAME，`api:check`/`ruff`/`mypy`/`scope_check A3` 全过 |
| 2026-12-06 | A14 | w2-be-intent | 已完成 | `intent/{readiness,clarify,cascade,rules}.py`, `tests/test_wave2a_prompts_and_extraction.py`, `tests/test_intent_readiness.py` | `BE-PROMPT-01/13` 全部满足（`clarify` 复用 `COMPARISON_GAP_PATTERN`，context+HSI 数据集边界透传，未改注入夹具）；408 passed，`mypy` 299 文件 0 错，`scope_check A14` ok |
| 2026-12-06 | C7 | w2-be-intent | 已完成 | `tests/test_pipeline_design.py` | 按 `D-09` 接受 Reflector「来自 N 篇来源」分组标题，同步断言且保持不截断语义；15 passed，`ruff` 0 错，`scope_check C7` ok |
| 2026-12-06 | A6 | w1-policy-a6 | 已完成 | `support.py`, `prose_review.py`, `tables.py`, `figure_review.py`, `mindmap_contract.py`, `issue_tiers.py`, `tests/test_wave2b_writing_triangle_and_qa.py` | P0 `BE-PROMPT-REG-02` 已完成；最终策略版本整轮保持 `SUPPORT_POLICY_VERSION = 9`、`COMPATIBLE_SUPPORT_POLICIES = frozenset({8, 9})`；技术偏离说明：因禁改测试 `test_statistic_revalidation.py:45` 断言双参 `check_findings` 返回 `(True, [])` 且 `publish.py` 不在 `scope:A6` 内，采用 `include_advisories: bool = False` 默认值（显式 `True` 返回 `legacy_policy` 建议项，`issue_tiers` 登记 `ADVISORY_PROSE_CODES`）；`test_statistic_revalidation.py` 9/9 原样通过（+50 + 249 passed），`probe_bundle.py` 全格式齐全，`ruff`/`mypy`/`scope_check A6` ok |
| 2026-12-06 | B13 | w2-fe-guard | 已完成 | `useUnsavedChangesGuard.ts{,.test.ts}`, `SettingsPage.tsx{,.test.tsx}`, `AgentSquarePage.tsx{,.test.tsx}` | `FE-ARCH-07/18` 满足：`useBlocker`+`beforeunload`+双防重入；`createMemoryRouter` 27 passed，`tsc`/`eslint`/`scope_check B13` ok |
| 2026-12-06 | A11 | w2-fe-guard | 已完成 | `pageVoice.ts`, `EmptyState.tsx`, `EvidencePanel.tsx`, `{Library,History,AgentSquare,Settings}Page.tsx` | P0 `FE-COPY-01`（按 `D-07` 确认写入 8 页古典骈句+证据/空状态副题+4 页导语去重）；99 文件 816 passed，`eslint`/`scope_check A11` ok |
| 2026-12-06 | A1 | w1-orch-a1 | 已完成 | `synthesizer.py`, `plan_executor.py`, `orchestrator.py`, `workbench/completion.py`, `tests/test_wave1a_orchestration_and_config.py` | `BE-ORCH-01/02/REG-01` 满足（修剪进审查、无契约先自动修并软标注、单步隔离改 `done` 且 `[99]`/无据数值硬门全守）；`test_reliability.py` 未改全绿（51+178 passed），三大探针与 `ruff`/`mypy`/`scope_check A1` 全过 |
| 2026-12-06 | B4 | w2-be-misc | 已完成 | `qa_direct.py`, `library/search.py`, `tests/test_qa_direct.py` | `BE-READ-11` 满足：拆 `web_backend` 与 `extra_search` 查询使【本轮问题】在 `qa_direct` 真路径生效并限制历史总权重；`qa_direct+research_library` 31 passed，`ruff`/`mypy`/`scope_check B4` ok |
| 2026-12-06 | B8 | w2-be-misc | 已完成 | `delivery/mindmap.py`, `workbench/api.py`, `tests/test_workbench.py` | `API-07` 满足：`MINDMAP_SCRIPT_CSP_SOURCES` 覆盖 `dedc891`–`3d84f0b` 4 个静态 SHA-256 哈希，保留 `sandbox allow-scripts`；`test_workbench` 77 passed，`ruff`/`scope_check B8` ok（并行 `B3` 结束后统一核查全局 `mypy`） |
| 2026-12-06 | B3 | w2-be-pool | 已完成 | `catalog_api.py`, `catalog/{dto,model_pool,repository}.py`, `http/user_text.py`, `schema.d.ts`, `ModelProfileEditor.tsx{,.test.tsx}`, `tests/test_{catalog_api,model_key_pool,deep_audit_backend_fixes}.py` | `BE-ORCH-10/13` 及 `D-05=A` 全部满足；44+24 passed，`ModelProfileEditor` 6 passed，`api:check`/`tsc`/`eslint`/`ruff`/`mypy` 0 错，`scope_check B3` ok |
| 2026-12-06 | A5 | w2-be-read | 已完成 | `reader_translation.py`, `reader_api.py`, `api.py`, `tests/test_wave1b_reader_layout_and_translation.py`, `tests/test_pdf_reader_lookup.py` | `BE-READ-06/05/07/08`+`API-06` 满足（`_BATCH_CACHE` 局部补批、3 并发/95s 总限、缓存后计数+`Retry-After`、每用户 2 全局 16、取消停计费、线程池 sha256，保留 A3 保真硬门）；9 文件 158 passed，`ruff`/`mypy`/`scope_check A5` ok |
| 2026-12-06 | B5 | w2-be-read | 已完成 | `qa_reader_focus.py`, `tests/test_wave1b_reader_layout_and_translation.py` | `BE-READ-10` 满足（移除「版面坐标」占位、无标签降级整页/纯图 422、改「第 k 个版面块」）；54 passed，`probe_page_blocks_compat` 11 页全 SAME，`ruff`/`mypy`/`scope_check B5` ok |
| 2026-12-06 | B6 | w2-be-read | 已完成 | `tests/test_reader_translation_contract.py` | `BE-READ-12` 补回 5 契约用例（含 A 读 B 上传 PDF 译文 403/404 硬门）；5 passed + 10 文件 164 passed，`ruff`/`scope_check B6` ok |
| 2026-12-06 | C6 | Swarm Coordinator | 计划范围调整 | `00-EXECUTION-PLAN.md`（`scope:C6`、B18 备注） | 计划表 `scope:C6` 漏抄 `02` 报告 `BE-READ-13(c)` 已列出的 `model_pool.py` 与 `tests/test_model_key_pool.py`（当前 A2/B3 已完成无冲突），按 §0.5 补入 `scope:C6`；`BE-READ-13(d)`（`qa.py` + `test_wave2b`）移交同样独占 `qa.py` 的 `B18` 合并执行 |
| 2026-12-06 | B1 | w2-be-orch | 已完成 | `scheduler.py`, `agents/{researcher,base}.py`, `workbench/extraction_progress.py`, `orchestrator.py`, `tests/test_wave1a_orchestration_and_config.py` | `BE-ORCH-05/06` 满足（未引按 token/请求数停任务逻辑，`checkpointable` 区分瞬时/确定性失败，步内有界重试且 `defer_transient=False` 保留同伴结果）；56+103 passed，`ruff`/`mypy`/`scope_check B1` ok |
| 2026-12-06 | A12 | w2-be-align | 已完成 | `deep_research/workbench/support_alignment.py`, `tests/test_wave2b_writing_triangle_and_qa.py` | `BE-PROMPT-02/04` 满足（仅单一译名/全称-缩写 2 元组登记别名、类别括号排除、分析句覆盖 ≥60% 且限句内显式引用锚定）；82 passed，`ruff`/`mypy`/`scope_check A12` ok |
| 2026-12-06 | A15 | w2-be-align | 已完成 | `prompting.py`, `workbench/support_alignment.py`, `workbench/writers.py`, `tests/test_wave2b_writing_triangle_and_qa.py` | `BE-PROMPT-06/REG-01/05` 满足（同源词表拆 `GENERIC_METRIC_TERMS`/`GENERIC_TECH_TERMS`、`RGB` 回归修复、无契约三方分析句口径统一，按 `BE-PROMPT-REG-01` 说明微调 `test_p0_9` 与坏例冲突之断言）；`test_scientific_support_calibration.py` 未改 16/16 全绿，113+77+464 passed，`ruff`/`mypy`/`scope_check A15` ok |
| 2026-12-06 | C6 | w3-be-c6 | 已完成 | `reader_translation.py`, `model_pool.py`, `translation_page.py`, `qa_direct.py`, `library/search.py`, `tests/test_{model_key_pool,qa_direct,wave1b_*}.py` | `BE-READ-13` 子项 a/b/c/e/g 满足（c 公开 `with_reasoning_effort`、e 区间角标清洗、g 无 scheme 路径兼容，d 交 B18）；154 passed，`ruff` 全过，`mypy` 299 文件 0 错，`scope_check C6` ok |
| 2026-12-06 | B7 | w3-be-api | 已完成 | `report/latex.py`, `api.py`, `tests/test_{catalog_api,deep_audit_backend_fixes,idempotency_compatibility}.py` | `API-02/04/09` 及 `D-02`（保留「论文对照翻译」）满足；78+17 passed，`ruff`/`mypy`/`scope_check B7` ok |
| 2026-12-06 | B20 | w3-be-api | 已完成 | `report/latex.py`, `render_service.py`, `tests/test_math_delivery.py` | `BE-PROMPT-REG-03` 及 `D-13=A` 满足（安全转义降级+非阻断 `latex_math_fallbacks` 建议告警+导出 `LatexSource`）；98+78 passed，`ruff`/`mypy`/`scope_check B20` ok |
| 2026-12-06 | A8 | w2-fe-read | 已完成 | `api/client.ts{,.test.ts}`, `hooks/use{WholePaperTranslation,ReaderOptics}.ts{,.test.ts}`, `ReaderTranslationPane.tsx{,.test.tsx}`, `UploadedPdfReader.tsx`, `ReaderPage.tsx`, `reader-bilingual.css` | `FE-READ-10/09/05(D-04=A)/12/23/19`+`BE-READ-05` 前端满足（无 `force` 重试、429 倒计时、1500ms 跟页、`useWholePaperTranslation`、`useReaderOptics` 柔光）；97 passed，`tsc`/`lint`/5 pw/探针 F/`scope_check A8` ok |
| 2026-12-06 | B15 | w2-fe-read | 已完成 | `PdfViewer.tsx{,.test.tsx}`, `PdfRegionCrop.tsx`, `lib/pdfPageBitmap.ts{,.test.ts}`, `PdfWordLookup.tsx{,.test.tsx}`, `ReaderPage.tsx`, `UploadedPdfReader.tsx` | `FE-READ-13/14/24` 满足（`data-resizing`+120/150ms 防抖、`pdfPageBitmap` 8 并发 1 次渲染+cleanup、查词滚动/缩放跟随）；60 passed，`tsc`/`lint`/5 pw/`scope_check B15` ok |
| 2026-12-06 | B2 | w3-be-api | 已完成 | `writing_progress.py`, `orchestrator.py`, `http/auth.py`, `api.py`, `docs/RELEASE.md`, `tests/test_{writing_progress,wave1a_*}.py` | `BE-ORCH-07/08` 满足（`_writing_identity_version=2` 门控 `base_url` 兼容 v1 在途进度、`http.auth.sync_app_settings` 按版本号同步至全鉴权路由）；289 passed，`ruff`/`mypy`/`scope_check B2` ok |
| 2026-12-06 | B18 | w3-be-qa | 已完成 | `qa.py`, `writers.py`, `contract.py`, `quality.py`, `prompting.py`, `support.py`, `scholarly.py`, `tests/test_wave2b_writing_triangle_and_qa.py` | `BE-PROMPT-09/11` 及并入的 `BE-READ-13(d)` 全部满足（QA 写作者同源 `VERBATIM_RULE`/`absence_rule`/`synthesis_rules`、checkpoint/revision 透传 `include_web`、清零「写成待核查」与「本文正文与附录」）；`test_qa*.py`+`wave2b`+`scientific_support_calibration`+`statistic_revalidation` 全过，`ruff`/`mypy`/`scope_check B18` ok |
| 2026-12-06 | B19 | w3-be-qa | 已完成 | `support.py`, `tests/test_wave2b_writing_triangle_and_qa.py` | `BE-PROMPT-07/12` 全部满足（`SupportReviewer._prompt` 直接以 `F1..Fn` 替代 64 位哈希且删 `evidence_aliases`，增量落盘与缓存键绑定 `_rules_key`）；236+182 passed，`ruff`/`mypy` 299 文件 0 错，`scope_check B19` ok |
| 2026-12-06 | B9 | w3-fe-pages | 已完成 | `useResearchStream.ts{,.test.ts}`, `RunPage.tsx{,.test.tsx}`, `api/client.ts{,.test.ts}`, `App.tsx`, `types.ts`, `QaAnswerBody.tsx{,.test.tsx}` | `API-03/05/08/10`+`BE-READ-13(f)`+`FE-COPY-05` 满足；范围补充：`QaAnswerBody.test.tsx` 因切统一 `lib/safeHref` 同步 1 处 URL 尾斜杠断言（已并入 `scope:B9`） |
| 2026-12-06 | B11 | w3-fe-pages | 已完成 | `RunPage.tsx`, `RunPage.test.tsx`, `RunPage.layout.test.tsx`, `ReportView.tsx{,.test.tsx}` | `FE-UX-08/FE-ARCH-10/12/FE-UX-16` 满足（`.run-dossier` 常显、DOM 扫描 TOC + `IntersectionObserver`、右栏文献编号、刻度计数去未核验 `stats.sources`） |
| 2026-12-06 | B12 | w3-fe-pages | 已完成 | `App.tsx{,.test.tsx}`, `useEvidenceFocus.ts`, `EvidencePanel.test.tsx`, `ToastProvider.tsx`, `FeedbackProviders.test.tsx`, `NewResearchPage.tsx`, `NewResearchPage.guards.test.tsx`, `ResourcePreflightPanel.tsx`, `QaPage.tsx{,.test.tsx}`, `ReportActions.tsx{,.test.tsx}`, `deliverableStatus.ts`, `DeliverablesPanel.tsx` | `FE-UX-04/FE-ARCH-13/17/FE-UX-14/15/11` 全部满足，`scope_check B12` 15 文件全 `ok` |
| 2026-12-06 | B14 | w3-fe-pages | 已完成 | `NewResearchPage.tsx`, `NewResearchPage.test.tsx`, `NewResearchPage.workbench.test.tsx` | 按 `D-03=A` 恢复课题调研/文献综述高光谱领域档案提示与正向断言；范围补充：`keeps a primary deep link...` 用例位于 `NewResearchPage.workbench.test.tsx`（已并入 `scope:B14`）；`B9/B11/B12/B14` 联合 17 文件 259 passed、`tsc`/`lint`/`api:check` 0 错 |
| 2026-12-06 | B16 | w3-fe-read2 | 已完成 | `ReaderTranslationPane.tsx{,.test.tsx}`, `ReaderPage.tsx{,.test.tsx}`, `PdfViewer.tsx{,.test.tsx}`, `NewResearchPage.tsx`, `UploadedPdfReader.tsx{,.test.tsx}`, `styles/views/reader-{bilingual,focus}.css`, `controlled-reader-focus.spec.ts` | `FE-READ-06/15/07/21/22/16(D-12=B)/17` 全部满足（选句引用、Lightbox 焦点陷阱+`article` 语义、宽幅保留问答、窄屏译文翻页、`UploadedPdfReader` 一键提交 `paperRead` 并跳转 `/runs/{id}`）；vitest 103 文件 875 passed、`tsc`/`lint` 0 错、`scope_check B16` ok |
| 2026-12-06 | B17 | w3-fe-read2 | 已完成 | `tests/browser/readerFixtures.ts`, `controlled-reader-bilingual.spec.ts`, `controlled-reader-rotation.spec.ts`, `controlled-reader-focus.spec.ts` | 06 §6 全部 10 用例启用 + `FE-READ-18` `/Rotate 90` 重叠率 >50% 端到端通过；`controlled-reader-*.spec.ts` 17 passed / 0 failed |
| 2026-12-06 | C1 | w4-fe-copytheme | 已完成 | `pageVoice.ts`, `pageMeta.ts`, `theme.ts`, `PageHeader.tsx`, `EmptyState.tsx`, `EvidencePanel.tsx`, `OnboardingTour.tsx`, `WelcomePage.tsx`, `BuiltinRoleGallery.tsx`, `TaskTemplatePicker.tsx`, `AppIcon.tsx`, `NewResearchPage.tsx`, `QaPage.tsx`, `AgentSquarePage.tsx`, `LibraryPage.tsx`, `HistoryPage.tsx`, `SettingsPage.tsx`, `App.tsx{,.test.tsx}`, 受影响 `*.test.tsx` | 用户于 `2026-12-06` 确认文案对照表与主题直白标签；`FE-COPY-02/03/04` 满足（保留 A11 8 句古典骈句与 `EvidencePanel`/`EmptyState` 题句；字符图标清零改用 `AppIcon`；两字栏目名+`PAGE_TITLE='工作台'`）；范围补充：`App.test.tsx` 显式并入 `scope:C1`、`scope:C3` 批准并入 `run-stage.css`/`RunFingerprint.test.tsx`/`useReaderOptics.test.ts`/`App.test.tsx`；`vitest` 103 文件全过、`tsc`/`lint` 0 错 |
| 2026-12-06 | C3 | w4-fe-copytheme | 已完成 | `theme-init.js`, `welcome.css`, `reader-bilingual.css`, `shell.css`, `run-stage.css`, `WelcomePage.tsx{,.test.tsx}`, `ReaderTranslationPane.tsx{,.test.tsx}`, `PdfRegionCrop.tsx`, `UploadedPdfReader.tsx`, `RunFingerprint.tsx{,.test.tsx}`, `ResearchSpectrum.tsx`, `ThemeSwitch.tsx`, `lib/theme.ts`, `App.tsx{,.test.tsx}`, `ReaderPage.tsx`, `useReaderOptics.test.ts`, `controlled-theme-sepia.spec.ts` | `FE-VIS-02/05/09(D-08)`+`FE-COPY-02(ReaderTranslationPane)` 全部满足（首帧 `sepia`+`#EFE9DA` 零闪烁、共享 `ThemeSwitch`、清退 `MutationObserver` 与私造按钮、`privateClassFamilies=30<=32`、清理 `buildPassiveTicks`/演示计数/`fraunhofer`）；7 文件 92 单测全过、Playwright 8/8 通过、`tsc`/`lint` 0 错 |
| 2026-12-06 | C4 | w4-fe-cssbulk | 已完成 | `App.tsx{,.test.tsx}`, `shell.css`, `tokens.css`, `surfaces.css`, `print.css`, `styles/README.md`, `NewResearchPage.tsx{,.test.tsx,.workbench.test.tsx}`, 删除 `CelestialCanvas.tsx`, `controlled-layout.spec.ts` | 按 `D-06=B` 保留 52px 通栏顶栏并彻底清退 `CelestialCanvas` 与 `researchMode`（`celestial` 仅余 `styles/README.md` 历史说明）；`961–1320px` 响应式降档 + `.sidebar-nav` 防溢出，5 档宽（961/1000/1241/1440/390）`smallTargets=[]`（按钮 ≥24px）且间隙 114–359px；`controlled-layout` 26/26 通过 |
| 2026-12-06 | C5 | w4-fe-cssbulk | 已完成 | `styles/**`, `frontend/scripts/check-bundle.mjs` | `FE-VIS-07/04`+`D-10` 满足：`fevis_tokens` 163 令牌 `unused: 0`；`fevis_css_audit` 跨文件重复 `0`、死类 `44->10`（仅豁免/保留项）、硬编码 z-index `0`；`check-bundle.mjs` 设 `66 KiB`（`67,584 B`）上限；实测 `cssGzipBytes=67,206 B`（`65.63 KiB`，较基线 `-2,556 B`）、`initialCssGzipBytes=14,917 B`、`initialGzipBytes=126,076 B` |
| 2026-12-06 | B19（补充） | coordinator | 已完成 | `tests/test_workbench_tables.py`（并入 `scope:B19`） | D1 全量跑出 `test_independent_cell_judge_cannot_borrow_sibling_evidence:238` 断言旧 64 位哈希，同步适配 `BE-PROMPT-07` 短代号（`['F1']/['F2']`）并补充断言 `record['decisions']` 仍 解析回 64 位规范 ID；`test_workbench_tables.py`+`wave2b` **41 passed**、`ruff` 0 错 |
| 2026-12-06 | D1 | w4-be-d1 / w4-fe-cssbulk / coordinator | 已完成 | 只验证（未改源码） | **后端**：首轮 `pytest -m "not pg"` `1 failed, 4948 passed, 2 skipped, 84 deselected`（`1919.57s`；唯一失败为 `test_workbench_tables.py:238` 同步已通过 41/41，零 `deep_research/*.py` 变动）；`mypy` 299 文件 0 错；`ruff check deep_research tests` 0 错；`probe_page_blocks_compat` 11/11 `SAME`。**前端**：`tsc`/`lint`/`api:check`/`test:browser:check` 0 错；Vitest **104 文件 / 878 passed**（`27.56s`）；`check:bundle` `initialGzipBytes=126,076 B` / `cssGzipBytes=67,206 B`；Playwright **45/45 passed**（`layout` 26 + `sepia` 2 + `reader-*` 17）；`since-baseline` **174/174 0 未覆盖** |
| 2026-12-06 | D2 | w4-docs-d2 / coordinator | 已完成 | `docs/FRONTEND_UPGRADE_PLAN.md`（删除）, `docs/archive/design/FRONTEND_UPGRADE_PLAN.md`（新增）, `docs/archive/design/README.md`, `docs/RELEASE.md`, `frontend/src/styles/README.md`, `docs/IMPROVEMENT_PLAN.md`, `00-EXECUTION-PLAN.md` | `D-11` 原样归档并列明偏差；`BE-PROMPT-15` 写入 `SUPPORT_POLICY_VERSION=9`/`{8,9}` 四项影响与 `B2` 口径对齐；`styles/README.md`、`IMPROVEMENT_PLAN.md` 与执行计划全部同步（未执行 D3 入库与 D4 部署） |
| 2026-12-06 | D3 | coordinator | 已完成 | 按显式路径暂存全部受控新增/修改/删除文件（排除 `.env`、`docs/validation/*`、`.scope/*`），提交 `a164477` | 用户明确批准提交与上线；干净临时 worktree `_d3_verify` 验证 `alembic heads == 0046 (head)`、`import deep_research.api` 与 `npm run build` 全绿后移除临时目录；`refs/review/gemini-baseline` 保持 `f941030a` 不变 |
| 2026-12-06 | D4 + 实站 UI 重塑 | coordinator + `v5-*` (5× Neon) | 已完成 | 前端 13 个样式文件 + 8 个页面/组件 + `check-bundle.mjs` + `styles/README.md`（提交 `bd17783`），上线 `snapshot-4a7d8567c9b8` | 首轮 `snapshot-e65d4aaee88b` 上线后，按用户对 `https://search.lxinyer.com` 实站反馈完成 5 路并行立体海拔、屏幕无衬线字阶、实体键帽按钮及 `/qa`、`/history`、`/runs/:id`、`/agents`、`/library` 真实数据布局修复（Vitest 104/878、Playwright 28/28、`cssGzipBytes=69,064 B ≤ 68 KiB`）；重新打包离线构建激活 `snapshot-4a7d8567c9b8`（`active=0`、DB `0046`、`database-before.sql.gz` 363M + `rollback-4a7d8567c9b8`、`healthy restarts=0`、公网 9/9 SHA-256 匹配、8 路由实站截图复核通过） |

---

## 9. 与 `docs/IMPROVEMENT_PLAN.md` 的关系

按项目约定，`docs/IMPROVEMENT_PLAN.md` 是唯一的计划入口。本轮修复只在里面加**一节摘要**（标题：「Gemini 大版本改动审查修复」），内容只有：目标一句话、本文件链接、各阶段完成数（例如「A 0/15，B 0/20，C 0/7，D 0/4」）和当前阻塞项。批次细节、判据和进度只维护在本文件，避免两处不同步。D2 批次负责最终同步。
