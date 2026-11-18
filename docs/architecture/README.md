# 模块关系与瘦身盘点

核对日期：2026-11-17；分支 `main`，基线提交 `0b5034becfac99e88bb0591ef53b241c3f7ec79d`，分析包含继承的未提交修改。
本页记录现状、关联和候选边界，任务安排仍只在 [主计划](../IMPROVEMENT_PLAN.md) 维护。本轮未删除文件、调整依赖或改动应用行为。

- [离线交互图谱](../../artifacts/project-map/project-map.html)：模块、研究时序、数据关系、报告交付及构建边界；支持搜索、源码摘录、缩放和图表导出。生成文件保存在被忽略的 `artifacts/project-map/`，不会作为新的大文件加入 Git。
- [图谱清单](atlas.json)：维护图表、模块说明和源码锚点。
- [统计快照](inventory.json)：文件体积、源码行数、静态导入与脚本入口引用的可核对数字。

## 先区分三种“瘦身”

| 目标 | 当前主要问题 | 本轮证据的能力 |
| --- | --- | --- |
| 本机空间 | 设计预览数据、依赖、虚拟环境、运行和发布产物积累 | 统计本地文件逻辑大小；不等同于磁盘实际分配，不能据体积直接删除原始数据 |
| 代码维护 | API、编排、写作和交付集中在大文件，工作台目录职责较多，样式多层覆盖 | 静态导入与主链阅读可以定位边界；没有证明全部死代码或行为等价 |
| 发布包与运行资源 | 多种交付入口、渲染依赖、字体和 PDF 阅读资源 | 核对构建清单与当前本地 dist；未测量服务器镜像层、内存、启动时间或首屏真实请求 |

## 空间分布

测量发生于本轮文档生成前：工作区 **66,292 个文件，2.06 GiB**；Git 已跟踪且当前存在的 **1,174 个文件，12.89 MiB**。
后者包括跟踪的文档、测试和资源，不是纯业务代码，也不包括 Git 历史及未跟踪的新源码。扫描包含 `.git` 和被忽略的本地目录，跳过符号链接；未读取数据库行、凭据或评测正文。
这是测量时快照，不是整个会话的原子快照：梳理期间检测到 `RunNextStep.tsx`、`journal/surface.css` 等其他前端编辑，本轮没有写入这些文件，数字不随其他编辑自动刷新。

| 位置 | 逻辑大小 | 用途与保留判断 |
| --- | ---: | --- |
| `design-review/` | 988.11 MiB | `data/` 约 676.53 MiB，`workspace/` 约 296.52 MiB；`harness/server.py` 与 `seed.py` 说明本地预览从导出表加载 SQLite。原始导出、生成数据库与截图要分别处置 |
| `frontend/node_modules/` | 355.92 MiB | 可从锁文件重装的开发依赖；清理后需要重新安装才能开发和构建 |
| `artifacts/` | 331.43 MiB | 验收约 149.62 MiB、运行约 88.45 MiB、发布约 83.92 MiB；包括首轮失败、恢复进度、报告和回滚依据，不能整目录当缓存清空 |
| `.claude/worktrees/` | 94.65 MiB | 有 Git 登记的独立工作树，约 63.19 MiB 是其自身 mypy 缓存；本次只读状态检查未显示修改，仍需核对分支与任务用途才能退役 |
| `.venv-desktop/` / `.venv/` | 91.89 / 69.52 MiB | 两套本地 Python 环境；是否保留取决于桌面打包与开发用途，不属于生产源码 |
| 根目录三类工具缓存 | 合计 64.15 MiB | `.mypy_cache`、`.pytest_cache`、`.ruff_cache`；是优先清理候选，后续首次检查会重新生成 |
| `docs/` | 22.72 MiB | 主要体积来自验证记录，前一轮归档的方案文本占比很小 |
| `frontend/dist/` | 13.07 MiB | 已生成的前端资源，wheel 和快照打包实际使用，清理后需先重新构建 |
| 根目录 `dist/` / `build/` | 5.04 / 3.66 MiB | wheel 与构建副本；清理前区分普通构建输出和需要追溯的发布包 |

`design-review`、整个 `frontend`、`artifacts` 和 `.claude` 合计约占工作区 **84.6%**。
因此，删几份说明文档不会显著减少本机体积。外部 Git worktree 不在本次容量统计中。

## 业务链与职责边界

研究主链为：`POST /api/runs` → 身份/材料/幂等校验 → 持久队列 → worker 领取 → `RunExecutor` → `DeepResearchAgent` → `WorkflowEngine` → 角色执行 → 正文审核 → 渲染交付。

| 边界 | 当前实现关系 | 瘦身时需要保留什么 |
| --- | --- | --- |
| HTTP 与执行 | [API 接单](../../deep_research/api.py)、[worker](../../deep_research/worker.py)、[RunExecutor](../../deep_research/execution.py)；API 内嵌和独立 worker 共用领取协议 | 幂等、权限、队列准入、租约、取消、恢复和 SSE 回放 |
| 计划与工作流 | [编排器](../../deep_research/orchestrator.py) 构造 [WorkflowEngine](../../deep_research/workflow.py)；[PlanExecutor](../../deep_research/agents/plan_executor.py) 是注册角色 | planner-driven 并没有替代 WorkflowEngine；不能把它当成旧引擎删掉 |
| 取证与写作 | [Researcher](../../deep_research/agents/researcher.py) 保存可复用结果；[writers.py](../../deep_research/workbench/writers.py) 共用 TemplateWriter 并提供任务特定写作者 | 来源筛选、进度绑定、模板契约和不同任务的输出结构 |
| 内容审核 | [ProseReviewer](../../deep_research/workbench/prose_review.py) 调用 [SupportReviewer](../../deep_research/workbench/support.py)，并接公式/全文等检查 | 检查对象与证据范围不同，不能按函数名相似合并；成功判断复用必须保留绑定条件 |
| 报告与交付 | [ReportService](../../deep_research/report/service.py) 组装 HTTP 投影；[publish.py](../../deep_research/workbench/publish.py) 处理任务交付；两组渲染共享部分数学/Markdown 辅助 | 原报告、投影、内容版本、交付版本与验收结果分开；两组目录都有调用方 |
| 持久化 | [SQL 仓储](../../deep_research/persistence/sql_repository.py) 写任务/checkpoint/报告/事件；[delivery_store](../../deep_research/workbench/delivery_store.py) 最后提交文件索引 | checkpoint 是恢复状态，来源是证据快照，报告是内容，版本索引是文件登记，不应仅因内容重复而删除 |
| 问答 | [qa_api.py](../../deep_research/workbench/qa_api.py) 登记请求，[qa.py](../../deep_research/workbench/qa.py) 分流 direct/verified | 会话幂等、来源选择、已完成阶段和显式继续；不是研究任务的同一条队列 |

图谱给出这些关系的调用点和小段源码。未读取线上状态，不能用本地配置推断当前服务器实际启用了哪个分支。

## 代码规模与集中点

行数包含空白和注释，不代表有效复杂度；后端依赖数是 AST 识别的不同包内模块，含条件导入，不含动态导入。

| 范围 | 文件数 | 行数 | 含义 |
| --- | ---: | ---: | --- |
| `deep_research` Python | 291 | 91,114 | 当前后端源码 |
| 其中 `workbench` | 127 | 42,081 | 占后端约 46.2%，包含任务、问答、审核、交付等多个职责 |
| 前端生产 TS/TSX/CSS | 214 | 45,304 | 排除测试、测试辅助和生成 API 类型 |
| 前端测试及辅助 | 85 | 13,096 | 不属于生产包体的同等开销 |
| `frontend/src/api/schema.d.ts` | 1 | 9,370 | OpenAPI 生成文件，不能当成手写重复类型随意删减 |
| 后端 `tests` | 318 | 71,523 | 现有行为和兼容性保护，不能按行数比例裁剪 |
| `scripts` | 52 | 10,039 | 包含 23 个 accept、13 个 verify、6 个 check，其他为发布、诊断、训练等 |

| 文件 | 行数 | 不同包内依赖 | 适合进一步核对的职责 |
| --- | ---: | ---: | --- |
| `deep_research/api.py` | 2,991 | 69 | 生命周期、接单、配置、查询、导出、SSE；可按路由和服务拆分 |
| `deep_research/workflow.py` | 1,774 | 20 | 图执行、分支合并、重试与 checkpoint，不能机械按行截开 |
| `deep_research/persistence/sql_repository.py` | 1,745 | — | 任务存储、租约、队列、查询与派生结果事务 |
| `deep_research/workbench/writers.py` | 1,703 | 44 | 共享写作流程与各任务专用写作者 |
| `deep_research/orchestrator.py` | 1,635 | 40 | 上下文构造、运行、审核和完成处理 |
| `deep_research/workbench/publish.py` | 1,405 | 42 | 输入绑定、验收、格式准备和统计工作簿 |
| `frontend/src/api/client.ts` | 1,519 | — | 多类 API 的手写调用封装；与生成 schema 的职责不同 |
| `frontend/src/styles/pages/run.css` | 3,029 | — | 单个任务页样式持续增长，并叠加主题覆盖 |

前端样式共 57 文件、15,654 行，其中 `prism/` 2,605 行、`journal/` 1,484 行、`pages/` 8,534 行。
[样式入口](../../frontend/src/styles/index.css) 仍同时加载这些层。应以选择器覆盖和页面视觉为依据收敛，不能按目录名字新旧批量删除。

## 需要退役依据的兼容项

| 候选 | 已确认事实 | 尚缺的判断依据 |
| --- | --- | --- |
| `GET /api/research` | [API](../../deep_research/api.py) 仍注册且标记 deprecated | 当前客户端是否仍使用、能否给出弃用窗口 |
| `legacy` / `hybrid` 编排模式 | [配置](../../deep_research/config.py) 仍接受，[编排器](../../deep_research/orchestrator.py) 有分支 | 部署配置、旧 checkpoint 和外部调用者的实际使用 |
| Vela 旧计划解析 | [planning.py](../../deep_research/planning.py) 提供显式 `parse_legacy_plan` | 是否继续支持历史外部计划输入；不等于删除整个计划协议 |
| `runtime_config.json` | API 启动、非 SQL 设置保存和兼容路径仍使用 | 部署及本地入口是否已完全迁移，能否保留一次性迁移入口 |
| `token_budget.py` / `call_budget.py` / `task_call_budget.py` | 部分名称和注释仍是旧额度语义；当前 QA 使用无上限计数器，异常及元数据仍有引用 | 把计量、兼容和旧强制额度逐项拆清楚；不恢复单任务总额度，不整文件直接删除 |
| `persistence/init_db.py` | 模块有独立命令，仍有测试；注释称其为容器入口，但当前 [entrypoint](../../docker/entrypoint.sh) 使用迁移入口 | 是否还保留旧建库命令；先修说明，再决定弃用 |
| 桌面打包 | [build_desktop.ps1](../../build_desktop.ps1)、`desktop.py` 和独立环境仍存在 | 用户是否继续交付桌面版；未在本轮构建验证 |

静态分析中后端包内“零入边”的文件包括 CLI、迁移、维护命令及意图训练数据。它们由命令行、脚本或测试消费，不能据零入边判为死代码。
脚本中仅 16/52 在本次限定的当前文本范围内找到文件名或模块引用，其余仍可能人工执行或由外部运维调用；[统计快照](inventory.json) 保留完整引用清单。

## 交付入口与依赖边界

| 入口 | 当前构建行为 | 瘦身影响 |
| --- | --- | --- |
| [Dockerfile](../../Dockerfile) | 安装基础/PDF/工作台三组锁，构建前端；安装字体、Graphviz、Pango，TeX 由构建参数控制 | 发布能力和依赖绑定；按能力拆包需先决定保留哪些交付格式 |
| [快照打包脚本](../../scripts/prepare_release_snapshot.py) | 源码包保存测试/脚本等追溯材料；增量镜像只覆盖后端、前端 dist、全局规则与技能 | 压缩包大不等于镜像大；删除测试副本不能直接改善运行内存 |
| [wheel 配置](../../pyproject.toml) | 包含迁移、前端 dist 和选定框架资源 | 清理本地 dist 后要先重建才能打包；注意与 Docker 的资源清单并不完全相同 |
| [桌面打包脚本](../../build_desktop.ps1) | 使用 PyInstaller、独立环境与前端 dist；可选 pywebview | 是否继续维护需单独确定，不能只删除其环境就认为已退役入口 |

现有前端 dist 的 13.07 MiB 中，字体约 **8.24 MiB（63.0%）**，JS 约 1.86 MiB，PDF.js worker 约 1.21 MiB，PDF 辅助资源约 1.33 MiB。
字体按分片异步加载，以上是全部输出文件大小，不是首屏下载量。
`@fontsource/noto-serif-sc` 安装目录约 83.20 MiB，它包含更多字重和分片，不能用安装体积推断网页下载体积。

`@fontsource/playfair-display` 安装目录约 1.46 MiB；已检查当前源码、字体栈和字体生成脚本，未发现使用引用，当前标题使用 Source Serif 4。
它是依赖删除候选，实施时同步更新 package/lock 并验证构建、字体和关键页面；本轮没有移除。

## 可用于后续选择范围的候选清单

这里列的是处置边界与验证条件，不构成另一份排期。实际执行项只在主计划登记。

| 候选范围 | 可能收益 | 执行前条件与最小验证 |
| --- | --- | --- |
| 根目录工具缓存 | 约 64.15 MiB，本机空间 | 确认相关检查未运行，校验路径；删除后按需要重建缓存，不影响历史验证记录 |
| 设计预览的生成 SQLite | `workspace/` 约 296.52 MiB 的候选空间 | 确认本地预览服务已停、无独有修改，原始导出和种子脚本完整；验证可恢复后才能处理数据库及 WAL，不能仅删 WAL |
| 设计预览原始导出与截图 | 从工作目录移走最多约 694 MiB 的材料 | 先建立归档清单/哈希和备份位置，保留引用；压缩收益未知，不能承诺永久删除 |
| 旧独立 worktree | 最多约 94.65 MiB，本机空间 | 核对分支提交、未提交/未跟踪内容、活跃任务和需保留文件，再使用 Git 工作树流程退役 |
| node_modules 与非必需虚拟环境 | 可重装的本机空间 | 先确定日常开发/桌面打包用途；会牺牲下一次启动和安装时间，不减少生产功能复杂度 |
| 未引用的 Playfair 字体依赖 | 减少依赖和安装体积 | 检查全部构建入口，更新锁文件，跑前端构建与受影响页面视觉检查；现有 dist 未证明含此字体，不能承诺线上节省 |
| Docker 上下文中的本地预览材料 | 减少与构建无关的可用上下文 | 当前 `.dockerignore` 未排除 `design-review/`；源码 Dockerfile 使用显式 COPY，未将其放入最终镜像。可单独补排除并核对实际上下文传输量，不把目录体积直接算成镜像收益 |
| API/写作者/交付大文件拆分 | 阅读、维护和依赖边界更清楚 | 保留公开函数/路由、事务、异常和 checkpoint 契约；使用相关回归，跨边界变更再补集成验证 |
| 前端样式层合并 | 减少重复覆盖和定位成本 | 按页面/选择器逐组，覆盖明暗主题、移动端、长报告、打印与浏览器布局；本轮未证明任何整层可删 |
| 历史入口与兼容适配退役 | 真正减少分支与测试矩阵 | 先明确不再支持的能力，核对消费者和旧数据；源码引用数不能代替使用证据 |
| 手工验收脚本归类 | 降低根 scripts 目录的混杂 | 先建用途/副作用/输入/证据登记，保留命令兼容或同步调用方；不得顺带重跑付费或生产测试 |

建议优先处理可再生成的缓存和有恢复依据的本地预览副本，再验证小范围依赖精简。代码瘦身先选一个职责边界做行为不变的拆分，避免把数据清理、架构重构和兼容退役混进一次改动。

## 复核与更新

本次只执行目录/文件元数据统计、静态源码阅读、Python AST 导入分析和文档图谱验证，没有运行应用全量测试、启动业务服务、连接服务器或调用真实模型。
原始统计和脚本引用见 `inventory.json`；图谱源码依据见 `atlas.json`。离线浏览器结果保存在 `artifacts/project-map/project-map.verification/`，不把浏览器检查当作业务结论的证明。
浏览器已检查全部五张图、搜索、源码弹窗、导出、缩放拖动和手机导航，确认离线打开无外部网络请求；另检查了总览、长时序和数据图截图。

重新生成可用 `repo-atlas` 技能的 `scripts/build.mjs` 读取本目录 `atlas.json`；生成 HTML 不入库。副本分享时内嵌源码摘录可读，跳转源码需要原仓库目录，重新生成仍需本地 `design-review/harness` 证据文件。
统计快照不是自动清理规则，后续实际瘦身前应重新核对正在运行的进程、路径、数据归属和保留需求。
