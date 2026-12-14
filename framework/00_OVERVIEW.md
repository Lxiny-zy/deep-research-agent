# LLM 长任务编排框架 — 总览

本目录包含 Vela/Apevon 日志中的历史提取资料，以及已接入本项目的研究编排规范。
原始资料存在截断和缺失附件，不能视作完整可运行平台。

当前生产入口为 `deep_research.orchestrator.DeepResearchAgent` 和 `/api/runs`，
CLI 支持 `python -m deep_research.cli "研究问题" --plan framework/10_research_plan.json`。
完整接入说明见 [09_long_research.md](09_long_research.md)，可运行示例见
[10_research_plan.json](10_research_plan.json)。`run.py` 和旧示例仅供历史参考，
不会被生产执行器调用。以下先区分当前文件用途，再保留原始设计的架构图与流程；实际能力以 09 文档及当前源码为准。

## 当前资源与历史资料的边界（Active Runtime vs Static Reference）

> **边界提示**：本目录分为**活跃运行时加载资产**与**静态设计参考模板**两类。内置工作台任务（`autoResearch`、`litReview`、`paperRead`、`peerReview`、`slides`、`mindmap`、`dataAnalysis`）的基础提示词由 `deep_research/workbench/` 组装；规划器投影会按角色和用户要求选择 `skills/research-methods/` 下的分层方法资源，并把绑定身份随计划和恢复检查点保存。外部 `ExecutionPlan` 仍须在步骤中显式声明 `skills`，由对应角色或 `PlanExecutor` 作为纯认知方法论卡片注入（不授予隐式宿主机工具权限）。

| 文件 | 运行时状态 | 当前用途与加载入口 |
| --- | --- | --- |
| [06_global_rules.md](06_global_rules.md) | **活跃运行时（执行器层）** | 执行器共享规则，由 [prompting.py](../deep_research/prompting.py) 读取并仅用于执行器级角色（叶子抽取/核验角色改走 `leaf_system_prompt`）；Docker 与 wheel 均包含它 |
| [skills/](skills/) | **活跃运行时（按需注入）** | 纯认知方法论卡片，由 [skills.py](../deep_research/skills.py) 发现（支持文件名 stem 与 `aliases` 映射，如 `deep-read` → `skill_deep-read.md`）。外部计划保持显式引用；内置工作台通过 [methods.py](../deep_research/orchestration/methods.py) 按角色选择 `research-methods/SKILL.md` 与受限 references，并由角色主请求消费；`PlanExecutor` 继续处理通用外部步骤。方法绑定、摘要和结构观察随计划保存，但不替代证据核验；Docker 与 wheel 均包含它们 |
| [09_long_research.md](09_long_research.md)、[10_research_plan.json](10_research_plan.json) | **文档与可运行计划示例** | 当前长研究说明与计划示例；示例被 README、CLI 用法和研究步骤契约测试引用，并随 wheel 打包 |
| [01_planner_system_prompt.md](01_planner_system_prompt.md)、[04_executor_prompt.md](04_executor_prompt.md)、[05_aggregator_prompt.md](05_aggregator_prompt.md) | **静态参考模板（非运行时加载）** | 历史架构参考提示模板，仍列入 wheel 数据文件供打包兼容，但生产运行时不读取拼装，修改它们不会改变线上行为 |
| [02_plan_schema.md](02_plan_schema.md)、[03_skill_router.md](03_skill_router.md)、[07_example_plan.md](07_example_plan.md) | **静态参考模板（非运行时加载）** | 原始设计的协议、路由与示例参考，实际校验及执行以 `deep_research/planning.py` 与 `skills.py` 为准 |
| [run.py](run.py)、[vela_original/](vela_original/README.md) | **历史归档骨架（非运行时加载）** | 历史骨架与原始提取资料；`run.py` 的模型调用仍是未实现占位，原始 JSON 可能截断，不作为运行入口 |

打包范围见 [pyproject.toml](../pyproject.toml) 与 [Dockerfile](../Dockerfile)，二者用途不同，所带参考文件不完全相同。项目其他配置关系见 [文档与配置索引](../docs/README.md)。

## 原始设计架构图

```
用户输入原始诉求
    │
    ▼
┌─────────────────────────────────────────┐
│  Layer 1: Planner（规划器）              │
│  输入: planner_prompt + 用户诉求         │
│  输出: plan.json                        │
│  模型: 任意 LLM API                     │
├─────────────────────────────────────────┤
│  Layer 2: Executor（执行器）             │
│  输入: plan.json 中的每条 step.prompt    │
│  附加: 对应 SKILL.md 作为领域指令        │
│  输出: 磁盘产物 + 状态更新              │
│  模型: 任意 LLM API                     │
├─────────────────────────────────────────┤
│  Layer 3: Aggregator（汇总器）           │
│  输入: 全部中间产物路径                  │
│  输出: 最终报告（md/docx/pdf/html）      │
│  模型: 任意 LLM API                     │
└─────────────────────────────────────────┘
```

## 原始设计中的文件分工

| 文件 | 用途 | 你的接入点 |
|------|------|-----------|
| `01_planner_system_prompt.md` | Planner 的 system prompt 模板 | 直接作为 LLM API 的 system 消息 |
| `02_plan_schema.md` | plan.json 的 schema 定义和验证规则 | 解析 LLM 输出并验证 |
| `06_global_rules.md` | 全局编排规则（AGENTS.md 改造版） | 附加到每个 Agent 的 system prompt |
| `03_skill_router.md` | 技能路由表：什么任务读什么 SKILL.md | Planner 用它决定每步要注入哪个 SKILL |
| `04_executor_prompt.md` | 每个 Step 执行时的 prompt 模板 | 替换你的 step 执行逻辑 |
| `05_aggregator_prompt.md` | 最终汇总报告的 prompt 模板 | 最后一步的 system prompt |
| `07_example_plan.md` | 完整示例 plan.json | 参考格式 |
| `skills/` | 各领域技能指令 | 原设计的路由表见 `03_skill_router.md`，当前加载器见上表 |

旧表中曾列出的 `08_example_plan.json` 未收录；当前可用 JSON 示例是 [10_research_plan.json](10_research_plan.json)。

## 原始设计执行流程

1. **接收用户输入** → 原始诉求文本
2. **调用 Planner** → 将用户诉求注入 `01_planner_system_prompt.md` 的插槽，发给 LLM API
3. **解析输出** → LLM 返回 plan.json，用 `02_plan_schema.md` 验证
4. **逐 Step 执行** → 对每条 step：
   a. 从 plan.json 取出 prompt
   b. 根据 prompt 中提到的 SKILL.md，从 `skills/` 目录注入对应内容
   c. 将 step prompt + skill 内容发给 LLM API
   d. 收集输出，写入磁盘产物
   e. 更新 plan.json 中该步的 status
5. **最终汇总** → 将全部产物路径注入 `05_aggregator_prompt.md`，发给 LLM API
6. **返回结果** → 最终报告

## 与 Vela 的对应关系

| Vela 概念 | 你的实现 |
|-----------|---------|
| `planner step` | 第一次 LLM API 调用 |
| `plan.json` | LLM 输出的 JSON，你解析后存入变量/文件 |
| `reset: true` | 每次调用 LLM API 时不带之前的 conversation history |
| `SKILL.md` | 额外注入的 system prompt 段落 |
| `work/<slug>/` | 你的本地/云端文件存储 |
| `status: pending/running/done/partial` | 你维护的状态变量 |
| `resource.gpu` | 你的推理资源标识（可忽略或映射到你自己的 GPU） |
| `delivery-contract` | 可选的格式验收逻辑 |
