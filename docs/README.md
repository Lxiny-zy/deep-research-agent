# 项目文档与配置索引

更新：2026-11-17。计划、发布、验收、实现说明和历史资料按下列入口维护。代码关系按当前本地工作区核对；线上版本以发布记录为准。

## 从哪里开始

先读根目录 [README](../README.md) 了解产品与启动方式，再按问题选择下表入口。
`IMPROVEMENT_PLAN.md` 是唯一的当前计划；设计说明解释机制，归档方案保留来历，均不另行安排任务。

```mermaid
flowchart TD
    A[项目 README] --> B[docs/README 文档与配置索引]
    B --> C[IMPROVEMENT_PLAN 当前计划]
    B --> D[RELEASE 发布身份与范围]
    B --> E[质量矩阵与验收模板]
    B --> F[使用 运维 设计与契约]
    E --> G[validation 与 artifacts 原始证据]
    D --> G
    B --> H[archive 历史方案与记录]
    H -. 当前任务回到 .-> C
    F --> I[源码 配置 运行时提示词]
```

## 当前维护的文档

| 文档 | 用途 |
| --- | --- |
| [后续改进计划](IMPROVEMENT_PLAN.md) | 唯一的当前任务状态、人工验收安排和未完成事项 |
| [最新上线记录](RELEASE.md) | 当前运行应用、验证范围、备份和回滚 |
| [真实任务质量矩阵](REAL_TASK_QUALITY_MATRIX.md) | 当前人工验收状态、历史失败与更正口径 |
| [人工验收模板](N0_ACCEPTANCE_RECORD_TEMPLATE.md) | 登记版本、首次/恢复结果、问题位置与依据 |
| [工作台使用指南](RESEARCH_WORKBENCH.md) | 各场景操作、交付格式、引用定位、停止恢复和能力边界 |
| [运维指南](OPERATIONS.md) | 部署配置、调度、渲染、模型调用、诊断与恢复 |
| [交付版本契约](DELIVERY_VERSION_CONTRACT.md) | 内容/策略/交付版本、缓存和下载回执 |
| [问答恢复契约](QA_RECOVERY_CONTRACT.md) | 停止、恢复准入、冲突、执行期限与修订额度继承 |
| [检索与角色配置](SEARCH_AND_ROLE_CONFIGURATION.md) | 检索参数与模型角色配置 |
| [工作台覆盖](WORKBENCH_COVERAGE.md) | 能力到实现的对应关系 |
| [意图识别](INTENT_RECOGNITION.md) | 意图识别机制与边界 |
| [供应链说明](SUPPLY_CHAIN.md) | 构建依赖与安全维护 |
| [工作流阶段状态说明](WORKFLOW_REDESIGN.md) | 后端状态投影、问题分类与前端下一步动作的关系；保留原文件名 |
| [前端设计系统](../frontend/src/styles/README.md) | 当前样式加载层次、组件和字体入口 |
| [编排资源总览](../framework/00_OVERVIEW.md) | 区分运行时规则、打包参考模板、可运行示例与历史提取资料 |
| [模块关系与瘦身盘点](architecture/README.md) | 当前主链、持久化、交付入口、目录体积与精简候选；附离线图谱，不另开任务计划 |
| [重构交接与开发规范](REFACTORING_HANDOFF.md) | 下一 Agent 的接手基线、渐进重构契约、验证与回退要求，以及长期开发约束；状态仍在主计划维护 |

## 文档与实现的对应关系

| 要理解的问题 | 实现入口 | 配套说明 |
| --- | --- | --- |
| 任务如何进入服务、执行与恢复 | [api.py](../deep_research/api.py)、[execution.py](../deep_research/execution.py)、[worker.py](../deep_research/worker.py) | 运维指南、问答恢复契约 |
| 用户目标如何变成任务契约 | [contract.py](../deep_research/workbench/contract.py)、[planning.py](../deep_research/planning.py) | 工作台指南、编排资源总览 |
| 运行过程如何显示为阶段与下一步动作 | [workflow_state.py](../deep_research/workbench/workflow_state.py)、[RunNextStep.tsx](../frontend/src/components/RunNextStep.tsx) | 工作流阶段状态说明 |
| 哪些结果可以复用、哪个版本可以下载 | [research_progress.py](../deep_research/research_progress.py)、[verification_cache.py](../deep_research/verification_cache.py)、[publish.py](../deep_research/workbench/publish.py) | 交付版本契约、问答恢复契约 |
| 共享提示词与技能从哪里加载 | [prompting.py](../deep_research/prompting.py)、[skills.py](../deep_research/skills.py) | 编排资源总览；`framework/` 不能整体当成旧文档删除 |

这些链接是阅读入口，不表示本次重新验证了全部运行行为。工程实现、线上发布和人工内容验收分别查对应记录。

## 配置文件的分工

| 配置或资源 | 消费方与作用 | 维护方式 |
| --- | --- | --- |
| [`.env.example`](../.env.example) 与本地 `.env` | 环境变量模板与部署凭据；由启动命令或 Compose 加载 | 模板入库；本地 `.env` 不入库，不为整理文档读取或改写凭据 |
| [`config.py`](../deep_research/config.py)、[`runtime_config.py`](../deep_research/runtime_config.py)、[`config_service.py`](../deep_research/config_service.py) | 环境默认值、旧 JSON 兼容覆盖、数据库版本化设置 | API 启动仍读取本地 `runtime_config.json`，不能因已有数据库配置而直接删除 |
| [`pyproject.toml`](../pyproject.toml) 与四组 `requirements*.txt` / `.lock` | Python 包、工具配置、直接依赖范围与可复现安装 | 各组用途见供应链说明；锁文件保留 |
| [`frontend/package.json`](../frontend/package.json) 与 `package-lock.json` | 前端命令和依赖锁 | 构建、测试和 CI 使用 |
| [`vite.config.ts`](../frontend/vite.config.ts)、[`tsconfig.json`](../frontend/tsconfig.json)、[`tsconfig.browser.json`](../frontend/tsconfig.browser.json)、[`eslint.config.js`](../frontend/eslint.config.js)、[`playwright.config.ts`](../frontend/playwright.config.ts) | 前端开发构建、类型检查、代码检查与浏览器验收 | 各自有命令入口；`tsconfig.tsbuildinfo` 是被忽略的生成缓存 |
| [`alembic.ini`](../alembic.ini) 与 [`alembic/`](../alembic/) | 数据库迁移配置和历史 | 保留迁移链，不按日期清理 |
| [`Dockerfile`](../Dockerfile)、[`docker-compose.yml`](../docker-compose.yml)、[`docker/`](../docker/) | 服务镜像、拓扑、入口及反代示例 | 部署用途查运维指南 |
| [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 与 [Dependabot](../.github/dependabot.yml) | 自动检查与依赖更新 | 当前是否推进 CI 维护见主计划；暂未推进不等于配置无效 |
| [`.gitignore`](../.gitignore) 与 [`.dockerignore`](../.dockerignore) | 分别控制未跟踪文件入库和 Docker 构建上下文 | 新增本地参考包时分别核对，忽略规则不会删除本地文件 |
| 根目录 `AGENTS.md`、[`CLAUDE.md`](../CLAUDE.md) 与本地 `.claude/settings.local.json` | 开发代理的工作约定和本机工具权限 | 与应用运行时提示词分开；本机权限配置不入库 |

API 的设置入口依次叠加环境默认值、允许的旧 JSON 覆盖、数据库版本化配置，再按请求规则应用允许的参数；恢复还需核对冻结配置与当前执行上下文。
CLI 使用环境配置，不能假定它自动继承网页设置；详见 [长研究流程说明](../framework/09_long_research.md)。

## 历史资料、证据与本地产物

| 位置 | 内容与边界 |
| --- | --- |
| [`archive/design/`](archive/design/README.md) | 已归档的前端方案与旧产品建议；保留原文和逐项实现关联，不再作为可执行计划 |
| [`archive/2026-10/`](archive/2026-10/) | 阶段报告及旧探针；相对路径、数字和状态保留历史口径，不能作为当前操作命令 |
| [`archive/interview/`](archive/interview/README.md) | 面试、简历与题库参考 |
| [`validation/`](validation/) | 检查输出、失败记录和目标核对；首轮、恢复、修订分别保留 |
| 本地 `artifacts/` | 评测输入、原报告、交付物及发布快照等；部分记录只在本机，未入 Git 不代表可删除 |
| 本地 `apevon-full-package/` | 参考资料，同时是 [覆盖核对脚本](../scripts/check_workbench_coverage.py) 的输入；已忽略入库和镜像构建 |
| 本地 `apevon-update-2026-10/` 与三个参考 ZIP | 外部参考来源，保留原位置，排除入库及镜像构建；不作为当前应用代码 |
| `build/`、`dist/`、`node_modules/` 与工具缓存 | 生成内容或本地环境；与原始评测证据分开处理 |

参考资料和归档探针不并入项目源码检查范围；CI 当前显式检查 `deep_research tests alembic scripts eval`。本次整理未修改检查规则或历史探针。

旧日期报告及旧计划可从
[整理前的 Git 快照](https://github.com/Lxiny-zy/deep-research-agent/tree/88fbc72b5ff5de2b13a148747e2c6a793373b3eb/docs)
查回。本次归档对应关系见 [历史资料索引](archive/README.md)；不以归档操作改变历史失败、验收结论或当前任务状态。
