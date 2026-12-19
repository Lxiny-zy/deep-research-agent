# 最新上线记录

## 2026-12-19 任务交付分级、引文绑定与中断恢复（`4524f1b`）

- 北京时间 23:59，[线上入口](https://search.lxinyer.com/)切至 [`4524f1b`](https://github.com/Lxiny-zy/deep-research-agent/commit/4524f1b6a21490b61ceb492dfc4cbcf28e0d76f1)。交付指纹 81：区分可标注交付的局部问题与阻断项，统一文档和工作台导出判定；有合格依据才允许默认策略部分覆盖交付，保留严格策略，隔离格式失败。未修改依赖或迁移。
- 首个候选 `c85971b` / `0f12762c020f` 仅构建，未上线。根据远程 Ruff 结果修改两处换行；新旧快照 1,738 个文件中仅这两项不同。最终快照 `5ebde135ede9c2d85c1274c8f372538beb257e97d132139ed3f593c29a342c79`，归档 20,980,569 字节，SHA-256 `f3bd8fa21dfa07f32aec1024741cfcdcdb1b166bd75cc42a0d81ec393dae3e6a`。Aliyun 限额断网构建镜像 `deep-research-agent:snapshot-5ebde135ede9`，ID `sha256:c9337191c0f1e72f03d3b204a2c6ec13e473abcbb7a3c1350c5f4bd68f24704b`。
- 云端候选容器核对 921 个运行文件、数据库版本、OpenAPI 与局部待核、过期记录、未分级失败和回退稿的分级断言。切换前后数据库版本均为 `0046`，研究、问答、渲染活动数均为 0。仅重建 API，保留旧镜像 `snapshot-ba46255e8d02` 及历史文件。发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-delivery-20261219-5ebde135ede9` 保存原 Compose 清单、旧镜像 ID 和 `database-before.sql.gz`（388,382,543 字节，SHA-256 `9da804cceaf292263174a32c7819ca9c93c7851dac6f9cd1e19a2bf8c863b084`，`gzip -t` 通过）。
- API 健康、重启 0 次，数据库健康；生产容器非 root、就绪和公共资源、合成 XLSX 及中文 PDF 冒烟通过。公网根路径、`/readyz` 和新版 RunPage 资源 200，匿名 `/api/config` 为 401。
- [应用提交 CI](https://github.com/Lxiny-zy/deep-research-agent/actions/runs/50507686432) 5/8 通过：前端、PostgreSQL 集成、Docker、wheel、Linux 沙箱。Ruff 规则通过但格式检查报未格式化文件并崩溃，后续 mypy 和非 PG 测试未运行；Python 生产依赖审计报告 4 个包共 85 条（certifi、filelock、brotli、pillow）；Playwright 安装 Chromium 时不支持该运行器的 Ubuntu 26.04。未运行本机测试或提交真实研究任务，本次上线不代表完整功能验收。

## 2026-12-17 独立云端实测（`4fa36f30`）后低内存 PDF 渲染、局部待核引文绑定与 PDF NUL 字节边界修复（`99fb4394`）

[线上入口](https://search.lxinyer.com/)运行应用提交 `99fb4394`（由 `7afc188c` 与 `99fb4394` 两个显式白名单提交组成，零前端文件改动、无数据库迁移）。时间为北京时间。

- **背景与上线内容**（源自独立公开科研课题 `4fa36f30-9670-494d-b729-fd8c77dd59d9` 在 `snapshot-9eb635e1d042` 上的首轮线上真测诊断；首轮原始记录完整冻结于 `artifacts/releases/full-bugfix-and-bilingual-demo-20261217/live-eval-20261217/`）：
  1. **根治 `1.8 GiB` 宿主机 PDF 渲染子进程 `352 MiB` OOM 杀进程**：[`pdf.py`](../deep_research/workbench/delivery/pdf.py) 改用 `importlib.util.find_spec` 按磁盘路径加载轻量去 `GSUB` TrueType 西文字体（不导入 `matplotlib`，省去 `~90 MiB` RSS 并消除 `fi → ﬁ` 连字影响），中文回退至 PyMuPDF 共享只读段内置 TrueType CJK 字体并走原生 C++ `document.subset_fonts()`（不再把 65,535 字形 CFF `NotoSerifCJK` 装入百余个 `Story` 及触发 `fontTools` `+220 MiB` CFF 子集化峰值；实测同篇 2.1 万字报告 Linux `VmHWM` 降至 `<183 MiB`，`pdf_layout_advisories` 为 `[]`）；[`render_process.py`](../deep_research/render_process.py) 在子进程解包后立即清空 IPC JSON 请求字典（交付指纹升至 `v79`）。
  2. **保留局部待核报告中已通过段落的句级引文绑定**：[`citation_binding.py`](../deep_research/workbench/citation_binding.py) 在继续严格拒绝伪造 `pass` 记录、非单元全局错误及硬门代码的前提下，允许 `bound == True` 且仅含单元级可修订待核项的终稿为所有已通过单元建立 `reviewed_unit` / `fulltext_review` `CitationOccurrence`（修复单处软待核导致全篇 70+ 处已核验角标在右栏对勘席退化为「未绑定依据」且不直接加载摘录的问题，同时问题段落自身保持 `source_location` 未绑定状态）。
  3. **OA PDF `0x00` NUL 字节入库清洗与历史指纹兼容**：[`oa_pdf_fulltext.py`](../deep_research/tools/oa_pdf_fulltext.py) 在 PDF 文本抽取入口剥离 `\x00`，[`sql_repository.py`](../deep_research/persistence/sql_repository.py) 在 PostgreSQL `save_sources` 落库边界做 `_strip_pg_nul` 防护（消除 `CharacterNotInRepertoireError: 0x00`），同时保持已持久化 `Source` 反序列化原值不变以兼容历史任务 `prose_review.input_hash`。
- **隔离打包与镜像**：从独立 `git worktree`（`99fb4394`）打包，快照 `ba46255e8d02aa87058d5d0a81cc16eaa8585feb005d9605295a1cf3956dd9e2`，归档 `20,938,332` 字节，SHA-256 `b4df4e7d152e0ef5d5908728764540d81794585d238ac42d60c7cd157079a2e1`。断网构建（首次 legacy builder 第 6 步报临时缺层，同归档直接 `--phase build` 重试通过）为 `deep-research-agent:snapshot-ba46255e8d02`，Image ID `sha256:560440310ab4447104101149e0d0cf2e50843b5c2f746ec9be26e52eb4e5f106`；中间快照 `snapshot-47cbac026b14` 已在切换健康通过后自动移除。
- **生产检查与备份**：阿里云仓库 `/www/wwwroot/deep-research-agent` 已快进至 `99fb4394`。切换前后数据库版本 `0046`，活动研究/问答均为 `0/0`。发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-pdf-binding-fix-20261217-ba46255e8d02` 已保存并校验 `database-before.sql.gz`（`387,774,582` 字节，SHA-256 `a729cbe99cbb11bf396a812d596b164189b70accb21beb543a18175148a13cff`，`gzip -t` 通过）。上线后 `deep-research-agent-api-1` 状态 `healthy`、重启 `0` 次，容器内 `smoke_container.py` 通过；根盘 `/dev/vda3` 可用保持 `13G`（`66%`）。公网 `/readyz` 返回 `200`，匿名 `/api/config` 返回 `401`。
- **门禁与留证**：`ruff check` 0 错、`mypy` 0 问题；PDF/引文绑定/支持对齐/公式/全文/渲染进程/仓储回归 `289 + 68 + 20` 全部通过（0 失败）。证据与事后格式恢复回执位于 `artifacts/releases/cloud-eval-pdf-oom-binding-fix-20261217/`。

## 2026-12-17 全栈 BUG 收敛、工作台 `needs_review` 通用契约修复与 `/demo` 双语 PDF 矢量裁图精读沙盒（`ee21dd70`）

[线上入口](https://search.lxinyer.com/)运行应用提交 `ee21dd70`（由 `ba4f77b7..ee21dd70` 共 8 个职责清晰的显式白名单提交组成，完整收敛并验证工作区 84 个继承未提交文件、修复 3 处隐藏回归与通用 `needs_review` 交付死锁，并新增免登录双语 PDF 矢量裁图对勘沙盒；无数据库迁移）。时间为北京时间。

- **上线内容**：
  1. **构建、导出与生产磁盘长效治理**：[`.dockerignore`](../.dockerignore) 在图片排除规则后放行 `!frontend/public/**`；[`deploy_snapshot_aliyun.py`](../scripts/deploy_snapshot_aliyun.py) 在激活健康通过后按白名单自动清理历史构建目录解压源码树并仅保留最近 2 份 `database-before.sql.gz`（保留全部 18 项活跃 `image.yml` 与元数据），生产根盘 `/dev/vda3` 回收 `3.55 GiB`（可用空间 `9.3G / 76%` → `13G / 66%`）；[`demoShowcase.ts`](../frontend/src/lib/demoShowcase.ts) `toStandaloneDemoMarkdown` 闭环展厅独立 `.md` 下载的 `#ref-n` 锚点。
  2. **工作台 `needs_review` 通用契约根治与未提交批次收敛（保留 100% 真实防幻觉硬门）**：
     - **题录上下文动态同源绑定**：[`prose_review.py`](../deep_research/workbench/prose_review.py) 新增 `bibliography_sources` 与 `ProseReviewer.reference_context_for(markdown)`，与 [`writing_progress.py`](../deep_research/workbench/writing_progress.py)、[`acceptance_context.py`](../deep_research/workbench/acceptance_context.py)、[`publish.py`](../deep_research/workbench/publish.py) 共用动态题录上下文，彻底消除 `v2/v3` `coverage_hash` 断层；
     - **富格式交付与独立 `.md` 锚点分离**：[`publish.py`](../deep_research/workbench/publish.py) 显式使用 `present_markdown(..., standalone=False)` 杜绝裸 `<a id="ref-...">` 泄漏至 HTML/DOCX/PDF（`delivery_fingerprint` 升至 `v77`），[`bibliography.py`](../deep_research/bibliography.py) `standalone_markdown` 与 [`delivery_render.py`](../deep_research/workbench/delivery_render.py) 让独立 `.md` 同时具备 `#ref-` 锚点并保留 `〔待核：…〕`、宣讲讲稿、阅读限制与待核附录；
     - **开放检索诚实缺口闭环、比较项解耦与门禁自洽**：[`coverage_review.py`](../deep_research/workbench/coverage_review.py) 为开放检索任务提供确定性 `open-retrieval-scope` 基线，使按规范诚实声明「本次核验的证据未给出 / 未报告」不再死锁 `user_requirements`；[`requested_content.py`](../deep_research/workbench/requested_content.py) 剥离并列比较项共用的维度/范围后缀并避免「对比表以及…」误拆列头；[`gates.py`](../deep_research/workbench/gates.py) 与 [`issue_tiers.py`](../deep_research/workbench/issue_tiers.py) 将 `citation_gate` 的数量不足软告警对齐为可修订 `flagged`（越界引用仍硬阻断），并将 `missing_abstract_source` 与 `analysis` `warn` 归入可修订层；
     - **写作撤回保底与 `completion_repair` 自愈强化**：[`writers.py`](../deep_research/workbench/writers.py) 对已裁剪未用 URL 的 `seed.citations` 确定性重映射正文角标（不再丢弃 `seed` 从零盲写），撤回软未支持段落前校验引用下限，扩展同行评审评分自然变体识别；[`writing_prompt.py`](../deep_research/workbench/writing_prompt.py) 为 `peerReview` 补齐 `evidence-table` 规格；[`completion_repair.py`](../deep_research/workbench/completion_repair.py) 按真实 `assess_completion` 阻断门与待核数排序并复用候选交付包；[`revision.py`](../deep_research/workbench/revision.py) 在机械/表格硬错下降时不提前触发 `diminishing_returns`；
     - **继承批次全量合流**：HTTP 路由与准入抽离（`http/run_queries.py`、`run_submission.py`、`report_delivery.py`、`admission.py`、`api.py` 补充公开 `.pdf` 静态白名单）、Worker 未启动租约回滚与 Provider 协议降级 RPM 记账、轻量检索共享深读额度与选择器缓存、科学实验数据集角色防篡改（`evidence_roles.py`）、前端历史绑定版本只读降级与附件无 PDF 原文片段回退全部验证合入。
  3. **`/demo/dauhst-reading/read` 双语 PDF 2× 矢量裁图对勘沙盒与可核验红队遥测**：新增 [`DemoReaderPage.tsx`](../frontend/src/pages/DemoReaderPage.tsx) 及 `arXiv:2205.10102v3` 4 页高清矢量节选 [`dauhst-excerpt.pdf`](../frontend/public/demo/dauhst-excerpt.pdf)（`744,675 B`）与 117 块保真双语坐标清单 [`dauhst-bilingual.json`](../frontend/public/demo/dauhst-bilingual.json)（零后端接口、零模型调用、免登录体验左栏 PDF.js 矢量选区 + 0-Token 离线学术词典、右栏 2× 公式图表无损矢量裁切与 `J/K` 双向同步高亮）；[`DemoGalleryPage.tsx`](../frontend/src/pages/DemoGalleryPage.tsx) Stage 02 植入真实离线可复现的 **三级 0-Token 意图/防注入级联回执**（`90/110 = 81.8%` 零 Token 本地分流，`44` 例越狱攻防对测 `0` 漏放 / `0.0%` 误伤）与四联红队防线账本（`20/20` 毒化源隔离、`13/13` 伪引用拦截、`10/10 · 6/6` 矛盾并置与 PSL/IDNA 同源防刷、`StepRun.id` 尝试绑定 DAG 恢复）。
- **隔离打包与镜像**：从独立 `git worktree`（`ee21dd70`）纯净编译前端并打包，快照 `9eb635e1d042fa34ebf2ce3f28a6afc7898581aec8b2c7bf9255b5b837bfc089`，归档 `20,936,979` 字节，SHA-256 `34232d43159925e1be765c6d9be693109a5265726cdab8df36f9b00590166021`。断网构建为 `deep-research-agent:snapshot-9eb635e1d042`，Image ID `sha256:52201dde6fba1a465be9e3c5b4ee68dcd29001356fd72b4a4d51b6d8b603fd89`；旧快照标签已自动移除。
- **生产检查与备份**：阿里云仓库 `/www/wwwroot/deep-research-agent` 已快进至 `ee21dd70`。切换前后数据库版本 `0046`，活动研究/问答均为 `0/0`，历史研究/问答维持 `98/19`。发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-full-bugfix-bilingual-20261217-9eb635e1d042` 已校验并保存 `database-before.sql.gz`（`381,735,146` 字节，SHA-256 `5c25f72ac0ed6d3aa8a9d41f94878ac9b4ecff9fd4a8c1ca923bf295433cc97c`，`gzip -t` 通过）。上线后 `deep-research-agent-api-1` 状态 `healthy`、重启 `0` 次，容器内 `smoke_container.py` 通过；根盘 `/dev/vda3` 可用 `13G`（`66%`）。公网 `/readyz` 返回 `200`，匿名 `/api/config` 返回 `401`，`/`、`/welcome`、`/demo`、`/demo/cassi-review`、`/demo/cassi-slides`、`/demo/dauhst-reading`、`/demo/dauhst-reading/read`、`/demo/dauhst-bilingual.json`、`/demo/dauhst-excerpt.pdf` 及全部核心 JS/CSS 分包与离线样张 **27/27 返回 HTTP 200（`/api/config` 401）且逐字节 SHA-256 与隔离构建完全一致**。
- **门禁与留证**：全仓 `ruff check` 0 错、`mypy deep_research` 318 个源文件 0 问题、`check_dependency_locks.py` 通过；后端 `pytest -m "not pg"` 分轨与跨批次回归合计 `351 + 582 + 647` 全部通过（0 失败）；前端 `api:check`、`eslint`、`test:browser:check` 0 错，Vitest 全量 `110/110` 文件 `960/960` 通过，隔离构建 `check:bundle` 通过（`initialBytes = 409,729 B`，`initialGzipBytes = 129,661 B`，`initialCssGzipBytes = 16,429 B`，`cssGzipBytes = 67,076 B ≤ 69,632 B`），Playwright 5 组受控浏览器回归 `45/45` 通过。证据位于 `artifacts/releases/full-bugfix-and-bilingual-demo-20261217/`（`snapshot/` 与 `public-smoke.json`）。

## 2026-12-17 纯粹一屏 `/welcome` + 旗舰三幕交互展厅 `/demo` + 引导式精读台升级（`542b2489`）

[线上入口](https://search.lxinyer.com/)运行应用提交 `542b2489`（仅含 16 个前端展示升级与测试白名单文件，未夹带工作区继承的 18 份未提交前端文件及后端修改）。后端保持 `b606b82` 编排版本不变，零后端接口改动，无数据库迁移。时间为北京时间。

- **上线内容**：针对首版展厅的内容重复、静态缺乏原位画页直览、已登录双顶栏与文案错位及精读台首屏无绑定角标问题完成系统升级：1）[`WelcomePage.tsx`](../frontend/src/components/WelcomePage.tsx) 移除 `GuestShowcase`（删除 1,538 行冗余代码）回归纯粹 `100dvh` 3D 天球星盘扉页，登录与访客共享「探索实证展厅」直达 `/demo`；2）[`App.tsx`](../frontend/src/App.tsx) 与 [`DemoMasthead.tsx`](../frontend/src/components/DemoMasthead.tsx) 对登录态与访客态统一采用单层液态玻璃顶栏（消除已登录双顶栏叠放，保留已登录 `Ctrl+K` 命令面板），中段集成弹簧水滴滚动锚点（ScrollSpy），右段与展厅操作区按身份自适应——已登录用户通过 [`demoShowcase.ts`](../frontend/src/lib/demoShowcase.ts) `seedDemoToWorkbench` 一键将示范课题 Prompt 与匹配主模板预填至工作台首页草稿（零自动扣费发起）；3）[`DemoGalleryPage.tsx`](../frontend/src/pages/DemoGalleryPage.tsx) 与新增 [`DemoStagePreview.tsx`](../frontend/src/components/DemoStagePreview.tsx) 将 `/demo` 收敛为三幕高密度交互舞台（§ 01 悬停即切英文期刊原页温润荧光对勘 + 大模型幻觉对照 + `bird` 数据集双源冲突并置；§ 02 全中文 5 节点光学脉冲求证沙盘与定点门禁拆解；§ 03 五态原位真迹翻页画廊，无需下载即可原位翻阅专著三线表页、16:9 组会 PPTX 幻灯片与 4 分支可放大高清导图 + 底部 5 课题胶片索引）；4）[`DemoDetailPage.tsx`](../frontend/src/pages/DemoDetailPage.tsx) 首屏不滚动页面自动优选高印证/分歧引文并在历史无句级发生绑定快照上自动展开来源核验摘录，新增可关闭的「开卷体验热区」三步导览条，并在 [`useEvidenceFocus.ts`](../frontend/src/hooks/useEvidenceFocus.ts) 改用 `event.composedPath()` 根治点击顶栏主题切换图标替换导致右栏误关问题。
- **隔离打包与镜像**：从独立 `git worktree`（`542b2489`）纯净编译前端并打包，快照 `31e9d80baa3d123cc188c473cbe3d16a60c3976a04ce989ea4abfd0c8eea16af`，归档 `19,397,868` 字节，SHA-256 `102ee4740e64c190fd1e1fe203718de73293940ab769b9a2abc727823ef6c178`。基于上版镜像 `deep-research-agent:snapshot-fd2196b93d88` 断网构建为 `deep-research-agent:snapshot-31e9d80baa3d`，Image ID `sha256:e2615a7e39557d451a0d38d2a4d46189b16808a471426883cce493e42bf519a3`。离线候选容器核对 `index.html`、`DemoGalleryPage-DFIVXTYN.js`、`DemoDetailPage-C8crpG7G.js`、`DemoMasthead-DAC4j53h.js` 与 `WelcomePage-BotEaHCp.js` SHA-256 一致后激活；原标签 `snapshot-fd2196b93d88` 已移除。
- **生产检查与备份**：阿里云仓库 `/www/wwwroot/deep-research-agent` 已快进至 `542b2489`。切换前后数据库版本 `0046`，活动研究/问答均为 `0/0`，历史研究/问答维持 `98/19`。发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-frontend-flagship-demo-20261217-31e9d80baa3d` 已校验并保存 `database-before.sql.gz`（`381,735,145` 字节，SHA-256 `1535d2c06a700e34e4e575368bd6ebb73098cfd1f179052289100d580bcdc2a7`，`gzip -t` 通过）。上线后 `deep-research-agent-api-1` 状态 `healthy`、重启 `0` 次，容器内 `smoke_container.py` 通过；根盘可用 `9.3G`（`76%`）。公网 `/readyz` 返回 `200`，匿名 `/api/config` 返回 `401`，`/`、`/welcome`、`/demo`、`/demo/cassi-review`、`/demo/cassi-slides`、`/theme-init.js`、`index-DgOg0-AU.js`、`index-0kHKgn_x.css`、`views-styles-C4tBOhOW.css`、`WelcomePage-BotEaHCp.js`、`DemoMasthead-DAC4j53h.js`、`DemoGalleryPage-DFIVXTYN.js`、`DemoDetailPage-C8crpG7G.js`、`ReportView-CqflL3Bi.js`、`/demo/catalog.json`、`/demo/cassi-review.json`、`/demo/cassi-slides.json`、`/demo/images/csi-mindmap-overview.png`、`cassi-review-v1.pdf`、`cassi-review-v1.docx`、`cassi-slides-v1.pptx` **21/21 返回 HTTP 200 且逐字节 SHA-256 与隔离构建完全一致**。
- **门禁与留证**：`eslint` / `tsc --noEmit` / `test:browser:check` 0 错；Vitest 全量 `110/110` 文件 `956/956` 通过；隔离构建 `check:bundle` 通过（`initialBytes = 409,367 B`，`initialGzipBytes = 129,549 B`，`initialCssGzipBytes = 16,429 B`，`cssGzipBytes = 66,911 B ≤ 69,632 B`）；Playwright `controlled-theme-sepia.spec.ts` + `controlled-demo-showcase.spec.ts` `8/8` 通过。证据位于 `artifacts/releases/frontend-flagship-demo-20261217/`（`snapshot/` 与 `public-smoke.json`）。

## 2026-12-16 访客五幕实证交互展厅与 `/demo` 公开只读工作台沙盒（`3f851752`）

[线上入口](https://search.lxinyer.com/)运行应用提交 `3f851752`（仅含 44 个访客五幕展厅、`/demo` 只读示范沙盒、回归测试与 5 份公开学术脱敏静态快照文件，未夹带工作区继承的 18 份未提交前端文件及后端修改）。后端保持 `b606b82` 编排版本不变，零后端接口改动，无数据库迁移。时间为北京时间。

- **上线内容**：面向未登录访客构建「一体双层」零消耗公开体验体系：1）**丰富访客长页**（未登录 `/` 与 `/welcome` 首屏保留 `100dvh` 极简星盘扉页与「免登录体验示范」次主按钮，向下滚动展开 [`GuestShowcase.tsx`](../frontend/src/components/GuestShowcase.tsx) 五幕交互画廊——引文逐字对勘微剧场含「普通大模型风险对照」及 `bird` 数据集仿真 vs 实测冲突、复用生产级 `OrchestrationPipeline`/`StatsBar` 的五阶可观测编排回放台、五大科研形态 × 同源 PDF/Word/PPTX/导图离线产物直下、5 课题 Bento 实证橱窗与工程护城河收口；已登录用户仍保持 `580ms` 上掀直进工作台）；2）**`/demo` 公开实证展厅与 `/demo/:slug` 只读 B+1 精读工作台沙盒**（[`DemoGalleryPage.tsx`](../frontend/src/pages/DemoGalleryPage.tsx)、[`DemoDetailPage.tsx`](../frontend/src/pages/DemoDetailPage.tsx)、[`DemoMasthead.tsx`](../frontend/src/components/DemoMasthead.tsx)，直接复用生产级 `ReportView`、`EvidencePanel`、`StructuredDocumentPreview` 与三级引文 Quick Look 微镜，覆盖 `cassi-review` 文献综述、`dauhst-review` 同行评审、`dauhst-reading` 论文精读、`csi-mindmap` 知识导图与含 8 处跨文献分歧诚实保留的 `cassi-slides` 组会汇报）；3）[`LoginGate.tsx`](../frontend/src/components/LoginGate.tsx) 新增免登录浏览公开示范展厅出口，[`OnboardingTour.tsx`](../frontend/src/components/OnboardingTour.tsx) 补充 3 步内联可视化徽章预览，并在 [`vite.config.ts`](../frontend/vite.config.ts) 将 `@layer views` 归并至延迟样式块 `views-styles` 净省 `3.4 KB` CSS gzip 体积。
- **隔离打包与镜像**：从独立 `git worktree`（`3f851752`）纯净编译前端并打包，快照 `fd2196b93d88c14d51924c12a5b26d2cd256d475d0a200d6ef457c3a93ef24c9`，归档 `19,387,441` 字节，SHA-256 `62102000c674af53af3e6a8752e6bf36043e78ddd16b9f64f6489cc6548ddb97`。基于上版镜像 `deep-research-agent:snapshot-2b435e59464a` 断网构建为 `deep-research-agent:snapshot-fd2196b93d88`，Image ID `sha256:b0043007968018fc47ff86a60123bf5ed68d423e09912d8735713f02df704c58`。离线候选容器核对 `/app/frontend/dist/index.html`、`/app/frontend/dist/demo/catalog.json` 与 `/app/frontend/dist/assets/demo/v1/cassi-review-v1.pdf` SHA-256 一致后激活；原标签 `snapshot-2b435e59464a` 已移除。
- **生产检查与备份**：阿里云仓库 `/www/wwwroot/deep-research-agent` 已快进至 `3f851752`。切换前后数据库版本 `0046`，活动研究/问答均为 `0/0`，历史研究/问答维持 `98/19`。发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-frontend-guest-showcase-20261216-fd2196b93d88` 已校验并保存 `database-before.sql.gz`（`381,735,156` 字节，SHA-256 `210787e540daef79cdcf9ce53bc72c6bb444aef0ef96f935091f294851ab6fb6`，`gzip -t` 通过）。上线后 `deep-research-agent-api-1` 状态 `healthy`、重启 `0` 次，容器内 `smoke_container.py` 通过；根盘可用 `11G`（`73%`）。公网 `/readyz` 返回 `200`，匿名 `/api/config` 返回 `401`，`/`、`/welcome`、`/demo`、`/demo/cassi-review`、`/demo/cassi-slides`、`/theme-init.js`、`index--mR4dIPD.js`、`index-0kHKgn_x.css`、`views-styles-BypfNKSU.css`、`WelcomePage-DyuNZTIb.js`、`GuestShowcase-BvatWv9a.js`、`DemoGalleryPage-B5NFK85T.js`、`DemoDetailPage-DGCoA-7Y.js`、`ReportView-DwRoY6tu.js`、`/demo/catalog.json`、`/demo/cassi-review.json`、`/demo/cassi-slides.json`、`/demo/images/csi-mindmap-overview.png`、`cassi-review-v1.pdf`、`cassi-review-v1.docx`、`cassi-slides-v1.pptx` **21/21 返回 HTTP 200 且逐字节 SHA-256 与隔离构建完全一致**。
- **门禁与留证**：`eslint` / `tsc --noEmit` / `test:browser:check` 0 错；Vitest 全量 `111/111` 文件 `954/954` 通过；隔离构建 `check:bundle` 通过（`initialGzipBytes = 129,764 B`，`initialCssGzipBytes = 16,429 B`，`cssGzipBytes = 65,595 B ≤ 69,632 B`）；Playwright `controlled-theme-sepia.spec.ts` + `controlled-demo-showcase.spec.ts` `8/8` 通过。证据位于 `artifacts/releases/frontend-guest-showcase-20261216/`（`snapshot/` 与 `public-smoke.json`）。

## 2026-12-15 `/welcome` 掀幕过渡零闪回与首页预挂载修复（`88555ada`）

[线上入口](https://search.lxinyer.com/)运行应用提交 `88555ada`（仅含 6 个 `/welcome` 掀幕状态衔接与测试文件，未夹带工作区继承未提交改动）。后端保持 `b606b82` 编排版本不变，无数据库迁移。时间为北京时间。

- **上线内容**：根治从 `/welcome` 上拉或点击「进入工作台」时短暂闪回遮屏并卡顿的问题：1）[`WelcomePage.tsx`](../frontend/src/components/WelcomePage.tsx) 在 `reveal === true` 正式掀幕完成时保持 `leaving = true`（锁定 `.is-leaving` 停留在 `translate3d(0, -104%, 0)` 屏外直至组件卸载），仅访客 `reveal === false` 登录聚拢回退恢复；2）[`App.tsx`](../frontend/src/App.tsx) 引入 `dismissedWelcomeKey` 于 `finishIntro` 提交帧同步关闭 `showIntro`，消除 React Router `navigate('/')` 异步等待期 `data-intro-stage` 从 `'revealing'` 回退到 `'covered'` 的遮罩回弹，同时在扉页展示期及空闲队列提前预取 `'home'` 分包、同步高亮「工作台」导航胶囊并对只读角色在 `/welcome` 拦截工作台预渲染；3）[`main.tsx`](../frontend/src/main.tsx) 将 `/welcome` 路由由 `element: null` 升级为 `lazy: lazyPage('home')`，使工作台在掀幕背后预先渲染，消除掀开后冷启动与布局跳变。
- **隔离打包与镜像**：从独立 `git worktree`（`88555ada`）编译前端并打包，快照 `2b435e59464a9a6dfb9f1b976efa914eddeb480387703789a01aebda7bfc433a`，归档 `13,887,198` 字节，SHA-256 `374d7423ad7d404629cb1baf64fe92516fa5611e0044dfadae7950b2ef139c2c`。基于上版镜像 `deep-research-agent:snapshot-65fa6dbda9b9` 断网构建为 `deep-research-agent:snapshot-2b435e59464a`，Image ID `sha256:a8ac55e64c6c725d720906a1b8e677fa0886e2ff8b49d2d248d39eb2e91763ec`。离线候选容器核对 `/app/frontend/dist/index.html` SHA-256（`8d53a92d18a5257ca9d343a8e0d287e311424ae1ec7c454c5ba986a4e5d5ef6d`）一致后激活；原标签 `snapshot-65fa6dbda9b9` 已移除。
- **生产检查与备份**：阿里云仓库 `/www/wwwroot/deep-research-agent` 已快进至 `88555ada`。切换前后数据库版本 `0046`，活动研究/问答均为 `0/0`，历史研究/问答维持 `98/19`。发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-frontend-welcome-20261215-2b435e59464a` 已校验并保存 `database-before.sql.gz`（`381,735,152` 字节，SHA-256 `83c965898824d3dffc226fef3d65ebd4b0499fcca9649b6ff4baba78f16f64f5`，`gzip -t` 通过）。上线后 `deep-research-agent-api-1` 状态 `healthy`、重启 `0` 次，容器内 `smoke_container.py` 通过；根盘可用 `12G`（`70%`）。公网 `/readyz` 返回 `200`，匿名 `/api/config` 返回 `401`，`/`、`/welcome`、`/theme-init.js`、`index-BlKVTt_w.js`、`index-B5awJvAW.css`、`WelcomePage-l5AtZsRR.js`、`WelcomePage-BQKSfafX.css`、`NewResearchPage-BTVcUP22.js`、`NewResearchPage-RWgLe75H.css`、`CommandPalette-Tor3n2oY.js`、`RunPage-qFQ5jYQz.js`、`RunPage-CVjawqNn.css`、`QaPage-nSgCZ_y4.js` **13/13 返回 HTTP 200 且逐字节 SHA-256 与隔离构建完全一致**。
- **门禁与留证**：`eslint` / `test:browser:check` 0 错；Vitest 全量 `109/109` 文件 `939/939` 通过（含 `WelcomePage.test.tsx` 11 项与 `App.test.tsx` 14 项含异步挂起 `/` 用例）；`check:bundle` 通过（`initialGzipBytes = 128,773 B`，`initialCssGzipBytes = 16,465 B`，`cssGzipBytes = 69,028 B ≤ 69,632 B`）；Playwright `controlled-theme-sepia.spec.ts` `5/5` 通过（含逐帧 `requestAnimationFrame` 单调上掀零回弹实测，设置 `reducedMotion: 'no-preference'`）。证据位于 `artifacts/releases/frontend-welcome-curtain-20261215/`（`snapshot/` 与 `public-smoke.json`）。

## 2026-12-15 前端深度审计闭环修复（`6c038729`）

[线上入口](https://search.lxinyer.com/)运行应用提交 `6c038729`（仅含 41 个前端审计修复与回归测试文件，未夹带工作区继承未提交改动）。后端保持 `b606b82` 编排版本不变，无数据库迁移。时间为北京时间。

- **上线内容**：基于四路并行只读审计 + Chromium 多视口几何探测发现，全面修复 `566f24d` 线上问题：将 `.anim-reveal` 终点 `filter: blur(0)` 改为 `none` 并为 `.cite-loupe` 与 `.selection-bubble` 启用 `createPortal(..., document.body)` 彻底解决悬浮预览窗被包含块劫持掉出视口（`RV-01`）；`ReportView` 严格按句级 `CitationOccurrence` 作用域渲染角标分级与悬停摘要、取消 `statement` 冒充原文引语并收紧 `verified`/语义/数值门禁与多引文同源归属（`RV-02/03`）；`useQaDraft` 导出 `seedQaDraft` 同步内存缓存与 `freshQa` 修复划词追问交接（`RV-04`）；`useEvidenceFocus` 补齐 `.run-floating-dock / .run-conflict-jump` 白名单修复跳至冲突二连击自关死（`RV-05`）；打通 `LibraryPage` `?project=` 路由绑定（`RV-06`）；`useFocusTrap` 排除 `[tabindex="-1"]` + IME `Escape` 防误关并补全全局模态框 `inert` 与 `⌘K`/扉页滚轮互斥（`RV-07/08`）；限定 `.evidence-drawer.is-inline-rail .evidence-drawer-head` 消除 `@layer views` 跨页污染（`RV-09`）；增加 `.editorial-masthead::before` 顶部防漏字渐隐遮罩、`useSpecularRim` 全局单例、`/agents` 角色矩阵列宽与 `<=1280px` 滚动防重叠、`/qa` 零多余滚动、`320px` 控条与横屏 `/welcome` 适配及 48px 蓝图网格/Bento 方法论卡统一，并清理 15 个零引用死令牌与死原语、修复无障碍焦点对比度与阅读器 View Transition 虹膜竞态。
- **隔离打包与镜像**：从独立 `git worktree`（`6c038729`）在隔离环境中编译前端并打包，快照 `65fa6dbda9b94eff8004bf13e909a01c002fb8413fd32e7801ba215cd1f3b98c`，归档 `13,884,862` 字节，SHA-256 `cde2af8ca1daae55821312926368ae9b424a58ccd7cb416c0d4fe0a8cff16c21`。基于上版镜像 `deep-research-agent:snapshot-697e5c5a05e9` 断网构建为 `deep-research-agent:snapshot-65fa6dbda9b9`，Image ID `sha256:09654d1d5609d42990e89f9a5c45d28917c357ac54cefe9962e5da8f786a25cf`。离线候选容器核对 `index.html` 与构建入口产物哈希一致后激活；原标签 `snapshot-697e5c5a05e9` 已移除。
- **生产检查与备份**：阿里云仓库 `/www/wwwroot/deep-research-agent` 已快进至 `6c038729`。切换前后数据库版本 `0046`，活动研究/问答均为 `0/0`，历史研究/问答维持 `98/19`。发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-frontend-apple-audit-20261215-65fa6dbda9b9` 已校验并保存 `database-before.sql.gz`（`381,735,125` 字节，SHA-256 `646e2af093efb929add20c1136ea3d6449e0060bf32f64ce0e52c9606fe74f86`，`gzip -t` 通过）。上线后 `deep-research-agent-api-1` 状态 `healthy`、重启 `0` 次，容器内 `smoke_container.py` 通过；根盘可用 `13G`（`68%`）。公网 `/readyz` 返回 `200 {"status":"ready"}`，匿名 `/api/config` 返回 `401`，`/`、`/theme-init.js`、`index-6zDmQNst.js`、`index-B5awJvAW.css`、`CommandPalette-Bhr0suQm.js`、`RunPage-DUsjQxJD.js`、`RunPage-CVjawqNn.css`、`ReportView-D6w4O7oX.js`、`NewResearchPage-DusZakMz.js`、`WelcomePage-Cwz9VPXG.js`、`WelcomePage-BQKSfafX.css`、`QaPage-B-6T0Uw_.js` **12/12 返回 HTTP 200 且逐字节 SHA-256 与隔离构建完全一致**。
- **门禁与留证**：`eslint` / `tsc --noEmit` / `test:browser:check` 0 错；Vitest 全量 `109/109` 文件 `938/938` 通过（新增 `useSpecularRim.test.ts` 与 `RunPage.audit.test.tsx`）；`check:bundle` 通过（`initialGzipBytes = 128,691 B`，`initialCssGzipBytes = 16,465 B`，`cssGzipBytes = 69,028 B ≤ 68 KiB`）；Playwright 12 份受控浏览器回归 `97/97` 通过，Chromium 实测探针验证 `RV-01`/`RV-09`/`RV-10`/`RV-11`/`T4-04`/`T4-05` 及 `/welcome` 横屏全通过。证据位于 `artifacts/releases/frontend-apple-audit-20261215/`（`snapshot/` 与 `public-smoke.json`）。

## 2026-12-15 Apple HIG × 黛墨赤陶前端设计体系与全站交互升级

[线上入口](https://search.lxinyer.com/)运行应用提交 `566f24d6`（仅含 49 个前端改动文件，未夹带工作区未提交后端改动）。后端保持 `b606b82` 编排版本不变，无数据库迁移。时间为北京时间。

- **上线内容**：全站设计系统重构为 **Apple HIG × 黛墨赤陶** 双主题（亮色白瓷 `#F2F2F5/#E9E9ED/#FFFFFF/#1D1D1F` + 赤陶 `#C04328`、暗色暖炭 `#131210/#171614/#1D1C1A/#F5F5F7` + 暖赤陶 `#E57A60`），清退 `sepia` 并将旧缓存无闪烁迁移至 `light`；48px 工程蓝图细格 + 96px `+` 十字准星背景（打印自动关闭）；36px 液态玻璃三气泡悬浮顶栏、弹簧水滴滑块主导航、同色系灵动研究气泡（`DynamicResearchIsland`）、懒加载全局 `⌘K/Ctrl+K` Spotlight 命令面板（`CommandPalette`）、首页 Bento 三联瓷砖与弹性 Segmented 立题舱；报告精读台 B+1 三海拔瘦身、基于真实核验结果的三级引文胶囊与 140ms Quick Look 悬停微镜、划词追问气泡、底端悬浮液态控制条及全站问答/双栏 PDF 精读/任务记录/资料库/角色/设置视觉统一，全站 8 页与欢迎页替换为当代科学哲思文案。
- **隔离打包与镜像**：从独立 `git worktree`（`566f24d6`）打包，确保 0 个未提交后端文件进入归档；快照 `697e5c5a05e96825e5b9b8eef63a6f1dc0261c7e9c9130478684ce6223c13c03`，归档 `13,866,722` 字节，SHA-256 `7350c542d7f9c7971a80b87d58abce6ddf76936278949db6385af89019663a85`。基于上版镜像 `deep-research-agent:snapshot-7d4e8b0a1d16` 断网构建为 `deep-research-agent:snapshot-697e5c5a05e9`，Image ID `sha256:5b7a5157329b059320b2a0296f17628b53b5781595dabe7bbce916cdd11b5eb1`。离线候选容器核对 `index.html` 与构建入口产物哈希一致后激活；原标签 `snapshot-7d4e8b0a1d16` 已在确认无引用后移除。
- **生产检查与备份**：阿里云仓库 `/www/wwwroot/deep-research-agent` 已快进至 `566f24d6`。切换前后数据库版本 `0046`，活动研究/问答均为 `0/0`，历史研究/问答维持 `97/19`。发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-frontend-apple-20261215-697e5c5a05e9` 已保存并校验 `database-before.sql.gz`（`379,633,552` 字节，SHA-256 `566cc44bf9a1082fed38c0cb0c9d260d250f07f7e728e894697653ae09e85f43`，`gzip -t` 通过）。上线后 `deep-research-agent-api-1` 状态 `healthy`、重启 `0` 次，容器内 `smoke_container.py`（非 root、就绪/静态资源、XLSX 与中文 PDF）通过；根盘可用 `13G`（`67%`）。公网 `/readyz` 返回 `200 {"status":"ready"}`，匿名 `/api/config` 返回 `401`，`/`、`/theme-init.js`、`index-BOeywNMj.js`、`index-C9b27U1i.css`、`CommandPalette-DQc6_6AL.js`、`RunPage-Ca_MrCh6.js`、`NewResearchPage-B-Z2ktxd.js`、`WelcomePage-DbK2ccX2.js`、`QaPage-BSuCmt03.js` **9/9 返回 HTTP 200 且逐字节 SHA-256 与本地构建完全一致**。
- **门禁与留证**：`eslint` / `tsc --noEmit` / `test:browser:check` 0 错；Vitest 全量 `107/107` 文件 `898/898` 通过；`check:bundle` 通过（`cssGzipBytes = 68,715 B ≤ 68 KiB`，低于改前 `68,874 B`）；Playwright 12 份受控浏览器回归 `97/97` 通过（首轮在 `controlled-next-step` 390/320px 捕到 `.run-next li` 网格溢出，修复后复验 `17/17` 全绿）。本地证据位于 `artifacts/releases/frontend-apple-20261215/`（`snapshot/` 与 `public-smoke.json`）。未在线触发付费模型任务。

## 2026-12-15 编排、调度和中断恢复

[线上入口](https://search.lxinyer.com/)运行应用提交 `b606b82543d55bdf6e85233c999aac50c3ce8042` 的编排更新。图调度按节点保存进度，嵌套工作流和多团队任务恢复时复用已提交的结果。仅替换 API，沿用前端产物，无数据库迁移。时间为北京时间。

- **首次发布偏差**。01:07 启动的 `337d1ae4501f` 从工作区打包。文件数量检查发现差异后，发布时仅核对了声明的提交和归档哈希，未拦截不符的内容。与目标比，归档中 70 项内容不同，另有 7 项额外文件和 116 项仅换行不同。实际运行的后端包含 17 项未提交改动及 5 个额外模块，涉及 HTTP、队列、问答等。前端构建产物未变。首轮备份通过 `gzip -t`。记录数量和活动检查仅反映采样时点，无法据此判断期间所有请求的影响。
- **纠正与复核**。从隔离导出目录执行打包，逐项匹配 1,163 个 Git 文件和上版 505 个前端产物。基于上版镜像 `990680591c65` 断网构建，首次在第 6 步报告缺层，原归档重试通过。先核对隔离容器，再于 01:39 启动纠正版。候选和在线容器的 894 项运行文件匹配清单，另有 256 个静态资源与上版镜像完全一致，没有其他文件差异。原版、误发版与临时基础标签已移除，不能直接用旧标签回切。
- **最终版本**。快照 `7d4e8b0a1d1638007a0275efd03baff733428a98b09440941b6c67f9c16f5026`，归档 SHA-256 `c4a7f57feee3d422d1b2c7b7023543e1683dda789d4dec0a896b86a6cc58dfd2`，镜像 `deep-research-agent:snapshot-7d4e8b0a1d16`，ID `sha256:ce51de2b53847dbcc0800c29f7352bd42a65647d77aeea99d8eb9eb4ec353027`。
- **生产检查**。纠正前后数据库版本 `0046`，研究、问答和渲染记录分别为 97、19、133，三类活动数均为 0。发布目录 `no-task-quota-orchestration-corrected-7d4e8b0a1d16` 中的 `database-before.sql.gz` 共 379,633,564 字节，SHA-256 `ca1e9beeb2f99a8c5e4c4be810431faa9f0c7ff3921119266424c4cb8d19020f`，`gzip -t` 通过。API 健康、重启 0 次。非 root、就绪、静态资源、合成 XLSX 和中文 PDF 通过。公网 `/readyz` 就绪，首页等 7 项静态内容均返回 200 且哈希匹配。
- **验证范围**。隔离源码冻结回归 556 通过，16 项 PG 未选。单跑的 17 个部署场景已含在 556 项内。本机独立 PostgreSQL 16 的完成与恢复仓储测试 28 通过。未运行全部后端、浏览器套件或真实付费模型。证据位于本地 `artifacts/releases/orchestration-20261215/` 的 `corrected2-verified.json`、`first-runtime-audit.json`、`preflight-013757.json`、`postflight-014047.json`、`public-corrected.json` 和测试日志中。

最新上线为 **2026-12-14 用户字数契约、数值单位归属与多关键词检索恢复**。[线上入口](https://search.lxinyer.com/)。本次只发布下述快照，之后做的镜像保留和比较对象澄清改动属于独立本地维护，尚未构建或部署。

- **上线改进**：工作台任务契约在用户明确提出全篇字数时冻结同一长度规则，写作、修订和交付分级共用，不改变没有明确长度要求时的模板默认；引文审核新增同值异单位、百分比/百分点及相邻引文单位归属的确定性检查，候选原文仍只供局部修订并在修订后重新审核；多关键词子题中断后按身份绑定恢复已成功且非空的查询，未完成查询才补发，重新经过来源门。兼容既有查询进度，未新增无条件模型调用、数据库迁移或支持记录版本。
- **隔离候选**：快照 `8566db757cfc9c92f7d5dc1c8e604e8e56b8d3555c06303a68ddaa10a9562f99`，归档 13,823,447 字节，SHA-256 `cdc4d82c6969b77cc5d7f3b25dd99be79beef364a0bd4280d066502140ba99b9`。基于上一版 `2b179db6f386` 逐项匹配既有源清单，12 项修改、5 项新增、无删除。候选镜像 `deep-research-agent:snapshot-8566db757cfc`，ID `sha256:990680591c6517d4c758dfbe12d7cfe95854a6a250be4dbf6903dfe2b5dc2a08`；DB 及镜像迁移均为 `0046`。
- **回归与边界**：冻结的 39 个测试文件包含 789 个唯一用例，隔离最终单轮 `789 passed, 1 warning`，未运行 PostgreSQL 标记用例。之前两轮含路径问题的记录分别为 744 通过/45 失败与 785 通过/4 失败，未与最终结果相加；各轮测试 ID 顺序一致。上线前的支持集成 401 项通过（含 27 项新增），查询恢复回归 238 项通过及 2 项准入/额度测试通过；均为合成和本地受控验证。真实外部模型效果、付费消耗及科研报告的整体质量未验证。
- **上线与现场检查**：仅重建 API，无数据迁移。切换前活动研究、问答 `0/0`，历史记录 97/19；切换后迁移 `0046`、容器健康、重启 `0`，数量未变。镜像内 14 个修改的应用文件与候选清单匹配；合成检查覆盖非 root 运行、就绪静态资源、XLSX 与中文 PDF。公网 `/readyz`、`/`、`/science-research-icon.svg`、`/favicon.svg` 均为 HTTP 200，首页字节哈希匹配候选。
- **数据库与镜像占用**：独立保存切换前数据库压缩备份 `database-before.sql.gz`，379,633,545 字节，SHA-256 `0e0fe8faab8144dd591c324e8344c8b44f5a4bb4c2b6d32d3c6f33aa1c2dfd07`，`gzip -t` 通过；用户随后要求不保留备份镜像，本次未留旧版本标签。核对全部 9 个现存容器（含停止容器）对旧镜像无引用后，移除了本项目已不再使用的历史 snapshot、rollback 及构建基础标签。最终镜像清单仅留 `snapshot-8566db757cfc`，当前服务镜像、健康状态及容器 ID 未变化。共享层仍被新版使用；实测可用空间增加 46,432,256 字节（约 44.3 MiB），未删除数据库、数据卷或发布目录。
- **在线留证**：准备与镜像断网冒烟见 `artifacts/releases/quality-20261214/20261214T012202679941Z/prepare.log`、`image-smoke.log`；最终隔离测试清单及逐 ID 核对见 `regression-verified.json`；切换、数据库与导出检查见 `activation-preflight.log`、`activate.log`、`postflight.log`；公网和仅保留最新版检查见 `public-smoke.json`、`public-after-retirement.json`、`image-retirement.log`。
- **回退说明**：按用户要求未留旧镜像或回退标签；当前线上只有最新项目镜像，不可用旧标签快速回切。服务器仍保存本次切换前数据库备份，但该备份不是可直接启动的旧 API 镜像。

## 发布前检查与升级影响约束

- **零活动窗口发布规则**：凡改动研究员 / 写作者 `SYSTEM` 提示词文本或 `SUPPORT_POLICY_VERSION`，切换镜像前必须确认活动研究与活动问答数均为 0（`active_runs=0`、`active_qa=0`），避免正在运行或待恢复任务重跑已付费进度。
- **核验策略版本升级影响（`SUPPORT_POLICY_VERSION = 9` / `COMPATIBLE_SUPPORT_POLICIES = frozenset({8, 9})`）**：与 `deep_research/workbench/support.py` 定义一致，本次由 v8 升至 v9 对以下四类状态生效，切换前须先满足上述零活动研究/问答检查：
  1. **在途写作任务**：写作进度身份（`writing_progress.py` `for_writer` 的 `inputs`）包含 `SUPPORT_POLICY_VERSION`；发布时正在写作的在途任务恢复后将从首稿重新开始。
  2. **历史已完成核验记录与交付缓存**：交付指纹（`publish.py` `delivery_fingerprint`）随 `support_policy` 变化失效并在下次下载时重建交付包；但历史已完成任务的正文、表格、图、导图核验记录按兼容集合 `COMPATIBLE_SUPPORT_POLICIES = frozenset({8, 9})` 继续有效——在正文、证据与范围未变时不因规则放宽作废历史结论、不扣留 HTML/Word/PDF 正式格式，也不会重新核验已完成任务的正文（按旧版本匹配的记录仅附带非阻断建议级 `legacy_policy` 提示）。
  3. **中断问答恢复**：问答请求身份（`qa_api.py` `request_identity`）包含 `SUPPORT_POLICY_VERSION`；发布前中断的问答任务因身份变化无法从检查点续答。
  4. **增量单元结论过滤**：草稿生命周期内的增量单元核验结论按 `policy_version` 过滤，仅复用与当前策略版本（及核验器规则键）匹配的已保存结论。
- **写作进度身份版本门控**：新任务在 `create_initial_execution` 冻结 `_writing_identity_version = 2`，将 `base_url` 纳入写作草稿身份；升级前未携带该字段的历史任务按 v1 口径（忽略 `base_url`）复用已保存草稿与核验记录。
- **多实例配置同步**：所有经 `require_api_key` 鉴权的端点（含 `/api/qa/*`、`/api/reader/*`、`/api/runs*`、`/api/config`）在检测到共享 `ConfigStore` 版本推进时，统一刷新 `app.state.settings` 与 `inline_worker.settings`；未变化时跳过重复解密加载。

最新发布为 **2026-12-13 研究方法编排、专项取证与恢复兼容**。[线上入口](https://search.lxinyer.com/)

- 基于 `7c8e327f8458` 隔离打包，修改 15 个文件、新增 22 个、删除 0 个。快照 `2b179db6f3865874c9612155fd1e6fba7a01c59e45943f75e5db0233975195ca`，归档 13,808,613 字节，SHA-256 `23d6687fb57dc7ce42586d2bef98cfd2360600083a2b01cdf28a13d74eaaffd8`。镜像 `deep-research-agent:snapshot-2b179db6f386`，ID `sha256:aa55fac6f275be7419fc0354c3a5c96db68207c68ce9761c4da3fcd3eb5e5116`。
- 隔离回归 323 项通过，16 项 pg 用例未运行。断网镜像验证 14 条工作流的 34 个方法绑定及恢复。仅重建 API，切换前后活动研究、问答均为零，DB 与镜像迁移版本均为 `0046`。上线后容器健康、重启 0 次，`scripts/smoke_container.py` 验证资源、XLSX 和中文 PDF，公网 `/`、`/readyz` 均返回 HTTP 200。未调用真实模型。
- 发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-method-20261213-2b179db6f386` 保存 `previous-compose.txt`、`previous-image.txt` 和切换前备份 `database-before.sql.gz`（379,633,551 字节，SHA-256 `a4c1641b43d48d2654ba0667d704a17ff730b6e8e0782414df64ce9fadcef9e0`）。回退镜像 `deep-research-agent:rollback-2b179db6f386` 已核对指向前版 `e4d37bb5e305`。回退时在零活动窗口按原 Compose 文件顺序恢复 API，核对旧镜像 ID 和就绪状态。

前一发布：**2026-12-07（全站无障碍浮层下拉器 `<Select>`、宣石/暖羊皮/黑曜克制界面与双轨排版纪律重构）**。入口：<https://search.lxinyer.com/>。

- **上线内容（`131ffff`，针对用户暖色实站截图暴露的三大体验硬伤）**：
  1. **清零全站 36 处原生 `<select>`，统一升级为 Portal 浮层下拉器 `<Select>`（[`Select.tsx`](../frontend/src/components/Select.tsx)）**：彻底淘汰 Windows 浏览器原生直角灰白 `<option>` 系统弹窗；支持自动上下翻转防溢出、键盘方向键/回车/Esc 与内嵌原生隐藏代理兼容；在「角色与模型」矩阵将原拥挤的「原生下拉框 + 指标选型双控件」合并为单一富能力指标浮层触发器（直接展示 Key 数量、上下文窗口、推理/采样标签与慢思考防呆提示），严格还原 V2 设计样片。
  2. **修复研究报告页右栏原位引文对勘域名 14 行逐字母竖裂（[`EvidencePanel.tsx`](../frontend/src/components/EvidencePanel.tsx) / [`run-stage.css`](../frontend/src/styles/views/run-stage.css)）**：将 `.evidence-drawer-head` 重构为纵向分层，顶栏仅放置 `[n]` + 单行省略域名链接（`opg.optica.org`）+ 关闭钮，来源标题与「定位正文引用」独立成行，引用跳转框升级为 `280px` 宽浮层 `<Select>`。
  3. **三色温表面净化、克制边框与双轨三档字重纪律（[`tokens.css`](../frontend/src/styles/tokens.css) / [`primitives.css`](../frontend/src/styles/primitives.css)）**：恢复温润羊皮纸暖色（`#efe9da` 案头 + `#fcfaf4` 纸面，消除暗沉黄褐感）；拆分表单强边 `--border-strong`（≥3:1）与常规卡片/控件轻边 `--border`/`--control-border`，清退首页创作舱顶缘深蓝切条与角色矩阵满屏重框；立即异步挂载自托管思源宋体（`Noto Serif SC` 400/600）与 `Source Serif 4 Variable` 专用于专著报告、问答答卷与双栏译文正文，界面控件统一使用无衬线字体并收敛全部零散字重为 `400 / 500 / 600` 三档（消除 Windows `Microsoft YaHei` 小字号粗体发糊）。
- **快照、部署与回滚**：源快照 `7c8e327f8458d1067a865dfba085378c22dc66ecc85e412553e3f93535369fd1`（上传包 `source.tar.gz` 13,804,059 bytes，SHA-256 `d953d7ddbcb1bf5e56b0f26fed1e26c8cfe2653a6886787151a3b1db4dbf1a1c`），断网构建镜像 `deep-research-agent:snapshot-7c8e327f8458`（Image ID `sha256:e4d37bb5e3051df630569a19203738fdd2182b9f1f04b239120bc7aac772683b`），经断网隔离容器冒烟（`CANDIDATE_SMOKE_OK`）后在发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-v6-ui-polish-20261207-7c8e327f8458` 激活（切换前后 `active=0`，DB 维持 `0046`，`database-before.sql.gz` 约 363 MiB SHA-256 `e06265e5d193ee64ecd053ce802b0a131a507ce2976abb45188b19a157c876a2`，保留 `deep-research-agent:rollback-7c8e327f8458`）。
- **门禁与线上实站展开态核验**：`eslint` / `tsc --noEmit` / `api:check` 0 错误；Vitest 全量 **105 文件 / 880 passed**；Playwright 多视口与三色温受控套 **34/34 passed**；包体预算通过（`initialGzipBytes = 126,084 B`、`cssGzipBytes = 68,874 B`）。线上 `deep-research-agent-api-1` `healthy`（`restarts=0`），公网 7 个核心入口产物 SHA-256 100% 匹配，并在真实浏览器实拍核验首页资料库下拉展开态、角色矩阵富能力浮层展开态（暖/亮/暗）、任务记录状态下拉展开态及报告右栏 `[1] opg.optica.org` 引文对勘栏展开态全部达标，页面运行错误 `0`。

前一发布：**2026-12-06（Claude 审查 116 项问题全量修复 + 实站四级立体海拔、屏幕无衬线高可读排版与实体键帽重塑）**。入口：<https://search.lxinyer.com/>。

- **上线内容**：
  1. **七路审查 116 项问题全量修复（`a164477`，`A1`–`D2` 共 44 批）**：恢复无契约自动修订与单步隔离终态、ModelKeyPool 并发分摊/租约/单 Key 停用与非重放安全边界、页译数值保真硬门与 3 并发局部补批调度、`SUPPORT_POLICY_VERSION = 9` 对 `v8` 历史已完成核验记录的兼容放行（`frozenset({8, 9})`）、同源写作—核验—修订契约与 `F1..Fn` 短代号、旋转页与单栏/跨栏版面解析、精读「翻译全文」批处理与一键带上传 PDF 转深度精读、8 页古典骈句题句以及 961–1320px 顶栏响应式防重叠。
  2. **线上实站巡检后的全局立体层级、无衬线高可读排版与实体键帽重塑（`bd17783`）**：针对首轮切换（`snapshot-e65d4aaee88b`）后实站浏览器复检暴露的暗色平铺无焦点、Windows 小字号 `STSong` 衬线发虚、幽灵按钮无边界及真实长数据布局溢出，实施 5 路正交重构——建立 Z0 桌面 → Z1 凹槽 → Z2 焦点工作面 → Z3 浮层四级明度与阴影海拔（暗色 `#0b0f17 → #101622 → #161f30 → #202b40` + 顶部内高光；亮色 `#f0eee8 → #ffffff`；暖色 `#e7dfcc → #fbf8f0`）；全站报告/问答正文改用清晰屏幕无衬线字体并上调字阶（`12–29px`、`--content-max: 1600px`、`--manuscript-measure: 50rem`）；清退四角装饰刻线、双层分割线、4 层嵌套线框及 `<select>` 误触 `:read-only` 虚线框与双箭头；工具栏与表格行操作统一升级为带明暗键帽边界的实体按钮与凹槽分段器；根治 `/qa` 粘性 `Q·01` 顶部漏字、`/history` 8 列表头错位、`/runs/:id` 多列宽表挤碎与 `[n]` 引文断行、`/agents` 6 列右侧截断及 `/library` 空白分组选择框。
- **快照与镜像**：最终运行源快照 `4a7d8567c9b870e36cf6c3c5328ab856d462c7d00add4b67761ac389fe59bfb6`（上传包 `source.tar.gz` 13,795,875 bytes，SHA-256 `0ce3377a7c7a920521baab4cfc83980a87c8b5c04e5f1c182f69fd54bd071d8b`），在 Aliyun 断网限额（`--memory=128m --cpu-quota=50000 --network=none`）下构建为 `deep-research-agent:snapshot-4a7d8567c9b8`，Image ID `sha256:474432d002d61ca6bbc7770eb42d3087f92543783cffd8728f29c73e311a63f2`；激活前经断网隔离容器冒烟校验通过。
- **部署、备份与回滚**：发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-ui-elevation-20261206-4a7d8567c9b8`（同日首轮 `D4` 中间快照为 `snapshot-e65d4aaee88b`）。切换前及备份后均确认 `active_runs=0`、`active_qa=0`；仅替换 `api` 容器，数据库保持 Alembic `0046` 且 97 条历史研究与 17 条问答未受影响。切换前已生成并经 `gzip -t` 校验 `database-before.sql.gz`（约 363 MiB，SHA-256 `d1b3fe83706fb54d9e25115b210e7dcea5fec6e432daff32db1aeea767c546b0`），保留回滚镜像 `deep-research-agent:rollback-4a7d8567c9b8` 与同目录 `rollback.yml`（回退仅切回 API 镜像，不覆盖数据库）。
- **门禁验收与实站复核**：
  - **后端（`D1`）**：非 PG 全量首轮 `4,948 passed / 1 failed / 2 skipped / 84 deselected`（`1919.57s`；唯一失败 `tests/test_workbench_tables.py:238` 为未同步 `BE-PROMPT-07` `F1/F2` 短代号的旧断言，同步测试后 `41 passed`，`deep_research/*.py` 零改动）；`mypy deep_research` 299 文件 0 问题；`ruff check deep_research tests` 0 错误；`probe_page_blocks_compat.py` 11/11 `SAME`。
  - **前端（`D1` + `bd17783`）**：`tsc --noEmit`、`npm run lint`、`npm run api:check` 0 错误；`fevis_tokens` 163 令牌 `unused: 0`；`fevis_contrast` 三档主题 100% 达标；Vitest 全量 **104 文件 / 878 passed**；Playwright 受控浏览器套 `D1` **45/45 passed**、`bd17783` 布局与暖色复测 **28/28 passed**；包体门禁通过（`initialGzipBytes = 126,068 B`、`initialCssGzipBytes = 15,172 B`、`cssGzipBytes = 69,064 B = 67.44 KiB ≤ 68 KiB` 门禁上限，低于审查前基线 `69,762 B`）。
  - **线上实站核验与主机快照**：`deep-research-agent-api-1` 状态 `healthy`、重启 `0` 次，`smoke_container.py` 通过；内外 `/readyz` 均为 `200`，匿名受保护路由均为 `401`；公网 `/` 及 `index-97UI73GO.js`、`index-ayaEBhAN.css` 等 9 个活跃静态资源 **9/9 逐字节 SHA-256 与本地 `frontend/dist` 完全一致**；使用真实 Chromium（`1440×900 @ 2× DPR` 与 `1280×800`）在线逐页复核 `/`、`/qa`、`/history`、`/runs/:id`、`/runs/:id/read`、`/library`、`/agents`、`/settings` 暗色与亮色实站画面通过，页面运行错误 `0`。主机根盘已用 `49%`（可用 `20 GiB`），可用内存约 `584 MiB`。本次发布未在线触发付费模型任务，真实模型生成与翻译效果由用户按需验收。

前一发布：**2026-12-04（欢迎页纯 GPU 建筑掀幕过渡 + 交互星盘 + 工作台去鼠标光晕与控件微交互升级）**。入口：<https://search.lxinyer.com/>。

- **上线内容**：
  1. **欢迎页纯 GPU 建筑掀幕与多维交互**：彻底删除主线程软件重绘的 `mask-image: radial-gradient(@property --hole)` 挖洞过渡，改为纯 GPU `transform: translate3d(0, -104%, 0)` 上掀（`580ms`）+ 底层工作台同步景深落位（`560ms` 内完成归位）；解除星盘 40fps 人为帧率截断，支持原生 60/120fps 直接拖拽旋转、三栏方法论实时切换星盘构型与滚轮/回车手势自然进入。
  2. **工作台彻底移除鼠标光晕 + 控件微交互**：删除 `pageBackdrop.ts` 与全站 `.backdrop-lamp` / `--z0-lamp`；移除非悬浮层冗余 `backdrop-filter`，新增场景栏 GPU 滑动胶囊指示器（`.task-grid-indicator`）与实纸创作舱顶部精密焦距游标展开线。
- **快照与镜像**：源快照 `2365f5c7f7c2162860d2f0ce75c0f926b445edd2140c95286162a2e9f8c878b4`（上传包 `source.tar.gz` 13,545,376 bytes），基于既有基础镜像 `deep-research-agent:git-15496366e448`（`2bcfdfbcd64b`）在 Aliyun 断网限额（`--memory=128m --cpu-quota=50000 --network=none`）下构建为 `deep-research-agent:snapshot-2365f5c7f7c2`，Image ID `sha256:46805d1c18c1ed934d51cccda9dfe6cdb6886116c39b389b4cc9a431123b99b7`。离线候选容器冒烟验证通过（`CANDIDATE_SMOKE_OK 32de99505f35 active_css=13 active_js=56`：活跃构建产物确认含 `intro-curtain-lift` 与 `task-grid-indicator`、零 `backdrop-lamp`，`index.html` SHA-256 匹配且 OpenAPI 含翻译路由）。
- **部署、备份与回滚**：发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-welcome-polish-20261204-2365f5c7f7c2`。切换前及备份后均确认 `active_runs=0`、`active_qa=0`；仅重建 `api` 容器，数据库维持 `0046` 且 97 条历史研究与 17 条问答未受影响。切换时已生成并校验 `database-before.sql.gz`（约 363 MiB，`gzip -t` 通过，SHA-256 `c57ab486ec3b7a6e1508f6a2a0ce20ed2177ba45599be804eb6b346c8424f6ea`）与 `rollback-2365f5c7f7c2`；随后按用户明确要求「只保留最新版本、无需保留历史备份以减轻服务器负担」，在保持现役 6 个 Compose 引用文件与活跃数据卷完整的前提下，清理了服务器侧历史备份/解包文件、旧 `deep-research-agent` 回滚/快照标签、闲置 `node:22-alpine` 镜像及全部 Docker Build Cache，释放约 4.5+ GiB（根盘使用率由 57% 降至 46%，剩 21 GiB；`/www/wwwroot/deep-research-agent-deploy` 由 3.5 GB 降至 320 KB；线上零重启且 `/readyz` 与首页均 200）。
- **发布后核验与服务器占用快照**：`deep-research-agent-api-1` 状态 `healthy`、重启次数 `0`、启动日志无异常；内外 `/readyz` 均为 `200 {"status":"ready"}`；匿名 `/api/config`、`/api/reader/lookup` 及两条 `/translation` 路由均为 `401`；公网 `/` 及 11 个核心 JS/CSS 构建产物 **12/12 逐字节 SHA-256 与本地 `frontend/dist` 完全一致**。同步探测主机资源（2 vCPU / 1.8 GiB RAM / 40 GiB 根盘）：CPU 空闲 `97.0%`、内存可用 `621 MiB`（Swap 已用 `294 MiB / 2.0 GiB`）、根盘使用率 `57%`（剩余 `17 GiB`，Inode `14%`）；其中 `deep-research-agent-api-1` 占用 `129 MiB` / `0.57% CPU`、`deep-research-agent-db-1` 占用 `164 MiB` / `2.07% CPU`。本地证据保存在 `artifacts/releases/20261204-welcome-curtain-polish/`（`snapshot/`、`postflight.log`、`public-smoke.json`）。

前一发布：**2026-12-04（六批次全栈审查升级 + Atelier Monolith 欢迎扉页 + 方案 B 视觉保真双栏整页对照翻译阅读器）**。入口：<https://search.lxinyer.com/>。

- **上线内容**：
  1. **六批次全栈安全、并发、边界与交互修复升级**：收紧管理员只读与跨租户边界、按主体隔离幂等键与非 HTTPS 局域网 SHA-256 兜底；重构多 Key 池按需惰性构造与错误分流（401/403 不误触限流冷却）、SSE 游标分离与恢复、表单与弹窗焦点栈、多 Key 池密码输入框及全站核心工作流交互修复。
  2. **Atelier Monolith 欢迎扉页重做**：建筑级 CSS Grid 构图、真三维球面天球对勘星盘与高对比主快门。
  3. **方案 B 视觉保真双栏整页对照翻译阅读器**：后端新增空间版面提取（`page_layout_blocks()`，公式/图表/三线表/图注/参考文献归一化坐标）及按页翻译路由（`POST /api/runs/{run_id}/reader/{document_id}/translation` 与 `POST /api/reader/uploads/{document_id}/translation`，源哈希绑定、128 页主体隔离 LRU 缓存、在途去重、15 次/分独立限流与 429 `Retry-After` 透传）；前端复用 PDF.js `PDFDocumentProxy` 在浏览器内按 2× HiDPI 矢量裁图嵌入公式/图表/表格并实现左右坐标框双向悬停/点击联动高亮，精读页与独立上传阅读器同步升级。
- **快照与镜像**：源快照 `a1e1fe15641807c38685bba65035c5fba89d75122e427489b07cb4c102c84313`（上传包 `source.tar.gz` 13,539,316 bytes），基于线上既有基础镜像 `deep-research-agent:git-15496366e448`（`2bcfdfbcd64b`）在 Aliyun 断网限额（`--memory=128m --cpu-quota=50000 --network=none`）下构建为 `deep-research-agent:snapshot-a1e1fe156418`，Image ID `sha256:b1f0b921f3d228a708331a4bd047d985fbe74a3937dcd77b74122c2b4412f8ff`。离线候选容器冒烟验证通过（`CANDIDATE_SMOKE_OK`：OpenAPI 三条阅读器翻译/查词路由、Alembic 0046、PyMuPDF 空间版面提取及 `index.html` SHA-256 均匹配）。
- **部署、备份与回滚**：发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-bilingual-reader-20261204-a1e1fe156418`。切换前及备份后均确认 `active_runs=0`、`active_qa=0`；仅重建 `api` 容器，数据库维持 `0046` 且 97 条历史任务未受影响。数据库备份 `database-before.sql.gz` 为 379,607,299 bytes，`gzip -t` 校验通过，SHA-256 `343f22e36b70e1ad5ba7e2c3f458a00e788aa4f7a0fadb4163d4795f29f320ec`。旧镜像（`sha256:dc80248b5ddddb3333dec918feda52f7da39febccfb2c45b401bc9c1d3abf200`）已保留为 `deep-research-agent:rollback-a1e1fe156418`，同目录已写入 `rollback.yml`（回退仅切回 API 镜像，不覆盖数据库）。
- **发布后核验**：`deep-research-agent-api-1` 状态 `healthy`、重启次数 `0`、启动日志无 traceback；容器内与公网 `GET /readyz` 均为 `200 {"status":"ready"}`；匿名访问 `/api/config`、`/api/reader/lookup`、`/api/runs/.../translation` 与 `/api/reader/uploads/.../translation` 均为 `401`。公网 `/` 及 8 个核心构建资源（`index-*.js/css`、`react-vendor`、`WelcomePage-*.js/css`、`ReaderPage-*.js`、`UploadedPdfReader-*.js`、`PdfViewer-*.js`）全部 `200` 且与本地 `frontend/dist` 逐字节 SHA-256 一致。未在线触发付费模型调用，线上真实模型翻译效果待用户按已配置渠道验收。本地证据保存在 `artifacts/releases/20261204-bilingual-reader-upgrade/`（`snapshot/`、`postflight.log`、`public-smoke.json`）。

前一发布：**2026-12-01（翻译专用模型与多 Key 渠道）**。项目仍为 <https://search.lxinyer.com/>。

- **上线内容**：模型档案支持有序的多 API Key 凭据池；专用 `reader_translation` 角色优先用于 PDF 页翻译和划词上下文解释，未绑定时兼容回退 `paper_reader`。本地词表未命中时，用户明确点击「用翻译模型解释本句」才调用后端 API。Key 遇 401/403/402/429 时，在没有生成内容前切换；402 冷却 24 小时、429 按 Retry-After 冷却；生成已开始后不跨 Key 重放。Alembic 0046 增加 `model_profile.additional_api_keys`，应用启动完成升级。
- **快照与镜像**：源快照 `48241bdabf2cfcb1c7f49a752a96184c738ef3ce7183e6869c8ff3266e933daf`，基线 HEAD `10242e4d7b61299ee34a3001dbea3b1531a2512f` 加本轮工作区差异；镜像 `deep-research-agent:snapshot-48241bdabf2c`，image ID `sha256:dc80248b5ddddb3333dec918feda52f7da39febccfb2c45b401bc9c1d3abf200`。候选使用既有运行镜像 `deep-research-agent:git-15496366e448`，以 128 MiB、0.5 CPU 配额和断网方式构建；镜像内确认含 0046 与 `alembic.ini`。
- **部署与备份**：发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-translation-20261201-48241bdabf2c`。切换前 active research/QA 为 0；只替换 API 容器，DB revision `0045→0046`，生产已有配置/任务/报告内容未由本轮模型调用修改。服务器内备份均 gzip 校验通过：`database-before.sql.gz` 379,606,606 bytes，SHA-256 `503c30edb6dd5502ed9c166fd7dcbcf7fe20ff74cefa35bed221573bf95d8008`；`appdata-before.tar.gz` 4,462 bytes，SHA-256 `31e682c78320080a273eca420b37b71c0be14f503a186c96da3916448893ace5`；`artifacts-before.tar.gz` 150,845,306 bytes，SHA-256 `20db8c7ded29fbe07c12cc6f34b0a26751259841adb0976382f2d3f4989f994d`。旧 API 镜像以 `rollback-48241bdabf2c` 保留；回退沿该目录 rollback 流程，只切回镜像，不恢复数据库。
- **首轮失败与处理**：首次 activation 在读取生产容器 Compose 配置时，由发布工具的路径白名单拒绝项目根 `/www/wwwroot/deep-research-agent/docker-compose.yml`，退出 13；失败发生在打回滚标签、数据库备份与容器替换之前，生产未变化。只对该精确路径放行后，使用新的快照 ID 重建、重传并成功发布。第一次 staging 和卷备份未清理，留作本地/服务器发布审计材料。
- **发布后验证**：DB Alembic `0046`；API healthy、restart count 0；内外 `/readyz` 为 200；匿名 `/api/config`、`/api/roles` 和 `POST /api/reader/lookup` 均为 401。生产 `index.html` 与本地构建完全一致；入口 JS、React vendor、CSS、角色广场、设置、阅读器和 `reader-words.json` 共 7 个资源 SHA-256 一致。未在线提交模型调用、研究或问答任务；真实翻译质量尚未在线验证。
- **验收**：后端非 PG 全量 4,795 passed、2 skipped、84 deselected；相关后端 112 passed；前端 94 文件 767 passed；受控阅读器 9 passed；mypy 299 源文件 0 问题。用户给出的模型服务密钥未写入快照或服务端配置；部署后在模型档案 UI 创建翻译档案（Base URL `https://api.infercom.ai/v1`，推荐模型 `MiniMax-M3.1-Flash`，每行粘贴一个 Key），再到角色广场为「论文翻译」绑定该档案即可体验。

前一发布：**2026-12-01 10:58（北京时间），运行提交 `15496366e448e1dfdb337eb3f8e22538ccf655d2`**。入口：<https://search.lxinyer.com/>。

- **上线内容**：论文上传后可选择精读或直接原译对照，支持本地划词；精读、评审的独立正文与要求、资料库检索和错误态、开放 PDF 的阅读范围、只读交付清单、问答会话隔离和模式标签均已发布。历史报告未重新生成。
- **构建与发布门**：阿里云 Git 工作副本快进。本地在独立提交工作树中构建的 498 个前端文件与验收产物逐字节相同，仅向本次发布目录上传静态包与清单，没有在生产机编译 Node。候选中 811 个运行文件逐个校验，部署镜像 `deep-research-agent:git-15496366e448`（`sha256:2bcfdfbcd64b2b1b7acd86ab49af235ef5d4184e04808915d1f057d3a0cc1acb`）与功能提交 `e8aa948` 的候选有相同的文件系统层。
- **验收口径**：非 PostgreSQL 集合 4,716 项，4,714 通过、2 跳过，合并覆盖率 91%；隔离 PostgreSQL 16.16 的 84 项和额外的问答模式查询检查通过。前端单测 673 项、受控 Chromium 77 项、真实 API/SQLite 浏览器冒烟 3 项通过。保留首次失败：旧夹具混用了读取与生成、组合输入与独立正文，历史哈希断言跟随当前 DTO，另有尺寸断言测到过渡首帧。最后一处角色卡测试修正属于 `5ea7373`，仅改一个测试文件；受影响分组 1,179 个原节点全部重验，其他三个分组的源码和结果复用，不将事后通过写成首轮成绩。
- **切换与验证**：备份前后和切换前活动研究、问答、渲染均为零，只替换 API。数据库容器及 Alembic `0045` 未变，端口、资源、挂载和运行配置指纹一致（刻意更新版本号）。97 条研究状态和用量、90 份报告正文与引文、17 条问答状态、133 条渲染登记状态的聚合指纹未变。新容器健康、复核时重启 0 次、启动日志无 traceback；内外 `/readyz` 200，匿名 `/api/config` 401，13 个公网资源逐字节匹配。未在生产提交模型任务。
- **备份与回滚**：发布目录 `/www/wwwroot/deep-research-agent-deploy/git-workbench-20261201-15496366e448`。`backup-before/` 内含服务器侧数据库导出（379,606,585 字节）、产物卷与应用数据卷归档，均通过 gzip 和 SHA-256 核对；未对外复制配置密钥。这是同机升级备份，不宣称已演练异地灾备。旧运行提交 `6aaa9ba` 保留为 `deep-research-agent:rollback-git-15496366e448`，回退使用同目录 `rollback.yml`，先核对无活动任务，仅换 API 镜像，不恢复或替换数据库。

本地证据：`artifacts/releases/20261201-workbench/` 中的 `final-gate.json`、`backup.log`、`activate-recorded.log`、`postflight.log` 与 `public-smoke.json`。

## 2026-11-30 论文精读双栏版本

运行提交：`6aaa9bad72159cd0674b6c248ff9d960484dcb99`。

- 本地推送 GitHub 后，阿里云工作副本通过 `git pull --ff-only` 更新。发布的是该提交完整项目，不是只移植阅读器。服务器从同一提交编译前端，在已核对依赖锁的生产运行层上构建 `deep-research-agent:git-6aaa9bad7215`。候选镜像内 852 个文件与构建输入逐项匹配，OpenAPI 包含按页翻译和问答阅读上下文。
- 历史 Compose 文件列表中有路径已不存在；首次启动检查在接触现役容器前停止。改用 Git 仓库内的 `docker-compose.yml`、现存 `dr-release-resources.yml` 和本版镜像覆盖文件。切换前验证环境、端口、卷和资源限制一致（仅应用版本标识主动更新），切换后重新核对实际配置指纹。
- 数据库备份前后研究、问答及渲染的活动数均为 0。`database-before.sql.gz` 为 378,676,346 字节，通过 `gzip -t`；只替换 API，不替换数据库、产物或配置卷。数据库容器身份未变，Alembic 仍为 `0045`。原镜像保留为 `deep-research-agent:rollback-git-6aaa9bad7215`，发布目录为 `/www/wwwroot/deep-research-agent-deploy/git-reader-20261130-6aaa9bad7215`，内有 `image.yml` 和 `rollback.yml`。
- 新 API 健康，内外 `/readyz` 均为 200，匿名 `/api/config` 返回 401。公网首页、入口 JS、精读分包、PDF worker 和 CMap 的字节与本地验收构建相同。未在线提交付费模型任务；此处验证部署，不声称验收真实模型翻译或科研回答质量。

## 2026-11-22 交付门版本

源码快照：`caaa9802624649cc788035de50fc891400f6df275c6258c18876a12c89e6a3c4`。

- 用户在当次会话明确同意先行部署。内容是 2026-11-16 之后本地累积的四批改动，见 [主计划](IMPROVEMENT_PLAN.md)：任务场景分层与领域档案（删除自定义工作流编排入口）、交付前修复与撤回、核验未通过段落按原因分流、线上审计后的交付门升级。相对已部署的 `52c7b5f040ac`，后端运行文件改动 80 个、新增 1 个（`deep_research/domain_profile.py`）、删除 0 个；前端重新构建。依赖锁文件、第三方导入与迁移未变。交付格式版本由 72 升为 73：旧任务下次打开交付文件时按新规则重新生成，原报告正文与核验记录不改。
- 镜像 `deep-research-agent:snapshot-caaa98026246`，ID `sha256:c096be043840201fc0c8008baa4c1e8fc2b296e5ccf8138efac58461e66d4ddf`；目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-delivery-gates-20261122-caaa98026246`。上传归档及全部源码哈希通过；候选镜像在断网、限内存的隔离容器内核对 784 个运行文件逐项匹配，Python 3.11.17 下语法与关键模块导入通过。仅替换 api，数据库仍为 0045；容器 healthy、公网 `/readyz` 200，首页字节与本地构建一致，匿名访问接口返回 401。镜像沿用增量构建，旧前端构建里 77 个不再被引用的静态文件仍留在镜像层中，不影响运行。
- 发布前验证：后端全量非 PostgreSQL 回归 4,520 通过、2 跳过、84 PostgreSQL 用例未执行，耗时 1,660 秒；随后只把交付格式版本改为 73，重跑交付相关 18 个测试文件 271 通过、16 跳过，未重复全量。全仓 Ruff 与核心 292 文件 mypy 通过。前端契约检查、ESLint、构建与包体检查通过；单元测试首次 619/620（`RunPage.deliveryRetry` 一项在全量并行时超过等待上限，单独运行与整套重跑均通过），重跑 84 个文件 620 项全部通过。受控浏览器测试未运行。
- 切换前及数据库快照后，研究和问答活动数均为 0。保留原 Compose 文件列表（8 个）、原镜像和回滚标签 `deep-research-agent:rollback-caaa98026246`；原镜像 ID 为 `sha256:105e6421174e6c070ed2a9e640eda1db210899054e87a1d6c24e0e2accc57c72`。`database-before.sql.gz` 为 327,922,753 字节，`gzip -t` 通过，SHA-256 为 `ea7a6867dc93383a69e997f90606c9c899a90736d7925855c3844725d44bdf79`；这是数据库快照，未替换或恢复数据库、产物卷及配置卷。
- 发布后全部 95 个任务的状态、累计 token 与报告正文哈希与切换前逐项相同；没有为部署重写报告，也没有触发新的研究或问答模型请求。**尚未在新版本上运行任何真实模型任务**，待复核比例、修订轮数与耗时的变化都没有验证，不能据此次上线称交付问题已经解决（主计划 F29）。
- 服务器现状：内存 1.87 GB、可用约 525 MB；根分区可用 7.5 GB（已用约 80%），发布目录下累积的数据库导出与历史镜像占用较多，清理需用户确认后进行。

验证记录：`artifacts/releases/20261122-delivery-gates/`（发布清单、范围差异、候选核对、切换日志、切换前后连续性、公网核对、回滚脚本）与 `artifacts/delivery-gates/`。

## 2026-11-16 公式核验数据流版本

源码快照：`52c7b5f040ac451875f62ffd815c46e2d1b8c83a0c7cebdf245a6b500a56d5a1`。

- 相对已部署的 `cbedc4518365`，仅改变 4 个运行文件：公式核验共享同一不可变原文的重叠窗口；记录实际请求输入及生成参数指纹；核验缓存复用绑定成功产出结果的实际请求、操作和重试编号，另记调用者输入。引用范围、参考公式和证据准入规则保持原约束。完整源码快照保留此前已部署的未提交改动；前端、依赖、迁移和交付格式版本未改变。
- 镜像 `deep-research-agent:snapshot-52c7b5f040ac`，ID `sha256:105e6421174e6c070ed2a9e640eda1db210899054e87a1d6c24e0e2accc57c72`；目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-system-dataflow-final-20261116-52c7b5f040ac`。上传归档及全部源码哈希通过，候选镜像 594 个运行文件逐项匹配。仅替换 API，数据库仍为 0045；容器 healthy、公网 `/readyz` 200，首页字节与本地构建一致。
- 发布前全量非 PostgreSQL 回归：4,328 通过、2 跳过、84 PostgreSQL 用例未执行，2 处旧调用次数断言失败，耗时 1,316.06 秒。两处旧断言未计入此前已上线的全文目标定向补发，相关运行模块相对线上哈希未变；保留原失败记录，更新调用次数并新增“仅补发问题项、保留成功项”的断言后，受影响场景及全文核验 62 项全部通过。全仓 Ruff 和核心 291 文件 mypy 通过；测试修改后未重复执行其余已通过的全量用例。首个候选 `19cd94f43e5d` 未激活，最终包因测试变更另行生成，运行文件保持相同。
- 切换前及数据库快照后，研究和问答活动数均为 0。保留原 Compose 文件列表、原镜像和回滚标签 `deep-research-agent:rollback-52c7b5f040ac`；原镜像 ID 为 `sha256:11e0f8ff13cc5acfcdc148b07b00b52514145aa41a10b215b5ed7e16ebe592f9`。`database-before.sql.gz` 为 327,602,900 字节，`gzip -t` 通过，SHA-256 为 `8d18e5707c304bcb21b6711f515b9b294aec92a7d319fed8fa897bd076f5e9c1`；这是数据库快照，未替换或恢复数据库、产物卷及配置卷。
- 发布后数据分析、精读修订、评审复核、综述修订和课题调研 5 个现有任务的状态、报告哈希、累计 token 与切换前完全相同。前三项保持 done，后两项保持 needs_review；没有为部署重写报告或触发新的研究/问答模型请求。公式独立组件对照的输入减少 52.4% 是发布前冻结评测结果，不能据此次上线称所有任务已完成交付或整任务效率已验证。

验证记录：`docs/validation/optimization-release-backend-20261116.xml`、`docs/validation/optimization-release-target-repair-final-20261116.xml` 及 `artifacts/releases/20261116-system-dataflow-provenance-final/` 中的发布清单、范围差异和切换前后连续性记录。

## 同日全文目标恢复与评审复核版本

源码快照：`cbedc4518365c5a7edee6c307e2b6c19e9db6509bb50e0d1b411cf22f38a16da`。

- 包含同行评审的引用句末句号恢复、并列陈述分项锚点和已有专门公式判断复用；旧机械拒绝解除后仍需新的语义判断。全文目标定位每批最多 16 项，遗漏或重复项定向补发一次，保留成功行；初始传输失败不扩散为逐项重试。表格指标错误报告具体行、列、要求指标、实际指标与发现编号，未放行错误指标。交付格式版本为 72。
- 镜像 `deep-research-agent:snapshot-cbedc4518365`，ID `sha256:11e0f8ff13cc5acfcdc148b07b00b52514145aa41a10b215b5ed7e16ebe592f9`；目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-peer-lit-20261116-cbedc4518365`。仅替换 api；切换检查和备份按原流程，数据库仍为 0045，容器 healthy、公网 `/readyz` 200。此前本地候选 `ff1a07f9571d` 未上传或激活，由此合并候选替代。
- 292 项相关回归、Ruff、mypy 通过。发布范围不改变用户原材料或冻结报告；同行评审子复核 `eafcd9d4` 已完成，4 次请求全部成功、90,285 token、178.32 秒，报告对象和全文与父任务完全相同。两条机械问题解除后完成当前语义判断，正文证据与评审一致性均 pass，五种格式全部下载哈希通过，无裸 TeX 或 PDF 版面建议；仅余无引用范围说明的格式提示，父任务原失败保留。
- 当前快照下数据分析 7 个文件和论文修订报告 4 个文件再次通过下载哈希与交付门检查，正文和累计 token 未改变。其 HTML 与前一快照逐字相同，可沿用此前桌面/窄屏阅读检查；DOCX/PDF/XLSX 的新生成字节按新登记独立核对。
- 综述 `1c98b061` 首次 2723.81 秒、1,755,781 token、112 次请求（111 成功、1 限流失败后重试）结束为 needs_review，仅 Markdown 交付，22 条正文待核与一个表格指标错误。全文目标遗漏导致核验未完成、未发生新的正文修订；这是失败结果，原报告、模型记录和文件保留。修复后继续复用原材料处理，不据此称其已完成。同行评审复核子任务 `eafcd9d4` 已启动；其余三类与研究派生仍待继续。

## 同日行内公式间距版本

源码快照：`a88d7fa2c6b5d2687fcfaac8c1914577a7e36207ac21a5d1f1438a42eac72d03`。

- 相对上一快照仅改变三个运行文件：PDF 排版为行内公式的下伸部分预留行距；版面重叠提示排除 0.1 pt 透明公式 ActualText 锚点的抽取框；交付格式版本升为 71。新增对应回归，未修改冻结报告内容。相关 PDF、公式、表格、标题与既有版面检查回归 83 项通过，Ruff、mypy 通过；原精读报告本地重渲染后无重叠提示。
- 镜像 `deep-research-agent:snapshot-a88d7fa2c6b5`，ID `sha256:0f1d66ed768f0e9754d79810be61ee36ef7faaf1edd5221e787d5ed89f71deab`；目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-inline-math-20261116-a88d7fa2c6b5`。仅替换 api，切换前后任务检查和数据库备份依原流程，数据库仍为 0045，容器 healthy、公网 `/readyz` 200。
- 精读修订子任务 `3cade1b7` 已完成，43 次成功请求、797,719 token、1024.48 秒，未重复操作编号；正文证据核验 pass。该子任务包含正文修订，原父任务报告原样保留，不能将子任务描述为仅样式调整。新快照下四种格式下载哈希通过，未修改子报告或增加其 token；可选概念图因依据核验不通过未纳入交付，学术格式提示及进一步查阅成本/真实采集资料的范围说明保留。
- 论文绑定追问 `d804df81` 已完成，15 次请求全部成功、148,522 token、1 个引用 URL 和 3 条证据；正确区分 baseline-1 的三项增益与其可加性，未补写交互机制。HTTP 重放返回相同消息 ID 和答案。其余五类及研究派生正在继续使用原验收输入核对，不据此声称项目验收全部结束。

## 同日精读格式与知识问答版本

源码快照：`b458d876c9ffbe1d5b92dfa6689da4f204c5495f517ad063b1a7a412441cf111`。

- 修复精读待核清单中引用公式的显示和截断边界，PDF 表头校验接受渲染器产生的不换行连字符；公式核验可从逐字引用的两个数学片段恢复完整等式，变量或下标变化仍拒绝。全文核查接受“现有素材”范围表述，并区分结果数值、结果关系解释、参数量、FLOPS、运行时间和内存。合并此前准备的普通知识问答提示改进，未启用累计请求额度。
- 镜像 `deep-research-agent:snapshot-b458d876c9ff`，ID `sha256:225e656fe9582d4e77b5ebb63ce55cfe5f6c82827361705696843764e197b1c0`；目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-paper-render-20261116-b458d876c9ff`。仅替换 api，数据库仍为 0045，旧镜像、Compose 路径和数据库导出保留，容器 healthy、公网 `/readyz` 200。
- 本地渲染回归 58 项、公式及格式回归 60 项、全文与交付分级等回归 129 项通过；范围重叠，不相加。Ruff、mypy 通过。
- 精读原任务 `df6e30ed` 重新获取交付后四种格式均 pass、下载哈希一致，状态恢复 done；原报告与 1,301,152 token 不变。内容门仍保留三条待核问题，不能把格式通过当作内容全部核验通过。原任务完整模型记录 63 次：62 succeeded、1 RateLimitError，后者有一次同操作重试；格式恢复新增调用 0。
- 新版知识问答 `9e68909e` 核心概念核对通过：1 次成功调用、3,076 token、27.873 秒；未复现原直接回答的无条件 ATE 分解错误。严格核验问答沿用此前已完成的 8 次调用样本；普通回答未作外部来源核验，不据此声称全部学术问答科学正确。精读复用材料的修订子任务 `3cade1b7` 已启动，其余任务类型仍需继续真测。

## 同日数据分析完成版本

源码快照：`ac6266c434bc852f035c07d36aa8c5a6d93931b6ebf22feaf2fa47984bafd292`。

- 接续当日 `77085a0be932`：先发布 `cd86e6c6ce52` 修正统计绑定与公式渲染，再发布 `ac6266c434bc` 修正新交付版本的终态同步。镜像 ID `sha256:240a666704e91ac4bed65ae97b250eb7b82e4656616b07cf2bf60e33f4383ff9`，数据库仍为 0045，仅替换 api。
- 发布目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-completion-20261116-ac6266c434bc`；同前保留数据库导出、旧镜像与原 Compose 文件列表。该版本包含 S90 的额度移除和此前未提交改动，运行代码身份以快照为准。
- 验证：统计、模型判断复用、各类分析、交付与数学格式相关回归 436 项通过；终态同步、并发竞争、取消与既有报告相关 89 项通过；Ruff、mypy 通过。公网 `/readyz` 200。
- 真实交付：同一冻结数据分析任务 `24c2d1d4-be6c-4421-be5b-6b43e6cbdc1f` 从待复核恢复为完成，全部验收门 pass，7 个已注册文件下载哈希一致。重新验收与格式恢复未修改报告正文或统计台账，累计用量仍 98,820 token，完整持久化模型请求仍 10 次全部 succeeded。首轮原始失败记录及原交付版本保留；这项结果不代表其余六类和学术问答已经通过。

## 同日首次发布：移除额度与恢复优化

源码快照：`77085a0be932cb9156ba33fe70061fb766800a4f59574e16e7f78d4511c3d024`。

- 内容：本地待上线的模型软限流、抽取批次恢复、产生输出后中断的停止重放、结构化公式转义修复、定向修订逐段采用及前端任务页改动；并移除研究和问答的累计请求额度入口，见 [主计划](IMPROVEMENT_PLAN.md) S80–S90。
- 发布身份：从本地 `0b5034b` 工作区打包明确文件清单，包含继承的未提交改动；服务器 Git 工作树仍为 `12ec4d2`。运行身份以源码快照和镜像为准，不把 Git HEAD 当成这次发布的代码版本。镜像 `deep-research-agent:snapshot-77085a0be932`，ID `sha256:c2a679933ee8870b828887231b52e1eaaef0a85c14bdc2349ea7886dcca2b17f`。
- 发布方式：前端在本地构建，以原运行镜像 `deep-research-agent:release-12ec4d2a634f` 生成增量镜像；依赖锁文件和迁移与原版本一致。候选镜像的 594 个运行文件逐项匹配发布清单，公网首页字节与本地构建一致。仅替换 api 容器，切换前与备份后均确认没有活动研究或问答。数据库仍为 **0045**。
- 备份与回滚：目录 `/www/wwwroot/deep-research-agent-deploy/no-task-quota-20261116-77085a0be932`；`database-before.sql.gz` 为 262,576,266 字节，`gzip -t` 通过；旧镜像保留为 `deep-research-agent:rollback-77085a0be932`，原 Compose 路径与镜像 ID 保存在该目录。
- 发布前验证：全量离线回归 4,246 通过、2 跳过、2 处时序测试失败；两处测试在 Windows 下分别因固定 50 ms 等待与文档库启动时间假设失败，改为确定性的名额会合与立即进入忙循环的真实子进程后，两个相关模块 19 项全部通过。请求额度与恢复相关最终回归 100 项、历史草稿与质量设置相关回归 50 项通过；这些范围重叠，不相加。Ruff、mypy、前端 560 项、TypeScript、ESLint、构建与受控浏览器 56 项通过。PostgreSQL 专项测试未在本地运行。
- 发布后验证：容器 healthy，公网 `/readyz` 200；质量 schema 的 17 项中已无两项总请求额度。真实模型七类场景及学术问答正在逐项复测，当前不能据此声称全部实际交付已验收完成。首项数据分析 `24c2d1d4-be6c-4421-be5b-6b43e6cbdc1f` 使用旧验收输入，结果保存在本地 `artifacts/acceptance/20261116-no-task-quota/`。

## 历史记录：2026-11-08

发布：**`8425e3130fe4b842f79bb5c238b40ffba9a4816f`**（幻灯片版式问题改为标注后交付；PDF 表格按整体宽度计算带连字符的名称，见 [主计划](IMPROVEMENT_PLAN.md) S75–S78，含 `e91c8cb`）。

- 发布方式：同前，仅替换 api 容器；切换前无进行中的任务。镜像 `sha256:836561c0c2454b3a66f4176116f6226fb13ce56d2d39adca6d1ad5ecfd96e948`。数据库仍为 **0045**，无迁移。
- 验证：容器 healthy，`/readyz` 200。发布前本地全量回归 4174 通过、2 跳过，ruff、mypy 通过。

2026-11-07 至 11-08 期间的逐次发布（每次均为同样流程：备份数据库、打回滚标签、仅替换 api 容器、发布前全量回归通过）：

| 提交 | 日期 | 内容 |
|---|---|---|
| `6eae650` | 11-08 | 正文与附录中名称上标（`MixS^2`）、`\cite{…}` 规整；PDF 末段比对忽略省略号与引号 |
| `14476d2` | 11-08 | 渲染子进程被杀时任务停在待复核并保留正文（不再记为出错、用量记 0）；名称连字符不再被读作负号；镜像设 `MALLOC_ARENA_MAX=2`（api 常驻内存约 520 MB → 运行中约 290 MB） |
| `18cf79e` | 11-07 | 无法渲染的表格规格从交付稿中移除并注明，不再拦截整份交付；公式核验窗口受预算约束；可选概念图低思考强度 |
| `a7ae62d` | 11-07 | 公式核验整篇原文上限 6 万字降到 2.4 万字；图示局部修订低思考强度 |
| `83a902a` | 11-07 | 来源附录中紧贴数字的公式标记规整 |
| `66f840e` | 11-07 | 写稿出口规整 `1$\times$1` 类紧贴数字公式；PDF 超宽表格压缩列宽不再报错 |

2026-11-05 先发布 **`fd49aa9f9e0e428265918ba06c979b267827561d`**（调度空转、截断降档、交付门限分级与写作提示词 v2，见 [主计划](IMPROVEMENT_PLAN.md) S70–S74，含 `b58e338`、`52bb123`、`5044ee4`、`99c0e3a`）。

- 发布方式：同前，仅替换 api 容器（前端随镜像构建，运行页新增待核清单）；切换前无进行中的任务（已完成 16、出错 4、待复核 47、已取消 3）。
- 镜像：`sha256:5c641cfcb062eeeb8f05e97db656e1160ffcf2110801dba8fd7a4741b096a987`；回滚标签 `deep-research-agent:rollback-bb5015d35550-20261105t002618z`。
- 备份：`20261105T002618Z-tiered-v2-fd49aa9f9e0e`（88 MB）；回执 `/www/wwwroot/deep-research-agent-deploy/tiered-v2-fd49aa9f9e0e-20261105T002618Z/deployed.json`。
- 数据库仍为 **0045**，无迁移、无依赖变化。
- 行为变化：只剩可修订问题的任务以「完成」结束并生成正式文件，相关段落标〔待核〕；写作默认使用 v2 提示词，`DR_PROMPT_VARIANT=legacy` 可回退。
- 验证：容器 healthy，本地与公网 `/readyz` 均 200，切换后日志无错误。发布前本地全量回归 4163 通过、2 跳过，ruff、mypy、前端类型检查与运行页测试通过。

2026-11-04 先发布 **`bb5015d35550bb952a9365c2681bb37ca977dc92`**（第七轮线上真测的修复，见 [主计划](IMPROVEMENT_PLAN.md) S68–S69，含 `74a7266`）。

- 发布方式：同前，仅替换 api 容器。旧版本上的幻灯片测试任务 `71c138f3` 已主动取消，第八轮在新版本上完整重测；切换前无进行中的任务（已完成 16、出错 4、待复核 47、已取消 2）。
- 镜像：`sha256:1066993adbcece511084efef3232c794a52d43d81254054e3418a5d8225c4d34`；回滚标签 `deep-research-agent:rollback-8ad53edcd9e7-20261104t052408z`。
- 备份：`20261104T052408Z-online-round7-fixes-bb5015d35550`（86 MB）；回执 `/www/wwwroot/deep-research-agent-deploy/online-round7-fixes-bb5015d35550-20261104T052408Z/deployed.json`。
- 数据库仍为 **0045**，无迁移、无依赖变化、无前端变化。
- 配置（非代码）：用户在模型档案中把 deepseek 的最大输出由 20000 改为 200000（原值设置有误，见 S25 第七轮）。
- 验证：本地与公网 `/readyz` 均 200，切换后日志无错误。发布前本地全量回归 4120 通过、2 跳过，ruff、mypy 通过。

2026-11-04 先发布 **`8ad53edcd9e7d9aa368c6d9f7023ca69e159f117`**（第六轮线上真测前半程的修复，见 [主计划](IMPROVEMENT_PLAN.md) S64–S67，含 `3fdca48`）。

- 发布方式：同前，仅替换 api 容器。旧版本上的幻灯片测试任务 `f27af6cf` 已主动取消（第六轮剩余项改在新版本上测），准备与切换前均确认无进行中的任务（已完成 16、出错 2、待复核 42、已取消 1）。
- 镜像：`sha256:8a7768f6bc499d7ad153f0968e398f4c6e9b7997178f47150e418dd214f451a3`；回滚标签 `deep-research-agent:rollback-d74c38ba1161-20261104t035911z`。
- 备份：`20261104T035911Z-online-round6-fixes-8ad53edcd9e7`（79 MB）；回执 `/www/wwwroot/deep-research-agent-deploy/online-round6-fixes-8ad53edcd9e7-20261104T035911Z/deployed.json`。
- 数据库仍为 **0045**，无迁移、无依赖变化、无前端变化。
- 验证：本地与公网 `/readyz` 均 200，切换后日志无错误。发布前本地全量回归 4116 通过、2 跳过（排除 PostgreSQL 用例），ruff、mypy 通过。

2026-11-04 先发布 **`d74c38ba1161ea0b1e92606d30d09d287cfe0daa`**（第五轮线上真测的修复，见 [主计划](IMPROVEMENT_PLAN.md) S58–S63，含 `5ea6e36` 与 `d310387`）。

- 发布方式：同前，仅替换 api 容器；准备与切换前均确认无进行中的任务（已完成 16、出错 2、待复核 39）。
- 镜像：`sha256:19b86bc6bedc88695a8a59eb0ec8d74eed6a69fb96f77d4a8383a6a616c498ea`；回滚标签 `deep-research-agent:rollback-a0decc7e48ba-20261104t010911z`。
- 备份：`20261104T010911Z-online-round5-fixes-d74c38ba1161`（数据库导出 69 MB，`gzip -t` 通过）；回执 `/www/wwwroot/deep-research-agent-deploy/online-round5-fixes-d74c38ba1161-20261104T010911Z/deployed.json`。
- 数据库仍为 **0045**，无迁移、无依赖变化、无前端变化。
- 验证：容器 healthy，本地与公网 `/readyz` 均 200，切换后日志无错误。发布前本地全量回归 4105 通过、2 跳过（排除 PostgreSQL 用例），ruff、mypy 通过。

2026-11-04 先发布 **`a0decc7e48baa22e0de1e30568d2d911d7d3f131`**（第四轮线上真测的修复，见 [主计划](IMPROVEMENT_PLAN.md) S50–S57，含 `1eb136a`）。

- 发布方式：同前，仅替换 api 容器；准备与切换前均确认无进行中的任务（已完成 16、待复核 34）。
- 镜像：`sha256:b80fb2ef19da905af1efb527308722323690131dae1851526aa2b801993d6436`；回滚标签 `deep-research-agent:rollback-4bdc511a4521-20261103t160724z`。
- 备份：`20261103T160724Z-online-round4-fixes-a0decc7e48ba`（数据库导出 50 MB，`gzip -t` 通过）；回执 `/www/wwwroot/deep-research-agent-deploy/online-round4-fixes-a0decc7e48ba-20261103T160724Z/deployed.json`。
- 数据库仍为 **0045**，无迁移、无依赖变化、无前端变化。
- 验证：容器 healthy，本地与公网 `/readyz` 均 200，切换后日志无错误。发布前本地全量回归 4098 通过、2 跳过（排除 PostgreSQL 用例；S56 的改动在该轮开跑后写入，另由相关 280 项测试覆盖），ruff、mypy 通过。
- 运维备注：这次本机经代理连接服务器被关闭，直连正常，与 11-03 情况相反；两种方式都要备用。

## 历史记录：2026-11-03

2026-11-03 发布 **`4bdc511a45219f3b3d255df916f05651172738f2`**（第三轮线上真测的修复，见 [主计划](IMPROVEMENT_PLAN.md) S41–S49，含 `11e2127` 与 `9b1c0b3`）。

- 发布方式：同前，服务器 `git merge --ff-only origin/main`，按 `docker-compose.yml` + 发布覆盖文件构建 `deep-research-agent:release-4bdc511a4521`，仅替换 api 容器；准备与切换前均确认无进行中的任务（已完成 16、待复核 30）。
- 镜像：`sha256:22385b05c6f72d9264f22ba7c8bf3b3fc7cba7766b88646e8ce2e08019586f50`；回滚标签 `deep-research-agent:rollback-88ff116cfa8c-20261103t115350z`。
- 备份：`20261103T115350Z-online-round3-fixes-4bdc511a4521`（数据库导出 40 MB，`gzip -t` 通过）；回执 `/www/wwwroot/deep-research-agent-deploy/online-round3-fixes-4bdc511a4521-20261103T115350Z/deployed.json`。
- 数据库仍为 **0045**，无迁移、无依赖变化、无前端变化。
- 验证：容器 healthy，本地与公网 `/readyz` 均 200，切换后日志无错误。发布前本地全量回归 4073 通过、2 跳过（排除 PostgreSQL 用例），ruff、mypy 通过。线上真实模型场景测试的结果记入主计划 S25。
- 运维备注：当天本机直连服务器 22 端口在密钥协商阶段被重置，经本机 HTTP 代理（`ProxyCommand connect -H`）连接正常。

## 历史记录：2026-11-01

2026-11-01 发布 **`88ff116cfa8cf9cbc2f2961e90d718ca449ebfae`**（第二轮线上真测的修复，见 [主计划](IMPROVEMENT_PLAN.md) S32–S40，含未单独发布的 `8b850d3`）。
当天先发布 `923d062344309dc09bcb6a633073a2f032106244`（第一轮线上真测的修复 S26–S31）。

- 发布方式：同前，服务器 `git merge --ff-only origin/main`，按 `docker-compose.yml` + 发布覆盖文件构建 `deep-research-agent:release-<sha12>`，仅替换 api 容器；两次切换前均确认无进行中的任务。
- 当前镜像：`sha256:c01629e8613b31a9205c652a048de47189c1f3803196722a0c138d629779c516`；回滚标签 `deep-research-agent:rollback-923d06234430-20261031t222116z`，`923d062` 发布前打的是 `deep-research-agent:rollback-e4d59fd31e87-20261031t173224z`（`923d062` 的镜像为 `sha256:b5e4d1e8933c551dcbcf010b7ed9a80f33bb039c40486e450ae3ca49ceebaa77`）。
- 备份：`20261031T173224Z-online-round1-fixes-923d06234430`（数据库导出 12 MB）与 `20261031T222116Z-online-round2-fixes-88ff116cfa8c`（24 MB），`gzip -t` 均通过。
- 回执：`/www/wwwroot/deep-research-agent-deploy/` 下 `online-round1-fixes-923d06234430-20261031T173224Z` 与 `online-round2-fixes-88ff116cfa8c-20261031T222116Z` 的 `deployed.json`。
- 数据库：`923d062` 迁移到 **0045**（结果与发现增加写入位置，S26）；`88ff116` 无迁移、无依赖变化。交付格式指纹仍为 68，核验策略版本未变，历史任务不因这两次发布重新渲染。
- 验证：两次切换后容器均 healthy，本地与公网 `/readyz` 均 200，日志无错误。`88ff116` 发布前本地全量回归 4019 通过、2 跳过（排除 PostgreSQL 用例），ruff、mypy 通过。线上真实模型场景测试的结果记入主计划 S25。

## 历史记录：2026-10-31

2026-10-31 发布 **`e4d59fd31e87b5b6df5a3f26b770afa118684ab1`**（PDF 中文字体子集化，见 [主计划](IMPROVEMENT_PLAN.md) S24）。
当天先发布 `60039cd5e50d3aed637778f3ad542c96f7f5002c`（交付内容质量规则 S15–S17、S21–S23，以及 10-30 本地完成的 S11–S14：Word 行距、PDF 分段函数间距、幻灯片真实标题、导图分支页）。

- 发布方式：同前，服务器 `git merge --ff-only origin/main`，按 `docker-compose.yml` + 发布覆盖文件构建 `deep-research-agent:release-<sha12>`，仅替换 api 容器；两次切换前均确认无进行中的任务。
- 镜像：`sha256:e89abdc08fceefa0675dc48ea36b0def8010f980d109b4c5486df176b9834be5`；回滚标签 `deep-research-agent:rollback-60039cd5e50d-20261031t104834z`，`60039cd` 发布前打的是 `deep-research-agent:rollback-80236f80f99a-20261031t095209z`。
- 备份：`20261031T095209Z-delivery-quality-60039cd5e50d` 与 `20261031T104834Z-pdf-font-subset-e4d59fd31e87`（数据库导出约 5.3 MB，`gzip -t` 通过）。
- 回执：`/www/wwwroot/deep-research-agent-deploy/` 下 `delivery-quality-60039cd5e50d-20261031T095209Z` 与 `pdf-font-subset-e4d59fd31e87-20261031T104834Z` 的 `deployed.json`。
- 数据库仍为 **0044**，无迁移、无依赖变化。交付格式指纹由 66 升至 68，历史任务下次打开时按新规则重算交付登记并重新渲染。
- 验证：容器 healthy，本地与公网 `/readyz` 均 200，切换后日志无错误；公网前端分包已含「生成幻灯片」「生成思维导图」与「证据来源」。发布后复核历史任务，发现线上 PDF 内嵌整套 Noto Serif CJK 字体（单页报告约 20 MB），修复后同一任务的 PDF 为 142 KB。线上真实模型场景测试的结果记入主计划 S25。

## 历史记录：2026-10-28 至 2026-10-29

2026-10-29 发布 **`80236f80f99a82352015f64f73246110579a7347`**（任务记录谱纹改为独立的「研究谱」列，见 [主计划](IMPROVEMENT_PLAN.md) S10）。
当天先发布 `8c62e1a`（一问一谱：每次研究读作一组思路线，S9；任务列表接口每条任务新增 `spectrum`，按子问题顺序：未检索 -1，检索过但无可用证据 0，否则为核验且语义支持的发现数，每页两条聚合查询，不加载证据正文）。
此前 2026-10-28 依次发布 `84d86e6`（谱线主题）、`f61aea8`（过渡 / 观感 / 场景链路 / 精读原文视图，新增只读接口 `GET /api/runs/{run_id}/reader/{document_id}/passages`）、`eb0a24e` 与 `c187607`（访客进入时只收拢谱线并在登录框背后保持收拢）、`dad01f2`（任务记录勾选后才显示批量删除）。

- 发布方式：服务器 `git merge --ff-only origin/main`，按 `docker-compose.yml` + 发布覆盖文件构建 `deep-research-agent:release-<sha12>`，仅替换 api 容器；每次切换前确认无进行中的任务。
- 当前镜像：`sha256:03e498cd09bf19835bb73de460dc49001445b78ea9bc2b7607bbc2a52b8cd477`；回滚标签 `deep-research-agent:rollback-8c62e1a4ae4b-20261029t151417z`（更早的回滚标签逐次保留）。
- 备份：每次发布前在 `/www/wwwroot/deep-research-agent-backups/` 下新建目录保存数据库导出；`20261028T023101Z-*` 与 `20261028T095636Z-*` 两次另含 appdata、artifacts 卷归档，均已校验可读。本次为 `20261029T151417Z-spectrum-column-80236f80f99a`，`8c62e1a` 为 `20261029T045319Z-thought-spectrum-8c62e1a4ae4b`（数据库导出均约 5.2 MB，`gzip -t` 通过）。
- 回执：`/www/wwwroot/deep-research-agent-deploy/` 下对应目录的 `deployed.json`（本次 `spectrum-column-80236f80f99a-20261029T151417Z`）。
- 数据库仍为 **0044**，无迁移、无依赖变化；本次只改前端，接口不变。
- 验证：切换前无进行中的任务；容器 healthy，本地与公网 `/readyz` 均 200，切换后两分钟内日志无错误；公网任务记录页分包与样式已是新版「研究谱」列。`8c62e1a` 发布时另在生产 PostgreSQL 上验证任务列表查询：18 个任务耗时 101 ms（含建立连接），17 个带谱纹、共 12 条暗线。未进行真实付费模型评测。

---

## 历史记录：2026-10-09 及更早

2026-10-09 发布 `e298b09e5234`（普通问答默认直接回答，严格核验显式启用），记录见 [Aliyun 直接问答修正发布](archive/2026-10/deployment-direct-qa-20261009.md)。
2026-10-16 曾发布 `8bbddcb` 与 `ac39b3c`，回执位于服务器 `deep-research-agent-deploy/` 下对应目录。

## 历史记录：2026-10-06

以下保留此前发布的验证范围，不代表当前运行版本。

发布：2026-10-06。
用户要求的场景优化已上线：<https://search.lxinyer.com/>。真实内容由用户线上人工验收。
后续仅文档提交不改变此处的运行应用版本，当前任务状态见 [主计划](IMPROVEMENT_PLAN.md)。

## 发布身份与回滚

- 应用提交：`8edb37ed57f0f76e6e1725db3f4140882b57edb6`。
- 镜像：`deep-research-agent:release-8edb37ed57f0`。
- 生产镜像配置 ID：`sha256:e8ff7b8b6b973bc332ea68ef8dad0af6b7e4b13498f4b2bcfaa81bfef3dd63a9`。
- 上传归档 SHA-256：`bf33c0d90cc2715d691e5155aafcbaaedca2ed7bca7aafce27694f83b5c8e031`。
  Docker Desktop 本地 image-store ID 为 `sha256:2cdbadb77aa50377d90dc0ed05802f74f4a7db7f1e544d52d1663dfcc442763d`；
  已从同一归档 `manifest.json` 提取 config 并计算 SHA，确认与生产配置 ID 完全一致。
- 原应用：`6d91be7e702e2efd3af0766c8ee31d4275b9718a`。
- 原镜像：`sha256:ec11f1e324c5ba4506a994b3d1e2a75ed4db17e72554897a5bc840e27ecf67c5`。
- 回滚标签：`deep-research-agent:rollback-6d91be7e702e-20261006t091801z`。
- 已验证备份：`/www/wwwroot/deep-research-agent-backups/20261006T091801Z-optimization-8edb37ed57f0`。
- 发布回执：`/www/wwwroot/deep-research-agent-deploy/optimization-8edb37ed57f0-20261006T091801Z/deployed.json`。

数据库仍为 **0041**，未执行生产迁移或数据恢复。沿用 inline、任务并发 1、渲染并发 1、
1 GiB、PID 256 和只读根；新增 `DR_APP_REVISION` 仅用于记录应用版本，其余配置与原版逐项比对保持一致。

## 本轮已交付

七类任务的取证/条件/评审/统计记录与交付改进，人工验收记录及最小问题包，版本绑定阅读导览，
PPT 原生图表/可编辑公式及用户 PDF 区域选择，导图分支分页与索引，长对话约束保护，真实请求与运行统计，
工作台和移动端布局改进。支持范围与具体增量见 [主计划](IMPROVEMENT_PLAN.md)。

发布前修复 PDF 页底公式脚注缩小、Word 长表表头不重复、阅读导览缓存绕过版本检查、延迟模型角色绑定递归，
以及 Linux NBSP 被误判为导图节点丢失。没有降低原事实、引用、统计或格式质量门。

## 验证证据

- 冻结候选完整后端：**3,685 通过，覆盖率 90.96%**，单次退出 0，650 个源文件前后哈希一致。
  随后的 Linux NBSP 最小修复另通过 11 项回归及真实 Linux PNG 检查。
- PostgreSQL：**74 通过**。前端：**75 文件 / 518 项通过**；Lint、构建、API 契约和类型检查通过。
  后端 Ruff check 与 Mypy 274 模块通过；额外 Ruff formatter 全仓检查仍有格式债（含 89 个本轮未修改文件），
  未将全仓格式化混入此次发布，也不宣称所有格式检查或所有远程 CI 项均通过。
- 浏览器：完整受控 **42/42**、隔离真实 API **14/14**；包括登录归属、版本冲突、旧文件字节、PDF 定位、
  人工验收记录、区域框选、阅读导览缓存与迟到响应、运行统计。
- 最终镜像真实 API lifespan + SqlRenderQueue/RenderProcess：两个并发请求由最多一个真实子进程执行，
  N7 28 节点、13 PNG、审核绑定有效，长 PDF 19 页；均一次完成，进程、租约、物理槽均释放。
  **1 GiB / 无交换 / 只读根 / PID 256** 下峰值 **821.5 MiB**，无 max/OOM/OOM-kill 事件。
  此项不包含真实模型负载或 PPT 并发，不能外推任意负载容量。
  Linux Noto CFF 字体在 `Document.subset_fonts()` 阶段仍出现 `Reserved charstring byte c=0x0` 警告，
  最小中文样本的中间 PDF 约 20 MB，PNG 视觉与节点校验通过；字体未有效子集化的问题未修复，
  与已修复的 NBSP 节点误报分开记录。最终镜像容量验证包含当前字体路径的实际开销。
- Office 检查：LibreOffice 实际渲染表格/柱图/折线/裁剪图片与 Word 长表；安装 Math 组件后 Word 公式可见。
  WPS 实际打开并导出的表格/柱图 PPT 中公式目视正确。LibreOffice 7.4 未显示 PPT DrawingML 数学扩展，
  不宣称该软件对可编辑公式兼容；PPT 建议用支持原生 Office Math 的 PowerPoint/WPS 验收。
  WPS 多文档 COM 清理发生过 RPC 错误，已保留成功导出的证据，不据此宣称全版本自动化稳定。

最初全量遇到测试运行期间 64/65 格式版本混用，后固定版本重核；另一次 worker 集成测试误把
`_drain` 关机逻辑当成完成等待，20 秒主动取消了正常任务。修正测试驱动后保留原 45 秒测试上限和
生产 20 秒关闭预算，同例带覆盖率约 27 秒完成；最终完整回归为独立一次全绿结果。

## 实际线上核对

- 容器 healthy，公网 `/readyz` 200；入口由 `index-DL460P1C.js` 更新为 `index-BDUz7YAT.js`。
- 匿名桌面/手机 16 个视图、六个深链、32 个 JS/CSS 状态与 MIME 正常；无页面溢出、JS 异常或额外网络错误。
  仅有预期匿名配置探测 401；缺失静态资源正确返回 404。浏览器会话已关闭。
- 新容器中真实 PostgreSQL + HTTP 八项通过：合成 QA 存储、运行统计、阅读原文与版本绑定、
  N0 登记、导出回执、旧版 409、旧验收包及旧导出字节保持。未调用模型。
- 首次线上冒烟因测试脚本的合成 claim_id 超过 PostgreSQL VARCHAR(32) 失败；隔离 PG 复现后只修脚本，
  完整 PG 自验与线上重跑通过，未修改业务 schema。两次均完成合成数据清理。
- 合成数据清理后，研究/问答/渲染 ID 与状态指纹与部署前完全一致，活动任务均为 0。

本地证据在 `artifacts/optimization-deployed.json`、`artifacts/optimization-live-ui/`、
`artifacts/optimization-render/` 和 `docs/validation/optimization-release-nonpg.{log,xml}`。
代码与记录已推送 GitHub main；生产运行应用提交与后续仅文档更新分别记录。

## 人工验收边界

没有新增真实付费模型质量评测，不宣称科研正确率或所有新输入首次成功率已达标。
重复长表的通用推断、XMind 工程文件、XeLaTeX/latexmk 等此前不支持的能力未被标为可用。
建议用户新建任务验收，并通过任务页的人工验收记录保存问题位置、版本和原文依据。

本地生成的 `.n12`、`.n7linux-check` 清理被自动审批拒绝（仅返回 `blocked by policy`）；
已排除 Git 提交、源码 bundle 和发布镜像，作为本地残留保留，不影响生产发布。
