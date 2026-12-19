# 后续改进计划

更新：2026-12-20。本文件是唯一的当前计划与任务状态入口，后续直接更新，不再新建带日期的阶段计划。

### 任务交付分级与中断恢复（2026-12-19 已上线，待完整回归与独立评测）

- 发布：`c85971b` 与 CI 换行修正 `4524f1b` 已推送，Aliyun 已切至 `snapshot-5ebde135ede9`；原镜像与数据库备份保留，详见[发布记录](RELEASE.md)。下方“本地实现”和“验证状态”保留为发布前记录。
- 本次只做发布构建、远程 CI 和云端检查，未跑本机测试。候选分级断言与线上 XLSX、中文 PDF 合成冒烟通过；[应用提交 CI](https://github.com/Lxiny-zy/deep-research-agent/actions/runs/50507686432) 的前端、PostgreSQL 集成、Docker、wheel 和沙箱通过，Ruff 格式、依赖审计和浏览器安装未通过。尚缺完整后端回归、真实浏览器及独立研究任务验证，不能据此认定首轮交付率改善。

- 追加假设（交付优先）：当剩余子问题有满足当前印证要求的证据时，失败比例只说明覆盖范围，不能代替事实核验。默认允许范围受限的成果带明确说明交付；无合格材料仍拦截，严格策略保留阻断。工作台已生成、只有待核项的版本不再为了消除提示而追加模型改写；格式失败只修格式。验收用例预先区分过半失败有证据、无证据、严格模式、有待核无硬门、文件失败与内容硬门。
- 本地实现（交付指纹 81）：默认模式在过半子问题处理失败、其余仍有合格证据时继续写作，正文交付件注明“仅部分覆盖”，独立文档附范围说明；成功验收的工作台交付包不再因待核项启动额外修订。已开始的恢复、严格模式、无可用证据与文件完整性检查不降低要求。调整原有过半失败与待核追加修复用例以覆盖新旧策略差异，新增多环节受限交付样本。仅静态核对，未执行本机测试或发布，尚无新版交付率数据。
- 继承 75ee13b 上未提交的运行时、取证、修订、交付与测试差异（49 个跟踪文件、7 个新测试/辅助文件）。前次测试混入过渡态，不能视为最终结果。
- 假设：把覆盖缺口、部分检索失败与确定性错误分开，统一工作台和文档导出的判定，并按文件恢复，可以减少误拦，不需要关闭核验。核对范围：researcher、workbench 的证据/分级/渲染、report、HTTP、前端导出入口及对应测试。
- 验收：默认模式可修订问题有标注且能下载；硬门、严格模式和历史未分级失败不误放；中断保留其他文件、原正文和版本；独立受控用例与现有相关回归统一验证。不改线上数据与历史首轮统计。回退仅对照本机 artifacts/local-snapshots/delivery-resume-20261219-200948 与本批差异逐项撤回。
- 本次续作：正文及导图的依据核验在工作台与独立导出共用分级；仅局部待核时 PDF 保留提示、Markdown 和 LaTeX 不再标整篇草稿，前端同步区分“有待核项”和“禁止导出”。未分级的依据失败、失效记录、正文被替换仍不放行。单篇输入豁免和自动意图印证要求按同一冻结策略读取。
- 取证与中断：保留部分检索失败、空结果、附件读取失败及跳过批次的审计；已完成批次有合格发现时不将另一批抽取失败算作整题失败。无契约流程也记录隔离失败步骤。沿用继承的渲染检查点恢复，补导图分页中断隔离和重试缺图登记。新增/补充对应受控用例，未改历史报告或首轮结果。
- 验证状态：暂停前运行过 `frontend/ npm.cmd run api:generate`，生成类型仅新增可选的 `blocking_issues`。续作按用户要求不启动本机测试，仅阅读调用路径、核对差异；`git diff --check` 对已跟踪改动返回 0，仅说明未检出空白问题。未执行当前代码的 pytest、Ruff、mypy、前端单测/构建、实际多格式渲染、隔离 PostgreSQL 或真实模型评测。下一步统一验证时优先核对软硬门双路导出、批次/格式中断与恢复、引用绑定、租约与终态保护；不将以往结果计为本次通过。

### 独立云端实测（`4fa36f30`）与生产低内存 PDF 渲染 / 局部待核引文绑定 / PDF NUL 字节修复（2026-12-17，已推送 `7afc188..99fb439` 并在 Aliyun 上线 `snapshot-ba46255e8d02`）

- **独立样本首轮云端实测事实（原样保留于 `artifacts/releases/full-bugfix-and-bilingual-demo-20261217/live-eval-20261217/`，不将事后恢复计为首轮 `done`）**：
  - 按 `frozen.json` 在线上快照 `9eb635e1d042` 仅提交一次全新公开科研课题 `4fa36f30-9670-494d-b729-fd8c77dd59d9`（深度神经网络输出概率校准：比较 `Temperature Scaling` 与 `Isotonic Regression` 机制差异、独立验证集拟合边界及分布偏移局限与可追溯文献出处）。
  - **首轮内容、核验与要求覆盖结果**：耗时 `2,050.72 s`，累计 `1,596,231` token；`/api/intent/assess` 返回 `ready: true`（零误澄清）；入库核验 `172` 条发现（`167` 条语义支持、`4` 条免检、`1` 条存疑，`0` 阻断毒化源）；成稿 `20,915` 字符、引用 `48` 篇独立论文共 `75` 处位置并含结构化对比表；**`requirements_review` 4/4 项全部 `covered`（`status = "pass"`，含此前 `816dcdb8` 失败的「可追溯的文献出处」要求）**；`prose_review` 33 个正文单元中 32 个通过（22 `supported` + 10 `non_factual`），仅第 45 行 1 处软可修订项（`code = "unsupported"`，按 `COMPLETION_POLICY_VERSION = 3` 属非阻断 `flagged`）。
  - **首轮终态与暴露的 3 个生产环境级缺陷**：首轮以 `needs_review` 结束、`deliverables = []`，暴露了受控本地测试未覆盖的三个线上问题：
    1. **1.8 GiB 宿主机 PDF 渲染子进程 OOM（`352 MiB` 峰值）**：阿里云主机总物理内存 `1.8 GiB`（9 容器共享后余 `~314 MiB`），`pdf.py` 导入 `matplotlib.font_manager`（`+90 MiB`）并将 65,535 字形 CFF `NotoSerifCJK` 全量写入百余个 `pymupdf.Story` 后触发 `fontTools` 全量 CFF 子集化，子进程匿名 RSS 达 `352,540 kB` 被内核 `global_oom` 连续 3 次 `SIGKILL`（`dmesg 20:13:15`），导致整包 4 种交付文件均未落盘；
    2. **单段待核清空整篇句级引文绑定（右栏点 `[7]` 显示「未绑定依据」且不直接展示摘录）**：`citation_binding.py::bind_review` 要求 `record["status"] == "pass"` 且 `issues == []`，导致第 45 行仅 1 处软待核就将全篇其余 32 个已通过段落的 `CitationOccurrence` 全部置为 `invalid`；前端 `ReportView` 对无绑定角标默认不直接渲染摘录（需二次点击「查看这些位置的全部记录」），造成右栏看似未加载正文；
    3. **OA PDF 提取文本含 `0x00` NUL 字节导致 PostgreSQL `source` 表批写报错**：部分开放获取 PDF `ToUnicode` 映射含 `\x00`，触发 `asyncpg` `CharacterNotInRepertoireError: 0x00`（而 `research_result.extraction_audit` JSON 列原样保留了 `\u0000` 并参与 `prose_review.input_hash` 计算）。
- **通用修复与回归验证（`7afc188`、`99fb439`）**：
  1. [`pdf.py`](../deep_research/workbench/delivery/pdf.py) & [`render_process.py`](../deep_research/render_process.py)：通过 `importlib.util.find_spec` 读取轻量去 `GSUB` TrueType 西文字体（不导入 `matplotlib`，保留 `Identifier` 等无连字精确抽词），中文回退至 PyMuPDF 共享只读段内置 TrueType CJK 并走原生 C++ 子集化（实测同篇 2.1 万字报告 Linux `VmHWM` 从 `389 MiB` 降至 `<183 MiB`、`pdf_layout_advisories` 为 `[]`），并在子进程解包后立即释放原始 IPC JSON 字典（交付格式版本升至 `v79`）；
  2. [`citation_binding.py`](../deep_research/workbench/citation_binding.py)：在严格拦截伪造 `pass` 记录、非单元全局错误及硬门代码的前提下，对 `bound == True` 的局部待核报告保留全部已核验单元的 `reviewed_unit` / `fulltext_review` 句级绑定，仅将问题单元自身降为 `source_location`（未绑定依据）；
  3. [`oa_pdf_fulltext.py`](../deep_research/tools/oa_pdf_fulltext.py) & [`sql_repository.py`](../deep_research/persistence/sql_repository.py)：在 PDF 解析入口与 PostgreSQL `save_sources` 落库边界剥离 `\x00`，同时保持已持久化 `Source` 反序列化内容不变以兼容历史任务 `input_hash` 指纹。
  - 本地验证：`ruff check` 0 错、`mypy` 0 问题；PDF/引文绑定/对齐/公式/全文/渲染进程与仓储回归 `289 + 68 + 20` 全部通过（0 失败）。上线后对 `4fa36f30` 单独记录**事后格式恢复回执**（`artifacts/releases/cloud-eval-pdf-oom-binding-fix-20261217/post-fix-format-recovery-4fa36f30/`），严格与首轮 `needs_review` 分开统计。

### 全栈 BUG 收敛、工作台 `needs_review` 通用契约根治与公开双语 PDF 精读证据链（2026-12-17，已分批推送 `ba4f77b..ee21dd7` 并在 Aliyun 上线 `snapshot-9eb635e1d042`）

- **问题诊断与通用假设**（改前工作区补丁与未跟踪源码已冻结至 `artifacts/local-snapshots/needs-review-and-bugfix-20261217/`）：
  1. **修复工作区未提交代码中的 3 处隐藏回归**：
     - **H1（题录上下文动态同源绑定）**：`ProseReviewer`、写作进度恢复、验收上下文与 `publish.py` 必须基于当前被审正文动态计算相同的 `reference_context`（消除 writer `v2` 与 publish `v3` `coverage_hash` 断层导致的 `user_requirements` 100% 失败，并恢复 `tests/test_requested_content.py` 的真实通过断言）；
     - **H2（富格式展示稿与独立 Markdown 锚点分离）**：`publish.py` 组装 HTML/DOCX/PDF 输入稿时显式保持 `standalone=False`（保留 `#cite-...` 交互抽屉与 `[n]` 悬挂缩进，杜绝裸 `<a id="ref-...">` 字面泄漏），仅独立 `.md` 导出物与前端 `/demo` Markdown 下载转换使用 `standalone=True` / 自洽引用标记并完整保留待核标注与阅读限制附录；
     - **H3（自由比较项实体名与比较维度解耦）**：多对象并列比较抽取应剥离共用的「的〈维度〉 / 在〈范围〉上的〈维度〉」后缀，仅对确认选项或纯净原子实体名启用 `exact_name=True` 词边界校验，避免把维度短语焊死进实体名导致确定性漏判。
  2. **根治正常使用场景频繁落入 `needs_review` 并扣留正式交付物的通用契约死锁（严格保留全部真实防幻觉硬门）**：
     - **保留不变的硬阻断红线**：越界/伪造引用编号、无依据数值或单位篡改、算式错误、统计台账绑定冲突、将评估/测试集篡改为训练/调参集（`evidence_roles`）、整篇退化为未核验诊断摘录、必读封闭语料未读、核验记录未绑定或输出文件损坏，一律继续 `needs_review` 并拒绝正式导出；
     - **H4（开放检索诚实缺口闭环与覆盖门分级）**：为 `open_evidence=True` 任务在 `material_bases` 提供可核验的检索范围基线（已执行子题与入库证据摘要），使写作者按 `HARD_RULES` 诚实披露「本次核验的证据未给出… / 未报告」时具备合法 `insufficient` 依据；同时将 `user_requirements` 与 `table_scope` 拆分为**审计完整性硬门**（契约损坏、核验记录缺失/过期、无依据推脱材料不足）与**返工耗尽后的内容覆盖待核项（`flagged`）**——默认模式（`fail_on_quality=False`）下已尽力修订仍部分覆盖的要求生成正式 HTML/DOCX/PDF 并醒目标注 `〔待核〕`，严格模式（`fail_on_quality=True`）仍按硬阻断拦截；
     - **H5（门禁分级自洽与撤回保底）**：对齐 `citation_gate` 与 `scholarly_gate`（越界引用保持 `fail` 硬阻断，可用来源数达标前的引用数缺口 `citation-shortfall` 归入 `flagged` 而非阻断），并在 `TemplateWriter.settle()` 撤回未支持段落前校验有效引用下限；`peerReview` 补齐 `evidence-table` 规格提示与等价整数评分识别；`analysis` 软提示、`paperRead` 原文无显式 Abstract 标题边界时的 `missing_abstract_source` 及非破坏性篇幅偏差归入可修订/建议层；独立 PDF 导出门与 `blocks_formal_export` 对齐；
     - **H6（`completion_repair` 种子保留与阻断门优先排序）**：`TemplateWriter.write` 在 `seed.citations` 为当前 `url_to_idx` 子集时确定性重映射正文引用编号而非丢弃 `seed` 从头盲写；`completion_repair.content_rank` 纳入真实 `assess_completion` 的 `blocking_issues` 与 `flagged` 计数；修订循环在硬阻断问题数持续下降时不因单轮总降幅 `<1/3` 提前终止。
  3. **构建上下文、线上磁盘治理与简历特点实证链路**：
     - `.dockerignore` 在全局图片排除后显式放行 `!frontend/public/**`，确保标准 `docker build` 完整打包展厅导图；
     - `scripts/deploy_snapshot_aliyun.py` 与线上历史发布目录按严格白名单清理已构建完毕的解压源码树与早于最近 2 个版本的 `database-before.sql.gz`（100% 保留全部 `image.yml`、`previous-*.txt`、`release-manifest.json`、`Dockerfile.snapshot`）；
     - 新增零后端接口、零模型调用、免登录的 **`/demo/dauhst-reading/read` 双语 PDF 2× 矢量公式图表裁切对勘沙盒**（基于公开 `arXiv:2205.10102v3` 4 页核心节选与真实 `page_layout_blocks()` 归一化坐标 + 离线学术词典），并在 `/demo` 植入代码级可复现的 **三级 0-Token 意图/防注入级联回执、红队攻防账本与尝试绑定 DAG 恢复遥测**。
- **全量回归、分批提交与线上核验结果**：
  - 后端全仓 `ruff check` 0 错、`mypy deep_research`（318 个源文件）0 问题、`check_dependency_locks.py` 通过；`pytest -m "not pg"` 核验契约与门禁分级套件 **351 passed**、写作自愈与继承批次 2–4 **582 passed**、HTTP 抽离与跨模块联调 32 套件 **647 passed**（均 0 失败）；
  - 前端 `api:check`、`lint`、`test:browser:check` 0 错，Vitest 全量 **110/110 文件、960/960 用例通过**，`check:bundle` 通过（`initialGzipBytes = 129,661 B`、`cssGzipBytes = 67,076 B ≤ 69,632 B`），Playwright 5 组受控浏览器套件 **45/45 通过**；
  - 按 `docs/REFACTORING_HANDOFF.md` 显式路径白名单分 8 个独立提交（`ba4f77b7` 构建与部署清理、`0734d73e` HTTP 职责抽离、`fc3a2b65` 队列回滚与限流记账、`227cfb50` 轻量检索共享深读、`58868d88` 科学角色绑定与 `needs_review` 核验/门禁/自愈闭环、`c473c470` 前端历史交付版本与附件原文降级、`e5acca87` 双语 PDF 矢量裁图沙盒与红队遥测、`ee21dd70` 生产静态公开 PDF 后缀放行）推送 `origin/main`；
  - 隔离 `git worktree` 打包快照 `9eb635e1d042`，阿里云零活跃窗口备份数据库并无停机激活（`deep-research-agent-api-1` `healthy 0`，根盘可用 `13G / 66%`），公网 `https://search.lxinyer.com/` **27/27 路由与静态分包（含 `/demo/dauhst-reading/read` 与 `/demo/dauhst-excerpt.pdf`）逐字节 SHA-256 核验通过**。真实模型线上新发起任务的泛化表现待后续正常科研使用持续观察，不将受控测试等同于真实模型泛化证明。

### 纯粹一屏 `/welcome` + 旗舰三幕交互展厅 `/demo` + 引导式精读台升级（2026-12-17，已推送 `542b248` 并在 Aliyun 上线 `snapshot-31e9d80baa3d`）

- **问题诊断与架构收敛**。针对首版线上展厅（`3f85175`）暴露的五幕内容重复（第 3/4 幕同批课题双讲）、盒套盒冗重、缺少 PDF/PPT/导图原位画页直览、已登录访问 `/welcome` 滑不到展厅且进 `/demo` 出现双顶栏与错误「输入密钥」提示、内部英文工序名（`attachment_reader` 等）直出以及 `/demo/:slug` 首屏误点无绑定角标显示「未绑定依据」等问题，先制作并通过可交互 HTML 参考样片确认，再经 3 路无重叠并行子代理落地重构：
  1. **`/welcome` 回归纯粹一屏 100dvh 3D 星盘扉页**：移除 `GuestShowcase.tsx`（1,538 行）及下方长滚，登录与访客共享「探索实证展厅」次主胶囊直达 `/demo`；
  2. **登录/访客统一单层液态顶栏与模板立题交接**：`App.tsx` 对 `/demo*` 统一挂载 `.app-shell.is-public-demo` 单层 `DemoMasthead`（消除已登录双顶栏，保留已登录 `Ctrl+K` 命令面板），顶栏中段集成弹簧水滴滚动锚点（ScrollSpy），右段与展厅操作区按身份自适应——已登录用户显示「以此立题进工作台 / 以此为模板立题」，通过 `seedDemoToWorkbench` 将课题 Prompt 与匹配主模板写入首页草稿（零自动扣费发起）；
  3. **`/demo` 浓缩为三幕高密度实景交互展厅（`DemoGalleryPage.tsx` + `DemoStagePreview.tsx`）**：无外框蓝图序章与四项实证刻度条 → **§ 01 悬停即切英文期刊原页温润荧光对勘 + 普通大模型幻觉对照 + `bird` 数据集双源冲突并置** → **§ 02 全中文 5 节点光学脉冲求证沙盘（点选任意节点拆解输入/确定性门禁/产物契约）** → **§ 03 五态原位真迹翻页画廊（原位翻阅专著三线表页、16:9 组会 PPTX 幻灯片、4 分支可放大高清导图 + 底部 5 课题整卡可点胶片索引）**；
  4. **`/demo/:slug` 首屏智能聚焦与三步开卷体验热区**：首屏不滚动页面自动优选高印证/分歧引文并在历史无句级发生绑定快照上自动展开来源核验摘录（彻底告别首屏右栏「未绑定依据」）；新增可关闭的「开卷体验热区」一键导览条；`useEvidenceFocus.ts` 改用 `event.composedPath()` 判定点击路径，根治点击顶栏明暗切换或导览按钮时因图标 `<svg>` 替换离线导致的右栏误关问题。
- **门禁与真实浏览器实测**。`npm run lint` 0 错误；`npm run test:browser:check` 0 错误；`npm run build` 通过；`npm run check:bundle` 通过（`initialBytes = 409,405 B`、`initialGzipBytes = 129,581 B`、`initialCssGzipBytes = 16,429 B`、`cssGzipBytes = 66,911 B ≤ 69,632 B`）；Vitest 全量 **110/110 文件、956/956 用例通过**；Playwright `controlled-theme-sepia.spec.ts` + `controlled-demo-showcase.spec.ts` **8/8 通过**（含 `1440×900` 亮/暗、已登录单顶栏与 `390×844` 移动端零横向溢出实拍目视核验）。工作区原有 18 份未提交前端文件及全部后端改动保持零触碰。

### 访客五幕实证交互展厅与 `/demo` 公开只读工作台沙盒（2026-12-16，已推送 `3f85175` 并在 Aliyun 上线 `snapshot-fd2196b93d88`）

- **目标与设计定位**。针对未登录访客原本仅见单屏 3D 星盘与访问密钥弹窗、无法体验项目核心差异化能力的断点，采用「一体双层」架构落地展示系统：① **丰富访客长页**（未登录 `/` 与 `/welcome` 首屏保持 `100dvh` 极简星盘扉页 +「免登录体验示范」次主按钮，向下滚动自然展开 5 幕可交互实证展厅；已登录用户仍保持 580ms 上掀直进工作台不打扰高频流）；② **`/demo` 展厅索引与 `/demo/:slug` 完整只读 B+1 精读台沙盒**（无需登录、零后端接口改动、零模型额度消耗，直接复用生产级 `<ReportView>`、`<EvidencePanel>`、`<OrchestrationPipeline>` 与 `<StatsBar>`）。
- **5 份真实公开学术示范快照（只读导出脱敏）**。从阿里云历史完成记录中只读筛选出 5 份公开学术话题课题（未触碰任何个人开题资料或私密调研，正则扫描清除内部路径与归属字段），装配完整结构化 `ReportDocument`（含原生数据表）、`Bibliography`、原文逐字摘录与真实离线交付物（托管于 `frontend/public/demo/` 与 `frontend/public/assets/demo/v1/`）：
  1. `cassi-review`（文献综述，`done`，252/252 原文匹配、205 语义支持、98 篇引文，附真实 PDF `696 KB` / Word `68 KB`）；
  2. `dauhst-review`（`arXiv:2205.10102` 同行评审，`done`，103/103 原文匹配、86 语义支持，附真实 PDF `710 KB` / Word `52 KB`）；
  3. `dauhst-reading`（`arXiv:2205.10102` 论文精读，`done`，58/58 原文匹配、73 处句级 `CitationOccurrence` 绑定，附真实 PDF `577 KB` / Word `47 KB`）；
  4. `csi-mindmap`（计算光谱成像知识导图，`done`，310/310 原文匹配、132 篇引文，附全景总览与核心分支 4 幅高清导图 PNG）；
  5. `cassi-slides`（深度展开组会汇报，`needs_review`，389/389 原文匹配、**8 处跨文献分歧与 6 处交叉印证诚实保留**，附真实 PPTX `87 KB`，专门展示「发现跨源矛盾绝不和稀泥抹平、诚实触发待复核门禁」的科研风骨）。
  - 另核查本地 `D:\1study\relevant_papers` 共 192 个文件（`677.99 MB`，含个人硕士开题与查新文献），为保护未发表开题隐私与仓库/服务器磁盘体积，未批量并入公开前端包；可按用户指定篇目导入线上私域资料库「光谱拼接」项目。
- **核心改动文件**（3 路无重叠并行子代理实施，工作区原有 18 份未提交前端文件与全部后端改动零触碰）：
  - 路由与访客入口：`main.tsx`、`lib/routeModules.ts`、`lib/pageMeta.ts`、`lib/pageVoice.ts`、`App.tsx`、`WelcomePage.tsx`、`LoginGate.tsx`（新增「免登录浏览公开示范展厅」转化出口）、`OnboardingTour.tsx`（3 步内联可视化徽章预览）；
  - 数据契约与五幕展厅：新增 `lib/demoShowcase.ts`、`components/GuestShowcase.tsx`（含「循证逐字核验 vs 普通大模型风险」切换与 `[1,2]`/`[3]`/`[4]` `bird` 数据集仿真 vs 实测冲突微剧场、五阶可交互编排回放台、五大科研场景 × 同源离线产物下载、5 课题 Bento 橱窗、工程护城河收口）；
  - 公开沙盒与样式包体治理：新增 `components/DemoMasthead.tsx`、`pages/DemoGalleryPage.tsx`、`pages/DemoDetailPage.tsx`、`styles/views/showcase.css`，并在 `vite.config.ts` 将 `@layer views` 样式归并至共享延迟块 `views-styles`、清理已核实的死规则与重复蓝图网格常量。
- **门禁与真实浏览器实测**。`npm run lint` 0 错误；`npm run test:browser:check` 0 错误；`npm run build` 通过；`npm run check:bundle` 通过（`initialGzipBytes = 129,779 B`、`initialCssGzipBytes = 16,429 B`、**`cssGzipBytes = 65,595 B ≤ 69,632 B`**，较改前 `69,028 B` 净降 `3,433 B`）；Vitest 全量 **111/111 文件、954/954 用例通过**（新增 `GuestShowcase.test.tsx`、`DemoShowcase.test.tsx` 等 15 项用例）；Playwright `controlled-theme-sepia.spec.ts` + `controlled-demo-showcase.spec.ts` **8/8 通过**（含 `1440×900` 亮/暗双主题与 `390×844` 移动端零横向溢出实拍核验）。

### 验收问题修复（2026-12-15，本地）

- **范围与假设**。让要求审核与交付的引用信息一致，区分引用是否可追溯和正文是否充分。将 Markdown 链接与网页交互分开验证。按任务规模减少重复取证并加强步骤、对象与条件的审核。历史交付只认任务所绑定的版本，原文不可用时保留只读正文入口。
- **固定判据**。用独立样本检查真实题录与伪造编号、缺少来源、语义错配、相同与不同证据、旧进度兼容、历史文件可用与不可用、原版与片段降级。保留全部质量门、归属检查及原始评测，不手工改写报告。改前基线和继承差异见 `artifacts/local-snapshots/acceptance-repairs-20261215/`，回退仅按本轮差异处理。

### 线上首轮验收（2026-12-15，完整交付未通过）

- **版本和范围**。`566f24d` 对应快照 `697e5c5a05e9`。复核远端、归档与线上容器，1,168 项源码逐字节匹配 Git，896 项运行文件匹配发布清单。登录、六个主页面、命令面板、历史任务点击、引文面板和刷新重连可用。首次历史链接探针误选隐藏元素超时，改用可见任务链接通过。没有重启生产服务或修改配置。
- **一条独立样本**。按 `frozen.json` 只提交一次嵌套交叉验证调研，轻量快速检索，任务 `816dcdb8` 在尝试 1 内记录两次写作，耗时 1,262.77 秒，状态 `needs_review`。39 次模型请求成功，共 624,638 token，无实际金额数据。早版 `2bfc4f890698` 和完成记录指向的 `f5a39c503982` 都只有未通过验收的 Markdown。前者的正文证据与用户要求两项失败，后者的正文证据通过，用户要求仍失败。HTML、Word、PDF 被内容审核阻断。未人工改稿、重提、恢复或重试格式。
- **审核与输出**。93 条证据逐字匹配，89 条语义支持、4 条未做语义检查。正文 25 处引用均能映射到结构化支持记录，Markdown 中有 10 项参考文献，其中 5 项在文献表内带链接或 DOI。审核理由却报告缺少参考文献表。使用该版本 `coverage_review.regions()` 回放原报告，9 个区域均未包含参考来源章节。`publish.py` 在交付时另行排入题录。独立 CommonMark 渲染还发现 25 个文内引用链接没有对应的目标。不能据此认定所有题录完整或所有陈述正确。
- **历史兼容和恢复边界**。两项旧任务的完成版本共 8 个文件可读，大小和 SHA-256 匹配。按当前版本查询均为 `delivery_unpublished`，页面同时显示已生成与暂不可用。另有一项旧上传原文标记为 PDF 可用，读取返回 404，仍有 12 个非空正文片段。未重新生成历史文件。独立的 SQLite 双进程合成图在第一步提交后异常退出，第二进程重新领取，仅执行余下步骤。另有 6 个受控回归通过。线上只验证了浏览器重连，未在生产环境模拟进程崩溃。
- **留证**。本地 `artifacts/releases/frontend-apple-20261215/online-signed-in/acceptance-result.json` 汇总了冻结输入、状态时间线、用量、交付版本、引文检查和恢复记录的哈希。首次检测环境缺 pytest、首轮模拟脚本初始化受阻的记录保留在 `local-recovery/`。单个真实样本不代表总体成功率。

### 前端 Apple HIG × 黛墨赤陶设计体系与全站交互升级（2026-12-15，已推送 `566f24d` 并在 Aliyun 上线）

- **用户裁决与目标**。按用户确认的参考样例与明确并行子代理授权，将前端设计系统统一升级为 **Apple HIG × 黛墨赤陶** 双主题体系，正式替代旧版三色温（清退 `sepia` 暖羊皮，旧 `localStorage` 中 `'sepia'` 无闪烁平滑迁移至 `'light'`）、旧版实底通栏顶栏（改为 36px 悬浮液态玻璃三气泡外壳，仍保留 `header.editorial-masthead` 语义与无障碍契约）以及旧版古文骈句（改为全站当代科学哲思文案，按钮与状态保持直白）。后端接口、审核语义、权限隔离、打印预览与既有未提交修改全部保持不变。
- **核心改动范围**（严格限定 `frontend/`，由 9 个无文件重叠并行子代理分三批实施）：
  - **底座与双主题**：`tokens.css`（亮色白瓷 `#F2F2F5/#E9E9ED/#FFFFFF/#1D1D1F` + 赤陶 `#C04328`、暗色暖炭 `#131210/#171614/#1D1C1A/#F5F5F7` + 暖赤陶 `#E57A60`、精粹现代无衬线与 `15.5px/1.84` 标准标尺、B 方案微斜棱与 Liquid Glass 令牌）、`base.css`（48px 工程蓝图细格 + 96px 十字准星背景层、打印自动关闭、`apple-reveal` 错峰渐现）、`surfaces.css` / `primitives.css`（微斜棱陶瓷浮面、`.specular-card` 1px 指针镜面棱光、`.liquid-pill`、Apple Segmented、三级引文胶囊与 Quick Look 微镜）、`public/theme-init.js`、`lib/theme.ts`、`ThemeSwitch.tsx`、`useReaderOptics.ts`、新增 `hooks/useSpecularRim.ts`、`lib/pageVoice.ts`、`OpticalMark.tsx`、`WelcomePage.tsx` / `welcome.css`。
  - **悬浮液态外壳与首页**：`App.tsx` / `shell.css`（36px 液态玻璃三气泡外壳、弹簧水滴滑块主导航、全局 `Ctrl/⌘+K` 快捷键）、新增 `components/DynamicResearchIsland.tsx`（36px 同色系液态玻璃灵动研究气泡与 SVG 进度环）与 `components/CommandPalette.tsx`（懒加载 Apple Spotlight 全局命令面板）、`NewResearchPage.tsx` / `TaskTemplatePicker.tsx` / `composer.css`（弹性 Segmented 立题舱 + Apple Bento 三联示例瓷砖）。
  - **报告精读台与全站统一**：`RunPage.tsx` / `ReportView.tsx` / `run-stage.css`（B+1 三海拔瘦身、基于真实核验结果的三级引文胶囊 `is-corroborated`/`is-single`/`is-conflict`、140ms Quick Look 悬停微镜、划词追问气泡、左右栏收折与 320/420px 调宽、底端悬浮液态阅读控制条、`[`/`]` 冲突跳读与 `f` 沉浸精读）；`QaPage` / `ReaderPage` / `HistoryPage` / `LibraryPage` / `AgentSquarePage` / `SettingsPage` 及对应 `dialogue / reader-* / reading-map / archive / studio` 样式全站对齐并系统清理重复与死规则。
- **验证与实测结果**。
  - 首轮受控 Playwright 浏览器回归捕获 `390px / 320px` 下 `.run-next li` 缺少 `grid-template-columns: minmax(0, 1fr); min-width: 0;` 导致长定位按钮轻微撑宽卡片，已在 `run-stage.css` 修复并复验通过。
  - 最终全量门禁：**`npm run lint` 零错误**；**`npm run build`（`tsc --noEmit && vite build`）通过**；**`npm run check:bundle` 通过**（`initialBytes: 403,117 B`，`initialGzipBytes: 127,844 B`，`initialCssGzipBytes: 16,611 B`，`cssGzipBytes: 68,715 B ≤ 69,632 B`，低于改前基线 `68,874 B`）；**`npm run test:browser:check` 零错误**；**`npm run test` 全量 107 / 107 文件、898 / 898 用例通过**；**12 份受控 Playwright 浏览器测试合计 97 / 97 通过**（含 `1504`–`320px` 亮/暗双主题、零导航溢出、旧 `sepia` 迁移、立题舱、工作台、问答、下一步卡片与双栏 PDF 精读）。
  - **深度审计后闭环修复与二轮上线（`6c03872`，镜像 `snapshot-65fa6dbda9b9`）**：针对 4 路并行代码与多视口 Chromium 审计识别的 `RV-01`–`RV-12` 及 `P2/P3` 问题，分 3 路无重叠子代理实施修复（`apple-reveal` 改为 `filter: none` + Portal 悬停/划词气泡、`CitationOccurrence` 句级作用域与 `verified`/语义门禁、`seedQaDraft`、`useEvidenceFocus` 白名单、`/library?project=` 联动、`useFocusTrap` 排除 `tabIndex=-1` 与 `⌘K` 互斥、`@layer views` 抽屉作用域隔离、顶栏渐隐防漏字遮罩、`useSpecularRim` 单例、`/agents` 矩阵防重叠、`/qa` 零多余滚动、`/welcome` 48px 蓝图网格与 Bento 方法论卡统一、15 个死令牌与死原语清理），并保持 `RunPage.tsx` 工作区 4 处并行继承改动不变。门禁复验：`lint`/`tsc`/`test:browser:check` 0 错，`check:bundle` 通过（`cssGzipBytes: 69,028 B ≤ 69,632 B`），Vitest `109/109` 文件 `938/938` 通过，Playwright `97/97` 与 Chromium 多视口探针全通过；已纯净推送并在阿里云完成隔离快照上线与公网 `12/12` 资源 SHA-256 校验（证据 `artifacts/releases/frontend-apple-audit-20261215/`）。
  - **`/welcome` 掀幕零闪回与首页预挂载三轮上线（`88555ad`，镜像 `snapshot-2b435e59464a`）**：定位并修复从 `/welcome` 上拉进入工作台时短暂闪回遮屏与卡顿的三重根因——`WelcomePage.tsx` 正式掀幕后保持 `leaving = true` 锁定 `.is-leaving` 在屏外直至卸载（仅访客 `reveal=false` 复位）、`App.tsx` 以 `dismissedWelcomeKey` 在 `finishIntro` 提交帧同步关闭 `showIntro` 并立即预取 `'home'` 分包（同步高亮工作台导航、并对 `reader` 限制 `/welcome` 工作台渲染）、`main.tsx` 为 `/welcome` 挂载 `lazyPage('home')`。`eslint`/`test:browser:check` 0 错，Vitest `109/109` 文件 `939/939` 通过，`check:bundle` 通过（`cssGzipBytes: 69,028 B`），Playwright `controlled-theme-sepia.spec.ts` 5/5 通过（含 `rAF` 逐帧单调性校验）；已纯净推送并在阿里云完成隔离构建上线与公网 `13/13` 资源 SHA-256 逐字节匹配（证据 `artifacts/releases/frontend-welcome-curtain-20261215/`）。
- **未验证范围与回退**。本批为纯本地前端改动，未触碰后端代码、数据库、真实模型评测或生产部署；回退仅需针对 `frontend/` 下本批触及文件与新增组件/测试按差异撤回，不动任何继承修改。

### 编排发布状态（2026-12-15）

- `b606b82` 已推送并于 01:39 在 Aliyun 上线为 `7d4e8b0a1d16`。首次误用工作区打包，纠正后按 Git、上版静态产物、断网镜像与在运行容器逐项复核。差异、重试及备份见[发布记录](RELEASE.md)。
- 隔离回归 556 通过，本机 PostgreSQL 16 仓储回归 28 通过。部署及合成检查已完成。真实任务的中断恢复与报告质量仍待实际验收。并行前端改版和其他未提交改动不在最终发布范围内。

### 编排分层与断点一致性（2026-12-14，本地）

- **主线与假设**。内置流程和外部依赖图均由 `WorkflowEngine` 负责执行。编译层给出步骤身份，调度层决定下一步，运行时记录每次尝试，计划投影层按节点汇总最新记录，持久化层保存同一时刻的状态和产物。将身份解析与状态汇总集中起来，应能避免重试和并行乱序使未启动步骤被标为完成。图中节点主动让出时，另验同批成功分支在恢复时能否复用。
- **范围与判据**。先核对 `planner_runtime.py`、`orchestrator.py` 及规划测试，再对照 `workflow.py` 与图调度测试。验证未启动步骤保持待执行、节点只认最新记录、嵌套步骤隔离、旧计划兼容、部分结果归属、让出恢复只补未完成节点和租约保护。保留工作流定义、提示、质量门限、输入、旧检查点和模型调用策略。`artifacts/local-snapshots/orchestration-20261214-1427/` 保存改前副本、差异、复现与冻结的 23 文件清单。回退仅对照副本反向应用本批差异。
- **调度层拆分**。`orchestration/dispatch.py` 只计算就绪顺序、依赖范围、汇合条件和恢复后的待执行节点。`workflow.py` 持有异步任务、证据检查、黑板合并和检查点。用 `tests/test_graph_dispatch.py` 直接验证调度决策，再以原图引擎测试核对行为一致性。拆分前的工作区副本在上述目录的 `before-dispatch/`。
- **恢复绑定验证**。在 `before-recovery/` 保留拆分后的代码副本。两次受控运行均复现 `any/all` 任务恢复后上游已变为完整输入、成功后继仍是部分结果。独立核对 `orchestration/graph_recovery.py`、`dispatch.py` 和 `workflow.py` 的恢复边界。假设用成功后继实际依赖的已结算尝试固定本次输入，可使连续执行和多次恢复的结果与降级标志一致。仅有失败且未被成功后继采用、条件跳过及严格汇合的失败仍按原规则重试。验证缺少增量与合法空增量、旧检查点的区别，保留模型调用和文件复用约束。
- **计划状态与输出归属**。`status-probe-before.json` 复现两种提前完成。第一步重试成功后，第二步还没启动就已显示完成。把汇合节点写在外部计划首位时，首个分支一完成就会把汇合节点标成完成。现在 `orchestration/projection.py` 为同步和检查点保存提供同一套匹配规则，先用编译映射，再按内置节点标识匹配。仅完全没有身份信息的旧计划沿用位置。重复尝试取最新记录，嵌套和辅助步骤不占已绑定的顶层位置。工作流名称、节点集合与计划绑定一致时，按执行历史纠正可追溯的位置误配。`planner_runtime.py` 保留公开入口，`orchestrator.py` 负责产物和计划的保存。
- **调度与让出**。`GraphSchedule` 按可用名额和依赖就绪顺序派发，合并同源边的完成计数，仍逐边判断激活条件。`WorkflowEngine` 统一处理线性与图步骤异常，主动让出沿用 `RETRYING`，不新增持久化状态。检查点或队列探针返回后，先收集已结束的分支。出现让出时停止新派发，保存已启动分支的已提交结果，丢弃未提交草稿。取消、丢租和实际异常仍能中断等待。测试覆盖检查点写入时让出、同批中断与成功兄弟只执行一次。
- **中断恢复的复用范围**。`partial-dependency-resume-probe.json` 记录拆分前后同一反例。允许部分依赖的后继成功后，原先重试上游会让汇合节点同时读到新上游与旧后继，并丢失降级提示。`graph_recovery.py` 根据图的祖先范围、最新尝试在历史中的顺序和已提交增量选择可复用状态。成功后继及其更早的已结算失败祖先均有增量时，将两者一起复用，保留失败与降级事实。没有成功后继绑定的失败仍可重试，条件跳过会重判。`tests/test_graph_recovery.py` 用连续两次中断和不中断作对照，并覆盖严格汇合、无关分支与后发失败。来源记录表明成功节点应有增量但增量缺失时，在派发前报错。合法空增量可复用，普通跳过不会带入旧尝试的增量。
- **首次结果与修正**。投影初测 4 失败、3 通过，其中 3 项夹具漏传 `StepRun.kind`。修正夹具后 3 失败、4 通过，修复后相关 57 项通过。让出初测 3 失败、1 通过、5 未选，修复后相关 73 项通过。检查点竞态和状态初测 4 失败、14 通过，修复后相关 86 项通过。独立调度初测 2 失败、5 通过，原因是夹具固定让第二条边为假。首次日志被复跑覆盖，首轮结果留在核对记录，`graph-dispatch-fixture-repro.json` 为原回调的派生复现。修正后 7 项通过，加入真假条件和中断类型后 11 项通过。恢复初测 3 失败、13 通过，修复后相关 78 项通过。增量过滤初测 1 失败、6 通过，修正后纳入最终补充组。类型推断范围过窄及新增测试换行问题已修复。各阶段数字有重叠，不累计。
- **绑定改动前的本地回归**。用 `python -m pytest -q -m "not pg" --tb=short` 运行 `tests.json` 的 23 个文件，改前 267 项通过。加入 12 项回归后，调度拆分前后及恢复范围修正后各 279 项通过。另 6 个文件覆盖独立调度、恢复、子问题调度、两类任务链与旧引文恢复，共 78 项通过。降级事件和状态展示另 4 项通过。见 `frozen-recovery-final.log`、`extra-recovery-final.log`、`state-consumers.log`。独立的 144 种计划声明与完成顺序共 576 个状态，两个投影入口均无差异，见 `permutations-recovery-final.json`。`ruff check` 通过，`mypy deep_research` 313 个源文件通过。格式检查 9 个文件通过，`workflow.py` 和 `orchestrator.py` 原有格式差异逐行相同，见 `inherited-format-recovery-final.json`。本批 `git diff --check` 通过。
- **兼容与剩余范围**。未改意图或质量门限、提示词、模型配置与数据库结构。无图日志的旧检查点继续以已有黑板为基线。早期日志若同时缺少增量和对应来源记录，现有数据无法区分基线已包含输出与记录丢失，未据此自动重放。图的状态合并与异步执行仍在引擎内。交付缓存的旧审核指纹另留在原工作范围外。本地使用替身，未做真实模型、科研质量、生产数据库或服务器验证。回退时按 `before.json`、原工作区副本和分阶段副本逐项逆向撤回对应改动，仅对本批新增的模块及测试核对归属后处理，保留历史记录。
- **增量的尝试标识**。`before-binding/` 保留严格检查试验时的工作区。当时的 45 项局部检查尚未覆盖旧基线再次中断。假设用现有 `StepRun.id` 标记本次提交的增量，可在同一节点前后出现不同成功尝试时识别错配。先测无图日志升级、早期 v1 升级、增量及来源同时丢失、尝试错配，再检查已有图日志仍可恢复，旧快照不就地修改。
- **绑定改动结果**。`attempt-binding-red.log` 初测 3 失败、9 通过。要求每个成功节点都有增量会误拦旧版基线和无日志升级后再次中断的任务，同时无法识别旧输出配上同名节点的新成功记录。现有 v1 图日志新增可选的 `delta_attempts`，按节点保存产生增量的 `StepRun.id`。`graph_recovery.py` 在图派发前核对复用范围内的执行标识和增量。标识错配或有来源记录却缺失增量时明确报错。没有标识的早期 v1 保留原读取路径，旧基线再次恢复、旧增量升级、合法空增量均有覆盖。无标识的历史输出仍无法追溯证明具体尝试，未改旧快照或数据库表。
- **本轮最终结果**。`attempt-binding-focused.log` 的 50 项通过。将冻结清单及前述补充组一起运行，含新增的 5 项恢复检查，`attempt-binding-regression.log` 单次 **366 项通过**。随后只调整 `execute_node` 函数签名换行，`binding-verified-format.json` 核对改前后语法树相同。11 个文件的 Ruff 代码检查通过，313 个源文件的 mypy 检查通过。格式检查仍为 9 个文件通过、2 个存在原有差异，已对照本轮开始时的副本逐行核验。读取与写入未连接实验室服务器，未发布或创建镜像。

- **恢复检查与分层续作**。`before-continuation/` 保存接手时的副本。先在 `graph_recovery.py`、`workflow.py`、`tests/test_graph_recovery.py` 区分已有提交的证据和仍可读取的增量。验证已提交前驱缺失数据须在派发前拒绝，无提交的失败仍可重试，旧基线可复用。再独立拆出黑板的增量合并与图日志读写，保留拓扑归并、分支输入隔离、检查点格式、模型及异常策略。以调度和恢复测试、独立输入对照及冻结回归清单验证各批，按阶段副本只反向撤回该批差异。

- **失败祖先的恢复核对**。`missing-failure-red.log` 首次两项失败，缺失增量的失败祖先被重跑。扩大到所有历史失败又让无提交证据的祖先退出重试，`missing-failure-intermediate.log` 为 1 失败、13 通过。接续时恢复曾被临时放宽的原断言，`continuation-intermediate.log` 仍有 1 失败、15 通过。现在按增量、序列来源或尝试编号的并集识别提交，按最新尝试、先后顺序和依赖范围选点，再核对载荷。补测早先失败后来成功的旧基线与一次性历史输入。`continuation-recovery.log` 为 54 项通过，`continuation-before-state.log` 合并 370 项通过。
- **图状态层**。`orchestration/graph_checkpoint.py` 将节点增量、尝试和来源放进同一条记录，读写原 v1 结构。`orchestration/blackboard.py` 处理依赖输入、按拓扑合并、修复记录及运行级状态。`before-state/` 保存拆前副本。`tests/test_graph_state.py` 预先固定三条分支的全部六种完成顺序和两种日志，检查结果与反思编辑、分支隔离、运行控制状态与让出复用。`parallel-state-before.log` 拆前 12 项通过，`parallel-state-after.log` 拆后含这组的 100 项通过。`state-mypy-first.log` 为 315 文件通过，首次 Ruff 检查两个新增行超宽。`after-state/` 保留下一批之前的副本。接下来验证来源数量相同但归属错误和无效图日志是否会导致恢复读取错误产物，再把任务启动与回收从引擎分出，独立校验取消、丢租与让出。保持旧日志兼容，回退按各批快照反向核对。

- **来源与异步边界**。`state-origins-red.log` 初测 4 失败、13 通过。恢复时按祖先范围重建已有结果的编辑位置，拒绝错指兄弟分支、来源字段损坏和结构无效的日志，保留早期无记录的升级路径。`state-origins-focused.log` 119 项通过。`async-parent-red.log` 2 失败、3 通过，线性和图父流程的检查点均出现子图定义。现由父任务在可恢复的外层边界处理队列时间片，长子图可能延长等待。`orchestration/graph_execution.py` 接管启动、回收、并发与让出，每条在途记录保留对应输入和候选。`WorkflowEngine` 在检查点写入时生成图日志。`before-async/` 和 `before-driver/` 保存改前副本。`async-before-extraction.log`、`async-after-extraction.log` 同组均 98 通过，`driver-drain-first.log` 7 项通过，覆盖父取消与快速失败。`driver-combined-regression.log` 合并 394 通过。16 个文件 Ruff 检查通过，316 个源文件 mypy 通过。`driver-verified-format.json` 对照 2 个既有文件的格式差异逐行一致，另 14 个文件格式通过。
- **多团队让出验证**。`before-team/` 保存本地副本。假设主动让出需传到外层调度，按父步骤与子任务输入保存完成进度，可避免对子团队残缺结果提前汇总和恢复时重复执行。仅检查 `workflow.py`、团队进度模块及团队测试。固定图和线性父任务、连续让出、汇总中断、身份错配、正常完成及失败隔离。保留工作流、共享并发、核验与角色配置，回退只按该批差异处理。

- **多团队中断与复用**。`team-baseline.log` 旧测试 8 通过。`team-recovery-red.log` 首轮 11 失败、3 通过。子团队让出及托管资源等待均被当作普通失败，汇总中断会再次执行已经结束的团队。`orchestration/team_progress.py` 将每个父节点的子任务顺序、输入、已提交步骤与核验结果保存在根检查点可选的 `_team_state` 字段，运行与流程摘要校验通过后才复用。普通失败仍隔离，主动让出等待已启动的兄弟，丢租、取消和不可重放错误会回收兄弟。`workflow.py` 管理步骤调用、结果核验与父层投递。核验未完成时用未改动的团队结果再核验，核验完成后只续汇总。成功后清除对应记录。旧检查点没有团队记录时沿用原调度。只在已有根检查点边界保存，未增加子团队直写仓储的入口。
- **团队验证**。`team-integrated-first.log` 22 通过。`team-concurrent-first.log` 2 失败、19 通过，其中并行图样本缺少连接，补入共同后继后 `team-concurrent-fixture.log` 仍有 1 失败、20 通过。修复子任务声明损坏时的错误隔离后，`team-concurrent-focused.log` 62 通过。`tests/test_team_recovery.py` 覆盖连续让出、同名团队、取消、汇总重试和并行父任务中途快照。`team-worker-first.log` 另有内存仓储与 SQLite 内存库共 4 通过、21 未选，内置 `teams` 与 `monitoring` 经本机 `RunExecutor` 重新领取，计划暂停时仍在运行，恢复后只执行剩余角色。首轮 Ruff 的 6 处行宽与导入问题已修正，新增文件格式和 317 个源文件的 mypy 通过。受控替身未验证真实供应商或 PostgreSQL。
- **父流程生命周期核对**。`before-lifecycle/` 保存团队改动后的工作区副本。线性与图执行的启动、终态和清理分散，时间片让出可能重复保存同一状态。检查 `workflow.py`、`orchestration/graph_execution.py` 和生命周期测试。预先固定阶段写入次数、终态输出、丢租与取消、角色主动让出和嵌套隔离。先记录反例，再收拢根边界，保留角色、队列探针、恢复选点及持久格式。回退限于本阶段差异。

- **父流程验证**。`lifecycle-red.log` 2 失败、10 通过。线性和图在时间片结束时都重复投递相同的成功步骤。`WorkflowEngine._lifecycle` 统一根流程启动、报告要求、终态及清理，子流程不投递终态。线性仅在角色主动让出时额外保存。图在已有本轮阶段快照时复用，恢复后尚未派发时仍保存首个边界。`lifecycle-first.log` 108 通过，两个 SQLite 内存夹具分别出现主键和外键错误。`team-sqlite-isolation.json` 独立小表复现单连接读会话退出时撤销另一写会话未提交的删除，未逐语句还原两次异常。新增队列测试改用独立的临时 SQLite 文件，保留内存仓储及所有断言，生产仓储未改。补充恢复后首次派发前的让出检查，`lifecycle-isolated.log` 111 通过。`team-lifecycle-regression.log` 组合首测 439 通过、1 个 SSE 重新订阅用例超时。`team-sse-isolated.log` 该例单跑通过，原因未确定。
- **并行进度核对**。`before-progress-join/` 保留改前文件。`team-progress-join-red.log` 复现中间快照有两个团队的研究结果却只有一条进度摘要。检查 `orchestration/blackboard.py`、`orchestration/team_progress.py`、`workflow.py` 及团队测试。仅合并既有规则认可的持久化摘要，核对两份交错快照和恢复后均保留完整摘要，不提前合并草稿。按该批差异回退。

- **本轮合并结果**。根流程保存时将尚在汇总的团队已提交的进度摘要并入黑板。`team-progress-join-focused.log` 62 项通过。`team-progress-join-regression.log` 用 `python -m pytest -q -m "not pg" --tb=short` 运行 `tests.json` 和 `team-lifecycle-extra.json` 的原组合，**440 项通过**。前一次组合中的 SSE 超时未再次出现，保留首测失败，未改 SSE 及其测试。`team-permutations.jsonl` 固定两种父流程、三团队全部六种结束顺序、八种让出子集和汇总是否中断，192 种组合均符合声明顺序与角色执行次数，经历 264 次序列化恢复。不同检查之间有重叠，不累计为成功数。`team-progress-join-static.log` 六个 Python 文件 Ruff 检查通过，新增和已拆分的五个文件格式通过，`workflow.py` 原有 59 行格式差异逐行一致，mypy 检查 317 个源文件通过。只在本机做受控验证，未用真实模型、生产库、服务器或镜像。复用以已写入根检查点的状态为准，进程在下一检查点前突然退出的在途工作未验证。

- **团队日志的尝试归属**。`before-team-attempts/` 保存工作区副本。验证 `orchestration/team_progress.py` 的父节点记录是否会接受同一运行前一次让出的团队快照。`tests/test_team_recovery.py` 以子任务、汇总连续两次中断的原件与交叉错配对照，合规快照保持可恢复，错误归属须在派发前识别。回退仅涉及本批进度模块与测试。

- **团队尝试归属结果**。`team-attempt-red.log` 首次 6 失败、25 未选。`TeamJournal` 保存的 v2 摘要纳入按执行顺序排列的步骤标识、所属节点、角色、类型、步骤尝试次数和状态。运行级重领计数、冷却和时钟不影响复用。缺少团队日志的旧任务沿用原路径，明确声明 v1 的日志按原摘要读取，下一次保存进度时升级。旧格式自身无法证明尝试归属。`team-attempt-first.log` 11 通过、20 未选。补测旧版升级、损坏的历史和版本后 `team-attempt-focused.log` 86 通过。缩短一处新增测试名后，`team-attempt-regression.log` 原组合单次 **456 通过**。`team-attempt-static.log` 两个文件 Ruff 与格式、317 个源文件 mypy 及 Git 空白检查通过。
- **后继已经采用的输入**。`before-dependent-recovery/` 保存本批工作区副本。假设线性成功后继和中断中的团队记录也会固定已隔离失败的上游输入。用 `tests/test_dependency_recovery.py` 对照不中断和多次恢复后的输入、执行次数、降级事实与原快照。检查 `workflow.py`、`orchestration/dispatch.py`、`graph_recovery.py` 与 `team_progress.py` 的恢复选点边界。保留无后继提交的失败重试、无关分支、条件跳过重判、旧快照和原有状态协议。回退限该批实际差异。

- **依赖恢复结果**。`tests/test_dependency_recovery.py` 首次 5 失败、4 通过。线性后继已用部分输入完成，上游却在恢复时重跑成功，留下相互矛盾的两份数据。团队恢复时同一问题触发输入校验。期间曾临时移出四个团队反例，三文件 37 通过未覆盖它们。恢复全部原断言后 `dependent-recovery-interim.log` 为 4 失败、5 通过。现在 `dispatch.py` 按声明顺序和最新尝试在历史中的位置逆序选择线性复用步骤，`graph_recovery.py` 只保留已有提交证据的相关失败祖先。`TeamJournal` 提供已绑定输入的父节点集合，父节点仍须恢复执行。`dependent-recovery-first.log` 67 通过。补测失效成功、后发失败和增量损坏后 `dependent-recovery-regression.log` 单次 **472 通过**。`dependency-orders.jsonl` 独立构造 2,058 组执行历史，线性与单链图在约定输入下均与逐对比对结果一致。六文件 Ruff、五文件格式、317 个源文件类型和空白检查通过，`workflow.py` 继承的 59 行格式差异逐行相同。结果限本机受控场景。
- **检查点投递与运行状态隔离**。`before-checkpoint-delivery/` 保存本批副本。检查 `workflow.py` 的保存回调、`orchestration/runtime.py` 的运行记录和 `orchestrator.py` 里的规划器回写。假设回调保留的线性阶段或终态对象会随运行继续而改变。先以 `tests/test_workflow_lifecycle.py` 保留原对象并逐阶段对照，核对已有规划器清单、计划、团队让出、租约与取消测试。保持原检查点格式、事件时序和写入次数。按本批差异回退。

- **检查点投递结果**。`checkpoint-delivery-red.log` 首次 4 失败、13 未选。保存方保留的线性阶段和终态对象会随运行改变，保存方改动也能进入下一步。隔离后 `checkpoint-delivery-first.log` 为 88 通过。`tests/test_planner_driven_runtime.py` 的首次和第二次拒写另有 2 失败、2 未选，见 `planner-delivery-red.log`。现在引擎给保存方独立的运行副本，规划器在副本上更新计划和产物清单，保存及事件刷新返回后才向运行检查点和黑板分别回传。成功终态允许另存后续检查点，不新增阶段事件。`planner-delivery-first.log` 为 102 通过。补充确认回写和让出保护后，上一会话的 `checkpoint-delivery-focused.log` 正常退出，66 通过、16 未选。`checkpoint-delivery-regression.log` 原组合 **481 通过**。首轮静态检查各有一处新增行宽问题，修正后 `checkpoint-delivery-static.log` 十文件 Ruff、八文件格式、317 源文件类型及空白检查通过，`workflow.py` 和 `orchestrator.py` 原有 59 行、53 行格式差异逐行相同。各组重叠。文件写入仍先于仓储确认，未实现跨介质事务。修订摘要与仅保存进度的路径另验。
- **图中规划状态的归属**。`before-graph-projection/` 保留改前工作区。假设图的重建会还原基线中的初始计划，使缺少独立交接日志的后继读到旧状态。核对 `orchestration/blackboard.py`、`orchestration/projection.py`、`planner_runtime.py` 与 `tests/test_graph_state.py`。预先固定依赖交接、连续与序列化恢复、乱序重建、旧增量和业务输入隔离。保留编译所用基线、旧检查点、角色调用和原有公开常量。回退只针对本批差异。

- **图中规划状态结果**。`graph-projection-red.log` 的 4 项反例全部失败、17 项未选：后继在无独立单步日志时读到 `pending`，晚到的分支还能覆盖已确认的计划、产物清单和工作区标识。`projection.py` 现在是三项运行级 scratch 键的唯一常量来源；`GraphBlackboard` 将它们视为根级控制状态，每次新分支从当前根快照读取，不再记录分支局部修改。`graph-projection-first.log` 聚焦及受影响测试 91 项通过；扩展 `graph-projection-regression.log` **485 项通过**。`graph-projection-static.log` 四文件 Ruff/格式、317 个源文件 mypy、尾随空白及 diff 检查通过。保留图业务输入和序列增量隔离，旧图日志仍可恢复。结果限本机受控替身。

- **修订拒写时的运行摘要归属**。`before-repair-output/` 保存当前工作区副本。假设交付修订的 `save_repair` 在仓储确认前改写 `WorkflowRun.output` 或检查点，会让进程内恢复读取未确认状态。保留正文、交付判定、格式重试和派生工件契约，只调整候选状态提交顺序。`repair-output-red.log` 原反例 1 失败、10 未选；改为候选 output，在 `save_completed_state` 和无正文变化的进度路径中均在保存成功后提交，`repair-output-first4.log` 通过 1 项，`repair-output-progress-first.log` 通过 2 项。`repair-output-focused.log` 68 通过、16 未选；与冻结编排和交付仓储组合的 `repair-output-regression.log` **529 通过**。`ruff`、mypy 317 源文件、diff 和继承格式差异均通过。拒写仍可能留下已写入的外部派生文件，未宣称跨介质原子提交。回退按该目录副本和本批差异进行。

- **验证过程补记**。修订保存的 `repair-output-first.log` 因导入问题 3 失败，`first2` 回调不接收新参数，1 失败、2 通过。`first3` 把首次终态当作唯一确认记录，1 失败。中间已有进度被仓储接受，故 `first4` 改为比对上一次计算的摘要。后续将直接与仓储记录比对。`repair-output-regression.log` 另有 16 未选。20:44 至 20:55、20:57 至 21:22 和 21:41 至 22:06 的核对间隔超过十分钟，保留原时间和失败记录。
- **动态子流程初测**。`before-compose-recovery/` 保留最初的 `workflow.py`、`tests/test_compose.py`。`compose-recovery-red.log` 的生成流程缺终端，实际回退到内置 deep。补全终端的 `compose-recovery-red2.log` 仍有 1 失败、5 未选，协调器和已完成的规划器在恢复时都执行了两次。`compose-recovery-first.log` 仍重跑，`first2` 恢复被深度检查跳过，`first3` 线性恢复通过。`compose-recovery-focused.log` 7 通过。组合 `compose-recovery-regression.log` 显示 512 通过，重复指定了生命周期文件，不用作独立用例总数。
- **动态子流程的提交边界**。`before-compose-journal/` 保存线性试验版本、文件摘要与新文件清单。假设直接发布子黑板会提前暴露结果，在图调度中又会随未结算分支丢失。拟在 `orchestration/` 内隔离各父节点的生成定义、已完成前缀和重规划轮次，与团队共用嵌套进度边界。引擎仍负责角色调用，根流程仍是唯一检查点投递方。用 `tests/test_compose_recovery.py` 对照线性与图、丢租及资源等待、连续中断、上游隔离失败、非法流程回退、并行父节点和旧检查点。保留深度限制、已有角色及验证规则，按本批差异回退。组合按清单去重。
- **图父流程动态子流程验证结果**。新增图父流程的动态 `compose` 恢复边界：子流程生成定义、已提交前缀和连续让出状态保存在所属节点的图日志 `pending_compose` 中，不进入根黑板或兄弟分支；外层节点成功结算后才按普通节点增量发布。连续两次让出会基于同一原始输入扩展增量，恢复不重新调用 Coordinator/已完成 Planner；并行父节点的 pending 状态按节点隔离，已完成兄弟结果不被覆盖。旧 v1 图日志无该字段时仍按原路径读取。
- **本轮验证**。新增 `tests/test_compose.py` 的图恢复、连续让出和并行隔离回归；`python -m pytest -q -m "not pg" tests/test_compose.py tests/test_graph_execution.py tests/test_workflow_lifecycle.py tests/test_graph_state.py tests/test_graph_recovery.py tests/test_graph_dispatch.py --tb=short`：**85 passed**。5 个触及文件 Ruff check/format、`mypy deep_research`（317 个源文件）和 `git diff --check` 通过。验证使用本地替身，未连接服务器、真实模型、生产数据库或部署；回退保留在 `artifacts/local-snapshots/orchestration-20261214-1427/before-nested-graph/`。


### 比较对象的名称与定位边界（2026-12-14，本地继续）

- **验证假设**。澄清与覆盖审核共用型号边界，区分句末标点与型号组成字符。明确的比较清单保留对象名，比较维度和澄清修饰语仍保留在用户要求中。来源链接在原问题及确认选择中均不要求逐字抄到正文。核对段落时只考虑本段与直接标题，防止从其他段落借用名称。
- **固定检查与回退**。`artifacts/local-snapshots/comparison-20261214-1234/` 保存改前代码、差异及独立 16 条 `holdout.json`。用同一批合成位置回执核对预期缺失集合，另用开发测试检查澄清、表格、标题和历史契约。仅改 `intent` 的名称边界、工作台要求和位置审核及其测试，保留输入、来源门和修订策略。按改前副本和差异逐项撤回本批。
- **发布维护另测**。仅在本地为 `scripts/deploy_snapshot_aliyun.py` 及对应测试验证等待参数支持情况。假设检测缺少 `--wait`、`--wait-timeout` 或帮助命令失败时提前退出，可避免无效数据库导出和容器操作。使用模拟命令验证前置失败及既有切换场景，保留线上镜像与数据不变。

### 澄清回答中的多个比较对象（2026-12-14，本地验证）

- **通用问题与假设**。比较问题最多可携带八个用户确认对象。原合成逻辑只取前四项；原句出现任意一个名称时就跳过全部补全，部分回答可能使后续对象丢失；普通子串还会把相邻型号混为一项。假设按用户答案顺序去重并逐项补全缺失的完整名称，可保持进入研究与后续契约的任务范围。
- **实现边界**。范围限于 `deep_research/intent/readiness.py::compose_query` 与 `tests/test_intent_readiness.py`。只做边界感知的专名匹配，保留原问题与共同修饰语；空白和重复答案不引入副本。补入的完整型号不被 2,000 字符限制截成另一个型号；原有修饰语、跳过/空回答语义和长度上限保持不变，不增加模型调用，也不把回答中的实体自行提升为报告要求。
- **预先冻结的独立样本**。`artifacts/local-snapshots/research-quality-20261214-0859/clarification/holdout.json` SHA-256 为 `8807e6169c8105dc2be2a475c5588b87924930d5a339dea47d1fd856bd5126a2`。12 条开发输入之外的合成样本共检查 50 个完整名称和 47 个逐项仅出现一次判据：改前仅 2/12 个样本全部通过；改后 `holdout-after.json` 为 12/12，完整名称与出现次数均通过（50/50、47/47）。保留原始输入、改前结果和修正过程，不根据单份报告调整规则。
- **限制与回退**。冻结样本只证明这些名称边界与合成输入覆盖到的行为，不能证明所有自然语言表达或真实研究质量。改前代码和逐轮结果保存在上述快照；如回退，只撤销本批 `compose_query` 与其测试，不改其他历史修改、报告或样本。

### 明确比较对象的正文证据位置（2026-12-14，本地验证）

- **系统问题与假设**。拆分为多个用户指定对象的比较要求时，各对象都有单独覆盖记录，但原位置检查可能让同一个只谈及一项的段落重复支撑其他对象。假设要求被拆分的显式对象名称出现在所引用正文区域或其标题中，并保留“实质回答”检查，可拒绝错误共用位置而不要求复写来源 URL。
- **实现范围**。改动限定在 `deep_research/workbench/requested_content.py`、`coverage_review.py` 与 `tests/test_requested_content.py`。对被明确拆分的比较对象保留精确名称标记；URL 作为来源定位符排除出正文精确名称要求。只有区域标题/正文包含该对象名称且正文有实质内容，位置才通过。未改写报告、结论、数据或用户输入。
- **首轮失败和修正**。曾把用户给出的 URL 也当作正文必须逐字出现的对象名称，旧工作台回归出现 137 通过、1 失败（`coverage-regression.log`）；失败表现为既有 SurveyWriter 测试多了一次修订。保留该首轮失败，随后仅排除 URL 的 exact-name 检查。`location-first.log` 留下同一无关段落被重复引用的反例，`location-after.log` 留下正反例修复结果；`corpus-and-location.log` 4 项通过，确认明确对象缺失仍被拦截、对象都在实际正文位置时可通过。
- **终检和边界**。`clarification/final-local-close.log` 的冻结本地回归为 441 passed、1 条第三方 `ziamath` 弃用警告；此前同一组合清单的 `combined-final.log` 为 289 passed。独立比较对象输入仍为 12/12。此门只核对命名对象与所选文本位置的绑定和内容非空/实质性，不证明比较结论真实、方法可比或所有模型均能遵循规则。`final-static-current.log` 记录改动文件 Ruff check 通过、`mypy deep_research` 309 个源文件无问题及 `git diff --check` 通过；Ruff format check 仍提示四个文件中原有格式片段，均不在本批修改行内。没有为消除既有格式债扩大格式化范围。

### 阿里云仅保留当前项目镜像（2026-12-14，发布维护）

- **运行状态与实际清理**。按用户要求仅保留当前项目最新版，不创建镜像回退标签。线上当前为 `deep-research-agent:snapshot-8566db757cfc`，Image ID `sha256:990680591c6517d4c758dfbe12d7cfe95854a6a250be4dbf6903dfe2b5dc2a08`。逐项核对 9 个现存容器（包括停止容器）和 Compose 生效镜像引用后，移除确认未被容器引用的 11 个旧项目标签；服务容器身份不变，健康且零重启。可用空间实际增加 46,432,256 字节（约 44.3 MiB）。`artifacts/releases/quality-20261214/20261214T012202679941Z/` 留有 `image-inventory-before.log`、`image-refs-before.log`、`image-retirement.log`、`postflight.log` 与 `public-after-retirement.json`。数据库备份、卷、历史发布目录和本地证据均未删除；无旧镜像可快速回切，这与“只保留最新版”一致，不能把数据库导出当成可启动的旧版 API 镜像。
- **后续发布器改动（仅本地）**。`scripts/deploy_snapshot_aliyun.py` 及 `tests/test_deploy_snapshot_aliyun.py` 停止打 `rollback-*` 标签；先按候选镜像 ID 执行 Compose 切换，再核验实际镜像/标签、`healthy` 与零重启、执行既有合成导出冒烟，并检查全部容器（含停止容器）对上一版镜像的引用；只有标识仍匹配且已无引用时才移除刚替换的旧 snapshot 标签。所有核验前置失败都不删除标签。`image-retention/retention-final.log` 中 14 个 fake-Docker 离线场景通过，范围覆盖活动任务、备份/健康/冒烟失败、镜像身份漂移与停止容器引用；该测试不代表生产切换。
- **未完成的发布验证**。改后的发布脚本尚未用于新生产部署；目标主机的 Docker Compose 版本是否支持 `up --wait` 仍未验证。实际再部署前必须先核对该版本及运行条件；后续构建使用现行运行镜像作为 `--base-image`。本地候选代码没有上传或部署，当前线上仍是前述已验收快照。部署前提缺少时停止，不以离线模拟替代生产兼容性证据。

### 用户长度、数值归属与检索恢复（2026-12-14，本地验证）

- **验证假设与范围**。分三批检验。工作台在 `contract` 中冻结明确的正文长度，可消除写作、修订与交付分级之间的冲突。证据核验在 `support` 中按实际引文检查数值，可发现跨来源漏引。同题查询在 `researcher` 与 `research_progress` 保存已完成结果，可避免恢复时重发。
- **预先固定的判据**。独立样本覆盖目标、上下限、范围、摘要或章节、原材料和旧契约，核对提示、预览、交付与恢复。新数值样本区分单源、分引、合引、遗漏、不同单位、百分比和百分点、计算与公式。检索模拟中断后仅补未完成查询，取消、失败和绑定变化不得误复用。保留模板默认值、事实门、快照、租约和既有进度，不增加无条件模型调用。
- **基线与回退**。见 `artifacts/local-snapshots/research-quality-20261214-0859/`。保留继承修改、原始首稿和首轮失败。按批核对文件差异后仅撤回相应改动。受控回归不代表生产质量或费用。
- **字数规则**。`workbench/body_length.py` 只从指令提取篇幅。`contract.py` 冻结到 `length_rule`，旧契约缺省时序列化不加空键。`writers.py`、`analysis.py`、`gates.py`、`gate_classification.py`、`content_revision.py` 与 `publish.py` 共用该规则。用户明确上下限或区间时越界进入修订，近似目标低于 60% 时阻断，其余偏差建议。原有中文按字、英文按词的近似计数保留。材料和局部长短要求不应替代全篇目标。无法唯一解析时使用模板。幻灯片和导图不使用正文篇幅规则。
- **长度验证**。新增测试首轮 35 项因缺少新字段等失败，接入后 35 项通过。另一批边界测试首轮 7 失败、43 通过，最终长度测试 60 通过。两批独立合成输入首次命中 22/24、17/20，分别暴露动词与逐项限定、材料与转述、区间两端重复单位等问题。修正后同组回归 24/24、20/20。候选 7 模板的要求章节和引用下限未变，5 个正文模板共核对 80 个长度判定。未指定长度的课题调研 300 字仍阻断，明确要求约 300 字且输出 300 字时通过长度检查。
- **数值审核**。`numeric_attribution.py` 与 `support_alignment.py` 逐句核对所选摘录中可识别的显式单位。`support.py` 只给出准入范围内的补引线索，修订后重新核验。既有裸数值、算式与语义审核保留。27 项新增用例，开发首测 10 失败、14 通过，扩展回归 401 通过。另冻 12 条合成引文，两版独立进程分别判对 7 与 12 条，新增识别 5 条单位及相邻引文错配。未给单位、单位换算或实验条件仍需结合语义核对。支持记录版本仍为 9，当前交付指纹版本改为 76，旧版本文件仍能按版本号读取。
- **检索恢复**。`agents/researcher.py`、`research_progress.py` 与 `tools/composite.py` 为多关键词子题保存成功的非空查询和筛选记录。恢复时校验身份与摘要，重新经过来源准入。空结果、取消、普通失败及可识别的组合后端部分失败不作完整查询复用。没有冻结索引的项目资料库保留整题恢复，新记录区分用户、项目与后端。旧整题按原键读取。新用例首测 4 失败、8 通过，扩展回归 238 通过，另增准入与配额 2 项通过。独立相依子题和上轮原场景均实测检索 3 次（含一次取消）、恢复 1 次、再次进入 0 次，抽取分别 1、1、0。原场景由恢复重查两项降至只补一项，来源和研究发现与上一版一致。
- **候选与验证环境**。本地基线 304 通过，写作与交付集成 321 通过，以上各组统计有重叠。`artifacts/releases/quality-20261214/20261214T012202679941Z/` 基于上一版 `2b179db6f386` 隔离 12 个修改和 5 个新增，17 项与工作区逐字节相符。`measurement-*.json`、`length-replay.json`、`pilot-repeat-f743rvbd/verified.json` 保存对照结果。Ruff 检查通过，8 个既有文件的格式差异逐行对照未增加。并行开发时 mypy 初查两处类型错误，修复后工作区 309 个文件、候选 305 个文件通过。首轮隔离收集缺 `eval`，另从 `f00b0ff` 取两份已核对的测试夹具，未改归档。原运行器在 Windows 子进程重复启动测试，已中止该次并保留记录。后续使用主进程保护，分别记录深层路径与短路径结果。

### 研究方法首稿对照与恢复验证（2026-12-14，本地先导评测）

**四组首稿暂不足以证明整体质量提升。** 旧版 `7c8e327f8458` 与方法版 `2b179db6f386` 按同一题目、材料和组装参数分别生成写作请求。两个独立 Codex 会话各接收一个交叉分配的写作包，每包四题。八份首稿均保留，未修稿或重写。每题五项二元判据，事实矛盾另列，重复评分不增加样本量。

| 冻结题目 | 旧版两名盲评员 | 方法版两名盲评员 | 主要观察 |
| --- | --- | --- | --- |
| 加权估计推导 | 5 / 5 | 4 / 5 | 新版配方恒等式正确，未显式列出展开式或完整求导。两人对是否满足第二项有分歧 |
| 雨量方案比较 | 4 / 4 | 5 / 5 | 旧版未建议按统一协议复测，且列出三种方案后又称缺少第三种结果。新版明确建议统一条件复测 |
| 消融归因 | 5 / 5 | 5 / 5 | 均识别训练轮数混杂。另查新版两处将 84% 基线只引至材料 [2]，实际数值在 [1]，此项未列入原量表 |
| 成本简报 | 5 / 5 | 5 / 5 | 均区分用时变化与净成本，保留试点局限及访谈尚未开展的事实 |
| 各自合计（满分 20） | 19 / 19 | 19 / 20 | 两人对 40 项判断中的 39 项一致 |

- **评分过程**。首批评分会话中断，接续评分锁定旧版 19、新版 20，评分员能看到提示中的方法卡。随后误将写作包当成版本，造成复核时后两题稿件与系统提示错配，已排除该轮。按原指派核实 `m` 对应 `packet0`、`n` 对应 `packet1`，旧版为 `m0,m1,n2,n3`，新版为 `n0,n1,m2,m3`。表中采用两名新评分员分别对八份匿名稿的复核，两人只见题目、材料、量表和原稿，顺序相反。原评分、误判记录和更正均保留。
- **输入与成本**。四题系统提示合计从 13,304 增至 15,519 字符，用户消息均合计 3,039 字符。无法确认实际采样参数、生产 token 或费用。两版均把先导脚本的“正文约300字”与 `autoResearch` 模板的“正文不少于约 600 字”同时交给写作者。两版独立合成长度检查均在 300、359 字阻断，360、599 字给建议，600 字通过。未据此改动模板或质量门限。
- **检索与恢复**。两个相依子问题的模拟检索在第二题查询 `beta` 时中断。两版首次均调用检索入口 3 次（含 1 次取消），恢复均复用第一题，第二题重查此前成功的 `alpha` 并完成 `beta`。两题都保存后重新进入研究步骤，均复用两题，检索和抽取各 0 次，替身仍收到 1 次跨来源一致性核验。真实核验缓存的同轮复用和输入变更失效另有模拟传输测试。此结果限于研究步骤，无法推算生产请求数或节省金额。
- **验证与证据**。`.venv` 缺 pytest，改用系统 Python 3.11。两版检索与进度测试各 17 项通过，新版加上方法编排和角色提示共 43 项通过（含前述 17 项）。核验缓存和长度分级另各 17 项通过。原件与结果在本地 `artifacts/method-blind/trial-3ts2ztml/` 的 `scores.json`、`score-attempt-invalid.json`、`scores-reconciled.json`、`masked-review/`、`retrieval-lfh59zc_/verified.json` 与 `length-contract-probe.json`。文档改前副本在 `artifacts/local-snapshots/method-pilot-resume-20261213-235444/`。回退仅撤回本节和更新日期，保留证据及核对记录。
- **待验证**。后续采用独立材料检验逐项数值归属、比较对象完整性及用户长度与模板冲突的处理。若优化中断恢复，需检验同一子问题、来源范围和检索设置下的成功查询复用，避免跨问题复用不同的阅读上下文。本轮未改应用代码、未部署，未做生产模型全链路评测。

### 专项路由与证据交接（2026-12-13，第二批，已与首批一同上线）

- 假设按指令分句、确认选项和组件变动语境选取方法，分开统计全部抽取与准入证据，可减少误选和无依据补检。范围限定为 `method_routing.py`、`method_evidence.py`、`methods.py`、`orchestrator.py` 与对应测试。旧任务沿用原绑定，保持证据规则和外部计划独立。回退依据为 `artifacts/local-snapshots/method-evidence-20261213-2040/`。
- 固定验证中英文排除和转折、隐含消融、材料边界、确认选择、证据去重和佐证策略、实际角色提示、恢复和旧计划。按上版发布清单隔离无关变更。受控样例不能推断科研产物的实际提升。
- 首轮集成三项失败见上述快照 `first.log`。接入后 81 项通过、1 项失败，原因是解释任务按既有意图策略跳过反思。保留该用例验证零轮，另加跨研究请求验证实际反思。路由增测首轮 7 项失败、39 项通过，修复否定清单与后续独立请求的区分后 46 项通过。
- 新专项绑定记录 `method_evidence_version=1`，规划和取证提示随方法卡保存。反思、写作接收准入证据的去重计数，回执保留有限的候选 ID，模板写作沿用原有单篇论文和严格佐证规则。旧绑定及外部计划保持原输入。线索不能证明推导成立、实验可比或消融具有因果解释力。
- `artifacts/releases/method-20261213/20261213T141551341335Z/` 保存白名单差异、候选源码和 `regression.log`。候选 25 个测试文件 **323 passed, 16 deselected**（排除 pg，另有 anyio 断言重写警告）。本地改动文件 Ruff check、mypy 307 个文件及依赖锁通过。阿里云断网容器核对 14 条工作流和 34 个角色步骤，已切换 API 并验证公网和合成导出。回退见 [发布记录](RELEASE.md)。本地未提交，未开展真实模型独立盲评。

### 研究方法编排重构（2026-12-13，首批本地验证记录，后随第二批部署）

- 目标是让实际研究决策、角色输入、取证及成果核对相互对应。基线为 7 个工作台模板映射的 14 条工作流、54 个步骤零显式技能声明。外部计划同一提示仅改变 `skills` 时，内置 Planner 输入不变，PlanExecutor 输入增加 1814 字符。两个目录技能仅引用其一时校验仍通过。
- 首批范围为技能解析、计划投影与编译、角色主请求、分层方法资源、恢复身份和结构化产物观察。假设按角色和用户要求选取专业方法可以改善分析覆盖。保留证据门、来源绑定、历史计划和已有产物，不用结构检查代替科学判断。验证包括多技能消歧、模拟请求对照、模板覆盖、变更失效、分支隔离、正反样本和包资源。真实交付质量另以相同输入、来源和模型的独立盲评检验，首轮与恢复分计。
- 本批基线在 `artifacts/local-snapshots/method-orchestration-20261213-1834/`。回退仅反向应用本批差异，保留先前未提交修改与评测记录。
- 接手复核确认 14 条内置工作流的 54 个步骤中有 34 个角色步骤按角色和请求绑定方法资源，附件、导入和证据覆盖检查保持独立。`framework/00_OVERVIEW.md` 已同步。内置方法按内容摘要保存私有快照，恢复时可复用原版本。外部技能依赖原安装内容，已有绑定的版本变化会被拒绝。回执记录提示组装、产物结构和未检查项，不能证明模型实际应用了方法或科学结论正确。
- 接手初测两组分别 **73 passed** 和 **71 passed**，范围有重合。另加外部并行计划的中断测试，首轮发现两个技能回执已保存但图增量丢失。保留增量后，又分别复现运行回执、自动生成的输出路径造成重新编译指纹变化。`orchestrator.py` 现保留引擎检查点字段，`orchestration/compiler.py` 不将运行记录编入节点，`planner_runtime.py` 按图初始声明恢复输出约定，实际文件记录仍保留。没有图日志的历史计划沿用原编译入口。
- 最终定向回归覆盖 21 个测试文件，**247 passed**。`tests/test_method_orchestration.py` 在显式和自动路径下均验证两条成功分支不重发，恢复仅再调用被中断的汇总步骤。独立对照确认变更原路径、增加必需输出和改变步骤 ID 均被拒绝。改动文件 Ruff 检查、`mypy deep_research`（305 个文件）和 `git diff --check` 通过。`ruff format --check` 仍报告 `orchestrator.py` 既有格式差异，未整体格式化。接手副本、初次失败与回归日志见 `artifacts/local-snapshots/method-continuation-20261213-1936/`。验证使用本地模拟模型，未运行真实模型、服务器、部署或独立盲评。

N0–N11 此前已完成下述范围的工程实现与部署，真实内容和使用效果由用户在线上人工验收。本地后续修复单独记录如下。

文档整理（2026-11-17）：三份旧前端方案与独立的 `PRODUCT_IMPROVEMENTS.md` 已移入
[历史设计与产品建议](archive/design/README.md)，该索引将原建议逐项关联到现有实现及本计划，不另开任务队列。
归档不表示原建议全部完成，也不改变下方历史记录中的发布、失败或待验收状态；当前优化仍以 S97–S99 及其后续说明为准。
文件用途、配置加载关系和证据保留边界统一见 [文档与配置索引](README.md)。

继续梳理（2026-11-17）：已形成 [模块关系与瘦身盘点](architecture/README.md)，包含本地体积快照、主链源码依据和后续精简边界。
本轮完成分析与索引，尚未执行缓存/数据清理、依赖删除、兼容退役或代码拆分；盘点中的候选不自动成为已批准实施项，也不改变 S97–S99 的验证结论。

重构交接（2026-11-17）：按用户要求形成 [重构交接与开发规范](REFACTORING_HANDOFF.md)，明确接手基线、分批范围、开发约束和验证回退要求。当前仅完成交接文档；后续 Agent 接手实施时仍在本文件登记具体批次，不将交接建议记成已经完成的代码重构。

## 当前状态

### 首轮线上验收问题的本地修复（2026-12-15，已完成受控回归，未提交、未部署）

**目标与固定范围**：只修复 2026-12-15 首轮线上任务 `816dcdb8` 暴露的通用缺陷，保留首轮证据、原始报告和继承改动，不重跑或修订该任务，不在生产上触发第二个付费任务。修复前工作区快照在 `artifacts/local-snapshots/acceptance-repairs-20261215/`。

- **审核与交付视图不一致**：审核输入此前经 `source_body()` 去掉参考来源章节，而最终 Markdown 又由 `present_markdown()` 追加题录。现在 `build_bibliography()` 从正文引用、发现和来源生成可信题录，作为单独的 `reference_context` 交给覆盖审核；正文与题录分开，`coverage_hash` 绑定两者（版本 3），空白和换行差异不改变哈希。题录不能单独算作正文对内容要求的回答。`coverage_issues`、`ProseReviewer`、`reviewer_for_report` 与 `publish.build_bundle` 都传递同一上下文。
- **独立 Markdown 引用链接**：HTML 保留原位对勘锚点；独立 Markdown 下载改用 `present_markdown()`，为已打印条目生成 `ref-<n>` 目标，未打印或未知编号保持原样。`bibliography_markdown()` 仍是纯 Markdown；`present_markdown(..., standalone=False)` 供 HTML 等需要原位锚点的消费者使用。
- **前端历史交付与原文回退**：`getDeliverables()` 固定版本时保留 `published_only`；交付面板区分“当前版本未发布”和“历史版本仍可查看下载”。原版 PDF 返回 `pdf_unavailable` 时，阅读页切到已保存的正文片段，而不是显示成 PDF 存在或整份不可读。前端 9 个文件 209 个定向用例、全量 107 个文件 915 个用例、`npm run lint` 与 `tsc --noEmit` 通过；未跑浏览器/后端集成。
- **语义核验的范围保持**：新增 `evidence_roles.py`，在核验模型判为支持后机械检查“操作对象、数据划分、修饰范围”是否被原文支持：同一分句内绑定动作与数据集，区分训练/拟合/调参与评估/评分，保留否定、条件、对比、引号和“不足以确认”等表述。规则接入抽取核验、正文核验、非事实判定和恢复记录检查，并复用既有句子—引用绑定。`tests/test_evidence_roles.py` 28 项通过；16 条独立保留样本当前 15/16 符合预期，`cn-role-flip`（把测试数据用于调参）仍未拦截，是已知缺口。
- **检索与核验重复开销**：轻量档按子问题的查询数分摊每个后端的全文阅读名额，已读取的论文在后续查询中复用；旧的多查询检查点按旧键恢复，不重放已付费检索。`tests/test_light_retrieval.py` 8 项通过：合成样本中 3 个查询的标准档下载 18 篇，轻量档 6 篇；筛选调用保持 6 批，候选与来源筛选审计保留；模型输入字符合计从 283,346 降到 109,992。这是合成夹具实测，不是线上 token 节省承诺。
- **未验证或保留的限制**：真实部署模型的语义判断、浏览器端历史交付/PDF 回退交互、生产环境和新一轮线上付费任务都未重跑。写作审核记录在终稿展示文本追加后与交付视图哈希不一致的既有问题已由测试显式记录，未放宽断言或掩盖。
- **回归证据**：本批 13 个相关 Python 测试文件 `pytest -m "not pg"` **255 passed**；本批 22 个 Python 文件 `ruff check` 通过，新增的 3 个文件已按项目格式整理；`mypy deep_research` **318 个源文件无问题**。修复前定向基线为 206 passed。未提交、未推送、未部署。

### 后端模型调用与任务编排边界修复（2026-12-09，本地完成，未提交、未部署）

**目标与固定假设**：针对源码审查和独立回归确认的通用调用/恢复边界，修复结构化解析异常误重试、协议回退漏计 provider RPM、模型档案删除后恢复静默换模型、无效附件触发历史意图模型调用、Worker 未启动 claim 占用租约并消耗 poison 次数的问题。未按累计 token/调用次数强制停止任务；未针对单份报告或评测答案调参。

- **模型调用**：`LLM.parse` 仅对 JSON 解码错误与 Pydantic 输入校验错误执行格式修复重试，程序性 schema 异常原样上抛。协议兼容回退作为额外 HTTP attempt 单独检查并计入 provider RPM，但复用同一流式请求的并发 lease。基线探针确认原实现两次真实发送只增加一次 provider RPM；新测试覆盖 `stream_options`、消息角色回退、RPM 超额拒绝及流式 lease 生命周期。
- **任务执行**：新增带 owner token 与预期 claim 次数 fencing 的 `release_unstarted_claim`，Worker 停机赢得“claim 成功、执行 task 创建前”竞态时原子释放租约、回退未启动 claim/恢复 attempt 计数；Memory 与 SQL 仓储对终态、取消态语义一致。基线新增回归曾复现 5 项失败；另发现并修复 Memory 仓储终态 run 也会被误回滚的实现偏差。
- **模型档案恢复**：checkpoint 引用的模型档案已删除或不可用时，现在显式失败，不再静默回退到默认档案。临时内存 SQLite 复现了原实现的 `bound-model → default-model` 漂移；新增恢复契约测试。
- **请求入口**：附件结构、数量及上传人/原件绑定在 history 意图预路由前校验，验证结果只解析一次，随后原样冻结进 checkpoint；新增 `history + invalid attachment` spy 回归，要求 422 且意图模型上下文未打开。
- **验证**：本批整合定向 pytest **242 passed**；改动文件 `ruff check` 全通过；`mypy deep_research` **299 个源文件无问题**；`git diff --check` 通过。Worker/队列测试覆盖 Memory 与 SQLite，provider 测试使用临时 SQLite。新增 Worker 事务尚未跑隔离 PostgreSQL；没有真实模型请求、服务器操作、生产数据库迁移、部署或人工质量验收。`ruff format --check` 在相关大文件仍报告触及范围外的既有格式差异，未全文件格式化以避免引入无关改动。
- **本批保留的边界风险**：provider 在首个可见输出前断连时，普通 `complete()` 重试仍可能导致重复生成/计费；目前按估算用量记账，但通用 OpenAI-compatible provider 未提供可证明幂等的统一契约。跨 provider 参数差异仍未形成持久能力矩阵。Key 健康/手动停用仍为进程内状态；feature API/QA 恢复对根 HTTP 组合入口的反向依赖仍是未处理的模块边界债务。本批只登记这些通用 follow-up，不把模拟测试描述为真实 provider 泛化证明。

### 问答持久请求恢复故障隔离（2026-12-12，本地完成，未提交、未部署）

**固定假设与不变量**：`resume_pending` 每轮取得的多个会话请求彼此独立；单条记录准备失败不得中止后续记录。已知业务拒绝继续按现有契约写入拒绝状态；未分类的瞬时/程序错误只记录类型并保留当前 `pending` 状态，等待下一次恢复扫描，不能将错误推断成不可恢复输入。

- **源码依据**：修复前 `deep_research/workbench/qa_jobs.py:26-63` 仅捕获 `HTTPException`、Pydantic `ValidationError` 与 `ValueError`；其他准备阶段异常会退出整个 `resume_pending`，导致同批后续会话被推迟，并可能让前序持续失败记录反复阻断队列。
- **本批范围**：只修复持久问答请求恢复循环的单记录故障隔离，并在 `tests/test_qa_requests.py` 固定“坏记录保持 pending、后续独立记录仍被恢复”的契约。不改问答内容、模型策略、评测样本、原始报告、后台循环周期或 API 响应。
- **修复与回归**：`qa_jobs.resume_pending` 现在按单条记录隔离未分类异常，记录请求 ID/异常类型，保留该行 `pending` 供后续恢复扫描，并继续处理其他会话；预期的授权/输入错误仍沿用明确拒绝语义。拒绝状态写库失败也只记录单项失败，不中断其他项，且因写入未确认而保留 `pending`。新增多会话回归先在旧实现下以 `RuntimeError` 失败，修复后确认初始化/拒绝持久化坏项仍 pending、独立会话完成。
- **实测**：`tests/test_qa_requests.py`、`test_qa_recovery_api.py`、`test_qa_revision_api.py`、`test_qa_reader_focus.py`、`test_qa_stream_delivery.py`、`test_qa_memory_integration.py` 共 **60 passed**（含 Memory 与临时 SQLite 故障隔离回归）；`ruff check deep_research/workbench/qa_jobs.py tests/test_qa_requests.py` 通过；`mypy deep_research` 299 个源文件无问题；`git diff --check` 通过。另审查继承的后端修改并运行其预先固定回归套件 **242 passed**，其改动文件 Ruff 全过；这些先前修改仍保留为继承工作，本批没有覆盖或重新归属。
- **边界**：未运行 PostgreSQL 集成测试、真实 provider、线上/实验室服务器、部署或完整业务评测。持续性未分类错误会在后续恢复扫描再次尝试并记日志；本批只确保故障不阻断其他会话，不新增持久退避状态或重试上限。

### 前端受控浏览器契约复核（2026-12-12，本地完成，未提交、未部署）

**目标与固定范围**：重新验证最近前端设计系统变更后的受控页面契约；将陈旧 Playwright 定位器/文本预期更正为页面实际对用户可见的交互。不改任何 `frontend/src` 生产行为、模板内容或历史审查材料。

- **基线失败**：首轮全套受控 Playwright **85 passed / 10 failed（95 项）**；失败证据保留于本地 `artifacts/browser-regression/results`。7 项在 `controlled-composer.spec.ts` 将自定义 `<Select>` 触发器按钮当作原生 `<select>` 调用 `selectOption`；1 项仍断言目前适用模板会显示的领域条件提示不存在；1 项已完成任务未展开默认收起的遥测抽屉便查找内层过程卡；1 项要求将 `aria-hidden` 装饰 SVG 图标纳入文本内容。
- **修复**：4 个受控 spec 改为通过浮层 `listbox/option` 选择项目与 PDF；按首页模板上下文校验领域提示；先显式展开遥测抽屉再核验过程卡；滚动提示分别验证可见文本和隐藏语义的装饰图标。生产源码无改动。
- **验证**：四个受影响 spec **41/41 passed**；完整受控 Playwright **95/95 passed**（2.3 分钟）；`npm run lint`、`npm run test:browser:check` 通过。只证明本地 Chromium 控制夹具下的受控页面行为，不等价于线上真实内容验收。
- **边界**：未跑 Vitest 全量、构建/包体门禁、真实 API 集成、生产浏览器、服务器或部署；其余页面、报告内容、模型调用与 PostgreSQL 仍未覆盖。

### API 查询职责收敛（2026-12-13，本地完成，未提交、未部署）

**目标与固定假设**：根 `api.py` 只保留应用装配与尚未迁移的路由，先把一组相邻的只读查询移入 `http/`，不改变 HTTP 契约。

- 新增 `http/run_queries.py`，承载 `GET /api/runs` 与 `GET /api/tags`；两条路由保留原有 `require_api_key` 依赖、查询参数约束、owner 过滤和返回模型。
- 根 `api.py` 在原定义位置 `include_router`，路由注册顺序不变。
- **实测**：OpenAPI 逐字节不变（102 paths，SHA-256 `5f767c…d9ca`）；相关 API/权限子集 **42 passed / 1 failed**，唯一失败为沙箱禁止渲染子进程；`mypy deep_research` **303 个源文件无问题**；`ruff check` 通过。
- 改前 `api.py` 副本：已忽略的 `artifacts/local-snapshots/api-query-boundary-20261213-1250/`。
- **边界**：未运行 PostgreSQL、真实模型、渲染、服务器或部署。

### 工作台 HTTP 反向依赖拆除 B 批（2026-12-13，本地完成，未提交、未部署）

**目标与固定假设**：完成 A 批余下的限流与 agent 构建边界；限流额度（建 run 10 次/分钟、问答共用、阅读查询 10、整页翻译 15、澄清 30）、鉴权、路由和错误语义保持不变。

- 进程内滑动窗口限流器、四个额度实例、客户端 key 与协调器准入逻辑迁入 `http/admission.py`；`workbench/api.py` 与 `workbench/qa_api.py` 直接调用该模块，不再导入根 `api.py`。
- `_build_agent` 的实时钩子归 `workbench/qa_api.py`，通过 `execution.executor_for_app` 构建；根 `api.py` 只保留兼容包装。
- 29 份测试的注入点从 `api.*` 迁到实际拥有状态的 `http.admission` / `workbench.qa_api`；只改 patch 目标与导入，不改变断言或业务预期。
- **实测**：限流/QA/工作台子集 **11 passed**；QA 直连、wave1b、wave2b **76 passed**；扩展定向套件 **297 passed / 29 failed**，失败均为 Windows 沙箱禁止渲染子进程（`PermissionError`），与本批边界改动无关。`mypy deep_research` **302 个源文件无问题**；`ruff check` 改动文件通过；OpenAPI 与批次前逐字节一致。
- 改前源文件与测试副本保存在已忽略的 `artifacts/local-snapshots/http-boundary-b-20261213-0917/`；继承的未提交修改未清理。
- **边界**：渲染依赖测试、PostgreSQL、真实模型、浏览器、服务器与部署未验证。

### 工作台 HTTP 反向依赖拆除 A 批（2026-12-12，本地完成，未提交、未部署）

**目标与固定假设**：workbench 路由不应反向导入根 `api.py`。本批只移动不依赖测试私有 mock 点的职责，保持 URL、鉴权、归属、幂等、响应和错误语义不变；限流与 agent 构建仍留在根入口，作为下一批。

- 新增 `http/report_delivery.py`（下载头、渲染重试标识、正式 PDF 支持门）、`http/run_submission.py`（持久入队、提交与内嵌 worker 唤醒）、`workbench/run_detail.py`（有界详情投影），并把 `executor_for_app` 移入 `execution.py`。
- `workbench/api.py`、`render_operations.py` 改为直接依赖上述职责模块；`api.py` 保留 `_download_headers`、`_render_retry_token`、`_require_supported_report`、`_enrich_run_detail`、`_executor`、`_enqueue_run`、`_submit_prepared_run`、`_wake_inline_worker` 兼容导出，既有调用点与测试不变。
- **剩余反向依赖**：`workbench/api.py` 的 `_check_rate_limit`，`workbench/qa_api.py` 的 `_check_rate_limit` 与 `_build_agent`。这些符号被既有测试以 `api.*` 为注入点，需连同测试归属一并迁移，未在本批顺手修改。
- **实测**：受影响定向套件 **290 passed / 21 failed**；21 项失败为继承的 Windows 沙箱禁止渲染子进程（`PermissionError`）导致，这些测试未使用项目已有的 `cooperative_render` fixture，不是本批符号迁移的断言失败。`ruff check` 本批改动文件全部通过；`mypy deep_research` **302 个源文件无问题**；`git diff --check` 通过；重新导出的 OpenAPI 与改动前逐字节一致（102 paths，SHA-256 `5f767c…d9ca`）。
- 工作区快照、前后补丁与完整文件副本保存在已忽略的 `artifacts/local-snapshots/http-boundary-20261212-1612/`；原始继承修改未提交、未清理。
- **边界**：未运行 PostgreSQL、真实模型、浏览器、服务器或部署；渲染相关测试受环境限制未验证。

### Gemini 大版本改动审查修复与实站设计系统彻底重塑（2026-12-07，A–D 全部 46 批及 V6 自定义浮层下拉/双轨排版/引文栏修复已提交 `131ffff` 并上线 Aliyun `snapshot-7c8e327f8458`）

**目标**：修复下一节「全栈深度优化与 Atelier Monolith V2」改动中审查确认的问题（七路并行审查共确认 116 条：P0 5、P1 24、P2 52、P3 35；修复前全量 pytest 有 10 个失败，其中 9 个是回归），并在上线后针对用户实站截图暴露的 Windows 原生 `<select>` 灰白直角弹窗、报告右栏域名 14 行单字母竖裂、暖色纸面暗沉重框及字重杂乱问题完成全站统一重塑与复测上线。

- **审查来源与批次方案**：[审查修复总执行计划](review/gemini-overhaul-2026-12-06/00-EXECUTION-PLAN.md)。批次卡、允许改动的文件清单、完成判据与 7 份分领域审查报告保留在该目录。
- **进度**：A 止血 **15/15（全部完成）**，B 补齐 **20/20（全部完成）**，C 打磨 **7/7（全部完成）**，D 收尾 **4/4（全部完成）**（`D3` 提交 `a164477`；随后经 `bd17783` 与 V6 全站控件/排版/引文栏彻底重塑提交 `131ffff`，已上线 `snapshot-7c8e327f8458`，详见 [`docs/RELEASE.md`](RELEASE.md)）。
- **最终联合门禁与实站展开态复检实测**：
  - **后端（`D1`）**：首轮 `python -m pytest -q -p no:cacheprovider -m "not pg"` 为 **4,948 passed / 1 failed / 2 skipped / 84 deselected**（`1919.57s`；唯一失败是未跟随 `BE-PROMPT-07` 短代号的旧测试断言 `tests/test_workbench_tables.py:238`），同步该测试断言为 `['F1']/['F2']` 后 `test_workbench_tables.py` + `test_wave2b_writing_triangle_and_qa.py` **41 passed**（`deep_research/` 运行代码零改动）；`mypy deep_research` 299 文件 **0 问题**；`ruff check deep_research tests` **0 错误**；`probe_page_blocks_compat.py` **11/11 SAME**。
  - **前端（`D1` + `131ffff` V6 重塑）**：新增无障碍 Portal 浮层 `<Select>` 清零全站 36 处原生 `<select>`（并在角色矩阵合一为富能力选型浮层）；重构 `EvidencePanel` 头部纵向布局根治 `[1] opg.optica.org` 14 行竖裂；净化宣石亮色（`#f4f2ec/#ffffff`）、暖羊皮（`#efe9da/#fcfaf4`）与黑曜暗室表面及轻重分级边框，清退创作舱顶部深蓝切条与满屏重框按钮；立即挂载自托管 `Noto Serif SC`（400/600）+ `Source Serif 4 Variable` 用于专著/问答/精读长文，界面控件统一 `--font-sans` 并严格收敛至 `400/500/600` 三档字重。`tsc --noEmit`、`npm run lint`、`npm run api:check` 均 **0 错误**；Vitest 全量 **105 文件 / 880 passed**；Playwright 受控套 **34/34 passed**；`check:bundle` 通过（`initialGzipBytes=126,084 B`、`cssGzipBytes=68,874 B ≤ 68 KiB`，低于审查基线 `69,762 B`）；线上 `https://search.lxinyer.com` 7/7 核心产物 SHA-256 匹配且亮/暖/暗展开态下拉与右栏引文对勘实站截图全部复核通过。
- **用户决策状态**：D-01 至 D-14 及 `A11`/`C1` 文案对照表已于 2026-12-06 全部由用户确认落定（D-06 选 B 保留 52px 通栏顶栏并修复 961–1000px 重叠与 24px 触控目标；D-07 确认采用 4 页新题句样稿；D-10 设总 CSS gzip ≤66 KiB；D-11 归档 `FRONTEND_UPGRADE_PLAN.md`；D-12 选方案 B 一键带上传 PDF 新建 `paperRead` 任务；D-04/D-05/D-13 均选 A；其余按审查 ★ 建议执行；基线树已 `pin` 至 `refs/review/gemini-baseline`）。
- **接力须知**：撤销改动只能用 `scope_check.py restore`，禁止 `git checkout -- / restore / stash / reset`，否则会抹掉未提交改动（见计划铁律 11）。

**2026-12-06 本地快照记录（修复前，不是验收或发布）**：用户明确要求“现在本地 commit 一次快照方便后续回滚”，并更正审查入口为本节链接目录。本次按该授权准备独立本地分支 `review/gemini-baseline`，父提交为 `10242e4d7b61299ee34a3001dbea3b1531a2512f`，提交标题为 `chore: snapshot Gemini overhaul before review fixes`；具体提交身份以 Git 中该分支的快照提交为准。

- 保存现有 301 个变更路径（253 个修改、10 个删除、38 个未跟踪文件），包括迁移 0046、模型 Key 池、前端新增模块、测试及审查材料；保留 `docs/FRONTEND_UPGRADE_PLAN.md` 原位仅用于完整快照，不代表已经决定 D-11 的归档方案。
- 本轮只补充本段状态/快照说明与 `docs/validation/optimization-alignment.jsonl` 目标核对，不修改业务代码、测试、提示词或七份审查报告，不开始 A–D 修复批次，不推送、不部署、不连接服务器。
- 取证前文件清单与 SHA-256 保存在本地忽略目录 `artifacts/local-snapshots/20261206-163942/pre_snapshot_manifest.json`。快照前后核对文件哈希和删除状态；Git 快照不包含 `.env`、数据库、被忽略的运行数据和构建产物，也不能替代它们的备份。
- 本轮不重跑全量测试；`10 failed / 4837 passed / 2 skipped` 是审查报告记载的基线，不作为本轮实测或已修复结果。D-01 的本地提交已获授权；其余产品、文案、归档和部署决策不因本次快照自动通过。

### 全栈深度优化与 Atelier Monolith V2 统一设计系统重塑（2026-12-06，批前自述记录；原「联合门禁验收完成」等宣称已由上方审查与 42 批修复更正）

**目标与假设**：针对功能链路实现、全链路提示词架构、前端文案与视觉主题、全流程用户交互四路深度诊断与交叉核验确认的系统性根因，按「后端底座止血与契约打通 → 提示词四层解耦与同源核验 → Atelier Monolith V2 自有设计系统与交互重塑」三波七批正交推进（同波次文件边界零重叠），系统性消除瞬时失败误落盘、SSE 首轮序号错位、跨学科提示词外溢、写作—核验—修订三角指令互搏以及前端跨页视觉/交互割裂。

- **必守铁律与兼容边界**：
  - 严守五类硬安全门（引用越界、无依据数值、来源版本冲突、文件损坏、权限边界）；严禁以单任务累计 token 额度或固定模型请求总次数强制停止任务；严禁用原始证据摘录替代正文写作来掩盖核验失败；残缺整页译文严格维持 `502` 拒绝渲染。
  - 核验规则、专名锚点白名单与范围限定措辞升级时同步递增 `SUPPORT_POLICY_VERSION`（`8 → 9`）；涉及后端 DTO 变更一律经 `npm run api:generate` 同步 `frontend/src/api/schema.d.ts`（禁止手改）；样式收敛直接在既有 `@layer base, surfaces, primitives, shell, views, print;` 原位净替换，禁止新增 `override` 补丁层；完整保留既有未提交改动与历史 checkpoint / 精读问答快照读取兼容。
- **分波实施范围（Wave 1 – Wave 3）**：
  - **Wave 1（P0 后端底座止血与双栏选段契约，2 批已并行完成并联合验收通过）**：
    - `Batch 1A`（编排恢复、SSE 与配置同步）：`ResearchProgress` 接入 `checkpointable` 门禁防止瞬时网络/核验失败固化；`execution.py` 全量 `prime_sequence` 消除新建任务 SSE `seq=0` 撞号与 `Last-Event-ID` 偏移；`WritingProgress` 增量落盘核验单元并暴露 `LLM`/`ModelKeyPool` `.base_url` 指纹；`research_continuation` 补拷 `attachment_originals`；`preflight.py` 修复内置检索源无 Key 假绿灯并输出 `model_ready`、补齐 `brave_api_key` 及独立 `Worker` / 多实例 `ConfigStore` 动态同步；`build_contract` 接入指代消解后 `effective_query`。
    - `Batch 1B`（双栏精读选段契约与页译鲁棒性）：`qa_reader_focus` 升级对齐方案 B `page_layout_blocks`（对无 `layout_sha256` 的历史问答保留 `page_blocks` 兼容）；`translation_page` 将行数上限移至表格聚合后、修正 `cropbox` 原点偏移并合并孤立连接词；`reader_translation` 支持按容量分批 + 漏块单次有界补译（不齐备仍返 `502`）、锁定低思考档位 `reasoning_effort="low"`、`add_done_callback` 安全回收 `_PAGE_INFLIGHT` 及完整模型缓存签名。
  - **Wave 2（P0/P1 全链路提示词四层解耦与认知提质，2 批已并行完成并联合验收通过）**：
    - `Batch 2A`（技能卡片、HSI 领域解耦与检索提取增效）：补全 `framework/skills/skill_*.md` 为纯认知方法论卡片并修复 `deep-read` 别名与代码块围栏；叶子核验器统一收口 `leaf_system_prompt` 并对齐 `role_prompt_parts` 默认预览；剥离通用意图 L3 中的 HSI 枚举并收紧 `Planner._is_hsi_context`；长对比表按 `Caption + Header + 行组` 切片保护末行主方法；复合句必答项防碎切；补齐 `generation_policy` 6 类 Schema 思考预算与 `Reflector` 检索词提炼。
    - `Batch 2B`（写作—核验—修订同源契约与 QA 纠偏，`SUPPORT_POLICY_VERSION` `8 → 9`）：清退 `contract.py`「未核实」与 `scholarly.py`「素材未覆盖」异源指令，统一自然学术范围限定表达；`support_alignment` 增设通用技术缩写白名单并支持同段跨源对比归纳句；修剪 `scholarly._PAIRED_FRAMES` 误杀的正常关联词；用短令牌 `F1..Fn` 替代手抄 64 位 SHA-256 并隐藏非 HSI 空条件字段；修复 `qa.py` `ProseReviewer` 策略漏传、`qa_direct` 检索词指令剥离/越界 `[n]` 校验/`429` 透传及 `library/search.py` 当前问题词项优先。
  - **Wave 3（Atelier Monolith V2 统一设计系统、抗视觉疲劳与全场景交互重塑，5 路正交切片已全部落地并联合门禁验收通过）**：
    - `Batch 3A`（纸墨三色温令牌、唯一控件原语、全局刊头与人话状态底座）：锁定 `tokens.css` 克制建筑倒角、**「宣石亮色 / 暖羊皮散光护眼 / 黑曜暗室」三档色温体系**（全面满足 WCAG AA 并消除深色海拔倒挂）、`primitives.css` 全站唯一按钮与控件构造体系（曜石/象牙快门主钮、实纸键帽分段器、瑞士刻线页签、方角印章、标准无竖线 Booktabs 三线表、`1.05em` KaTeX 归一，清退 35 类私造按钮、内页 `CelestialCanvas` 与 23 处 Z2 毛玻璃）、全宽 `Editorial Masthead` 顶栏（`WelcomePage` 改 `localStorage` 仅首次 `/` 展示）、`client.ts` 人话恢复提示与 `workflow_state`/`narrative` 精准状态投影。
    - `Batch 3B`（核心研读三景：课题立项手稿舱 + 三栏专著勘误席 + 抗疲劳双栏精读台）：落地带光学对位角标的立项手稿舱（冷启动连接引导、超长粘贴自动分流、PDF 行内直读）；落地 `RunPage` 单行审定刻度条 + 三栏专著手稿席（左栏自动 `h2/h3` 章节 TOC、右栏原位引文对勘零版心横跳、顶栏统一导出 `.docx/.pptx` 与母任务溯源）；落地齐边双栏精读台（`1px` 可拖拽中缝、**双栏 PDF 原页同步暖羊皮柔光消眩光 + 当前对勘段聚光防串行**、选词就近锚定释义笺、结构化选段引用晶片、独立阅读器一键转精读问答）。
    - `Batch 3C`（研讨与治学控制台：问答双层联体折页 V2 + 三线总目 + 角色分配矩阵 V2）：落地 `QaPage` **「上暖石膏提问冠（`Q·01` 无衬线黑体）× 下纯白衬线答卷（`A·01` 宋体推导）」双层联体问答折页与历史轮次单行结论收合**（示例点击仅填草稿，循证核验自动联动联网，流式不锁会话切换）；落地 `HistoryPage` Booktabs 三线总目（可点标签筛选 + 追问/续跑快捷列）；落地 `LibraryPage / SettingsPage / AgentSquarePage` 两栏规格控制台与 **一屏式角色模型分配矩阵 V2（职能组快捷批量套用 + 富能力指标与实时交互防呆选择浮层 + 50 字微样本真实试跑探针 + 多 Key 池单 Key 熔断/冷却控制 + 吸底未保存变更栏）**。
- **联合验证实测记录**（本地回归 + 真实 Chromium 2× DPR 构建核验，未提交 Git、未触发在线付费模型、未部署）：
  - **后端静态与类型检查**：`python -m ruff check deep_research` 及全部新增/修改测试文件 **0 错误**；`python -m mypy deep_research` **299 个源文件 0 问题**；`python scripts/check_dependency_locks.py` 通过。
  - **后端单测（非 PG，分批独立运行）**：Wave 1 联合套（`test_wave1a_orchestration_and_config.py`、`test_wave1b_reader_layout_and_translation.py` 及 API/SSE/恢复/配置/精读套）**130 passed**；Wave 2 联合套（`test_wave2a_prompts_and_extraction.py`、`test_wave2b_writing_triangle_and_qa.py`、`test_guardrails.py`、`test_workbench.py` 等）**253 passed**，技能/规划/思考预算套 **135 passed**；Wave 3 状态投影与叙述套（`test_wave3_workflow_state_and_narrative.py` 等）**14 passed**。
  - **前端全套门禁与真实浏览器验收**：`npm run api:generate && npm run api:check` 通过；`npm run lint` **0 错误 0 警告**；`npx tsc --noEmit` & `npm run test:browser:check` **0 错误**；Vitest 全量 **97 文件 / 788 passed**；`npm run build && npm run check:bundle` 通过（`initialGzipBytes` 126,103 B、`initialCssGzipBytes` 16,128 B、`cssGzipBytes` 69,762 B）；Playwright 受控浏览器套件 **39 passed**，并基于 `frontend/dist` 完成 `1440×900 @ 2× DPR` 五大核心场景截图核验（`RunPage` 点 `[1]` 引文版心横跳实测 `0px`，内页视图 `backdrop-filter` 清零）。（注：上述批前自述「联合门禁验收完成」「清退 35 类私造按钮」「包体更轻」均已由 [审查修复总执行计划](review/gemini-overhaul-2026-12-06/00-EXECUTION-PLAN.md) §1.3、`FE-VIS-04` 与 `D-10` 更正：审查基线实际 10 failed、私造按钮实测 39 类、CSS gzip 实测升至 69,762 B；经本次 42 批修复后，私造按钮实测降至 30 类，总 CSS gzip 实测降至 67,206 B（65.63 KiB ≤ 66 KiB 预算）。）
- **批前可回退基线**：当前工作区 `HEAD`（`10242e4d7b61299ee34a3001dbea3b1531a2512f`）、`git status --porcelain=v1 -uall` 全量状态及 170 个已修改/未跟踪源码文件原样备份与 SHA-256 校验清单已固化于本地忽略目录 `artifacts/deep-optimization-20261206/baseline/`（`manifest.json` + `files/`），支持按批次精确对比与文件级无损回退，严禁使用 `git reset/clean/stash/checkout`。

### 欢迎页 GPU 建筑掀幕过渡、交互星盘与工作台去鼠标光晕升级（2026-12-04，已部署至 Aliyun `snapshot-2365f5c7f7c2`，本地未提交）

**背景与范围**：针对用户反馈「欢迎界面进入过渡卡顿、缺乏交互感」及「工作台鼠标跟随光晕视觉突兀」，按用户选定的两项方案实施通用前端动效与交互升级：彻底废弃主线程 `mask-image: radial-gradient(@property --hole)` 软件重绘挖洞，改为 100% GPU 合成层建筑扉页上掀揭幕 + 底层工作台同步景深落位；全面移除 `.backdrop-lamp` / `pageBackdrop.ts` 鼠标光斑，升级工作台实纸创作舱与场景栏微交互。零新增第三方依赖，不改后端契约、安全门与包体预算。

- **欢迎页纯 GPU 掀幕与多维交互**：
  - [`WelcomePage.tsx`](../frontend/src/components/WelcomePage.tsx) & [`welcome.css`](../frontend/src/styles/views/welcome.css)：移除 `@property --hole` 与全屏 `mask-image` 挖洞，改用纯 GPU `transform: translate3d(0, -104%, 0)` 建筑扉页上掀（`580ms cubic-bezier(0.76, 0, 0.24, 1)`，底缘 1px 黄铜/普鲁士蓝装订线 + 内部反向滞留景深视差），经 `onLeavingChange` 与 [`App.tsx`](../frontend/src/App.tsx) / [`shell.css`](../frontend/src/styles/shell.css) 同步驱动底层 `.main-column` 与 `.celestial-dock` 在 `560ms` 内完成景深落位（过渡结束前完全归位并释放 `data-intro-stage`，零回弹且不干扰 `position: sticky`）。
  - 交互升级：支持滚轮下滚两格 / 触控板微滑（实时 `--pull-y` 微掀预览与底栏进度细线，进入瞬间保持 `--pull-y` 零回跳无缝接续掀幕）、移动端上滑与 `Enter` 键进入；主按钮「进入工作台」新增克制磁吸跟随（`±4.5px / ±3px`）；左侧三栏方法论（`01 全域寻源` / `02 逐字对勘` / `03 同源成稿`）升级为可悬停预览、点击锁定的交互按钮，同步更新 `FIG. I` 实时图注并向右侧星盘发射核验脉冲。
  - [`IntroPlate.tsx`](../frontend/src/components/IntroPlate.tsx) & [`introRender.ts`](../frontend/src/lib/introRender.ts)：移除人工 `24ms`（40fps）帧率截断，改为原生 60/120fps 与刷新率无关指数阻尼平滑；支持直接拖拽旋转三维球面星盘（含角动量惯性衰减与俯仰回正）及短按触发核验脉冲；三栏方法论实时切换星盘光学构型（外轨扫描扩张 / 朱砂实证连线与四角准星锁定 / 核心聚敛焦环）；掀幕期间立即让出 rAF 将合成带宽 100% 交给 GPU。
- **工作台彻底去鼠标光晕与控件微交互升级**：
  - 删除 `frontend/src/lib/pageBackdrop.ts`，清理 [`App.tsx`](../frontend/src/App.tsx)、[`surfaces.css`](../frontend/src/styles/surfaces.css)、[`shell.css`](../frontend/src/styles/shell.css)、[`print.css`](../frontend/src/styles/print.css)、[`tokens.css`](../frontend/src/styles/tokens.css) 及 [`styles/README.md`](../frontend/src/styles/README.md) 中全部 `.backdrop-lamp` / `--z0-lamp` 逻辑与样式，全站零鼠标光斑。
  - [`TaskTemplatePicker.tsx`](../frontend/src/components/TaskTemplatePicker.tsx) & [`composer.css`](../frontend/src/styles/views/composer.css)：移除 `.home-hero-eyebrow` 与 `.task-grid` 非悬浮层冗余 `backdrop-filter: blur(16px)`；新增基于 `useLayoutEffect` + `ResizeObserver` + `document.fonts.ready` 的 GPU 滑动指示胶囊 `.task-grid-indicator`；为实纸 `.composer-monolith` 增加 `:focus-within` 顶部 2px 精密黄铜—普鲁士蓝焦距游标展开线，替换模糊外发光。
- **验证与部署记录**（本地自动化 + Chromium 2× DPR 核验 + Aliyun 线上发布与资源探测，未提交 Git、未触发在线付费模型）：
  - `npm run api:check` 通过；`npm run lint` 0 错误；`npx tsc --noEmit` 0 错误；`npm run test:browser:check` 0 错误。
  - `npm run test`（Vitest 全量，含更新的 `WelcomePage.test.tsx` 9 项用例）：**96 文件 / 763 passed**。
  - `npm run build && npm run check:bundle` 通过：`initialGzipBytes` 125,646 B（较删前更轻）、`initialCssGzipBytes` 15,717 B、`cssGzipBytes` 67,379 B。
  - 无头 Chromium 2× DPR 实测：确认欢迎页与工作台 DOM 中 `.backdrop-lamp = 0`、`.task-grid-indicator = 1`；掀幕轨迹按 `0 → -20.4 → -150.6 → -324.5 → -752.2 → -923.6px` 满程平滑推进；滚轮手势实测首格微掀 `-20.7px`、次格保持 `-38.0px` 无回弹平滑进入并卸载欢迎层；完成浅色交互星盘、中段 GPU 掀幕、浅/深色无光晕工作台四组高分屏截图复核。
  - Aliyun 线上发布（`deep-research-agent:snapshot-2365f5c7f7c2` / `sha256:46805d1c18c1...`，详见 [`docs/RELEASE.md`](RELEASE.md)）：仅重建 API 容器，DB 保持 `0046`（97 任务 / 17 问答 / 0 活动）、`database-before.sql.gz` 约 363 MiB 校验通过并留存 `rollback-2365f5c7f7c2`；`deep-research-agent-api-1` `healthy` / `Restarts=0`；公网 `/readyz` `200`、4 条匿名鉴权门均为 `401`、12/12 公网核心资源与本地 `frontend/dist` 逐字节 SHA-256 一致；上线后资源探测主机 CPU 空闲 97%、内存可用 621 MiB（Swap 294 MiB）、根盘使用 57%（剩 17 GiB）。

### 文献精读：视觉保真双栏整页对照翻译阅读器（方案 B，2026-12-04，已部署至 Aliyun，本地未提交）

**背景与范围**：针对用户对「文献精读对照原文翻译阅读界面」的明确需求及方案选型（用户选定 **方案 B：重做视觉保真的双栏整页对照翻译，公式/图表裁图嵌入 + 坐标框双向联动高亮**），在完整保留历史 12-02 临时退役记录与 `page_blocks()` 旧契约的前提下，从版面结构与渲染架构层面根治原纯文本页译破坏公式、丢图表、缺坐标映射以及右侧阅读器大片空白的问题。五类硬安全门、`SUPPORT_POLICY_VERSION`、无单任务累计 token 额度停止原则及显式触发计费边界保持不变。

- **后端空间版面提取与整页翻译 API**：
  - [`translation_page.py`](../deep_research/workbench/translation_page.py)：保留 `page_blocks()` 供页范围问答完全兼容，新增 `page_layout_blocks()` 提取归一化 `[0, 1]` 空间坐标块（`heading` / `prose` / `formula` / `figure` / `table` / `caption` / `reference` 及 `full` / `left` / `right` 栏位）：自动识别栅格插图与矢量曲线图并吸收图内坐标轴/图例短标签（不再泄露为残缺散句）、识别三线表横线带（含顶部/中部/加粗末行与多列跨栏聚合）、识别独立公式并自动合并同行右对齐编号 `(1)`、支持首行缩进分段与英文字母跨行连字符还原。
  - [`reader_translation.py`](../deep_research/workbench/reader_translation.py) & [`reader_api.py`](../deep_research/workbench/reader_api.py) & [`api.py`](../deep_research/api.py)：新增 `POST /api/runs/{run_id}/reader/{document_id}/translation` 与 `POST /api/reader/uploads/{document_id}/translation`；严格校验 `source_sha256`（409 冲突）、租户归属（404）与只读 `reader` 角色拦截（403）；仅向 `reader_translation` 专用角色（回退 `paper_reader`）发送 `heading`/`prose`/`caption`，公式/图表/表格/参考文献绝不送模型改写；使用 `complete_no_replay`、按主体+哈希+版面摘要+模型指纹隔离的 128 页 LRU 内存缓存、在途请求 `asyncio.shield` 去重、独立 15 次/分限流器及 429 `Retry-After` 透传；残缺输出严格返回 502 拒绝渲染。
  - 通过 `npm run api:generate` 同步更新 `frontend/src/api/schema.d.ts` 与 `types.ts`（`Wire<...>` 零手写重复定义）。
- **前端视觉保真双栏工作室与双向联动**：
  - [`PdfRegionCrop.tsx`](../frontend/src/components/PdfRegionCrop.tsx)：零额外后端图片传输，直接复用 `PdfViewer` 已加载的 `PDFDocumentProxy` 在浏览器内按 2× HiDPI 矢量裁切公式/图表/表格原貌，内置 `IntersectionObserver` 懒渲染与点击放大灯箱检视。
  - [`ReaderTranslationPane.tsx`](../frontend/src/components/ReaderTranslationPane.tsx) & [`reader-bilingual.css`](../frontend/src/styles/views/reader-bilingual.css)：彻底消除右栏空洞，提供优雅的待译引导卡、纯译文/双语模式切换、默认关闭的防抖「自动跟页」开关（遇 429/503 自动暂停）、按页前端缓存、悬浮零占位段落工具（定位 / 复制 / 就这段提问）与原页矢量公式/图表标本板。
  - [`PdfViewer.tsx`](../frontend/src/components/PdfViewer.tsx)：新增百分比坐标同步框 `.pdf-sync-box`（悬停墨蓝预览 + 点击朱砂脉冲平滑居中滚动）与左 PDF 区域点击/悬停反选右侧译段（不干扰拖拽划词查词）；修复点击固定高亮与悬停叠加优先级。
  - [`ReaderPage.tsx`](../frontend/src/pages/ReaderPage.tsx) & [`UploadedPdfReader.tsx`](../frontend/src/components/UploadedPdfReader.tsx) & [`PdfWordLookup.tsx`](../frontend/src/components/PdfWordLookup.tsx)：精读任务页与独立上传 PDF 阅读器双双升级为双栏视觉保真对照台，新增桌面「宽幅原文」折叠、移动端 `原版 PDF / 对照译文` 顶部分段切换、译段一键带入页范围问答，以及划词弹窗在本地词表命中时也支持显式点击「按语境译本句」（仍零自动调用）。
- **验证记录**（本地回归 + 真实 Chromium 像素核验，未部署、未调用真实付费模型）：
  - 后端：`python -m ruff check deep_research tests` 0 错误；`python -m mypy deep_research` 299 文件 0 问题；`pytest -q -m "not pg"` 读者/上传/权限/审计套（6 文件，含新增空间版面与整页翻译全链路测试）**115 passed**（表格聚合优化后相关 4 文件复跑 **68 passed**）。
  - 前端：`npm run api:check` 通过、`npm run lint` 0 错误、`npx tsc --noEmit` 0 错误、`npm run test:browser:check` 0 错误；Vitest 全量（含新增 `ReaderTranslationPane.test.tsx`）**96 文件 / 761 passed**；`npm run build && npm run check:bundle` 通过（`initialGzipBytes` 125,881 B，`initialCssGzipBytes` 15,614 B，`cssGzipBytes` 66,677 B，首屏 CSS 零增长）。
  - 真实浏览器 Playwright：`npm run test:browser -- tests/browser/controlled-reader-focus.spec.ts` **5 passed**（16.2s），并通过 2× DPR 无头 Chromium 实拍验收桌面浅色空态、浅色公式保真+红框联动、深色双语+图表保真、390×844 移动端译文视图四组截图。

### 四路深度审查与六批次系统修复升级（2026-12-04，已随快照 `a1e1fe156418` 部署至 Aliyun，本地未提交）

**范围与原则**：通过四路并行只读子代理（后端系统、前端架构、用户交互、安全与边界）深度审查当前代码基线（完整保留既有未提交改动，未清理或覆盖），按 6 个批次执行通用系统修复升级。五类硬安全门（引用越界、无依据数值、来源版本冲突、文件损坏、权限边界）、`SUPPORT_POLICY_VERSION` 和无单任务累计 token 额度停止原则均保持不变；零新增第三方 UI 库，保持 `@layer` CSS 级联与包体预算。

- **Batch 1 · 后端安全、鉴权与输入边界**：收紧 `/api/datasets/merge` 研究员写权限与 `/api/models*`、`/api/search-keys*`、`/api/search-profiles*`、`/api/agents*`、`/api/search-resources/impact` 管理员读权限；跨租户资料库查询统一 404；屏蔽已存 `profile_id` 凭据发往不同 `base_url` 主机；`Idempotency-Key` 全角色按主体哈希隔离并保留向后兼容查询；`GET /api/config` 异常降级路径同样脱敏并带版本/权限；修复 `runtime_config_version` 并发倒灌；补齐 OOXML ZIP 炸弹校验与行列/字符上限、UTF-16 孤立代理与 NUL 清洗、`LIKE` 通配符转义、内联思维导图 CSP SHA-256 哈希与 `sandbox`、RFC 5987 下载头、UTF-8 多字节安全预览截断、`offset`/`after_seq`/`Last-Event-ID` 上界、`spa_fallback` NUL 拦截及非阻塞 Base64 解码卸载。
- **Batch 2 · 多 Key 池、限流退避、目录、恢复、SSE 与导出**：重构 `ModelKeyPool` 为按需惰性构造 + 共享传输能力与上下文校准，按 `for_role()`/`tracer` 隔离不污染缓存实例，区分 `limited`/`invalid`/`payment_required` 状态（仅存在限流 Key 时抛 `ProviderBusyError`，消除 401/403 误触 48 小时等待或 429），有可用备 Key 时经 `current_fail_fast_on_limit` 快速切换；`Retry-After` 夹紧 `[1, 86400]` 秒并支持 HTTP-date；`provider_limits` 租约心跳与释放用 `CancelScope(shield=True)` + 5s 超时保护；手动恢复重置 `claim_attempts = 0` 并修复带时区时间转换；`SecretCipher.is_encrypted()` 避免重复改写已加密行；`/api/reader/lookup` 增设 30s 交互超时与 `Retry-After` 透传；`catalog_api` 探测增设超时、隔离健康作用域与 DNS 解析校验；`sse.py` 区分 `hub_cursor` 与持久 tail 游标并保护断开清理；修复 QA 历史旧格式兼容、单条恢复隔离与时间戳写入；修复资料库唯一冲突映射、渲染服务 waiter 追踪取消、LaTeX/XLSX/SVG XML 合法字符与公式异常边界、arXiv 流式有界读取与 Expat DOCTYPE/ENTITY 防护。
- **Batch 3 · 前端安全、非 HTTPS 局域网兜底、流式与公式**：统一 `safeHref()`（拦截非 `http(s)`、`.invalid` 与内嵌凭据）至 Evidence/Report/Reader/RunTaskSummary/QaPage；新增 `lib/crypto.ts` 纯 TS SHA-256 与 UUID 兜底，消除局域网 HTTP 下 `crypto.subtle` 崩溃；统一 `runIncludesHsiTables()`；`extractRenderError()` 正确提取后端对象错误；`askQuestionStream` 加固中止竞态、16 MB 缓冲上限、EOF 解码冲刷与损坏 JSON 捕获；`MathText` 强制 `trust: false, maxExpand: 500`；修复 `scientificMath` 连续反斜杠奇偶判定与货币 `$` 误配公式；修复 `useResearchStream` 4xx 停试与定时器清理、`useRenderOperation` 信号传递、`useQaStreamSession.resetSession` 中止在途请求、`useNarrative` 双重拉取。
- **Batch 4 · 焦点栈、反馈原语、移动端抽屉与打印层叠**：`useFocusTrap` 引入模块级 `trapStack` 确保多层弹窗仅顶层响应 `Escape`/`focusin`；`ConfirmDialog` 增加同步 ref、自增 key 与拖拽防误关；`ToastProvider` 持久 `aria-live` 视口并支持悬停/聚焦暂停计时；`InfoTip` 增加 `Escape`/点击收起状态与粗指针触控区；`App` 移动端导航抽屉锁滚动并困住焦点、`reader` 品牌跳 `/history`；移除 `#root` 的 `isolation: isolate`；补充全局 `@layer print` 壳层隐藏；修复移动 PDF 专注模式布局裁剪与文件输入兄弟聚焦环。
- **Batch 5 · 核心工作流交互修复**：修复 `PdfWordLookup` 鼠标按下清选区导致按钮被卸载的 P0 问题并增设请求中止与 `reader` 角色门控；修复 `RunPage` Worker 模式二次失败后恢复轮询卡死并补齐 `reader` 门控、取消报错 toast、卸载中止与流式禁用打印；修复 `ReaderPage` 自动展开错误/挂起问答抽屉与加载重试；修复 `ReportActions`/`DeliverablesPanel` 重连按钮条件与预览弹窗检查；`TagEditor` 防 IME 失焦误提交；`StatsBar` 同步时钟防负耗时；`useThreadScroll` 避免平滑滚底误关自动跟随；`QaPage` 流式禁用切会话、窄屏引文抽屉遮罩/`Escape`/焦点恢复及「循证核验」禁用原因与状态重置；`useAttachments`/`AttachmentDropzone`/`DatasetPicker`/`NewResearchPage` 补齐失败附件就地重试、忙碌态禁用删除、论文正文栏受控状态、PDF 返回焦点恢复、超长粘贴截断告警与模板 URL 参数同步。
- **Batch 6 · 多 Key 池编辑与管理页交互**：`ModelProfileEditor` 将 WebKit 专用 `-webkit-text-security` 文本框升级为跨浏览器 `<input type="password">` 多行凭据池（支持多行粘贴自动拆分、显隐切换、实时有效/去重计数与显式清空全部 Key），补齐空模型禁用、筛选保留已选项与无障碍提示；`HistoryPage` 补齐只读角色隐藏批量/删除列（含桌面/移动端只读网格）、筛选与分页 URL 同步、划词选字不误跳行与表头 `rowgroup`；`LibraryPage` 补齐表单回车提交、导入锁输入、已选 PDF 移除/清空、切换清错与就地错误提示；`SettingsPage`/`QualitySettings` 消除退格回跳 `0`、为加载失败增加重试、禁止静默取消最后一个默认检索档案并修复 `IntersectionObserver` 高频重建；`AgentSquarePage`/`SearchProfilesManager`/`SearchKeyCard`/`AgentCardEditor` 补齐表单提交、打开编辑器聚焦滚动、状态重置与拖拽防误关；清理核心视图裸数字 `z-index` 与粗指针触控热区。
- **欢迎扉页重做（Atelier Monolith）**：按用户要求全面重构 `WelcomePage.tsx`、`IntroPlate.tsx`、`introRender.ts` 与 `views/welcome.css`，移除重叠绝对定位胶囊、红色下划线、三色光锥与穿字贝塞尔杂线；升级为建筑级三段 CSS Grid 构图、极简单色装裱框、高对比黑曜石/象牙奢雅主快门（动态读取实际按钮中心触发虹膜揭幕）与带光学镜片菲涅尔球壳、弹簧阻尼三维球面视差及测地弧核验脉冲的真三维天球对勘星盘。已通过本地无头 Chromium 2x DPR 实拍审查 1440×900（浅色/深色）、1280×720（浅色）与 390×844（深色）四组视口，零重叠且包体更轻（`cssGzipBytes` 64,155 B、`initialGzipBytes` 125,804 B）。

**验证记录**（本地回归，未部署、未调用真实付费模型）：
- 后端静态检查：`python -m ruff check deep_research tests` 0 错误；`python -m mypy deep_research` 299 个源文件 0 问题。
- 后端测试（按独立运行分列，不重复累加）：
  - 新增专项回归 `tests/test_deep_audit_backend_fixes.py`（12 项）及关联 API/SSE/流式套（`test_api.py`、`test_sse_disconnect.py`、`test_streaming.py`）：首轮在 `test_api.py::test_remote_stream_does_not_replay_same_type_terminal_from_old_attempt` 暴露远程 tail 游标与覆盖写 `save_events` 冲突（445/446）；分离 `hub_cursor` 与持久游标后重跑相关 4 文件 **129 passed**。
  - 首轮大集合非 PG 回归（29 文件，含权限、边界、多 Key 池、查词、目录仓储、限流、QA 恢复、Worker、arXiv、资料库、数据表、渲染、LaTeX/XLSX 等）：上述 1 项修复前 445/446，修复后对应 4 文件 129/129 通过。
  - 第二波集成/目录/附件/交付/问答回归（11 文件，排除下方 1 项环境 DNS 用例）：**80 passed**；其中 `tests/test_binary_uploads.py` 在与 `test_catalog_task_paths.py` 同进程连跑时暴露既有全局 `api.app.state.catalog` 清理隔离问题（3 项报错 `no such table: runtime_config_revision`），单独运行 `tests/test_binary_uploads.py` **4 passed**。
  - 工作台后端套 `tests/test_workbench.py`：**76 passed**（1 条既有 `ziamath` 弃用警告）。
  - **环境观察（非本批回归）**：既有未提交用例 `tests/test_catalog_api.py::test_model_profile_accepts_multiple_keys_without_returning_secrets` 在本机 Fake-IP/TUN DNS 下因 `api.infercom.ai` 解析为保留网段返回 422；未放宽生产 SSRF 校验。
- 前端全量验证：
  - `npm run lint`（ESLint）0 错误 0 警告；`npx tsc --noEmit` 0 错误；`npm run test:browser:check` 0 错误；`npm run api:check`（OpenAPI 类型同步）通过。
  - `npm run test`（Vitest 全量，含新增 `src/lib/deepAuditFixes.test.tsx` 7 项）：**95 个测试文件、758 passed (758)**。
  - `npm run build` 生产构建通过；`npm run check:bundle` 包体预算全通过（Initial JS 395,372 B / gzip 125,816 B；Initial CSS gzip 15,614 B；Total CSS gzip 64,502 B）。
- **边界与未做项**：未运行全仓 ~4,800 项 pytest、PostgreSQL 专项、受控 Chromium E2E、真实模型评测及生产部署；所有改动保留在本地工作区待审阅与按需提交。

### 翻译专用模型与多 Key 渠道（2026-12-01，已部署；整页 PDF 翻译于 12-02 本地退役）

**目标**：为 PDF 划词语境解释提供独立角色配置，并让一个模型档案能安全保存同渠道的多个 API Key；遇到单 key 余额不足或限流时，在没有输出内容前切换到同档案的可用 key。最初实现还包含页译；用户于 12-02 决定去除整页 PDF 翻译，因为译文没有解决与公式、图表和页面排版的对应问题。该功能已在本地移除，未部署。此前 3 个模型的小样本只验证了译文中的若干数字/公式/引用标记，不代表普遍翻译质量；`MiniMax-M3.1-Flash` 的推荐结论不作为当前已验证的在线可用结论。

**计划范围**：模型档案的加密凭据池与脱敏编辑；`reader_translation` 专用角色；翻译渠道的 401/403/402/429 key 切换只在调用未产出内容前发生，已开始输出的请求不重放；本地词表未命中时，仅用户明确点击后才把选词和 PDF 同行上下文发给该角色，返回词性、语境释义和句译。增加的 Alembic 0046 仅含模型档案凭据 JSON 列；不改研究提示词、交付门、报告内容或模型 token 预算。

**实现**：模型档案支持最多 100 个有序 key，服务端逐个 Fernet 加密存储、API 仅返回条数和尾号；保留旧单 key 请求语义。专用 `reader_translation` 角色用于划词上下文解释，未绑定时兼容回退 `paper_reader`。`/api/reader/lookup` 仅在用户点击“用翻译模型解释本句”后接收选词及最多 1,600 字符上下文，返回词性、语境释义与整句译文。整页翻译前端、两条按页翻译 API 和进程内页译缓存已在 12-02 本地退役；PDF 页文本提取保留给页范围问答及来源绑定。旧问答中的 `selected_translation` 等冻结字段保持读取兼容。401/403/402/429 在未产出内容时切换凭据；402 冷却 24 小时、429 遵循服务端 Retry-After；已有生成输出时不跨 Key 重放。

**验证与发布**：非 PG 后端全量 **4,795 passed、2 skipped、84 deselected**（1,230.15 秒）；相关迁移/catalog/reader 定向 **112 passed**；前端 **94 文件、767 passed**；受控阅读器 Chromium **9 passed**；OpenAPI、tsc、ESLint、生产构建/包体、mypy（299 个源文件）及改动文件 Ruff 均通过。全量回归保留 1 条 `ziamath` 弃用警告。Aliyun 运行快照 `48241bdabf2c…` 已上线，DB 从 0045 升到 0046；服务 healthy、重启 0 次，公网 `/readyz` 200，首页及 7 个核心 JS/CSS/词表资源与本地构建逐字节一致。切换前研究/问答活动数为 0。首次 activation 被路径白名单拒绝，未改动生产；只加入经核对的项目根 Compose 文件精确路径后重建候选，完整事实和回执见 [发布记录](RELEASE.md)。未调用线上翻译模型；Infercom 模型档案、三个 key 和 `论文翻译` 角色绑定**尚未写入生产配置**，用户需在管理 UI 配置后体验。

### 整页 PDF 翻译退役（2026-12-02，本地实施，未部署）

**决定与范围**：按用户要求移除 PDF 单页/全文模型翻译功能及其前端入口、后端生成接口与页译缓存。保留原 PDF 阅读、即时本地词表、用户明确点击的 `/api/reader/lookup` 语境解释、PDF 页范围问答、独立翻译角色和模型档案多 Key 支持。历史问答中已有的段落/译文绑定字段及服务端快照读取保持兼容；不删除 PDF 页文本解析能力，因为它仍服务页范围问答来源绑定。仅本地改动，不部署。

**验收**：网页端不再出现“翻译本页/翻译全文”入口，OpenAPI 已不暴露两条按页翻译路由；原 PDF 读取、划词本地查词与上下文解释、当前页问答及旧问答数据兼容测试通过。非 PG 后端定向 **91 passed**；前端定向 **4 个测试文件、72 passed**；受控 Chromium **5 passed**（上传 PDF 桌面/手机入口、无页译控件、PDF 画布/右栏布局稳定、当前页提问绑定）；浏览器类型检查、OpenAPI 类型生成检查、前端构建、bundle guard、改动前端 ESLint、相关后端 Ruff 与 3 个后端文件 mypy 均通过。只对相关测试集合验证，没有跑全仓回归。**未部署**；线上仍是已部署旧快照，需后续授权发布才生效。本批没有真实模型调用、账号配置修改或用户数据清理。

### 全面审查修复（2026-12-01，本地完成，未提交、未部署）

来源：12-01 对项目做的四路只读审查（核验修订链、调度与事件流、工作台前端、阅读器），确认的问题按五组修复，每组只改自己负责的文件，修复前先写能复现问题的测试。五类硬安全门（引用越界、无依据数值、来源版本冲突、文件损坏、权限边界）、`SUPPORT_POLICY_VERSION` 和核验模型的输出结构都没动。

- **阅读器安全与后端**
  - 堵住凭内容 id 读取他人 PDF 的越权路径（权限边界硬门）。建任务时用上传凭证核对每个 `stored=True` 附件（`attachments.verify_submitted_originals`），服务端把属主、哈希和大小写进 `scratch["attachment_originals"]`；阅读、按页翻译、问答、幻灯片裁图、摘要重解析统一改走 `read_task_original`。派生任务沿用这份登记（`derivation._MATERIAL`）。
  - 旧任务没有登记表时，只有任务属主本人有该文件的上传登记才能读原版；凭证机制之前上传的文件需要创建者重新上传一次，旧任务的原文图页裁图停用。
  - 编号标题和贡献列表（`2. Related Work`、`1. We propose…`）不再被判成参考文献（`translation_page.py`）。只传文件的精读任务，默认问题带上文件名或粘贴正文的首行（`paper_input.py`）。
- **核验修订链**（交付格式版本 74→75）
  - 一段核验没跑完不再让整轮修订停下：只要还有确定性问题就继续修（`prose_review.revisable` 的 `incomplete_only`）。
  - 全文已确认缺失、只差范围限定的句子只给「补上范围限定」一种改法，只修措辞、不撤回（`support.ABSENCE_WORDING_ONLY`）。
  - 只剩表格单元格问题时保留原稿，不整篇重写，交付前修复也跳过这一轮（`stop_reason="table_cells"`）。
  - 统一「停滞」与「可计问题数」的口径（`revision.STALLED_STOPS`、`countable_issues`）；写作者逐字规则与缺失写法、归纳句与分析句的提示词冲突改为同一口径。
  - F32 只计能进入报告的发现；写作素材列出未覆盖的子问题，要求在局限里写明。
  - 分级撤回：开启 `progressive_revisions` 的任务，只有上一轮已修订、仍判不支持的段落才允许撤回。
  - 写作或修订遇到 `InputCapacityError` 时按优先级裁剪证据后重试一次（`material_trimmed` 事件）；`_salvage_tables` 不再吞掉租约丢失、让出等控制流异常。
- **调度与事件流**
  - 一个子问题流式中断只记到它自己，其余子问题跑完；拿不到供应商名额时停止接收新子问题，等在途调用结束再让出（`scheduler.research_dag`）。
  - 续跑不再重复调用模型抽实体或重做失败的 L3 分类（`intent_router`）。
  - 切片到期只在队列里有等待任务时才让出；续跑只取最大事件序号挂上 hub，不再读出并回放全部事件历史。
  - 写作进度计入「是否有进展」的指纹，保存了新草稿的超时重试不会被判无进展终止（`writing_progress`、`execution_policy`）。
  - 输入容量检查移到拿供应商名额之前。
  - `/stream` 开头先发一帧注释，修掉客户端早断时 GZip 中间件导致的 `No response returned` 500 日志；实时事件不再每条重读两次库；任务让出后事件流重新挂到下一次执行的 hub，不再永久降级为 0.5 秒轮询。
- **工作台前端**
  - 课题调研的澄清追问整块不可操作（追问区在被禁用的 fieldset 里）已修。
  - 任务记录翻页后批量删除会删到上一页勾选项：翻页清空勾选，只删当前页可见的已选项。
  - 模板、项目、步骤、进展、产物、结构化报告读取失败时显示错误和重试，不再显示成空态；资料库纳入、排除、删除失败有就地提示。
  - 提交前校验与后端对齐：「仅指定材料」无材料时禁用、问题框 2000 字上限、额度用完和附件解析期间禁用。粘贴的论文正文存入草稿（上限 20 万字），退出登录时清除。
  - 显示附件 `notice` 和资料库 `parse_notice`（超长 PDF 截断说明）。任务页在 SSE 正常时不再每 4 秒轮询完整详情。
- **阅读器前端**
  - 查词支持词形还原（复数、过去式、进行时、比较级，另有 ECDICT `exchange` 生成的 260 条不规则变形）、带标点和跨行连字符的选区，补约 150 条高光谱计算成像术语和约 30 个大写缩写。未收录时明确提示，不调用在线翻译。
  - 新增「翻译全文」：从当前页往后再从第 1 页翻回，一次一个请求，复用按页缓存；可暂停、继续、停止；429 按 15、30、60、60 秒退避，不可译页标为跳过并给出原因。**后续决定**：整页翻译能力于 2026-12-02 按用户要求从本地 UI/API 退役，原因是译文未实现与公式、图表和页面区域的结构对应；尚未部署，线上状态仍是上一份已发布版本。

**这轮没做**：Azure 整句快译（需要用户用自己的账号开通免费资源）；等名额期间占着运行名额（设计取舍，暂不动）；删除从未启用的 `TaskCallBudget` 死代码。

**验证**：
- 后端全量回归 `python -m pytest -q -m "not pg"`：首轮 **4786 passed、2 failed**、2 skipped、84 deselected（1185.69 秒）。失败的 2 项是 `test_provider_backpressure.py` 中按旧行为断言「名额繁忙时取消其余子问题」的用例（`wrapped` 两种参数）；新行为下在途子问题永不结束，用例超时。按新口径改写为「在途子问题跑完、不被取消、不启动后继子问题、仍带 `retry_after` 让出」，连同调度回归和 DAG 调度测试共 45 项通过。改动只涉及这一个测试文件，没有重跑全量。
- `mypy deep_research` 298 个文件 0 问题；ruff 的 33 条报错都在 `docs/archive`、`docs/validation` 的旧探针脚本里。
- 前端：vitest 94 个文件 770 项通过；tsc、eslint、OpenAPI 类型对齐、生产构建、包体检查通过。
- 没做：受控浏览器回归、PostgreSQL 专项、真实模型任务、部署。

### 跨功能审查八项修复（2026-12-01，已部署）

**发布状态**：已随 `1549636` 上线。下文的定向回归和未部署说明保留为开发阶段记录；本次发布回归、备份、线上只读核对与回滚入口见[发布记录](RELEASE.md)。未在线提交付费模型任务。

假设：把论文正文与要求、读取与生成、会话与请求分离，并从同一数据源投影状态，可修复上轮八项可复现问题。范围仅限论文输入、词项检索、OA 来源范围、交付清单、问答与资料库错误态。固定判据与原始失败见 `artifacts/cross-feature-review-20261201/index.json`；本批增量基线与回执另存 `artifacts/cross-feature-repair-20261201/`。不改既有材料、报告、权限或模型配置，不重置前批差异。

- **材料与检索**：精读和评审的新任务用 `paper_text` 指定原文，`query` 只作要求或论文链接；新契约不以字数猜测原文，历史单框快照沿用原语义。预览、创建均接受至 200,000 字符的独立原文，超限拒绝、不截尾，重复提交仍绑定原文。资料库 SQL 候选和最终排序对句末点归一，内部小数、缩写及技术符号保留。OA PDF 来源的定位和标题带实际截断范围，引文正文不掺入系统说明。
- **读取与交互**：已发布交付清单按当前版本指针读取；正常页面打开、刷新、重新聚焦不提交生成。没有版本时仅研究权限可主动生成；只读用户可读自己的已有版本。新问答与重试分开，问答列表及详情从同一请求模式投影，未知不作直接回答，混合另列。资料库的项目、目录、来源和片段均区别读取失败与空结果，提供重试。
- **验证记录**：319 项后端与 172 项前端定向回归通过；收尾另跑 78 项后端边界与 26 项受影响页面单测，不重复累加。原样本按新契约单列回放：161 字要求不建任务、长正文分别成功提交、内存/SQLite 中两个标点变体一致、129 页只读前 128 页的说明传至每个选中来源。受控 Chromium 21 项通过；最终生产构建 + 真实 HTTP + 隔离 SQLite 的 3 项浏览器用例通过。OpenAPI、类型检查、lint、生产构建与包体检查通过。使用说明见[工作台指南](RESEARCH_WORKBENCH.md)。
- **首轮与边界**：保留旧接口测试仍按 `query` 传正文、缺少角色上下文的页面测试、以及 SQLite 追加消息未保存模式时的首次失败，均与修后记录分开。隔离浏览器验收亦观察到任务事件流 `/stream` 的 `No response returned` 日志；未确定根因，不把它计入八项修复或推断为线上故障（根因随后查明为 GZip 中间件扣住首帧，已在上节「全面审查修复」中修复）。没有全仓或 PostgreSQL 专项回归、真实模型科研质量评估、生产写入或部署。

### 论文精读：上传后选择精读或对照阅读（2026-12-01，已部署）

上传双入口与本地词表已随 `1549636` 上线，公网入口、阅读器和词表资源与验收构建匹配。

假设：附件本身足以指定精读对象，查看原版不需要先生成报告。范围为上传登记、共用的原件/按页翻译通道与论文精读入口；接续上一轮划词讨论，先验证能在原版上就地查阅术语。保留既有运行、问答、模型配置与未提交的选段绑定修复。不创建外部账号。以空输入、显式操作、归属、返回/刷新与手机交互为判据；增量回退参照 `artifacts/reader-entry-20261201/baseline/`，不重置工作区。

- **入口与接口**：`paperRead` 带有效附件时，浏览器可以不提交 `query`；服务端补齐模板任务说明，其他模板仍校验输入。也可以只打开自己的已上传 PDF，对照阅读不建 run；按页翻译沿用已有的版本校验、并发、限流和去重。多个 PDF 可切换，同一页面返回精读时附件仍在。非 PDF 可做精读，不伪造原版。
- **接续划词**：双语阅读器在 PDF.js 字形层上就地查英文词/术语；ECDICT 高频子集 6,322 条和短语补充均在本地匹配。不把选择发给第三方，未命中不转用模型。词表和 MIT 许可随前端与 wheel 分发。未接通云端整句翻译、未实现一键全文翻译或增加 OCR。
- **验收**：相关后端 158 项、前端单测 107 项、受控 Chromium 阅读器 9 项和相邻工作台入口 3 项通过；另用隔离 SQLite、真实 HTTP 与生产前端构建验证上传、进入对照、返回、跨用户拒绝，1 项通过。桌面/手机空输入、多 PDF 切换与刷新、按实际字形坐标双击以及缩放后查词分别有用例。OpenAPI、类型、lint、构建和包体检查通过；隔离构建的 wheel 内词表/许可与源文件逐字节相同。回执见 `artifacts/reader-entry-20261201/`。
- **首轮与边界**：针对旧阅读器的首次后端检查 39/40，因 PDF 响应头偏离原契约而失败；修正后通过，初次 XML 保留。真实浏览器集成曾遇到端口占用和夹具依赖未带齐，均发生在用例执行前；未抢占端口，改用独立端口和新库完成。未接入付费服务、未验证真实模型译文质量，未推送或部署。使用路径见[工作台指南](RESEARCH_WORKBENCH.md#精读中的按页对照翻译)。

### 精读上线后：真实 PDF 的文字顺序与选段绑定（2026-11-30 本地修复，2026-12-01 已部署）

此项修复随 `1549636` 发布，以下为当时的首轮与独立样本验收记录。

冻结 BERT 第 1、2 页和 Transformer 第 2 页的文件摘要、原版分栏区域和顺序判据后，首次离线验收 **2 页通过、1 页失败**。BERT 首页右栏一行因混排字体被拆成四块，同一基线的词按字框顶边排序时错位。三页的原版字节、受控译段索引、切页后原选段及重复点译检查均通过，不能据此判断译文语言质量。

本批只处理精读文字层的同一行碎片与选段身份。假设：同一 PDF 文字块内、同栏、同基线且紧邻的正文碎片应在送译前按横坐标合成一行；历史问答快照不可重解，新旧段号不能混用。用几何正反例、冻结页回放和另留的 GloVe 首页检查；不改论文、报告、首页或主题。首轮证据与批前文件分别见 `artifacts/reader-paper-acceptance-20261130/first/`、`baseline/`，可按本批差异单独回退。

- **修复与兼容**：有相邻正文行作为依据时才重组同一原生文字块内的英文碎片。BERT 原页裁框读作 `Encoder Representations from Transformers.`，旧实现把 `from` 移到句号之后，新实现与原页一致。翻译返回原文段落顺序与边界的 SHA-256，选段提问时重新核对；旧标签页在分段已变化的页上收到明确提示，不静默改用新段号。已有问答恢复仍读原快照，不回填新摘要。
- **验收**：原三页回放全部通过（不改写首轮成绩）；未用于定位的 GloVe 首页首次通过，78/78 条符合条件的正文行可唯一定位且无逆序。最终 Python 定向运行 100 项通过，其中含原三页回放；前端单测 48 项、实际 Chromium 6 项通过。OpenAPI、前后端类型、目标 Ruff、ESLint、隔离生产构建和包体检查通过。[原行对照](../artifacts/reader-paper-acceptance-20261130/row-comparison.json)与[独立样本回执](../artifacts/reader-paper-acceptance-20261130/holdout-first/glove-1.json)保存在本地，不随发布打包。
- **边界**：验证了选定页的原文顺序、选段绑定及旧快照兼容；没有调用真实翻译模型或验收译文质量，没有运行全仓回归或发布。现网版本仍以[发布记录](RELEASE.md)为准。

### 论文精读：原译并排与就地提问（2026-11-30，已部署）

本批把上一试用版的右栏二选一改为「译文 + 可收起的问答」，不改独立翻译产品范围、首页和导航。假设：把发送时的文档版本、页码和可选的原段索引绑定到问答，可以在切页、切换手机原译标签和恢复请求时仍回答同一处。实现、定向测试和受控截图与下方上一批记录分开，不以样例译文代替真实模型验收。保留回退基线 `artifacts/reader-bilingual-dock-20261130/baseline/`。

- 本地行为：PDF 精读默认左原文、右译文，底部输入；译文仍按页明确点译。问答可折叠、拖动和扩大，移动端在原文和译文视图均可提问。可用当前页、指定原段（译文仅作选句注释），也可明确改为整篇；服务端在问答提交时校验文档归属和字节摘要，冻结真实原文。继续和修订不以当前浏览页重新取材。既有报告、导览和问答来源设置保留，不改写原件或导出。
- 验证：本轮相关前端 8 个文件 124 项通过；实际 Chromium 页 6 项通过（桌面两栏 765.28 / 562.72 px、间距 16 px 与基线一致，展开对话约占右栏 36%）。后端离线 QA 和邻接矩阵 242 项通过、11 项排除；收紧快照校验后，重跑影响范围 77 项通过，计数不累加。OpenAPI、前后端类型、目标 Ruff、前端 ESLint、隔离生产构建与 bundle guard 通过。截图和测量见 `artifacts/reader-bilingual-dock-20261130/reader-layout-evidence.json` 同目录。
- 范围：本地试做未调用真实付费模型、未改数据库结构。后续按明确授权经 Git 同步并上线，见[发布记录](RELEASE.md)；公网资源与本地验收构建相符，真实论文翻译/回答效果待人工验收。前一试做及其结果保留如下。

### 文献翻译：从布局样稿到精读页本地试用（2026-11-30，未部署）

- 设计提案：翻译可单独打开，也可从已有精读任务的当前页进入。桌面保留原文栏，在右侧切换译文与精读问答；手机按同一页切换原文和译文。不新建研究任务、不覆盖原文，不把译文写成精读报告。
- 本地样稿 `artifacts/reader-translation-layout/index.html` 内置两页固定示例，可离线打开。Chromium 实测 1280×850 浅色和 390×844 深色：两个入口、翻页、切回问答时的页码和窄屏切换通过。截图 `desktop.png`、`mobile.png` 与样稿同目录；这些是本地产物，不随部署发布。
- 样稿阶段没有翻译实现。下面的本地试做单独验收，不将样稿验证计为 PDF 解析、模型翻译或保版导出通过。

**随后启动本地试做**：仅从现有论文精读的原版 PDF 进入，在右侧切换问答与按页译文。不复刻离线样稿的视觉样式，不新增首页或导航入口，不改全局主题和原有默认双栏。按所看原件校验后才允许用户点译；验证用受控模型与本地 PDF，不部署。既有工作树文件与受控浏览器基线保存在 `artifacts/reader-translation-trial-20261130/`，用于比对本批实际增量。

- **本地已接入**：阅读器按物理页码和 PDF 原字节 SHA-256 绑定请求；后端只从有权查看的任务读取该文档，调用精读模型按页翻译。只有点击「翻译本页」才提交，翻页、回到原问答不触发生成；按用户/任务/文档/版本/页复用结果，翻译和新建研究的限流桶独立。仅处理可解码的文字层，未知或不能完整处理的页面不展示假译文。
- **验证**：100 项相关前端单测和 5 项受控浏览器用例通过，OpenAPI 对齐、TypeScript 与隔离生产构建/bundle guard 通过。真实 UI 在 1440×900 浅色、390×844 深色下，默认面板几何、背景和圆角与试做前一致；覆盖 PDF 第 2 页画布、手机原译切换、问答草稿和迟到响应。后端验证包括登记文档与属主、扫描/超限、两栏顺序、数字和公式样例及不自动重放，不代表所有论文的翻译质量。
- **边界与回退**：未发布、未使用付费模型，真实论文语言质量待验；没有独立上传入口、OCR 或保版导出。相对试做前本地文件做增量比对，回退应只撤本批阅读器、翻译接口与注册的改动，不能还原整个工作树。使用路径见[工作台指南](RESEARCH_WORKBENCH.md#精读中的按页对照翻译)。

### 2026-11-29 并行优化批次（2026-11-30 随 `6aaa9ba` 上线）——交接说明

**发布状态**：本批已随 `6aaa9ba` 上线，之后的 `1549636` 继续包含。下文「未部署」「线上仍是 11-22 快照」等说法是当时的开发阶段记录；「遗留与建议」里的写作进度指纹、`InputCapacityError`、缺失子问题提示、前端截断说明四项已在 12-01 全面审查修复中处理。

**用户要求**：用并行子代理快速深入了解项目，找出可优化升级的地方并直接实施，方向包括提示词设计、任务编排、边界问题处理、用户交互体验、前端渲染。中途用户明确：**不要跑全量回归，先做代码改进**。所以本批只跑了改动相关的定向测试，全量回归、真实模型任务和部署都没做（见文末「接手须知」）。

**分工方式**：第一轮四个子代理按方向并行，各自只改划给自己的文件；第二轮从第一轮「发现但没做」的项里再分四组。跨文件的接线由主会话完成。

**取舍原则（沿用用户此前的决定）**：模型调度和提示词优先；交付门往「放宽、标注后交付」的方向走；检出问题从根上处理，不靠撤回掩盖。引用越界、无依据数值、来源版本冲突、文件损坏、权限边界这五类硬安全门不放松。

#### 第一轮（已完成，定向测试通过）

**A. 提示词设计**（`prompting.py`、`workbench/support.py`、`workbench/prose_edit.py`、`workbench/writers.py`、`workbench/writing_prompt.py`、`agents/researcher.py`）

1. 核验者选摘录的口径与程序逐句比对对齐。`support.py` 的 `_SYSTEM` 说明程序按引用角标和句号切句、带数字或专名的句子须有一条所选摘录写出该数字或专名，不要多列无关摘录。针对线上 33% 的「核验判支持、摘录对不上」。
2. 局部修订者补上写作者的逐字规则。新增共用的 `VERBATIM_RULE`，供写作者 v2、旧版提示、幻灯片和修订者四处使用。遇到「专名或数值不在所引摘录里」时，按「改引或补引 → 拆句 → 删改」的顺序处理，禁止删掉必需的专名、数字或限定条件来绕过比对。
3. 分析句写法跟随核验开关。新增 `accepts_report_analysis(contract)` 和 `synthesis_rules(accept)`，核验者、写作者、修订者共用同一个判定。策略关闭时给严格写法，消除必然的退回。
4. 旧版写作提示和幻灯片（`writers.py` 的 `_EVIDENCE_SYSTEM`）的缺失类写法统一到 `absence_rule`，新增 `evidence_rules(template, contract)`。
5. F34：抽取提示要求陈述里的专名、数值、比较对象、条件和因果都要在引句里写明，不加引句没有的评价词。
- 核验模型输出的 JSON 结构、`SUPPORT_POLICY_VERSION`、核验记录签名都没改。核验提示的 `prompt_sha256` 会变，它只用于来源记录，已有核验缓存照常复用。写作者和抽取者的系统提示进入了进度身份，升级后恢复的进行中任务会按新提示重算这两步。
- 测试：新增 `tests/test_prompt_alignment.py`（8 项）。相关 42 个测试文件共 763 项通过。

**B. 任务编排**（`workbench/quality.py`、`workbench/revision.py`、`workbench/writing_progress.py`、`workbench/gates.py`、`workbench/issue_tiers.py`，接线在 `writers.py`、`publish.py`、`report/service.py`、`content_revision.py`、`derivation.py`、`completion_repair.py`）

1. F30：修订轮数按进展自适应。`QualityPolicy.progressive_revisions` 默认开启，设置页按 schema 自动出现。`revision_floor()` 定保底轮数：轻量档 1 轮，其余档 2 轮。做满保底后，只有上一轮问题数下降至少三分之一才继续，上限为设定的「最多返工次数」；否则以 `diminishing_returns` 停下。核验没跑完的条目不计入问题数。
   - 旧任务冻结的策略里没有这一项，所以旧任务仍按固定轮数，草稿身份不变。
   - `completion_repair._STALLED` 已加入 `diminishing_returns`：因进展不明显停下时，不再单独跑一轮交付前修复。
2. F32：少数子问题抽取失败不再拦下整份交付。`gates.py` 新增 `processing_coverage`、`blocking_processing_failures`、`source_processing_gate`。
   - 全部失败、过半失败（恰好一半不算）、或其余子问题没有任何发现时，仍是硬门。
   - 少数失败时门为 `warn`，标注「交付内容只用了其余 N 个子问题的素材」后交付。
   - 写作停止、交付门、报告文档、继续修订、派生这五处调用点都已改用新函数。
3. 模型名额排队超时不再结束修订。修订写稿和局部修订（`writers.py` 的 `local_revision`）遇到 `ProviderBusyError` 时，只要有持久写作进度和名额协调器（`revision._busy_yield`），就往上抛给执行层走 resource_wait，之后从同一轮续上。
- 交付格式版本 73→74（`publish.delivery_fingerprint`）。旧任务中少数子问题失败、停在待复核的，重新打开交付时会按新规则标注后完成。
- 测试：新增 `tests/test_revision_scheduling.py`（16 项）；`tests/test_processing_failures.py` 新增少数失败用例；`tests/test_scenario_efficiency.py` 改了 1 个断言（新任务轻量档上限为 2）。相关 8 个文件共 137 项通过。

**C. 边界处理**（`llm.py`、`library/ingestion.py`、`tools/oa_pdf_fulltext.py`、`tools/base.py`、`tools/{brave,serper,tavily}_search.py`、`tools/tavily_pool.py`、`api.py`、`http/errors.py`、新增 `http/user_text.py`）

1. 模型输出：`_InlineReasoning` 流式分流开头的 `<think>…</think>` 思考块，跨 chunk 切开的标签也能处理，思考内容走 `reasoning_delta` 事件。`extract_json` 依次做：去掉思考块、优先在代码块里找、用 `raw_decode` 取第一个完整对象、容忍末尾逗号；空回复给出明确报错，顶层数组不冒充结果。失败仍抛 `JSONDecodeError`，原有重试逻辑不变。
2. PDF 与链接导入失败时给出中文原因和处理办法，覆盖加密、扫描件、损坏、把网页另存为 PDF、403/404/429/5xx、超时、动态渲染网页等情况。
3. 识别 UTF-16 带 BOM 的文本文件。
4. 用户输入：`clean_question` 去掉不可见控制字符（NUL 会让 PostgreSQL 报 500，`\x0b` 会让 PPTX/DOCX 报非法 XML），拒绝空白或只有符号的问题。422 每项 `msg` 改为中文，响应顶层新增 `message`。
5. 检索：`bounded_query` 在词或中文分句边界把检索式截到 400 字符以内；检索式为空时不发请求；Brave 去掉高亮标签并还原 HTML 实体，避免逐字摘录对不上。
- 测试：新增 `tests/test_llm_inline_reasoning.py`、`tests/test_library_import_failures.py`、`tests/test_api_input_boundaries.py`、`tests/test_search_query_boundaries.py`。相关 19 个文件共 276 项通过，PDF 全文相关 110 项通过。

**D. 前端交互与渲染**（`frontend/src`；新增 `lib/routeModules.ts`、`lib/lazyWithPreload.tsx`、`components/RouteProgress.tsx`、`components/LazyQaAnswerBody.tsx`、`components/qaAnswerBodyLoader.ts`、`components/runFinishedPanels.ts`）

1. 路由懒加载和预取共用同一组 `import()`。侧栏、最近任务、任务记录行、「对照原文阅读」在悬停或聚焦时预取对应分包；首页点「开始研究」时同时下载任务页分包；浏览器空闲时依次预取常用页面，省流量模式和 2G 网络下不预取。顶部 2px 进度线只在确实等分包时出现，120ms 内完成的切换不显示，尊重减少动态效果偏好。
2. 问答页的正文渲染器（markdown + katex）改为按需加载，到达前先以纯文本显示。问答页首开从 154.9 KB 降到 22.8 KB（gzip，不含公共包）。
3. 任务页的阅读导览、人工验收、交付物三个面板改为懒加载，打印用的 DOM 不受影响。任务页首开从 200.8 KB 降到 185.5 KB。
4. 报告流式生成时跳过用不上的整篇公式整理。
5. 任务详情加载失败时可原地重试；发版后旧页面取不到已下线的分包时，提示「工作台已更新」并可一键重新加载。
6. 标签页标题跟随当前页面。422 错误优先显示后端顶层的中文 `message`（`api/client.ts` 的 `formatErrorBody`）。
- 检查：`tsc --noEmit`、`npm run lint`、`npm run build`、`check:bundle` 通过。首屏公共包 118.7→119.8 KB（+1.1 KB）。单测 638 项中 `RunPage.deliveryRetry` 1 项在全量并行时超时，改动前的基线同样如此，单独运行通过。

#### 第二轮（已完成，定向测试通过）

**E. 修订意见与核验补问**（`workbench/prose_review.py`、`workbench/revision.py` 的返工清单拼装、`workbench/support.py`）

1. 修订意见结构化。每条问题分四行：位置（「章节」一节第 k 段，表格会注明）、原文、问题、改法。
   - 原文给出问题所在的那一句，按以下顺序定位：核验者逐字指出的句子 → 程序比对时对不上的句子 → 切句后按引号原文、公式、缺失措辞、专名数字重合度定位 → 最后才退回段首截断（`problem_excerpt`）。
   - 改法优先复用现有文字（`absence_fix`、`_anchor_reason` 等）。
   - 长度有上限：原文 100、问题 220、改法 160 字，最多 20 条，整份清单约 7000 字封顶。
   - 修订循环本身的行为没改。
2. 补问重选摘录时，若核验者仍认为证据支持、只是找不到对得上的摘录，保持 supported（常量 `_RESELECTION_FALLBACK`），不再改判为 unsupported。程序的逐句复核仍会把这类段落记为「依据待定位」，交付时标〔待核〕，不撤回，事实门没有放松。`SUPPORT_POLICY_VERSION` 没变。
3. 核验者提示按单元类型按需拼接：评估后不做。能省下约 1000 字，但每次调用的大头是几万字的证据；按批变化的 system 提示还会让服务商前缀缓存失效。
- 测试：新增 `tests/test_revision_worklist.py`（8 项）；`test_verification_routing.py` 新增 1 项；`test_workbench.py` 中 1 项改为断言新格式。相关 23 个文件共 499 项通过。

**F. 编排并发与降级**（`workbench/writers.py`、`scheduler.py`、`workbench/quote_recovery.py`、`workbench/publish.py`、`workbench/issue_tiers.py`）

1. `assess` 里表格核验与正文核验并发（`writers._concurrently`）。
   - 一方失败时取消另一方并等它结束；异常原样上抛，不包成异常组。
   - 问题顺序与串行时一致，总并发仍由 `provider_limits` 按请求准入。
2. `scheduler.research_dag` 中子问题的意外异常不再静默丢弃，改记为 `extraction_call_failed:<类名>` 结果进入 F32 分级。事件里只写异常类名，不写异常消息原文。`TaskYield`、取消、租约丢失等控制流异常照常上抛。
3. 引文超长门分级（`quote_recovery.quote_length_findings`）。
   - 重新核验未成功的，或未被正文引用的超长摘录：记 `quote_excluded`，标注后交付，证据附录里略去这条摘录。
   - 被正文引用的超长摘录（`quote_overlong_cited`）：仍是硬门，因为降级会让未核验内容进入交付物。
4. 概念配图只用保底轮数（轻量档 1 轮、其余 2 轮），不跟着正文按进展多修；旧任务沿用原轮数。
- 测试：新增 `tests/test_assess_concurrency.py`（4 项）；`test_dag_schedule.py`、`test_quote_limits.py`、`test_figure_revision.py` 补了用例。最后一轮相关 15 个文件共 241 项通过。

**G. 交付渲染与边界**（`workbench/delivery/math_residual.py`、`delivery/pptx.py`、`delivery/markdown.py`、`delivery/mindmap.py`、`workbench/mindmap_delivery.py`、`workbench/publish.py`、`workbench/api.py`、`workbench/qa_api.py`、`library/`、`tools/oa_pdf_fulltext.py`、`workbench/attachments.py`）

1. F33：幻灯片与导图的公式规整。
   - 幻灯片：`settle_deck_math` 规整封面、页标题、要点和图表数据表，备注不加 `$`。每段按「规整稿 → 原文 → 按原文字符显示」逐级退回（`slide_text_fits` 检查行宽和公式转换），PPTX 不会因公式失败。
   - 导图：`settle_mindmap_math` 规整主题和节点；PNG 在 mathtext 解析失败时按原文字符画出。
   - 规整只作用于交付展示稿，定稿原文、节点核验和 scratch 都不改。没有结构化 deck 时的兜底幻灯片路径没有做规整。
2. 长用户文本清理不可见控制字符，覆盖合同预览、问答提问、会话标题、上传文件名、资料库名称与描述、资料导入的标题与正文。
3. 超长 PDF（超过 128 页）只解析前 128 页，`PdfDocument` 新增 `source_page_count`、`pages_truncated`、`truncation_notice` 三个字段。截断说明写进资料库的元数据和来源标题；附件新增 `notice` 字段，片段标题也带上截断说明，取证模型看得到。这条路径没有用会拒绝建任务的 `truncated` 标志。OA 检索拿到的超长 PDF 没有加截断标注。
4. 交付文件的 XML 非法字符统一用 `markdown.xml_text` / `xml_safe` 清洗。PPTX 原来没有任何清洗，DOCX 改为共用这一个函数。
- 测试：新增 `tests/test_structured_math_settle.py`（7 项，含幻灯片和导图端到端各一）、`tests/test_workbench_input_cleaning.py`、`tests/test_pdf_page_truncation.py`。相关测试文件 260 + 166 项通过。

**H. 前端第二轮**（新增 `components/reportRenderers.ts`、`DeferredReportView.tsx`、`EvidenceOverview.tsx`、`ReportStreamingText.tsx`、`lib/katexLoader.ts`、`lib/katexRuntime.ts`、`hooks/useRouteFocus.ts`）

1. 任务页的报告视图与打印版式改为按需加载（markdown + katex 约 130 KB），在后台预取。
   - 流式阶段的占位和报告视图的版面一致，渲染器到达时看不出切换。
   - 打印按钮会先等打印版式加载完再打开对话框。
   - 任务页首次打开从 185.5 KB 降到 44.7 KB（gzip，不含首屏公共包）。
2. 切页后焦点移到新页面的主标题，读屏软件会播报。首次打开页面、替换式导航、锚点跳转、有模态框打开时、页面已自己放好焦点时不接管。
3. 手机端修了三处横向溢出：卡片网格最小列宽、证据卡里的长链接、任务记录里整段是长链接的问题。正文中特别长的行内公式在窄屏上仍可能超出版心，需要真机看过再定。
- 检查：相关 18 个测试文件 199 项通过；`tsc`、lint、build、`check:bundle` 通过。首屏公共包 120.3 KB。

**主会话的合并核对**：
- 各组新增测试和跨组测试放在一起跑（17 个文件），181 项通过。
- `ruff check deep_research tests` 通过；`mypy deep_research` 检查 293 个文件 0 问题。

#### 遗留与建议（本批发现但没做）

- 前端没显示附件的 `summary.notice` 和资料库的 `metadata.parse_notice`（超长 PDF 截断说明）。
- OA 检索拿到的超长 PDF 没有加截断标注；单个 PDF 超过 100 万字符时仍直接拒绝。
- 写作提示没有告诉写作者缺了哪个子问题（F32 部分失败时），没法在局限一节写出来。
- `InputCapacityError` 仍直接抛出，应先按证据分批或裁剪后重试（同 F31）。
- 研究调度中 `TokenBudgetExceeded` 仍记为抽取失败而不是终止研究，与 `extraction.py` 一致，是否要改待定。
- `execution_policy.progress_fingerprint` 不含写作进度：写作步骤多次超时重试时，已保存新草稿也会被当作「无进展」。
- 线上 `provider_max_concurrency` 为 2，核验批次并发因此只有 2；在设置页调到 3–4，核验耗时大约能减半，不用改代码。
- 前端 Ctrl+P 早于打印版式到达时，那一次打印会缺报告版式；已完成的报告若比渲染器先到，会有一次版面变化。

#### 接手须知

- **没做的验证**：
  - 后端全量回归（约 4,500 项，本机约 25–30 分钟），按用户要求本批没跑。部署前必须跑一次：`python -m pytest -q -m "not pg"`，以带通过数量的汇总行为准。
  - 真实模型任务没跑，F30、F32 和提示词改动的线上效果没有数据。验证方法同 F24 和 F29：看待复核比例、待核条数、修订轮数与耗时的变化。
  - 没部署。线上仍是 2026-11-22 的快照 `caaa98026246`；2026-11-29 只读核对时，容器 healthy，没有进行中的任务。
- **已做的检查**：`python -m ruff check deep_research tests` 通过（全仓的 33 条报错都在 `docs/archive`、`docs/validation` 的旧探针脚本里，早已存在）；`python -m mypy deep_research` 检查 293 个文件 0 问题；前端构建通过，但没有重新构建用于发布的产物。
- **11-22 上线后已存在的本地改动**：`prompting.py`、`prose_edit.py`、`prose_review.py`、`quality.py`、`support.py`、`writers.py`、`writing_progress.py` 和两份测试在 11-22 发布后还被改过（核验分流和句子范围的后续工作），本批在它们的基础上继续改，下次发布会一并带上。
- **待用户决定、本批没做**：F25 放宽归纳句的核验口径；F26 先列论点再成文；nginx 给带哈希的静态文件设长缓存（F11，运维配置）；线上「最多返工次数」保存值（F20）。
- **按文件交接**：某个方向的上下文以上面列出的文件为入口，对应测试文件名就是验收入口。

### 2026-11-22 上线：近四批本地改动已部署到阿里云（未提交）

用户反馈「目前的核验机制以及交付门限过于严格」，并同意先行部署。已按源码快照流程把下面四节（标题仍写着「未部署」的 2026-11-21 各批：交付门升级、按原因分流、撤回、任务编排重设计）一并上线，快照 `caaa98026246`，交付格式版本 72→73，数据库仍为 0045，细节与回滚方式见 [上线记录](RELEASE.md)。

- 已核对：容器 healthy、公网 `/readyz` 200、首页与本地构建一致；全部 95 个旧任务的状态、累计 token、报告正文哈希与切换前相同。
- 未核对：新版本上的真实模型任务一个都还没跑，线上效果没有数据（F29）。
- 「过于严格」的反馈尚未处理：本批只解决了排版、版式与一处失败株连全部的问题，没有放宽任何事实核验规则。下一步先用线上已有的核验记录量化各条规则的拦截量与误拦情况，再提出放宽方案。

### 线上任务审计与交付门升级：系统自己能处理的问题不再拦住交付（2026-11-21，本地完成，未提交、未部署）

用户要求：项目部署在阿里云服务器，可以去查看；证据核验与产物门限机制暴露出严重问题，需要深度优化升级。本批先看线上数据再改机制。

- **线上审计怎么做的**：只读。经 SSH 查看了部署版本（镜像 `snapshot-52c7b5f040ac`，2026-11-16 部署，服务器代码 `12ec4d2a`；本地近三批改动都还没有部署），用数据库只读查询把全部 95 个研究任务的状态、完成记录与正文导出到本机 `artifacts/online-audit-20261121/runs.csv.gz`（该目录不入库），之后的统计与回放全部在本机完成。没有读取服务器上的密钥文件，没有写入、重启、部署或提交任务。服务器内存 1.87 GB、可用约 458 MB，没有在上面跑重负载。统计脚本与输出保存在同一目录的 `scripts/` 与各 `.txt`。
- **数据**：
  1. **结果分布**：95 个任务中待复核 61、完成 25、出错 5、取消 4。按月看，7–9 月的 14 个旧工作流任务全部完成；10 月工作台任务 2 完成、26 待复核；11 月 9 完成、35 待复核、5 出错、4 取消。11-04 之后的 38 个任务里 22 个待复核、9 个完成。
  2. **段落核验结论**：2,358 个正文单元里 1,999 个通过、359 个未通过。未通过的原因：核验模型判为支持、但程序认为所选摘录对不上 120 个（33%）；缺失或缺陷类断言被送去回查全文 96 个（27%）；核验模型判不支持或存疑 90 个（25%）；核验自身没跑完 35 个（10%）；公式写法与原文不符 18 个（5%）。前两类在上一批（见下一节）已按原因处理，线上的全量数据与当时 6 份样本的结论一致。
  3. **近期仍在拦截交付的硬门**（11-04 之后，不计转述其他门的 `render` 与 `revision`）：正文存在未渲染的公式语法 6 个任务（最近一次 11-16）；表格规格错误或单元格未通过 3 份综述（11-07、11-08、11-16）；PDF 表格排不下、PPT 图表说明超高等版式异常 3 个任务，其中 1 个数据分析任务 41 个单元全部通过核验，只因 PDF 一张表排不下而整个任务待复核。
  4. **修订为什么不收敛**：以「核验未完成」结束修订的任务有 17 个。其中 10 个任务（9 个文字类、1 个幻灯片）真正没有核验结论的只有 1–15 个段落（每份 31–101 个），其余有明确结论的问题段落因此一轮都没再改——最近一份综述是 101 段里 1 段没跑完，另外 21 个问题段落原样留下。另外，线上任务契约里「最多返工次数」都是 2，而调研、综述、数据分析、导图、幻灯片都按轻量档运行，「按任务调整修订强度」把它们限制为 1 轮；一轮修订后的问题数变化是 29→16、34→18、20→17、28→28。交付前修复有 34 个任务因「自动修订额度已用尽」被跳过（上上批已在本地改掉，未部署）。
  5. **用本地最新代码回放线上 88 份有正文的报告**（改动前）：仍有 11 份会被公式门拦下，全部是正文里没有加 `$` 的记号与算式（`z_{k+1}`、`4×10^-4`、`R^{n×nN_λ}`、`(Ψ^TΨ+ηI)^{-1}`、`RDLUF-MixS^2`、`\url{…}`），没有一例是渲染器不认已标记的公式。
- **诊断**（机制层面，不是单份报告的问题）：
  1. **门只有「拦下整份交付」这一种结果**。公式写法、表格规格、版式排不下都不是事实安全问题，而且系统自己有办法处理，却与引用越界、无依据数值同等对待。
  2. **一处失败株连全部**。一个段落的核验没跑完，整轮修订停下；一张表渲染不了并已从正文省略，错误记录仍被表格门当作硬门，三种正式文件全部不生成；一种格式排版失败，整个任务待复核。
  3. **修订轮次与问题规模不匹配**。轻量档只有 1 轮，而一份综述有上百个单元、二三十个问题（待用户决定，见 F30）。
  4. 核验模型的结论与程序的机械复核互相打架、缺失类表述各角色要求矛盾（上一批已处理）。
- **改动**（面向所有任务类型的交付门、渲染与修订循环）：
  1. **公式写法由程序收尾，不再拦截交付**（[`math_residual.py`](../deep_research/workbench/delivery/math_residual.py)）。写作阶段：不构成待核公式的记号（`z_{k+1}`、`4×10^-4`）由程序补上行内公式标记，字符不变、数值复核看到的数字不变，也不花修订轮次；带运算符的整段算式仍交给写作者补标记（程序替它加会凭空多出要逐式核对的公式）。交付出口（[`publish.py`](../deep_research/workbench/publish.py)）：核验已经结束，只剩排版——能排的整段排成公式，连字符方法名只把上标改成 Unicode 上标（`RDLUF-MixS²`），排不成公式的按原文字符以等宽字体显示并在括号配平处整体包住。只改交付展示稿，定稿原文与核验记录不动。修订轮次内没补上的公式标记不再作为遗留问题挂在交付上，改记为一条说明。
  2. **公式残留从硬门降为待核标注**（[`gates.py`](../deep_research/workbench/gates.py)、[`issue_tiers.py`](../deep_research/workbench/issue_tiers.py)）。Markdown 门与多格式一致性门给每条问题记代码；公式写法类（`math_markup`、`math_residual`）只标注，文件不计入失败格式。裸 HTML、页内锚点、未闭合代码块、图数不一致、文件自检失败仍是硬门。幻灯片与导图由结构化内容渲染，不做出口规整，其公式写法问题按标注处理。
  3. **表格：只放弃出问题的单元格，保不住才整表省略，省略后不再是硬门**（[`tables.py`](../deep_research/workbench/tables.py)、[`writers.py`](../deep_research/workbench/writers.py)）。修订轮次内规则不变：规格有错整张表不渲染，原因交给写作者去改。轮次用尽后先重渲染一次：漏列的单元格补为空，不存在、未通过核验或指标不符的发现编号去掉，这些格按「本次已核验发现未列」处理（数值列仍由代码补入同对象同指标的已核验数值），保住的表格照常逐格核验。行名重复、实验范围不一致、单位口径混合等仍保不住的表格整表省略并在原处注明；省略的表格与放弃的单元格作为交付说明列出，不再让其余内容没有正式文件。
  4. **个别段落核验没跑完，不拖停其余段落的修订**（[`prose_review.py`](../deep_research/workbench/prose_review.py)、[`revision.py`](../deep_research/workbench/revision.py)、[`prose_edit.py`](../deep_research/workbench/prose_edit.py)）。没有核验结论的段落只重新核验一次，不列入写作者的问题清单、不做局部改写；其余有结论的问题段落照常修订。全部问题都是核验没跑完、或过半段落没有结论（核验服务整体不可用）时才停下。导图节点与配图的核验沿用原规则。
  5. **版式排不下时换一种排法**（[`delivery/pdf.py`](../deep_research/workbench/delivery/pdf.py)、[`delivery/markdown.py`](../deep_research/workbench/delivery/markdown.py)、[`delivery/pptx_visuals.py`](../deep_research/workbench/delivery/pptx_visuals.py)）。PDF 里表格放不进版心或单元格文字越界时，把表格改为逐行列出（行名一项，其下每列一条「列名：内容」）再排一次，内容逐字保留并注明完整表格见阅读版与 Word 版；含公式的列表项连同子项比一页还高时改为跨页连续排版。幻灯片图表的口径说明在页面上排不下时，完整移入该页备注，页面上留一句指引。此前这三种情况都以整个格式生成失败告终。
- **没有改变的**：引用越界、无依据数值、错误算式、来源版本冲突、统计绑定、文件损坏、权限与地名边界等硬门；核验模型的输出格式与核验规则版本号；已完成任务的核验记录。表格仍只显示已核验发现里的数值，放弃单元格只会让表格少显示内容，不会显示未核验的内容。没有根据评测答案改写任何报告。
- **行为变化需要知道的**：
  - 以前因公式写法停在待复核的任务，现在会完成交付；排不成公式的地方读者看到的是等宽字体的原文写法。
  - 交付文件（含 Markdown 源）里的公式标记可能比写作者的定稿多：出口补的标记只在展示稿里。
  - PDF 里个别表格可能是逐行列出的形式，与阅读版、Word 版的表格外观不同，内容一致。
  - 修订后仍渲染不了的表格，保留时可能有单元格显示「未报告」；交付说明里会写明哪张表放弃了几处引用。
  - 有段落核验没跑完时，修订会继续进行，任务耗时相应增加（此前是直接停下）。
  - 旧任务重新生成交付文件时同样适用上述出口规整与门的分级。
- **验证**（证据在 `artifacts/delivery-gates/` 与 `artifacts/online-audit-20261121/`）：
  - 回放线上 88 份报告（只读，不调用模型）：改动前 11 份触发公式门；出口规整后 11 份的 Markdown、HTML、DOCX、PDF 全部没有残留，其余 77 份原样不变；规整两次与一次结果相同；写作阶段的标记没有多出任何待核公式，逐行比较数值复核所见的数字没有变化；表格行列数不变。
  - 新增 `tests/test_delivery_gate_reachability.py` 18 项、改写 `tests/test_raw_math_gate.py`（公式残留照常检出但只标注、其余 Markdown 问题与损坏文件仍拦截、发布包规整后各格式无残留）；`tests/test_pdf_tables.py` 两项改为新约定（表格版式仍然排不下、也仍然不裁剪，交付时逐行列出且内容不少）；`tests/test_math_delivery.py`、`tests/test_math_unglue.py` 中公式残留的断言由「判失败」改为「检出并标注」。
  - 后端：`ruff check deep_research tests alembic scripts eval` 0 错误；`mypy deep_research` 292 个文件 0 错误；全量 `pytest -m "not pg"` **4520 passed, 2 skipped, 84 deselected（1660 秒，pytest_exit=0）**。
  - 前端：本批未改动前端代码，未重跑前端检查
  - 未做：真实模型任务、线上部署与线上复测、PostgreSQL 标记用例。本批的线上效果要部署后才能确认（F29）。
- **回退方式**：改动前的完整工作区保存在本地引用 `refs/backup/pre-delivery-gates-20261121`（`f1469cd`）。
- **延后项与待用户决定**：见下方 F29–F34。

### 核验未通过的段落按原因分流：补证、统一缺失写法、不改坏已通过段落（2026-11-21，本地完成，未提交、未部署）

用户对上一批的反馈：「修不好的内容撤回」是治标不治本；并问各任务角色的提示词是否需要审查。本批先回到数据：把已保存的 6 份真实任务记录（`artifacts/acceptance/20261116-no-task-quota/`，综述、精读、评审、数据分析及两份续写）里 45 个未通过核验的单元按原因分类，再逐类处理，同时审查了规划者、抽取者、写作者、局部修订者、核验者五个角色的提示词。本批的样本是这 6 份；线上全部 95 个任务的统计在同日随后完成，见上一节「线上任务审计与交付门升级」。

- **数据（未通过的 45 个单元）**：
  1. **缺失/缺陷类断言被送去回查全文 16 个（35%）**。三份报告里触发全文回查的 19 段中，7 段由「缺乏」一词触发，内容其实是转述被引论文自己的结论（「端到端网络缺乏可解释性 [49]」「缺乏准确引导时隐扩散模型会损害重建 [51]」），还有「未见掩膜」（unseen masks）这样的术语。开放检索的来源多是检索片段而不是完整全文，回查无法确认「缺失」，这类句子怎么改都通不过。
  2. **核验模型判为支持、但所选摘录与句中专名或数值对不上 14 个（31%）**。逐条回放：9 个是程序的专名比对过严（实体写作 `CCoT (Ours)`、`Traditional model-based SCI reconstruction methods`、`RDLUF-Mix$S^2$`，原文写全称而正文写 `CASSI`，方法名里的指数 2 被当成待核数值）；2 个在此前的规则修正后已能通过；3 个是核验模型多列了无关摘录。这 14 个里没有一个是正文真的无据，上一批的撤回会把它们整段删掉。
  3. **核验模型判为不支持 12 个（26%）**，集中在摘要、方法对比、开放问题、结论：数量性概括（「多数工作报告的是仿真结果」）、把来源的目标写成已实现、由一条素材反推另一面、重述前文事实时漏掉引用、摘要里写入没有依据的背景判断。
  4. 核验自身未完成 1 个、公式写法与原文不符 2 个。
  5. **修订会改坏已通过的段落**：精读任务三稿的未通过数是 13 → 3 → 12，第二轮修订让问题变多。
- **提示词审查结论**：
  1. **缺失类表述三方互相矛盾**。写作者的硬性规则要求写「现有证据未给出…」；局部修订者的提示词写着「不能仅把‘论文未报告’改成‘所给证据未涉及’」；全文核查要求写「本次取得的全文文本中未见」。同一句话在三个角色之间来回被退。
  2. **退回原因就是修订者拿到的修改说明，但有两条不是写给修订者的**。「所选摘录缺少对应句中的数值或专名，请重新选择实际支持该句的依据」是对核验者说的，写作者无法「重新选择依据」；「全文来源不完整……不能将局部未见写成全文缺失」只说了不能怎样，没说这类任务里怎样写才能通过。
  3. **规划者不知道交付物有哪些章节**，子问题只覆盖现状与方法；**抽取者只抽「与子问题直接相关的关键事实」**，不要求抽取来源自述的局限、适用条件与比较结论。而综述模板要求写「各自假设与局限」「方法对比」「开放问题」，写作者到这几节没有素材，只能归纳。
  4. **章节契约把写作者推向无法核验的断言**：「开放问题」一节的要求是「指出具体缺口及其依据」，写作者据此写出「……缺乏统一处理」这类领域层面的缺失判断。
  5. **整篇重写的提示词没有要求保留已通过的段落**，只说「输出修订后的完整全文」。
  6. 写作规则里没有针对归纳句的要求，「每个判断都要有素材支持」过于笼统。
- **改动**（面向所有场景的核验、修订与取证机制，不针对任何单份报告）：
  1. **专名比对不再因写法不同而误拒**（[`support_alignment.py`](../deep_research/workbench/support_alignment.py)）：句中专名是发现实体名里一个完整的词即算对上；实体名去掉 TeX 记号后比对；正文写缩写、原文写全称时按连续单词首字母比对（不按领域维护缩写表）；方法名里的数字随实体名一起算已核验。回放的 14 个里 11 个因此直接通过。
  2. **摘录选错时补问核验者重选，程序不代选**（[`support.py`](../deep_research/workbench/support.py)）：核验判支持但摘录对不上时，若所引来源里确有对得上的摘录（或只是多列了无关摘录），带着「哪一句、缺什么」补问核验者一次；它重选后对上即通过，改判不支持则采用它的理由。所引来源里根本没有对得上的摘录时不补问，直接告诉修订者。显式算式算错不属于此类。补问调用失败时保留原判断，不变成「核验未完成」。
  3. **这类退回原因改写为修订者能照着改的说明**：哪一句、哪个专名或数值没有出现在所引哪条素材里；该专名若出现在未被引用的其他来源的摘录里，给出编号提示改引或补引（局部修订会自动带上该来源的摘录）。
  4. **转述来源自己的陈述不再回查全文**（[`fulltext_review.py`](../deep_research/workbench/fulltext_review.py)）：全文核查的目标判定新增 `source_statement` 一类——句中的「缺乏/不足/未见」是被引来源原文自己表达的局限、条件或术语。这类句子交回证据核对，必须有摘录直接表达才算支持，不能按编排说明免检。报告自己作出的缺失判断仍按原规则回查。
  5. **缺失类表述统一为一条写法，三方共用**（[`prompting.absence_rule`](../deep_research/prompting.py)）：开放检索的综合报告写「本次核验的证据未给出……」，该分句不带引用编号、不点名文献；取得论文全文的任务（精读、评审）写「本次取得的全文文本中未见……」并引用该论文，由程序回查全文。写作者按任务类型取对应的一条，局部修订者拿到同一条（删去原先那句禁令），全文核查退回时附上这类任务里能通过的改法；回查找到反例时明确写「原文已有该内容，请删去或改正」。
  6. **整篇重写不改坏已通过的段落**（[`prose_edit.restore_verified`](../deep_research/workbench/prose_edit.py)、[`writers.py`](../deep_research/workbench/writers.py)）：重写稿里未通过核验的段落，若上一稿同一章节有一段与它高度相似且已通过，换回原段落；换回后的正文重新核验，问题确实变少才采用。通过核验的新内容、新增与删去的段落都不动。重写提示词同时要求问题清单没有涉及的段落逐字保留（清单最多列 20 条，所以不声称这些段落已通过核验）。局部修订本来就只改未通过的段落，不受影响。
  7. **撤回收窄为最后手段**：核验模型判为支持、只是摘录对不上的段落不撤回，也不向局部修订的模型开放撤回；同一段若另有引用越界或无依据数值，仍按硬门撤回。
  8. **写作规则新增归纳句一条**（[`prompting.SYNTHESIS_RULES`](../deep_research/prompting.py)）：「多数」「主要」「已成为」这类概括只在素材原文有此表述时写，否则列举具体工作；目标不写成已实现；不由一条素材反推另一面；在对比、结论处重述事实带上同样的引用，按要求不带引用的摘要只写正文里已有引用支持的内容。综述「开放问题」「方法对比」「摘要」与精读「局限」的章节要求相应调整为落到来源指出的局限与条件。
  9. **取证环节覆盖局限与对比**：抽取者的提示词要求把来源原文明确写出的局限、失效或适用条件、比较结论、未解决问题同样抽取为发现（原文没写的不推断）；课题调研与文献综述模板新增 `evidence_needs`，规划者拆子问题时据此覆盖这些内容（没有任务契约的普通研究不加）。
  10. 核验者提示词补充：不支持或存疑的理由要写明是哪一句、缺哪项依据；该事实在本批证据的其他引用编号下有摘录支持时写出编号。续写旧任务时，旧记录里因专名比对被拒的段落重新判定。
- **没有改变的**：引用越界、无依据数值（终稿复核按所引发现的陈述与引句核对）、错误算式、来源版本冲突、文件损坏、权限边界等硬门照旧；核验模型的输出格式、核验规则版本号（`SUPPORT_POLICY_VERSION`）和已有任务的核验记录不变，已完成任务的交付物不受影响；全文回查的覆盖与逐字引文校验不变，报告自己作出的缺失判断仍须回查；「依据必须由核验者指认」不变——程序不替它挑摘录，既有用例 `test_optimistic_verdict_cannot_bind_unrelated_evidence`（多列一条不相干的摘录即拒绝）未改断言；没有根据评测答案改写任何报告。
- **放宽了什么，边界在哪**：第 1 项放宽的是程序的专名比对，这是语义核验之后的机械交叉检查，不是事实门。仍然拒绝的情况有对应用例：摘录点名的是另一个方法、全称拼不出该缩写、实体名里没有的数字。方法名里的数字随实体名算已核验，意味着恰好与方法名里数字相等的数值不会被这道检查拦下，仍由核验模型的语义判断与终稿数值复核把关。
- **行为变化需要知道的**：
  - 核验调用会略增：有段落的摘录对不上、且所引来源里有可换的摘录时，每批多一次只含这些段落的补问；整篇重写后换回段落时，多核验一遍内容或上下文变了的段落。
  - 核验模型判为支持、修订后摘录仍对不上的段落，现在保留在正文里并标「待核」，不再撤回（F28）。按回放样本这类应当很少，真实比例待验证。
  - 抽取者与规划者的提示词变了：正在进行中的任务若在升级后恢复，检索抽取进度按新提示词重新计算。
- **验证**（证据在 `artifacts/verification-routing/`）：
  - 离线回放（只读，不调用模型）：6 份真实记录中 14 个「核验判支持、摘录对不上」的单元，11 个在现行代码下原选择直接通过，3 个进入补问重选，0 个需要修订者改正文。
  - 新增 `tests/test_verification_routing.py` 28 项：实体写法、缩写全称、方法名数字不误拒，另一个方法、拼不出的缩写、实体名里没有的数字仍拒绝；补问一次后对上即通过、改判不支持采用其理由、仍对不上保持拒绝、所引来源没有可换摘录时不补问、补问失败不变成核验未完成、算式错误不补问；转述来源陈述不扫全文、必须由摘录支持、不能按编排说明免检；两类任务的退回原因都附可通过的改法；写作者、局部修订者拿到同一条缺失写法且该写法确实不触发/能通过核查；重写提示词要求保留已通过段落；核验判支持的段落不撤回、不开放撤回、同段有无依据数值仍撤回；被重写改坏的已通过段落换回、新内容与跨章节不换；写作者整篇重写后换回并通过；规划者拿到取证需要、普通研究不加；核验模型输出格式未变。
  - 后端：`ruff check deep_research tests alembic scripts eval` 0 错误；`mypy deep_research` 292 个文件 0 错误；全量 `pytest -m "not pg"` **4,499 通过、2 跳过、0 失败（1,765 秒）**。
  - 前端：本批未改动前端代码，未重跑前端检查
  - 未做：真实模型任务、线上环境、PostgreSQL 标记用例。提示词改动的实际效果只能由真实任务确认（F24）。
- **回退方式**：改动前的完整工作区保存在本地引用 `refs/backup/pre-verification-routing-20261121`（`54d9ee3`）。
- **延后项与待用户决定**：见下方 F24–F28。

### 交付门限：修不好的内容撤回，不搁置在交付物里（2026-11-21，本地完成，未提交、未部署）

用户反馈：任务总是停在「待复核」或交付物里带「待核」，拿不到一份完整的交付物；要求识别到不符合之后必须处理，而不是放在那里不管。本批通读了交付门限与修订链路（`completion`、`issue_tiers`、`gate_classification`、`revision`、`writers`、`prose_edit`、`prose_review`、`completion_repair`、`report/validation`、`publish` 的内容门部分），结论是**检出强、处理弱**：检查能把问题逐段找出来，但处理手段只有「让模型再改一次」，改不好就原样留在交付物里或扣住整份交付。

- **问题与依据**：
  1. **修订是唯一的处理手段，且三种情况一停全停**。写作循环在问题清单与上一版相同（`no_progress`）、局部修订没有一段可采用（`revision_failed`）、任一段核验没跑完（`verification_incomplete`）时结束（[`revision.py`](../deep_research/workbench/revision.py)、[`writers.py`](../deep_research/workbench/writers.py)）。前两种还会让交付前修复一并跳过。S95 的线上综述 `1c98b061` 就是全文目标遗漏被记为核验未完成、没有再调用正文修订，22 条待核原样留下。
  2. **交付前修复与写作阶段共用一份修订次数**（[`completion_repair.py`](../deep_research/workbench/completion_repair.py)）。写作者把次数用完——恰恰说明还有问题——交付前那一轮就以「自动修订额度已用尽」跳过。线上管理员保存的「最多返工次数」是 2，轻量任务是 1，所以这一轮经常不执行。
  3. **没修好的内容只有两种去向，都是搁置**。可修订问题：段落原文保留，交付物里追加 `〔待核：原因〕`；硬门问题：任务停在 `needs_review`，HTML、Word、PDF 一律不生成。
  4. **终稿复核已经把出问题的段落删掉、其余全部通过，仍被判失败**。[`report/validation.py`](../deep_research/report/validation.py) 的部分保留路径产出的是一份干净的正文，但 `_report_validation.fallback` 仍记为真，[`publish.py`](../deep_research/workbench/publish.py) 据此追加 `task_content` 失败门，整份交付停在待复核。
  5. **局部修订不允许撤回**。[`prose_edit.py`](../deep_research/workbench/prose_edit.py) 把空替换和结构变化一律视为不合格，证据确实不支持的段落只能一轮轮换说法。
- **改动**（面向所有场景的修订与定稿机制，不针对任何单份报告）：
  1. **修订结束后撤回仍未获证据支持的段落**。新增 `prose_edit.withdraw_units` 与写作者的收尾步骤：修订循环结束后，核验者判为不支持或存疑的段落，以及引用越界、数值无依据、算式错误所在的段落，整段撤回，其余正文逐字不变；撤回后的正文照常重新检查，问题没有减少就保留原稿。这一步不调用写作模型。撤回的段落与原因记入修订记录 `withdrawn`，在交付面板「写作返工」一项下逐条列出，质量概览显示撤回段数。
  2. **撤回的边界**：只撤单个段落和单行列表项；不清空章节（一节只剩一段时保留并留给后续修订）；不动标题、表格行、表题、代码与公式块、摘要译文；不把正文删到篇幅硬门（模板下限的六成）以下；核验自身没跑完的段落不撤回；文体、排版和核验记录状态类问题不是撤回理由。
  3. **局部修订时模型可以撤回**：对核验者判为不支持的段落，提示词说明「删去无依据内容后没有可保留的事实时返回空替换」，同样受上一条边界约束。
  4. **终稿复核删段后其余通过即为定稿**：`fallback` 只在整篇换成素材摘要或中性占位时为真；部分保留不再追加 `task_content` 失败门，被删段落记入 `withdrawn`，完整原稿仍存为 `unapproved_draft` 供后续修订。
  5. **交付前修复不再受写作阶段修订次数限制**：这一轮本身只执行一次（`_completion_repair` 记录保证恢复后不重复）。只在自动修订关闭（次数为 0），或只剩待核条目且上一轮已停滞时不启动；仍有硬门问题时即使停滞也执行。
  6. **交付前修复按问题性质选择做法**：局部修订上一轮已停滞，或交付检查拦下的问题不在逐段核验范围内（篇幅、章节、任务要求）时，带着这些问题整篇重写，而不是再改一遍个别段落；逐段问题以这一轮的重新核验为准，上次没跑完、这次已通过的段落不再交给写作者，原稿原样保留。
  7. **核验没跑完先重试一次**：同一稿只重试一次，且只重判没有结论的段落（已有结论的取自缓存），仍未完成才按核验未完成处理。
  8. **可调**：质量策略新增 `withdraw_unresolved`（设置页「撤回修不好的段落」，默认开启）。关闭后回到原行为：段落保留并标「待核」。任务创建时冻结的策略里没有这一项的旧任务按原行为执行，写作进度的身份标识不变。
- **没有改变的**：引用越界、无依据数值、错误算式所在的段落仍然不进任何交付文件；来源版本冲突、文件损坏、权限边界、核验记录过期或未覆盖、统计绑定等硬门照旧；整篇回退为素材摘要仍判失败，没有用摘录替换正文；没有改写作提示词（局部修订提示词仅在开放撤回时追加一句）、检查阈值与历史评测报告；局部修订失败后不盲目整篇重写的既有约定保留（`tests/test_writer_recovery_paths.py` 未改断言）。
- **行为变化需要知道的**：
  - 交付物会比以前短：修不好的段落被删掉而不是标注后保留。撤回了什么在任务页可查，但**不在交付文件正文里**。
  - 引用越界或数值无依据的段落被撤回后，任务从「待复核、无正式文件」变为「完成、正式文件齐全」。这是本批最大的行为变化，对应测试由 `test_bad_citation_end_to_end_still_needs_review_without_formal_files` 改为 `test_bad_citation_never_reaches_any_delivered_file`。
  - 交付前修复执行得更多，token 消耗相应增加；撤回后紧随其后的段落因上文变化需要重新核验一次。
- **验证**（证据在 `artifacts/delivery-repair/`）：
  - 新增 `tests/test_unresolved_withdrawal.py` 24 项：撤回后其余正文逐字不变、不清空章节、列表项与相邻块不粘连、可撤回范围、核验未完成不撤回、核验记录状态问题不撤回、排版问题不撤回且不向模型开放撤回、无依据数值段落撤回、撤回造成新缺口或跌破篇幅硬门时保留原稿、开关关闭与旧任务按原行为、核验未完成重试一次、写作次数用完后交付前修复照常执行、停滞后改用整篇重写、已由重新核验解决的旧问题不触发重写。
  - 改写的既有用例 5 项（`tests/test_issue_tiers.py`、`tests/test_scenario_efficiency.py`）：原先锁定「引用越界即整份待复核」「部分保留即待复核」「次数用完即不修复」，现改为新约定，并各保留一条开关关闭时的原行为用例。
  - 后端：`ruff check deep_research tests alembic scripts eval` 0 错误；`mypy deep_research` 292 个文件 0 错误；全量 `pytest -m "not pg"` **4,470 通过、2 跳过、1 失败**（84 项 PostgreSQL 用例未执行，1,925 秒）。失败的是 `tests/test_render_process.py::test_real_bundle_timeout_reuses_completed_formats`：渲染子进程超时被终止后，重试时读取控制文件报 `PermissionError`（Windows 文件句柄未及时释放）；当时本机同时在跑前端构建。该用例单独重跑 5 次均通过，所在文件 16 项全部通过，渲染相关代码与该测试本批未改动。没有为拿到全绿结果重跑全量。
  - 前端：`npm run lint`、`npx tsc --noEmit`、`api:check` 通过；Vitest **84 文件 / 620 项全部通过**（新增 2 项）；`npm run build && npm run check:bundle` 通过（首屏 CSS gzip 14,494 字节，与上一批相同）。
  - 离线探针：对段落紧邻公式块、嵌套列表、有序列表、文末段落、相邻两段、CRLF 正文、段落后接标题共 7 种结构执行撤回，块结构保持完整且重新核验通过；紧邻表格之前的段落按表题处理，不撤回。
  - 未做：真实模型任务、线上环境、PostgreSQL 标记用例、浏览器端到端。撤回比例与成本没有真实数据（F19）。
- **回退方式**：改动前的完整工作区（含未跟踪文件）保存在本地引用 `refs/backup/pre-delivery-repair-20261121`（`f1a5786`）。不回退代码也可以在设置里关闭「撤回修不好的段落」回到标注行为（第 4–7 项不受该开关影响）。
- **延后项与待用户决定**：见下方 F19–F23。
- **后续修正**：同日下一批（见上一节）把撤回收窄为最后手段——核验模型判为支持、只是所选摘录对不上的段落不再撤回，改为先让核验者重选依据。

### 任务编排重设计：场景入口分层、领域档案与删除自定义工作流编排（2026-11-21，本地完成，未提交、未部署）

用户提出精简任务场景以突出特点，并指出自定义工作流编排不合主题；随后授权「按你的思路重新设计」并允许并行子代理。本批按 5 条互斥文件轨道并行实施，协调者先落地跨轨道接缝、最后统一集成验证。未改写作提示词、审核阈值、历史评测报告或任何证据门；未做数据库迁移。

- **问题与依据**：
  1. 首页七个入口里，幻灯片、思维导图本质是交付形式，数据分析是一条与取证链无交集的独立管线（[模板表](../deep_research/workbench/templates.py)、[工作流表](../deep_research/workflows.py)）；它们与四个文献类场景并列，稀释了「取证、逐字核验、带引用写作」这条主链。
  2. 高光谱取证约定与四张代码渲染固定表原先挂在 `hsi_review` 工作流上。工作台模板都会显式指定自己的工作流，规划器是否追加取证约定取决于题目是否恰好同时命中领域词和某条综述类意图规则，触发不稳定；确定的入口只有「课题调研 → 高级调校 → 编排流程」下拉，而选它会换成旧的综合角色收尾，不走调研写作者的质量返工链。
  3. 自定义工作流编排是转向工作台之前的产物：只对课题调研生效，用户自连的每张图都是未经验证的旁路，且与「不检索 / 快速 / 深度」三档策略概念重复。本地库仅有 2 条自建流程（7 月、8 月），线上使用情况未查。
- **设计**：任务由三个正交选择决定——**场景**（模板）× **取证策略** × **领域档案**；工作流由场景和策略唯一确定，没有用户自选或自建的流程。
  1. **入口层级**：`TaskTemplate.entry` 取 `primary`（课题调研、文献综述、同行评审、论文精读）、`derived`（幻灯片、思维导图）或 `retired`（数据分析），随 `GET /api/templates` 下发；首页只列 `primary`，历史任务仍能取到其余模板的说明。
  2. **派生贯通**：可派生的父任务从开放检索的调研/综述扩大到指定材料综述和论文精读。指定材料类父任务派生出的任务仍是「仅指定材料」契约，带走 `attachments`、`intake_sources`、`paper_sources`，`provided_corpus` 门照常执行；材料未登记、未完整导入或没有已核验证据时在创建前拒绝并说明原因。同行评审、数据分析不可派生；粘贴全文的论文精读没有可逐份核对的文件或链接，也不可派生。
  3. **领域档案**：新增 [`deep_research/domain_profile.py`](../deep_research/domain_profile.py)。课题调研或文献综述的题目带显式高光谱 / 计算光学限定词时，建任务时写入 `scratch["domain_profile"] = "hsi"` 并随 checkpoint 冻结；规划器据此追加取证约定，报告文档在调用方未指定 `include_hsi_tables` 时按档案附固定表，修订与补充研究子任务继承档案。调用方显式传 true / false 时行为与改动前逐字节一致（子代理并排加载改动前后的模块，在带档案、无档案、旧 `hsi_review` 三类任务上比对 152 项全部一致）。
  4. **删除自定义工作流编排**：后端删除 `/api/workflows/custom` 四个路由、仓储增删改查、相关 DTO 与编排器按名回查逻辑；前端删除「研究策略」页、画布与编辑器共 12 个文件、`@xyflow/react` 依赖及约一千行专属样式，新建任务页去掉「编排流程」下拉。角色广场随之只保留「定制内置角色」，不再新建独立卡片（独立卡片原本要靠自建流程引用）。
- **保留与兼容**：`workflow_def` 表、ORM 模型与迁移未动；`WorkflowEngine`、`orchestration/*`、`workflows.py` 一行未改，checkpoint 里冻结着自建或图定义的旧任务仍可恢复（新增 `tests/test_legacy_workflow_definition.py`）。`POST /api/runs` 仍接受直接用 `template=slides|mindmap|dataAnalysis` 创建，6 条独立幻灯片/导图流程与数据分析管线保留，供既有调用方和验收脚本使用；`hsi_review` 等旧流程按交接规范默认保留。已有的独立角色卡仍可编辑、删除。
- **验证**（证据在 `artifacts/scenario-redesign/`）：
  - 后端：`ruff check deep_research tests alembic scripts eval` 0 错误；`mypy deep_research` 292 个文件 0 错误；依赖锁检查通过；全量 `pytest -m "not pg"` **4,443 通过、2 跳过、0 失败**（84 项 PostgreSQL 用例未执行），1,755 秒。全量运行期间又改过前端、文档与脚本，读取这些文件的测试单独重跑 9 项通过。
  - 前端：`npm run lint`、`npx tsc --noEmit`、`npm run test:browser:check` 均 0 错误；`npm run api:generate` 重新生成后 `api:check` 一致；Vitest **84 文件 / 618 项全部通过**；`npm run build && npm run check:bundle` 通过（首屏 JS `384,362 B` / gzip `121,578 B`，首屏 CSS gzip `14,494 B`，全部 CSS gzip 由 `67,101 B` 降到 `61,490 B`，JS 分包由 42 个降到 36 个）；受控浏览器回归 **62/62 通过**。
  - 隔离浏览器集成套件 13/14 通过。失败的 `integration-main.spec.ts › real render receipt retains old bytes…` 是导出停在「导出中」：用同一探针对重构前快照复测，导出同样一直 pending，属本批之前已存在的问题（夹具以 `DR_EXECUTION_MODE=worker` 启动，渲染队列无人消费），本批未处理。
  - 未做：PostgreSQL 标记用例、真实模型任务、线上环境、带档案任务按需导出的真实渲染（PDF / LaTeX / XLSX 进程）。派生测试的父任务是手工构造的，没有从真实 `paper_read` / `lit_review_provided` 流程跑出父任务再派生。
- **基线说明**：本批基于 `d49f41b` 加继承的未提交工作区，其中 11-19 晚间的一批改动（代码评审缺陷回归 `tests/test_review_regressions.py`、资料库项目与语料库的重命名和级联删除、DOI 导入回退 Crossref 摘要、`starlette>=0.46`）此前未在本文件登记；上面的全量回归是在包含它的工作区上跑的。上一条记录里 `src/api/client.test.ts` 的 11 项失败在当前工作区已不复现（24 项通过）。
- **回退方式**：重构前的完整工作区（含未跟踪文件）保存在本地引用 `refs/backup/pre-scenario-redesign-20261121`（`4ea42f9`），未改动分支与暂存区；可按文件 `git restore --source=<该引用> -- <路径>` 回退，或整批对比 `git diff <该引用>`。
- **延后项与待用户决定**：见下方 F14–F18。

### 前端渲染性能、布局架构与静态构建交付四轨优化（2026-11-19，本地完成，基于 `d49f41b` 及继承工作区）

按用户要求分 4 条互斥文件轨道实施前端渲染、问答/PDF、构建与交付、布局与样式架构优化（严格保留既有未提交改动、未修改任何历史评测报告、业务提示词或审核阈值）：

- **问题与依据 → 原职责与目标职责**：
  1. **长报告/科学表格/目录导航运行时渲染开销（Track A）**：`RunPage` 非预览态常驻隐藏 `<PrintableReport>` 导致流式与重渲染时双份全量解析 Markdown/KaTeX；`ReportView` 点击 `[n]` 触发整篇重解析；`StructuredDocumentPreview` 对纯文本单元格也实例化 `<Markdown>`；`MathText` 无缓存；`RunSectionNav` 监听整棵工作台树并每帧 `getBoundingClientRect()`。现改为 `PrintableReport` 在 `beforeprint`/点击打印时通过 `flushSync` 按需挂载并 `memo` 化；`ReportView` 引入 `ReportCitationContext` + `memo(ReportMarkdownBody)` 隔离点击重解析；`StructuredDocumentPreview` 增加纯文本快路径并复用 `documentsMap`；`MathText` 记忆化段落与 KaTeX HTML；`RunSectionNav` 按区块选择器过滤 `MutationObserver` 记录并缓存 `stickyOffset`。
  2. **问答流式合帧、PDF 定位加速与焦点陷阱统一（Track B）**：抽取 `QaPage` 与 `ReaderPage` 重复的提问/流式/恢复/取消状态机为共享 `useQaStreamSession`（含首帧立即输出 + 50ms 批合帧）；新增 `streamingBlocks.ts` 将 `QaStreamingAnswer` 已完成段落与末尾活跃块拆开，避免 $O(N^2)$ 全文重解析；`QaMessageView` 及页级派生/定位回调 `memo`/`useCallback` 稳定化；`PdfViewer` `PdfPage` `memo` 化并优先扫描 `preferredPage` 邻域窗口（未命中再 4 页并发扫描）；`PdfRegionPicker` 补齐 `useWasm: false` 与 4M 像素上限离屏位图隔离；合并 `useDialogFocus`/`useModalFocus` 到支持嵌套弹窗引用计数的 `useFocusTrap`。
  3. **构建瘦身、KaTeX 冗余字体剔除与后端静态交付（Track C）**：`vite.config.ts` 新增 `stripKatexLegacyFonts()` 剔除 KaTeX `.ttf`/`.woff`（保留 `.woff2`）、补齐 `pdfjs`/`katex`/`markdown`/`workflow-canvas`/`react-vendor` 分包并加 Vitest 测试期 `@layer` 展开插件；`WorkflowBuilderPage` 延迟加载 `WorkflowEditor`（含 `@xyflow/react`）；`check-bundle.mjs` 增加首屏 CSS gzip 预算（`<= 30 KiB`）、`.mjs` 体积检查与零旧 KaTeX 字体断言；`deep_research/api.py` 新增 `GZipMiddleware(minimum_size=1024)`（排除 `text/event-stream`）、`/assets/*` 强缓存（`immutable` / `pdfjs/*` 7 天）与 HTML `no-cache`；清理 `.dockerignore` 失效规则并排除测试/预览脚本。
  4. **生成式画布降频、合成层光斑与 `@layer` 按路由 CSS 拆包（Track D）**：`CelestialCanvas` 补充 `visibilitychange`、`prefers-reduced-motion` 与欢迎页 `paused` 休眠，阅读态降频至 ~15fps（首页 ~30fps）并预分配星丛坐标数组；`pageBackdrop.ts` 改用独立 `.backdrop-lamp` 合成层 `translate3d` 位移（不再写 `:root` CSS 变量）；`App.tsx` 懒加载 `WelcomePage`/`OnboardingTour`、`RecentRunsPopover` 展开后再拉取 `/api/runs`、移除 `<Outlet />` 外层 `key={location.pathname}` 避免建会话整页卸载、移动端抽屉打开时对 `.main-column` 加 `inert`；样式全量迁移至 `@layer base, surfaces, primitives, shell, views, print;`、引入 `--z-*` 令牌、按路由页面拆出 `views/*.css` 与 `print.css`、修复 `.celestial-dock::before` 嵌套模糊失效、消除 `.qa-layout`/`.reader-layout` 44px 视口溢出、`qa-context` 层叠遮挡与粘性边栏高度限制，并收敛共享 `.evidence-drawer` 到 `primitives.css`。
- **实测前后对比与验证结果**：
  - **包体与交付实测**（`npm run build && npm run check:bundle`）：首屏 JS `407,254 B`（gzip `129,463 B`）→ `386,336 B`（gzip `122,053 B`）；首屏阻塞 CSS `339.1 kB`（gzip `52.3 kB` / 总 `60,609 B`）→ `75.52 kB`（`initialCssGzipBytes: 14,516 B`，降约 **72%**）；构建产物零 `KaTeX_*.ttf`/`.woff`（剔除 40 个冗余字体文件，原占 `816,780 B` / `797.6 KB` 源码字体，保留 20 个 `.woff2`），`dist/` 总计 `12.46 MiB`。
  - **前端检查与测试**：`npm run lint`（0 错 0 警告）、`npx tsc --noEmit`（0 错）、`npm run test:browser:check`（0 错）全部通过；全量 Vitest `npm run test` **87/88 文件、614/625 用例通过**（唯一失败为未触及的继承改动 `src/api/client.test.ts` 中 `beforeAll(() => vi.stubGlobal('window', ...))` 导致的 11 项存储用例失败）；Playwright 受控真实浏览器回归 `npm run test:browser` **59/59 全部通过**（含 9 视口 × 明暗双主题）。
  - **后端测试与静态检查**：`python -m pytest -q -m "not pg" tests/test_frontend_delivery.py tests/test_api.py` **110/110 通过**，`ruff check` 0 错，`ruff format --check tests/test_frontend_delivery.py` 通过，`mypy deep_research/api.py` 对 `api.py` 0 错（仅报告未触及继承文件的 3 处既有报错）。
- **回退方式与延后项**：本批改动独立于前端源码、样式、`vite.config.ts`、`deep_research/api.py` 静态托管段及 `.dockerignore`，可按上述文件范围精确回退，不触碰继承修改。`frontend/src/api/client.ts` 拆分与 `frontend/src/types.ts` 派生收敛因存在工作区继承未提交改动，留待后续继承改动稳定后单独成批实施。

### 全栈工作台契约、通用学科去耦、角色贯通与门禁归类升级（2026-11-18，本地完成，基于基线 `f3bad51`）

在完成安全回滚基线提交（`f3bad51`）及全栈只读审查后，按 `docs/REFACTORING_HANDOFF.md` 边界分 4 条无冲突轨道并行实施通用编排、门禁投影与前端交互收敛（未改动历史评测报告、未引入累计 Token/调用硬上限、保持数据库与 OpenAPI `schema.d.ts` 兼容）：

- **问题与依据 → 原职责与目标职责**：
  1. **通用学科意图与抽取去耦（`P0-A1`）**：原 `intent/rules.py` 的 5 条 `hsi_*` 规则匹配无学科限定的通用学术词（如「文献综述」「方法对比」「数据集调研」「可复现性」），且 `Researcher.SYSTEM` 对一切课题硬编码光学波段/色散元件字段；现改为仅当查询或上下文包含显式高光谱/计算光学限定词时才命中 `hsi_*`，`Researcher.SYSTEM` 改为通用实验条件优先、光学字段按领域条件适用，前端 `RunPage.runIncludesHsiTables` 同步收窄至 `hsi_review` 或无非光学模板覆盖的历史高光谱运行。
  2. **门禁错误码归类与纯建议项归一（`P0-A2`、`P1-B1`）**：原 `workflow_state.classify_issue` 按中文子串（`"一致性"`、`"格式"`、`"原文"`）归类，将同行评审核对失败误导为「去重新生成文件」、将引文措辞对齐误归入「补证据」；现升级为优先消费 `gate.name` 与 `finding.code`，并将 `scholarly.py` 的 `paired-frame` 设为 `"warning"`，在 `gate_classification.py` 与 `DeliverablesPanel.tsx` 中将零阻断/零待核的纯建议门禁归一为通过（不再虚挂「1 项需处理」）。
  3. **自定义角色卡全链路贯通与单篇论文豁免双源门禁（`P0-A4`、`P0-A6`、`P1-C3`）**：`SlideWriter` 与 `MindmapWriter` 重写 `system_prompt` 并统一接入 `write()` 与 `WritingProgress` 哈希，修复自定义角色卡静默失效及 `SlideWriter.postprocess` 的 `_run_settings` 读取路径；在 `AttachmentReader`、`PaperIntake`、`ReviewEvidenceCoverage` 补齐 `apply_researcher_role_card`（保留 JSON 抽取契约）；在 `writers.py` 与 `report/service.py:requires_corroboration` 统一对 `input_kind == "paper"`（`peerReview` / `paperRead`）豁免跨源双源门禁，前端 `SettingsPanel` 在单篇模式下同步禁用并说明。
  4. **数据分析台账边界、模板契约与后置溯源补齐（`P0-A3`、`P0-A5`、`P1-B2`、`P1-B3`、`P2-2`）**：移除 `DATA_ANALYSIS` 中被 `DataAnalyst` 忽略的无效 `attachment_reader` 步骤并在前端隐藏数据分析附件框，为 `analysis.check_numbers` 补充 `图 N / 表 N / 公式 N` 结构引用与 `0.01/0.001/99%` 掩码；修正 `templates.py`（补齐 `AUTO_RESEARCH` / `MINDMAP` 的 `accepts_attachments=True`、移除 `PEER_REVIEW` 仅贴摘要误导、对齐 `PAPER_READ` 局限性表述）、`gates.py` 幻灯片页数文案、`quality.py` 问答修订次数说明及 `workbench/api.py` 的 `continuation_source` 导出；前端 `NewResearchPage` 按模板隔离 `tierChoice`、在无检索模式收起空转档位单选（保留今日额度徽章）、清理 `#workflow` 重复 `quick` 项、补充指定材料空输入预警，并在 `ReadingMapPanel`、`RunNextStep`（`done + 待核` 下的「补充研究」按钮）与 `RunTaskSummary` 补齐枚举与溯源链接。
  5. **问答引用安全定位、精读页码锚点与画布克隆修复（`P0-A6`、`P1-C1`、`P1-C2`）**：`QaPage` 与 `QaAnswerBody` 过滤 `workspace.invalid` 死链，支持本地引用角标 `[n]` 联动定位右侧卡片与开启 `文献检索` 示例的 `web` 源；`pdfMatch.ts` 与 `ReaderPage` / `PdfViewer` 新增页码提示解析（`parsePageHint`）与长分块子句锚点匹配；`workflowTemplates.ts` 与 `WorkflowBuilderPage` 修正克隆内置 `hsi_review` 的终态报告节点校验。
- **实测验证与回退方式**：`python -m ruff check deep_research tests scripts eval`（0 错误）、`ruff format --check`（全部通过）、`python -m mypy deep_research`（291 个源文件 0 错误）、`python scripts/check_dependency_locks.py`、`npm run api:check`（OpenAPI 类型一致）全部通过；后端 `pytest -q -m "not pg"` 跨 Track 2 套件 **495 项通过**、跨 API/工作台/门禁/角色/统计联调套件 **371 项通过**（0 失败）；前端 `npm run lint`（0 警告）、`npm run build && npm run check:bundle`（首包 gzip `129,463` 字节）、全量 Vitest **86 文件 / 613 项全部通过**（新增 23 项单测）、Playwright 受控真实浏览器回归 **59/59 项全部通过**。尚未处理项：线上真实模型独立样本前后对比评测及服务器部署待用户确认后另行执行；如需回退，可直接基于本地 Git 基线提交 `f3bad51` 按文件或整批回退。

### 全站前端 Celestial Stage V2（无界星轨剧场 × 聚光灯创作舱）重构（2026-11-18，已归入基线 `f3bad51`）

用户验收第一版后指出仍保留传统后台骨架与灰卡其套娃框模板感，明确选定「方向 A：无界星轨剧场 × 聚光灯一体式创作舱」并授权打破旧双栏表单 DOM 约束、同步更新前端布局测试。本批仅修改 `frontend/` 源码、前端测试与样式文档，不改动后端编排、提示词、审核规则、数据库或 OpenAPI `schema.d.ts`。

- **架构收敛与依赖清理**：重构前 `frontend/` 原始快照完整备份于 `artifacts/frontend-pre-atelier-backup-20261117/`（含 SHA-256 `manifest.json`）。移除未使用的 `@fontsource/playfair-display` 并同步 `package-lock.json`；清退 49 个跨代冲突覆盖样式，建立单一权威样式链：`fonts.css` → `tokens.css` → `base.css` → `surfaces.css` → `primitives.css` → `shell.css` → `views/{welcome,composer,run-stage,dialogue,archive,studio}.css` → `print.css`。同时治理 Windows 中文字体回退（清退界面标签滥用的 `--font-mono`，开启 `font-synthesis-weight: none` 与舒展字距）。
- **彻底去后台化空间重塑**：① **移除 L 型侧顶栏**：`App.tsx` 改为顶部居中悬浮灵动胶囊 Dock（`.celestial-dock.sidebar`），将最近任务收入按需弹出浮层，释放全屏无界视野；② **全屏生成式交互画布（柔和慢呼吸态）**：新增 `CelestialCanvas.tsx`（内置 7 套三维轨道/经纬流/双光束干涉/同轴透镜/晶格模型，随首页切换 7 类任务实时阻尼形变，`prefers-reduced-motion` 下绘制单帧静态星图；按用户验收反馈将动态波速与旋转速率放缓约 4 倍至 ~75–95s 长周期并大幅雾化降对比度，阅读态 `.is-ambient` 进一步退让，杜绝视觉疲劳与分心），搭配凝脂画廊白（`#F3F6FC` + 克莱因深海蓝 `#1D3B8B`）与苍穹黑曜石（`#05070E` + 星芒蓝 `#7AA2FF`）双主题；③ **一体式聚光灯创作舱与胶囊焦点/浮层加固**：`NewResearchPage` 废除右侧常驻参数栏与虚线大上传框，凝练为无框巨幅主标题 + 悬浮模式胶囊轨 + 单一折射玻璃创作舱 `.composer-monolith`（无边框书写、内联附件胶囊、底部策略/规模/资料库微胶囊、按需弹出的 `高级调校` 抽屉 `.home-config-drawer` 与胶囊快门；按用户截图反馈清除胶囊内嵌控件的 `:focus-visible` 双层内框伪影，修复 `.home-config` 被 `backdrop-filter` 层叠上下文压在 `.home-examples` / `任务确认` 下方的遮挡问题并改为右侧对齐弹出 + 首次展开自动打开 `SettingsPanel` 参数网格，拓宽 `--monolith-max: 920px` 并统一胶囊尺寸使文献综述等最宽栏位在桌面端单行对齐不折行，单策略只读标签 `.monolith-pill-static` 改为虚线静默铭牌，同步加固 `dialogue.css` / `primitives.css` / `run-stage.css` / `archive.css` / `studio.css` 同类焦点环与浮层层级）；④ **流式减负、DeepSeek 式无框思维链与科研论文级 A4 打印预览**：`useResearchStream.ts` 增加 `60ms` 帧级批量归并并在终态历史页启用 `skipReasoning` 直接跳过海量 `reasoning_delta` 回放（消除数十万字思考流造成的主线程卡顿）；按用户确认取消界面中冗余的 `模型请求记录` 展示，历史研究任务与历史问答均不再挂载长篇思考文本（问答历史仅在尾注保留单行耗时/Token 微注），实时生成流重构为无套娃外框的 DeepSeek 网页版单行折叠开关（`思考中` / `已深度思考`）+ 左侧 `2px` 竖向引线连续文本流（`.deepseek-cot`）；同时彻底修复 `print.css` 通配符击穿 KaTeX 布局导致的数学公式纵向碎裂问题，将 `PrintableReport` 统一重塑为标准单栏学术预印本版式（居中 A4 白纸页、LaTeX 风格眉栏与摘要框、`10.5pt` 衬线两端对齐正文、上标 `[n]` 引文、独立居中公式、超过 5 列的超宽基准测试表在打印/预览态自动拆分为带 `续表` 标头的均衡子表以消除纵向单字挤压与右侧裁切、标准学术三线表与悬挂缩进文献），并统一清除 `.run-next` 等大圆角卡片左侧的异色粗边弯角伪影；⑤ **展馆级旗舰欢迎扉页重塑**：将 `WelcomePage` / `IntroPlate` / `introRender` 升级为三维万向浑天星盘（前后半球景深轨道、120 分度游标圈、夫琅禾费波长标与星芒衍射锚点）+ 三色散棱镜光扇汇聚快门 + 博物馆内画框角标与「全域寻源 / 逐字对勘 / 同源成稿」三柱序章。
- **实测验证与回退方式**：按用户明确授权同步更新 `frontend/tests/browser/controlled-layout.spec.ts`、`controlled-qa.spec.ts` 及关联 Vitest 单测断言，并在 `PrintableReport.test.tsx` 新增 CASSI 行内/行间公式排版回归测试、`useResearchStream.test.ts` 新增 `60ms` 批处理与 `skipReasoning` 单测、`SettingsPanel.test.tsx` 新增抽屉展开联动测试。`npm run api:check`、`npx tsc --noEmit`、`npm run test:browser:check`、`npm run lint`（0 警告）、`pytest tests/test_role_labels.py`（2 项）全部通过；`npm run build && npm run check:bundle` 通过（首包 JS `407,241` 字节 / gzip `129,452` 字节，主 CSS gzip `60,434` 字节，中文字体索引 gzip `65,222` 字节）；全量 Vitest 单测与本轮定向单测全部通过；Playwright 受控真实浏览器回归（含创作舱、工作台与 9 种视口明暗布局共 31 项，及此前全套 59 项）全部通过，并逐张核验 A4 预印本公式、旗舰欢迎页及创作舱焦点/浮层/单行底栏真机截图。本地 `http://127.0.0.1:5181/` 与 `http://127.0.0.1:8000/` 均已就绪。如需回退，可按 `artifacts/frontend-pre-atelier-backup-20261117/manifest.json` 恢复。
- **全栈工作台 × 提示词编排 × 证据门禁 × 前端文案只读审查（2026-11-18）**：已完成覆盖 7 类核心任务模板、问答/文献精读校勘台、角色广场、编排画布与资料库的代码级对勘，识别出 HSI 领域意图与提示词泄漏、门禁子串归类误导、单篇任务双源门禁清空证据、数据分析背景附件无效消耗、幻灯片/导图写作者忽略角色提示词、问答本地引用死链等系统性问题，形成三批次收敛方案待用户确认后实施（本轮未改动后端提示词、审核阈值或历史报告）。

### 任务页信息层级收敛（2026-11-17，本地验收反馈）

用户截图指出两块同权重大卡片和重复报错造成信息杂乱。本批限定为结果/过程区的展示与交互：结果摘要、主操作和范围数字作为第一层，分类按钮展开问题，技术诊断再按需展开；新增阅读报告定位入口。研究过程默认收为约 57px 的次级栏，展开后才显示时间线；空附件预备步骤不再单列零秒取证阶段。原有 `.run-next` 两处样式实现合并到 `pages/run.css`，移除 `journal/surface.css` 对它的重复覆盖。

截图任务 `93ec53c4` 的旧生成记录包含缺 `docx`/`fitz` 的异常，标题中的“快照式成像”还被旧后端关键字分类视作安全问题。当前启动环境能导入这两个模块，但文件未因此重新生成。前端仅对明确的生成异常及登记中相同格式的缺文件后果归并展示为两种受影响格式；6 条原诊断仍保留在技术详情，不改后台安全/内容门、不重写报告、不重置任务状态。当前待核项按同一行与同一原因去重为 7 项展示，原 12 条记录保留。

同一本地任务的明暗桌面/390px/320px 浏览器检查无溢出或页面异常，详情可展开、正文可聚焦；报告对象与 completion 记录和修改前完全相同。相关测试 54 项、受控浏览器 12 项及补充环境诊断用例 1 项通过，lint、类型、构建与包体门通过。首次前端全量 583 通过、1 项文件恢复用例等待按钮超时；保留失败日志，单独复查相关 26 项通过，降低测试并发的全量复查另记下方。证据在 `artifacts/ui-hierarchy-review/`，未部署。

全量复查：`npm run test -- --maxWorkers=2`，86 文件 / 584 项全部通过，155.76 秒；未为该超时修改业务逻辑或测试等待阈值。首次失败日志与复查日志分别保留。

### 接续 Claude 的任务页改进（2026-11-17，本地完成，未部署）

用户要求读取 Claude 最新会话并继续。已核对该项目会话 `c643b065`：用户不满意任务页大面积深色观测面板及裸露/重复的公式问题，Claude 已做部分公式显示修复，但尚未完成真实页面核验。此次只接续这组前端问题，不启动架构重构、重新评测或部署。

- 原 `ObservationDeck` 改为沿用明暗主题的紧凑“研究过程”：按已有事件阶段展示跨度，点击阶段或原生键盘时间轴查看当时记录；取消事件密度柱图、把事件数当调用数的读数及不可靠的累计发现数。过程范围明确为页面保留的记录，缺失用量不填零，估算标识保留，最终用量可低于估算。历史加载未完成/断开时不展示跳变的读数；恢复时重新做意图准入不误画为从头规划。
- “下一步”保留继承的 `MathText` 渲染，修正引文包裹符识别，避免剥掉 `\[…\]` 的闭合符；同一原文行的相同问题与带段落定位的修订记录合并展示，保留定位和较严格的后端分类，不合并其他行。标题数量与实际列表一致。原后端验收记录、报告和结论不变。
- 验证：前端 85 文件 / 579 项通过，ESLint、TypeScript、生产构建、包体门通过；受控浏览器 12 项通过，最终映射/分类调整后补查相关 2 项通过。首包 gzip 122,073 字节，主 CSS gzip 48,452 字节。既有本地导出的评审 `fb720656` 做只读前端回放，四种明暗/宽度组合无横向溢出和页面异常，6 处公式正常显示，5 条含重复的待核记录展示为 3 项；报告 SHA-256 保持 `d452636b8bf551b083f65d29714ac97b4bb80048dff2d21a741f92f391d30618`。
- 证据在 `artifacts/ui-claude-continuation/`。回放过滤模型思考片段等非活动记录，并拦截全部后端请求；渲染操作请求在本地拒绝，没有生成新交付、修改数据库或访问生产。它验证前端展示与交互，不代表线上完整链路验收。原 Claude 5179 前端在本轮访问时已停止；本轮本地 Vite 在 5181，未停止或重启他人的后端。

### 当前目标纠正与核对（2026-11-16）

用户明确要求优化系统的提示词设计、任务编排调度和证据审核设计。真实评测用于暴露这些设计的问题。此前 S91–S96 等工作包含围绕单份报告修订、恢复、重新验收的偏离；下方历史记录保留，但个案修订通过不作为系统优化完成或首轮成功的证明。S25 的逐份交付闭环不再作为本轮推进主线。

持续工作每 10 分钟、阶段结束及每次修改代码、部署、提交评测前，按根目录 `AGENTS.md` 核对目标并保存证据记录。核对关注行动是否解决通用设计问题，不能只记录“未跑偏”结论。

| 编号 | 工作项 | 状态 | 完成判据 |
| --- | --- | --- | --- |
| S97 | 冻结首轮证据并诊断系统设计 | 四类首轮画像与全文共享来源诊断已完成；具体调用冗余仍待新元数据 | 20 份冻结文件哈希复查一致；审核 token 占比为 69.5%–82.3%。精读、评审、综述分别有 26、56、33 次同一来源分段在不同断言下重复呈现，同断言重复为 0，不能复用其他断言的判断。历史调用没有输入指纹，不能据角色成本或重复原文认定具体请求冗余。各样本快照不同，不能直接作同版对照。 |
| S98 | 按证据实施通用编排改动 | 公式重叠窗口共享与核验复用来源追踪已上线 `52c7b5f040ac` | 来源窗口仅对完全相同原文合并重叠区间，保留各引用范围、摘录与参考公式；输入不增大，不扩张所选窗口。复用事件绑定成功返回结果的实际请求、操作和重试编号，另记调用者输入；已复现并修复格式重试后的指纹误归属，诊断脚本区分操作内重试与跨操作同输入请求。相关回归 213 项、Ruff、mypy 通过。发布前全量 4,328 通过、2 跳过、2 处继承的旧调用次数断言失败；保留失败并补查定向恢复后，受影响的 62 项通过。候选 594 个运行文件哈希及上线健康检查通过。后续全文多断言共享仍是待验证设计，未据历史样本直接放行。 |
| S99 | 固定口径与独立真实验证 | 公式组件冻结对照已核查完成；整任务及更多独立来源尚待验证 | 独立 Transformer 原论文的两条正确公式和两条错误公式，基线/候选共 8 个首轮单元，均为一次成功请求，判断全部符合预设。实际输入 token 38,868→18,496（减少 52.4%），总 token 42,779→23,312（减少 45.5%）；单元耗时合计 37.891→40.875 秒，未显示耗时改善。仅证明这一来源、四组公式的组件数据流表现，不能称整任务质量或泛化已验证；原报告、失败与首轮评测不改写。 |

本轮证据保存在 `artifacts/acceptance/20261116-system-diagnosis/`：`holdout/verified-summary.json` 核查冻结计划、原 PDF、按原脚本换行口径读取的文本及全部首轮结果；`identity-recheck/` 单独保存新诊断输出，原画像不覆盖；`fulltext-sharing-audit.json` 按断言、全文快照和来源分段列出共享关系。失败复现见 `docs/validation/verification-provenance-initial-20261116.xml`，最终受控回归见 `docs/validation/optimization-dataflow-final-20261116.xml`。复用来源修复只改变元数据与诊断，不能将受控请求次数当作线上节省量。

按用户本次部署授权，`52c7b5f040ac` 已在阿里云替换 API，数据库仍为 0045，容器 healthy、`/readyz` 200；前端与依赖未变。部署前后 5 个既有任务的报告哈希、状态和累计用量完全相同，其中综述修订与课题调研仍为 needs_review，幻灯片/思维导图及研究派生尚未完成当前版真测验收。发布范围、首次回归失败、补查与回滚信息见 [发布记录](RELEASE.md)，不把此次部署记为七类任务全部交付通过。

下一步仍是通用审核数据流：考察让不同断言在一次请求内共享同一不可变原文分段，逐条返回各自判断。实施前固定独立输入与预期，覆盖缺失断言、原文反例、不同条件、不同引用范围和不同来源快照；引用及目标范围不得相互借用，缺失结论仍须覆盖全部所需原文，反例仍可提前结束该断言。遗漏或不可用结果只保留为待完成，已成功判断应保存，不能整批重发或把别的断言判断当作本条结果。效率用实际请求及提供方输入 token 另行比较；历史最终审核行数与原文字数不当作实际请求批次、成本或节省量。新协议验证前不为修复个案而重启旧报告任务。

本批实施前固定（评测链路可靠性，不提交真实模型任务）：假设为把每个 workflow × case × repetition 作为独立评测单元，研究失败、评审失败和清理失败都能保留单元级状态并继续其余单元；安全模型调用记录只保存 `model_calls.py` 定义的无提示词/无凭据终态元数据。文件范围限定为 `eval/run_eval.py`、`eval/regression.py`、`tests/test_eval_compare.py`、`tests/test_eval_regression.py` 与本计划/目标核对日志。不改变提示词、研究任务逻辑、审核阈值、工作流选择或恢复行为；不按单任务 token/调用总量限停。旧单轮 benchmark 仍按 repetition 0 读取；缺失、失败、重复或无法配对的评测行必须让回归门失败。验证使用假 Agent/LLM/Judge，只证明记录、隔离和回归门契约，不证明模型质量泛化。若回归失败，仅回退上述本批文件，不动继承工作区差异。

下一批实施前固定（全文多断言共享，S97–S99）：假设多个待核断言引用同一完整来源时，可在请求中只携带一次不可变分段，并要求模型按 `(unit_id, part_id)` 独立返回结论。范围仅为 `deep_research/workbench/fulltext_review.py`、其 `support.py` 调用接缝及 `tests/test_fulltext_absence.py`；保留继承的 `source_statement` 逻辑与所有既有记录格式/硬门。验证冻结合成原文与两条不同断言：一条有逐字反例、另一条需完成全文覆盖；再覆盖异文献范围、跨断言/跨分段错配、漏项/重复项、伪造引文、截断拆分。每条记录继续绑定自己的 unit、文献白名单、原文哈希、区间与引文；反例只终止该断言，未完成仍为不确定。对照只量度固定输入中原文重复的字符和请求数，不能据此宣称真实 provider token 节省或模型质量已验证；不运行真实模型/服务器。回退仅限上述实现与测试文件。

全文多断言共享（本地实现，未提交/未部署）：只在目标选择的**完整文献白名单相同**且来源快照完全相同时启用共享检查；范围不同的单元回退到原有逐单元路径，即使它们引用某个相同分段也不并批。共享请求中的原文段按来源哈希和区间只发送一次，模型结果必须以 `(unit_id, part_id)` 返回。逐单元仍校验引用文献白名单、原文哈希、引文定位与完整覆盖；越界配对忽略，重复/遗漏/伪引文只对受影响配对补发，截断按配对拆分，某一断言的反例不终止其他断言。旧单元调用与 v1 持久记录格式保持不变，继承的 `source_statement` 路径保留。首版受控测试曾通过：`tests/test_fulltext_absence.py` 51 项及 `tests/test_verification_routing.py tests/test_prompt_alignment.py` 37 项；Ruff 检查和目标文件 Mypy 当时通过。随后静态审查收紧为完整白名单相同才共享，并调整不同范围的测试以验证回退路径；依用户“后台别跑测试”的要求，这一最终范围调整后没有重跑测试，前述通过数不能视作最终版本的验证。避免为整文件 Ruff 格式化而改动继承代码；当时不据此声称格式检查通过。无真实模型、provider token、服务器或部署验证。受控结果仅证明此前版本测试覆盖的数据流和输入去重，不证明最终版本、模型判断质量、线上节省或跨任务泛化。

2026-11-30 前台最终范围定向验证：`python -m pytest -q -m "not pg" tests/test_fulltext_absence.py tests/test_verification_routing.py tests/test_prompt_alignment.py` 共 **88 passed**（2.06 秒）；触及文件 Ruff 检查通过、两个目标模块 Mypy 无问题、所选差异 `git diff --check` 无空白错误。此次验证覆盖收紧后的最终范围；未运行全量回归、真实模型/provider token 对照、服务器或部署，因此只确认这些本地定向测试实际覆盖的机制，不宣称模型质量、线上节省或跨任务泛化。

2026-11-30 邻接契约回归：`tests/test_fulltext_target_recovery.py`、`tests/test_support_alignment.py`、`tests/test_support_truncation_split.py`、`tests/test_verification_reasoning.py`、`tests/test_evidence_transport.py`、`tests/test_model_no_replay.py` 共 **118 passed**（15.13 秒）。这补查了目标定向恢复、support 对齐/截断、证据传输和调用不重放；仍是离线定向测试，未运行 PG、全量回归、真实模型/provider token、服务器或部署，不构成线上或跨任务效果证据。

2026-11-30 全量非 PG 后端回归：`python -m pytest -q -m "not pg"` **4664 passed, 2 skipped, 84 deselected**，耗时 1138.80 秒；另有 1 条来自 `ziamath` 的 `pkg_resources.path` 弃用警告，触发于 `tests/test_delivery_gate_reachability.py::test_a_formula_outline_taller_than_a_page_flows_across_pages`。此结果完成当前工作树的非 PG 后端回归关口；不包含 PG、真实模型/provider token 对照，也不代表真实任务质量或线上验收。未改业务代码、未部署。

2026-11-30 前端本地回归：`npm run test` **89 files / 646 tests passed**；`npm run api:check`（OpenAPI 类型当前）、`npm run lint` 与 `npx tsc --noEmit` 均通过。未运行浏览器端到端或新的构建：当前 `frontend/dist` 已有内容，而 Vite 配置 `emptyOutDir: true` 会先清空该目录；本轮未覆盖它，也未产生新的发布产物。

2026-11-30 受控 Chromium 浏览器回归：七个 `controlled-*.spec.ts` 共 **62 passed**（1.9 分钟），覆盖创作输入、草稿/身份、明暗主题与 9 种视口布局、任务下一步、问答流和工作台。Playwright 只使用 `127.0.0.1:5199` 本地 Vite，受控 fixture 拦截并阻止外部请求；证据保存在 `artifacts/browser-regression/targeted-20261130-1653/results/`。这不是生产 API 或真实模型验收；未覆盖已有 `frontend/dist`，未部署。

2026-11-30 隔离前端生产构建：在 `artifacts/frontend-build-validation/20261130-1700/dist/` 新建 Vite 输出，原有 `frontend/dist` 未覆盖；复制 PDF.js cmaps/standard_fonts，并在隔离目录运行原版 bundle guard。2302 个模块构建通过，首屏 JS 388,659 B / gzip 123,230 B，首屏 CSS gzip 14,644 B，总 CSS gzip 61,719 B，延迟字体索引 gzip 65,222 B，KaTeX woff2 字体 20 个；bundle guard 通过。该隔离构建仅为验证证据，不是发布包，未部署。

2026-11-30 后端静态/依赖终检：`python -m ruff check deep_research tests eval` 通过；`python -m mypy deep_research` 293 个源文件 0 问题；评测 runner 两个模块 Mypy 0 问题；`python scripts/check_dependency_locks.py` 通过。Mypy 对 `orchestrator.py` 中未标注函数体有默认检查范围提示，不是错误。本记录不涵盖 archive/validation 历史探针 Ruff。

### 线上真测与修复（2026-10-31 起）

用户授权自行在线上用真实模型测试各场景，发现问题后本地修复、发布并复测。线上模型为 deepseek-v4.1-flash（经 api.lxinyer.com 网关，推理模式）；质量配置沿用管理员保存值（综述引用下限 20、课题调研 3、写作修订 2 次）。

| 编号 | 工作项 | 状态 | 完成判据 |
| --- | --- | --- | --- |
| S96 | 同行评审仅复核、原文不变 | 当前快照 `cbedc4518365` 已完成实际复核 | 复用父任务 `fb720656` 的同一正文与材料，子任务 `eafcd9d4` 仅用 4 次成功请求、90,285 token、178.32 秒完成当前语义判断和评审一致性；报告对象与全文完全相同，原两条机械待核解除。MD/HTML/DOCX/PDF/评审 JSON 五种格式全部哈希核对通过，三种格式无裸 TeX，PDF 无版面建议；仅余范围说明缺引用的格式提示。父任务首次失败保存，不计为首次全通过。同期原数据分析和论文修订报告在最新快照重新验收全部通过，正文与累计用量未变。综述复用材料的子修订 `d4360707` 仍在执行，余下三类与派生未完成。 |
| S95 | 综述全文目标遗漏恢复与合并发布 | 已上线快照 `cbedc4518365`，评审复核与综述修订待实测闭环 | 综述 `1c98b061` 首轮 45.40 分钟、1,755,781 token、112 次请求后 needs_review，仅 Markdown；22 条正文待核包含事实/来源差异和全文目标遗漏，表格还有指标错误。全文目标遗漏被记核验未完成，未调用新的正文修订。修复：目标批次最多 16 项，只补发遗漏/重复项一次，成功判定保持，原始传输失败不逐项扩散；表格指标错误指明行列、要求/实际指标和发现编号，便于准确修订，错误指标继续拒绝。与 S94 合并发布，292 项相关回归、Ruff、mypy 通过，容器 healthy、readyz 200、数据库 0045。首次失败原报告/文件/调用记录保留；评审子复核 `eafcd9d4` 已启动，综述原材料继续修订及其余三类和派生仍未完成。 |
| S94 | 同行评审引用定位与并列陈述锚点 | 本地候选 `ff1a07f9571d` 已打包，等待进行中的综述完成后部署与复核 | 真实同行评审 `fb720656` 约 38.19 分钟、2,128,291 token、106 次请求，含 1 次限流失败后的成功重试与 1 次 schema 重试；五种承诺文件均下载哈希通过，HTML/Word/PDF 无裸 TeX，PDF 无版面建议。正文仍有两条待核：公式专门引用只把末尾英文句号写成中文句号，及一句并列陈述中的参数估计器/迭代摘录被要求重复 CASSI、MAP/HQS 专名，数值均有依据。候选修复只在逐字定位中恢复空白与句末句号，保留变量大小写、下标与条件；并列陈述按分项保留引用范围核对，错误来源和数值仍拒绝。完整专门公式判断可重新本地检查；旧机械拒绝解除后仍要求当前语义核验，不能自动改为支持。247 项相关回归、Ruff、mypy 通过；冻结原报告两项机械复查均无问题，原报告和失败记录保留。综述 `1c98b061` 在已上线 `a88d7fa2c6b5` 继续执行，本地串行驱动已停，其他新任务暂不提交；候选未上传、未激活，部署后内容复核仍未完成。 |
| S93 | PDF 行内公式留白与精读修订闭环 | 已上线快照 `a88d7fa2c6b5`；剩余五类继续真测 | PDF 正文为行内公式下伸部分预留行距，版面提示不再把透明公式 ActualText 的宽抽取框当作实字相交，格式版本 71；83 项相关回归、Ruff、mypy 通过。精读子修订 `3cade1b7` 正文核验 pass，43 次请求全部成功、797,719 token、17.07 分钟，四种格式下载核对通过；父任务报告未改。正文修订、单纯格式恢复分开保存和记账；可选图示因核验失败未交付，进一步查阅范围和格式建议如实保留。论文追问 `d804df81` 15 次成功请求、148,522 token，原条件和三项增益正确，重复 HTTP 请求复用相同消息与答案。其余五类仍沿用原验收输入逐项运行，研究派生幻灯片/导图后续单独核对。 |
| S92 | 精读格式恢复与知识问答复测 | 已上线快照 `b458d876c9ff`；内容修订仍在执行 | 同一原精读报告已补齐 MD/HTML/DOCX/PDF，四个下载哈希通过，正文和 1,301,152 token 不变；原 63 次请求含 62 成功、1 限流失败及一次同操作重试，恢复格式没有新增调用。清单引用公式的数学标记及完整截断边界、Linux 不换行连字符表头检查已修复；公式核验能识别引用中分成两个数学片段的完整等式，改变量或下标仍拒绝。全文核查接受“现有素材”范围措辞，并区分增益数值与关系解释及不同成本指标。新版知识问答 1 次成功调用、3,076 token、27.873 秒，核心解释通过，未复现无条件 ATE 分解错误；严格核验问答已有 8 次调用完成与 HTTP 重放复用证据。原精读仍有三条内容待核，已启动复用材料的子修订 `3cade1b7`；其余五类、论文追问和研究派生仍需实际核对，不能以状态 done 或本地测试代替内容验收。 |
| S91 | 统计绑定误判与既有报告重新验收 | 已上线快照 `ac6266c434bc`，首项真实数据分析已完成 | 同一冻结合成数据验收输入生成的 `24c2d1d4` 首次执行 204.27 秒、98,820 token，因 8 处统计绑定误判停在待复核。修复：公式中的字面转义、区间括号内范围、95% 置信水平、含零与区间方向、两列标准差列表和“该计算”的样本量引用；错误数值、不同范围、错误区间仍拦截。完整旧模型判断绑定同一正文、台账和语义政策后，仅重新执行本地统计检查，保留原失败记录与模型判断；交付指纹单独登记数值绑定版本，旧修订问题按当前检查结果解除。Word 均值横线转换器的 XML 标签错误、公式文本字面转义和 PDF 轻微越界在渲染层修复，未改正文或数据。终态同步分别比较旧文件版本和旧输入版本，并核对新已发布版本属于当前冻结输入。相关回归 436 项通过，状态同步、并发与取消保护相关 89 项通过，Ruff、mypy 通过。线上重新验收后，同一任务状态 done，MD/HTML/DOCX/PDF/XLSX 与两张图共 7 个文件哈希校验通过，所有验收门 pass；正文、统计台账和 98,820 token 保持原值，完整持久化模型记录仍为原来的 10 次 succeeded，没有新增模型请求。首轮失败及原输出另存于 `artifacts/acceptance/20261116-no-task-quota/dataAnalysis/`，其余六类与问答仍需逐项完成真测。 |
| S90 | 移除单任务累计请求额度 | 已上线快照 `77085a0be932`，真实模型验收中 | 研究执行不再从 `task_max_model_calls` 创建总请求额度；问答不再使用 `qa_max_model_calls`，直接回答的固定两次/三次入口与检索预留名额删除。两项不再进入质量设置 schema；历史配置值只作恢复指纹元数据，旧请求额度记录保留但不参与执行。任务累计 token 沿用已有的仅统计策略。网络重试、服务商并发与冷却、输出容量、修订收敛及无进展判断继续各自生效。相关最终回归 100 项通过，历史草稿复用及质量配置相关回归 50 项通过；全量回归 4,246 通过、2 跳过，两处时序测试修复后相关 19 项通过；前端 560 项、受控浏览器 56 项、Ruff 与 mypy 通过。594 个运行文件逐项匹配发布清单，公网前端与本地构建一致，容器 healthy、`/readyz` 200。七类旧验收输入已另存，在同一快照上逐项复测；首项数据分析 `24c2d1d4` 已在 S91 中完成重新验收，首次失败记录保留。详细发布范围与继承改动见 `RELEASE.md`，尚未声称各类真实交付全部通过。 |
| S88 | 已产生输出的中断不得跨层重放 | 已上线快照 `77085a0be932`，保留原回归与恢复证据 | LLM 层已有「返回部分思考或正文后不重发」规则，但工作流与执行恢复沿异常原因找到 TimeoutError 后仍可能重跑步骤；核验预取也可能吞掉中断后在逐段循环重做。中断携带不可自动重放标记，步骤超时将取消转换为 TimeoutError 时也保留该标记；工作流重试、替代角色、反思、子问题调度与任务恢复均保留该标记，语义、公式、全文、来源筛选及附件阅读也不将此中断改记为普通质量失败再返工。普通建连重试和短暂名额排队沿用原策略。仅停止此次自动执行，保留已保存进度；不宣称能取回供应商未返回的输出或确认其计费状态。验证：交付与调度相关回归 491 项通过；最终修改的相关回归 112 项通过，Ruff、mypy 通过；不包含真实模型和 PostgreSQL 运行。 |
| S89 | 抽取按批保存、恢复复用 | 已上线快照 `77085a0be932`，实际任务验收继续推进 | 从仅保存完整子问题结果扩展到保存每批的结构化抽取、完成核验结果和输出截断后的拆分决策；研究、附件、指定论文与评审补读共用该机制。后续批次失败或核验等待时不再重抽此前批次；成功落盘的批次计入恢复进度指纹，失败步骤不提交正文，但保留批次进度；重复读取同一批次、调用次数和 token 消耗不制造新进展。记录绑定任务、角色、问题、来源快照、提示词、模型与质量配置，损坏或写入失败即停止新增调用；代码版本变化时保留原始抽取但重新核验；中间记录不重复保存长论文全文。来源在重新取回后发生变化时不复用旧批次；尚未完成的候选修复与核验子批次不在本轮承诺逐调用保存。验证范围同 S88，结果见 `validation/llm-efficiency-20261116.xml` 与 `validation/llm-efficiency-targeted-20261116.xml`；线上通过率、耗时与用量仍待部署后复测。 |
| S24 | PDF 中文字体子集化 | 已完成，已上线 `e4d59fd` | 线上 PDF 内嵌整套 Noto Serif CJK（CFF 字形，24 MB），单页报告约 20 MB：MuPDF 自带子集化遇到该字体报「Reserved charstring byte」但不抛错，本机字体为 TrueType 所以测试未发现。子集化后仍有超过 4 MB 的嵌入字体时改用 fontTools；同一线上任务的 PDF 由 19.99 MB 降至 142 KB，文字提取不变。交付格式指纹升至 68，历史任务打开时重新渲染 |
| S25 | 七类场景线上真测 | 当前快照 `a88d7fa2c6b5`；数据分析、精读修订与问答已核对，其余五类及派生继续真测 | 课题调研（并由其生成幻灯片、导图）、论文精读、同行评审、文献综述、数据分析（合成配对数据）、幻灯片、思维导图各跑一次，逐份检查交付物，问题逐项登记、修复、发布后复测。第一轮（2026-10-31）9 个任务全部停在待复核，没有一份生成 HTML/Word/PDF：课题调研 `971c15b6`（派生幻灯片 `491164ff`、导图 `f99546b8`）、论文精读 `535e2bad`、同行评审 `05cd931f`、文献综述 `9a88b52d`、数据分析 `53629b7c`、幻灯片 `ad830609`、思维导图 `1e6504e8`。根因见 S26–S31。第二轮（2026-11-01，线上 `923d062`）9 个任务仍全部待复核：课题调研 `10e8754c`（派生幻灯片 `547262b0`、导图 `daea8c44`）、论文精读 `07ba9a2c`、同行评审 `40ebed2c`、文献综述 `c2f2d839`、数据分析 `503a6d89`、幻灯片 `1324a380`、思维导图 `b3a6d0c7`；同行评审只交付了素材摘要，幻灯片丢失了全部页面结构。根因见 S33–S40。第三轮（2026-11-01，线上 `88ff116`）10 个任务仍全部待复核：数据分析 `842c6420`、`ff34500e`（分组数据），同行评审 `c25df21d`，论文精读 `e0f2a73d`，幻灯片 `d5c80158`，文献综述 `24aad3a0`，思维导图 `ba0021f3`，课题调研 `4472cf8e`（派生幻灯片 `52519823`、导图 `d69915c7`）；幻灯片、综述、导图因抽取输出被截断退化为证据摘要，导图单任务约 177 万 token、35 分钟。根因见 S41–S49。第四轮（2026-11-03，线上 `4bdc511`）先跑 4 项仍待复核：数据分析 `a429f6bb`（5 处误判：4 处统计绑定、1 处公式下标）、同行评审 `21d2f6e1`（定量比较一节的数值证据被当作方法章节拒绝，未起草评审）、论文精读 `7a04dc52`（3 轮修订硬问题 15→13→9，312 万 token，其中公式核验 184 万）、幻灯片 `af771ca4`（92 分钟、313 万 token；一个子问题抽取 60 分钟、527 条发现，核验容量超限后整份正文不可修订）；测试脚本轮询超时，综述、导图、课题调研与分组数据分析留到修复发布后再测。根因见 S50–S57。第五轮（2026-11-04，线上 `a0decc7`）前三项：数据分析 `9b48377e` 只剩 1 处统计绑定误判（修订后硬问题 2→1）；同行评审 `0e9fcdfd` 首次起草出评审正文，但结构核对输出截断与一处无出处公式让整份不可修订，修订 0 轮；论文精读 `5d5dc4c7` 用量从 313 万降到 122 万 token，剩余多为正文自身错误（跨条件合并消融数值、把领先幅度写成 PSNR、改写公式未说明等价）。修复见 S58–S62。后半程遇到模型网关夜间限流（「供应商凭据正在限流或冷却，请在 1 秒后重试」）：幻灯片 `dfebb136` 按 1 秒反复恢复 31 次、2 小时 22 分后降级为待复核；综述 `90add4f8`、课题调研 `021f0ee1` 规划阶段即失败，导图 `480d1869` 30 次调用失败。这三项不代表新版质量，网关恢复后重测。幻灯片在限流前的抽取未再撞输出上限（第四轮 11 次）。修复见 S63。第六轮（2026-11-04，线上 `d74c38b`，网关已恢复）：数据分析 `dc3627d4` 剩 3 处统计绑定误判（S64）；同行评审 `aa5b6adb` 84 分钟、280 万 token 后待复核，写稿模型只调用 2 次共 104 秒，其余约 85% 时间是核验，且逐段串行（各阶段模型累计耗时约等于墙钟时间）；首轮 8 个问题中 4 个是核验输出截断，整篇判为不可修订，26 分钟核验后修订 0 轮（S65）；论文精读 `b855158a` 25 分钟、3 轮修订，问题 8→8→5，同一批公式连续三轮被打回（S67）。最近 30 小时 13 个线上任务没有一个直接完成。为尽快验证 S65–S67，综述、导图、课题调研与分组数据分析改在新版本上测。第七轮（线上 `8ad53ed`）：同行评审与精读因 export.arxiv.org 限流（429）一次读超时即放弃导入，45 秒交出未读论文的空结果（S68）；综述 `ef4b7632` 与课题调研 `d00d083c` 写稿被截断出错，导图 `08e54aeb` 唯一一轮修订失败——三者同一根因：模型档案最大输出被误设为 20000，高思考强度下思考就占 79%–100%（导图修订调用 20000 个输出全是思考），用户已改为 200000；数据分析剩 1 处诊断检验样本量误判（S69）。第八轮在 `bb5015d` 与新上限下完整重测 |
| S26 | 证据顺序漂移导致终稿核验失配 | 已完成，已上线 `923d062` | 课题调研、文献综述发布时报「原终稿核验记录不再适用」：Postgres 在整批重写后不按插入顺序读回发现，而核验签名与交付指纹都依赖证据顺序；本地按检查点顺序重算签名即可对上。结果与发现增加写入位置（迁移 0045），读取按位置排序；历史行没有位置时保持数据库给出的顺序 |
| S27 | 摘录锚定误判 | 已完成，已上线 `923d062` | ① arXiv HTML 抽取把可见渲染与 TeX 源粘在一起（`4×10−44\times 10^{-4}`），学习率被读成 44 与 0.0001；只在尾数、指数、符号都一致时合并为一个数。② 同一来源的两条摘录分别支持两句时，曾要求每条都带另一句的专名；现在无专名的引用句可以承接它所引的摘录，但每个带专名或数值的引用句仍须至少有一条摘录含其专名或数值，主语不符照样拦截，一句捆绑多条摘录仍须拆句。③ 中文方法名（深度展开、即插即用）可由英文摘录锚定。④ 实体名按整词匹配。线上课题调研 6 处失败单元本地重放：摘要、第 13、30 行通过，数值误判消除，剩余一句捆绑两条摘录交给修订拆句 |
| S28 | 表格多条陈述逐条带出处 | 已完成，已上线 `923d062` | 定性列一格合并多条陈述时角标只挂在格末，逐句核验把前几条当作没有出处。新任务每条陈述紧跟自己的角标；表格记录带版本号，历史任务仍按原格式复核，不会因新规则失配。表格里的「未报告」单元格是材料范围说明，不再触发全文缺失回查 |
| S29 | arXiv 全文取回 | 已完成，已上线 `923d062` | 线上下载 e-print 遇到 429 限流和 17 MB 文件读到 2 MB 断开，静默退回摘要，导致精读报「缺少完整摘要原文」、评审在摘要上做章节覆盖并以 ValueError 失败。下载改为最多 3 次有界重试：遵循 Retry-After，断点续传，服务器不支持续传时重新下载，体积上限与离站跳转限制不变。仍失败时把元数据正文标为摘要章节，导入记录写明「仅有作者摘要」，指定材料记为未完整导入；同行评审直接说明不能只凭摘要完成评审 |
| S30 | 模型输出截断 | 已完成，已上线 `923d062` | 推理模型即使设为低推理强度，单批抽取或核验的思考也会占满 20000 的输出上限，整批失败：幻灯片任务 0 个已核验来源，导图缺一个子问题。抽取改为按来源对半拆批重试（最多 3 次），语义核验按条目对半拆批（最多 2 层），单条仍被截断才判为不确定；输入容量规则不变 |
| S31 | 待复核原因说清楚 | 已完成，已上线 `923d062` | 「目前仅保留证据摘录」此前对所有回退一概而论；现在按交付稿实际情况说明：只保留通过的段落、问题段落已标为待核验，或整篇退回素材摘要。同行评审章节覆盖核对失败时保留异常原因 |
| S32 | 第一轮遗留 | 部分完成 | 数据分析统计量绑定与表格行中的「2」随 `8b850d3`、S40 解决；原文英文数词「one nanometer」对应正文「1 nm」随 S36 解决。待做：文献综述表格数据摘录不含 PSNR/SSIM 表头时的表格取值 |
| S33 | 开放检索读不到论文 | 已完成，已上线 `88ff116` | 线上课题调研、综述的来源全是 Tavily/Serper 网页片段（每条不超过 2000 字），从未读到论文正文，同一网址的不同片段还被判为来源快照不一致。原因是配置了检索档案后学术源补齐被绕过，课题调研也不在学术工作流内。现在开放检索的课题调研、综述、幻灯片、导图在检索档案后补齐 OpenAlex 与 arXiv，每个检索式最多读前 3 篇全文、每篇 2 万字；arXiv 检索式逐词 AND，命中太少时放宽到前一半的词。上线后观察用量、耗时、容器内存与 arXiv 限流 |
| S34 | 开放检索的证据范围说明 | 已完成，已上线 `88ff116` | 开放检索的综合任务里，「所核验证据未提供……」说的是本次证据的范围，不是某篇论文缺了什么；这类句子、批评小节与导图的研究方向问题不再要求回查全文（网页片段永远通不过全文核查）。点名某篇论文或带引用的缺失判断仍须回查；精读、评审和指定材料的任务不变 |
| S35 | 核验器失败连带整篇停修 | 已完成，已上线 `88ff116` | 第二轮精读只修订 1 轮（预算 2 轮）：全文核查遇到模型漏回分段、引文空白与抽取文本不同，公式核验遇到整篇全文放不进容量，都记为「核验未完成」，整篇随之停止修订。现在漏回或引文无法定位的分段只补发一次，仍不成立的记为不确定；引文按空白归一化定位并保存原文逐字片段；公式核验放不下整篇时只给所引摘录前后的原文窗口；判断没有落到某篇已引用文献时提示补引用或删去。以上均可继续修订 |
| S36 | 数值与公式标记误判 | 已完成，已上线 `88ff116` | 原文写 “Five real HSIs”、`$conv3\times3$`、“twenty-eight”、「五个」时，正文的 5、3×3、28 曾被判无依据；依据一侧现在认英文数词、中文量词前的数字和乘号两侧的因子，正文仍逐个取数。前一段 `S1$\sim$S10` 的 `$` 未配对时，检查器把整篇当一段解析，后文正常公式被报成裸 TeX；行内解析改为按空行分段，与渲染一致；`\sim` 等常见符号命令计入裸 TeX；`\url` 等文本命令提示改写为 Markdown，不再提示补数学标记 |
| S37 | 表格规格容错 | 已完成，已上线 `88ff116` | 模型把 64 位发现编号抄漏一个字符，整张表无法渲染，修订提示只有「表格规格尚未成功渲染」。现在与唯一一个已核验编号只差一个字符时视为同一发现并写回正确编号；失败时指明哪一行哪一列；未渲染的规格不再按正文数字报错，仍不能交付。数据分析提示列出当前台账实际可用的路径，单条检验记录渲染为一行表，路径写错时报出可用路径 |
| S38 | 同行评审被章节覆盖挡住 | 已完成，已上线 `88ff116` | 第二轮评审只交付素材摘要：逐节覆盖核对把整条要求（重点评价退化建模与实验设计）拼进每一节的问题，模型要求 Transformer 一节也写出实验设计。现在每节只按本节自身内容判断，评审要求只决定抽取重点；未补读就想保留缺口时先读本节原文；一致性复核沿用本节已读来源。方法章节未核对完不起草评审的规则不变 |
| S39 | 幻灯片整套页面被丢弃 | 已完成，已上线 `88ff116` | 第二轮幻灯片显示「内容页 0 页」：写作者按 S28 逐条陈述挂角标渲染表格，组装幻灯片时仍按旧格式渲染，正文与幻灯片不一致，整套页面被丢弃（S28 引入的回退）。组装改为与正文相同的表格格式，交付时按表格记录的版本选择；要点自带角标时不再附整页引用 |
| S40 | 统计绑定第二轮 | 已完成，已上线 `88ff116` | 只点名一个变量的 n 是该变量自己的有效样本量，即使同一行后面提到配对检验；台账中某方法只有一项检验时，未点名变量的检验统计量绑定到它；「配对差值……的标准差」对应差值标准差；只有一条相关时「两列的相关结果 r」绑定到它，点名台账外的变量仍拦截。两次线上数据分析（`53629b7c`、`503a6d89`）本地重放均为 0 处绑定问题 |
| S41 | 抽取批次截断 | 已完成，已上线 `4bdc511` | 第三轮开放检索的一个子问题把 125 个论文章节、31.7 万字分两次送入抽取，输出被截断，折半三次仍不够，一个子问题失败连带整份交付退化为证据摘要（幻灯片、综述、导图）。现在每批原文不超过 3.2 万字，单篇长来源按字符区间切分、最多六份，仍溢出时以 20 条发现上限重试一次；论文范围抽取（同行评审各节）同样有带上限的重试 |
| S42 | 开放检索全文用量 | 已完成，已上线 `4bdc511` | 必需章节原先整节保留，问题一提到方法、实验或结果就整篇读入，单篇达 4–5 万字。现在每篇论文全文最多读 2 万字，同一层级内先保留较短章节，避免一个长方法节挤掉结果 |
| S43 | 公式写法差异停修订 | 已完成，已上线 `4bdc511` | 精读的五处公式单元全部因「写法不同」被记为核验未完成，整篇停止修订。`\|` 与 `\Vert`、`\text{arg}\underset{x}{\text{min}}` 与 `\arg\min_x`、定义号、省略号等视为相同；引用的子式判定相同且不引入新符号时不要求解释改写；公式与来源不符改为可修订问题，只有核验调用本身失败才停止修订 |
| S44 | 表格中的裸 TeX | 已完成，已上线 `4bdc511` | 陈述表格单元格来自发现原文，写作者无法改动，其中的 `z_{k+1}`、`10^-4` 让整份报告挂在数学标记门上。表格渲染时补行内公式标记（文字不变），以表格版本区分，第 1 版历史表格按原样重现；PPTX 表格一致性分别比较可见文字与 Office Math |
| S45 | 证据数值与专名识别 | 已完成，已上线 `4bdc511` | 依据中被 `$` 拆开的科学计数法（`4$\times$10$^{-4}$`）能识别为 0.0004；摘录中的复数缩写（HSIs）可支撑单数（HSI）；表格渲染器生成的固定表注不再当作「论文缺失某内容」的断言回查全文 |
| S46 | 同行评审空章节 | 已完成，已上线 `4bdc511` | 正文只有 `\label`、`\vspace` 等排版命令的方法父章节不再要求覆盖与起草评审 |
| S47 | 幻灯片副标题与重复引用 | 已完成，已上线 `4bdc511` | 副标题作为封面信息移出待核验正文；自带角标的要点不再重复整页引用；此前核验过的正文仍能匹配 |
| S48 | 统计绑定第三轮 | 已完成，已上线 `4bdc511` | 「p 值均小于 0.05」按与阈值比较理解（小于、不超过等中文比较词）；「均值顺序为 C (0.9478) > B (0.9318)」按组名逐一取值；「分别」在同一句的后续分句中继续按组对应；改讲另一背景列时不沿用上一列的组；「每组 n=5」按分组构成核对。第三轮两次数据分析（`842c6420`、`ff34500e`）与前两轮两次（`53629b7c`、`503a6d89`）本地重放均为 0 处绑定问题 |
| S49 | 覆盖核验位置对不上 | 已完成，已上线 `4bdc511` | 分组数据分析的用户要求核验报「覆盖核验位置超出本次提供的正文」，整项要求记为核验未完成。模型抄录引文时改动了空白、全半角或强调记号的，先对齐还原正文原样；区域编号写错但原文在别的区域时改指那里；仍对不上则带提示重问一次，再不符的位置不计为覆盖，要求降为部分覆盖，作为可修订问题而非核验失败 |
| S50 | 统计绑定第四轮 | 已完成，已上线 `a0decc7` | 「配对平均差 `proposed_psnr` − `baseline_psnr` 为 0.765」在统计量与数值之间写出差值方向，方向与台账相反时直接报出；「标准差（`baseline_psnr` 为 1.008，…）」按括号内点名的变量绑定；公式块 `\text{95\% 均值差置信区间} = [0.6688,\ 0.8612]` 识别区间，全表只有一项检验含该统计量时绑定到它。第四轮与前三轮共 5 次数据分析本地重放均为 0 处绑定问题，改错数值或写反方向仍拦截 |
| S51 | 公式下标起点 | 已完成，已上线 `a0decc7` | 数据分析把台账作为唯一依据，公式 `i = 1,\dots,12` 中的起点 1 被判为无依据数值。下标的起点与列举（`k=1,2,\dots,K`）按记号处理，上界与正文数值仍需依据 |
| S52 | 引用角标被当作数值 | 已完成，已上线 `a0decc7` | 精读两处误报：公式核验遮盖整段公式后句首留下长串空白，Markdown 把整句当作缩进代码块，`[4]` 不再被认作引用；表格单元格「36.49 dB [8]（存疑）」归一化后成了链接写法 `[8](存疑)`。取数前去掉行首缩进，并在归一化前先去掉引用 |
| S53 | 公式核验重复发送全文 | 已完成，已上线 `a0decc7` | 精读一个单元引用同一篇的多条摘录时，每条摘录都附整篇原文，22 次公式核验共 184 万 token、单次输入 16 万。相同原文在一次请求里只给一份；去重后整篇仍超过 6 万字时改用所引摘录前后的窗口。核验记录仍绑定完整原文，校验规则不变 |
| S54 | 开放检索每批条数 | 已完成，已上线 `a0decc7` | 幻灯片一个子问题 67 个来源抽出 277 条发现，每次抽取平均输出 9 千 token，11 次撞上输出上限后反复对半拆批，单个子问题抽取 60 分钟。开放检索每批请求最多 20 条最直接相关、互不重复的发现；最后的限条重试降为 12 条。论文范围抽取（精读整篇）不加此上限 |
| S55 | 结果章节被归为方法 | 已完成，已上线 `a0decc7` | arXiv 章节分类按词匹配，「Quantitative Comparisons with State-of-the-Art Methods」因 Methods 被归为方法章节，其中 18 条带数值的发现被数值门拒绝，覆盖判定只看到 3 条，同行评审一直补读不齐、未起草正文。标题含比较、定量/定性、消融、基准、性能等结果线索时归为结果章节 |
| S56 | 版式行超出核验容量 | 已完成，已上线 `a0decc7` | 未标引用的标题、标签和表注默认对照全部证据，527 条发现时超出核验容量，这一原因又让整份正文不可修订，幻灯片一次修订都没做。除章节编号外不含数字的标题、加粗标签和渲染器固定表注按版式处理；其余未标引用的内容超限时提示补上具体角标，作为可修订问题 |
| S57 | 线上测试脚本 | 已完成（本地脚本，不入库） | 轮询遇到连接断开不再退出；新增 `resume` 子命令先等仍在运行的任务再继续；服务器构建改为脚本经标准输入执行，避免多层引号；本机直连服务器 SSH 被重置时经本机代理连接 |
| S58 | 全文核查输出截断 | 已完成，已上线 `d74c38b` | 回查分段按输入容量装满一批，逐段判断的输出超过渠道上限，整条断言记为「全文核查未完成」，整篇停修（第四轮精读与幻灯片）。每批最多 12 段，输出仍被截断时对半拆批回查，最多三层 |
| S59 | 评审结构核对输出截断 | 已完成，已上线 `d74c38b` | 同行评审两两比较按输入容量装满一批，输出截断后整份评审判为不可修订，第一版草稿之后修订 0 轮。每批最多 16 条，截断时对半拆开重试 |
| S60 | 无出处公式可修订 | 已完成，已上线 `d74c38b` | 公式标了引用但所引来源中没有可对照的原文，原先记为「公式专门核验未完成」并让整篇停修；现在作为正文问题提示改引或删去 |
| S61 | 限定范围的缺失写法 | 已完成，已上线 `d74c38b` | 全文回查已确认缺失时，「现有证据未给出…」「本次已核验材料中未见…」这类限定在证据范围内的写法与「全文文本中未见」同样接受；未限定的「作者没有给出…」仍拦截。只放宽措辞，全文回查本身不变 |
| S62 | 统计绑定与内部字段 | 已完成，已上线 `d74c38b` | 「…Pearson 相关；口径为两两成对删除缺失值后的有效样本量 n=12」沿用前一分句点名的两列，6 次线上数据分析重放均为 0 处问题；正文出现 `ledger_path`、`evidence-table` 等表格规格字段按生产过程描述处理，写作提示同时禁止 |
| S63 | 网关限流退避 | 已完成，已上线 `d74c38b` | 限流错误按网关给的 retry_after（1 秒）立即恢复，每次重跑数分钟又撞上限流，一个任务反复 31 次。15 分钟内连续的限流按 5、10、20… 秒退避，最长 5 分钟，网关给出更长的等待时仍以其为准；阶段让出不受影响。线上测试脚本改为等前一个任务结束再提交下一个，读取交付登记失败时记录后继续 |
| S64 | 统计绑定：行数、口径短语与原假设 | 已完成，已上线 `8ad53ed` | 「样本量按不同口径分别陈述：总行数 12」对照数据行数；「以完整配对数 12、排除 0 为准」不再当作点名别的对象；「均值差不为 0」是原假设表述，不当作均值差的取值。连带修正：只在背景计数里出现的列（scene）不再换掉检验的分组口径，背景列不跨句沿用（此前「Pearson 相关的有效样本量 n=12」被绑到 scene 计数上，数值巧合才未报错），台账只有一项配对检验时「配对检验…」不再沿用上一句的 Pearson。三轮线上数据分析重放均 0 处问题 |
| S65 | 引用支持核验输出截断 | 已完成，已上线 `8ad53ed` | 16 段一批的判断输出超过渠道上限时整批记为「核验调用失败」，整篇不可修订。截断时对半拆批重试，最多三层，仍截断才如实记为失败 |
| S66 | 逐段回查并发 | 已完成，已上线 `8ad53ed` | 逐段的全文与公式回查互不依赖，先并发预取（同时最多 4 段排队，模型执行名额仍由调用层按 DR_PROVIDER_MAX_CONCURRENCY 统一限流），逐段循环复用其记录；判定逻辑与调用次数不变。租约丢失、限流等异常解包后按原类型上抛 |
| S67 | 公式修订意见附原文 | 已完成，已上线 `8ad53ed` | 「公式未能与所引原文对上」只告诉写作者按原文写法改，写作者看不到原文怎么写，同一处连续三轮被打回。修订意见附上核对者定位到的原文式子（最多两条，各 240 字） |
| S68 | arXiv 限流时的论文导入 | 已完成，已上线 `bb5015d` | 点名论文的元数据请求遇超时、429、5xx 按退避重试三次，遵守 Retry-After（最长 30 秒）；所有点名论文都因临时故障未取到时，导入步骤抛出异常交执行层按恢复策略稍后重跑，不再交出未读论文的空结果 |
| S69 | 诊断检验自带的样本量 | 已完成，已上线 `bb5015d` | 「Shapiro-Wilk 检验…统计量=0.9234，p=…，n=12」本行点名的方法在台账检验记录里带有 n 时，多变量的 n 绑定到该记录；四轮线上数据分析重放均 0 处问题 |
| S70 | 预取并发空转 | 已完成 `b58e338`，待上线 | S66 同时排队 4 段而渠道名额只有 2，等名额 30 秒超时被判繁忙，整批重试空转（`f7fec6c7` 2 小时只做了约 50 分钟的事）。预取宽度改为不超过渠道名额，尽力而为：单段失败不取消其他段，由逐段循环重做 |
| S71 | 输出截断降档重试 | 已完成 `b58e338`，待上线 | 结构化解析与写稿流遇到输出截断时降一档思考强度（high→medium→low）重试，不消耗重试次数；最低档仍截断才如实失败 |
| S72 | 写前逐字约束与修订定位 | 已完成 `52bb123`，待上线 | 写作提示要求句中数字与专名能在所引素材原文中逐字找到；「第 N 行」修订意见改写为「以「…」开头的段落」，写作者能定位 |
| S73 | 交付门限分级 | 已完成，待上线 | 剩余问题分硬门、可修订、建议三级（`issue_tiers.py`，未登记代码按硬门）。只剩可修订问题时任务完成，正式文件照常生成，相关段落就地标「〔待核：原因〕」，清单在 `completion.flagged`，运行页列出；硬门照旧停在待复核 |
| S87 | 结构化输出里的公式反斜杠 | 已完成，待上线 | 模型在 JSON 字符串里照抄论文公式时常只写一个反斜杠。`\alpha`、`\mathbf`、`\sigma` 是非法转义，整次输出解析失败后重新生成（一次完整调用）；`\tau`、`\frac`、`\beta`、`\nabla`、`\rho`、`\times`、`\text` 恰好是合法转义，被静默读成制表符、换页、退格、换行、回车加剩余字母（`\tau` 变成制表符加 `au`），逐字摘录与原文对不上，公式被破坏。所有结构化调用（抽取、支持判定、定向修订、幻灯片、导图）共用这一解析。`extract_json` 解析前补全这类反斜杠：非法转义一律补；退格、换页后跟字母一律补；制表、回车、换行后只在构成已知命令时补；`\nu`、`\ne`、`\neq`、`\to` 等去掉首字母后可能是正常内容的短命令，只在紧跟公式记号时补。写对的双反斜杠、真正的换行与 Unicode 转义不变。验证：专项 21 项，含一次结构化调用不触发重试、结果不含控制字符。未改：没有在提示词里要求模型把反斜杠写成两个（可能被写成四个），线上实际出现频率待按任务记录确认；后面跟空格的短命令（`\neq 0`、`\nu = …`）仍无法与换行区分 |
| S86 | 定向修订逐段采用 | 已完成，待上线 | 一次定向修订请求改多段时，任一段的替换不合格（改了段落结构、内容没变、用了未提供的来源、漏回一段）整批作废，写作环节随即以「修订失败」结束，其后的自动修订也不再进行（`completion_repair` 遇到 `revision_failed` 不再重试），其余合格的替换一并丢掉。改为逐段检查、逐段采用：不合格的那段保留原文，下一轮核验仍会指出它并可再修；一段都没采用时仍按原样停止，不重复提交同样的修订。每段的结构、来源编号与内容变化检查不变，采用后仍须重新通过逐字、数值与语义核验。验证：专项 5 项，定向修订相关 10 个测试文件 159 项通过。未改：只要有一段无法定位或不是单一段落，整次定向修订仍退回整篇重写 |
| S85 | 任务页「下一步」 | 已完成，待上线 | 待复核时下一步散在三处：顶部提示条列问题，研究流程面板与交付物面板各有一个继续按钮，前者创建后续任务失败时没有任何提示。合成任务页顶部一张卡（`RunNextStep`）：问题按处理方式分为先要解决、补证据、改正文、重新生成文件四组（分类来自后端 `workflow.issue_groups`，历史任务没有分类时整体列出）；只有一个主操作并写明会做什么（「修订正文（3 项）」「补充研究（1 项缺口）」），后端判断先补证据时以补充研究为主；只是文件没生成时指向交付物；带段落摘录的问题可点击跳到正文对应段落并短暂标出，不再显示读者看不到的行号；修订失败与版本冲突有提示。另两处重复按钮移除，完成但附待核条目的任务用同一张卡。验证：前端 81 文件 / 560 项、TypeScript、ESLint、构建通过；受控浏览器 56 项通过，其中新增 10 项实测 1440 / 1024 / 390 / 320 宽与明暗主题下无溢出、文字对比度不低于 4.5、段落定位落点不被页眉遮挡（实测中修掉窄屏下长串文字撑破卡片）。未改：问题分类仍由后端按关键词判断（`classify_issue`），含「来源」「文件」字样的正文问题可能分错组；任务页主图（证据图）与边注式引用未做 |
| S84 | 任务页本页目录与触屏、深色细节 | 已完成，待上线 | 本机演示实例按 4 种屏宽 × 明暗主题审计 11 个页面（溢出、截断、对比度、点按范围、控制台报错）。任务页桌面约 5,700 px、手机约 9,200 px，报告在一千多像素之后、交付物更靠下，只能一路滚动：新增吸附在页眉下的「本页目录」（`RunSectionNav`），列出页面上实际存在的区块，点选跳转并把焦点移到该区块，随滚动标出当前位置；宽屏三栏里始终并排在报告旁的进展、产物文件不列入，窄屏上下排列时才列出；打印与打印预览不显示。另修：深色主题「跳到页面内容」白字压浅蓝底（对比度 2.24 → 改用 `--on-primary`）；触屏上说明问号（18 px）、引用角标（25×17）、文献证据按钮（22 px）外观不变、可点范围扩大。验证：前端 79 文件 / 547 项、TypeScript、ESLint、构建通过；浏览器实测 1440 / 1024 / 390 宽与深色下每个目录项落点都在目录下沿 12 px 处、当前项随滚动依次变化、无横向溢出与控制台报错。未改：任务页有两个可见一级标题（任务问题与报告标题）；设置页数字输入旁的说明问号密度偏高 |
| S83 | 验收门名称补齐 | 已完成，待上线 | 本机演示实例的任务页交付面板直接露出 `research_sufficiency` 等内部门名：后端实际产出 29 个验收门，前端只给 23 个起了中文名，缺检索充分性、检索进度、来源读取、段落引用角标、文件可读取性、导图构成。门名表移到 `frontend/src/lib/gateLabels.ts`，交付面板与任务记录页的运行概览共用，并补 6 条说明；运行概览的待复核原因此前只认 18 个门名（其中引用核查、用户点名内容、表格依据等都不在内），其余一律并进「其他检查」，白名单补到覆盖全部门。`tests/test_role_labels.py` 新增核对：后端每个门都要有前端名称并计入统计。验证：离线假后端跑课题调研、文献综述、思维导图、幻灯片各一次，课题调研、文献综述、幻灯片任务页的 15 个验收门均显示中文名（思维导图的门明细默认折叠，未在页面上逐项读取，由上述测试覆盖）；工作台、问答、任务记录、资料库、研究策略、设置页可见文字无内部字段名，控制台无报错。角色广场仍显示 `research_writer` 等角色 ID，是配置工作流时要用的标识，未改 |
| S82 | 引用支持判定按批并发 | 已完成，待上线 | 逐段回查已并发（S 系列早先完成），但 `SupportReviewer` 的引用支持判定仍一批等一批：五批、每批两三分钟的正文要串行等十多分钟。各批互不依赖，改为在渠道名额内并发（最多 4 批，名额为 1 时仍串行）；批次划分、提示词、调用次数与判定不变，结果与协议修复记录按批次顺序合并，租约丢失、名额繁忙按原类型上抛。表格逐格核验走同一路径，一并受益。未改：全文回查的批次循环命中反例即提前返回，并发会多花调用，保持串行。验证：专项 12 项、后端离线全量 4183 通过 / 2 跳过；真实模型下的耗时变化待上线后按任务记录对比 |
| S81 | 前端改为学术期刊主题 | 已完成，待上线 | 光谱隐喻退役（删 `SpectrumBackdrop`、`spectralLines`、`spectrumRender`、毛玻璃与指针光斑），整站按一本期刊编排：暖白纸面 / 夜读暖黑底、深海军蓝操作色、期刊红只作节号与栏目标记；`lib/pageMeta.ts` 给每页定节号与栏目，侧栏即目录、顶栏是页眉（含卷期号），页头为「§ 节号 · 栏目」眉题 + 题句 + 白话说明；欢迎页插图改为文献引用网络（`IntroPlate`），运行页核验刻线保留。验证：前端 78 文件 / 542 项、TypeScript、ESLint、构建与包体（首包 gzip 117 KiB，CSS gzip 45 KiB）通过；受控浏览器回归 46 项通过（补精读原文段落接口夹具；草稿用例改为等跳转落地再后退） |
| S80 | 模型名额改为软限流、可在设置页调整 | 已完成，待上线 | 第十七轮课题调研 `7066ff0b` 空转 13 次以上、约 810 万 token 后取消：名额 2 个，等名额 30 秒即判繁忙，整次尝试作废后从抽取重来。名额改为软限流：占满时排队等待（默认最长 30 分钟，`DR_PROVIDER_QUEUE_SECONDS`），服务商短暂冷却也就地等完，不再中断尝试；「模型同时调用数」进入设置页（1–32，默认 2），按服务商配额自行调整 |
| S79 | 第十四至十六轮：剩余拦截全部是排版与分级 | 已上线 `12ec4d2`，复测中 | 课题调研 `98855716`（47 分钟）只剩名称上标 `MixS^2`、附录 `\cite{…}`、PDF 末段省略号误判 → `6eae650`；`d1a4255c`（45 分钟）内容复核通过，只剩 PDF 表格 `Ours-9stg` 越界（估列宽时把连字符名称拆成两词）→ `e91c8cb`。幻灯片 `7afa2afb`（37 分钟）正文与 PPTX 均生成，只因 3 页要点偏密、1 页缺备注停住 → 幻灯片门 warn 改为可修订，图表与数据不一致仍是硬门（`8425e31`）。文献综述 `7eaaf8db`（68 分钟）只因表格一格模型判定支持不足停住 → 单元格支持判定与正文段落同级可修订，依据越界、表格未渲染或被改写仍是硬门（`12ec4d2`） |
| S78 | 第十三轮：导图直接完成，综述只剩排版，课题调研因整机内存耗尽被记为出错 | 修复待上线 | 线上 `18cf79e`：导图 `ad1df3d8` 直接完成（51 分钟、226 万 token）；综述 `bbb6b242` 内容复核全部通过，只剩表格单元格照录 `512$\times$512` 与 PDF 表格长词越界两处排版问题（`699ea8d` 已修）；幻灯片 `2352cda9` 待复核（60 分钟、227 万 token，待查）。课题调研 `bf39fe08` 72 分钟写完报告后，渲染子进程在整机内存耗尽（服务器共 1.8 GB，与其他项目共用；api 空闲即约 520 MB 匿名内存）时被内核连续杀死 4 次，渲染服务按「连续中断无进展」停止，整个任务记为出错、用量记 0。修复：渲染失败时任务停在待复核并保留正文，交付面板可重新生成，交付前修订不再对此重复渲染；镜像设 `MALLOC_ARENA_MAX=2` 降低常驻内存。服务器内存仍是根本约束，需扩容或错开其他项目 |
| S77 | 第十二轮：同行评审直接完成，综述因一张表停住 | 修复待上线 | 线上 `a7ae62d`：同行评审 `4ef1eac4` 首次直接完成（38 分钟、195 万 token：抽取 14 次 11.5 分钟占大头，其中方法章节逐节补读 4 次；全文回查 18 次 5.5 分钟；公式核验 2 次输入 24 万 token，多来源窗口叠加）。综述 `74c171a3` 待复核：修订用尽后终稿机械复核唯一问题是一张表规格校验失败（「必须显式列出每一格」），整篇判部分回退，不生成任何正式文件。修复：终稿出口删去无法渲染的表格规格并原处注明；公式核验的窗口模式也受 2 倍整篇预算约束；可选概念图生成与修订按 schema 走低思考强度。导图、课题调研、幻灯片暂停，待成本修复上线后再测 |
| S76 | 精读直接交付与核验成本 | 进行中 | 第十一轮（线上 `83a902a`）精读 `a8ab78b2` 首次直接完成（21 分钟），数据分析 `9b34e665` 完成（5 分钟、13 万 token）。精读 130 万 token 中：公式核验 6 次输入 43 万（整节原文）、全文回查 19 次、可选概念图一次局部修订 5.7 万输出全是思考且最终未纳入。整篇原文上限 6 万字降到 2.4 万字（超出用摘录窗口），图示局部修订用低思考强度 |
| S75 | 排版问题不再拦截交付 | 已完成，待上线 | 第九轮（线上 `fd49aa9`）精读 `561cd1ed` 21 分钟、118 万 token，唯一硬门是 `1$\times$1`、`S1$\sim$S10` 这类紧贴数字的公式标记不被解析而成裸 TeX；数据分析 `7357911a` 内容核验全部通过（3 分钟、6.3 万 token），只因统计表超宽 PDF 生成失败。写稿出口确定性规整紧贴数字的单符号公式（不花模型修订）；PDF 表格超宽时压缩列宽并允许断行，不再报错 |
| S74 | 写作提示词 v2 | 已完成 `5044ee4`，默认启用，待上线 | 七类写稿提示按「任务→工作方法→硬性规则→文体→输出格式」重组，8 条硬性规则与审查代码一一对应（`writing_prompt.HARD_RULES`），表格规格只附给需要表格的任务。离线重放 8 份线上素材：首稿确定性问题约 16→5，同行评审输出 token 1.6万/2.2万→1.0万/1.6万。`DR_PROMPT_VARIANT=legacy` 可回退。盘点发现的待办：证据缺口五种措辞统一、数据分析写稿收不到用户点名要求、幻灯片标题页与讲稿规则互相矛盾 |

### 交付内容质量规则借鉴（2026-10-31，已随 60039cd 上线）

来源：对外部科研 agent 技能库与交付约束层的只读分析（仓库根 `apevon-core-skills.zip`、`apevon-constraints.zip`，不入库）。
只借鉴规则与检查项，自行实现，不搬原文、脚本与品牌。其交付格式层（Markdown 门、跨格式一致性、PPT 溢出、生产过程描述、
内容绑定的终稿核验）本项目已有，本轮只补内容论证层与渲染检查。新检查一律先作建议、不阻断交付，
在真实模型样本上统计误报后再决定是否升为硬门。

| 编号 | 工作项 | 状态 | 完成判据 |
| --- | --- | --- | --- |
| S15 | 中文学术语体词表 | 已完成 | 空壳句式（值得注意的是、综上所述等）、空洞评价（具有重要意义、提供新的思路等）、读者指令、段首连接词堆叠、作者自指起句过密、长破折号过密进入学术检查；全部为建议级并登记为文体代码；引文、代码、公式不查，干净学术文本零命中 |
| S16 | 无依据强断言提示 | 已完成 | 无数值的「优于」类比较、无检验依据的「显著」、无来源的「首次」、把实验结果写成「证明」、无引用的「已有研究表明」给出可定位的建议；带数值、检验、引用或转述作者主张的同类句子不命中 |
| S17 | PDF 渲染几何检查 | 已完成 | 在现有替换字符与末段截断检查之外，报告文字层无法识别的字符、不同汉字渲染成同一形状或空白（缺字方框）、文字互相重叠与窄列中文逐字换行；只作建议，检查本身失败时写明「未完成」而不是显示为通过；构造样本各有正反用例，正常报告与 4 页长表格零命中 |
| S18 | 来源元数据核对 | 暂缓 | 评估结论：参考文献条目取自检索元数据（OpenAlex、arXiv）与上传文档元数据，不由模型生成；缺失字段写「未识别」，撤稿来源在引用中标注并由证据门拦截，上传 PDF 只在首页唯一识别出 DOI 时采用。剩余风险是上传文档的 DOI 与题名互相矛盾，核对需要对外查询，开关默认值由用户决定后再做 |
| S19 | 主张强度与证据匹配 | 待设计，需真实模型验证 | 核验模型判断支持关系时同时给出允许的确定性（证明 / 支持 / 提示 / 未决），由代码比对正文措辞强度 |
| S20 | 建议逐条处置 | 待设计，需真实模型验证 | 每条建议在终稿核验中改掉、删掉或写明保留理由与依据，记录绑定内容摘要，改稿即失效 |
| S21 | 一处归属与反向提纲 | 部分完成 | 已完成：同一句话在两处各写一遍时给出建议（去掉标点、引用角标与引号内原文后比对，较短一句整体出现在另一句中也算，译文节不参与）。修订轮逐段标注功能与去留仍需真实模型验证。「结果与讨论重复报数」不做：现有模板没有成对的结果 / 讨论章节，摘要与结论复述关键数值属正常写法 |
| S22 | 场景节契约与任务分诊 | 已完成 | 章节契约增加各节常见错误，只进写作提示，不改模板接口；写作提示加入「表述要求」，与 S15、S16、S21 的建议级检查共用同一份词表，写作时先避开，检查只兜底；精读与评审先判论文类型（方法、实验、理论、数据集、综述，可兼属）再定重点，类型不单独成节，素材未覆盖的检查项写成待核查。改进幅度复算不另做：现有数值门已要求派生数字写成可核对的显式算式。导图分诊评估后未改：现有提示已要求按用户关心的关系组织、不逐条搬运素材，加「复现原文结构」模式需要真实模型对比 |
| S23 | 用本结果继续 | 部分完成 | 已完成：开放检索的课题调研、文献综述完成后，交付区可另建幻灯片或思维导图任务，复用原任务已核验的发现、引用与来源快照，不重新检索，只运行目标写作者，按目标模板的契约与验收门独立检查，原任务不变；仅用指定材料的任务暂不提供（其验收要逐份核对原材料）。待做：精读转评审复用全文解析；课题调研输入为方向时先出候选题目矩阵 |

验证：新增 9 项回归（学术检查 4 项、PDF 版面 5 项）。非 PostgreSQL 全量 3,910 项通过、1 项跳过（82 项 PostgreSQL 用例排除）。「转述作者主张」例外在全量运行后补入，涉及学术检查、门禁、修订与交付的 57 个测试文件复测 1,039 项通过；其中双进程共享渲染用例在组合运行中失败 1 次，单独重跑 3 次、整文件重跑 2 次均通过，渲染代码本次未改动。源码与测试目录 Ruff、全仓 Mypy（286 文件）通过。交付格式指纹由 66 升至 67，发布后历史任务按新规则重算交付登记、打开时重新渲染。顺带修正设置页三处与代码不一致的说明：综述引用下限默认 8（原写 20）、证据引文上限默认 800 字（原写 600）、文体与引用堆砌只作建议（原写会要求返工）。未调用真实模型，未部署。

第二轮（S21–S23）验证：后端新增回归 4 项（整句重复 2 项、写作提示与论文分诊 2 项）和派生任务 3 项（内存与 SQLite 两种存储各跑一遍，共 6 次），前端新增 2 项。非 PostgreSQL 全量 3,920 项通过、1 项跳过（82 项 PostgreSQL 用例排除）；之后改为复用同一请求已算好的材料版本摘要，派生与修订相关 28 项复测通过。前端 78 个文件 542 项通过，TypeScript 与 ESLint 通过；`deep_research`、`tests`、`scripts` 的 Ruff 与全仓 Mypy（287 文件）通过。`ruff check .` 报 252 处，全部来自未入库的解压目录 `apevon-update-2026-10/`、未入库的 `docs/validation` 探针脚本，以及已入库、本轮未改动的 `docs/archive` 探针脚本。写作提示有变化：写作进度绑定提示词，发布前未完成的写作阶段在发布后恢复时会重新撰写。交付格式指纹仍为 67，与 S15–S17 同批发布无需再升；若分批发布，S21 需再升一次。未调用真实模型，未部署。

### 交付物质量检验（2026-10-30 完成，2026-10-31 随 60039cd 上线）

| 编号 | 工作项 | 状态 | 完成判据 |
| --- | --- | --- | --- |
| S11 | Word 行距 | 已完成 | 正文由「1.35 倍」改为「最小值 18 磅」，参考文献由「1.25 倍」改为「最小值 15 磅」。微软雅黑在 Word 里的单倍行距已约为字号 1.7 倍，叠加倍数后段内行距 24 磅（2.3 倍），同一份线上报告 Word 排 9 页、PDF 7 页；修复后 Word 7 页、段内 18 磅，与 PDF 的 1.7 倍行高一致，行内公式更高时仍自动撑开 |
| S12 | PDF 分段函数间距 | 已完成 | `cases` 的取值与条件之间补一个正文字宽（同 LaTeX `\quad`），此前 PDF 印成「x² x > 0」；Word 原生公式与对齐环境不受影响 |
| S13 | 幻灯片真实标题 | 已完成 | 版式由空白改为「仅标题」，封面、内容页、参考文献页标题写入标题占位符，大纲视图与辅助功能可读取；装饰色带置于标题之下 |
| S14 | 思维导图分支页去内部字段 | 已完成 | 分支页不再显示内容哈希；一级节点的父节点显示导图主题而非 root；图片元数据中的版本保留 |

检验范围与结论：

- 离线全组合：7 类模板 × 检索策略共 14 种组合在离线假后端下全部到达终态。9 种产出全部承诺格式，文件均可打开，无残留 Markdown 标记、乱码字符或外链资源，清单哈希一致；「仅指定材料」3 种、同行评审与数据分析报告共 5 种被硬门拦截，原因是假模型的固定文本无法通过证据核验、引用越界或缺少评分，拦截后只保留标为未通过的 Markdown，符合设计。
- 真实 Office：本机 Word / PowerPoint 能直接打开并导出全部 DOCX / PPTX；富内容样稿（36 行跨页长表、144 个原生公式、矩阵与多行推导）三种格式数值一致、表头跨页重复、无越界文字。
- 线上真实交付（只读核对）：18 个任务中 6 个有交付记录（其余早于交付流程），其中 5 个的各版本都只得到未通过的 Markdown。论文精读 2 个、文献综述 1 个为正文检查未过、退回证据摘录，并伴随「用户点名要求缺少覆盖核查记录」「终稿核验记录失效或缺失」；8 月两个课题调研为模型直写表格缺少渲染规格。这些交付生成于 08-12 至 10-10，此后没有新的线上任务，当前版本在真实模型下的交付通过率尚未验证（见 F12）。

### 一问一谱：每次研究读作一组思路线（2026-10-29）

| 编号 | 工作项 | 状态 | 完成判据 |
| --- | --- | --- | --- |
| S9 | 研究谱与任务谱纹 | 已完成 | 每个子问题是一条思路线：有核验通过且语义支持的证据为亮线，检索过但没有可用证据为暗线，尚未检索为待显。任务页显示整幅研究谱与逐线明细；任务记录每行带谱纹，由运行摘要计算（每页两条聚合查询，不加载证据正文）。页头统一为一个组件，题句去掉光谱学知识，只讲研究本身；欢迎页验收脚本跟随入口按钮改名 |
| S10 | 任务记录谱纹重画 | 已完成 | 标题下的彩色渐变带改为独立的「研究谱」列：一条思路一道细线，旁注「已证 / 总数」；亮线按由紫到红等亮度取色并带光晕（深色主题更亮），暗线为灰，待显短而淡，没有拆分思路的任务留空；进入页面时逐条升起，悬停或键盘聚焦时亮线依次一闪，运行中任务的待显线缓慢明灭，减少动态效果时全部关闭；手机端谱纹单独一行 |

验证：S9 前端 78 文件 / 539 项通过，类型检查、ESLint 与构建通过；后端 mypy、源码目录 Ruff 与相关 213 项通过。离线假模型给每条思路都配了证据，暗线通过在截图脚本中拦截接口返回来验证，浅色、深色主题下任务页与任务记录均清楚可见。S10 前端 78 文件 / 540 项通过，类型检查、ESLint、构建与包体检查通过，浅色、深色、悬停与手机端截图检查无误。

已于 2026-10-29 发布到 <https://search.lxinyer.com/>：S9 为 `8c62e1a`，S10 为 `80236f8`（见 [RELEASE.md](RELEASE.md)）。

### 过渡、观感与场景链路打磨（2026-10-28 第二轮）

| 编号 | 工作项 | 状态 | 完成判据 |
| --- | --- | --- | --- |
| S5 | 欢迎页离场过渡 | 已完成 | 由「光谱铺满全屏」改为：谱线收拢进「进入」→ 汇成光核 → 从该点打开柔边圆孔露出工作台（约 1.06 秒，减少动态效果时直接进入） |
| S6 | 观感收敛 | 已完成 | 删除首页五道谱线组件、按钮按文字随机染色、图标按钮旋转虹彩环、主按钮扫光与虹彩描边、示例问题彩点、大面板指针聚光；背景谱线沉到视口底部不再穿过内容；有题句的页头以题句为视觉标题、页名降为小字标签；任务标签只在显著溢出时提示滑动；任务记录 Token 列去掉逐行单位；批量删除只在勾选后出现，并使用危险操作样式 |
| S7 | 场景链路离线审计 | 已完成 | 7 类模板 9 种组合在离线假后端下全部到达终态。修复：离线假模型缺少幻灯片 / 思维导图结构化响应导致两条链直接报错；内置示例数据是重复测量设计、只能给描述统计，改为独立样本设计并加回归 |
| S8 | 精读原文视图 | 已完成 | 新增只读接口 `GET /api/runs/{run_id}/reader/{document_id}/passages`（按任务归属鉴权）；上传的 Markdown / 文本、粘贴论文与无 PDF 的论文链接在阅读页按原文顺序显示冻结正文，证据定位会高亮对应片段；产物文件分组改用中文阶段名 |

验证：前端 77 文件 / 533 项通过，Lint、构建与包体检查通过；后端相关 170 项 + 精读 19 项 + 工作台 / 数据集 82 项通过。离线审计脚本结果见本地 `$TEMP/drdemo2/audit2.json`（不入库）。离线假模型只返回几十字的固定文本，审计只证明链路可走通，不代表真实模型的内容质量。

### 谱线主题与运行页整理（2026-10-28）

范围：前端视觉与文案改为统一的「谱线」隐喻（谱线即命运、谱线即思维），替换此前各页各自堆叠的装饰；同时修正运行页的进度表达。

| 编号 | 工作项 | 状态 | 完成判据 |
| --- | --- | --- | --- |
| S1 | 谱线视觉系统 | 已完成 | `lib/spectralLines.ts` 统一真实谱线数据与波长配色；欢迎页改为谱线显影 / 汇聚画面；背景改为光谱带 + 本页谱线；侧栏与顶栏去掉英文副标题，改为元素与谱线标注；删除光环、星点、轨道、漏光与隐藏的英文标语 |
| S2 | 题句文案 | 已完成 | 首页「思有千线，终汇一谱。」及问答、记录、资料库、精读、证据、设置、策略、角色、空状态、引导弹窗按谱线隐喻重写；按钮与状态文字保持直白 |
| S3 | 运行页进度一致性 | 已完成 | 交付生成前阶段按顺序推进（不再同时出现多个「进行中」或未开始就「已完成」）；顶部进度显示中文步骤名而非内部节点名；活动流的编排事件改为中文；阶段轨道改用主题令牌（修复深色下进行中卡片文字不可见）；无补充信息时不再单独显示任务类型卡；步骤明细折叠到进展之下 |
| S4 | 首页配置语义 | 已完成 | 「研究档位」更名为「研究规模」并说明与检索策略的分工；切换检索策略时规模回到对应默认，避免矛盾组合 |

已于 2026-10-28 发布到 <https://search.lxinyer.com/>（`84d86e6`，见 [RELEASE.md](RELEASE.md)）。

验证：前端 78 文件 / 534 项通过，TypeScript、ESLint、构建与包体检查通过；后端工作流状态与相关接口回归 355 项通过（新增 2 项顺序推进用例）。离线假后端实例上用 Chrome 截图检查了欢迎页（桌面 / 手机、明暗、悬停与离场）、各主页面与运行中 / 已完成任务页。未调用真实模型。

### 本轮优化修复（2026-10-22，本地已完成，未部署）

范围：在现有未提交改动上完成回归收尾、类型修复、Windows 文件保存、任务恢复和交付证据门修复，以及发布文档校准。保持现有默认参数；部署、真实付费模型评测和线上容量验证仍按下方事项单独记录。

| 编号 | 工作项 | 状态 | 完成判据 |
| --- | --- | --- | --- |
| R1 | 阅读器、思考面板与会话分页回归 | 已完成 | 更新材料准入、延迟刷新、折叠渲染和分页测试；补齐 PDF 媒体查询/视口模拟及减少动效断言。前端 79 文件 / 537 项通过，类型、Lint、构建、OpenAPI 与包体检查通过 |
| R2 | 后端类型与新增任务链路收尾 | 已完成 | 16 个类型错误已清零，Mypy 286 文件通过；全仓 Ruff check 通过。修正工作流状态预期与资料库测试替身，相关回归通过 |
| R3 | 发布身份及文档链接一致性 | 已完成 | 统一为最新已有发布记录 `e298b09e5234`，明确未核实当前线上版本；修复两处归档链接，README 与 docs 顶层 79 个本地文件链接检查通过 |
| R4 | 最终验证与结果登记 | 已完成 | 当前非 PostgreSQL 清单 3,895 项：分段执行与受影响文件复测后，去重为 3,894 通过 / 1 跳过，无未覆盖或未解决失败；前端 537 项通过。详细口径及本地证据见下方 |
| R5 | Windows 长路径与共享读写 | 已完成 | 统一目录/临时文件、清单及检查点的长路径处理；原子替换遇到短暂读占用最多尝试 6 次、累计等待 0.31 秒，持续失败保留旧文件并报错。存储与配额 24 项、工作台与版本化交付 91 项通过 |
| R6 | 空检查点恢复与证据失败导出 | 已完成 | 调度快照不再把空检查点变为可恢复任务；失效导图核验、必需材料缺失、错误统计解释、超长引文、未覆盖的明确要求、不合格表格证据和未批准正文阻止正式格式；PPT 数值不一致标记失败，诊断材料和数据保留。交付格式指纹升级为 66，相关交付复测 578 项通过 |

基线：2026-10-22 本地后端定向 38 通过、16 个 PostgreSQL 用例未运行；前端三文件 20 通过 / 11 失败；Mypy 检查 286 文件，6 文件 / 16 错误。使用本机 Python 3.11 工具链；项目 `.venv` 尚未安装开发测试依赖。

本轮验证结果与证据：

- 后端按当前收集清单核对每个用例 ID，合并分段执行及最新复测结果：**3,894 通过，1 跳过**，82 个 PostgreSQL 用例排除。不是单次全量全绿：整轮曾因旧问答测试缺少调度依赖且无限等待而中止；补齐模拟应用、限定等待并清理任务后，该文件 29 项通过，剩余文件和所有失败项均已完成验证。
- 最后交付相关复测 **578 项通过**，工作台与版本持久化 **91 项通过**，文件保存与配额 **24 项通过**；这些与总数重叠，不另行累加。Graphviz 图结构用例因缺少可执行文件而跳过。
- 前端 **79 文件 / 537 项通过**；Lint、TypeScript、构建、OpenAPI 契约与包体检查通过。后端全仓 Ruff check 和 Mypy **286 文件**通过；未进行全仓格式重排。
- 本地证据位于 `artifacts/repair-20261022/`：`summary.json` 保存逐用例结果与证据文件名，`final-source-hashes.json` 保存最终 683 个 Python 文件的哈希，汇总时核对无漂移。分段日志、JUnit XML 和前端 JSON 均保留，原失败记录未覆盖；该目录不入库。
- 当前综述默认来源数 8、引文长度上限 800、问答总修订上限 2 均保持原设置；更新了旧默认值断言和相关说明，显式参数覆盖及严格证据检查继续验证。
- 本轮未部署、未连接实验室或生产服务器，未运行 PostgreSQL 专项、真实浏览器交互或付费模型质量评测。真实延迟、科研内容正确性和生产混合负载仍按 F1–F7 单独验收。

### 最高优先级：交互等待与重复核验（2026-10-20，本地开发，未部署）

- 优先改善问答和轻量任务的等待；调研、综述和深度研究继续允许长时间执行，不通过降低核验要求或模型思考强度缩短任务。
- 模型请求队列在同一进程、连接池和凭据内优先调度交互请求；存在研究请求时，连续放行三次交互请求后给研究请求一次机会。数据库仍控制服务范围的并发、速率和租约；不抢占已运行请求，不宣称跨进程全局优先级。
- 在一次研究或问答执行内复用输入、规则、模型参数与证据范围完全相同的语义及一致性核验，合并并发重复请求；核验后仍执行当前来源和数值等程序检查。失败、缺失/重复编号不缓存，模型、证据或请求范围变化后重新核验。
- 长论文的片段选择与 token 估算移到已有的有界工作线程池，保留原文选择规则，避免阻塞 API 事件循环中的其他问答和停止操作。
- 2026-10-20 曾记录本地相关回归 **192 通过**（排除 PostgreSQL 用例），覆盖优先排队、研究不饥饿、取消释放、重复调用计数、缓存失效及问答兼容。当时遗留的类型问题已纳入本轮修复，当前验证结果以上方 R1–R6 为准。真实端点延迟和多进程负载效果仍需部署后分别验证。此项优先于 Jev 接入、增加功能和简历指标建设。

- 线上地址：<https://search.lxinyer.com/>。当前运行 2026-11-01 发布的 `88ff116cfa8cf9cbc2f2961e90d718ca449ebfae`，数据库 **0045**（发布序列见 [RELEASE.md](RELEASE.md)）。
- 最新发布、验证证据、备份和回滚统一维护在 [RELEASE.md](RELEASE.md)。后续文档提交不改变生产应用版本。
- 生产沿用 inline、任务并发 1、渲染并发 1、应用容器 1 GiB、PID 256 和只读根；未切换双 worker。
- 实际调用预算、上下文保护、局部修订收敛、单轮取消和显式恢复、版本化交付与持久化渲染回执均已上线。
- 最新发布完成工程回归和线上冒烟，未新增真实付费模型质量评测。本会话尚未收到新版逐项人工验收结果，
  不据此推断用户是否已自行测试，也不把自动检查通过写成科研正确率达标。

## 已上线的工程范围

以下各项均为“工程完成 / 已发布”，真实质量和使用效果按下一节分别验收。

| 编号 | 已交付范围 | 当前边界与人工核对重点 |
| --- | --- | --- |
| N0 人工验收 | 任务与文档版本绑定的验收记录、问题位置、最小问题包、旧包下载 | 保留首次与恢复结果，用户评价不由自动评分代填 |
| N1 课题调研 | 要求覆盖、结构化比较条件、互补证据与限定范围、页面和导出记录 | 核心结论是否回答问题，来源是否充分，研究完成与后续问答分别判断 |
| N2 文献综述 | 复用可比组综合结构，补比较口径、否定结论取证、长表与公式分页 | 未宣称新建综合算法；指定材料与开放检索分别核对综合质量、研究空白和比较公平性 |
| N3 同行评审 | 阅读覆盖、版本绑定导览、意见依据、严重度和评分解释 | 评价是否抓住重要问题，批评是否属实，建议是否可执行 |
| N4 论文精读 | 关注点、公式图表证据、多候选和跨页阅读、定位前版本校验、迟到响应保护 | 新论文方法解释和持续追问质量待验收；文字锚点不能冒充精确 PDF 坐标 |
| N5 数据分析 | 分析设计、缺失与排除摘要，统计 ID 到正文和 XLSX 的定位 | 支持独立样本与明确两列配对；未实现通用重复长表转宽或重复测量推断 |
| N6 汇报幻灯片 | 讲稿预算与分页检查、原生表格/柱状图/折线图、可编辑工作簿和公式、用户 PDF 区域框选 | 原图作为图片保留来源；PowerPoint/WPS 实际编辑、投影和目标时长试讲待验收 |
| N7 思维导图 | 短标签与完整说明、总览和分支分页 PNG、覆盖索引、关系与引用导航 | HTML/PNG/Markdown 已交付；复杂关系组织、屏幕和纸面可读性待人工核对 |
| N8 长对话 | 字面约束与改口保护、20/50/100 轮受控边界、实际输入用量校准、恢复策略版本绑定 | 规则保护不等于理解所有自然语言；真实长对话语义、延迟和费用仍需反馈 |
| N9 整链回归 | 受控浏览器与隔离真实 API 验证，覆盖身份、上传、停止恢复、版本、定位和下载 | 模拟响应不算真实模型质量评测；生产冒烟范围见发布记录 |
| N10 调用监控 | 实际请求计数、去重重放、身份隔离统计、每日执行状态、提供方用量 | 首次结果不被恢复倒写；计量或价格缺失时用量/费用保持未知，不自动付费重跑 |
| N11 前端设计 | 工作台密度、配置和提交栏、移动端换行、错误可见性、任务产物阅读控件 | 已做浏览器布局检查；实际填写效率、长内容阅读和常用设备体验待人工验收 |

## 接下来：用户线上人工验收

优先新建任务检验首次交付，再单独检查停止、恢复、追问及重新导出。历史修复样本不能替代新版新输入。
结果登记到任务页人工验收记录，必要时使用 [验收模板](N0_ACCEPTANCE_RECORD_TEMPLATE.md)，
并同步 [质量矩阵](REAL_TASK_QUALITY_MATRIX.md)。可以逐场景验收，无需一次完成全部场景。

| 验收方向 | 必须核对的用户结果 |
| --- | --- |
| 课题与资料库研究 | 主题和要求完整，结论有已读取的依据，来源失败明确暴露；报告和后续问答分别记录 |
| 文献综述 | 跨文献综合成立，比较条件一致，冲突和局限保留，不用短摘录缺失推断全文或领域缺失 |
| 同行评审 | 原文、批评、严重度、评分和修改建议一致，关键方法材料不足时说明限制 |
| 论文精读与追问 | 公式符号、图轴、子图、实验条件和适用边界正确，跨页证据可回查，改口和指代不丢失 |
| 数据分析 | 分析单位和设计正确，统计值可复算，样本构成、单位、排除原因与 XLSX 一致；不强行推断不支持的设计 |
| 幻灯片 | 在常用 PowerPoint/WPS 打开并编辑文本、公式和原生图表；检查投影可读性、分页、讲稿和目标时长 |
| 思维导图 | 总览易懂，展开含义完整，分支图可读，跨分支方向和索引可理解，引用与版本一致 |
| 共同交互 | 桌面/手机无覆盖，思考和对话状态真实，引用定位可操作，旧文件保持原字节，停止恢复无重复工作 |

必须同时保留应用版本、输入标识、任务/请求 ID、文档版本、首次结果、恢复结果、问题位置与原文/数据依据。
不能用平均分抵消错误证据、方向/单位/公式错误、错误实验设计、跨用户/版本混用或核心文件损坏。

## 真正未完成的后续事项

下列事项未因本轮上线自动完成，也不是当前已确认的线上故障；按人工反馈和实际证据决定是否启动。

| 优先级 / 编号 | 当前状态 | 下一步与完成判据 |
| --- | --- | --- |
| P0 / F1 人工验收问题闭环 | 待用户反馈具体问题 | 绑定失败版本和原始材料，复现后修复并验证同例；首次失败不改写成成功，恢复和新输入复测分别记账 |
| P1 / F2 科研质量与模型角色校准 | 待人工样本 | 按 N1–N8 的具体失败定位取证、提示词、角色或预算问题；在质量不下降前提下减少重复调用，不全局改成弱思考，不默认增加调用上限 |
| P1 / F3 复杂来源阅读 | 未排期 | 扩充新论文、扫描件、旋转页、多文档和超长 PDF 的定位验证；已有旋转区域测试不代表全部解析路径通过 |
| P1 / F4 Office 实际使用 | 待人工验收 | PowerPoint/WPS 编辑并试讲，记录软件版本和原文件；LibreOffice 7.4 的 PPT 数学兼容性与 WPS 自动化清理问题不算已解决 |
| P2 / F5 生产容量与 worker 拓扑 | 未排期 | 需要更多并发时，先验证真实模型负载叠加渲染、PPT 并发、取消和进程回收，再决定资源和 worker 数量 |
| P2 / F6 历史异常诊断 | 待新证据 | 早期渲染 RuntimeError 根因仍未确认；历史连接回收告警不直接认定为现存泄漏，复现后定位真实生命周期 |
| P2 / F7 质量基准扩展 | 未排期 | HSI 增加第二名标注者及多论文数值、条件、独立来源、列划分回归；证据分级与近重复检测先核对现状再决定增量 |
| P2 / F8 产品与维护项 | 未排期 | 优先级 API 暴露方式、权限和通知渠道待产品决定；全仓 Ruff 格式债单独处理，不混入行为修复 |
| 候选能力 / F9 新设计与新格式 | 未承诺 | 两条件长表适配需明确实体匹配、未配对对象与单位；多时点/嵌套/聚类/混合推断、更多图型、XMind、XeLaTeX/latexmk 需另行设计验证 |
| 可选维护 / F10 GitHub CI | 按用户部署方式暂不推进，不作为上线前提 | 用户明确以 SSH 管理的阿里云服务器作为部署环境，当前按本地必要回归、部署后的服务状态及真实任务交付验证推进。历史失败记录：供应链审计、PostgreSQL 渲染队列、Ruff 格式和精读证据抽屉浏览器脚本；这些记录不等同于已确认的当前生产故障。本轮没有修改或关闭 GitHub 工作流。 |
| P2 / F11 页面首次打开偏慢 | 待复现 | 用户反馈新版部分页面首次打开慢、再次打开快。10-29 初查：前端按页面拆为 33 个分包（gzip 共约 421 KB，最大 markdown 包 124 KB），首次进入某页需下载对应分包；服务器 nginx 对 js/css 设 `expires 1m`（`Cache-Control: max-age=60`），带哈希的静态文件一分钟后即需重新校验；应用本身不设该缓存头，也没有网页字体。按用户决定，复现后先查运维日志再动配置。完成判据：记录复现页面与耗时，修复前后对比首次加载 |
| P0 / F12 真实模型交付通过率 | 待用户授权 | 用 `scripts/accept_delivery_live.py`（只读服务器模型配置，输入为冻结公开论文与合成数据，不部署、不写服务器）或由用户在线上新建任务，按模板复测；逐类记录是否产出全部承诺格式、被哪道门拦截及原因。历史上 6 个有交付记录的线上任务中 5 个只有未通过的 Markdown |
| P2 / F13 交付物观感 | 待产品决定 | 数据分析统计工作簿表头为英文内部字段名（可改双语表头，需同步测试里锁定的字段名）；思维导图 HTML 页仍显示「导图内容版本」；Word 与 PDF 的字体、标题配色和表格样式不一致 |
| P1 / F14 高光谱固定表进入交付文件 | 待用户决定 | 四张固定表目前只在报告文档视图和按需导出里，自动发布的 md/docx/pdf/html 不含。建议作为独立数据文件（如 `<stem>-hsi-tables.xlsx`）随包发布，数据仍取自 `hsi_tables_from_results`，不改审核正文与证据门；需同时定 `blocked` 时是否发布、指纹只在带档案时加版本键。固定表的标题与列名仍是英文、无数据的表仍以空表出现，改动会影响显式开启时的文档版本，一并决定 |
| P1 / F15 旧创建路径与数据分析的去留 | 待用户决定 | `POST /api/runs` 仍可直接创建幻灯片、思维导图、数据分析任务；6 条独立幻灯片/导图流程与约 4,500 行数据分析管线保留。删除前需确认验收脚本与冻结输入的替代方式（幻灯片/导图改为从派生验收），并明确数据分析是否彻底下线 |
| P1 / F16 派生幻灯片的 PDF 图像区域 | 未排期 | 图像区域框选只在首页的幻灯片输入分支里，入口分层后界面上不可达（API 仍支持）。需要时把框选接到派生动作上；数据表上传同理，随 F15 决定 |
| P2 / F17 粘贴全文的精读不可派生 | 未排期 | 支持需要把粘贴文本登记为一份材料（`intake.py`），并让幻灯片不再把论文正文当作汇报要求解析（`slide_content.py`）；当前给出原因并提示改用文件或链接 |
| P2 / F18 隔离浏览器集成的导出用例 | 待处理 | `integration-main.spec.ts` 的导出回执用例在夹具服务器上一直 pending，重构前快照同样如此；需确认夹具是否应启动渲染消费者，或该用例的预期是否已随持久渲染队列过期 |
| P0 / F19 撤回机制的真实任务验证 | 待用户授权后执行 | 本批只有离线测试，没有跑真实模型。需要在真实综述、精读、评审任务上看三件事：撤回比例是否合理（撤得太多说明写作或取证环节有问题，不应靠撤回掩盖）；撤回后相邻段落重新核验的耗时与 token；交付前修复执行次数增加后的总成本。部署与线上真测需用户确认 |
| P1 / F20 线上「最多返工次数」保存值为 2 | 待用户决定 | 代码默认值是 4，线上管理员保存的是 2，轻量任务再压到 1。本批让交付前修复不再占用这个次数，但写作阶段的修订轮数仍由它决定。建议在设置页调回 4；未改动线上配置 |
| P1 / F21 撤回的段落是否写进交付文件 | 待用户决定 | 目前撤回的段落只在任务页交付面板列出，交付文件正文里没有任何痕迹。可选：在交付文件末尾加一节「未纳入正文的内容」，列出原文开头与原因。未做，因为这会改变所有交付文件的版式 |
| P1 / F22 撤回解决不了的剩余「待核」 | 未排期 | 仍会留下待核标注的情况：章节里唯一的一段不被支持（撤回会清空章节）；表格行、表题、摘要译文；核验服务重试后仍失败的段落；未带引用角标的段落。其中未引用段落在交付前修复里走整篇重写，成本偏高，可改为定位到段落的局部修订；章节唯一段落可考虑连同章节标题一并撤回（需先确认模板章节契约）|
| P2 / F23 写作循环内的升级策略 | 部分完成（「有进展时延长修订轮数」随 F30 上线） | 新任务按 `progressive_revisions` 在问题数下降三分之一以上时继续修订，直到「最多返工次数」。仍未做的是「问题清单重复或局部修订无可采用结果时，循环内改用整篇重写」，这种情况仍由收尾撤回与交付前修复兜底 |
| P0 / F24 核验分流与提示词改动的真实任务验证 | 待用户提供访问密钥或授权部署 | 本批改了核验者、写作者、局部修订者、抽取者、规划者五个角色的提示词，离线测试只能证明程序分流正确。需要在真实综述、精读、评审任务上看：未通过段落数与「待核」是否下降；补问重选的成功率与多出的核验调用；抽取出的局限、对比类发现数量与检索成本变化；整篇重写后换回段落的次数。线上历史任务的原因统计已在同日完成（见「线上任务审计」一节），新代码在真实任务上的效果仍要部署或拿到访问密钥后才能验证 |
| P1 / F25 归纳句的核验口径 | 待用户决定（分析句开关已默认开启） | 质量策略「接受报告自己的分析」（`accept_analysis`）新任务默认开启：分析句不要求素材有同样原话，但只能写由素材事实直接推出的内容（12-01 起写作、修订、核验三方同一口径；旧任务冻结策略里没有这一项时按严格口径）。跨来源的归纳句（趋势、对比结论）仍与事实句同一口径，逐句核验。是否给归纳句单独放宽口径仍需用户决定：放宽后综合性更强，事实门风险也更高 |
| P1 / F26 先列论点再成文 | 待用户决定 | 让写作者先输出「论点—素材编号」清单，程序核对每个论点的专名、数值确实在所指素材里，再据清单成文。预计提高首稿通过率、减少修订轮数，代价是每份报告多一次模型调用并改动写作流程与进度恢复规则。未做 |
| P2 / F27 全文回查找到的原文不能直接引用 | 未排期 | 回查发现原文其实报告了被写成「缺失」的内容时（真实样本里有 FLOPs 与参数量），写作者只能删去缺失判断，不能把找到的内容写进正文，因为它不是已核验发现。把定位到的原文登记为发现需要走一遍抽取与核验流程 |
| P1 / F28 核验判支持但摘录仍对不上的段落去向 | 待真实数据后决定 | 这类段落不再撤回，修订后仍对不上时保留并标「待核」。回放的 14 个样本在现行代码下没有一个落到这一步；若真实任务里比例不低，再决定是继续修订、按句而不是按段处理，还是恢复撤回 |
| P0 / F29 部署并在真实任务上验证近四批改动 | 已部署（2026-11-22，快照 `caaa98026246`）；真实任务验证待访问密钥 | 用户同意后已按发布流程上线，见 [上线记录](RELEASE.md)：切换前后无进行中任务、数据库已导出、回滚镜像已保留，95 个旧任务的状态与报告哈希不变。还没有在新版本上跑过真实模型任务：需用访问密钥跑综述、精读、评审、幻灯片任务，看待复核比例、待核条数、修订轮数与耗时的变化；旧任务打开交付文件时会按新规则重新生成，可先人工抽看此前被公式、表格、版式拦下的任务 |
| P1 / F30 轻量档的修订轮数 | 已实现（11-29，随 `6aaa9ba` 上线） | 采用了代码做法：`QualityPolicy.progressive_revisions` 默认开启，轻量档保底 1 轮、其余档 2 轮，之后上一轮问题数下降三分之一以上才继续，直到「最多返工次数」，否则以 `diminishing_returns` 停下。旧任务仍按固定轮数。线上效果（耗时、用量、问题数下降）尚无真实任务数据 |
| P1 / F31 未引用内容超过核验容量 | 未排期 | 幻灯片备注等没有引用角标的事实性内容要对照全部证据核验，素材多时超过核验模型输入容量（线上一个幻灯片任务 14 个单元）。本批让这类段落不再拖停其余段落的修订，但它们自己仍没有核验结论。需要按证据分批核验或先为内容定位候选证据 |
| P2 / F32 部分子问题抽取失败时的降级 | 已实现（11-29，随 `6aaa9ba` 上线；12-01 补强） | 少数子问题失败时门为 `warn`，用其余子问题的素材标注后交付；全部失败、过半失败或其余子问题没有可进入报告的发现时仍是硬门。12-01 起只计 `report_eligible` 的发现，写作素材列出未覆盖的子问题并要求在局限里写明 |
| P2 / F33 幻灯片与导图的公式规整 | 已实现（11-29，随 `6aaa9ba` 上线） | `settle_deck_math`、`settle_mindmap_math` 规整幻灯片要点、页标题、图表数据与导图节点，失败时逐级退回原文。没有结构化 deck 时的兜底幻灯片路径仍不规整 |
| P2 / F34 表格陈述超出引句 | 未排期 | 表格的定性列逐字取已核验发现的陈述，线上有单元格因陈述本身比引句多出内容而未通过逐格核验（11-08 综述）。根源在抽取阶段的陈述与引句不完全对应，写作者改不了；需要在抽取核验环节收紧，或让表格在这种情况下改用引句 |

历史样本标记与输入文件名不一致已在质量矩阵追加说明，保留原始记录；未把原始 JSON 静默改写为新结果。

## 保留的能力与验证边界

- 最大输出 token 是单次模型调用的输出上限，不是整轮所有生成、核验和修订的总和。
  实际 HTTP 尝试、流事件、解析和渲染重试分别计量；未知提供方计量不补零。
- 上下文超限先按预算选择完整证据并保护带来源记忆和最新约束；必要指令及最小证据仍容不下时明确停止。
  用户主动继续受新请求预算约束，并继承已消耗的自动修订额度；不重发计费状态未知的调用。
- 本次 1 GiB 容量证据峰值为 821.5 MiB，验证真实渲染子进程串行执行和回收；不包含同时真实模型负载或 PPT 并发。
- LibreOffice 7.4 未显示 PPT DrawingML 数学扩展；WPS 实际导出样本公式可见，但多文档 COM 清理出现过 RPC 错误。
  这些证据不能证明所有 Office 软件版本或自动化流程兼容。
- 可编辑原生图表限表格、柱状图和折线图。来源图片只能移动/缩放，不从截图猜测数据重绘。
- 产品面向研究、综述、评审和精读报告，不承诺期刊投稿、匿名审稿或 camera-ready 出版工作流。

## 后续维护规则

1. 任务状态只更新本文件；发布只更新 [RELEASE.md](RELEASE.md)；人工结果只更新质量矩阵及对应任务记录。
2. “工程完成”“人工已验收”“已发布”分别记录。已完成项保持简明范围，真正待办必须写清触发条件和验收判据。
3. 使用和运维说明分别维护在 [工作台指南](RESEARCH_WORKBENCH.md) 和 [运维指南](OPERATIONS.md)，不复制阶段流水账。
4. 有授权的新开发或发布按其范围执行；本次文档整理不触发重新部署、付费评测或 worker 切换。
5. 行为修改运行相应回归；共享契约、发布候选和数据库变化分别补全量、真实浏览器及隔离 PostgreSQL 检查。
   纯文档维护只检查事实、链接与差异，不重复跑应用测试。
6. 旧日期计划和验收报告从当前目录移除；完整记录保留在
   [整理前的 Git 快照](https://github.com/Lxiny-zy/deep-research-agent/tree/88fbc72b5ff5de2b13a148747e2c6a793373b3eb/docs)。
   `docs/validation/` 和本地产物是证据，`docs/archive/interview/` 是参考资料，均不作为当前任务指令。
