# 02 · 后端 PDF 精读 / 整页翻译 / 精读问答 / 资料库审查（Wave 1B + QA）

审查日期：2026-12-06　审查方式：只读，对比 `HEAD`（10242e4）与工作区未提交改动
报告前缀：`BE-READ-`

---

## 1. 范围与方法

### 1.1 审查文件

| 类别 | 文件 |
|---|---|
| 版面 / 翻译 | `deep_research/workbench/translation_page.py`（+980）、`reader_translation.py`（253→675 行）、`reader_api.py` |
| 精读问答 | `qa_reader_focus.py`、`qa_direct.py`、`qa_api.py`、`qa.py`、`qa_jobs.py`、`qa_store.py`、`attachments.py`、`reader.py`（只读核对） |
| 资料库 | `deep_research/library/api.py`、`ingestion.py`、`office.py`、`repository.py`、`search.py` |
| 检索工具 | `deep_research/tools/arxiv_fulltext.py`、`arxiv_search.py`、`oa_pdf_fulltext.py`、`openalex.py` |
| 相关 | `deep_research/api.py`（限流 `_admit_reader_*`）、`deep_research/http/auth.py`、`deep_research/catalog/model_pool.py`、`generation_policy.py` |
| 前端契约（只核对接口） | `frontend/src/api/client.ts`、`schema.d.ts`、`components/ReaderTranslationPane.tsx`、`UploadedPdfReader.tsx`、`PdfWordLookup.tsx`、`PdfRegionCrop.tsx`、`pages/ReaderPage.tsx` |

说明：工作区里的整页翻译代码是三批改动叠在一起的结果（12-02 退役 → 12-04「方案 B」重做 → 12-06 Gemini Wave 1B），三批都没有提交。本报告按要求一律对照 `HEAD` 判断，不再区分出自哪一批。

### 1.2 运行的测试（全部通过）

```
python -m pytest -q -p no:cacheprovider tests/test_wave1b_reader_layout_and_translation.py tests/test_pdf_reader_lookup.py \
  tests/test_uploaded_reader.py tests/test_paper_reader.py tests/test_run_attachment_ownership.py tests/test_qa_reader_focus.py \
  tests/test_qa_direct.py tests/test_research_library.py tests/test_wave2b_writing_triangle_and_qa.py      -> 120 passed
python -m pytest -q -p no:cacheprovider tests/test_library_fetch.py tests/test_library_import_failures.py \
  tests/test_library_task_paths.py tests/test_arxiv_fulltext.py tests/test_oa_pdf_fulltext.py             -> 84 passed
```

### 1.3 探针（位于 `D:\Cursor-edit\Project_test\_review_tmp\`）

| 探针 | 结论 |
|---|---|
| `probe_rotation.py` | 旋转 90/180/270 页的归一化坐标错误（BE-READ-04）；cropbox 偏移本身正确 |
| `probe_table_swallow.py` / `probe_table_swallow2.py` | 表格扩张把下方小节标题和双栏正文吞进 verbatim 表格块（BE-READ-03）；句首 "Table 2 shows" 被判成 caption（BE-READ-09） |
| `probe_single_column.py` + 内联探针 | 单栏论文的段落末行、公式后的 "where" 被拆成独立块（BE-READ-02） |
| `test_probe_translation.py`（用 `-c pyproject.toml --rootdir=.` 跑） | 篡改数字、英文原样回显、编号错位都会 200 并写入缓存（BE-READ-01）；密集页串行 4 次调用（BE-READ-05）；force 重试绕过在途去重，模型调用翻倍（BE-READ-05）；部分失败后重试会把已译批次再计费一遍（BE-READ-06）；缓存命中也消耗限流额度（BE-READ-07） |
| `probe_page_blocks_compat.py` | 用 HEAD 版 `page_blocks()` 与新版对比 6 组夹具 11 页，`layout_digest` **全部相同**：旧问答与旧阅读器标签页的兼容性没有被破坏 |
| `probe_vector_perf.py` | 3000 个矢量图元的页面版面解析耗时 0.19 s，没有性能问题 |

复现命令：

```
cd D:\Cursor-edit\Project_test\deep-research-agent
set PYTHONPATH=.
python -m pytest -q -s -p no:cacheprovider -c pyproject.toml --rootdir=. ..\_review_tmp\test_probe_translation.py
python ..\_review_tmp\probe_rotation.py
python ..\_review_tmp\probe_table_swallow2.py
python ..\_review_tmp\probe_single_column.py
```

---

## 2. 总体结论

1. 契约层面基本正确：后端路由、DTO 与前端新组件一一对应，没有残留的死接口；源文件哈希校验（409）、run 和上传的归属（404）、只读 reader 角色拦截（403）都生效。资料库的归属判定与 HEAD 语义一致，没有越权读取的路径。
2. 唯一的 P0 是安全硬门回归。HEAD 的页译对数字、公式、引用做了遮蔽，并核对每个块里的锚点；新实现删掉了这一步，「完整性门」只检查每块是否非空。结果是模型改数字、原样回显英文、把编号对错，都会作为成功结果返回并缓存，直接触及「无依据数值」硬门。
3. 版面解析有三处会实际伤害阅读体验的缺陷，均已用探针确认：
   - 单栏论文（Optics Express、Optica 等）每段末行和公式后的 "where" 被拆成碎片单独翻译；
   - 表格扩张会链式吞掉相邻的标题和双栏正文；
   - 旋转页的坐标框整体错位，左右联动和图表裁切都会对不上。
4. 性能与计费：批次串行执行，且没有整页时限。常见密集页要 4 次调用，按真实延迟估算会超过前端 105 s 超时。而前端的「重试」按钮带 `force=true`，绕过在途去重，同一页被重复计费。
5. Gemini 自述的「cropbox 原点修正」「资料库当前问题词项优先」在真实调用路径上基本是空操作（详见第 7 节）。被删的 `tests/test_reader_translation.py` 中，数值保真、不写入 run、上传页译归属、页译配额独立这几项没有任何新测试覆盖。

---

## 3. 问题清单总表

| ID | 级别 | 标题 | 文件 | 置信度 |
|---|---|---|---|---|
| BE-READ-01 | P0 | 页译完整性门只查非空：篡改数字、英文回显、编号错位都会 200 并缓存（数值保真硬门回归） | workbench/reader_translation.py | CONFIRMED |
| BE-READ-02 | P1 | 单栏版式下段落末行、公式后连接词被拆成独立块 | workbench/translation_page.py | CONFIRMED |
| BE-READ-03 | P1 | 表格行扩张链式吞并相邻小节标题与双栏正文，导致漏译 | workbench/translation_page.py | CONFIRMED |
| BE-READ-04 | P1 | 旋转页按未旋转坐标解析却按旋转后尺寸归一化，坐标框与栏判定全错 | workbench/translation_page.py | CONFIRMED |
| BE-READ-05 | P1 | 批次串行、无整页时限，超过前端 105 s；错误重试带 force 绕过在途去重，重复计费 | reader_translation.py、前端 ReaderTranslationPane.tsx / client.ts | CONFIRMED |
| BE-READ-06 | P2 | 部分批次失败后整页重来，已成功批次被重复计费 | reader_translation.py | CONFIRMED |
| BE-READ-07 | P2 | 页译限流在缓存命中前计数；限流 429 不带 Retry-After | reader_api.py、api.py | CONFIRMED |
| BE-READ-08 | P2 | 页译没有按用户的并发上限（HEAD 有），翻页后后台任务仍继续计费 | reader_translation.py | CONFIRMED（代码） |
| BE-READ-09 | P2 | 句首 "Table 2 shows / Figure 3 compares" 的正文被判成 caption | translation_page.py | CONFIRMED |
| BE-READ-10 | P2 | 图表块 / 纯图页的精读问答冻结的是坐标占位文本，问答缺依据；hint 把图表块称为「第 N 段」 | qa_reader_focus.py | CONFIRMED（代码） |
| BE-READ-11 | P2 | 资料库检索「当前问题词项优先」在问答实际路径中不生效 | library/search.py、qa_direct.py | CONFIRMED（代码） |
| BE-READ-12 | P2 | 被删测试覆盖缺口（数值保真、不写 run、上传页译归属、页译配额） | tests/ | CONFIRMED |
| BE-READ-13 | P3 | 杂项：同步哈希阻塞事件循环、冗余表达式、私有属性改写、续答 include_web 不一致、区间角标未清洗、SSE 429 未带 retryAfterSeconds 等 | 多处 | CONFIRMED / PLAUSIBLE |

---

## 4. 详细条目

### BE-READ-01 · P0 · 页译完整性门只查非空（数值保真硬门回归）

**位置**
- `deep_research/workbench/reader_translation.py:592-626`（`_translate_batch` 的完整性判断）
- `reader_translation.py:633-638`（`_run` 的「Iron-law check」）
- `reader_translation.py:49-62`（提示词）

**现象与证据**

新的完整性判断只看译文是否为空：

```python
if any(b.index not in batch_map or not batch_map[b.index].strip() for b in batch):
    raise _bad_page_output()
```

HEAD 版（`git show HEAD:deep_research/workbench/reader_translation.py`）有三道防线，新代码全部删除：
1. `_mask()` 把数字、单位、公式、`[12]`、DOI、URL 替换成 `⟦Pn⟧`，模型看不到原值；
2. 要求每块的令牌多重集与原文一致，且禁止出现新的阿拉伯数字；
3. 实质性英文段落的译文不能全无中文。

探针 `test_probe_numbers_tampered_and_english_echo_accepted` 的结果：
- 把所有数字改成 9：`"Table 1."` 变成 `"表 9."`，返回 200 并缓存；
- 原样回显英文：5 个块全部通过；
- 把译文循环错位一格：5 个块错配全部通过。

**对用户的影响**
- 用户在右栏读到「PSNR 93.1 dB」，原文实际是 39.1 dB。这类数字会被摘抄进笔记，或通过「就这段提问」带入问答。`selected_translation` 虽然只作注释，用户本人却会被误导。
- 模型偷懒原样返回英文时，界面显示为「已翻译」，而且被缓存，重开也看不到中文。
- 编号错位时，左侧框高亮的是另一段的译文，表现为「选段对不上原文」。

**根因**：方案 B 把翻译单元改成版面块后，没有把旧的锚点保真逻辑迁移过来。完整性被简化成「每个 index 都有非空字符串」。

**修复方案**（文件 `deep_research/workbench/reader_translation.py`）
1. 新增纯函数 `_fidelity_check(source: str, translated: str) -> tuple[list[str], list[str]]`，返回 `(hard, soft)` 两组问题：
   - 先归一化：`unicodedata.normalize("NFKC", s)`；`−`、`–` 统一为 `-`；去掉千分位逗号。
   - 数字令牌 `_NUM = re.compile(r"\d+(?:\.\d+)?")`，用 `Counter` 比较：
     - 硬错误：`Counter(tr) - Counter(src)` 非空，即译文出现原文没有的数字（无依据数值）；
     - 软问题：`Counter(src) - Counter(tr)` 非空，即原文数字在译文中缺失。例如 "3D" 译成「三维」属于合理情形，所以只算软问题。
   - 引用角标 `\[\d+(?:\s*[,–-]\s*\d+)*\]`：原文有、译文缺，记为软问题。
   - 未翻译：去掉 `$...$` 后原文有不少于 4 个拉丁词（`[A-Za-z]{2,}`），而译文没有 `[\u3400-\u9fff]`，记为硬错误（属于残缺译文）。
2. 在 `_translate_batch` 中，`batch_map` 生成后对每块执行 `_fidelity_check`，把硬错误块、软问题块和缺失块一起放进 `missing` 修复集合，沿用现有的单次有界补译。补译时给每块附加 `"keep": [必须原样保留的数字/角标]` 字段，并在系统提示中加一条「不得新增、删除或改写任何阿拉伯数字与 [n] 角标」。
3. 补译后：
   - 仍有硬错误的块：`raise _bad_page_output()`，消息改为「译文与原文数值或内容不一致，未显示不可靠译文，请重试。」，维持 502。
   - 仍有软问题的块：照常交付，但在块上标注（见第 4 步）。这符合「放宽、标注后交付」的偏好。
4. DTO：`ReaderTranslatedBlock` 新增 `fidelity_note: str | None = None`，例如「原文数值 2D、[12] 未在译文中逐字出现，请对照原文」。然后执行 `cd frontend && npm run api:generate` 重新生成 `schema.d.ts`。前端是否展示由前端审查决定，字段可选，不影响现有渲染。
5. 修复范围的上限（`len(missing) <= max(3, len(batch)//2)`）保留。超出上限且存在硬错误时直接 502，不放宽。

```python
hard_bad, soft_bad = {}, {}
for b in batch:
    if b.index in batch_map:
        hard, soft = _fidelity_check(b.text, batch_map[b.index])
        if hard: hard_bad[b.index] = hard; batch_map.pop(b.index)
        elif soft: soft_bad[b.index] = soft
missing = [b for b in batch if b.index not in batch_map or b.index in soft_bad]
# ...沿用补译；补译结果再次 _fidelity_check；硬错误残留 -> 502；软问题残留 -> notes[b.index]
```

**预期效果**
- 篡改数字、回显英文：先触发 1 次定向补译，补译后仍不合格则返回 502 `reader_translation_incomplete`，不写缓存。
- 正常意译（例如 "3D" → 「三维」）：返回 200，块上带 `fidelity_note`。
- 编号错位：错配的块数字通常不一致，会被硬错误拦下。

**验证方法**：新增 `tests/test_reader_translation_fidelity.py`，覆盖以下用例：
- `test_fabricated_digits_trigger_repair_then_502`
- `test_english_echo_is_incomplete_502`
- `test_missing_digit_like_3d_is_delivered_with_note`
- `test_swapped_indices_with_different_numbers_rejected`
- `test_repair_payload_carries_keep_anchors`

运行命令：`python -m pytest -q -p no:cacheprovider tests/test_reader_translation_fidelity.py tests/test_wave1b_reader_layout_and_translation.py tests/test_pdf_reader_lookup.py`

**依赖与风险**
- 软问题如果过多，标注会显得啰嗦。可以只对数字或角标缺失标注，「三维」类常见词另设豁免表（`2D/3D/4D`）。
- DTO 变更需要重新生成 schema。
- 现有测试 `test_capacity_batching_targeted_missing_repair_and_strict_502_gate` 用的假译文不含数字，不受影响。但 `test_page_translation_api_binds_source_caches_and_preserves_visual_blocks` 的假译文是 `f"译文({kind}): {text[:24]}"`，会截断数字。若截断恰好丢掉原文的部分数字，只会产生软问题，不改变 200 的结论。需复跑确认。

**改动范围**
- 修改 `deep_research/workbench/reader_translation.py`
- 新增 `tests/test_reader_translation_fidelity.py`
- 修改 `frontend/src/api/schema.d.ts`（仅由 `npm run api:generate` 生成）

**前置依赖**：无

**完成判据**
- [ ] `tests/test_reader_translation_fidelity.py` 中 5 个用例全部通过
- [ ] 探针 `test_probe_numbers_tampered_and_english_echo_accepted` 中三个 `assert tampered/echoed/mism` 改为「返回 502 / TranslationError」后通过
- [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave1b_reader_layout_and_translation.py tests/test_pdf_reader_lookup.py` 全部通过
- [ ] `cd frontend && npm run api:check` 通过
- [ ] `python -m mypy deep_research` 与 `python -m ruff check deep_research tests` 无新增错误

**工作量**：M

---

### BE-READ-02 · P1 · 单栏版式段落末行与公式后连接词被拆块

**位置**
- `deep_research/workbench/translation_page.py:1116-1118`（`same_col` 判断）
- `translation_page.py:880`（`_merge_orphan_formula_connectors` 的栏判断）
- `translation_page.py:457-461`（`_column_for`）

**现象与证据**：`_column_for` 规定，跨过中线的框为 `full`，否则按中心点判为 `left` 或 `right`。单栏论文的满行属于 `full`，段落末行（短行）和 "where" 属于 `left`。合并条件要求两者栏位相同，于是：

```
probe_single_column.py:
#0 prose full 'Coded aperture ... channels together.'
#1 prose full 'Reconstruction is ill-posed.'          <- 上一段末行被拆出
内联探针:
2 prose full 'where'                                   <- 未并入下一段
3 prose full 'Phi denotes ... jointly, and'
4 prose full 'n denotes the measurement noise.'        <- 段尾又被拆出
```

`tests/test_wave1b_reader_layout_and_translation.py::test_orphan_post_formula_connector_merges_into_following_prose` 之所以通过，是因为夹具里的下一行恰好没有跨过中线加 12 pt（`312`），测试只覆盖了表面情形。

**对用户的影响**：高光谱计算成像领域大量文献是单栏排版（Optics Express、Optica、JOSA、SPIE 会议稿等）。这类论文每段都会被拆成「主体 + 末行碎片」，碎片单独送去翻译，结果出现「其中」「并且」「n 表示测量噪声。」这样的孤立译段；右栏视觉破碎，句子在中途断开，译文质量明显下降。

**根因**：「同栏」只按水平几何判断，没有区分「当前垂直带是单栏还是双栏」。

**修复方案**（文件 `translation_page.py`）
1. 新增辅助函数：

```python
def _two_column_band(line: PdfLine, lines: list[PdfLine], width: float) -> bool:
    """该行所在垂直带是否存在左右两栏并列的证据（复用 _ordered.finish 的判据）。"""
    mid = width / 2
    tol = max(line.size, 8.0) * 1.5
    near = [o for o in lines if abs(o.baseline - line.baseline) <= tol]
    left = [o for o in near if o.box[2] <= mid]
    right = [o for o in near if o.box[0] >= mid]
    return bool(left and right)

def _same_flow(prev_box, line, width, lines) -> bool:
    a, b = _column_for(prev_box, width), _column_for(line.box, width)
    if a == b:
        return True
    if "full" not in {a, b}:
        return False
    return not _two_column_band(line, lines, width)
```

2. `page_layout_blocks` 第 1116 行改为 `same_col = _same_flow(prev_block.raw_box, line, width, remaining_lines)`。现有的 `para_left` 缩进、`v_gap`、字号条件保留不变，它们足以防止误并。
3. `_merge_orphan_formula_connectors` 增加参数 `lines: list[PdfLine]`，第 880 行改用 `_same_flow(cur.raw_box, nxt.lines[0], width, lines)`。调用处（第 1180 行）传入 `remaining_lines`。
4. 只改 `page_layout_blocks` 系列，不改 `page_blocks` / `_blocks`，以保持旧 `layout_digest` 兼容。

**预期效果**：单栏段落合成一个块，"where" 并入后句，右栏每段对应一条完整译文。双栏页面的行为不变，现有双栏测试继续通过。

**验证方法**
- 在 `tests/test_wave1b_reader_layout_and_translation.py` 中新增：
  - `test_single_column_short_last_line_stays_in_paragraph`（复刻 `probe_single_column.py`）
  - `test_single_column_where_connector_merges_with_full_width_line`（复刻内联探针，612 宽、下一行跨中线）
  - `test_full_width_abstract_not_merged_into_two_column_body`（全宽摘要下面紧接双栏正文时不合并）
- 运行：`python -m pytest -q -p no:cacheprovider tests/test_wave1b_reader_layout_and_translation.py tests/test_pdf_reader_lookup.py`

**依赖与风险**：版面块数量变化会改变 `layout_digest`。页译缓存在内存中，不受影响；已打开的标签页提问会收到 409「请刷新」，属于预期。冻结的问答快照不受影响。需与 BE-READ-03、04、09 在同一批次修改，以减少 digest 反复变化。

**改动范围**
- 修改 `deep_research/workbench/translation_page.py`
- 修改 `tests/test_wave1b_reader_layout_and_translation.py`

**前置依赖**：无

**完成判据**
- [ ] 新增的 3 个测试通过
- [ ] `probe_single_column.py` 输出两段，各 1 个 prose 块；内联探针中 "where" 与后续两行合为 1 个块
- [ ] `tests/test_pdf_reader_lookup.py::test_two_column_reading_order_and_standalone_formula`、`test_page_layout_blocks_extracts_spatial_structure_with_normalized_boxes` 仍然通过
- [ ] `probe_page_blocks_compat.py` 仍然全部 SAME（未动 legacy）

**工作量**：M

---

### BE-READ-03 · P1 · 表格行扩张链式吞并相邻标题与双栏正文

**位置**：`deep_research/workbench/translation_page.py:665-694`（`_detect_table_indices` 的扩张循环）

**现象与证据**：只要已有 2 行被判为表格（`raw_table`），所有满足以下条件的行都会被并入表格，而且循环迭代，新并入的行又能继续拉入下一行：长度 ≤ 65 字符、不以 `。;` 结尾、不是「以句点结尾且 ≥5 个词」、与任一表格行基线距离 ≤ max(24, 2.6×字号)、水平重叠。双栏论文的正文行通常是 45–60 字符，中间行不以句点结尾，于是被整段吞掉：

```
probe_table_swallow2.py（heading_between=True）:
#1 table left verbatim=True :: 'Method\nPSNR ... 0.972\n4.3 Ablation Study\nAs shown above, the proposed unfolding network\nconsistently outperforms prior model-based ...'
#2 prose left :: 'which makes it suitable for practical deployment.'   <- 段尾孤行
```

**对用户的影响**：结果表下方的小节标题和整段分析不翻译，因为 table 属于 verbatim，不送模型；右栏只显示一张表格裁图，裁图把正文也框了进去；只剩最后一行作为孤句被翻译。结果分析恰恰是读者最关心的部分。

**根因**：扩张条件缺少「像单元格」的约束，判断依据是固定的 24 pt，而不是表格的实际行距，并且允许从扩张出的行继续扩张。

**修复方案**（`_detect_table_indices`）
1. 记录种子：`seeds = set(raw_table)`，扩张时只与种子行和已确认像单元格的行比较。
2. 候选行必须同时满足：
   - `_cell(line)` 成立（≤60 字符、不以 `。;:.` 结尾）；
   - 拉丁词数（`[A-Za-z]{3,}`）≤ 3，或者含数字，或者 `line.column_gaps` 为真；
   - 不匹配 `_NUMBERED_HEADING` 或 `_CANONICAL_HEADING`，不是加粗且字号 ≥ 正文字号的行。
3. 距离阈值改为表格行距：`pitch` 取种子行相邻基线差的中位数（缺失时用 `line.size*1.4`），阈值 `max(pitch * 1.6, line.size * 1.8)`，替代 `max(24.0, line.size*2.6)`。
4. 保留迭代，但只有满足第 2 条的行才能进入集合，正文行不再能成为「跳板」。

```python
def _cell_like(line, body_size):
    t = line.text.strip()
    if not _cell(line) or _NUMBERED_HEADING.match(t) or _CANONICAL_HEADING.match(t):
        return False
    if line.bold and body_size and line.size >= body_size:
        return False
    return line.column_gaps or bool(re.search(r"\d", t)) or len(re.findall(r"[A-Za-z]{3,}", t)) <= 3
```

（`body_size` 需要从 `page_layout_blocks` 传入 `_detect_table_indices`。）

**预期效果**：表格块只包含表头和单元格；"4.3 Ablation Study" 识别为 heading，下面的段落成为完整的 prose 块并被翻译。

**验证方法**
- 新增 `tests/test_wave1b_reader_layout_and_translation.py::test_table_expansion_does_not_swallow_heading_or_two_column_prose`（复刻 `probe_table_swallow2.py`，同时断言表格文本不含 "Ablation"、"proposed"）。
- 回归 `test_dense_benchmark_table_exceeding_420_cells_is_not_rejected_while_dense_prose_is`：底部数值行仍要并入表格。

**依赖与风险**：表头是纯文字的表格（例如 "Method / Backbone / Params"）的表头行由 `_table_label` 识别，不依赖扩张，不受影响。纯文本描述型表格可能少并入几行，那些行会作为正文翻译，属于可接受的退化。改动会影响 digest，同 BE-READ-02。

**改动范围**
- 修改 `deep_research/workbench/translation_page.py`
- 修改 `tests/test_wave1b_reader_layout_and_translation.py`

**前置依赖**：无（建议与 BE-READ-02 同批）

**完成判据**
- [ ] 新测试通过，表格块文本中不含正文行
- [ ] `probe_table_swallow2.py` 中 "4.3 Ablation Study" 为 heading，段落为 1 个 prose 块
- [ ] `test_dense_benchmark_table_exceeding_420_cells_is_not_rejected_while_dense_prose_is` 通过
- [ ] `tests/test_pdf_reader_lookup.py::test_page_layout_blocks_extracts_spatial_structure_with_normalized_boxes` 通过

**工作量**：M

---

### BE-READ-04 · P1 · 旋转页坐标与栏判定错误

**位置**
- `deep_research/workbench/translation_page.py:222-261`（`_page_viewport`）
- `translation_page.py:921`、`:1203`（归一化）
- 前端 `frontend/src/components/PdfRegionCrop.tsx:77-84`（`getViewport` 使用页面自带的旋转）

**现象与证据**：PyMuPDF 1.28 的 `get_text("dict")` 无论页面是否旋转，都返回**未旋转、相对 cropbox** 的坐标；而 `_page_viewport` 在 `rect` 尺寸等于旋转后的 cropbox 时，返回旋转后的宽高（800×600）。

```
probe_rotation.py:
rot=0  get_text bbox=(65.6,65.0,147.2,84.3)  layout box=(0.08,0.0794,0.2487,0.1072)
rot=90 get_text bbox=(65.6,65.0,147.2,84.3)  layout 800x600 box=(0.06,0.1059,0.1865,0.143)   <- 错
rot=180 同 rot=0 的 box                                                                    <- 错（应翻转到右下）
```

用 `pymupdf.Rect(bbox) * page.rotation_matrix` 验证正确位置：rot=90 时应为 `(715.8,65.6,735.0,138.7)/800×600`，即 x≈0.895–0.919，位于页面右上，而后端给出的是左上。栏位判定也错，因为用 800 宽的中线去切 600 宽的文本。

cropbox 带偏移（`set_cropbox(30,40,…)`）的页面本身是对的：PyMuPDF 已经输出相对坐标。所以 Gemini 声称的「修正 cropbox 原点偏移」对真实 PDF 是空操作（见第 7 节）。

**对用户的影响**：补充材料、横版大表、横版图常是旋转页。在这些页上，左右联动框落在错误位置，`PdfRegionCrop` 裁出的公式、图表是空白或别处的内容；双栏判定失败后阅读顺序也会错乱。

**根因**：版面分析帧（未旋转）与归一化帧（旋转后）不一致。

**修复方案**（只改 `page_layout_blocks`，不动 `page_blocks`，以保持 legacy digest 兼容）
1. 新增 `_analysis_frame(target)`：返回 `(0.0, 0.0, float(target.cropbox.width), float(target.cropbox.height))`，即未旋转帧，宽高不交换。`rotation == 0` 时与 `_page_viewport` 结果一致，可以统一使用。
2. `page_layout_blocks` 中的 `width/height` 全部改用 `_analysis_frame`，包括 `_prose_rows`、`_ordered`、`_column_for`、`_extract_visual_regions`、`_detect_ruled_table_bands`、扫描页面积判定。
3. 归一化时：

```python
rot_m = target.rotation_matrix
disp_w, disp_h = float(target.rect.width), float(target.rect.height)
def _display_norm(raw, pad_x, pad_y):
    r = fitz.Rect(raw[0]-pad_x, raw[1]-pad_y, raw[2]+pad_x, raw[3]+pad_y) * rot_m
    r.normalize()
    return _norm_box((r.x0, r.y0, r.x1, r.y1), disp_w, disp_h)
```

   第 1203 行改为 `box=_display_norm(draft.raw_box, pad_x, pad_y)`，`PageLayout.width/height` 填 `disp_w/disp_h`。
4. `column` 字段保留未旋转帧下的阅读流语义（left/right 表示阅读顺序），并在 `LayoutBlock` 的 docstring 中注明。
5. 在测试中断言 `get_drawings()` 与 `get_image_info()` 在旋转页上同样返回未旋转坐标（PyMuPDF 1.28 的行为），防止升级后行为漂移。

**预期效果**：rot=90、180、270 以及带 crop 的旋转页，归一化框与 PDF.js 旋转后的视口一致，联动框和裁图对位正确。

**验证方法**
- 新增 `tests/test_wave1b_reader_layout_and_translation.py::test_rotated_pages_map_boxes_into_displayed_frame`：参数化 rot ∈ {0,90,180,270} 和是否带 crop，期望值由 `Rect(get_text bbox) * rotation_matrix / rect` 计算，容差 0.01。
- 新增 `test_rotated_two_column_page_keeps_column_order`。

**依赖与风险**：只影响旋转页的 digest。`page_blocks` 在旋转页上同样用了错误宽度，但它只服务旧兼容和页范围问答的文本拼接，不涉及坐标，**刻意不改**。

**改动范围**
- 修改 `deep_research/workbench/translation_page.py`
- 修改 `tests/test_wave1b_reader_layout_and_translation.py`

**前置依赖**：无（建议与 BE-READ-02、03、09 同批）

**完成判据**
- [ ] 参数化旋转测试全部通过
- [ ] `probe_rotation.py` 中 rot=90 的 heading box 的 x0 ≥ 0.85
- [ ] `test_cropbox_with_bleed_margins_aligns_normalized_coordinates` 仍然通过
- [ ] `probe_page_blocks_compat.py` 全部 SAME

**工作量**：M

---

### BE-READ-05 · P1 · 批次串行无整页时限，前端超时；错误重试带 force 导致重复计费

**位置**
- `reader_translation.py:41-42`（批大小）、`:628-631`（串行循环）、`:551-555`与`:662-666`（force 不登记也不加入在途任务）
- `frontend/src/api/client.ts:1549-1561`（超时 `105_000`）
- `frontend/src/components/ReaderTranslationPane.tsx:727`、`:788`（错误态「重试」按钮传 `{ force: true }`）

**现象与证据**
- 探针 `test_probe_dense_page_batches_sequential`：36 个可译块、7335 字符，分成 4 批，`peak_concurrency=1`。真实推理模型单次 20–60 s，整页需要 80–240 s，而前端 105 s 就超时。后端单次调用上限 90 s（`_READER_PAGE_MAX_TIMEOUT_SECONDS`），没有整页总时限。
- 单次调用超时时（`TimeoutError` 落入通用 `except Exception`，返回 502 model_error），不像截断那样拆批重试。
- 探针 `test_probe_force_bypasses_inflight_and_double_bills`：首个请求还在途时，用户看到超时，点「重试第 N 页」，前端发出 `force=true`，后端不检查在途任务，重新开一轮，模型调用数为 2。

**对用户的影响**：密集页经常显示「请求超时」，用户点重试又从头开始，等待更久，计费翻倍；后台的首个任务完成后虽然写入了缓存，前端却因 `force` 不读缓存而得不到它。

**根因**：「分批」只解决了输出长度问题，没有并行；`force` 的语义是「跳过缓存」，前端却把它当成「普通重试」使用；前后端时限没有对齐。

**修复方案**
1. 后端并行批次（`reader_translation.py`）：

```python
_PAGE_BATCH_MAX_CHARS = 2_400          # 调小，单次更快
_PAGE_BATCH_CONCURRENCY = 3
_READER_PAGE_TOTAL_SECONDS = 180.0

async def _run():
    sem = asyncio.Semaphore(_PAGE_BATCH_CONCURRENCY)
    async def one(batch):
        async with sem:
            return await _translate_batch(batch)
    async with asyncio.timeout(_READER_PAGE_TOTAL_SECONDS):
        results = await asyncio.gather(*(one(b) for b in batches), return_exceptions=True)
    errors = [r for r in results if isinstance(r, BaseException)]
    if errors:
        raise errors[0]          # 成功批次已由 BE-READ-06 的批级缓存保存
    ...
```

   总时限触发时抛出 `TranslationError(504, "reader_translation_timeout", "本页翻译耗时过长，已保存已完成部分，请稍后重试。")`。
2. 单次超时拆批：在 `_complete` 的 `except Exception` 之前单独捕获 `TimeoutError`，生成 `_bad_page_output()` 并设置 `truncated=True`（复用拆批逻辑）。拆批时 `allow_split=False`，只拆一次。
3. force 语义（`translate_reader_page`）：在途检查不再依赖 `not body.force`，即只要同 key 有在途任务就加入它；`force` 只跳过 `_PAGE_CACHE` 读取。force 发起的任务同样登记到 `_PAGE_INFLIGHT`。
4. 前端：
   - `ReaderTranslationPane.tsx` 错误态的两个「重试」按钮改为 `requestTranslation(pageLocation)`，不传 force；错误结果不缓存，所以必然重新请求，并能加入后端在途任务。只有「重译」按钮（第 713 行）保留 `force: true`。
   - `client.ts` 中 `translateReaderPage` 的超时改为 `200_000`，大于后端总时限 180 s。

**预期效果**：4 批的页面延迟约降到原来的 1/2–1/3；前端不会先于后端超时；重试不重复计费（调用数 = 批数）。

**验证方法**
- 新增 `tests/test_wave1b_reader_layout_and_translation.py` 用例：
  - `test_batches_run_concurrently_bounded`：4 批时峰值并发为 3；
  - `test_force_joins_inflight_task`：调用数等于批数；
  - `test_batch_timeout_splits_once`；
  - `test_page_total_deadline_returns_504`（把 `_READER_PAGE_TOTAL_SECONDS` 调成 0.1）。
- 前端：`ReaderTranslationPane.test.tsx` 增加断言「错误态重试请求体 `force` 为 false」，运行 `cd frontend && npx vitest run src/components/ReaderTranslationPane.test.tsx`。

**依赖与风险**：并行会提高瞬时请求数，需配合 BE-READ-08 的每用户并发上限；供应商限流时依赖 ModelKeyPool 的 429 处理。前端改动需与前端审查（FE- 前缀）协调，避免重复修改同一处。

**改动范围**
- 修改 `deep_research/workbench/reader_translation.py`
- 修改 `tests/test_wave1b_reader_layout_and_translation.py`
- 修改 `frontend/src/components/ReaderTranslationPane.tsx`
- 修改 `frontend/src/components/ReaderTranslationPane.test.tsx`
- 修改 `frontend/src/api/client.ts`

**前置依赖**：BE-READ-06（批级缓存，保证并行失败时不丢已完成批次）

**完成判据**
- [ ] 4 个新增后端测试通过
- [ ] 探针 `test_probe_dense_page_batches_sequential` 中 `peak_concurrency` 大于 1
- [ ] 探针 `test_probe_force_bypasses_inflight_and_double_bills` 的调用数等于单页批数，不再翻倍
- [ ] 前端测试通过：错误态重试 `force=false`，「重译」`force=true`
- [ ] `cd frontend && npx tsc --noEmit` 通过

**工作量**：M

---

### BE-READ-06 · P2 · 部分批次失败后整页重来，重复计费

**位置**：`reader_translation.py:628-660`（只缓存整页结果）

**现象与证据**：探针 `test_probe_partial_failure_rebills_all_batches`：第 3 次调用遇到 429，整页失败；重试时 4 批全部重新调用（`first attempt calls=3, retry calls=4`）。

**对用户的影响**：高峰期遇到限流，每次重试都把已经翻好的批次再付一次费，等待时间也更长。

**根因**：缓存粒度是整页。

**修复方案**（`reader_translation.py`）
1. 新增 `_BATCH_CACHE: OrderedDict[tuple[str, str, int, str, str, str], dict[int, str]]`，容量 512，LRU。key 为 `(principal, sha, page, layout_digest, model_sig, batch_fp)`，其中 `batch_fp = sha256(json.dumps([[b.index, b.text] for b in batch]))`。
2. `_translate_batch` 开始时查批级缓存，命中直接返回（`force` 时跳过）；在通过完整性与保真校验（BE-READ-01）之后写入。
3. `clear_page_translation_cache()` 同时清空 `_BATCH_CACHE`。

**预期效果**：重试只补未完成的批次。

**验证方法**：新增 `test_retry_after_partial_failure_only_rebills_failed_batches`（复刻探针，断言重试调用数为 1–2，而不是 4）。

**依赖与风险**：批次划分必须确定，现有实现按块顺序和字符数切分，是确定的。注意 BE-READ-05 调整批大小后，旧缓存键自然失效。

**改动范围**
- 修改 `deep_research/workbench/reader_translation.py`
- 修改 `tests/test_wave1b_reader_layout_and_translation.py`

**前置依赖**：无

**完成判据**
- [ ] 新增测试通过
- [ ] 探针 `test_probe_partial_failure_rebills_all_batches` 的重试调用数小于 4

**工作量**：S

---

### BE-READ-07 · P2 · 限流在缓存命中前计数；限流 429 无 Retry-After

**位置**
- `deep_research/workbench/reader_api.py:70-73`（先 `admit` 再调用 `translate_reader_page`）
- `deep_research/api.py:818-823`（`_admit_reader_translate` 的 HTTPException 没有 headers）

**现象与证据**：探针 `test_probe_rate_limit_consumed_by_cache_hits`（限额 2 次/分钟）的状态序列为 `[(200, False), (200, True), (429, reader_translation_busy)]`，模型调用 1 次：第三次本该命中缓存，却被限流。HEAD 版只在 `translate()`（缓存未命中）内部计数。

**对用户的影响**：刷新页面、多标签页、前端缓存淘汰后回翻已译页，都会消耗 15 次/分钟的额度，导致「明明翻过的页也报繁忙」，自动跟页随之被暂停。429 没有 Retry-After，前端只能显示笼统的「稍后再试」。

**修复方案**
1. `translate_reader_page` 新增参数 `admit: Callable[[], Awaitable[None]] | None = None`，在「缓存未命中且没有可加入的在途任务」时、`asyncio.create_task(_run())` 之前执行 `await admit()`。没有可译块的页面不计数。
2. `reader_api._translate_pdf_page` 改为传入 `admit=(lambda: admit_fn(request)) if admit_fn else None`，删掉提前调用。`admit` 抛出的 HTTPException 直接透传。
3. `api.py` 的 `_admit_reader_translate` 和 `_admit_reader_lookup` 在 429 中加入 `headers={"Retry-After": str(int(limiter.window))}`。

**预期效果**：缓存命中不计数；限流响应带 Retry-After，前端显示「请等待约 60 秒」。

**验证方法**：新增 `tests/test_pdf_reader_lookup.py::test_translation_quota_counts_only_model_work`（限额 2：未命中、命中、命中三次全部 200，模型调用 1 次；第 3 个不同页面返回 429，且带 Retry-After）。

**依赖与风险**：无。

**改动范围**
- 修改 `deep_research/workbench/reader_translation.py`
- 修改 `deep_research/workbench/reader_api.py`
- 修改 `deep_research/api.py`
- 修改 `tests/test_pdf_reader_lookup.py`

**前置依赖**：无（与 BE-READ-05、06、08 同批，因为它们修改同一函数）

**完成判据**
- [ ] 新测试通过
- [ ] 探针 `test_probe_rate_limit_consumed_by_cache_hits` 改为期望三次全部 200 后通过
- [ ] 429 响应头包含 `Retry-After`

**工作量**：S

---

### BE-READ-08 · P2 · 页译没有每用户并发上限，翻页后后台任务继续计费

**位置**：`reader_translation.py:662-675`（`asyncio.shield`，任务与请求解耦）。HEAD 的 `TranslationPages.get` 有 `active` / `per_owner` 两个上限（`git show HEAD:deep_research/workbench/reader_translation.py` 末尾）。

**现象与证据**：前端切页时会 `abort` 上一页的请求（`ReaderTranslationPane.tsx:393`），但后端任务被 shield，会继续跑完并计费。新代码没有任何并发上限，只有 15 次/分钟的速率限制。用户打开自动跟页后快速翻 10 页，后台最多同时跑 10 页 × 多批次。

**对用户的影响**：费用与供应商限流压力上升，真正想看的当前页反而被限流挤占。

**修复方案**（`reader_translation.py`）
1. 常量 `_PAGE_ACTIVE_PER_OWNER = 2`，`_PAGE_ACTIVE_TOTAL = 16`。
2. 创建新任务前（在 BE-READ-07 的 `admit` 之前），统计 `_PAGE_INFLIGHT` 中 `key[0] == principal_id` 且未完成的任务数，达到上限时抛出 `TranslationError(429, "reader_translation_busy", "已有 2 页正在翻译，请稍候再翻下一页。")`，并设置 `retry_after = 10`。
3. 前端在 `fromAuto` 且收到 429 时会自动暂停跟页（已实现），无需改动。

**预期效果**：单个用户最多 2 页并行，翻过的页最多再完成 1–2 页就停止产生新的计费。

**验证方法**：新增 `test_per_owner_page_concurrency_cap`（第三个不同页面的并发请求返回 429；其他用户不受影响）。

**依赖与风险**：与 BE-READ-05 的批内并行叠加后，单用户瞬时最多 2×3 = 6 个调用，可以接受。

**改动范围**
- 修改 `deep_research/workbench/reader_translation.py`
- 修改 `tests/test_wave1b_reader_layout_and_translation.py`

**前置依赖**：无（与 BE-READ-05、06、07 同批）

**完成判据**
- [ ] 新测试通过
- [ ] `test_inflight_cancellation_preserves_deduplication_and_consumes_orphan_exceptions` 仍然通过

**工作量**：S

---

### BE-READ-09 · P2 · 句首 "Table 2 shows / Figure 3 compares" 被判成 caption

**位置**：`translation_page.py:377-381`（`_CAPTION_START` 允许编号后直接跟空白），使用点有 595、608、633、660、677、737、961、1090、1122 行。

**现象与证据**：`probe_table_swallow.py` 中 `'Table 2 shows that the proposed unfolding network …'` 被判为 caption；`probe_vector_perf.py` 中 `'Figure 3 compares …'` 也被判为 caption。

**对用户的影响**
- 正文按图注样式渲染。
- `qa_reader_focus._match_associated_caption` 可能把正文当作表格或图的图注，冻结进问答证据。
- 提示词要求 caption 保留「表 2.」前缀，会让正文译文生硬。
- 这类行还会被排除在表格和图的判断之外。

**修复方案**
1. 新增

```python
_CAPTION_PROSE = re.compile(
    r"^(?:fig(?:ure)?\.?|table|tab\.?|图|表)\s*(?:S?\d+[a-z]?|[IVXLC]+)\s+"
    r"(?:shows?|illustrates?|presents?|compares?|lists?|reports?|summari[sz]es?|demonstrates?|"
    r"depicts?|gives?|provides?|indicates?|displays?|contains?|plots?|reveals?|highlights?|"
    r"and|in|of|is|are|was|were)\b", re.I)

def _is_caption(text: str) -> bool:
    return bool(_CAPTION_START.match(text)) and not _CAPTION_PROSE.match(text)
```

2. 把 `page_layout_blocks` 相关函数中的 `_CAPTION_START.match(x)` 全部替换为 `_is_caption(x)`。`page_blocks` 不使用它，不受影响。

**预期效果**：正文句不再被当成图注；Springer 风格的 "Fig. 1 Overview of …" 仍然是 caption。

**验证方法**：新增参数化测试 `test_caption_detection_rejects_prose_verbs`：正例 "Fig. 1. X"、"Figure 2: X"、"Fig. 1 Overview of the system"、"TABLE I"；反例 "Table 2 shows that …"、"Figure 3 compares …"。

**依赖与风险**：影响 digest，与 BE-READ-02、03、04 同批。

**改动范围**
- 修改 `deep_research/workbench/translation_page.py`
- 修改 `tests/test_wave1b_reader_layout_and_translation.py`

**前置依赖**：无

**完成判据**
- [ ] 参数化测试通过
- [ ] `test_page_layout_blocks_extracts_spatial_structure_with_normalized_boxes` 仍然通过（"Fig. 1." 和 "Table 1." 仍为 caption）

**工作量**：S

---

### BE-READ-10 · P2 · 图表块问答冻结坐标占位文本；hint 把图表块称为「第 N 段」

**位置**
- `deep_research/workbench/qa_reader_focus.py:103-138`（`_focus_block_content` 的占位返回值）
- `qa_reader_focus.py:141-152`（`_focus_page_content` 纯图页的占位）
- `qa_reader_focus.py:55-64`（`hint()`）、`:230`（locator）

**现象与证据**：没有文字层标签和图注的图或表，冻结的 `Source.content` 是 `"[第 N 页图表区域（块 #k，版面坐标 0.12,0.30–0.55,0.62）：原图不含内嵌文字层标签]"`。这段文本作为本轮唯一的阅读范围证据交给模型。直答模式下，模型只能凭空描述图片；核验模式会落入「所选原页或原段还没有足以回答…」。`hint()` 和 locator 用 `paragraph_index + 1` 称作「第 N 段」，但在方案 B 中 index 是版面块序号，可能是图、表或公式。

**对用户的影响**：对一张图点「就这段提问」，结果答非所问或直接拒答；回答里出现「第 7 段」这样与界面「图表 #7」不一致的称呼。

**根因**：没有可读文本时没有降级策略，占位文本被当成证据。

**修复方案**（`qa_reader_focus.py`）
1. 图和表块的内容按以下顺序组装：匹配到的图注、图内标签、**同页正文中引用该图表编号的句子**。从图注里解析出 "Fig. 3"、"Table 2"，用正则 `(?:Fig(?:ure)?\.?|Table)\s*3\b` 在同页 prose 块中按句截取，最多 3 句。
2. 仍然完全没有文本时，**降级为整页内容**：返回 `_focus_page_content(layout)`，并在 Source.locator 中标注「第 N 页（所选图表无文字层，按整页作答）」。这样做的含义是放宽后标注交付，而不是 422。只有整页也没有文本时，才抛出 `TranslationError(422, "translation_no_text", "这页没有可读文字层，当前不支持图像内容问答。")`，不再冻结占位文本。
3. `ReaderQuestionContext.hint()` 在 `layout_sha256` 不为空时，把「第 k 段」改为「第 k 个版面块」；`freeze_reader_focus` 的 locator 同步修改。注意 `wire()` 不变，请求哈希与快照兼容不受影响。

**预期效果**：图表提问能拿到图注和正文里对该图的描述；纯图页明确提示不支持；称呼与界面一致。

**验证方法**
- 修改 `tests/test_wave1b_reader_layout_and_translation.py::test_qa_reader_focus_aligns_with_scheme_b_layout_and_pure_figure_pages`：纯图且无文本的页期望 422 或整页降级，不再断言占位文本。
- 新增 `test_figure_focus_includes_referencing_sentences`。
- 回归 `tests/test_qa_reader_focus.py`（快照兼容）。

**依赖与风险**：修改了现有测试的期望，需要在 PR 中说明是有意调整。

**改动范围**
- 修改 `deep_research/workbench/qa_reader_focus.py`
- 修改 `tests/test_wave1b_reader_layout_and_translation.py`

**前置依赖**：BE-READ-09（图注判定准确后，匹配才可靠）

**完成判据**
- [ ] 新测试与修改后的测试通过
- [ ] `python -m pytest -q -p no:cacheprovider tests/test_qa_reader_focus.py` 全部通过
- [ ] 冻结内容中不再出现「版面坐标」字样（grep 断言）

**工作量**：M

---

### BE-READ-11 · P2 · 资料库检索「当前问题词项优先」在问答实际路径中不生效

**位置**
- `deep_research/library/search.py:48-57`（只有出现 `【本轮问题】` 或 `本轮问题：` 标记时才拆分当前问题与历史）
- `deep_research/workbench/qa_direct.py:377`（`search_query = clean_query`，没有标记）

**现象与证据**：直答模式交给 `ProjectCorpusSearch.search()` 的是 `_clean_retrieval_query()` 的结果：当前问题加前 4 轮问题、首轮问题、记忆引文，用空格拼接，没有标记。于是 `_split_current_and_history` 返回 `(全文, "")`，历史词与当前词同权。核验模式中，资料库作为 backend 接收的是规划器生成的检索式，同样没有标记。只有 `paper_evidence.py:266` 的论文证据会带标记，而那条路径不走资料库。

**对用户的影响**：多轮对话中途换话题时，资料库仍然优先返回旧话题的片段。

**修复方案**
1. `qa_direct.py`：把 `_clean_retrieval_query` 拆成 `_retrieval_parts(question, history, memory) -> tuple[str, list[str]]`，返回 `(primary, history_snippets)`。
2. 当前代码把同一个查询交给 `MultiBackendSearch`。改为：
   - 网络检索 backend 仍使用 `" ".join([primary, *history_snippets])[:360]`；
   - `extra_search`（资料库）单独调用，查询为 `"\n".join(history_snippets) + "\n【本轮问题】" + primary`，触发 `search.py` 的加权；
   - 两路结果按原有 origins 逻辑合并。结构上把一次 `search.search(...)` 改成两次 `await`（可以 `asyncio.gather`）。
3. `search.py` 不需要修改。

**预期效果**：资料库排序明显偏向本轮问题的词项。

**验证方法**：新增 `tests/test_qa_direct.py::test_library_ranking_prefers_current_question_after_topic_switch`：资料库放两份文档，A 匹配历史话题，B 匹配本轮问题，断言 B 排在第一。

**依赖与风险**：需要确认 `thoughts` 里记录的 `queries` 同时写入两条查询，以便追溯。

**改动范围**
- 修改 `deep_research/workbench/qa_direct.py`
- 修改 `tests/test_qa_direct.py`

**前置依赖**：无

**完成判据**
- [ ] 新测试通过
- [ ] `python -m pytest -q -p no:cacheprovider tests/test_qa_direct.py tests/test_research_library.py` 全部通过

**工作量**：S

---

### BE-READ-12 · P2 · 被删测试的覆盖缺口

**位置**：被删除的 `tests/test_reader_translation.py`（HEAD，432 行），详见第 6 节对照表。

**现象与证据**：以下行为在新测试中**没有任何覆盖**：
- (a) 数值、公式、引用保真（`test_inline_quantities_and_equations_survive_changed_sentence_order`）；
- (b) 页译不改动 run（`assert (await repo.get_run(run)) == before`）；
- (c) 上传 PDF 页译的跨用户归属（BOB 用 ALICE 的 document_id 请求 `/api/reader/uploads/{id}/translation`，应返回 404）；
- (d) 页译配额与建任务配额相互独立（只覆盖了 lookup）；
- (e) 参考文献内容不送入模型（`"Smith" not in submitted`）。

**修复方案**：新增 `tests/test_reader_translation_contract.py`，包含：
- `test_upload_translation_is_owner_scoped`
- `test_translation_does_not_mutate_run`
- `test_translation_quota_independent_from_research_creation`
- `test_reference_and_formula_blocks_never_sent_to_model`（断言 payload 中没有 kind 为 reference 的块，且不含参考文献作者名）

(a) 由 BE-READ-01 的测试覆盖。

**预期效果**：恢复 HEAD 时期的安全回归网。

**验证方法**：`python -m pytest -q -p no:cacheprovider tests/test_reader_translation_contract.py`

**依赖与风险**：无。

**改动范围**
- 新增 `tests/test_reader_translation_contract.py`

**前置依赖**：BE-READ-07（配额测试依赖新的计数位置）

**完成判据**
- [ ] 4 个新测试全部通过
- [ ] 不修改任何业务代码即可通过（只补测试）

**工作量**：S

---

### BE-READ-13 · P3 · 杂项

| 子项 | 位置 | 说明 | 修法 |
|---|---|---|---|
| a | `reader_translation.py:509` | `check_source` 在事件循环上同步计算 SHA-256（HEAD 用 `run_blocking`），大 PDF 会阻塞其他请求约 100 ms | 改为 `await run_blocking(check_source, data, body.source_sha256)` |
| b | `translation_page.py:298`、`:915` | `max(MAX_PAGE_LINES * 8, _MAX_RAW_PAGE_LINES)` 两项相同，属冗余 | 改为 `_MAX_RAW_PAGE_LINES` |
| c | `reader_translation.py:157-188` | `_prepare_low_effort_llm` 直接改写 `ModelKeyPool._clients/_factory` 私有属性 | 在 `ModelKeyPool` 上新增公开方法 `with_reasoning_effort(effort) -> ModelKeyPool`（复制后设置），由 reader 调用 |
| d | `qa.py:385-410`、`:500-515` | 续答和修订路径调用 `_compose_answer` 时没有传 `include_web`，`is_open_evidence`（`qa.py:984`）只能从 origins 推断，首轮与续答的核验口径可能不同 | 把 `include_web` 写入 `QaRevisionState` 或 checkpoint，续答时传入 |
| e | `qa_direct.py:224-245` | `[1-3]`、`[14–16]` 区间角标不匹配 `replace_citations` 的正则，越界区间角标不会被清洗 | 在 `_sanitize_direct_citations` 前把区间展开为逗号列表，或单独处理区间正则 |
| f | `frontend/src/api/client.ts:1473-1480` | 问答 SSE 的 `event: error` 里有 `retry_after`，但没有写入 `ApiError.retryAfterSeconds`（HTTP 路径有）。后端「429 透传」在流式主路径只透传了文案 | 在 SSE 错误分支执行 `failure.retryAfterSeconds = parseRetryAfterSeconds(null, payload)`（属前端，可交 FE-） |
| g | `library/search.py:287-293` | `_chunk_url` 对无 scheme 的历史 `origin_url` 改为 `workspace.invalid`，旧问答 checkpoint 中的来源 URL 续答时可能对不上（PLAUSIBLE，概率低） | 无 scheme 但有路径时保持旧拼接方式，只对非法 scheme 回退 |

**改动范围**
- 修改 `deep_research/workbench/reader_translation.py`
- 修改 `deep_research/workbench/translation_page.py`
- 修改 `deep_research/catalog/model_pool.py`
- 修改 `deep_research/workbench/qa.py`
- 修改 `deep_research/workbench/qa_direct.py`
- 修改 `deep_research/library/search.py`
- 修改 `frontend/src/api/client.ts`（子项 f，可移交前端批次）
- 修改 `tests/test_qa_direct.py`、`tests/test_model_key_pool.py`

**前置依赖**：子项 a、c 依赖 BE-READ-05 所在批次完成（同文件）；其余无

**完成判据**
- [ ] a：grep `run_blocking(check_source` 命中
- [ ] c：`tests/test_model_key_pool.py` 新增 `test_with_reasoning_effort_does_not_mutate_original` 通过
- [ ] d：新增 `test_resume_keeps_open_evidence_policy` 通过
- [ ] e：新增 `test_out_of_range_citation_ranges_are_stripped` 通过
- [ ] `python -m ruff check deep_research tests` 与 `python -m mypy deep_research` 无新增错误

**工作量**：M（各子项均为 S）

---

## 5. 前后端契约核对表

| 端点 | 后端签名 / 返回 | 前端调用 | 是否一致 |
|---|---|---|---|
| `POST /api/reader/lookup` | `ReaderTermRequest{term≤120, context≤1600}` → `ReaderTermExplanation{term,lemma,pos,gloss,sentence}`；429 `reader_lookup_busy`（无 Retry-After）；502/503 | `explainReaderTerm`（`client.ts:1542`，60 s）；`PdfWordLookup.contextForSelection` 截断到 1600 | 一致（429 头缺失见 BE-READ-07） |
| `POST /api/runs/{run_id}/reader/{document_id}/translation` | `ReaderPageTranslateRequest{page 1..5000, source_sha256, force}` → `ReaderPageTranslation{page,total_pages,source_sha256,layout_digest,cached,blocks[{index,kind,column,box,text,translated,verbatim}]}`；401/403/404/409/422/429/502/503 | `translateReaderPage(runId, …)`（`client.ts:1550`，105 s） | 字段一致；**时限不一致**，force 被误用于错误重试（BE-READ-05） |
| `POST /api/reader/uploads/{document_id}/translation` | 同上，归属由 `read_uploaded_pdf(principal)` 校验，失败 404 | `translateReaderPage(null, …)` | 一致（缺测试，见 BE-READ-12） |
| `GET /api/runs/{run_id}/reader/{document_id}/pdf` | PDF 字节，`private, max-age=3600`，`Vary: Authorization, X-API-Key` | `fetchReaderPdf(runId, …)` | 一致 |
| `GET /api/reader/uploads/{document_id}/pdf` | PDF 字节，`no-store` | `fetchReaderPdf(null, …)`（不走持久缓存） | 一致 |
| `GET /api/runs/{run_id}/reader` | `RunReader`（未改动） | `getReader` | 一致 |
| `GET /api/runs/{run_id}/reader/{document_id}/passages` | `ReaderPassages`（未改动） | `getReaderPassages`（`ReaderTextView`） | 一致 |
| `POST /api/qa/conversations/{id}/messages`（及流式） | `AskRequest.reader_context: ReaderQuestionContext{document_id, source_sha256, layout_sha256?, page, paragraph_index?, selected_translation?}`；流式错误事件 `{status:429, retry_after, detail}` | `askQuestion(... readerContext)`；`ReaderPage.tsx:360-367` 传 `paragraph_index=block.index` 和 `layout_sha256=layout_digest` | 字段一致；SSE 的 `retry_after` 未写入 `retryAfterSeconds`（BE-READ-13f）；`frontend/src/lib/qaRequest.ts:98` 的请求指纹不含 `layout_sha256`（交前端审查确认） |
| 旧接口残留检查 | 后端已无 `TranslationPages`、`translate_blocks`、`ReaderTranslationRequest`、`admit_reader_translation` | 前端已无 `ReaderTranslationPanel`、`UploadedPaperReader`、`.paragraphs` 的引用 | 无死接口，前端也没有调用不存在的接口 |

---

## 6. 被删测试的覆盖缺口

| HEAD `tests/test_reader_translation.py` 用例 | 新去向 | 状态 |
|---|---|---|
| `test_two_column_reading_order_and_standalone_formula` | `test_pdf_reader_lookup.py:45` | 已迁移 |
| `test_pdf_mixed_fonts_in_one_physical_prose_line_keep_word_order_and_binding` | `test_pdf_reader_lookup.py:59` | 已迁移 |
| `test_adjacent_fragments_are_not_prose_without_layout_evidence` | `test_pdf_reader_lookup.py:171` | 已迁移 |
| `test_header_over_full_page_raster_and_character_capacity` | `test_pdf_reader_lookup.py:200` | 已迁移 |
| `test_http_source_binding_permissions_no_preflight_spend_and_result_reuse` | `test_pdf_reader_lookup.py:472`（401/403/404/409、缓存复用） | **部分**：缺「不写入 run」「参考文献不送模型」，见 BE-READ-12 |
| `test_translation_quota_and_research_creation_are_independent` | 只覆盖 lookup（`test_pdf_reader_lookup.py:138`） | **缺失**（页译配额），见 BE-READ-12 |
| `test_incomplete_output_not_displayed_or_replayed` | wave1b `test_capacity_batching_targeted_missing_repair_and_strict_502_gate` | 已覆盖（仅空缺块） |
| `test_inline_quantities_and_equations_survive_changed_sentence_order` | 无 | **缺失，且功能本身被删**，见 BE-READ-01 |
| `test_client_closes_after_ambiguous_timeout_and_no_replay` | `test_pdf_reader_lookup.py:236` | 已迁移 |
| `test_one_shot_transport_does_not_replay_unknown_billing_and_default_retains_retries` | `test_pdf_reader_lookup.py:269` | 已迁移 |
| `test_concurrent_page_and_cancel_do_not_rebill_or_cross_owner` | wave1b `test_inflight_cancellation_...` | **部分**：缺跨用户隔离、并发上限（HEAD 有 `per_owner`），见 BE-READ-08、12 |
| numbered heading / reference 系列 4 个 | `test_pdf_reader_lookup.py:297-354` | 已迁移 |
| 上传 PDF 页译跨用户归属 | 无 | **缺失**，见 BE-READ-12 |

---

## 7. Gemini 自述与实际不符清单

| 自述（IMPROVEMENT_PLAN Wave 1B、2B 或 12-04 方案 B） | 实际情况 |
|---|---|
| 「修正 `cropbox` 原点偏移」 | PyMuPDF 本来就输出相对 cropbox 的坐标，`_page_viewport` 和 `_shift_lines` 对真实 PDF 是空操作，只对测试桩生效。真正的坐标缺陷是旋转页，未处理（BE-READ-04） |
| 「残缺译文严格维持 502」 | 只拦截空块。英文原样回显、篡改数字、编号错位都会以 200 返回（BE-READ-01） |
| 「合并孤立连接词」 | 只在窄行夹具上成立；单栏论文（满行跨中线）不会合并（BE-READ-02） |
| 「将行数上限移至表格聚合后」 | 已实现。但配套的表格扩张会误吞正文（BE-READ-03） |
| 「按容量分批 + 漏块单次有界补译」 | 已实现。但批次串行、没有整页时限，与前端 105 s 不匹配（BE-READ-05） |
| 「在途请求 `asyncio.shield` 去重」 | 只对 `force=false` 生效；前端错误重试发 `force=true`，去重失效（BE-READ-05） |
| 「独立 15 次/分限流器及 429 Retry-After 透传」 | 供应商繁忙的 429 有 Retry-After；**限流器自己的 429 没有**，并且缓存命中也计数（BE-READ-07） |
| 「qa_reader_focus 对无 `layout_sha256` 的历史问答保留 `page_blocks` 兼容」 | 带 index 的旧选段确实保留了；**无 index 的整页提问改用 `page_layout_blocks`**，新冻结内容的构成有变化（含表格单元格、图标签）。旧快照读取不受影响（探针确认 legacy digest 全部一致） |
| 「`library/search.py` 当前问题词项优先」 | 只在查询带 `【本轮问题】` 标记时生效，问答调用资料库时都不带标记，实际未生效（BE-READ-11） |
| 「锁定低思考档位 `reasoning_effort="low"`」 | 对 `parameter_mode=reasoning` 的档案生效（`ModelKeyPool.__getattr__` 会转发属性），属实；实现方式是改写私有属性（BE-READ-13c） |
| 「`add_done_callback` 安全回收 `_PAGE_INFLIGHT`」「完整模型缓存签名」 | 属实 |
| 「`qa.py` ProseReviewer 策略漏传」「`qa_direct` 越界 `[n]` 校验」「`429` 透传」 | 基本属实；续答路径漏传 `include_web`、区间角标、SSE 的 retryAfterSeconds 是小缺口（BE-READ-13） |
| 资料库「跨租户统一 404」 | 属实，`_owned_source` 的语义与 HEAD 相同，没有越权 |

---

## 8. 建议修复顺序

| 批次 | 包含 ID | 涉及文件 | 可否与其他批次并行 |
|---|---|---|---|
| 1 | BE-READ-01 | `deep_research/workbench/reader_translation.py`；新增 `tests/test_reader_translation_fidelity.py`；`frontend/src/api/schema.d.ts`（生成） | 可与批次 2、4 并行；**与批次 3 修改同一文件，须在批次 3 之前或由同一 agent 顺序完成** |
| 2 | BE-READ-02、03、04、09 | `deep_research/workbench/translation_page.py`；`tests/test_wave1b_reader_layout_and_translation.py` | 可与批次 1、4 并行（文件不重叠；测试文件与批次 3 重叠，合并时注意） |
| 3 | BE-READ-06 → 05 → 07 → 08（按此顺序） | `deep_research/workbench/reader_translation.py`、`reader_api.py`、`deep_research/api.py`；`tests/test_wave1b_reader_layout_and_translation.py`、`tests/test_pdf_reader_lookup.py`；前端 `ReaderTranslationPane.tsx`、`ReaderTranslationPane.test.tsx`、`client.ts` | 须在批次 1 之后（同文件）；前端部分需与 FE- 批次协调 |
| 4 | BE-READ-11 | `deep_research/workbench/qa_direct.py`；`tests/test_qa_direct.py` | 可与批次 1、2 并行 |
| 5 | BE-READ-10 | `deep_research/workbench/qa_reader_focus.py`；`tests/test_wave1b_reader_layout_and_translation.py` | 须在批次 2 之后（依赖 BE-READ-09） |
| 6 | BE-READ-12 | 新增 `tests/test_reader_translation_contract.py` | 须在批次 3 之后（配额测试依赖 BE-READ-07） |
| 7 | BE-READ-13 | 多处小改（见条目） | 最后执行；子项 f 可移交前端批次 |

每批完成后的统一验收命令：

```
python -m pytest -q -p no:cacheprovider tests/test_wave1b_reader_layout_and_translation.py tests/test_pdf_reader_lookup.py \
  tests/test_uploaded_reader.py tests/test_paper_reader.py tests/test_run_attachment_ownership.py tests/test_qa_reader_focus.py \
  tests/test_qa_direct.py tests/test_research_library.py
python -m ruff check deep_research tests
python -m mypy deep_research
python ..\_review_tmp\probe_page_blocks_compat.py      # 必须全部 SAME（legacy digest 兼容）
```
