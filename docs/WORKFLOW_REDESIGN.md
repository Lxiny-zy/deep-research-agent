# 工作流阶段状态与下一步动作

本页解释现有实现，保留 `WORKFLOW_REDESIGN.md` 文件名以兼容引用；它不是第二份重构计划。
当前任务状态见 [改进计划](IMPROVEMENT_PLAN.md)，发布和真实验收分别见 [发布记录](RELEASE.md) 与 [质量矩阵](REAL_TASK_QUALITY_MATRIX.md)。

当前工作台将底层 Agent、研究步骤和交付验收统一投影为八个产品阶段：任务理解、证据准备、要求覆盖、正文生成、内容核验、定向修订、格式生成、交付验收。

阶段状态由运行 checkpoint、正文版本、证据结果和交付门派生，不另建一套会漂移的状态真源。每个问题同时带有下一步动作类型：补充检索、补读原文、修订正文、重试格式、处理安全问题或继续核验。前端只消费这份阶段状态，不再通过猜测 Agent 名称判断用户下一步该做什么。

旧任务没有阶段记录时，后端按已有结果、正文、验收门和交付记录即时推导；新任务在交付完成时持久化同一结构。这样不会破坏旧 checkpoint，也让恢复、内容修订和格式重试能够显示一致的任务进度。

阶段状态不是安全放行机制。引用越界、无依据数值、来源快照冲突、文件损坏和权限问题继续由原有硬门阻断；阶段状态只负责把可修复问题送回正确环节，避免所有问题都汇总成“报告未通过”。

## 实现与契约的关系

| 层次 | 入口 | 职责 |
| --- | --- | --- |
| 后端投影 | [workflow_state.py](../deep_research/workbench/workflow_state.py) | `derive_workflow_state` 从现有结果和门状态推导八阶段、当前阶段、`next_action` 与 `issue_groups`；`classify_issue` 统一分类 |
| 前端阶段展示 | [WorkflowStatePanel.tsx](../frontend/src/components/WorkflowStatePanel.tsx) | 展示后端阶段状态 |
| 下一步操作 | [RunNextStep.tsx](../frontend/src/components/RunNextStep.tsx) | 按问题分组及交付登记中的 `content_revision`、`research_continuation` 可用性显示动作；分类本身不授予操作权限 |
| 页面衔接 | [RunPage.tsx](../frontend/src/pages/RunPage.tsx) | 连接任务状态、正文定位、修订和交付区 |
| 内容与格式版本 | [交付版本契约](DELIVERY_VERSION_CONTRACT.md) | 区分正文投影、交付版本和渲染回执，格式恢复不等同于改写正文 |

问题动作类型为 `retrieve`、`read`、`rewrite`、`render`、`security`、`review` 和 `none`。
相应回归入口是 [test_workflow_state.py](../tests/test_workflow_state.py) 和 [RunNextStep.test.tsx](../frontend/src/components/RunNextStep.test.tsx)。
它们覆盖状态与操作边界，不代替真实模型内容质量验收。
