# 01 · 后端编排 / 执行 / SSE / 配置 / 模型调度（Wave 1A + 模型 Key 池）审查报告

审查日期：2026-12-06　审查对象：相对 `HEAD`（`10242e4`）的未提交改动　审查方式：只读审查 + 离线探针

---

## 1. 范围与方法

### 1.1 阅读的改动（`git diff HEAD -- <file>`，新文件直接阅读）

- 编排与执行：`deep_research/agents/{aggregator,base,coordinator,plan_executor,planner,reflector,researcher,synthesizer}.py`、`orchestrator.py`、`execution.py`、`research_progress.py`、`scheduler.py`、`execution_policy.py`（只读，未改动，用于核对重试/恢复语义）、`workflow.py`（只读，核对步骤失败隔离）
- SSE：`http/sse.py`、`observability.py`（只读，`EventHub`）、`persistence/sql_repository.py::append_events`
- 配置：`runtime_config.py`、`config_service.py`、`worker.py`（同步相关部分）、`api.py::_sync_app_settings`
- 模型调度与 Key 池：新增 `catalog/model_pool.py`、`catalog/runtime.py`、`catalog/repository.py`、`catalog/dto.py`、`catalog/preflight.py`、`catalog_api.py`（模型档案/探针/拉取模型部分）、`llm.py`、`provider_limits.py`、`tools/key_health.py`、`generation_policy.py`（仅 schema→任务映射）
- 持久化：新增迁移 `alembic/versions/20261201_0046_model_profile_key_pool.py`、`persistence/orm.py`、`persistence/memory_repository.py`
- 关联：`workbench/completion.py::assess_uncontracted_completion`、`workbench/writing_progress.py`（指纹与单元核验增量落盘）、`workbench/extraction_progress.py::checkpointable`、`workbench/prose_review.py::diagnostic_record`、`workbench/reader_translation.py::_prepare_low_effort_llm`

`tools/model_search.py`、`agents/planner.py`/`reflector.py`/`researcher.py` 中纯提示词措辞改动只做了逻辑层面的核对（是否影响调度、恢复、指纹），提示词质量本身留给提示词路审查。

### 1.2 运行的测试

```
rtk bypass python -m pytest -q -p no:cacheprovider tests/test_wave1a_orchestration_and_config.py tests/test_model_key_pool.py tests/test_deep_audit_backend_fixes.py
→ 25 passed in 5.44s
```

新测试全部通过，但多数只验证了“改动意图的正路径”，没有覆盖下文发现的交互问题（见各条目“验证方法”）。

### 1.3 探针（均位于 `D:\Cursor-edit\Project_test\_review_tmp\`，HEAD 对照快照由 `git archive HEAD` 导出到 `_review_tmp/head/`，未改动仓库）

| 探针 | 目的 | 结果 |
|---|---|---|
| `probe_trimmed_fallback.py` / `probe_clean_baseline.py` | Synthesizer 只修剪掉一段越界引用后，最终复核如何处理 | 修剪后正文为真实写作，却被打上 `status=fail / scope=unreviewed_diagnostic_material / can_revise=False`，任务 `needs_review`、0 次模型复核；对照组（无问题段）`done`、复核通过 → BE-ORCH-01 |
| `probe_uncontracted_unsupported.py` | 通用（无任务契约）流程中复核判一个单元 unsupported | 工作区 `needs_review`；HEAD `done` → BE-ORCH-02 |
| `probe_pool_replay.py` | 生成中途丢失供应商租约（`ProviderBusyError`，上下文 `retry_safe=False`）时 Key 池是否重放 | 执行器侧 `automatic_retry_blocked=True`（不重放），但 Key 池仍把同一请求重发到 key-2 → BE-ORCH-03 |
| `probe_pool_balancing.py` | 两个 Key、每 Key 2 个并发名额时 6 个并发请求的分配 | 6 次全部落在 key-1，耗时 1.53s（3 波）；key-2 完全闲置 → BE-ORCH-04 |
| `probe_scheduler_transient.py` | 一个子问题持续抛瞬时传输异常 | 工作区：`research_dag` 整体上抛，恢复 3 次后 `no_progress` 判失败；HEAD：记为 `extraction_call_failed`，其余子问题照常返回 → BE-ORCH-05 |
| `probe_reliability_reg.py` | 主进程报告的 `test_reliability.py` 回归根因 | 正文检查与复核全部 `pass`，只因 `_research_incomplete` 落 `needs_review` → BE-ORCH-REG-01 |

另外在 HEAD 干净副本 `_review_tmp/head-wt` 复跑主进程报告的 3 个失败用例：HEAD 3 passed，工作区 3 failed（见 4.R）。

---

## 2. 总体结论

这一路改动的方向大体正确：SSE 首轮 `prime_sequence`、`hub_cursor` 与持久游标分离、Coordinator 不再重复叠加全局规则、`Retry-After` 夹紧与 HTTP-date、手动恢复重置 `claim_attempts`、`is_encrypted()` 避免重复加密、迁移 0046 的幂等与 SQLite/PG 兼容都没发现问题。最危险的问题有两组。**第一组是交付判定被收紧，与“放宽门限、标注后交付”的方针相反**：Synthesizer 新增的“保留有效段落”在终态核验中被误判成“已回退为证据摘录”，真实正文被直接定为不可修订的失败；无契约流程只要有一个单元不被支持就进入待复核，中间没有任何自动修订（BE-ORCH-01/02，都已复现）。**第二组是新增的多 Key 池在调度上没有实现它宣称的价值，还破坏了“不重放已计费生成”的铁律**：并发只压在第一个 Key 上，备用 Key 在饱和时完全闲置（BE-ORCH-04）；生成中途丢失租约时，同一请求会被重发到下一个 Key（BE-ORCH-03）。另外，“瞬时失败不固化”只覆盖了步骤被中断的情形，还顺带把“少数子问题失败、标注后交付”改成了“持续瞬时失败最终导致整个任务失败”（BE-ORCH-05/06）。全量回归中的 3 个失败用例也都出自本路：两项是“单步失败被隔离后仍应交付”的既有契约被 BE-ORCH-02 的同一根因打破（代码回归，需修代码），一项是 Reflector 摘要格式的有意变更（需改测试，待用户确认）。

---

## 3. 问题清单总表

| ID | 级别 | 标题 | 文件 | 置信度 |
|---|---|---|---|---|
| BE-ORCH-01 | P1 | 正文只修剪了问题段落，却被当作“证据摘录回退”，跳过复核并定为不可修订的失败 | orchestrator.py, agents/synthesizer.py | CONFIRMED |
| BE-ORCH-02 | P1 | 无契约流程只要复核有任一单元不支持就落 `needs_review`，没有任何自动修订（HEAD 为 `done`） | orchestrator.py, workbench/completion.py | CONFIRMED |
| BE-ORCH-03 | P1 | Key 池在生成中途失败（`retry_safe=False`）时仍切到下一个 Key 重放，可能重复计费 | catalog/model_pool.py | CONFIRMED |
| BE-ORCH-04 | P1 | Key 池只按顺序尝试、不分摊负载：第一个 Key 饱和时最长排队 `provider_queue_seconds`（默认 1800s），备用 Key 闲置；30s 窗口超时后还会误标“限流”并发出误导性的切换事件 | catalog/model_pool.py, provider_limits.py | CONFIRMED |
| BE-ORCH-05 | P2 | 调度器把子问题的瞬时异常改为整步让出：持续瞬时失败会让任务以 `no_progress` 失败；非托管运行会丢掉同步骤所有已完成子问题 | scheduler.py | CONFIRMED |
| BE-ORCH-06 | P2 | `checkpointable` 不区分瞬时与确定性失败；步骤内瞬时失败不会被重试，只在中断恢复时重跑（自述“防止固化”只做了一半） | workbench/extraction_progress.py, agents/researcher.py | CONFIRMED |
| BE-ORCH-07 | P2 | 写作进度指纹因 `LLM.base_url` 新属性悄然改变（叠加研究员提示词与 SUPPORT_POLICY 变更），升级后在途任务已付费的研究与写作进度全部失效 | llm.py, workbench/writing_progress.py | CONFIRMED |
| BE-ORCH-08 | P2 | 多实例配置同步只覆盖“创建任务”和 `GET /api/config`，问答、精读、查词等仍读旧的 `app.state.settings` | api.py | CONFIRMED |
| BE-ORCH-09 | P2 | 402（余额不足）在共享协调器中仍按“限流”记 30s 冷却，单 Key 档案的其他任务会长时间“等待供应商资源”，不明确失败 | provider_limits.py, tools/key_health.py | CONFIRMED |
| BE-ORCH-10 | P2 | “测试连接”只要池中任一 Key 可用即报成功，掩盖坏 Key；失效 Key 每 300s 被重新试一次；没有任何按 Key 的状态 API（自述的“单 Key 熔断/冷却控制”未实现） | catalog_api.py, catalog/model_pool.py | CONFIRMED |
| BE-ORCH-11 | P3 | 租约释放 `except Exception: pass` 静默吞错；改用 anyio 屏蔽后不再保护原生 asyncio 的重复取消 | provider_limits.py | PLAUSIBLE |
| BE-ORCH-12 | P3 | `ModelKeyPool.stream` 在异步生成器里跨 `yield` 设置/重置 ContextVar：泄漏 fail-fast 标志到消费方，并可能在跨上下文关闭时抛 `ValueError` | catalog/model_pool.py | PLAUSIBLE |
| BE-ORCH-13 | P3 | `PATCH /api/models/{id}` 只传 `api_key`（旧客户端语义）会清空全部备用 Key；全部 Key 冷却时抛出无状态的裸 `RuntimeError` | catalog/repository.py, catalog/model_pool.py | CONFIRMED |
| BE-ORCH-REG-01 | P1 | 回归：单步（反思/补洞）失败被隔离后，无契约任务落 `needs_review` 而不是 `done`（`test_reliability.py` 两项失败） | workbench/completion.py, orchestrator.py | CONFIRMED |
| BE-ORCH-REG-02 | P3 | 回归（行为有意变更）：Reflector 摘要分组标题新增“来自 N 篇来源”，旧测试按旧格式断言失败（`test_pipeline_design.py` 一项） | agents/reflector.py, tests/test_pipeline_design.py | CONFIRMED |

---

## 4. 详细条目

### BE-ORCH-01 · P1 · 正文只修剪了问题段落，却被当作“证据摘录回退”，跳过复核并定为不可修订的失败

**位置**
- `deep_research/agents/synthesizer.py:204-245`（新增 `preserve_valid=True` 与 `trimmed`）
- `deep_research/orchestrator.py:1341-1356`（`_report_validation["fallback"] = bool(issues)`，`issues` 合并了此前所有事件的 issues）
- `deep_research/orchestrator.py:1381-1398`（新增 `fallback_replaced` 分支）
- `deep_research/workbench/prose_review.py:760-774`（`diagnostic_record`：`status=fail`、`can_revise=False`、`body_replaced=True`）

**现象与证据**

Synthesizer 现在会先尝试“保留有效段落”：

```python
check = validate_body(..., preserve_valid=True, uncited_sections=("摘要", "概述"))
...
fell_back = bool(check.issues) and not check.partial
... data={"report_validation": {"issues": list(check.issues), "fallback": fell_back, "trimmed": check.partial, ...}}
```

修剪时 `fallback=False`，但 `issues` 非空。终态核验沿用 HEAD 的写法，把**所有历史事件**的 issues 合并后直接决定 `fallback`：

```python
prior_issues = [issue for event in self.tracer.events ... event.data["report_validation"].get("issues", [])]
issues = list(dict.fromkeys([*prior_issues, *check.issues]))
validation = {..., "issues": issues, "fallback": bool(issues), ...}   # 1353
```

新增分支随后把这个“有 issue 即 fallback”当成“正文已被证据摘录替换”：

```python
fallback_replaced = diagnostic_fallback or bool(bb.scratch.get("_report_validation", {}).get("fallback"))
...
elif fallback_replaced:
    audit = prose_reviewer.diagnostic_record(bb.report.markdown)   # status=fail, can_revise=False
```

探针 `probe_trimmed_fallback.py`（quick 流程，Synthesizer 输出两段有效正文和一段 `[99]` 越界引用）的输出：

```
EVENT SYNTHESIZER 正文部分段落未通过一致性检查，已移除问题段落并保留有效正文 fallback= False trimmed= True issues= ['invalid_citation']
EVENT ORCHESTRATOR 最终正文引用与数值检查完成 fallback= True ...
EVENT ORCHESTRATOR 任务正文未通过，已保留诊断摘录与原草稿 fallback= True ...
support_calls: 0
status: needs_review
prose_review: {'status': 'fail', 'scope': 'unreviewed_diagnostic_material', 'model_review_skipped': True, 'body_replaced': True, 'can_revise': False, ...}
```

对照组 `probe_clean_baseline.py`（同样两段有效正文、不含问题段）的结果是 `support_calls: 1`、`status: done`、`prose_review.status: pass`。两次的最终正文**完全相同**，结论却一个“完成”、一个“不可修订的失败”。

**对用户的影响**：quick、deep 等非模板流程（以及在终态核验前任何发出过带 issues 的 `report_validation` 事件的流程）中，只要模型写了一个越界角标，这一段被程序删除后，剩下的合格正文就被标成“证据摘录仅用于诊断”，任务停在待复核、标记不可修订，而且没有花一次复核调用确认剩余正文。用户看到的是“任务失败”，实际只是一段话有问题。待复核数量会明显上升。

**根因**：`_report_validation.fallback` 的语义从“正文被替换”退化成了“出现过 issue”（HEAD 已经如此，但 HEAD 只用它给 `body_replaced` 打标记，仍会跑模型复核）。新分支把这个错误语义升级成了“跳过复核 + 判失败”，同时 Synthesizer 新增的 `trimmed` 状态从未被终态逻辑读取。

**修复方案**
1. `agents/synthesizer.py::Synthesizer.step`：`run()` 返回前把本次的检查结论写进黑板，形成可持久化、跨 attempt 的单一事实来源。为不改 `run()` 的签名，在 `run()` 内把结果存到 `self.last_validation = {"fallback": fell_back, "trimmed": check.partial, "issues": list(check.issues)}`，`step()` 里写 `bb.scratch["_synthesis_validation"] = self.last_validation`。
2. `orchestrator.py:1341-1356`：把 `fallback` 的取值从 `bool(issues)` 改为“正文是否真的被替换”，`issues` 仍然合并保留用于审计：
   ```python
   synthesis = bb.scratch.get("_synthesis_validation") or {}
   replaced = diagnostic_fallback or bool(synthesis.get("fallback"))
   validation = {
       "scope": "citation_and_numbers",
       "issues": issues,
       "fallback": replaced,
       **({"trimmed": True} if synthesis.get("trimmed") and not replaced else {}),
       "semantic_verification": False,
   }
   ```
   `plan_executor.py:461-464` 的 `"fallback": bool(check.issues)` 同样只应在正文确被替换时为 True（检查 `finalize_report` 是否替换了正文；只是有 issue 时保留原值并标 `trimmed`）。
3. `orchestrator.py:1381-1398`：`fallback_replaced` 改为只看上面的 `replaced`。修剪（`trimmed`）情形走正常的 `prose_reviewer.review()`，并设置 `audit["partial"] = True`、`audit["body_replaced"] = False`，让修剪后的正文得到一次真实复核。
4. 修剪掉的段落本身是“检出问题”。按“先修订、后撤回”的偏好，`_synthesis_validation.issues` 应进入现有修订通道（契约流程交给 `_completion_repair_runner`；无契约流程见 BE-ORCH-02 的修订钩子），而不是只记一条 issue。

**预期效果**：修剪型输出进入模型复核，全部通过时 `status=done` 并附“已移除 N 段无效引用”的说明，部分不通过时按正常待核流程处理（可修订）。只有正文真的整体回退成证据摘录时，才使用 `diagnostic_record`（这正是 `test_p1_3` 的场景，行为不变）。

**验证方法**
- 新增 `tests/test_wave1a_orchestration_and_config.py::test_trimmed_synthesis_runs_prose_review_and_can_finish_done`：用 `probe_trimmed_fallback.py` 的 LLM 替身，断言 `support_calls == 1`、`status == "done"`、`prose_review.scope == "model_assessed_final_prose_support"`、`_report_validation.fallback is False`、`trimmed is True`。
- 保留并通过 `test_p1_3_uncontracted_fallback_skips_prose_review_and_settles_needs_review`。
- `python -m pytest -q -p no:cacheprovider tests/test_wave1a_orchestration_and_config.py tests/test_orchestrator*.py tests/test_synthesizer*.py`

**依赖与风险**：与 BE-ORCH-02 改同一组文件，必须同批处理。`_report_validation.fallback` 也被 `assess_uncontracted_completion`、`publish.py` 等读取，改语义后要用 `grep -rn '_report_validation' deep_research` 逐处确认它们本来就是想要“正文被替换”的含义。

- **改动范围**
  - 修改 `deep_research/agents/synthesizer.py`
  - 修改 `deep_research/orchestrator.py`
  - 修改 `deep_research/agents/plan_executor.py`
  - 修改 `tests/test_wave1a_orchestration_and_config.py`
- **前置依赖**：无
- **完成判据**
  - [ ] `test_trimmed_synthesis_runs_prose_review_and_can_finish_done` 新增并通过
  - [ ] `test_p1_3_uncontracted_fallback_skips_prose_review_and_settles_needs_review` 仍通过
  - [ ] 重跑 `_review_tmp/probe_trimmed_fallback.py` 输出 `support_calls: 1` 且 `status: done`
  - [ ] `python -m ruff check deep_research tests` 与 `python -m mypy deep_research` 0 错误
- **工作量**：M

---

### BE-ORCH-02 · P1 · 无契约流程只要复核有任一单元不支持就落 `needs_review`，没有任何自动修订

**位置**
- `deep_research/orchestrator.py:620-633`（现在对所有任务都调用 `prepare_completion`，修订 runner 只在 `has_promised_formats` 时启用）
- `deep_research/workbench/completion.py:251-296`（新增 `assess_uncontracted_completion`）

**现象与证据**

```python
# orchestrator.py
if detail is not None:
    has_promised_formats = promised_formats(detail) is not None
    ...
    completion = await prepare_completion(detail, self.settings, repo=self.repo)
    if completion is not None and has_promised_formats and self._completion_repair_runner is not None:
        ...   # 无契约流程永远进不来
```

```python
# completion.py
fallback = isinstance(validation, dict) and bool(validation.get("fallback"))
prose_failed = isinstance(prose_review, dict) and prose_review.get("status") == "fail"
...
if not (fallback or prose_failed or has_incomplete):
    return None
return {"status": "needs_review", "scope": "uncontracted_prose_verification", ...}
```

`prose_review.status` 只要有任一单元存在问题就是 `"fail"`（`prose_review.py:746/803`）。探针 `probe_uncontracted_unsupported.py`（quick 流程，复核把最后一个单元判为 unsupported）：

```
== WORKTREE ==  status: needs_review   completion: {'status': 'needs_review', 'scope': 'uncontracted_prose_verification', ...}
== HEAD ==      status: done           completion: None
```

**对用户的影响**：普通深度研究、快速研究和自定义编排的任务过去以“完成”交付（有问题的句子在复核记录里），现在只要一个句子不被支持就整单停在待复核。期间没有修订，也没有“附 N 项待核”式的标注交付。这与用户“核验与交付门限过严，往放宽、标注后交付方向设计”的偏好直接冲突，待复核率会显著上升。

**根因**：为修正“回退成证据摘录仍报 done”（这一点合理，对应 `test_p1_3`），把判定条件写得过宽：`fallback` 继承了 BE-ORCH-01 中“有 issue 即 fallback”的错误语义，`prose_failed` 又把“任一单元问题”等同于“整篇不可交付”。同时无契约流程缺少修订钩子。

**修复方案**
1. `completion.py::assess_uncontracted_completion` 分级处理：
   - `fallback`（经 BE-ORCH-01 修正后表示正文**真的**被替换）或 `prose_review.get("model_review_skipped")` 且 `body_replaced` → `needs_review`（保持 `test_p1_3`）。
   - 复核失败但**未触及五类硬门**（越界引用、无依据数值、来源版本冲突、文件损坏、权限边界）→ 返回 `status: "done"`，把不被支持的句子放入 `flagged`/`advisories`，与契约流程“附 N 项待核”的口径一致。硬门判定复用复核记录里现有的问题码（例如 `invalid_citation`、数值不一致类 issue），不要新造规则。
   - 只有命中硬门的问题才 `needs_review`。
2. `orchestrator.py:620-633`：无契约流程在 `completion` 为 `needs_review` 时，也走一次有界修订。做法是把 `_completion_repair_runner` 的启用条件从 `has_promised_formats` 改为 `completion is not None and completion["status"] == "needs_review"`，并确认 runner 在无 `promised_formats` 时只修订正文、不渲染文件（查看 runner 的实现位置，若它依赖 bundle，给它加 `formats=None` 分支）。修订后重新调用 `prepare_completion` 得到最终状态。
3. `_research_incomplete` 本身不应单独把任务压成待复核：它表示“某些子问题未完成”，应作为 `advisories` 标注后交付，除非全部子问题都失败。

**预期效果**：复现探针中的任务变为 `done`，并附 1 项待核；只有正文被整体回退或命中硬门时才待复核；这类任务的待复核率回到 HEAD 附近。

**验证方法**
- 新增 `tests/test_wave1a_orchestration_and_config.py::test_uncontracted_soft_unsupported_unit_settles_done_with_flag`（探针逻辑）：断言 `status == "done"`、`_completion` 为 None 或 `flagged` 长度为 1。
- 新增 `test_uncontracted_hard_gate_issue_settles_needs_review`：复核记录含越界引用类问题时为 `needs_review`。
- `test_p1_3` 保持通过。
- `python -m pytest -q -p no:cacheprovider tests/test_wave1a_orchestration_and_config.py tests/test_completion*.py`

**依赖与风险**：依赖 BE-ORCH-01 先修正 `fallback` 语义。打开无契约修订会增加模型调用，属于用户偏好的“自动修订优先”。修订轮数沿用现有 `revision_floor`/`max_revisions`，不要按请求次数设上限（项目铁律）。

- **改动范围**
  - 修改 `deep_research/workbench/completion.py`
  - 修改 `deep_research/orchestrator.py`
  - 修改 `tests/test_wave1a_orchestration_and_config.py`
- **前置依赖**：BE-ORCH-01
- **完成判据**
  - [ ] `test_uncontracted_soft_unsupported_unit_settles_done_with_flag` 新增并通过
  - [ ] `test_uncontracted_hard_gate_issue_settles_needs_review` 新增并通过
  - [ ] `test_p1_3_uncontracted_fallback_skips_prose_review_and_settles_needs_review` 仍通过
  - [ ] 重跑 `_review_tmp/probe_uncontracted_unsupported.py`，工作区输出 `status: done`
- **工作量**：M

---

### BE-ORCH-03 · P1 · Key 池在生成中途失败（`retry_safe=False`）时仍切到下一个 Key 重放

**位置**
- `deep_research/catalog/model_pool.py:115-143`（`_call`）、`145-185`（`_mark_unavailable`）、`213-246`（`stream`）
- `deep_research/provider_limits.py:330-338`（`slot()`：心跳丢失租约 → `ProviderBusyError(...) from None`）
- `deep_research/llm.py:933-938`（输出已开始时被取消，标记 `retry_safe=False`）

**现象与证据**

`slot()` 在生成过程中心跳续租失败时会取消请求，并把 `CancelledError` 转成 `ProviderBusyError`：

```python
except asyncio.CancelledError:
    if lost:
        if owner is not None and owner.uncancel() == 0:
            raise ProviderBusyError(self.lease_seconds) from None
```

`LLM._stream_once` 对“输出已开始”的取消打上了不可重放标记（`exc.__dict__["retry_safe"] = False`），所以执行器的 `automatic_retry_blocked()` 会通过 `__context__` 识别出来并拒绝自动重试。`ModelKeyPool._call` 却没有这项检查，对任何 `ProviderBusyError` 都直接切 Key：

```python
except Exception as exc:
    marked = self._mark_unavailable(index, client, exc)   # ProviderBusyError → ("limited", delay)
    if marked is None:
        raise
    ...  # 继续下一个 key，原请求重发
```

探针 `probe_pool_replay.py`：

```
executor would block automatic retry: True
requests submitted: ['key-1', 'key-2'] -> result: second generation
```

同一请求在 key-1 已经提交并开始计费，又在 key-2 生成了一次。`complete_no_replay` 本应“只提交一次”，这里也被重放了。

**对用户的影响**：数据库抖动或事件循环卡顿导致租约续期失败时（SQLite 写锁竞争下并不罕见），长输出的写作或核验调用会被完整重新生成，造成重复计费。由于静默切换，事件流只显示“切换同档案的下一个 Key”，用户无从察觉。这违反了计划自述的“已有生成输出时不跨 Key 重放”和类注释“never replay partial model output”。

**根因**：Key 池用“异常类型 + 状态码”判断能否切换，没有复用项目已有的不可重放判定 `automatic_retry_blocked`。

**修复方案**
1. `model_pool.py::_mark_unavailable` 开头增加：
   ```python
   from ..execution_policy import automatic_retry_blocked
   if automatic_retry_blocked(exc):
       return None          # 让 _call/stream 原样上抛，交给执行器的不可重放路径
   ```
2. 对 `ProviderBusyError` 再加一道保护：只有在**未取得供应商名额**时才允许切换。做法是在 `provider_limits.ProviderBusyError` 上增加属性 `admitted: bool = False`；`slot()` 中“丢失租约”分支构造 `ProviderBusyError(self.lease_seconds)` 后设 `err.admitted = True` 再抛出；`_mark_unavailable` 遇到 `getattr(exc, "admitted", False)` 时返回 None。
3. `stream()` 中 `emitted` 判定之外同样执行第 1、2 步（复用 `_mark_unavailable` 即可）。

**预期效果**：租约丢失、输出中断等“已提交”失败不再跨 Key 重放，而是以原异常上抛，由执行器按现有 `retry_safe=False` 语义处理（子问题记为处理未完成，不重放）。限流、鉴权等“提交前”失败仍正常切换。

**验证方法**
- 新增 `tests/test_model_key_pool.py::test_admitted_provider_busy_is_not_replayed_on_backup_key`（探针逻辑）：断言抛出 `ProviderBusyError`、`sent == ["key-1"]`。
- 新增 `test_retry_safe_false_context_is_not_failed_over`：使用带 `retry_safe=False` 上下文的异常。
- `python -m pytest -q -p no:cacheprovider tests/test_model_key_pool.py tests/test_deep_audit_backend_fixes.py tests/test_provider_limits*.py`

**依赖与风险**：与 BE-ORCH-04、09、11、12 改同一组文件，建议同批。增加的 `admitted` 属性对其他捕获 `ProviderBusyError` 的地方无影响（只新增属性）。

- **改动范围**
  - 修改 `deep_research/catalog/model_pool.py`
  - 修改 `deep_research/provider_limits.py`
  - 修改 `tests/test_model_key_pool.py`
- **前置依赖**：无
- **完成判据**
  - [ ] `test_admitted_provider_busy_is_not_replayed_on_backup_key` 新增并通过
  - [ ] `test_retry_safe_false_context_is_not_failed_over` 新增并通过
  - [ ] 重跑 `_review_tmp/probe_pool_replay.py`，输出抛出异常且只提交到 key-1
  - [ ] 既有 `tests/test_model_key_pool.py` 3 项、`tests/test_deep_audit_backend_fixes.py` 中 Key 池相关项仍通过
- **工作量**：S

---

### BE-ORCH-04 · P1 · Key 池只按顺序尝试、不分摊负载，备用 Key 在饱和时闲置

**位置**
- `deep_research/catalog/model_pool.py:115-143`（`for index in range(len(self._keys))`，总是从 0 开始）
- `deep_research/provider_limits.py:127-175`（`acquire`：fail-fast 只对“冷却中”和 `_check_state` 生效，名额满时仍排队到截止时间）
- `deep_research/provider_limits.py:364-376` + `deep_research/config.py:90-96`（`wait_seconds = max(provider_queue_seconds=1800, request_timeout)`）

**现象与证据**

```python
for index in range(len(self._keys)):       # 永远先试 key-1
    ...
    fail_fast = self._has_other_ready_key(index)
```

`acquire()` 中 `current_fail_fast_on_limit` 只影响两条分支：`cooling > 0`，以及 `_try_acquire` 抛出 `ProviderBusyError`（冷却或 RPM 窗口满）。并发名额满时 `_try_acquire` 返回 `(None, earliest)`，循环会一直等待到 `deadline`，即默认 1800 秒，然后抛出 `ProviderBusyError(1)`。这时 Key 池把 key-1 标为 `limited`，并发出“模型凭据暂不可用，切换同档案的下一个 Key”。

不经协调器的路径（`provider_request` 使用 `shared_health(...).slots = Semaphore(2)`）同样只在 key-1 上排队。探针 `probe_pool_balancing.py`：

```
served by: ['key-1', 'key-1', 'key-1', 'key-1', 'key-1', 'key-1']
6 concurrent calls, 2 slots per key, 0.5s each -> elapsed 1.53s
```

如果分摊到 2 个 Key，耗时约 1.0s（2 波）；实际是 3 波，key-2 一次都没用上。

**对用户的影响**：用户给同一档案配置多个 Key，通常就是为了提升并发和吞吐（并行子问题、并发核验批次）。现在吞吐与单 Key 完全相同。并发研究员较多时，后排请求在 key-1 上最长等待 30 分钟，任务显得“卡住”，而备用 Key 空闲。等待超时后又误报“凭据暂不可用、切换”，用户会误以为 key-1 出了问题。模型调度决定体验，这是本路影响最大的调度缺陷。

**根因**：Key 池只实现了“故障转移”（failover），没有实现“负载分摊”（load spreading）。底层协调器的 fail-fast 也只针对冷却，不针对饱和。

**修复方案**
1. `model_pool.py`：选 Key 时按负载排序，不再固定从 0 开始：
   ```python
   def _order(self) -> list[int]:
       ready = [i for i in range(len(self._keys)) if self._health(i).ready]
       # KeyHealth.active 是进程内共享计数（tools/key_health.py:73），跨运行有效
       start = self._rotation = (getattr(self, "_rotation", -1) + 1) % max(1, len(self._keys))
       return sorted(ready, key=lambda i: (self._health(i).active, (i - start) % len(self._keys)))
   ```
   `_call`/`stream` 按 `_order()` 迭代，调用前后对所选 Key 的 `KeyHealth.active` 加一、减一（`try/finally`）。注意 `for_role()` 是浅拷贝，`_rotation` 要放在共享的可变容器里（例如 `self._shared_rotation = [0]`），保证同一档案的各角色副本共用同一个轮转计数。
2. `provider_limits.py::ProviderCoordinator.acquire`：fail-fast 模式下，名额饱和也要快速让出，但不能被当作限流：
   - 新增 `class ProviderSaturated(ProviderBusyError)`。
   - `current_fail_fast_on_limit.get()` 为 True 且 `_try_acquire` 返回 `lease is None` 时，若已等待超过一个短窗口（建议 `min(2.0, remaining)` 秒），抛出 `ProviderSaturated(1)`。
3. `model_pool.py::_mark_unavailable`：遇到 `ProviderSaturated` 时**不写** `health.retry_at`/`status`，也不发 `model_key_failover` 事件，只返回 `("saturated", 0)`，让循环继续尝试下一个 Key。所有 Key 都饱和时，最后一个 Key 的调用 `fail_fast=False`，回到原有的软等待（不能直接失败；限流只做软限流）。
4. `stream()` 同步实现第 1、3 步。

**预期效果**：N 个 Key 时并发上限约为 N×`provider_max_concurrency`，探针 `served by` 交替出现 key-1/key-2，耗时约 1.0s。饱和不再污染 Key 健康状态，也不再发误导性的切换事件。全部饱和时退回软排队，行为与单 Key 一致。

**验证方法**
- 新增 `tests/test_model_key_pool.py::test_concurrent_calls_spread_across_ready_keys`（探针逻辑）：断言两个 Key 都被使用，且 `elapsed < 1.3s`。
- 新增 `test_saturation_does_not_mark_key_limited_or_emit_failover`：用协调器（SQLite `create_all`）将 `concurrency` 设为 1，key-1 占满，断言第二个请求落到 key-2、key-1 的 `KeyHealth.status == "ready"`、tracer 中没有 `model_key_failover` 事件。
- `python -m pytest -q -p no:cacheprovider tests/test_model_key_pool.py tests/test_provider_limits*.py tests/test_deep_audit_backend_fixes.py`

**依赖与风险**：与 BE-ORCH-03、09、11、12 同批（同文件）。轮转会改变“首选 Key”，`extraction_progress._model_binding` 用 client0 的凭据做指纹，不受影响；但要确认 `writing_progress` 等其他指纹没有引入“实际使用的 Key”（当前没有）。

- **改动范围**
  - 修改 `deep_research/catalog/model_pool.py`
  - 修改 `deep_research/provider_limits.py`
  - 修改 `tests/test_model_key_pool.py`
- **前置依赖**：BE-ORCH-03（同文件，建议同一人同批完成）
- **完成判据**
  - [ ] `test_concurrent_calls_spread_across_ready_keys` 新增并通过
  - [ ] `test_saturation_does_not_mark_key_limited_or_emit_failover` 新增并通过
  - [ ] 重跑 `_review_tmp/probe_pool_balancing.py`，输出中 key-1、key-2 均出现
  - [ ] `tests/test_model_key_pool.py::test_all_rate_limited_keys_report_shared_backpressure` 仍通过
- **工作量**：M

---

### BE-ORCH-05 · P2 · 子问题瞬时异常改为整步让出，持续失败最终导致任务失败

**位置**
- `deep_research/scheduler.py:105-128`（新增 `or transient_failure(exc)` 进入 `deferred`）、`163-164`（`raise deferred`）
- `deep_research/execution_policy.py:286-298`（`recovery_checkpoint` 的无进展判定）、`config.py:211-214`（`max_no_progress_attempts=2`）
- `deep_research/workflow.py:1019-1037`（非托管模式下步骤失败被“隔离”，`bb` 不更新）

**现象与证据**

```python
if (
    isinstance(exc, (TaskYield, TokenBudgetExceeded))
    or resource_busy(exc) is not None
    or transient_failure(exc)            # 新增
):
    if deferred is None:
        deferred = exc
    continue
...
if deferred is not None:
    raise deferred
```

探针 `probe_scheduler_transient.py`（一个子问题持续抛 `httpx.ReadTimeout`）：

```
== WORKTREE ==
research_dag RAISED ReadTimeout
  recovery attempt 1: scheduled
  recovery attempt 2: scheduled
  recovery attempt 3: no_progress
== HEAD ==
research_dag returned 3 results; issues: [['extraction_call_failed:ReadTimeout'], [], []]
```

托管运行（有 `lease_owner`）中，`defer_failure` 读取的是上一个步骤边界的 checkpoint，步骤内已提交的子问题指纹不在其中，所以进展指纹不变，约 3 次后以 `no_progress` 判定任务失败。非托管运行（CLI、评估，`managed_recovery=False`）中，`workflow.py:1025` 不会上抛，而是把整个 researcher 步骤“隔离为失败”。由于 `bb = await ...` 没有完成赋值，同一步骤里其他子问题已取得的结果全部从黑板上丢失，后续综合环节没有素材。

**对用户的影响**：某个子问题的取证路径持续超时（例如某个来源站点长期不可达，异常在研究员内部未被捕获而上抛），HEAD 会“标注该子问题未完成并交付”，现在则是整个任务失败或空报告。触发需要“异常逃出 `Researcher.run`”。目前检索和抽取异常大多在内部被捕获，自定义卡片研究员或 `screen_source_intent` 等路径仍可能逃出，因此定为 P2。此外，第一次瞬时失败就停止启动新的子问题，同一轮的待办子问题被推迟到恢复后，任务总时长会明显变长。`scheduler.py` 中“不能静默丢弃…少数失败标注后交付”的注释仍在，与新行为矛盾。

**根因**：为了“瞬时失败可重试”，把“延后整步”当作唯一手段，没有在步骤内先做有界重试，也没有在恢复预算将尽时降级为“标注后交付”。

**修复方案**
1. `scheduler.py::research_dag` 增加参数 `defer_transient: bool = True`。为 False 时，瞬时异常按 HEAD 的方式记为 `extraction_call_failed:{kind}`，不让出。
2. 在让出之前先在步骤内重试一次：对 `transient_failure(exc)` 且 `not automatic_retry_blocked(exc)` 的子问题，在 `_run_idx` 外层包一次 `await asyncio.sleep(backoff)`（建议 5s）再执行 `research_one`。仍然失败时，才进入第 1 步的“让出或记录”分支。
3. `agents/researcher.py::Researcher.step` 计算 `defer_transient`：
   ```python
   recovery = bb.scratch.get("_recovery") or {}
   budget_left = (
       int(recovery.get("no_progress", 0)) + 1 < ctx.settings.max_no_progress_attempts
       and int(recovery.get("count", 0)) + 1 < ctx.settings.max_run_recoveries
   )
   defer = bool(getattr(ctx, "managed_recovery", False)) and budget_left
   ```
   `RunContext` 需要新增 `managed_recovery: bool = False` 属性，由 `orchestrator.py` 在构造 `RunContext` 时传入 `self.managed_recovery`。`orchestrator.py::_research_dag`（第 561 行）同样传入。
4. 更新 `scheduler.py:131-140` 的注释，说明“让出仅在托管且仍有恢复预算时发生”。

**预期效果**：一过性抖动在步骤内或一次恢复内解决。持续失败的子问题在恢复预算用尽前被记为“处理未完成”，任务照常交付并附缺口说明。非托管运行不再丢失同一步骤的其他子问题。

**验证方法**
- 修改 `tests/test_wave1a_orchestration_and_config.py::test_p0_1_scheduler_defers_transient_transport_error_after_settling_peers`：显式传 `defer_transient=True`（保持现有断言）。
- 新增 `test_scheduler_records_transient_failure_when_recovery_budget_exhausted`：`defer_transient=False` 时返回 3 个结果，其中一个带 `extraction_call_failed:ReadTimeout`。
- 新增 `test_scheduler_retries_transient_once_in_step`：第一次抛异常、第二次成功时，不让出且结果完整。
- 新增 `test_unmanaged_researcher_step_keeps_peers_on_transient_failure`。
- `python -m pytest -q -p no:cacheprovider tests/test_wave1a_orchestration_and_config.py tests/test_scheduler*.py tests/test_dag*.py`

**依赖与风险**：与 BE-ORCH-06 改同一组文件（`researcher.py`），必须同批。步骤内重试会增加一次检索/抽取费用，但只发生在瞬时失败时，并且只重试一次。

- **改动范围**
  - 修改 `deep_research/scheduler.py`
  - 修改 `deep_research/agents/researcher.py`
  - 修改 `deep_research/agents/base.py`（`RunContext.managed_recovery`）
  - 修改 `deep_research/orchestrator.py`（构造 `RunContext` 与 `_research_dag` 传参，仅这两处）
  - 修改 `tests/test_wave1a_orchestration_and_config.py`
- **前置依赖**：无（若与 BE-ORCH-01/02 并行，`orchestrator.py` 需要协调合并，见第 6 节）
- **完成判据**
  - [ ] `test_scheduler_records_transient_failure_when_recovery_budget_exhausted` 新增并通过
  - [ ] `test_scheduler_retries_transient_once_in_step` 新增并通过
  - [ ] `test_unmanaged_researcher_step_keeps_peers_on_transient_failure` 新增并通过
  - [ ] `test_p0_1_scheduler_defers_transient_transport_error_after_settling_peers` 修改后通过
  - [ ] 重跑 `_review_tmp/probe_scheduler_transient.py`（传 `defer_transient=False` 的变体）返回 3 个结果
- **工作量**：M

---

### BE-ORCH-06 · P2 · `checkpointable` 不区分瞬时与确定性失败；步骤内瞬时失败不被重试

**位置**
- `deep_research/workbench/extraction_progress.py:170-184`
- `deep_research/agents/researcher.py:268-278`（`can_commit`/`attempted` 逻辑）、`376-380`（`retrieval_call_failed` 生成处）
- `deep_research/workbench/extraction.py:386`（`extraction_call_failed:{type(exc).__name__}`，含 `InputCapacityError`）

**现象与证据**

```python
def checkpointable(result):
    audit = result.extraction_audit
    if audit is None or any("call_failed:" in issue for issue in audit.issues):
        return False
```

问题有三个：
1. **确定性失败被当作可重试**：`extraction_call_failed:InputCapacityError`（输入超过模型上下文容量），以及检索 Key 失效导致的 `retrieval_call_failed:...`，重跑也不会成功。现在每次中断恢复都会重新付费检索和抽取，随后又失败。
2. **步骤内不重试**：瞬时失败的结果仍然 `return result` 进入 `bb.results`，步骤正常结束后，工作流 checkpoint 把它作为步骤结果固化。只有步骤被中断时，`ResearchProgress` 不缓存它，才会在恢复时重跑。正常完成的任务里，这个失败照样被固化。计划自述“防止瞬时网络/核验失败固化”只做到了“中断恢复时不复用”。
3. **测试只测了表面**：`test_p0_1_transient_subquestion_failure_not_cached_and_retried_on_resume` 的“续跑”用的是一个全新的 `Blackboard(query="q", plan=plan)`，并不是 checkpoint 中已包含失败结果的黑板，所以没有覆盖真实续跑路径。

另外，`attempted` 不记录非可提交的子问题。Reflector 看不到“试过但失败”，可能提出近似子问题。它的 `reflection_round` 不同，进度键也不同，会重新付费检索；这一点本身合理，但不受控。

**对用户的影响**：长文、全文 PDF 任务遇到容量超限时，每次恢复都重复付费且无效。偶发超时的子问题在正常完成的任务里依然显示“未完成”，并没有被自动补齐。

**根因**：用字符串前缀 `call_failed:` 一刀切判断，失败类型（异常类名）已经记录在 issue 中，却没有加以利用。

**修复方案**
1. `extraction_progress.py` 新增分类函数：
   ```python
   _DETERMINISTIC_KINDS = frozenset({
       "InputCapacityError", "AuthenticationError", "PermissionDeniedError",
       "BadRequestError", "NotFoundError", "UnprocessableEntityError", "ValueError",
   })

   def _call_failure_kinds(issue: str) -> list[str]:
       head, _, kinds = issue.partition(":")
       return [k for k in kinds.split(",") if k] if head.endswith("call_failed") else []

   def transient_call_failure(issue: str) -> bool:
       kinds = _call_failure_kinds(issue)
       return bool(kinds) and not all(k in _DETERMINISTIC_KINDS for k in kinds)
   ```
   `checkpointable` 改为只有在存在 `transient_call_failure(issue)` 时才返回 False。`repair_call_failed:` 与 `semantic_verifier_failed:` 同样按异常类名分类（它们的格式是 `前缀:类名`）。
2. `researcher.py::Researcher.step`：`research_dag` 返回后，收集 `not checkpointable(result)` 的子问题，在同一步骤内**再跑一次**（复用 `_one`，使用同一个进度键，成功后会被保存并 `mark_committed`）。仍失败的保留原结果，并写入 `attempted[question] = 0`，让 Reflector 知道这个子问题“试过但失败”，并在 digest 中展示失败原因（`_fruitless` 已支持 attempted）。
3. 这一步与 BE-ORCH-05 的“步骤内重试一次”合并实现：异常路径与 audit-issue 路径都使用同一个“重试一次”的策略，避免对同一子问题重复重试。
4. 修改测试 `test_p0_1_transient_subquestion_failure_not_cached_and_retried_on_resume`：第二次调用时传入 `first_bb`（真实续跑形态），并增加步骤内重试的断言。

**预期效果**：容量超限、凭据失效等确定性失败一次落盘，恢复时不再重复付费。一过性超时在同一步骤内自动补齐，正常完成的任务不再遗留“检索未完成”的缺口。

**验证方法**
- 新增 `tests/test_wave1a_orchestration_and_config.py::test_input_capacity_failure_is_checkpointed_and_not_rerun`
- 新增 `test_transient_audit_failure_is_retried_within_step`（`FlakyOnceResearcher` 在同一步骤内第二次成功，`attempts.count("transient-q") == 2`，`bb.results` 中没有 `call_failed`）
- 修改 `test_p0_1_transient_subquestion_failure_not_cached_and_retried_on_resume` 如上
- `python -m pytest -q -p no:cacheprovider tests/test_wave1a_orchestration_and_config.py tests/test_extraction*.py tests/test_research_progress*.py`

**依赖与风险**：与 BE-ORCH-05 同批。`checkpointable` 也被 `research_progress.py` 和 `peer_coverage.py` 间接使用，放宽后历史上保存的确定性失败进度会被复用（这正是目的）。

- **改动范围**
  - 修改 `deep_research/workbench/extraction_progress.py`
  - 修改 `deep_research/agents/researcher.py`
  - 修改 `tests/test_wave1a_orchestration_and_config.py`
- **前置依赖**：BE-ORCH-05（同批，同文件）
- **完成判据**
  - [ ] `test_input_capacity_failure_is_checkpointed_and_not_rerun` 新增并通过
  - [ ] `test_transient_audit_failure_is_retried_within_step` 新增并通过
  - [ ] `test_p0_1_transient_subquestion_failure_not_cached_and_retried_on_resume` 改为真实续跑形态后通过
  - [ ] `test_p0_1_research_progress_load_ignores_legacy_transient_snapshot` 仍通过（瞬时类）
- **工作量**：M

---

### BE-ORCH-07 · P2 · 写作进度指纹悄然改变，升级后在途任务的付费进度全部失效

**位置**
- `deep_research/llm.py:316-318`（新增 `LLM.base_url` 属性；HEAD 的 `LLM` 没有这个属性）
- `deep_research/workbench/writing_progress.py:333-335, 389-390`（`model()` 取 `getattr(llm, "base_url", "")` 写入进度作用域）
- 叠加因素：`agents/researcher.py` 的 `SYSTEM` 文本改动（研究进度作用域包含 `"system": self.system`），以及 `SUPPORT_POLICY_VERSION 8 → 9`（写作作用域包含 `"support_policy"`）

**现象与证据**

```python
def model(role_name: str) -> dict[str, str]:
    llm = ctx.llm_for(role_name)
    return {key: str(getattr(llm, key, "")) for key in ("model", "base_url")}
```

HEAD 中 `getattr(llm, "base_url", "")` 对所有 `LLM` 都返回 `""`，所以全部历史草稿的作用域里 `base_url` 都是空串。现在它返回真实端点，作用域摘要因此改变，`WritingProgress.load()` 找不到旧文件（`path = digest([scope, max_revisions])`），返回空状态并重新写作。这在代码层面是确定的。对 `_LazyOwnedLLM`（默认模型懒代理）而言，读 `base_url` 还会触发 `__getattr__("settings")`，提前打开默认 LLM 客户端，违背了它“需要时才打开”的设计。

**对用户的影响**：部署这一版时，处于等待恢复、延后或排队状态的任务会从头重写正文、重做核验（线上记录中一次正文写作可达 72 分钟）。计划自述“完整保留历史 checkpoint / 精读问答快照读取兼容”，但没有说明这一点。`SUPPORT_POLICY_VERSION` 递增是项目约定、可以预期，而 `base_url` 这次变化是附带的、无人知晓的。

**根因**：为了“暴露 `.base_url` 指纹”给 `LLM` 增加了新属性，没有意识到 `writing_progress` 早就在用 `getattr(..., "base_url", "")` 计算身份。

**修复方案**
1. `writing_progress.py::for_writer`：给身份加版本门控。新任务在创建时冻结 `bb.scratch["_writing_identity_version"] = 2`（在 `orchestrator.create_initial_execution` 的 scratch 初始化处写入）；`model()` 只在版本 ≥ 2 时纳入 `base_url`，否则保持 `""`：
   ```python
   include_endpoint = int(bb.scratch.get("_writing_identity_version", 1)) >= 2
   def model(role_name):
       llm = ctx.llm_for(role_name)
       return {"model": str(getattr(llm, "model", "")),
               "base_url": str(getattr(llm, "base_url", "")) if include_endpoint else ""}
   ```
2. `orchestrator.py::_LazyOwnedLLM` 增加显式的 `base_url` 属性：在 `_value` 为 None 时，用工厂能拿到的 settings 返回，不实例化客户端；如果做不到，至少用 `getattr(self._get(), "base_url", "")` 并加注释说明。
3. `docs/RELEASE.md` 的发布检查清单补一条：凡改动研究员/写作者 SYSTEM 文本或 `SUPPORT_POLICY_VERSION`，都要在活动任务数为 0 时发布（线上上次发布确实是 0 活动，但这需要成为明确规则）。

**预期效果**：旧任务续跑能命中原有草稿与核验进度；新任务按端点区分草稿身份。

**验证方法**
- 新增 `tests/test_writing_progress*.py::test_legacy_writing_identity_ignores_base_url`：构造不含 `_writing_identity_version` 的黑板，断言 scope 与“`base_url=""`”时计算的结果相同。
- 新增 `test_new_run_writing_identity_binds_base_url`。
- `python -m pytest -q -p no:cacheprovider tests/test_writing_progress*.py tests/test_wave1a_orchestration_and_config.py::test_p1_2_base_url_binding_and_incremental_unit_verdicts`

**依赖与风险**：`orchestrator.py` 与 BE-ORCH-01/02/05 有文件交叉，只改 `create_initial_execution` 和 `_LazyOwnedLLM` 两处，冲突面很小。

- **改动范围**
  - 修改 `deep_research/workbench/writing_progress.py`
  - 修改 `deep_research/orchestrator.py`（仅 `create_initial_execution` 与 `_LazyOwnedLLM`）
  - 修改 `docs/RELEASE.md`
  - 新增或修改 `tests/test_writing_progress.py`（若已存在则修改）
- **前置依赖**：无
- **完成判据**
  - [ ] `test_legacy_writing_identity_ignores_base_url` 新增并通过
  - [ ] `test_new_run_writing_identity_binds_base_url` 新增并通过
  - [ ] `test_p1_2_base_url_binding_and_incremental_unit_verdicts` 仍通过
- **工作量**：S

---

### BE-ORCH-08 · P2 · 多实例配置同步只覆盖两个端点

**位置**
- `deep_research/api.py:2327-2340`（`_sync_app_settings`），只在 `api.py:1738`（创建任务）和 `api.py:2363`（`GET /api/config`）调用
- 仍直接读 `app.state.settings` 的地方：`workbench/qa_api.py:114, 377, 394, 452, 898, 970, 1007`，`workbench/reader_api.py:42, 52, 59` 等（`grep -rn "app.state.settings" deep_research` 共 73 处）

**现象与证据**：Worker 每个 tick 调用 `sync_effective_settings`（`worker.py:198`），这部分已做到。API 多副本场景下，副本 B 在用户于副本 A 修改模型或检索配置后，问答、精读查词、PDF 读取仍使用旧的 `Settings`，直到有人在副本 B 上创建任务或打开设置页。

**对用户的影响**：多副本部署下，改完模型或密钥后，问答和查词有时用新配置、有时用旧配置（取决于负载均衡落到哪个副本），表现为“设置不生效”或间歇性鉴权失败。单副本部署不受影响，因此定为 P2。

**根因**：同步做成了“调用点显式拉取”，没有放在统一入口。

**修复方案**
1. 在 `api.py` 增加一个轻量依赖或中间件：每个已鉴权请求调用 `await _sync_app_settings(request.app)`，并做节流。`_sync_app_settings` 内部记录 `app.state._settings_synced_at`，距上次同步不足 2 秒时直接返回，避免每个请求都查一次数据库。
2. 或者更省事：在 `http/auth.py:82`（鉴权时本来就会调用 `effective_settings`）把加载结果回写到 `app.state.settings`（版本号更新时才回写），这样所有鉴权请求都会同步。两种方案选一种，推荐第 2 种，改动最小。

**预期效果**：任一副本修改配置后，其他副本在下一个请求（≤2 秒节流）内生效。

**验证方法**
- 新增 `tests/test_wave1a_orchestration_and_config.py::test_qa_endpoint_sees_config_saved_by_other_replica`：两个 `app` 共享同一个 SQLite，副本 A 保存配置后，副本 B 调一次任意已鉴权的问答或 reader 端点，断言 `app_b.state.settings.runtime_config_version` 已更新。
- `python -m pytest -q -p no:cacheprovider tests/test_wave1a_orchestration_and_config.py tests/test_auth*.py`

**依赖与风险**：与 API 路审查（`API-` 前缀）可能涉及 `http/auth.py`，需要协调。节流窗口避免了额外的 DB 压力。

- **改动范围**
  - 修改 `deep_research/http/auth.py`（方案 2）或 `deep_research/api.py`（方案 1），二选一
  - 修改 `tests/test_wave1a_orchestration_and_config.py`
- **前置依赖**：无（若 API 路报告有改动 `http/auth.py` 的条目，需同批协调）
- **完成判据**
  - [ ] `test_qa_endpoint_sees_config_saved_by_other_replica` 新增并通过
  - [ ] `test_p0_3_brave_api_key_and_multi_instance_worker_config_sync` 仍通过
- **工作量**：S

---

### BE-ORCH-09 · P2 · 402（余额不足）在共享协调器中仍按“限流”处理

**位置**
- `deep_research/tools/key_health.py:20-40`（`failure_kind`：402 → `"limited"`）
- `deep_research/provider_limits.py:275-286`（`fail()`：`kind == "limited"` 时写数据库 `retry_at`，fallback 30s）
- 对照：`catalog/model_pool.py:160-167` 只在**进程内** Key 池中把 402 区分为 `payment_required`（24h）

**现象与证据**：单 Key 档案（不经 Key 池）遇到 402 时，`slot()` 的 `except Exception: await self.fail(identity, error)` 会在数据库写入 30s 冷却。同一 Key 上的其他任务在 `_check_state` 处得到 `ProviderBusyError`，执行器按 `provider_busy` 进入持久化资源等待，退避 5→10→…→300s，直到任务截止，界面一直显示“正在等待供应商资源”。HEAD 也是如此，但计划自述“区分 limited/invalid/payment_required”，实际只在 Key 池内部做了区分。

**对用户的影响**：余额耗尽后，排队中的任务长时间“等待”而不是明确失败并提示“余额不足”，用户要等很久才知道需要充值或换 Key。

**根因**：`failure_kind` 没有 `payment_required` 分类，协调器只认识 `limited`/`invalid`。

**修复方案**
1. `key_health.py::failure_kind`：402 返回 `"payment_required"`；消息文本中的 `"credit"`/`"quota"` 保持 `limited`（无法区分时不改变既有行为）。
2. `provider_limits.py::fail`：`payment_required` 不写 `retry_at`，与 `invalid` 一样直接让错误上抛，由各任务各自得到 402 并以明确的“余额不足”失败（错误文案在 `api.py`/`http/user_text.py` 的用户文本映射里补一条 402）。
3. `model_pool.py::_mark_unavailable`：改用 `failure_kind(exc) == "payment_required"` 判断，去掉对 `status == 402` 的重复判断。
4. 检查其他调用 `failure_kind` 的地方（`grep -rn "failure_kind" deep_research`），例如检索 Key 池，确保新分类有对应分支（检索 Key 的 402 可同样视为长冷却）。

**预期效果**：单 Key 余额耗尽时任务直接失败并提示“余额不足，请充值或更换 Key”，不再长时间等待。Key 池行为不变。

**验证方法**
- 新增 `tests/test_provider_limits*.py::test_payment_required_does_not_set_shared_cooldown`
- 修改或新增 `tests/test_model_key_pool.py::test_payment_required_fails_over_to_next_key_before_generation`（保持通过）
- `python -m pytest -q -p no:cacheprovider tests/test_provider_limits*.py tests/test_model_key_pool.py tests/test_key_health*.py tests/test_search*.py`

**依赖与风险**：改动 `provider_limits.py`，与 BE-ORCH-03/04/11 同批。检索 Key 池（`ApiKeyPoolSearch`）如果依赖 `"limited"` 字面值，需要同步调整。

- **改动范围**
  - 修改 `deep_research/tools/key_health.py`
  - 修改 `deep_research/provider_limits.py`
  - 修改 `deep_research/catalog/model_pool.py`
  - 修改 `deep_research/http/user_text.py`（402 文案，若该文件已有状态码映射）
  - 修改 `tests/test_model_key_pool.py`，新增或修改 `tests/test_provider_limits.py`
- **前置依赖**：BE-ORCH-03、BE-ORCH-04（同文件同批）
- **完成判据**
  - [ ] `test_payment_required_does_not_set_shared_cooldown` 新增并通过
  - [ ] `tests/test_model_key_pool.py` 全部通过
  - [ ] `grep -rn '"limited"' deep_research` 的各使用点均已确认对 `payment_required` 有正确处理
- **工作量**：S

---

### BE-ORCH-10 · P2 · “测试连接”掩盖坏 Key；失效 Key 周期性重试；没有按 Key 的状态

**位置**
- `deep_research/catalog_api.py:227-275`（`_probe_llm` 用 `ModelKeyPool`，任一 Key 成功即通过）、`650-660`（`test_model`）、`discover_models` 的逐 Key 回退
- `deep_research/catalog/model_pool.py:145-185`（`invalid` 冷却来自 `retry_delay` fallback 300s）
- 前端只展示 `api_key_hints`（`frontend/src/components/ModelProfileCard.tsx:37`、`ModelProfileEditor.tsx:212`、`AgentSquarePage.tsx:555`），后端没有任何返回按 Key 健康状态的接口

**现象与证据**：一个档案配置 `[坏 Key, 好 Key]`，“测试连接”显示成功。运行时每次调用都先打到坏 Key（401），切换后才成功。由于 `invalid` 只冷却 300 秒，之后又从坏 Key 开始，如此反复，每 5 分钟多一次失败请求和一条“切换 Key”事件。计划 Batch 3C 自述“多 Key 池单 Key 熔断/冷却控制”，在仓库中找不到对应的 API 或 UI（`grep -rn "熔断\|冷却\|key_health" frontend/src deep_research` 只命中 `model_pool.py` 和翻译词表）。

**对用户的影响**：用户无法发现池中哪个 Key 已经失效，延迟和失败事件持续存在，也不能手动停用某个 Key。

**根因**：探针是按“档案可用”设计的，不是按“逐 Key 体检”设计；Key 健康只存在于进程内存中，没有对外暴露。

**修复方案**
1. `catalog_api.py`：`test_model` 返回逐 Key 结果。在 `TestResult` 增加可选字段 `keys: list[{"slot": int, "hint": str, "ok": bool, "status": "ready|invalid|limited|payment_required|error", "detail": str}]`，对池中每个 Key 单独构造 `LLM` 发最小补全（并发上限 3，复用 `_PROBE_TIMEOUT_SECONDS`）。总体 `ok` 仍是“至少一个可用”，同时在 `detail` 中注明“N 个 Key 不可用”。
2. `model_pool.py`：`invalid`（401/403）冷却从 300s 提高到 6 小时；`_call` 选 Key 时（BE-ORCH-04 的 `_order()`）跳过 `invalid` Key，直到冷却结束或档案被编辑（`CatalogRuntime` 每次运行都会重建池，编辑后自然生效）。
3. 新增只读接口 `GET /api/models/{id}/keys/health`（管理员），返回当前进程内 `shared_health` 中各 Key 的 `status`/`retry_at` 剩余秒数（只返回尾号，不返回密钥）。前端展示这一部分属于前端路（`FE-`）的范围，这里只负责后端。
4. 执行 `npm run api:generate` 同步 `frontend/src/api/schema.d.ts`（禁止手改）。

**预期效果**：测试连接能列出每个 Key 的状态；坏 Key 在一次 401 后长时间不再被优先尝试；管理员可以看到冷却情况。

**验证方法**
- 新增 `tests/test_catalog_api*.py::test_model_probe_reports_each_key_status`（monkeypatch `LLM.complete`：key-1 抛 401、key-2 成功；断言 `keys[0].status == "invalid"`、`keys[1].ok`）
- 新增 `tests/test_model_key_pool.py::test_invalid_key_cooldown_is_long`
- `python -m pytest -q -p no:cacheprovider tests/test_catalog_api*.py tests/test_model_key_pool.py`；`npm run api:check`

**依赖与风险**：依赖 BE-ORCH-04（`_order()`）。新增接口与 `TestResult` 字段需要前端适配（与 `FE-` 前缀报告中多 Key 管理 UI 条目协调，如有）。逐 Key 探测会带来 N 次最小补全费用，只在用户点击时发生。

- **改动范围**
  - 修改 `deep_research/catalog_api.py`
  - 修改 `deep_research/catalog/model_pool.py`
  - 修改 `frontend/src/api/schema.d.ts`（仅由 `npm run api:generate` 生成）
  - 修改 `tests/test_model_key_pool.py`，新增或修改 `tests/test_catalog_api.py`
- **前置依赖**：BE-ORCH-04
- **完成判据**
  - [ ] `test_model_probe_reports_each_key_status` 新增并通过
  - [ ] `test_invalid_key_cooldown_is_long` 新增并通过
  - [ ] `npm run api:check` 通过
- **工作量**：M

---

### BE-ORCH-11 · P3 · 租约释放静默吞错，且不再保护原生取消

**位置**：`deep_research/provider_limits.py:340-352`

```python
finally:
    import anyio
    task.cancel()
    with anyio.CancelScope(shield=True):
        await asyncio.gather(task, return_exceptions=True)
        try:
            async with asyncio.timeout(5.0):
                await self.release(lease)
        except Exception:
            pass
```

**现象与证据**：
1. 释放失败（数据库锁、超时）时没有任何日志，泄漏的租约要占用 `provider_max_concurrency`（默认 2）中的一个名额，最长 30 秒（TTL）。排查“模型名额被占满”时无从查起。
2. HEAD 使用 `asyncio.shield(create_task(release))`，即使外层再次被原生 `task.cancel()` 取消，释放任务也会继续跑完。anyio 的 `CancelScope(shield=True)` 只屏蔽 anyio 取消域发出的取消（例如 Starlette 断开连接），对同一 task 上重复的原生 `Task.cancel()`（例如执行器取消后进程关闭再次取消）不起作用，释放可能被中断。（PLAUSIBLE：从 anyio 4 asyncio 后端语义推断，未复现。）

**对用户的影响**：极端情况下，同一 Key 在 30 秒内少一个并发名额，表现为短暂排队；没有日志则无法定位。

**修复方案**：保留 anyio 屏蔽（它对 Starlette 断开有效），在其内部改用 `cleanup = asyncio.create_task(self.release(lease))` 加 `await asyncio.wait_for(asyncio.shield(cleanup), 5.0)`，两种取消语义都能覆盖。`except Exception` 改为 `logger.warning("provider lease release failed", exc_info=True)`。

**预期效果**：释放在两类取消下都能完成，失败时有日志。

**验证方法**：新增 `tests/test_provider_limits*.py::test_lease_release_survives_second_native_cancel`（释放过程中对当前 task 再调一次 `cancel()`，断言数据库中租约行被删除）。`python -m pytest -q -p no:cacheprovider tests/test_provider_limits*.py tests/test_sse_disconnect.py`

**依赖与风险**：与 BE-ORCH-03/04/09 同批（同文件）。

- **改动范围**
  - 修改 `deep_research/provider_limits.py`
  - 新增或修改 `tests/test_provider_limits.py`
- **前置依赖**：无（建议与 BE-ORCH-03/04/09 同批）
- **完成判据**
  - [ ] `test_lease_release_survives_second_native_cancel` 新增并通过
  - [ ] `tests/test_sse_disconnect.py` 通过
- **工作量**：S

---

### BE-ORCH-12 · P3 · `ModelKeyPool.stream` 在异步生成器里跨 `yield` 设置/重置 ContextVar

**位置**：`deep_research/catalog/model_pool.py:224-245`

```python
token = current_fail_fast_on_limit.set(fail_fast)
try:
    async for delta in bound.stream(*args, **kwargs):
        emitted = True
        yield delta          # 消费方代码在 fail_fast=True 的上下文中运行
    ...
finally:
    current_fail_fast_on_limit.reset(token)   # 若生成器在另一个 Context 中被 aclose，会抛 ValueError
```

**现象与证据**：异步生成器在调用方的 Context 中执行，`set` 的值在两次 `yield` 之间对消费方可见。消费方此时若发起别的单 Key LLM 调用，会被错误地 fail-fast（429 不重试、冷却不等待）。如果消费方提前退出、生成器由事件循环的 asyncgen finalizer 在新 Context 中关闭，`reset(token)` 会抛 `ValueError`。（PLAUSIBLE：基于 ContextVar 语义的推断，未复现线上场景。）

**修复方案**：只在“启动内层流并取得第一个分片”的阶段设置标志。具体做法：手动 `agen = bound.stream(...).__aiter__()`，在 `token = set(...)` 与 `reset(token)` 之间只执行 `first = await agen.__anext__()`，然后在不带标志的上下文中 `yield first` 并继续 `async for delta in agen: yield delta`。429 只会在首个分片之前出现，这样语义不变。

**验证方法**：新增 `tests/test_model_key_pool.py::test_stream_does_not_leak_fail_fast_flag_to_consumer`（在消费循环中断言 `current_fail_fast_on_limit.get() is False`）。

- **改动范围**
  - 修改 `deep_research/catalog/model_pool.py`
  - 修改 `tests/test_model_key_pool.py`
- **前置依赖**：BE-ORCH-03、BE-ORCH-04（同文件同批）
- **完成判据**
  - [ ] `test_stream_does_not_leak_fail_fast_flag_to_consumer` 新增并通过
  - [ ] `test_partial_output_interruption_is_not_replayed_on_another_key` 仍通过
- **工作量**：S

---

### BE-ORCH-13 · P3 · 只传 `api_key` 的更新会清空备用 Key；全部冷却时抛无状态 `RuntimeError`

**位置**
- `deep_research/catalog/repository.py:317-332`
- `deep_research/catalog/model_pool.py:187-199`

**现象与证据**

```python
if has_api_keys or raw_api_key:
    secrets = (...api_keys...) if has_api_keys else []
    if not secrets and raw_api_key:
        secrets = [raw_api_key]
    row.api_key = ...
    row.additional_api_keys = [self._cipher.encrypt(key) for key in secrets[1:]]   # 只传 api_key → []
```

旧客户端或脚本按 HEAD 语义 `PATCH {"api_key": "新主 Key"}`，只想替换主 Key，结果备用 Key 被全部清空（当前前端发送 `api_keys`，不受影响）。另外，`_raise_unavailable` 在全部 Key 处于 `invalid`/`payment_required` 冷却时抛出裸 `RuntimeError("…凭据均不可用（鉴权失败或余额不足）")`，丢失了状态码，前端和 `user_text` 无法给出精确提示。

**修复方案**
1. `repository.update_profile`：只传 `api_key`（没有 `api_keys`）时，仅替换主 Key 并保留 `additional_api_keys`（去掉与新主 Key 重复的项）。
2. `model_pool.py`：新增 `class ModelKeysUnavailable(RuntimeError)`，带 `statuses: dict[int, str]`（槽位 → 状态，不含密钥）。`_raise_unavailable` 在 `failures` 为空时抛出它，`http/user_text.py` 为其映射用户文案。

**验证方法**：新增 `tests/test_deep_audit_backend_fixes.py::test_update_primary_key_only_preserves_backup_keys`、`tests/test_model_key_pool.py::test_all_keys_cooling_raises_typed_unavailable`。

- **改动范围**
  - 修改 `deep_research/catalog/repository.py`
  - 修改 `deep_research/catalog/model_pool.py`
  - 修改 `deep_research/http/user_text.py`
  - 修改 `tests/test_deep_audit_backend_fixes.py`、`tests/test_model_key_pool.py`
- **前置依赖**：BE-ORCH-03、BE-ORCH-04（`model_pool.py` 同批）
- **完成判据**
  - [ ] `test_update_primary_key_only_preserves_backup_keys` 新增并通过
  - [ ] `test_all_keys_cooling_raises_typed_unavailable` 新增并通过
  - [ ] `test_catalog_repository_update_profile_key_precedence_and_no_reencrypt_on_startup` 仍通过（如断言冲突，需按新语义更新并在提交说明中写明原因）
- **工作量**：S

---

### 4.R 全量回归中定位到的失败用例（主进程全量 pytest 发现；HEAD 干净副本 `_review_tmp/head-wt` 复跑 3 项全部通过，工作区 3 项失败，测试文件本身未改动）

复现命令：

```
rtk bypass python -m pytest -q -p no:cacheprovider --tb=short tests/test_reliability.py::test_step_failure_is_isolated_and_run_completes tests/test_reliability.py::test_isolated_failure_does_not_break_stream tests/test_pipeline_design.py::test_digest_groups_by_question_so_late_questions_are_not_truncated
→ 工作区 3 failed；head-wt 中同命令 3 passed
```

---

### BE-ORCH-REG-01 · P1 · 单步失败被隔离后，无契约任务落 `needs_review` 而不是 `done`

**结论：代码回归，需修代码，不改测试。**

**失败用例**
- `tests/test_reliability.py::test_step_failure_is_isolated_and_run_completes`：`tests/test_reliability.py:35` 断言找不到 `ORCHESTRATOR done` 事件
- `tests/test_reliability.py::test_isolated_failure_does_not_break_stream`：`tests/test_reliability.py:48`，`assert 'needs_review' == 'done'`

**位置**
- `deep_research/orchestrator.py:620-633`（新改动：无 `promised_formats` 的任务也调用 `prepare_completion`）
- `deep_research/workbench/completion.py:251-296`（新增 `assess_uncontracted_completion`，其中 `has_incomplete` 一项单独即可判 `needs_review`）
- `deep_research/workflow.py:1738-1740`、`1782-1784`（HEAD 已有：反思或补洞失败时写入 `scratch["_research_incomplete"]`，未改动）
- 对照：`deep_research/workbench/publish.py:759-761`（契约流程对同一个 `_research_incomplete` 只记 `GateResult("research_progress", "warn", ...)`，不阻断交付）

**现象与证据**

探针 `_review_tmp/probe_reliability_reg.py`（用例中的 `FailingReflectorLLM`、`workflow="deep"`）的输出：

```
validation SYNTHESIZER fallback= False issues= []
validation ORCHESTRATOR fallback= False issues= [] status= pass
terminal: needs_review | scope: uncontracted_prose_verification | issues: ['反思阶段未完成，需继续研究后判断证据是否充分。']
_research_incomplete: ['反思阶段未完成，需继续研究后判断证据是否充分。']
prose_review.status: pass
```

正文的引用与数值检查全部通过，模型复核也是 `pass`。任务落入待复核的唯一原因是 `_research_incomplete`：

```python
incomplete = scratch.get("_research_incomplete")
has_incomplete = isinstance(incomplete, list) and bool(incomplete)
if not (fallback or prose_failed or has_incomplete):
    return None
return {"status": "needs_review", ...}
```

HEAD 中无契约任务根本不进入 `prepare_completion`（`if detail is not None and promised_formats(detail) is not None:`），所以 `_research_incomplete` 只会在契约流程中以 `warn` 等级出现。现在它在无契约流程中变成了阻断项，而且比契约流程的口径更严。

**对用户的影响**：深度研究流程中反思或补洞某一轮出错时，引擎本来已经按设计“隔离失败、保留已有证据进入综合”，正文也完整通过了核验，任务却停在待复核。这正是用户反对的“局部问题扣住整份交付”。全量回归中两项可靠性用例失败，说明这条“单步失败隔离”的既有契约被破坏。

**根因**：`assess_uncontracted_completion` 把“研究过程有缺口”（提示性信息）和“正文不可交付”（阻断性结论）当成同一级别；与 BE-ORCH-02 同源。

**修复方案（代码）**
1. `completion.py::assess_uncontracted_completion`：从阻断条件中去掉 `has_incomplete`：
   ```python
   if not (fallback or prose_failed):
       if has_incomplete:
           return {
               "policy_version": COMPLETION_POLICY_VERSION,
               "status": "done",
               "workflow": derive_workflow_state(detail, None, []),
               "scope": "uncontracted_prose_verification",
               "input_version": delivery_fingerprint(detail),
               "content_version": None,
               "required_formats": [], "required_gates": [],
               "issues": [], "flagged": [],
               "advisories": [str(item) for item in incomplete if str(item).strip()],
               "gates": [], "checked_at": datetime.now(UTC).isoformat(),
               "first_result": None,
           }
       return None
   ```
   这样与契约流程 `publish.py:759-761` 的 `warn` 口径一致：缺口作为提示随交付展示，而不是阻断。如果担心改变“健康无契约任务 `completion is None`”的旧元数据约定（函数文档字符串写明了这一点），可以改为返回 None，并把缺口写进 `scratch["_advisories"]` 由报告页展示。两种方式都能让测试通过，推荐前者，因为用户能看到缺口说明。
2. `orchestrator.py:634-636`：`terminal` 的判定保持 `completion["status"] == "needs_review"` 不变。上面返回 `done` 时，终态事件为 `done`；完成消息只统计 `flagged`，因此仍为“完成”。如需在消息中提示缺口，可改为 `f"完成（附 {len(advisories)} 项研究缺口说明）"`，这不影响测试断言（测试只断言 `type`）。
3. 与 BE-ORCH-02 合并实现：BE-ORCH-02 的第 3 步正是这项修改。两者应在同一批、同一提交内完成，避免对 `assess_uncontracted_completion` 改两次。

**预期效果**：反思或补洞失败被隔离的无契约任务以 `done` 交付，并附“反思阶段未完成…”的缺口说明；`test_reliability.py` 两项恢复通过；正文真的被替换（`fallback`）时仍是 `needs_review`（`test_p1_3` 不受影响）。

**验证方法**
- `rtk bypass python -m pytest -q -p no:cacheprovider tests/test_reliability.py tests/test_wave1a_orchestration_and_config.py::test_p1_3_uncontracted_fallback_skips_prose_review_and_settles_needs_review`
- 新增 `tests/test_wave1a_orchestration_and_config.py::test_uncontracted_research_incomplete_is_advisory_not_blocking`：断言 `status == "done"`，且 `_completion["advisories"]` 包含“反思阶段未完成”（若采用返回 None 的方案，则断言 `scratch["_advisories"]`）。
- 重跑 `_review_tmp/probe_reliability_reg.py`，应输出 `terminal: done`。

**依赖与风险**：与 BE-ORCH-01、BE-ORCH-02 同批（同文件、同函数）。`derive_workflow_state(detail, None, [])` 的签名沿用现有调用方式；若 `done` 状态的 completion 被前端当作“已审查完成”展示，需确认 `advisories` 字段在 `RunTaskSummary` 等处有展示（前端路 `FE-` 协调，不阻塞后端修复）。

- **改动范围**
  - 修改 `deep_research/workbench/completion.py`
  - 修改 `deep_research/orchestrator.py`（仅完成消息文案，可选）
  - 修改 `tests/test_wave1a_orchestration_and_config.py`
- **前置依赖**：BE-ORCH-01（同批）；与 BE-ORCH-02 合并为同一提交
- **完成判据**
  - [ ] `tests/test_reliability.py::test_step_failure_is_isolated_and_run_completes` 通过（测试文件不改）
  - [ ] `tests/test_reliability.py::test_isolated_failure_does_not_break_stream` 通过（测试文件不改）
  - [ ] `test_uncontracted_research_incomplete_is_advisory_not_blocking` 新增并通过
  - [ ] `test_p1_3_uncontracted_fallback_skips_prose_review_and_settles_needs_review` 仍通过
  - [ ] `_review_tmp/probe_reliability_reg.py` 输出 `terminal: done`
- **工作量**：S

---

### BE-ORCH-REG-02 · P3 · Reflector 摘要分组标题格式变化导致旧测试断言失败

**结论：行为有意变更，建议改测试，不回退代码。需用户确认（低风险，不阻塞其他批次）。**

**失败用例**：`tests/test_pipeline_design.py::test_digest_groups_by_question_so_late_questions_are_not_truncated`（`tests/test_pipeline_design.py:199`）

**位置**：`deep_research/agents/reflector.py:215-257`（`_digest`）

**现象与证据**

```python
# HEAD
header = f"■ {question}（合格发现 {len(statements)} 条）"
# 工作区
blocks: list[str] = [f"（累计覆盖独立文献 URL {len(all_sources)} 篇）"]
...
header = f"■ {question}（合格发现 {len(statements)} 条，来自 {src_count} 篇来源）"
statements.append(f"{prefix}{f.statement}")   # prefix = "[entity | dataset] "（如有）
```

测试断言的字面量 `"■ 子问题{i}（合格发现 20 条）"` 中的全角右括号，在新格式里已变成“，来自 1 篇来源）”，所以子串匹配失败。实际输出中每个子问题的分组标题都在，组内截断提示“另有 15 条未列出”也在。**这条用例真正要保证的契约（按子问题分组、靠后的子问题不被截断）仍然成立**，只是字面格式变了。`grep -rn "■" deep_research` 显示没有其他代码解析这个标题，变更只作用于发给 Reflector 模型的提示文本。

**为什么判定为有意变更**：这是 Wave 2 的“Reflector 检索词提炼”/认知提质改动的一部分（计划 Batch 2A）。让反思模型看到“每个子问题来自几篇独立来源”和“累计覆盖文献数”，正是为了让它能判断“单一来源”“来源覆盖不足”类缺口，与新 SYSTEM 提示中“核对不同独立来源的覆盖度”的要求配套。回退会让提示词前后矛盾。

**修复方案（改测试，需用户确认）**
1. `tests/test_pipeline_design.py:198-200`：断言改为只锁定分组契约、不锁定措辞：
   ```python
   for i in range(4):
       assert f"■ 子问题{i}（合格发现 20 条" in digest
   assert "另有" in digest
   assert "来自 1 篇来源" in digest          # 锁定新增的来源计数
   ```
2. 不改 `reflector.py`。

**待用户确认的点**：是否接受给 Reflector 的证据摘要增加“来源篇数”和首行“累计覆盖独立文献 URL N 篇”。它会让每轮反思的输入多出少量文本（每个子问题约 10 个字），属于提示词调整，不涉及硬门。如果用户不接受，就回退 `reflector.py::_digest` 中这三处新增，测试保持原样。

**预期效果**：用例在不放松分组/截断契约的前提下通过。

**验证方法**：`rtk bypass python -m pytest -q -p no:cacheprovider tests/test_pipeline_design.py`

**依赖与风险**：无代码风险。若提示词路审查对 Reflector 摘要格式另有修改建议，以该报告的最终格式为准再定断言。

- **改动范围**
  - 修改 `tests/test_pipeline_design.py`（仅 `test_digest_groups_by_question_so_late_questions_are_not_truncated` 的断言）
- **前置依赖**：无（需用户确认；如果提示词路报告改动了 `reflector.py::_digest`，排在其后）
- **完成判据**
  - [ ] 用户已确认接受新的摘要格式（或选择回退 `_digest`）
  - [ ] `tests/test_pipeline_design.py::test_digest_groups_by_question_so_late_questions_are_not_truncated` 通过
  - [ ] `tests/test_pipeline_design.py` 全文件通过
- **工作量**：S

---

## 5. Gemini 自述与实际不符清单

| 自述（`docs/IMPROVEMENT_PLAN.md`） | 实际 | 相关条目 |
|---|---|---|
| Batch 1A：“`ResearchProgress` 接入 `checkpointable` 门禁防止瞬时网络/核验失败固化” | 只覆盖“步骤被中断后恢复”的情形；正常完成的步骤照样把失败结果固化进 checkpoint。确定性失败被误当作可重试；测试中的“续跑”用的是全新黑板，没有覆盖真实续跑 | BE-ORCH-06 |
| Batch 2：“有可用备 Key 时经 `current_fail_fast_on_limit` 快速切换” | 只在冷却或 RPM 窗口满时切换；并发饱和时最长排队 1800s，备用 Key 闲置 | BE-ORCH-04 |
| 12-01：“已有生成输出时不跨 Key 重放” | 生成中途丢失租约（`retry_safe=False`）时仍切 Key 重放 | BE-ORCH-03 |
| Batch 2：“区分 `limited`/`invalid`/`payment_required` 状态” | 只在进程内 Key 池中区分；共享协调器仍把 402 当限流冷却 | BE-ORCH-09 |
| Batch 3C：“多 Key 池单 Key 熔断/冷却控制” | 后端没有任何按 Key 的状态或控制接口，前端只展示尾号；测试连接任一 Key 成功即通过 | BE-ORCH-10 |
| Batch 1A：“独立 Worker / 多实例 `ConfigStore` 动态同步” | Worker 每 tick 同步，已做到；API 多副本只在创建任务和 `GET /api/config` 时同步 | BE-ORCH-08 |
| 铁律：“完整保留既有…历史 checkpoint 读取兼容” | `LLM.base_url` 新属性改变了写作进度身份，在途任务的草稿与核验进度失效（叠加 SUPPORT_POLICY 与提示词变更） | BE-ORCH-07 |
| Batch 1A（测试 `test_p1_3`）：“无契约回退跳过复核并落 needs_review” | 判定条件过宽：修剪型正文和任一单元不支持也落待复核且不可修订，违背“放宽、标注后交付” | BE-ORCH-01、BE-ORCH-02 |
| 调度器注释：“不能静默丢弃…少数失败标注后交付” | 新增的瞬时异常整步让出使持续失败最终导致任务失败，注释与行为矛盾 | BE-ORCH-05 |
| 计划验证记录：“相关测试全部通过” | 全量回归中 `test_reliability.py` 两项（单步失败隔离后应 `done`）与 `test_pipeline_design.py` 一项在工作区失败，HEAD 下通过 | BE-ORCH-REG-01、BE-ORCH-REG-02 |

核对后确认属实的自述：SSE 新建任务 `prime_sequence`（`test_p0_2` 覆盖）、`hub_cursor` 与持久游标分离、`brave_api_key` 进入可编辑/密钥字段、`preflight` 的 `model_ready`/`search_ready` 输出（内置检索源无 Key 由“警告后运行时失败”改为提交时 422，这是更早暴露的正确行为）、`Retry-After` 夹紧与 HTTP-date、`claim_attempts` 重置与时区换算、`SecretCipher.is_encrypted()`、`research_continuation` 补拷 `attachment_originals`、Coordinator 不再重复包裹全局规则、迁移 0046（幂等、可降级、SQLite/PG 均可，旧行 `NULL` 由 `or []` 兼容）。

---

## 6. 建议的修复顺序

| 批次 | 包含 ID | 涉及文件 | 可否与其他批次并行 |
|---|---|---|---|
| 1 | BE-ORCH-01、BE-ORCH-02、BE-ORCH-REG-01 | `deep_research/agents/synthesizer.py`、`deep_research/agents/plan_executor.py`、`deep_research/orchestrator.py`（终态核验与 completion 段）、`deep_research/workbench/completion.py`、`tests/test_wave1a_orchestration_and_config.py` | 可与批次 2、4 并行；与批次 3、5 在 `orchestrator.py`、测试文件上交叉，需在批次 1 合入后变基，或约定只改各自函数。批次完成判据包含 `tests/test_reliability.py` 全部通过 |
| 1b | BE-ORCH-REG-02（需用户确认） | `tests/test_pipeline_design.py` | 可与任意批次并行；如提示词路报告修改 `reflector.py::_digest`，排在其后 |
| 2 | BE-ORCH-03、BE-ORCH-04、BE-ORCH-09、BE-ORCH-11、BE-ORCH-12 | `deep_research/catalog/model_pool.py`、`deep_research/provider_limits.py`、`deep_research/tools/key_health.py`、`deep_research/http/user_text.py`、`tests/test_model_key_pool.py`、`tests/test_provider_limits.py` | 可与批次 1、3、4 并行（文件不交叉；`http/user_text.py` 若批次 5 也改则顺序合并） |
| 3 | BE-ORCH-05、BE-ORCH-06 | `deep_research/scheduler.py`、`deep_research/agents/researcher.py`、`deep_research/agents/base.py`、`deep_research/workbench/extraction_progress.py`、`deep_research/orchestrator.py`（仅 `RunContext` 构造与 `_research_dag` 传参）、`tests/test_wave1a_orchestration_and_config.py` | 可与批次 2、4 并行；与批次 1 在 `orchestrator.py`/测试文件上有小交叉，建议批次 1 先合 |
| 4 | BE-ORCH-07、BE-ORCH-08 | `deep_research/workbench/writing_progress.py`、`deep_research/orchestrator.py`（仅 `create_initial_execution`、`_LazyOwnedLLM`）、`deep_research/http/auth.py`（或 `api.py`）、`docs/RELEASE.md`、`tests/test_writing_progress.py`、`tests/test_wave1a_orchestration_and_config.py` | 可与批次 2 并行；`orchestrator.py` 改动点与批次 1、3 不重叠，但同文件需顺序合并；`http/auth.py` 需与 API 路报告协调 |
| 5 | BE-ORCH-10、BE-ORCH-13 | `deep_research/catalog_api.py`、`deep_research/catalog/model_pool.py`、`deep_research/catalog/repository.py`、`deep_research/http/user_text.py`、`frontend/src/api/schema.d.ts`（仅生成）、`tests/test_catalog_api.py`、`tests/test_model_key_pool.py`、`tests/test_deep_audit_backend_fixes.py` | 不可与批次 2 并行（`model_pool.py` 依赖 BE-ORCH-04 的 `_order()`），须在批次 2 合入后进行；可与批次 1、3、4 并行 |

每个批次完成后统一执行：

```
python -m ruff check deep_research tests
python -m mypy deep_research
python -m pytest -q -p no:cacheprovider tests/test_wave1a_orchestration_and_config.py tests/test_model_key_pool.py tests/test_deep_audit_backend_fixes.py
```

全部批次完成后，由主进程跑一次 `python -m pytest -q -m "not pg"`。若 rtk 把 pytest 输出压成“No tests collected”，改用 `rtk bypass python -m pytest ...`。
