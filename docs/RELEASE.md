# 最新上线记录

## 2026-12-15 编排、调度和中断恢复

[线上入口](https://search.lxinyer.com/)运行应用提交 `b606b82543d55bdf6e85233c999aac50c3ce8042` 的编排更新。图调度按节点保存进度，嵌套工作流和多团队任务恢复时复用已提交的结果。仅替换 API，沿用前端产物，无数据库迁移。时间为北京时间。

- **首次发布偏差**。01:07 启动的 `337d1ae4501f` 从工作区打包。文件数量检查发现差异后，发布时仅核对了声明的提交和归档哈希，未拦截不符的内容。与目标比，归档中 70 项内容不同，另有 7 项额外文件和 116 项仅换行不同。实际运行的后端包含 17 项未提交改动及 5 个额外模块，涉及 HTTP、队列、问答等。前端构建产物未变。首轮备份通过 `gzip -t`。记录数量和活动检查仅反映采样时点，无法据此判断期间所有请求的影响。
- **纠正与复核**。从隔离导出目录执行打包，逐项匹配 1,163 个 Git 文件和上版 505 个前端产物。基于上版镜像 `990680591c65` 断网构建，首次在第 6 步报告缺层，原归档重试通过。先核对隔离容器，再于 01:39 启动纠正版。候选和在线容器的 894 项运行文件匹配清单，另有 256 个静态资源与上版镜像完全一致，没有其他文件差异。原版、误发版与临时基础标签已移除，不能直接用旧标签回切。
- **最终版本**。快照 `7d4e8b0a1d1638007a0275efd03baff733428a98b09440941b6c67f9c16f5026`，归档 SHA-256 `c4a7f57feee3d422d1b2c7b7023543e1683dda789d4dec0a896b86a6cc58dfd2`，镜像 `deep-research-agent:snapshot-7d4e8b0a1d16`，ID `sha256:ce51de2b53847dbcc0800c29f7352bd42a65647d77aeea99d8eb9eb4ec353027`。
- **生产检查**。纠正前后数据库版本 `0046`，研究、问答和渲染记录分别为 97、19、133，三类活动数均为 0。发布目录 `no-task-quota-orchestration-corrected-7d4e8b0a1d16` 中的 `database-before.sql.gz` 共 379,633,564 字节，SHA-256 `ca1e9beeb2f99a8c5e4c4be810431faa9f0c7ff3921119266424c4cb8d19020f`，`gzip -t` 通过。API 健康、重启 0 次。非 root、就绪、静态资源、合成 XLSX 和中文 PDF 通过。公网 `/readyz` 就绪，首页等 7 项静态内容均返回 200 且哈希匹配。
- **验证范围**。隔离源码冻结回归 556 通过，16 项 PG 未选。单跑的 17 个部署场景已含在 556 项内。本机独立 PostgreSQL 16 的完成与恢复仓储测试 28 通过。未运行全部后端、浏览器套件或真实付费模型。证据位于本地 `artifacts/releases/orchestration-20261215/` 的 `corrected2-verified.json`、`first-runtime-audit.json`、`preflight-013757.json`、`postflight-014047.json`、`public-corrected.json` 和测试日志中。

## 发布前检查与升级影响约束

- **零活动窗口发布规则**：凡改动研究员 / 写作者 `SYSTEM` 提示词文本或 `SUPPORT_POLICY_VERSION`，切换镜像前必须确认活动研究与活动问答数均为 0（`active_runs=0`、`active_qa=0`），避免正在运行或待恢复任务重跑已付费进度。
- **核验策略版本升级影响（`SUPPORT_POLICY_VERSION = 9` / `COMPATIBLE_SUPPORT_POLICIES = frozenset({8, 9})`）**：与 `deep_research/workbench/support.py` 定义一致，本次由 v8 升至 v9 对以下四类状态生效，切换前须先满足上述零活动研究/问答检查：
  1. **在途写作任务**：写作进度身份（`writing_progress.py` `for_writer` 的 `inputs`）包含 `SUPPORT_POLICY_VERSION`；发布时正在写作的在途任务恢复后将从首稿重新开始。
  2. **历史已完成核验记录与交付缓存**：交付指纹（`publish.py` `delivery_fingerprint`）随 `support_policy` 变化失效并在下次下载时重建交付包；但历史已完成任务的正文、表格、图、导图核验记录按兼容集合 `COMPATIBLE_SUPPORT_POLICIES = frozenset({8, 9})` 继续有效——在正文、证据与范围未变时不因规则放宽作废历史结论、不扣留 HTML/Word/PDF 正式格式，也不会重新核验已完成任务的正文（按旧版本匹配的记录仅附带非阻断建议级 `legacy_policy` 提示）。
  3. **中断问答恢复**：问答请求身份（`qa_api.py` `request_identity`）包含 `SUPPORT_POLICY_VERSION`；发布前中断的问答任务因身份变化无法从检查点续答。
  4. **增量单元结论过滤**：草稿生命周期内的增量单元核验结论按 `policy_version` 过滤，仅复用与当前策略版本（及核验器规则键）匹配的已保存结论。
- **写作进度身份版本门控**：新任务在 `create_initial_execution` 冻结 `_writing_identity_version = 2`，将 `base_url` 纳入写作草稿身份；升级前未携带该字段的历史任务按 v1 口径（忽略 `base_url`）复用已保存草稿与核验记录。
- **多实例配置同步**：所有经 `require_api_key` 鉴权的端点（含 `/api/qa/*`、`/api/reader/*`、`/api/runs*`、`/api/config`）在检测到共享 `ConfigStore` 版本推进时，统一刷新 `app.state.settings` 与 `inline_worker.settings`；未变化时跳过重复解密加载。

最新发布：**2026-12-07（全站无障碍浮层下拉器 `<Select>`、宣石/暖羊皮/黑曜克制界面与双轨排版纪律重构）**。入口：<https://search.lxinyer.com/>。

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
