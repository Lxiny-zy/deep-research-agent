# 历史设计与产品建议

归档日期：2026-11-17（2026-12-06 补充归档 `FRONTEND_UPGRADE_PLAN.md`）。本目录保存从 `docs/` 主目录移出的历史设计文档。前四份文件仅增加归档提示、原文保留，`FRONTEND_UPGRADE_PLAN.md` 原样归档未修改正文；其中的“当前”“待实现”、行号和交接指令属于原方案语境，不能直接用于继续开发。

当前入口：[唯一主计划](../../IMPROVEMENT_PLAN.md)、[文档与配置索引](../../README.md)、[前端设计系统](../../../frontend/src/styles/README.md)、[工作流阶段状态说明](../../WORKFLOW_REDESIGN.md)。

## 归档对应关系

| 原位置 | 归档文件 | 与当前项目的关系 |
| --- | --- | --- |
| `docs/THEME_COPYWRITING_AND_FRONTEND_DESIGN.md` | [主题文案与前端设计建议](THEME_COPYWRITING_AND_FRONTEND_DESIGN.md) | 旧光谱主题的诊断与多个候选方向；当前样式与文案按前端设计系统及实际源码维护 |
| `docs/FRONTEND_COPYWRITING_AND_THEME_IMPLEMENTATION_PLAN.md` | [前端文案与主题实现方案](FRONTEND_COPYWRITING_AND_THEME_IMPLEMENTATION_PLAN.md) | 原光谱实现指令，引用的 `spectralLines.ts`、`spectrumRender.ts` 已不在当前工作区；不再是可执行规范 |
| `docs/FRONTEND_EDITORIAL_REDESIGN_PLAN.md` | [前端主题重塑方案](FRONTEND_EDITORIAL_REDESIGN_PLAN.md) | 包含多轮视觉设想及已失效的组件引用；当前欢迎页使用文献引用网络，样式另有 `journal/` 覆盖层 |
| `docs/PRODUCT_IMPROVEMENTS.md` | [旧产品改进建议](PRODUCT_IMPROVEMENTS.md) | 保留十项原建议，下面仅映射实现位置；优先级和完成状态由唯一主计划维护 |
| `docs/FRONTEND_UPGRADE_PLAN.md` | [前端深度审计与整体升级优化方案](FRONTEND_UPGRADE_PLAN.md) | 2026-12-06 原样归档（`D-11`，未修改正文）；部分设计目标、预算口径与测试基线已与审查事实及用户裁决存在偏差，见下节说明，不再作为当前执行规范 |

2026-11-17 归档的前三份文件归档前未被 Git 跟踪，本次保留其完整正文，不假定旧版本已经存在于仓库历史。
归档文件内的原路径不做批量替换，追溯时以本表映射为准。

## `FRONTEND_UPGRADE_PLAN.md` 与审查事实及用户裁决的主要偏差

依据 `docs/review/gemini-overhaul-2026-12-06/` 全量审查结论与对应用户裁决，归档原文存在以下核心偏差，后续开发与验收不得再按该文档执行：

1. **顶栏与背景画布（`D-06=B`）**：最终裁决为保留 `52px` 通栏顶栏并彻底清退 `CelestialCanvas`；原方案仅将 `CelestialCanvas` 改为非首页静态单帧几何弧线，未将其清退，且未体现保留 `52px` 通栏顶栏的最终口径。
2. **总 CSS gzip 预算（`D-10`）**：总 CSS gzip 预算已收紧调整为不超过 `66 KiB`（`67,584 B`）；原方案仍沿用旧上限 `85 KiB`（及阶段目标 `<= 55 KiB`）。
3. **前端界面文案与语调（`C1`、`D-07`）**：最终按 `C1` 与 `D-07` 清退英文大写眉题与生造术语，恢复古典骈句与直白按钮标签；原方案未覆盖该文案纠偏裁决。
4. **修复前测试基线事实**：审查实测修复前基线实际存在 **10 个 pytest 失败**，并非原方案或后续声明所称联合门禁已通过；前后端真实测试基线与验收状态统一以 [唯一主计划](../../IMPROVEMENT_PLAN.md) 与实际验证记录为准。

## 旧产品建议的实现关联

此表用于查找原建议对应的代码和契约，不重新认定完成度，也不创建独立待办。源码关系按整理时本地工作区核对；上线与验收仍查主计划、发布记录及质量矩阵。

| 原建议 | 当前阅读入口 | 关联边界 |
| --- | --- | --- |
| 后端 1：策略契约独立于工作流 | [TaskContract](../../../deep_research/workbench/contract.py)、[ExecutionPlan](../../../deep_research/planning.py) | 用户任务契约与执行计划已有独立数据结构；不据此认定原方案的全部策略能力已实现 |
| 后端 2：问题驱动回流 | [阶段投影](../../../deep_research/workbench/workflow_state.py)、[下一步动作](../../../frontend/src/components/RunNextStep.tsx) | 分类、展示和可执行能力需一起看；问题类型不会自动授权重试或证明已有完整闭环 |
| 后端 3：证据覆盖前置 | [用户要求](../../../deep_research/workbench/requested_content.py)、[研究进度](../../../deep_research/research_progress.py)、[审核支持关系](../../../deep_research/workbench/support.py) | 是现有要求、进度和审核入口，不据此宣称所有开放任务都已有统一的写作前覆盖清单；后续仍按主计划 S97–S99 的通用设计诊断推进 |
| 后端 4：版本化中间产物 | [写作进度](../../../deep_research/workbench/writing_progress.py)、[核验缓存](../../../deep_research/verification_cache.py)、[交付版本契约](../../DELIVERY_VERSION_CONTRACT.md) | 各阶段保存与复用有各自绑定条件，不能把交付版本等同于所有中间产物的统一父子版本图 |
| 后端 5：阶段化预算 | [模型调用记录](../../../deep_research/model_calls.py)、[研究进度](../../../deep_research/research_progress.py)、[抽取批次进度](../../../deep_research/workbench/extraction_progress.py) | 当前按调用记录、结果复用和进度保存理解；主计划 S90 已移除单任务累计调用额度，旧建议不授权恢复该额度 |
| 前端 1：任务详情为主工作台 | [RunPage](../../../frontend/src/pages/RunPage.tsx)、[WorkflowStatePanel](../../../frontend/src/components/WorkflowStatePanel.tsx) | 任务阶段、正文、问题和交付在详情页衔接；实际展示以当前组件为准 |
| 前端 2：问题队列可执行 | [RunNextStep](../../../frontend/src/components/RunNextStep.tsx)、[DeliverablesPanel](../../../frontend/src/components/DeliverablesPanel.tsx) | 按已登记能力显示补证、修订和格式处理入口，不把每条问题等同于独立自动修复任务 |
| 前端 3：策略预览 | [NewResearchPage](../../../frontend/src/pages/NewResearchPage.tsx)、[ContractPreview](../../../frontend/src/components/ContractPreview.tsx)、[StrategySelector](../../../frontend/src/components/StrategySelector.tsx) | 新建研究页已有契约预览和策略选择入口 |
| 前端 4：区分研究、交付、核验结果 | [阶段状态](../../../deep_research/workbench/workflow_state.py)、[交付面板](../../../frontend/src/components/DeliverablesPanel.tsx)、[交付版本契约](../../DELIVERY_VERSION_CONTRACT.md) | 阶段、验收门和下载能力分别表达，真实交付结果仍需核对质量矩阵 |
| 前端 5：管理员入口隔离 | [App 路由与导航](../../../frontend/src/App.tsx)、[研究策略页](../../../frontend/src/pages/WorkflowBuilderPage.tsx) | `/workflows`、`/agents`、`/settings` 导航按管理员角色限制；界面限制不替代后端权限检查 |

原建议中的已完成方向和产品判断也保留在原文件，不因本次归档改写。若后续需要新增实现，仍在主计划记录授权范围、证据和验证方式。
