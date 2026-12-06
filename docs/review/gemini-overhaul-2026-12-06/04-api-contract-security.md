# 04 · API 契约 / 鉴权与权限边界 / 数据迁移 / 前端 API 客户端与流式解析 审查报告

审查对象：相对 `HEAD`（`10242e4`）的未提交工作区改动（Gemini「全栈深度优化与 Atelier Monolith V2」及其前序 12-01～12-04 批次）。
审查日期：2026-12-06。审查方式：只读，未改动任何源码、测试、配置。

---

## 1. 范围与方法

**后端（路由/鉴权/DTO 层）**：`deep_research/api.py`、`catalog_api.py`、`catalog/dto.py`、`catalog/repository.py`（Key 池存取部分）、`catalog/model_pool.py`（仅看密钥外泄面）、`workbench/api.py`、`workbench/reader_api.py`、`workbench/qa_api.py`、`library/api.py`、`http/auth.py`、`http/sse.py`、`http/user_text.py`、`security.py`、`persistence/orm.py`、`alembic/versions/20261201_0046_model_profile_key_pool.py`、`render_service.py`、`report/charts.py`、`report/latex.py`、`report/xlsx.py`、`workbench/delivery/mindmap.py`（CSP 哈希）。

**前端**：`frontend/src/api/client.ts`、`api/transport.ts`、`api/schema.d.ts`、`types.ts`、`lib/crypto.ts`、`lib/safeHref.ts`、`lib/renderOperation.ts`、`lib/qaRequest.ts`、`lib/scientificMath.ts`、`components/MathText.tsx`、`components/QaAnswerBody.tsx`、`components/ReportView.tsx`（链接处理）、`hooks/useResearchStream.ts`、`hooks/useQaStreamSession.ts`、`hooks/useRenderOperation.ts`、`components/ModelProfileEditor.tsx`（Key 池提交语义）。

**执行的验证**（全部只读或仅写 `D:\Cursor-edit\Project_test\_review_tmp\api04\`）：

| 验证 | 结果 |
|---|---|
| `npm run api:check`（OpenAPI 类型同步检查） | 通过：`OpenAPI types are current` |
| `npx tsc --noEmit -p tsconfig.json` | 0 错误 |
| `npx vitest run src/api/client.test.ts src/lib/deepAuditFixes.test.tsx src/hooks/useResearchStream.test.ts src/hooks/useResearchStream.terminal.test.tsx` | 4 文件 53 passed |
| `pytest tests/test_model_key_pool.py tests/test_deep_audit_backend_fixes.py tests/test_migrate.py tests/test_upgrade_migrations.py -m "not pg"` | 26 passed |
| `pytest tests/test_pdf_reader_lookup.py tests/test_wave1b_reader_layout_and_translation.py tests/test_sse_disconnect.py tests/test_wave1a_orchestration_and_config.py` | 57 passed |
| `pytest tests/test_access_control.py tests/test_idempotency_compatibility.py tests/test_role_labels.py` | 44 passed |
| `pytest tests/test_catalog_api.py -m "not pg"` | **1 failed / 18 passed**（见 API-04） |
| `ruff check`（范围内后端文件） | All checks passed |
| 探针 `probe_crypto.mts`：纯 TS SHA-256 兜底 vs Node `crypto` | 空串、`abc`、中文、55/56/63/64/65/119/120 字节分块边界、1,000,003 字符长串、含 NUL/代理对、70,000 字节二进制、`subarray` 视图：**全部一致**；UUID 兜底 1000 个全唯一且符合 v4 格式 |
| 探针 `probe_migration.py`：SQLite 上 0045→0046→0045→0046 往返（含一条既有 `model_profile` 行） | 列按预期增删，既有行 `api_key`/`is_default` 不变 |
| 探针 `qa_stream.probe.ts`：`askQuestionStream` 边界 | EOF 无尾空行的 `complete` 被冲刷、损坏 JSON → `QaStreamInterruptedError`、用户中止 → `AbortError`、CRLF 帧、无 `complete` 结束 → 中断错误：全部符合预期；SSE `error` 事件 429 **不带** `retryAfterSeconds`（见 API-05） |
| 探针 `stream4xx.probe.ts`：`useResearchStream` 收到 401 后行为 | 60s + 触发凭据事件后再 60s，`streamRun` 仅调用 1 次，状态停在 `disconnected`（见 API-03） |
| 探针：`report.latex._url` 对含 `%`/`#` URL 的输出 | `10.1007%2Fs11263` → `10.1007%252Fs11263`；`a b#frag` → `a%20b%23frag`（见 API-02） |
| 前端 URL 与 OpenAPI 路径交叉核对脚本 `routes.mjs` | 74 个客户端 URL 模板全部可匹配 99 条后端路径（未匹配项均为查询串/前缀拼接的脚本误报） |

探针脚本均位于 `D:\Cursor-edit\Project_test\_review_tmp\api04\`，可直接复跑（vitest 探针用 `npx vitest run --config D:/Cursor-edit/Project_test/_review_tmp/api04/vitest.probe.config.mjs`，在 `frontend` 目录执行）。

---

## 2. 总体结论

本路未发现 P0 级问题：Key 池 API 只回传条数与尾 4 位（`api_key_count`/`api_key_hints`），校验错误不回显输入，新增的翻译/查词端点都沿用 run 属主校验或上传授权（`_own_upload` 按 principal 授权文件），只读 `reader` 角色被 `require_api_key` 正确拦截；`safeHref`、KaTeX `trust:false`、`crypto.ts` 兜底、`extractRenderError` 与 `askQuestionStream` 的中止、缓冲、EOF 冲刷经探针验证均正确；`schema.d.ts` 与后端 OpenAPI 一致；迁移 0046 与 ORM 对齐，在 SQLite 上往返安全，旧行为 NULL 时代码有 `or []` 兜底。
真实问题集中在四处：（1）0046 迁移、`model_pool.py`、`crypto.ts`、`safeHref.ts` 等关键文件**仍是未跟踪状态**，而线上库已在 0046，按「只按路径暂存」的提交习惯，漏加任何一个都会让后续从 git 构建的版本启动失败（P1）；（2）LaTeX 导出的 `\url` 转义把已有的百分号编码二次编码、把 `#` 片段改成路径，参考文献和证据链接失效（P2）；（3）`useResearchStream` 遇 401/403/404 直接永久停试，重新登录后实时流不会恢复，界面也没有重连入口（P2）；（4）`test_catalog_api` 有一项用例因角色名改动而失败，与 Gemini 自述「测试通过」不符（P2）。其余为 P3 级体验与一致性问题。

---

## 3. 问题清单总表

| ID | 级别 | 标题 | 文件 | 置信度 |
|---|---|---|---|---|
| API-01 | P1 | 0046 迁移与多个被引用的新文件未入库，线上库已是 0046，漏提交会导致启动失败 | `alembic/versions/20261201_0046_model_profile_key_pool.py`、`deep_research/catalog/model_pool.py`、`frontend/src/lib/crypto.ts` 等 | CONFIRMED |
| API-02 | P2 | LaTeX `\url` 转义二次编码 `%`、把 `#` 片段改成路径，导出链接失效 | `deep_research/report/latex.py` | CONFIRMED |
| API-03 | P2 | 实时研究流遇 4xx（含 401）永久停试，重新登录后不恢复，且无手动重连入口 | `frontend/src/hooks/useResearchStream.ts`、`frontend/src/pages/RunPage.tsx` | CONFIRMED |
| API-04 | P2 | `reader_translation` 角色名改为「论文对照翻译」后，`test_catalog_api` 用例失败 | `deep_research/api.py`、`tests/test_catalog_api.py` | CONFIRMED |
| API-05 | P3 | 问答 SSE `error` 事件与流式/下载分支的错误对象缺 `retryAfterSeconds`/`code`，与 `request()` 不一致 | `frontend/src/api/client.ts` | CONFIRMED |
| API-06 | P3 | 页译请求在缓存命中前就扣限流配额，并在事件循环上同步对最大 64 MiB 的 PDF 做 SHA-256 | `deep_research/workbench/reader_api.py`、`deep_research/workbench/reader_translation.py` | CONFIRMED |
| API-07 | P3 | 思维导图 CSP 只放行当前脚本哈希，2026-10-06 前生成的导图内联预览中缩放/节点详情失效 | `deep_research/workbench/api.py`、`deep_research/workbench/delivery/mindmap.py` | CONFIRMED |
| API-08 | P3 | 「人话」错误提示让非管理员去「角色与模型」页，但该页只有管理员能进 | `frontend/src/api/client.ts` | CONFIRMED |
| API-09 | P3 | 幂等键旧格式兼容只覆盖 `local`/`admin` 两个 principal id | `deep_research/api.py` | PLAUSIBLE |
| API-10 | P3 | 契约类型仍有手写副本（`ReaderTerm*`、`QaAnswerBody` 自带 `safeHref`），与「零手写、统一 safeHref」的自述不符 | `frontend/src/types.ts`、`frontend/src/components/QaAnswerBody.tsx` | CONFIRMED |

---

## 4. 详细条目

### API-01（P1）0046 迁移与多个被引用的新文件未入库，线上库已是 0046

- **位置**：`git status` 中的未跟踪文件（`??`）：
  - `alembic/versions/20261201_0046_model_profile_key_pool.py`
  - `deep_research/catalog/model_pool.py`（被已跟踪文件 `deep_research/agents/base.py`、`catalog/runtime.py`、`catalog_api.py`、`workbench/reader_translation.py` 导入）
  - `frontend/src/lib/crypto.ts`、`frontend/src/lib/safeHref.ts`、`frontend/src/lib/hsiTables.ts`、`frontend/src/lib/motion.ts`、`frontend/src/hooks/usePdfPageLocation.ts`、`frontend/src/components/{ConfirmDialog,ToastProvider,PdfRegionCrop,ReaderTranslationPane,UploadedPdfReader}.tsx`、`frontend/src/styles/views/{reader-bilingual,reader-focus,reading-map}.css`
  - 另有 10 个已删除但未执行 `git rm` 的文件（`ReaderTranslationPanel.tsx`、`usePdfTranslationLocation.ts`、`pageBackdrop.ts`、`tests/test_reader_translation.py` 等）。
- **现象与证据**：`docs/RELEASE.md:9,19,24-25` 记录线上数据库已升到 `0046`，镜像按源码快照构建（非 git）。`git grep` 显示 HEAD 中没有 0046 文件。用户记忆中的提交规范是「禁止 `git add .`/`-A`，只按路径暂存」，最容易漏的正是这些新增和删除文件。
- **对用户的影响**：若某次提交漏掉 0046 文件，之后从 git 构建的镜像启动时 Alembic 会因找不到数据库当前版本而报 `Can't locate revision identified by '0046'`，API 起不来（线上已在 0046，无法降回）。漏掉 `model_pool.py` 会让 `catalog_api` 导入失败；漏掉 `crypto.ts`/`safeHref.ts` 会让前端构建失败。这属于数据与部署完整性风险。
- **根因**：多批改动直接按快照上线，没有落 git；新增文件需要显式暂存。
- **修复方案**：
  1. 提交前执行 `git status --porcelain=v1 -uall`，把所有 `??` 源码文件和 ` D` 删除逐个列出，对照下面的「改动范围」显式 `git add <path>` / `git rm <path>`（遵守只按路径暂存的规范，不用 `-A`）。
  2. 暂存后执行 `git diff --cached --name-status`，确认包含 `A alembic/versions/20261201_0046_model_profile_key_pool.py` 和 `A deep_research/catalog/model_pool.py`。
  3. 用暂存内容做干净检出验证：`git stash --keep-index` 被项目禁用，所以改用 `git worktree add ../_verify HEAD` 加 `git diff --cached | git -C ../_verify apply`，在临时 worktree 里跑 `python -c "import deep_research.api"` 和 `alembic heads`（应输出 `0046 (head)`）。
  4. `docs/validation`、`apevon-*` 等按记忆规则不入库的目录保持不加。
- **改动范围**（仅 git 暂存操作，不改文件内容）：
  - 新增（入库）`alembic/versions/20261201_0046_model_profile_key_pool.py`
  - 新增（入库）`deep_research/catalog/model_pool.py`
  - 新增（入库）`frontend/src/lib/crypto.ts`、`frontend/src/lib/safeHref.ts`、`frontend/src/lib/hsiTables.ts`、`frontend/src/lib/motion.ts`
  - 新增（入库）`frontend/src/hooks/usePdfPageLocation.ts`
  - 新增（入库）`frontend/src/components/ConfirmDialog.tsx`、`ToastProvider.tsx`、`PdfRegionCrop.tsx`、`ReaderTranslationPane.tsx`、`UploadedPdfReader.tsx`
  - 新增（入库）`frontend/src/styles/views/reader-bilingual.css`、`reader-focus.css`、`reading-map.css`
  - 新增（入库）配套测试：`tests/test_model_key_pool.py`、`tests/test_deep_audit_backend_fixes.py`、`tests/test_pdf_reader_lookup.py`、`tests/test_wave*.py`、`frontend/src/lib/deepAuditFixes.test.tsx`、`frontend/src/components/*.test.tsx`（新增的 3 个）、`frontend/tests/browser/controlled-reader-focus.spec.ts`
  - 删除（`git rm`）上文 10 个 ` D` 文件
- **前置依赖**：无（但应在所有代码修复之后、提交时执行）。
- **完成判据**：
  - [ ] `git diff --cached --name-status` 含 `A alembic/versions/20261201_0046_model_profile_key_pool.py` 与 `A deep_research/catalog/model_pool.py`
  - [ ] 提交后 `git status --porcelain=v1 -uall | grep '^??'` 中不再有 `deep_research/`、`alembic/`、`frontend/src/` 下的源码文件
  - [ ] 干净 worktree 中 `alembic heads` 输出 `0046 (head)`，`python -c "import deep_research.api"` 无异常，`npm run build` 通过
- **工作量**：S
- **预期效果**：git 与线上数据库版本一致，任何从 git 构建的版本都能正常启动。
- **依赖与风险**：无代码风险；需要人工确认哪些未跟踪文件本应入库（`docs/FRONTEND_UPGRADE_PLAN.md` 是否入库由用户决定）。

---

### API-02（P2）LaTeX `\url` 转义二次编码 `%`、把 `#` 片段改成路径

- **位置**：`deep_research/report/latex.py:55-67`（`_url`），调用点 `latex.py:403`（参考文献 `\url{...}`）、`latex.py:428`（证据附录「来源」）。
- **现象与证据**：新实现把 `%`→`%25`、`#`→`%23`、空格→`%20`、`\`→`%5C`、`{`/`}`→`%7B`/`%7D`。探针：
  ```
  https://link.springer.com/content/pdf/10.1007%2Fs11263-020-01234-5.pdf
    -> https://link.springer.com/content/pdf/10.1007%252Fs11263-020-01234-5.pdf
  https://scholar.google.com/scholar?q=hyperspectral%20imaging&hl=en
    -> ...q=hyperspectral%2520imaging&hl=en
  https://ex.org/a b#frag -> https://ex.org/a%20b%23frag
  ```
  HEAD 版本不动 `%`，`#` 转成 `\#`。两处 `\url` 都在顶层（不在别的宏参数里），`url`/`hyperref` 在顶层按原文读取，`%` 和 `#` 不需要转义。
- **对用户的影响**：`.tex`、论文 PDF 和 bundle 中凡是已经带百分号编码的来源链接（Springer/DOI 解析、Google Scholar、带中文参数的链接很常见），以及带 `#` 锚点的链接（arXiv HTML 的 `#S2`、维基百科章节），显示文字和点击目标都变成另一个地址，点开 404 或落到错误页面。引用链接是交付件的核心内容。
- **根因**：用 URL 百分号编码处理 TeX 转义，没考虑输入本身已是合法 URL，`%XX` 和 `#` 有语义。
- **修复方案**（只对 TeX 真正危险的字符处理，`%` 和 `#` 用 TeX 转义而不是 URL 编码；hyperref 会把 `\%`、`\#` 还原成 `%`、`#` 写进链接）：
  ```python
  def _url(value: str) -> str:
      # 顶层 \url{...} 按原文读取；% 和 # 用 TeX 转义（hyperref 会还原成原字符），
      # 不能做 URL 百分号编码，否则 %2F 会变成 %252F、#frag 会变成路径。
      cleaned = value.replace("\r", "").replace("\n", "")
      replacements = {
          "\\": "%5C",   # URL 中的反斜杠语义等同 %5C，且会破坏 TeX
          "{": "%7B",
          "}": "%7D",
          " ": "%20",
          "%": r"\%",
          "#": r"\#",
      }
      return "".join(replacements.get(ch, ch) for ch in cleaned)
  ```
  1. 按上面替换 `_url`。
  2. 在 `tests/test_deep_audit_backend_fixes.py` 增加用例 `test_latex_url_preserves_percent_encoding_and_fragment`：断言 `_url("https://a/b%2Fc#S2")` 等于 `r"https://a/b\%2Fc\#S2"`，且 `"%25" not in` 结果；再断言 `render_latex` 输出的参考文献行包含 `\url{https://a/b\%2Fc\#S2}`。
  3. 本机有 TeX 引擎时，用 `tests/` 中已有的 LaTeX 编译用例（如有 `xelatex` 标记）跑一次，确认 `\%`/`\#` 在 `\url` 中可编译；没有引擎则在报告里注明未编译验证。
- **改动范围**：
  - 修改 `deep_research/report/latex.py`
  - 修改 `tests/test_deep_audit_backend_fixes.py`（新增 1 个用例；如该文件已有 `_url` 断言 `%25`，同步改正）
- **前置依赖**：无
- **完成判据**：
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_deep_audit_backend_fixes.py -k latex_url` 通过
  - [ ] `python -c "from deep_research.report.latex import _url; print(_url('https://x/a%2Fb#S2'))"` 输出 `https://x/a\%2Fb\#S2`
  - [ ] `python -m pytest -q -p no:cacheprovider tests/ -k "latex" -m "not pg"` 全部通过
- **工作量**：S
- **预期效果**：导出文件中的来源链接与原始 URL 一致，可正常跳转。
- **依赖与风险**：如果后续有人把 `\url` 放进 `\footnote{}`/`\section{}` 等宏参数，`\%`/`\#` 依然安全（这是 hyperref 推荐写法）。

---

### API-03（P2）实时研究流遇 4xx（含 401）永久停试，重新登录后不恢复，且无手动重连入口

- **位置**：`frontend/src/hooks/useResearchStream.ts:356-364`（4xx `break`），`:432`（effect 依赖只有 `[restartToken, runId]`）；`frontend/src/pages/RunPage.tsx:805-810`（断线横幅），`:569`（只有「恢复运行」会递增 `streamRestartToken`）。
- **现象与证据**：
  ```ts
  if (error instanceof ApiError) {
    if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
      break
    }
  ```
  跳出循环后状态被置为 `disconnected`，此后没有任何路径会重新调用 `streamRun`。探针 `stream4xx.probe.ts`：第一次 `streamRun` 抛 `ApiError(401)`，推进 60s、派发 `dr:credentials-cleared`、再推进 60s，`streamRun` 调用次数仍是 1，状态停在 `disconnected`。HEAD 版本对所有错误有 5 次有界重试（250ms→4s），用户在几秒内重新登录就能自动接上。
- **对用户的影响**：访问密钥过期或被轮换时，App 会弹出登录框（`signalUnauthorized`）。用户重新输入密钥后，详情轮询会恢复，但任务页的实时正文、思考流和进度条不再推送，页面一直显示「实时连接已断开，正在轮询获取进度…」，只能整页刷新。页面上也没有「重新连接」按钮。404/403 停试是合理的，但 401 属于可恢复错误。
- **根因**：把 401 与 403/404 一起当作不可恢复错误；hook 没有监听凭据变化；页面没有暴露重连入口。
- **修复方案**：
  1. `client.ts` 的 `setApiKey`（保存新密钥成功后）派发 `window.dispatchEvent(new Event('dr:credentials-changed'))`。在 `client.ts` 中搜索 `export function setApiKey`，在写入 `memoryApiKey`/storage 之后、`return` 之前加这一行（两个返回分支都要加）。
  2. `useResearchStream.ts` 中，401 不再 `break`，改为挂起等待凭据变化或卸载：
     ```ts
     if (error instanceof ApiError && error.status === 401) {
       await new Promise<void>((resolve) => {
         const done = () => {
           window.removeEventListener('dr:credentials-changed', done)
           controller.signal.removeEventListener('abort', done)
           resolve()
         }
         window.addEventListener('dr:credentials-changed', done, { once: true })
         controller.signal.addEventListener('abort', done, { once: true })
       })
       if (disposed || terminal) return
       retry = 0
       continue
     }
     if (error instanceof ApiError && error.status >= 400 && error.status < 500
         && error.status !== 408 && error.status !== 429) {
       break
     }
     ```
     等待期间状态保持 `disconnected`（上面 `retry >= DISCONNECTED_BANNER_THRESHOLD` 的逻辑不变；401 分支在 `continue` 前先 `setState(prev => prev.status === 'streaming' ? { ...prev, status: 'disconnected' } : prev)`）。
  3. `RunPage.tsx:805-810` 的横幅加一个按钮，`onClick={() => setStreamRestartToken((v) => v + 1)}`，文案「重新连接」，用全站按钮原语（如 `className="btn btn-ghost btn-sm"`），仅在 `stream.status === 'disconnected' && !dbFinished` 时显示。
  4. 测试：在 `frontend/src/hooks/useResearchStream.test.ts` 增加
     - `it('resumes the live stream after re-login following a 401')`：mock `streamRun` 第一次抛 `ApiError(401)`，第二次挂起；派发 `dr:credentials-changed` 后断言调用次数为 2。
     - `it('stops reconnecting on 404 without hammering the server')`：第一次抛 `ApiError(404)`，推进 60s，断言调用次数为 1、状态为 `disconnected`。
     - `RunPage.test.tsx` 增加：断线状态下点击「重新连接」后 `useResearchStreamMock` 收到的 `restartToken` 加 1。
- **改动范围**：
  - 修改 `frontend/src/hooks/useResearchStream.ts`
  - 修改 `frontend/src/api/client.ts`（仅 `setApiKey` 派发事件）
  - 修改 `frontend/src/pages/RunPage.tsx`（横幅加按钮）
  - 修改 `frontend/src/hooks/useResearchStream.test.ts`
  - 修改 `frontend/src/pages/RunPage.test.tsx`
- **前置依赖**：无（若 FE- 系列报告也改了 `RunPage.tsx` 横幅区域，需要串行合并）。
- **完成判据**：
  - [ ] `npx vitest run src/hooks/useResearchStream.test.ts src/pages/RunPage.test.tsx` 全部通过，且包含上面 3 个新用例
  - [ ] 复跑探针 `stream4xx.probe.ts`，把事件名改为 `dr:credentials-changed` 后断言 `calls.length === 2`
  - [ ] `npx tsc --noEmit` 0 错误，`npm run lint` 0 错误
  - [ ] 手工：运行中的任务页清空密钥并重新登录，实时正文 15s 内恢复推送
- **工作量**：M
- **预期效果**：密钥失效再登录后实时流自动恢复；其他 4xx 时用户能一键重连，不用刷新整页。
- **依赖与风险**：401 等待期间如果用户一直不登录，hook 会一直挂起，不会产生请求，没有额外负载。

---

### API-04（P2）`reader_translation` 角色名改为「论文对照翻译」后，`test_catalog_api` 用例失败

- **位置**：`deep_research/api.py:2282-2285`（`"reader_translation": ("论文对照翻译", ...)`）；`tests/test_catalog_api.py:252`（断言 `role["label"] == "划词语境解释"`），`:265`（夹具 `display_name`）。
- **现象与证据**：`python -m pytest -q -p no:cacheprovider tests/test_catalog_api.py -m "not pg"` → `FAILED tests/test_catalog_api.py::test_translation_role_is_available_as_a_separate_builtin`（label 不一致），1 failed / 18 passed。该测试文件本身也是未提交改动（` M`）。`IMPROVEMENT_PLAN.md` 的 12-04 验证记录只提到同文件另一条 DNS 相关用例，没有提这条失败。
- **对用户的影响**：功能本身正常（角色广场显示「论文对照翻译」），但非 PG 全量回归会红，后续接力 agent 可能误以为是自己引入的回归。
- **根因**：12-04 方案 B 恢复整页对照翻译后把角色改名，但没有同步 12-01 的测试。
- **修复方案**：新名称与方案 B 的职责（整页对照翻译 + 划词解释）一致，以代码为准更新测试：
  1. `tests/test_catalog_api.py:252` 改为 `assert role["label"] == "论文对照翻译"`。
  2. `:265` 夹具里的 `display_name` 可保持任意值（它只验证可创建卡片），为一致起见改为 `"论文对照翻译"`。
  3. 全仓搜索 `划词语境解释`，确认前端没有硬编码依赖（本次审查 `frontend/src` 无命中）。
- **改动范围**：
  - 修改 `tests/test_catalog_api.py`
- **前置依赖**：无
- **完成判据**：
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_catalog_api.py -m "not pg"` 中 `test_translation_role_is_available_as_a_separate_builtin` 通过（同文件的多 Key DNS 用例在 Fake-IP 环境下失败属已知环境问题，另行判断）
  - [ ] `grep -rn "划词语境解释" deep_research tests frontend/src` 无残留断言
- **工作量**：S
- **预期效果**：回归套件恢复全绿，测试与产品命名一致。
- **依赖与风险**：如果用户更想保留「划词语境解释」这个名字，就改 `api.py` 而不是改测试；需要向用户确认命名。

---

### API-05（P3）问答 SSE `error` 事件与流式/下载分支的错误对象缺 `retryAfterSeconds`/`code`

- **位置**：`frontend/src/api/client.ts:1473-1481`（`askQuestionStream` 的 `event === 'error'` 分支）；`:826-831`（`streamRun`）、`:721-727`（`downloadRunDocument`）、`:1404-1409`（`askQuestionStream` 非 2xx）里的 `payload = body`，没有像 `request()`（`:330-331`）那样把 `body.detail` 对象展开。后端 `deep_research/workbench/qa_api.py:744-752` 在 SSE 错误中下发 `{"status":429,"retry_after":N,"detail":{"code":"provider_busy","retry_after":N,...}}`。
- **现象与证据**：探针 `qa_stream.probe.ts` 的「SSE error event 429」用例：`err.status === 429`，`err.retryAfterSeconds === undefined`，`err.code` 也未设置。另外三个分支在没有 `Retry-After` 响应头时读不到 `detail.retry_after`。
- **对用户的影响**：问答在供应商限流时，UI 无法按秒数做倒计时或自动重试，只能显示文字（后端中文消息里已带秒数，所以影响较小）。各分支 `ApiError` 结构不一致，后续按 `code` 分支处理的代码容易漏判。
- **根因**：错误对象构造逻辑在 4 处重复，只有 `request()` 做了展开。
- **修复方案**：
  1. 在 `client.ts` 中抽出一个函数，放在 `parseRetryAfterSeconds` 之后：
     ```ts
     function apiErrorFrom(
       status: number, body: unknown, fallback: string,
       retryHeader: string | null, url?: string, requestIdHeader?: string | null,
     ): ApiError {
       const raw = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
       const payload = raw.detail && typeof raw.detail === 'object' && !Array.isArray(raw.detail)
         ? { ...raw, ...(raw.detail as Record<string, unknown>) } : raw
       const retryAfterSeconds = parseRetryAfterSeconds(retryHeader, payload)
       const error = new ApiError(status, formatHttpRecoveryMessage(
         status, formatErrorBody(body, fallback), retryAfterSeconds, url))
       error.code = typeof payload.code === 'string' ? payload.code : undefined
       error.requestId = requestIdHeader ?? (typeof payload.request_id === 'string' ? payload.request_id : undefined)
       error.retryable = typeof payload.retryable === 'boolean' ? payload.retryable
         : [408, 429, 502, 503, 504].includes(status)
       if (retryAfterSeconds !== undefined) error.retryAfterSeconds = retryAfterSeconds
       return error
     }
     ```
  2. `request()`、`downloadRunDocument`、`streamRun`、`askQuestionStream`（非 2xx）四处改为调用它（非 JSON 错误体时 `body` 传 `undefined`，`fallback` 用原来的 `statusText`）。
  3. SSE `error` 分支改为 `const failure = apiErrorFrom(payload.status ?? 502, payload, '问答失败', null); failure.qaTerminal = true; throw failure`。
  4. `client.test.ts` 增加：SSE 429 错误事件得到 `retryAfterSeconds === 37`、`code === 'provider_busy'`；`streamRun` 收到 `{"detail":{"code":"x","retry_after":5}}` 且无响应头时 `retryAfterSeconds === 5`。
- **改动范围**：
  - 修改 `frontend/src/api/client.ts`
  - 修改 `frontend/src/api/client.test.ts`
- **前置依赖**：API-08（同一函数 `formatHttpRecoveryMessage`，建议同一批次改）
- **完成判据**：
  - [ ] `npx vitest run src/api/client.test.ts` 通过，含 2 个新用例
  - [ ] 复跑 `qa_stream.probe.ts`，把断言改成 `retryAfterSeconds === 37` 后通过
  - [ ] `npx tsc --noEmit` 0 错误
- **工作量**：S
- **预期效果**：四条错误路径产出结构相同的 `ApiError`，限流秒数在任何分支都可读。
- **依赖与风险**：`formatErrorBody` 的结果不变，现有文案断言不受影响。

---

### API-06（P3）页译请求在缓存命中前就扣限流配额，并在事件循环上同步哈希大 PDF

- **位置**：`deep_research/workbench/reader_api.py:66-82`（`_translate_pdf_page` 先调用 `admit_reader_translate` 再进入翻译）；`deep_research/workbench/reader_translation.py:509`（`check_source(data, body.source_sha256)` 同步执行，内部对整份 PDF 做 `hashlib.sha256`，上限 `DOCUMENT_MAX_BYTES = 64 MiB`，见 `deep_research/upload_limits.py:3`）。
- **现象与证据**：HEAD 版本 `_translate_page` 用 `await run_blocking(check_source, ...)`，并且只在缓存未命中时才 `admit`。新版本缓存检查在 `translate_reader_page` 内部（`:514-518`），晚于 `admit`；`check_source` 也没有放进线程。
- **对用户的影响**：用户在已经翻译过的页面之间来回翻（或开启「自动跟页」），命中缓存的请求也扣 15 次/分钟的配额，翻得快时会收到 429，自动跟页被暂停。大 PDF 每次请求在事件循环上阻塞约 0.1–0.3 秒，期间同进程的 SSE 推送和其他请求都会卡顿。
- **根因**：重构时把缓存检查移进业务函数，限流和线程卸载顺序没跟着调整。
- **修复方案**：
  1. `reader_translation.py:509` 改为 `await run_blocking(check_source, data, body.source_sha256)`（`run_blocking` 已在该模块中导入并用于 `page_layout_blocks`）。
  2. 给 `translate_reader_page` 增加关键字参数 `admit: Callable[[], Awaitable[None]] | None = None`，在「缓存未命中且没有在途任务可复用」之后、真正调用模型之前执行 `if admit is not None: await admit()`。具体位置在 `:551-555` 的 in-flight 复用判断之后、`_translate_batch` 定义之前。全部为 verbatim、不需要调用模型的页（`:528-549`）不扣配额。
  3. `reader_api.py::_translate_pdf_page` 不再直接 `await admit(request)`，改为传入 `admit=(lambda: admit_fn(request)) if admit_fn else None`。
  4. 测试（`tests/test_wave1b_reader_layout_and_translation.py`）：把限流器替换为计数器，同一页请求两次，断言第二次 `cached is True` 且计数器只加 1。
- **改动范围**：
  - 修改 `deep_research/workbench/reader_translation.py`
  - 修改 `deep_research/workbench/reader_api.py`
  - 修改 `tests/test_wave1b_reader_layout_and_translation.py`
- **前置依赖**：无（若 BE- 报告也改 `reader_translation.py`，需串行合并）。
- **完成判据**：
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave1b_reader_layout_and_translation.py tests/test_pdf_reader_lookup.py` 全部通过，含新增的「缓存命中不扣配额」用例
  - [ ] `grep -n "check_source(" deep_research/workbench/reader_translation.py` 只出现在 `run_blocking(` 调用中
  - [ ] `python -m mypy deep_research/workbench/reader_translation.py deep_research/workbench/reader_api.py` 0 问题
- **工作量**：S
- **预期效果**：只有真正调用模型的翻译才计入限流；事件循环不再被大文件哈希阻塞。
- **依赖与风险**：限流变成「缓存命中后才判定」，配额语义更宽松，符合用户「软限流」偏好。

---

### API-07（P3）思维导图 CSP 只放行当前脚本哈希，旧导图内联预览交互失效

- **位置**：`deep_research/workbench/api.py:611-617`（`script-src {MINDMAP_SCRIPT_CSP_HASH}`，原为 `'unsafe-inline'`）；`deep_research/workbench/delivery/mindmap.py:365-367`。
- **现象与证据**：对 `mindmap.py` 历史版本的 `_SCRIPT` 计算 SHA-256（base64）：
  | 提交（日期） | 脚本哈希 |
  |---|---|
  | `3d84f0b`（2026-10-06）至今 | `R1IxmpeWqYn5gb/sa76dsdrVyB7BhY9u8I37DR13l5g=`（即当前值） |
  | `af78951`（2026-10-05） | `6QE8+GSh/KqqeRBUyaRsPrImY1N4FGXG+hbYAxS+GWs=` |
  | `6a56036`、`2065046`（10-03～10-04） | `CuT+g3gqBvetDZdgLYdz9nt9uwarbvgsLHqnt9vAMe0=` |
  | `dedc891`～`cc1415b`（09-28～10-02） | `efHAYzHek0qn1PtNydHcHveEQGmeGmQiEUgBGd/GKFo=` |
  `download_deliverable` 直接返回落盘时生成的 HTML（`file.data`），旧文件里的脚本与当前哈希不一致，会被 CSP 拦下。
- **对用户的影响**：2026-10-06 前生成的思维导图在浏览器内联预览时，「适应/放大/缩小」按钮和点击节点看详情都没反应（导图静态内容仍可见）。新生成的导图不受影响。安全收紧本身是正确的。
- **根因**：只放行当前脚本，没考虑历史交付件。
- **修复方案**：
  1. 在 `mindmap.py` 增加历史哈希白名单，并导出合并后的源串：
     ```python
     _LEGACY_MINDMAP_SCRIPT_HASHES = (
         "'sha256-6QE8+GSh/KqqeRBUyaRsPrImY1N4FGXG+hbYAxS+GWs='",
         "'sha256-CuT+g3gqBvetDZdgLYdz9nt9uwarbvgsLHqnt9vAMe0='",
         "'sha256-efHAYzHek0qn1PtNydHcHveEQGmeGmQiEUgBGd/GKFo='",
     )
     MINDMAP_SCRIPT_CSP_SOURCES = " ".join((MINDMAP_SCRIPT_CSP_HASH, *_LEGACY_MINDMAP_SCRIPT_HASHES))
     ```
     这些哈希是从 git 源码里的三引号字面量提取后计算的；写入前，用对应提交的模块实际渲染一份导图，从 `<script>…</script>` 中取出内容复算确认（若字面量里有转义序列，渲染结果可能不同）。
  2. `workbench/api.py:614` 改为 `csp += f"; script-src {MINDMAP_SCRIPT_CSP_SOURCES}"`，导入名同步修改，`__all__` 加上新名字。
  3. 测试：`tests/test_deep_audit_backend_fixes.py` 增加断言：导图下载响应的 CSP 同时包含当前哈希和 3 个历史哈希，且不包含 `'unsafe-inline'` 脚本源。
- **改动范围**：
  - 修改 `deep_research/workbench/delivery/mindmap.py`
  - 修改 `deep_research/workbench/api.py`
  - 修改 `tests/test_deep_audit_backend_fixes.py`
- **前置依赖**：无
- **完成判据**：
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_deep_audit_backend_fixes.py tests/test_workbench.py -m "not pg"` 通过
  - [ ] 用 `dedc891` 版本模块渲染的导图 HTML，其脚本哈希出现在新 CSP 中（写一个一次性脚本验证，不入库）
- **工作量**：S
- **预期效果**：历史导图恢复交互，同时仍然禁止任意内联脚本。
- **依赖与风险**：白名单只包含我们自己渲染器生成过的固定脚本，不扩大攻击面。

---

### API-08（P3）「人话」错误提示让非管理员去「角色与模型」页

- **位置**：`frontend/src/api/client.ts:182`（429：「…或在「角色与模型」中补充备用 API Key。」）、`:198`（502：「…或前往「角色与模型」检查渠道配置。」）。`frontend/src/App.tsx:66-67,513` 中 `/agents`、`/settings` 只对 `admin` 可见，非管理员访问会被重定向。
- **现象与证据**：`formatHttpRecoveryMessage` 不知道当前角色，所有用户看到的提示相同。
- **对用户的影响**：研究员和只读用户在 429/502 时被引导去一个打不开的页面，提示无法照做。
- **根因**：文案按管理员视角编写。
- **修复方案**：
  1. `client.ts` 中新增模块级 `let viewerRole: 'admin' | 'researcher' | 'reader' | null = null` 和 `export function setViewerRole(role) { viewerRole = role }`。
  2. `App.tsx:388` 调用 `setRole(...)` 时同时调用 `setViewerRole(...)`。
  3. `formatHttpRecoveryMessage` 中 429/502 的后半句按角色区分：管理员保持原文案；其他角色改为「请稍后重试；如持续出现，请联系管理员检查模型渠道。」
  4. `client.test.ts` 增加：`setViewerRole('researcher')` 后 429 提示不含「角色与模型」。
- **改动范围**：
  - 修改 `frontend/src/api/client.ts`
  - 修改 `frontend/src/App.tsx`（一行调用）
  - 修改 `frontend/src/api/client.test.ts`
- **前置依赖**：无（与 API-05 同改 `client.ts`，建议同批）
- **完成判据**：
  - [ ] `npx vitest run src/api/client.test.ts src/App.test.tsx` 通过
  - [ ] `npx tsc --noEmit`、`npm run lint` 0 错误
- **工作量**：S
- **预期效果**：每个角色看到的恢复建议都能照做。
- **依赖与风险**：无。

---

### API-09（P3）幂等键旧格式兼容只覆盖 `local`/`admin` 两个 principal id

- **位置**：`deep_research/api.py:1687-1724`。
- **现象与证据**：新格式统一存 `p:sha256(principal.id:key)`。HEAD 中管理员（`can_manage`）存原始 key，非管理员存 `sha256(id:key)`。兼容查找只在 `principal.id in {"local", "admin"}` 时追加原始 key（`:1706`）；而 `DR_API_KEYS`（`access.py:35`）可以配置任意 id 的 `admin` principal，这类管理员在升级前提交、升级后重试的同一请求查不到旧记录。
- **对用户的影响**：只发生在「升级前一刻提交、升级后客户端用同一 `Idempotency-Key` 重试」的窗口内，可能多建一个重复任务。概率很低。
- **根因**：兼容条件按 id 判断，而 HEAD 的语义是按角色判断。
- **修复方案**：`:1706` 改为 `if principal.can_manage: candidate_keys.append(raw_key)`，`elif` 分支不变。`tests/test_idempotency_compatibility.py` 增加：id 为 `ops` 的 admin principal 能命中旧格式原始 key 记录。
- **改动范围**：
  - 修改 `deep_research/api.py`
  - 修改 `tests/test_idempotency_compatibility.py`
- **前置依赖**：无
- **完成判据**：
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_idempotency_compatibility.py tests/test_access_control.py` 通过
- **工作量**：S
- **预期效果**：所有管理员的旧格式幂等记录都能命中。
- **依赖与风险**：`find_run_once` 带 `owner_id`，不会跨用户命中。

---

### API-10（P3）契约类型仍有手写副本，与「零手写、统一 safeHref」的自述不符

- **位置**：`frontend/src/types.ts:1090-1101`（`ReaderTermRequest`、`ReaderTermExplanation` 手写，而同段 `ReaderPageTranslate*` 用的是 `Wire<>`）；`frontend/src/components/QaAnswerBody.tsx:16-27`（自带一份 `safeHref`，不拦截内嵌凭据 `user:pass@`，返回 `trimmed` 而不是规范化后的 `href`）。
- **现象与证据**：当前手写字段与后端 `ReaderTermRequest`/`ReaderTermExplanation`（`reader_translation.py:76-108`）一致，所以 `api:check` 和 `tsc` 都通过；`QaAnswerBody` 的版本只允许 `http(s)`，没有 XSS 风险。
- **对用户的影响**：目前没有功能影响。后端字段以后变化时，这两个手写类型不会被 `api:check` 检出；问答正文中带凭据的链接会被渲染出来（与其他页面不一致）。
- **根因**：统一工作没有覆盖到这两处。
- **修复方案**：
  1. `types.ts` 改为 `export type ReaderTermRequest = Wire<'ReaderTermRequest'>`、`export type ReaderTermExplanation = Wire<'ReaderTermExplanation'>`（`schema.d.ts` 中已存在这两个 schema，`api:check` 已通过）。
  2. `QaAnswerBody.tsx` 删除本地 `safeHref`，改为 `import { safeHref } from '../lib/safeHref'`。
  3. 运行 `npx vitest run src/components/QaAnswerBody.test.tsx src/lib/deepAuditFixes.test.tsx`。
- **改动范围**：
  - 修改 `frontend/src/types.ts`
  - 修改 `frontend/src/components/QaAnswerBody.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] `grep -n "function safeHref" frontend/src -r` 只剩 `lib/safeHref.ts`
  - [ ] `npx tsc --noEmit` 0 错误；`npx vitest run src/components/QaAnswerBody.test.tsx` 通过
- **工作量**：S
- **预期效果**：契约类型单一来源，外链清洗规则全站一致。
- **依赖与风险**：无。

---

## 5. 端点契约核对表

| 端点 | 方法 | 后端 DTO / 行为 | 前端调用 / 类型 | 一致性 |
|---|---|---|---|---|
| `/api/config` | GET | `ConfigView` 新增 `brave_api_key_set/hint`；非管理员 hint 置空；先 `_sync_app_settings` | `useConfig`；`ConfigView = Wire<'ConfigView'>`；`SettingsPage.tsx:102` 读 `brave_api_key_set` | 一致（`SettingsPage` 里的类型断言多余但无害） |
| `/api/config` | PUT | `ConfigUpdate.brave_api_key`（`SECRET_FIELDS` 已含，加密持久化） | 前端未提供编辑入口（brave 走检索 Key 池） | 一致 |
| `/api/models` | GET/POST | `ModelProfileView` 加 `api_key_count`、`api_key_hints`（尾 4 位）；`ProfileCreate.api_keys ≤100`，去重去空白 | `ModelProfile`/`ModelProfileInput`（手写，字段一致）；`ModelProfileEditor` 发 `api_keys` | 一致；未回传明文 |
| `/api/models/{id}` | PUT | `api_keys` 存在即整池替换，`[]` 清空；只给 `api_key` 时池变成单 Key | 编辑器仅在「编辑 Key」或「清空」时发送 `api_keys` | 一致（追加 Key 需要重新输入全部 Key，属体验取舍） |
| `/api/models/test-config`、`/discover` | POST | 换 `base_url` 主机且未提供新 Key → 422；Key 池依次试 401/402/403/429 | `testModelConfig`/`discoverModels`；探针只发第一条新 Key | 一致 |
| `/api/models*`、`/api/agents*`、`/api/search-keys*`、`/api/search-profiles*`、`/api/search-resources/impact` | GET | 新增仅管理员可读（`http/auth.py:41-52`） | 调用方仅 `AgentSquarePage`/`SettingsPage`，两页只对 admin 开放（`App.tsx:66-67,513`） | 一致 |
| `/api/reader/lookup` | POST | `ReaderTermRequest`（extra=forbid，term≤120，context≤1600）→ `ReaderTermExplanation`；需研究权限 + 10 次/分 | `explainReaderTerm`，60s 超时；`PdfWordLookup` 对 reader 角色隐藏 | 一致（类型手写，见 API-10） |
| `/api/runs/{run_id}/reader/{document_id}/translation` | POST | `ReaderPageTranslateRequest{page,source_sha256,force}` → `ReaderPageTranslation`；run 属主校验 404，reader 403，sha 不符 409，残缺 502，限流 429 | `translateReaderPage`（`Wire<>`），105s；`ReaderTranslationPane` 用 `canTranslate = role !== 'reader'` | 一致（限流顺序见 API-06） |
| `/api/reader/uploads/{document_id}/translation` | POST | 同上，按上传者授权读取文件 | 同上（`runId=null`） | 一致 |
| `/api/runs/{run_id}/stream` | GET(SSE) | `id: <seq>`；`Last-Event-ID` → `after_seq = id+1`，上限 2^31-1，越界 400 | `streamRun` 解析 `id:` 行，重连时带 `Last-Event-ID`；16 MB 缓冲上限 | 一致；4xx 恢复见 API-03 |
| `/api/runs/{run_id}/events` | GET | `after_seq ≤ 2^31-1` | `getEvents` | 一致 |
| `/api/qa/conversations/{id}/messages/stream` | POST(SSE) | `delta/reasoning/usage/status/cache/reset/model_call/complete/error`；限流时 `error` 带 `status:429,retry_after` | `askQuestionStream`：中止竞态、EOF 冲刷、损坏 JSON 已验证 | 基本一致；`retry_after` 未取用（API-05） |
| `/api/qa/conversations/{id}/messages` | POST | 供应商限流 → 429 + `Retry-After` + `{code:provider_busy,retry_after}` | `request()` 展开 `detail`，`retryAfterSeconds` 可用 | 一致 |
| `/api/runs/{run_id}/render-operations/{op}` | GET | 回执 `error: {kind, message} \| null` | `RenderOperationReceipt.error` 类型已更新，`extractRenderError` 取 `message` | 一致 |
| `/api/runs/{run_id}/document.tex`、`/bundle` | GET | 新增 `LatexRenderError` → 502（中文 detail） | `downloadRunDocument`：502 且有中文 detail 时原样显示 | 一致 |
| `/api/runs/{run_id}/document*` | GET | `include_hsi_tables: bool \| None`（None 由领域档案决定） | 现在显式发送 `true/false`（原先 false 不发） | 一致（与验收面板的显式参数对齐，`content_version` 不再错位） |
| `/api/runs/{run_id}/workspace` | GET | 产物校验失败 → 409 | `useWorkspace` 按通用错误处理 | 一致 |
| `/api/runs/{run_id}/deliverables/...` 导图 | GET | CSP 改为哈希 + 预览 `sandbox allow-scripts` | 前端无需改动 | 一致（历史文件见 API-07） |
| `/api/research` | GET(SSE) | 查询参数校验失败 → 422 | 旧客户端兼容端点，前端未用 | — |
| `/api/runs` | POST | 幂等键统一为 `p:sha256(id:key)`，带旧格式回查 | `createRun` 发 `Idempotency-Key`（`client.ts:384-387` 仍直接用 `crypto.randomUUID`，但有 `'randomUUID' in crypto` 判断和回退，非安全上下文不会崩） | 一致（见 API-09） |

---

## 6. 迁移核对结论

- **链路**：`0046.down_revision = "0045"`，`0045` 是 `alembic/versions` 中上一个最新版本（`20261031_0045_result_positions.py`，`revision="0045"`），链路正确，只有一个 head。
- **与 ORM 对齐**：`orm.py:586` `additional_api_keys: Mapped[list[str] | None] = mapped_column(JSON, nullable=True, default=list)`；迁移 `sa.Column("additional_api_keys", sa.JSON(), nullable=True)`。类型和可空性一致；`default=list` 只在 Python 侧生效，迁移没有 server default，所以旧行为 NULL，读取处都有 `r.additional_api_keys or []` 兜底（`repository.py` 的 `_profile_view`/`_profile_full`/`encrypt_legacy_secrets`）。
- **升降级**：`upgrade`/`downgrade` 都先检查列是否存在，可重复执行。SQLite 往返探针通过（既有行数据不变）。PostgreSQL 上 `ADD COLUMN ... JSON NULL` 不重写表、不长时间锁表，对线上 97 条任务所在库无风险（模型档案表很小）。降级会丢弃额外 Key，属于正常的降级语义。
- **加密**：额外 Key 逐个用 Fernet 加密（`repository.py` 的 create/update），`encrypt_legacy_secrets` 现在用 `is_encrypted` 判断，修正了旧逻辑每次启动都重复加密（Fernet 非确定性导致 `encrypted != stored` 恒为真）的问题。未配置 `CATALOG_ENCRYPTION_KEY` 时与单 Key 一样明文存储，属于既有行为。
- **风险**：唯一的风险是该文件尚未入库而线上已是 0046，见 **API-01**。

---

## 7. Gemini 自述与实际不符清单

| 自述 | 实际 | 关联 |
|---|---|---|
| 验证记录列出的回归「通过」，`test_catalog_api.py` 只有 1 条 DNS 环境用例失败 | `test_translation_role_is_available_as_a_separate_builtin` 因角色名改动稳定失败，与环境无关 | API-04 |
| 「统一 `safeHref()` 至 Evidence/Report/Reader/RunTaskSummary/QaPage」 | `QaAnswerBody.tsx` 仍有自己的 `safeHref`，规则更宽（不拦截内嵌凭据） | API-10 |
| 「通过 `npm run api:generate` 同步 `schema.d.ts` 与 `types.ts`（`Wire<...>` 零手写重复定义）」 | `schema.d.ts` 确实同步；但 `ReaderTermRequest`/`ReaderTermExplanation` 仍是手写 | API-10 |
| 「修复 `useResearchStream` 4xx 停试」 | 停试已实现，但 401 也永久停试，且没有恢复入口，比 HEAD 的有界重试更难自愈 | API-03 |
| 「严格校验 `source_sha256`（409 冲突）」 | 校验存在且正确，但从 HEAD 的 `run_blocking` 退回到事件循环上同步执行 | API-06 |
| 「内联思维导图 CSP SHA-256 哈希与 `sandbox`」 | 已实现；未提到会影响历史导图 | API-07 |
| 「补齐 LaTeX/XLSX/SVG XML 合法字符与公式异常边界」 | XLSX/SVG/公式回退正确；LaTeX `\url` 的改动引入了链接二次编码 | API-02 |
| 「新增 `lib/crypto.ts` 纯 TS SHA-256 与 UUID 兜底」 | 经探针验证完全正确（此项相符） | — |
| 「`askQuestionStream` 加固中止竞态、16 MB 缓冲、EOF 冲刷与损坏 JSON」 | 经探针验证正确（此项相符）；SSE 错误的 `retry_after` 未取用 | API-05 |
| 「`MathText` 强制 `trust: false, maxExpand: 500`」 | 相符（`MathText.tsx:54-55`、`scientificMath.ts:160`） | — |
| 「屏蔽已存 `profile_id` 凭据发往不同 `base_url` 主机」 | 相符（`catalog_api.py:339-353`，按主机名比较） | — |

---

## 8. 建议修复顺序

| 批次 | 包含 ID | 涉及文件 | 可否与其他批次并行 |
|---|---|---|---|
| 1 | API-02、API-04、API-09 | `deep_research/report/latex.py`、`tests/test_deep_audit_backend_fixes.py`、`tests/test_catalog_api.py`、`deep_research/api.py`、`tests/test_idempotency_compatibility.py` | 可与批次 2、3 并行（文件不重叠；`api.py` 若其他报告也要改，需与其串行） |
| 2 | API-06、API-07 | `deep_research/workbench/reader_translation.py`、`deep_research/workbench/reader_api.py`、`tests/test_wave1b_reader_layout_and_translation.py`、`deep_research/workbench/delivery/mindmap.py`、`deep_research/workbench/api.py`、`tests/test_deep_audit_backend_fixes.py` | 可与批次 3 并行；与批次 1 共用 `tests/test_deep_audit_backend_fixes.py`，两批都只追加用例，合并时注意冲突，或把 API-07 的用例写进 `tests/test_workbench.py` 以完全解耦 |
| 3 | API-03、API-05、API-08、API-10 | `frontend/src/hooks/useResearchStream.ts`、`frontend/src/hooks/useResearchStream.test.ts`、`frontend/src/pages/RunPage.tsx`、`frontend/src/pages/RunPage.test.tsx`、`frontend/src/api/client.ts`、`frontend/src/api/client.test.ts`、`frontend/src/App.tsx`、`frontend/src/types.ts`、`frontend/src/components/QaAnswerBody.tsx` | 可与批次 1、2 并行；批次内 API-05 与 API-08 都改 `client.ts`，须由同一 agent 顺序完成；`RunPage.tsx`、`App.tsx` 若 FE- 报告也要改，需与其串行 |
| 4 | API-01 | 仅 git 暂存操作（见 API-01 改动范围） | 不可并行：必须在所有代码批次（包括其他报告的批次）完成后，在提交阶段最后执行 |

每批完成后的统一回归：后端 `python -m pytest -q -m "not pg"`（至少覆盖本报告列出的测试文件）、`python -m ruff check .`、`python -m mypy deep_research`；前端 `npm run api:check`、`npx tsc --noEmit`、`npm run lint`、`npx vitest run`。
