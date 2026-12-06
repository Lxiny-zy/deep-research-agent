# 03 · 后端审查：提示词架构 / 核验链 / 写作—核验—修订三角 / 意图识别 / 交付质量

审查对象：Gemini 相对 `HEAD`（`10242e4`）的未提交改动（`docs/IMPROVEMENT_PLAN.md`「全栈深度优化与 Atelier Monolith V2」一节，Wave 2A / 2B，`SUPPORT_POLICY_VERSION 8 → 9`）。
仓库根：`D:\Cursor-edit\Project_test\deep-research-agent`（下文路径均相对仓库根）。
审查方式：只读。探针脚本放在 `D:\Cursor-edit\Project_test\_review_tmp\`（`probe_intent.py`、`probe_align.py`、`probe_contract_none.py`、`probe_abbrev.py`），全部离线运行，没有调用真实 LLM。

---

## 1. 范围与方法

**范围**：`deep_research/prompting.py`、`generation_policy.py`、`guardrails.py`、`skills.py`、`source_relevance.py`；`deep_research/workbench/` 下的 `support.py`、`support_alignment.py`、`writers.py`、`writing_prompt.py`、`contract.py`、`scholarly.py`、`tables.py`、`fulltext_review.py`、`qa.py`、`qa_direct.py`（只看引用守卫）、`workflow_state.py`、`narrative.py`（只看状态投影）；`deep_research/agents/planner.py`、`reflector.py`、`researcher.py` 的提示词部分；`deep_research/intent/`（`cascade.py`、`clarify.py`、`readiness.py`、`types.py`）；`framework/skills/skill_*.md`。

**方法**：
1. 逐文件读 `git diff HEAD`，必要时用 `git show HEAD:<path>` 对照旧实现。
2. 把写作者、核验者、局部修订者、全稿修订、问答写作者五方对同一议题的要求原文抽出来逐条比对（第 5 节矩阵）。
3. 写探针，同一输入分别跑 HEAD 版和新版：
   - `support_alignment.alignment_issue`：HEAD 版通过 `git show` 动态加载；
   - 意图澄清正则；
   - 写作者与核验者在「无任务契约」时的分析句口径；
   - 方法节结果指标识别。
4. 跑定向测试：`tests/test_wave2a_prompts_and_extraction.py`、`test_wave2b_writing_triangle_and_qa.py`、`test_wave3_workflow_state_and_narrative.py`、`test_guardrails.py`、`test_quality.py`、`test_intent*.py`、`test_support_alignment*.py`、`test_writing_prompt*.py`，共 **514 passed**。这些测试固化的是 Gemini 的新行为；下文的问题大多发生在测试没覆盖的反例上。
5. 协调方的全量 pytest 中，有 6 个用例在 HEAD 干净副本（`D:\Cursor-edit\Project_test\_review_tmp\head-wt`）通过、在当前工作区失败，测试文件均未改动。逐一定位根因后单列为 BE-PROMPT-REG-01～03。方法是对照 HEAD 跑探针，并在运行时回滚单个变量（`run_with_v8.py`、`run_without_rgb.py`、`probe_bundle.py`、`probe_stat.py`）。

**置信度**：CONFIRMED 表示探针或代码原文已复现；PLAUSIBLE 表示机制已确认，实际影响需线上数据或真实模型验证。

---

## 2. 总体结论

1. 写作—核验—修订三角的主干措辞确实收拢了：缺失类表述、跨源对比句写法、「本次取得的全文文本中未见 / 本文正文与附录未披露」，在写作者、核验者、局部修订者和程序正则之间基本一致；`contract.py` 和 `scholarly.py` 的两处异源指令已经清掉。去掉 `PSNR` 这类「随手就能对上」的伪专名后，主语错配反而更容易被抓住，这是正向收益。
2. **核验放宽有一处越过了硬安全门的边**（BE-PROMPT-02）：新增的「段内括注译名」别名机制，会把同一个括号里的多个方法名互设为别名，「A 的数值写给 B」这种主语错配不再被机械复核拦下。这紧贴「无依据数值」硬门，必须收紧。分析句通道（BE-PROMPT-04）也有子串匹配、跨引用锚定两处放得过宽。
3. **模型调度有一处直接伤体验**（BE-PROMPT-03）：局部修订者（`ProseEdits`）、幻灯片/导图修订和补检索重规划被降成 `reasoning_effort=low`。这和「先自动修订、最后才撤回」的路线相反，预计会推高待复核和撤回比例。
4. **意图层回退了一个有明确文档依据的设计取舍**（BE-PROMPT-01）：「比较 X 的 Y」一类正常科研问题现在会被追问「想对比哪几个对象？」。探针 9 句中 8 句被误判，而且计划文档没有申报这项改动。
5. **全量测试暴露的回归里，有一条是 P0**（BE-PROMPT-REG-02）：`SUPPORT_POLICY_VERSION 8 → 9` 让所有历史任务的正文、表格、图、导图核验记录都判为「record_stale」。交付指纹又随版本一起失效，所以发布后每个历史任务重建交付包时，正文核验门和表格核验门都会失败，HTML、Word、PDF 被扣下，只剩 md、png、xlsx。这与计划自称的「完整保留历史兼容」相反。另一条（BE-PROMPT-REG-01）是 `RGB` 进入白名单后，一线验收里抓到过的真实坏例重新放行。
6. 另有一批 P2 同源缺口：无任务契约时写作者与核验者的分析句口径相反；问答写作者没有纳入同源契约；「通用缩写可直接使用」与程序白名单不同源；核验者仍要从 64 位哈希反查 F 代号；检索与反思提示被强制加「局限/失效」检索。另外还有若干 P3 残留。

---

## 3. 问题清单总表

| ID | 级别 | 标题 | 主要文件 | 置信度 |
|---|---|---|---|---|
| BE-PROMPT-REG-02 | **P0** | 策略版本递增使全部历史核验记录失效：历史任务重建交付时 HTML/Word/PDF 被扣，统计绑定迁移失效（3 个测试回归） | deep_research/workbench/prose_review.py、tables.py、figure_review.py、mindmap_contract.py、support.py | CONFIRMED |
| BE-PROMPT-REG-01 | P1 | `RGB` 等实现类词进入白名单，一线验收的真实坏例被机械复核放行（2 个测试回归） | deep_research/workbench/support_alignment.py | CONFIRMED |
| BE-PROMPT-REG-03 | P2 | LaTeX 导出吞掉 `MathRenderError`，危险或无法排版的公式改为静默转义（1 个测试回归，属有意变更，需用户确认） | deep_research/report/latex.py | CONFIRMED |
| BE-PROMPT-01 | P1 | 对比类澄清正则过宽，正常科研问题被追问或 422 打回 | deep_research/intent/readiness.py、clarify.py | CONFIRMED |
| BE-PROMPT-02 | P1 | 段内括注译名把多个方法名互设别名，主语错配（数值张冠李戴）不再被机械复核拦截 | deep_research/workbench/support_alignment.py | CONFIRMED |
| BE-PROMPT-03 | P1 | 局部修订者 / 幻灯片与导图修订 / 重规划被降为 low 思考强度 | deep_research/generation_policy.py | CONFIRMED（配置）/ PLAUSIBLE（质量影响） |
| BE-PROMPT-04 | P2 | 分析句通道用子串匹配，专名可由句外引用的证据锚定，造成引用错位放行 | deep_research/workbench/support_alignment.py | CONFIRMED |
| BE-PROMPT-05 | P2 | 无任务契约时写作者邀请写分析句，核验者与修订者按严格口径拒收（新引入的异源） | deep_research/workbench/writers.py | CONFIRMED |
| BE-PROMPT-06 | P2 | 「通用学科基础缩写可直接使用」与程序白名单不同源：白名单偏向 ML，借缩写引入的实现细节免于机械锚定 | deep_research/prompting.py、support_alignment.py | CONFIRMED |
| BE-PROMPT-07 | P2 | F1..Fn 没有真正替代哈希：核验者仍看 64 位 id，要借旁路映射表反查短代号 | deep_research/workbench/support.py | CONFIRMED（结构）/ PLAUSIBLE（串号率） |
| BE-PROMPT-08 | P2 | 规划与问答检索词被强制加「局限/失效」检索；反思员充分性门槛上调，多跑补洞轮次 | deep_research/agents/planner.py、reflector.py | CONFIRMED（文本）/ PLAUSIBLE（耗时） |
| BE-PROMPT-09 | P2 | 问答写作者没有纳入同源契约（缺 VERBATIM_RULE 和缺失类写法），核验口径却已改变 | deep_research/workbench/qa.py | CONFIRMED |
| BE-PROMPT-10 | P2 | 方法节数值放行依赖偏 ML 的结果指标正则，SNR、光谱角、重建误差、耗时等结果数值会按「架构参数」入库 | deep_research/guardrails.py | CONFIRMED |
| BE-PROMPT-11 | P3 | 残留异源与陈旧文案：`_PAPER_TRIAGE`「写成待核查」、冻结契约里的「未核实」、quality 文案、「本文」二义 | writers.py、contract.py、quality.py、prompting.py | CONFIRMED |
| BE-PROMPT-12 | P3 | 增量核验结论缓存键不含核验器配置，同一草稿内不同核验器可能串用结论 | deep_research/workbench/support.py | PLAUSIBLE |
| BE-PROMPT-13 | P3 | HSI 意图守卫只看当前句，忽略上下文和领域方法名 | deep_research/intent/cascade.py | PLAUSIBLE |
| BE-PROMPT-14 | P3 | 一致性核查分窗后，跨窗矛盾会被漏检，而被检条目仍标 clear | deep_research/guardrails.py | PLAUSIBLE |
| BE-PROMPT-15 | P3 | SUPPORT_POLICY_VERSION 9 对在途任务和缓存的影响需要写进发布说明 | deep_research/workbench/support.py 等 | CONFIRMED（说明类） |

---

## 4. 详细条目

### BE-PROMPT-01（P1）对比类澄清正则过宽，正常科研问题被追问或 422 打回

- **位置**：
  - `deep_research/intent/readiness.py:60-73`（`_MULTI_TARGET_MARKERS`、`_VAGUE_PATTERNS` 的 `entities` 分支）
  - `deep_research/intent/clarify.py:47-71`（同一正则的复制）、`clarify.py:132-137`（极短输入豁免对比类失效）
- **现象与证据**：
  - 旧正则是 `^(?:帮我|请)?(?:对比|比较)(?:一?下)?[^。！？\n]{0,4}$`，「对比」后面最多 4 个字才算「没说对比谁」。新正则放宽到 36 个字，只要句中不含「和/与/、/不同/各…」这类并列标记，就判为缺对比对象。
  - 探针 `probe_intent.py` 的结果（old / new）：

    | 输入 | 旧 | 新 | 规则实体 |
    |---|---|---|---|
    | 比较 MST 的重建精度 | False | **True** | [] |
    | 比较深度展开网络在CASSI重建中的优劣 | False | **True** | [] |
    | 比较 Mamba 在高光谱重建中的表现 | False | **True** | [] |
    | 对比 DAUHST 的计算开销 | False | **True** | [] |
    | 比较 CASSI 系统的光通量 | False | **True** | [] |
    | 比较一下近三年的掩模优化方法 | False | **True** | [] |
    | 比较 Restormer 的推理速度 | False | **True** | [] |
    | 比较MST和CST | False | False | [] |

  - 这些句子的规则实体都是空，所以 `readiness.assess` 的第②道闸门（实体 ≥ 2 才放行）救不回来，结果是 `gap="entities"`，追问「想对比哪几个对象？」，候选项只有「直接研究」。
  - `api.py:1609` 的 `/api/intent/assess` 是前端建任务前的必经步骤；`create_run` 的兜底路径（`api.py:1892`）对 `needs_clarification` 直接返回 **422**。
  - 旧版 docstring（`readiness.py` 模块头、`clarify.py:43-46`）写明了刻意的失败方向：「多跑一次研究的代价，远低于打断一个本来清楚的用户」。新改动没有在 `IMPROVEMENT_PLAN.md` 申报。
- **对用户的影响**：高光谱用户最常见的问法（「比较 X 的 Y」「对比某方法的开销」）被打断，多一轮交互；绕过 assess 的调用方直接拿到 422。这和「任务能完成」的第一优先级冲突。
- **根因**：为了让「对比一下 Transformer」这种单实体比较也触发追问，Gemini 用「不含并列标记」做否定前瞻，并把长度放到 36。但「比较 + 对象 + 维度」本身就是完整的科研问题，并不缺对比参照。
- **修复方案**：
  1. 只在 `readiness.py` 保留一份正则常量，`clarify.py` 改为导入，消除两份复制（`clarify.py:47-71` 删除本地 `_MULTI_TARGET_MARKERS` 和对应正则，改为 `from .readiness import COMPARISON_GAP_PATTERN`）。
  2. 正则收窄为「旧的极短句」或「只有一个裸名词、后面没有任何限定」：
     ```python
     COMPARISON_GAP_PATTERN = re.compile(
         r"^(?:帮我|请)?(?:对比|比较)(?:一?下)?[^。！？\n]{0,4}$"
         # 单实体裸比较：只有一个拉丁/数字名词，没有「的/在/中/上」等维度或范围限定
         r"|^(?:帮我|请)?(?:对比|比较)(?:一?下)?\s*[A-Za-z][A-Za-z0-9.+\-]{0,30}\s*$"
         r"|^(?:选|用)哪(?:个|种)(?:好|比较好)?[？?]?$"
         r"|^(?:哪个更好|怎么选|如何选择|怎么选择)[？?]?$"
     )
     ```
     这样保留 Gemini 测试里的「对比一下 Transformer」「请比较 PostgreSQL」，不再误伤「比较 MST 的重建精度」。
  3. `clarify.py:132-137` 恢复对比类的极短输入豁免：对比类只要抽到 1 个实体、且原句长度 < `MIN_SELF_SUFFICIENT_CHARS`，就不再追问。
  4. `readiness.py` 模块头补一句注释，说明为什么不把「比较 X 的 Y」当作缺对象。
- **预期效果**：上表 7 句误判归零；`/api/intent/assess` 对比类 `ready=false` 的比例回到 HEAD 水平；`needs_clarification` 422 的次数下降。
- **验证方法**：在 `tests/test_wave2a_prompts_and_extraction.py::test_single_entity_vague_comparison_and_context_aware_clarify_options` 里加反例断言（下面完成判据中的句子都应 `ready=True`）；运行 `python -m pytest -q -p no:cacheprovider tests/test_wave2a_prompts_and_extraction.py tests/test_intent*.py`。
- **依赖与风险**：没有外部依赖。风险是「对比一下深度展开」这类中文单实体裸比较不再被追问，这符合既定的失败方向。
- **改动范围**：
  - 修改 `deep_research/intent/readiness.py`
  - 修改 `deep_research/intent/clarify.py`
  - 修改 `tests/test_wave2a_prompts_and_extraction.py`
- **前置依赖**：无
- **完成判据**：
  - [ ] `readiness.assess(decision, q).ready is True`，q ∈ {「比较 MST 的重建精度」「比较深度展开网络在CASSI重建中的优劣」「对比 DAUHST 的计算开销」「比较一下近三年的掩模优化方法」}
  - [ ] 「对比一下 Transformer」「请比较 PostgreSQL」仍返回 `gap == "entities"`
  - [ ] `clarify.py` 不再定义自己的对比正则（`grep -n "_MULTI_TARGET_MARKERS" deep_research/intent/clarify.py` 无结果）
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2a_prompts_and_extraction.py tests/test_intent*.py` 全部通过
- **工作量**：S

---

### BE-PROMPT-02（P1）段内括注译名把多个方法名互设别名，主语错配不再被机械复核拦截

- **位置**：`deep_research/workbench/support_alignment.py:66-100`（`_INLINE_GLOSS`、`_inline_gloss_aliases`），在 `alignment_issue` 中的使用处：`en_glosses` 传给 `_contains`，`zh_glosses` 并入 `matches`（约 405-440 行）。
- **现象与证据**：
  - `_inline_gloss_aliases` 把「中文（A, B, C）」里的英文部分全部列为 `en_to_en` 互为别名。正文常见的「基线（MST, CST）」「代表方法（MST, CST, DAUHST）」就会让 MST ↔ CST 互相顶替。
  - 原有的主语错配保护（`if names and _names(raw_quote, evidence) and not name_match: continue`，注释「Coincidentally equal values must not hide an explicit subject mismatch」）因此失效。
  - 探针 `probe_align.py`，证据 [1] 的 quote 为 “MST achieves 34.26 dB PSNR on the KAIST simulation benchmark.”：

    | 单元文本 | HEAD | 新版 |
    |---|---|---|
    | `CST 达到 34.26 dB [1]。` | 拦截（缺专名） | 拦截 |
    | `基线（MST, CST）对比如下。CST 达到 34.26 dB [1]。` | 拦截 | **放行** |

    也就是说，MST 的 34.26 dB 写给 CST，只要同段出现一个括号并列，机械复核就放行。
- **对用户的影响**：数值张冠李戴是科研报告最严重的错误之一，紧贴五类硬安全门中的「无依据数值」（数值在证据里，但属于另一个对象）。机械复核是核验模型之外的最后一道网，这里失效会让核验模型的偶发误判直接流到交付。
- **根因**：设计意图是支持「中文译名（English Name, ACRONYM）」这类一对一的译名括注，但实现把括号内任意多个英文片段两两互设别名，没有约束它们是「全称 ↔ 缩写」关系。
- **修复方案**：
  1. `_inline_gloss_aliases` 只接受两种括注形态：
     - 括号内只有 1 个英文片段，作为中文名的英文名；
     - 括号内恰好 2 个片段，且其中一个是另一个的首字母缩写（复用 `_spelled_out(full.casefold(), acronym.casefold())`），这时二者互为别名。
     其余（≥ 3 个片段，或 2 个片段不是全称/缩写关系）**一律不登记 `en_to_en`**，最多只登记 `zh → 第一个片段`。
  2. 括号前的中文若是类别词（`方法|基线|模型|网络|算法|代表方法|对比方法|数据集|指标` 结尾），不登记 `zh_to_en`。
  3. 代码草案：
     ```python
     _GLOSS_CATEGORY = re.compile(r"(?:方法|基线|模型|网络|算法|数据集|指标|工作)$")
     ...
     if _GLOSS_CATEGORY.search(zh):
         continue
     if len(english) == 1:
         zh_to_en.setdefault(zh, []).extend(english)
     elif len(english) == 2:
         full, short = sorted(english, key=len, reverse=True)
         if re.fullmatch(r"[a-z0-9]{2,8}", short) and _spelled_out(full, short):
             zh_to_en.setdefault(zh, []).extend(english)
             en_to_en.setdefault(full, []).append(short)
             en_to_en.setdefault(short, []).append(full)
     # 三个及以上：并列列表，不是译名，不登记
     ```
  4. 本条属于核验规则变更，策略版本和兼容集合统一按 BE-PROMPT-REG-02 的口径处理：原 v9 未发布时保持 9，兼容集合为 `{8, 9}`；原 v9 已发布时递增到 10。
- **预期效果**：上表第二行恢复拦截，并进入「依据待定位」（`_pointer_only`，只标注、不撤回）交给修订；「自注意力（self-attention）」「编码孔径快照光谱成像（coded aperture snapshot spectral imaging, CASSI）」这类正常译名仍然有效。待复核率基本不变，数值错配漏检归零。
- **验证方法**：把 `probe_align.py` 里的两个用例写进 `tests/test_wave2b_writing_triangle_and_qa.py`（新函数 `test_gloss_list_does_not_alias_distinct_methods`）；保留 `test_p0_9_support_policy_v9_stem_whitelist_gloss_and_comparative_analysis` 的正例。
- **依赖与风险**：需要和 BE-PROMPT-04 同批改，避免两次递增策略版本。风险是部分「中文名（English, ACRONYM, 别称）」三段式括注不再生效，这时会回落到原有的缩写展开匹配（`_spelled_out`），不会变得更严。
- **改动范围**：
  - 修改 `deep_research/workbench/support_alignment.py`
  - 修改 `deep_research/workbench/support.py`（仅在需要递增 `SUPPORT_POLICY_VERSION` 时）
  - 修改 `tests/test_wave2b_writing_triangle_and_qa.py`
- **前置依赖**：BE-PROMPT-REG-02（策略版本与兼容集合口径；与 BE-PROMPT-04 同批）
- **完成判据**：
  - [ ] 新测试：`alignment_issue("基线（MST, CST）对比如下。CST 达到 34.26 dB [1]。", ...)` 返回「所选摘录缺少对应句中的数值或专名…」
  - [ ] 新测试：「自注意力（self-attention）」「快照光谱成像（coded aperture snapshot spectral imaging, CASSI）」两种正例仍然放行
  - [ ] `tests/test_wave2b_writing_triangle_and_qa.py::test_p0_9_support_policy_v9_stem_whitelist_gloss_and_comparative_analysis` 通过
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2b_writing_triangle_and_qa.py tests/test_support_alignment*.py` 全部通过
- **工作量**：S

---

### BE-PROMPT-03（P1）局部修订者 / 幻灯片与导图修订 / 重规划被降为 low 思考强度

- **位置**：`deep_research/generation_policy.py:62-67`（新增 `"ReplanDecision": "verification"`、`"ProseEdits": "formatting"`、`"SlideTextEdits": "formatting"`、`"NodeEdits": "formatting"`）。`deep_research/llm.py:557-566` 按 schema 名自动套用 `generation_options`。调用点：`deep_research/workbench/prose_edit.py:717` 的 `llm.parse(system, prompt, ProseEdits, temperature=0.2)`，没有显式传 effort。
- **现象与证据**：
  - HEAD 里这四个 schema 不在 `_SCHEMA_TASKS` 中，所以 `schema_task()` 返回 None，沿用角色档案配置的思考强度（通常是 high）。
  - 现在 `formatting` 和 `verification` 都在 `_LOW_REASONING_TASKS` 里，推理模型（`parameter_mode == "reasoning"`）调用时被强制 `reasoning_effort="low"`。
  - 测试 `tests/test_wave2a_prompts_and_extraction.py:267`（`test_newly_registered_structured_schemas_use_low_reasoning_effort`）把这一点固化了。
  - 计划文档的说法是「补齐 6 类 Schema 思考预算」，实际是**下调**。
- **对用户的影响**：局部修订者的任务是多约束推理，一点也不机械。见 `prose_edit.py:42-66`：要逐句对照 quote 和 entity，在「改引 / 拆句 / 删专名」之间按顺序选一种改法，还要满足缺失类写法、计量范围、模态规则。降成 low 后修订一次成功率下降，更多段落会落到「修订无改善 → 停滞 → 待核标注或撤回」（`completion_repair.py`、`prose_edit._withdrawable`），这和「先自动修订、最后才撤回」的路线相反。`ReplanDecision` 决定补检索计划，也属于规划类任务。
- **根因**：把「输出是编辑清单」等同于「格式化任务」，按 schema 形态而不是认知负荷来分类。
- **修复方案**：
  1. `generation_policy.py` 的 `GenerationTask` 新增 `"revision"`，**不放进** `_LOW_REASONING_TASKS`。
  2. 映射调整：`ProseEdits`、`SlideTextEdits`、`NodeEdits` 改为 `"revision"`；`ReplanDecision` 改为 `"research_planning"`；`FullTextMultiChecks` 和 `PeerReviewRetentions` 保持 `"verification"`（与 `FullTextChecks` 同口径）。
  3. 在映射表旁写注释：「修订类输出虽是编辑清单，但需要对照证据重写论断，沿用档案思考强度；不要为省 token 降为 low」。
  4. 更新上述测试的参数化列表：只保留 `FullTextMultiChecks` 和 `PeerReviewRetentions` 断言 low；新增断言：`ProseEdits` 等 4 个 schema 的 `generation_options(...) == {}`。
- **预期效果**：局部修订回到 HEAD 的思考强度。在 `model_operation` 遥测里可以看到 `generation_task="revision"`、`reasoning_effort` 等于档案值；修订停滞（`STALLED_STOPS`）和撤回段落数不再因此上升。
- **验证方法**：`python -m pytest -q -p no:cacheprovider tests/test_wave2a_prompts_and_extraction.py`；人工确认 `schema_task("ProseEdits") == "revision"`。
- **依赖与风险**：token 消耗回到 HEAD 水平，属于预期。项目约定禁止按 token 总额停任务，不受影响。
- **改动范围**：
  - 修改 `deep_research/generation_policy.py`
  - 修改 `tests/test_wave2a_prompts_and_extraction.py`
- **前置依赖**：无
- **完成判据**：
  - [ ] `schema_task("ProseEdits") == schema_task("SlideTextEdits") == schema_task("NodeEdits") == "revision"`
  - [ ] 对 `parameter_mode="reasoning"` 的假 LLM，`generation_options(llm, "revision") == {}`
  - [ ] `schema_task("ReplanDecision") == "research_planning"`
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2a_prompts_and_extraction.py` 全部通过
- **工作量**：S

---

### BE-PROMPT-04（P2）分析句通道用子串匹配，专名可由句外引用的证据锚定

- **位置**：`deep_research/workbench/support_alignment.py:285-295`（`compact_analysis` 的构造）、`350-404`（`is_analysis` 分支）；`deep_research/workbench/support.py:144-152`（`_verbatim` 只要求片段长度 ≥ 4）。
- **现象与证据**：
  1. **子串判定过宽**：`is_analysis` 的条件是 `clean_sentence in approved or approved in clean_sentence`。核验模型抄回的分析片段只要 ≥ 4 字（例如「相比之下」），任何包含它的句子都走分析通道。
  2. **专名锚定越出本句引用范围**：分析分支在 `for record in selected` 里找专名，`selected` 是本单元所有选中的证据，而不是本句角标范围内的 `records`。句子引 [3]、专名只出现在 [1] 的摘录里，也算锚定成功，同时 [3] 被记为 hosted，不再要求锚点。
  3. 探针 `probe_align.py` 证实：
     - `MST 在该任务上表现最好 [3]。`（[3] 的摘录与 MST 无关，[1] 有 MST），analysis 为整句：HEAD 拦截，新版**放行**；
     - `相比之下，CST 采用了稀疏注意力 [3]。`，analysis=["相比之下"]：HEAD 拦截，新版**放行**。
- **对用户的影响**：印刷出来的 [3] 并不支持这句话，读者按角标回溯会找错文献（引用错位）。核验模型判 supported 是这条通道的前提，所以属于第二道网变松，不是第一道网失效。
- **根因**：为了「同段跨源对比归纳句」放行，用「分析片段匹配 + 全单元专名锚定」做了近似。其实跨源对比句已经由 `_segments` 按角标切成各自带引用的分句，不需要放开引用范围。
- **修复方案**：
  1. 判定改为：`approved` 必须覆盖本句清洗后长度的至少 60%，并且是 `approved in clean_sentence` 或 `clean_sentence in approved` 之一：
     ```python
     def _covers(approved: str, sentence: str) -> bool:
         if sentence in approved:
             return True
         return approved in sentence and len(approved) >= 0.6 * len(sentence)
     is_analysis = bool(clean_sentence and not numbers and any(_covers(a, clean_sentence) for a in compact_analysis))
     ```
  2. 专名锚定的证据范围：句子带显式角标（`explicit` 非空）时只用本句的 `records`；只有隐式单元（全单元没有角标）才用 `selected`。
  3. 不修改 `ANALYSIS_RULES` 提示词，它的条件二本来就写着「不引入证据中没有的方法或数据集名称」。程序侧收窄只是与它对齐，不推翻核验模型对分析句本身的认定。
  4. 与 BE-PROMPT-02 同批，共用一次策略版本处理。
- **预期效果**：探针两例恢复拦截，并进入「依据待定位」交给修订（只标注、不撤回）；整句被模型认定为分析句、且专名在本句引用中可见的正常归纳句仍然放行。待复核率预计只有极小幅度上升，引用错位漏检归零。
- **验证方法**：把两例加入 `tests/test_wave2b_writing_triangle_and_qa.py`；确认 `test_p0_9_...` 里的跨源对比正例仍然通过。
- **依赖与风险**：依赖 BE-PROMPT-02 同批合入。风险是核验模型只抄了长句的一半，这时回落到常规锚点路径，不会比 HEAD 更严。
- **改动范围**：
  - 修改 `deep_research/workbench/support_alignment.py`
  - 修改 `tests/test_wave2b_writing_triangle_and_qa.py`
- **前置依赖**：BE-PROMPT-02（同批）
- **完成判据**：
  - [ ] 新测试 `test_analysis_fragment_must_cover_sentence`：analysis=["相比之下"] 不能让「相比之下，CST 采用了稀疏注意力 [3]。」放行
  - [ ] 新测试 `test_analysis_names_grounded_within_sentence_scope`：句引 [3]、专名只在 [1] 时拦截
  - [ ] `test_p0_9_support_policy_v9_stem_whitelist_gloss_and_comparative_analysis` 仍然通过
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2b_writing_triangle_and_qa.py tests/test_support_alignment*.py` 全部通过
- **工作量**：S

---

### BE-PROMPT-05（P2）无任务契约时写作者邀请写分析句，核验者与修订者按严格口径拒收

- **位置**：
  - `deep_research/workbench/writers.py:162-168`（新增的 `_accept_analysis_for`：契约为 None 时返回 `QualityPolicy().accept_analysis`，即 True）、`writers.py:177`、`445`；
  - 核验侧：`writers.py:669-680`、`1296-1307` 调用 `ProseReviewer.research(...)`，没有传 `accept_analysis`；`prose_review.py:433-437` 在契约为 None 时走 `accepts_report_analysis(None)`，即 False；
  - 修订侧：`prose_edit.py:680` 用 `synthesis_rules(reviewer.reviewer.accept_analysis)`，即 False。
- **现象与证据**：探针 `probe_contract_none.py` 输出：
  ```
  writer accept_analysis(None) = True
  verifier accepts_report_analysis(None) = False
  writer has REPORT_ANALYSIS_RULE: True  STRICT: False
  ```
  写作者拿到的是「报告自己的分析……不要求素材有同样的原话」（`REPORT_ANALYSIS_RULE`），核验者没有拼接 `ANALYSIS_RULES`，修订者拿到的是「本次核验不单列报告自己的分析……素材原文没有的解释与推论不写」（`STRICT_ANALYSIS_RULE`）。HEAD 里三方都走 `accepts_report_analysis(contract)`，是一致的。
- **对用户的影响**：凡是 scratch 里没有任务契约的写作（目录或自定义工作流里挂的写作角色、契约缺失的旧检查点），首稿里的分析句被核验判不支持，修订者又被要求删掉，白白消耗一轮核验加修订，最后可能变成待核或撤回。
- **根因**：Gemini 为了让「角色提示词预览」与默认策略一致，改了真实写作路径的默认值，却没有同步改核验侧。
- **修复方案**：
  1. `writers.py` 的 `_accept_analysis_for(contract, settings_quality=None)`：
     - 契约存在时：`accepts_report_analysis(contract)`；
     - 契约为 None、提供了 `settings_quality` 时：`coerce_policy(settings_quality).accept_analysis`；
     - 都没有（仅预览）时：`QualityPolicy().accept_analysis`。
  2. `TemplateWriter.system_prompt` 不再承担「真实运行」的默认判定：真实运行中 `step` 已有 `ctx.settings.quality`，在 `step` 里把判定结果算好，通过实例属性或参数传给 `system_prompt`。
  3. `writers.py:669`、`1296` 两处 `ProseReviewer.research(...)` 显式传 `accept_analysis=<同一个判定结果>`，这样 `SupportReviewer` 和 `prose_edit` 自动同口径。
  4. 注释写明：「写作者、核验者、局部修订者的分析句口径必须来自同一次判定」。
- **预期效果**：无契约任务里，三方要么都接受分析句（按设置），要么都严格。分析句不再出现「写了就被退回」的空转。
- **验证方法**：新增测试：构造无契约的 Blackboard，断言写作者 system 中分析句规则与 `ProseReviewer.reviewer.accept_analysis` 一致（True 时含 `REPORT_ANALYSIS_RULE`，False 时含 `STRICT_ANALYSIS_RULE`）。
- **依赖与风险**：无。`role_prompt_parts` 预览行为不变。
- **改动范围**：
  - 修改 `deep_research/workbench/writers.py`
  - 修改 `tests/test_wave2b_writing_triangle_and_qa.py`
- **前置依赖**：无
- **完成判据**：
  - [ ] 新测试 `test_contractless_writer_and_verifier_share_analysis_policy` 通过（True 和 False 两种设置都覆盖）
  - [ ] `tests/test_wave2b_writing_triangle_and_qa.py::test_p1_8_role_prompt_parts_calibrates_writer_preview_to_default_policy` 仍然通过
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2b_writing_triangle_and_qa.py tests/test_workbench.py` 全部通过
- **工作量**：M

---

### BE-PROMPT-06（P2）「通用学科基础缩写可直接使用」与程序白名单不同源

- **位置**：
  - `deep_research/prompting.py:192-207`（`VERBATIM_RULE` 新句「具名方法、数据集与器件保留原文专名写法（可在首次出现时以「中文译名（English Name）」括注原名，后文沿用该译名），通用学科基础缩写可直接使用。」）
  - `deep_research/workbench/support_alignment.py:18-27`（`_GENERIC_STEM_TERMS`）
- **现象与证据**：
  1. 提示词里的「通用学科基础缩写」没有定义；程序白名单几乎全是 ML/CV/软件词（`gpu cuda pytorch transformer gan lora fp16 json…`），缺少本项目核心领域的光学和光谱缩写。
  2. 探针 `probe_abbrev.py`（证据只写 detector、prism、lithographic mask）：
     - 「该系统使用 GPU 加速重建 [1]。」：**放行**。GPU 在白名单里，于是这个摘录里根本没有的实现细节免于机械锚定；
     - 「编码孔径经棱镜成像到 CMOS 探测器上 [1]。」「系统的 PSF 由棱镜色散决定 [1]。」：拦截。这两句的拦截本身是对的，摘录里确实没有 CMOS 和 PSF。

     也就是说，提示词鼓励直接用缩写，程序却只对 ML 缩写放行，对光学缩写不放行。
  3. 正向收益（HEAD 对照）：`PSNR` 等指标不再算专名之后，「CST 的 PSNR 为 34.26 dB [1]」（摘录属于 MST）在 HEAD 被 PSNR 碰巧对上而放行，新版正确拦截。这部分要保留。
  4. 「后文沿用该译名」：译名别名只在本段（单元）内提取。后续段落只写中文译名时，句中没有拉丁专名，会按无锚点句交给核验模型。这不会造成误拦，但意味着这类句子不受机械复核约束。
- **对用户的影响**：写作者照提示用缩写，HSI 报告里的光学缩写会触发「缺专名」退回，待复核增加；ML 缩写却能夹带摘录没有的实现细节。
- **根因**：写作规则和白名单分开拟定，没有共同的词表来源。
- **修复方案**：
  1. 改写 `VERBATIM_RULE` 那一句。建议改后原文：
     > 具名方法、数据集与器件保留原文专名写法（可在首次出现时以「中文译名（English Name）」括注原名，后文沿用该译名）。指标名与通用技术缩写（如 PSNR、SSIM、SAM、GPU）可以照素材的写法使用，但只能指代所引素材原文已经述及的对象，不借缩写补入素材没有提到的器件、架构、硬件或实现细节；素材未提及时不写。
  2. `_GENERIC_STEM_TERMS` 拆成两组：
     - `_GENERIC_METRIC_TERMS`：评价指标（psnr ssim ms-ssim sam ergas rmse nrmse mae mse snr uiqi qnr lpips fid auc auroc bleu rouge ppl…）。句中数值仍按 `_numbers` 严格核对，所以从专名里豁免是安全的；
     - `_GENERIC_TECH_TERMS`：其余技术词。

     `_ORDINARY` 只并入 `_GENERIC_METRIC_TERMS`。`_GENERIC_TECH_TERMS` 不再从专名中剔除，但在锚点判定里只作为「次级专名」：句中还有其他专名或数值时不单独要求它出现在摘录里；它是句中唯一锚点时仍然要求。这样「采用 Transformer 架构 [3]」「使用 GPU 加速」在摘录完全不提时会被拦，而「MST 基于 Transformer [1]」只要求 MST 出现。
  3. 两组词表放在同一个模块常量里，`VERBATIM_RULE` 的示例词从中取，避免以后再次分叉。
  4. 属于核验规则变更，与 BE-PROMPT-02/04 同批处理策略版本。
- **预期效果**：光学指标缩写（SAM、ERGAS、SNR）不再因为摘录写全称而误拦，HSI 报告的待复核率下降；GPU、Transformer 这类实现细节被夹带时能拦住。
- **验证方法**：把 `probe_abbrev.py` 四例和「MST 基于 Transformer [1]」写成参数化测试；运行 `tests/test_support_alignment*.py`、`tests/test_wave2b_writing_triangle_and_qa.py`。
- **依赖与风险**：依赖 BE-PROMPT-02/04 同批。风险是「采用 Transformer」这类句子在摘录确实没有该词时会被退回，此时 `_RESELECTION_FALLBACK` 会把它标成依据待定位，不撤回，符合放宽路线。
- **改动范围**：
  - 修改 `deep_research/prompting.py`
  - 修改 `deep_research/workbench/support_alignment.py`
  - 修改 `tests/test_wave2b_writing_triangle_and_qa.py`
- **前置依赖**：BE-PROMPT-REG-02、BE-PROMPT-02、BE-PROMPT-04；与 BE-PROMPT-REG-01 是同一处修改，同批完成（REG-01 的两个回归测试是本条的硬性完成判据）
- **完成判据**：
  - [ ] `tests/test_scientific_support_calibration.py` 全部通过（REG-01）
  - [ ] 「该系统使用 GPU 加速重建 [1]。」（摘录无 GPU）被拦截
  - [ ] 「MST 的 SAM 更低 [1]。」（摘录写 spectral angle mapper 且含 MST）放行
  - [ ] 「CST 的 PSNR 为 34.26 dB [1]。」（摘录属于 MST）仍被拦截
  - [ ] `VERBATIM_RULE` 不再包含「通用学科基础缩写可直接使用」（`grep` 无结果）
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2b_writing_triangle_and_qa.py tests/test_support_alignment*.py tests/test_writing_prompt*.py` 全部通过
- **工作量**：M

---

### BE-PROMPT-07（P2）F1..Fn 没有真正替代哈希：核验者仍看 64 位 id，要借旁路映射表反查短代号

- **位置**：`deep_research/workbench/support.py:267-275`（`_evidence_short_aliases`）、`:437`、`:1098-1110`（`_prompt` 里的 `"evidence_aliases": batch_aliases`）、`:174-176`（_SYSTEM「若输入提供 evidence_aliases 短代号映射，优先直接填写对应的 F1、F2 等短代号」）。
- **现象与证据**：
  - 写作者素材里已经改成「发现ID：F3」（`writers.py:202-222`），核验者却不是：`compact_evidence` 输出的每条证据仍是 `"id": "<64 位十六进制>"`（`quote_from` 也指向哈希），另附 `{"F1": "<哈希>", ...}`。
  - 模型要先在证据里认出那条哈希，再到映射表里反查它的 F 代号。哈希多出现一倍，反查也是新的抄错点。
  - 写作者和核验者的 F 编号来自两个函数：`finding_short_id_map` 按结果顺序编号；`_evidence_short_aliases` 按 `self.evidence` 顺序编号，并跳过非哈希 id。在 prose 核验路径上二者是一致的，因为 `evidence_records` 与 `eligible_material` 过滤条件相同；但没有测试保证。
- **对用户的影响**：计划要解决的「手抄 64 位哈希」问题只在写作者这侧解决了；核验者的协议修复轮次（`protocol_repairs`）和 token 不会明显下降，反查错位还可能选到同一引用编号下的另一条证据（串号）。
- **根因**：只加了别名表，没有改核验者看到的证据主键。
- **修复方案**：
  1. `SupportReviewer._prompt` 组装证据时，直接把每条证据的 `id` 换成短代号；`quote_from` 也换成对应短代号；删除 `evidence_aliases` 字段。非哈希 id（摘要 `abstract-*`、测试夹具）保持原样。
  2. `_resolve_evidence_ids` 已经能把 `F3` 和 1 字符误差的哈希解析回规范 id，保持不变；持久化的 `decision.evidence_ids` 仍是规范哈希。
  3. `_SYSTEM` 那句改为：「supported 必须列出实际支持的 evidence_ids，填写证据条目里的 id（短代号如 F3）；只能选本单元引用范围内的证据。」
  4. 新增断言：同一 `results` 下，`finding_short_id_map(...)` 与 `_evidence_short_aliases(evidence_records(...))` 的「哈希 → 代号」完全一致，防止写作者和核验者编号漂移。
- **预期效果**：核验 prompt 字符数下降（每条证据少一个 64 字符 id 和一条映射）；`protocol_repairs` 中 `invalid evidence id` 类条目减少。
- **验证方法**：在 `tests/test_wave2b_writing_triangle_and_qa.py::test_p1_10_short_f_tokens_...` 中断言 `_prompt` 输出不含 64 位哈希，而模型返回 `F2` 能解析回规范 id。
- **依赖与风险**：输入字段名变化后，核验缓存键 `digest([asdict(unit), selected])` 不受影响，因为键用的是规范证据。不改核验规则，不需要递增策略版本。
- **改动范围**：
  - 修改 `deep_research/workbench/support.py`
  - 修改 `tests/test_wave2b_writing_triangle_and_qa.py`
- **前置依赖**：无
- **完成判据**：
  - [ ] `SupportReviewer._prompt(...)` 的 JSON 中，证据 `id` 全是 `F\d+`（哈希来源的条目），且不存在 `evidence_aliases` 键
  - [ ] 模型返回 `evidence_ids=["F2"]` 时，最终 decision 是规范 64 位 id
  - [ ] 新测试：写作者与核验者的编号映射一致
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2b_writing_triangle_and_qa.py tests/test_support*.py` 全部通过
- **工作量**：M

---

### BE-PROMPT-08（P2）检索词被强制加「局限/失效」检索；反思员充分性门槛上调

- **位置**：
  - `deep_research/agents/planner.py:36-37`（`SEARCH_QUERY_RULES` 新增「在覆盖核心方法与指标的同时，至少安排检索适用边界、消融局限、失效情形或反例对比（如 limitations / ablation / failure cases / trade-off）」）。它同时被 `Planner.SYSTEM`（`:49`）和问答检索 `plan_search_queries`（`:85-90`）使用；
  - `deep_research/agents/reflector.py:23-31`（SYSTEM 新增「不仅检查正面结论，还要核对不同独立来源的覆盖度、可比实验条件、方法局限/失效边界与用户点名的必答项」）、`_digest` 新增「（累计覆盖独立文献 URL N 篇）」。
- **现象与证据**：
  - 问答检索 prompt 本身写着「为本轮学术问答规划检索式，**不拆解为新的研究任务**」，后面却拼接「**至少安排**检索…局限…」，同一段提示自相矛盾。
  - 单点事实问题（「MST 的参数量是多少」）也会被要求加一条 limitations 检索。
  - 反思员被要求逐项核对局限、可比条件、独立来源数，又看到来源计数，更倾向判 `is_sufficient=false`，追加补洞轮次。
- **对用户的影响**：问答证据被无关的「局限」结果稀释，检索额度被浪费；深度研究多跑一到两轮补洞，耗时变长。局限和反例本身有价值，问题在于「强制」和「对所有问题」。
- **根因**：把综述类的质量要求写进了所有检索场景共用的常量。
- **修复方案**：
  1. 把 `SEARCH_QUERY_RULES` 拆成 `SEARCH_QUERY_BASE`（原有内容）和 `SEARCH_QUERY_BOUNDARY`。`Planner.SYSTEM` 用二者之和，`plan_search_queries` 只用 `SEARCH_QUERY_BASE`。
  2. `SEARCH_QUERY_BOUNDARY` 改后原文：
     > 问题涉及方法比较、方案选型、综述或结论可靠性时，再安排一组检索适用边界、消融或失效情形的检索式（如 limitations / ablation / failure cases）；单点事实或定义类问题不加。
  3. 反思员 SYSTEM 第二句改后原文：
     > 重点检查用户点名的必答项与交付契约要求的证据是否已覆盖；方法局限、可比实验条件和独立来源数只在原始问题或交付契约需要时才算缺口。现有证据已能回答原始问题且覆盖点名必答项时，判 is_sufficient=true，不为求全追加检索。
  4. `_digest` 里的来源计数可以保留，它给反思员提供事实信息。
- **预期效果**：问答检索式里出现 `limitations / ablation` 的比例只限于比较和综述类问题；深度研究平均反思轮次回到 HEAD 附近。
- **验证方法**：更新 `tests/test_wave2a_prompts_and_extraction.py::test_reflector_uses_resolved_query_contract_and_clean_gap_search_queries` 的文本断言；新增断言：`plan_search_queries` 的 system 不含「至少安排」。
- **依赖与风险**：无。风险是综述类研究的局限覆盖少一些，但规划提示仍然保留条件式要求，`_TEMPLATE_PLANNING_HINTS` 对 litReview 也已要求「失效边界」。
- **改动范围**：
  - 修改 `deep_research/agents/planner.py`
  - 修改 `deep_research/agents/reflector.py`
  - 修改 `tests/test_wave2a_prompts_and_extraction.py`
- **前置依赖**：无
- **完成判据**：
  - [ ] `plan_search_queries` 发给 LLM 的 system 不含「至少安排」，也不含 `limitations`
  - [ ] `Planner.SYSTEM` 中局限检索的要求是条件式（含「问题涉及」）
  - [ ] 反思员 SYSTEM 含「不为求全追加检索」
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2a_prompts_and_extraction.py tests/test_planner*.py tests/test_reflector*.py` 全部通过（不存在的测试文件可忽略）
- **工作量**：S

---

### BE-PROMPT-09（P2）问答写作者没有纳入同源契约，核验口径却已改变

- **位置**：`deep_research/workbench/qa.py:57-67`（`_SYSTEM`）、`:78-96`（`_PAPER_SYSTEM`）、`:867-870`（system 组装）、`:984-993`（新增 `is_open_evidence` / `accept_analysis` 透传给 `ProseReviewer`）。
- **现象与证据**：
  - 问答核验现在按 `open_evidence` 区分缺失类写法：联网问答时开放，精读问答时要求全文限定。`accept_analysis` 跟随设置（默认 True）。程序逐句机械复核照常执行。
  - 但问答写作者的 system 里**没有** `VERBATIM_RULE`，没有 `absence_rule(...)`，也没有分析句规则。缺失类写法只有「现有检索结果不足以回答」（`_SYSTEM`）和「论文中找不到依据时如实说明」（`_PAPER_SYSTEM`）。
  - 精读问答（`open_evidence=False`）里，一句没有限定的「论文未给出 X」会被全文回查，然后以 `ABSENCE_WORDING_ONLY + absence_qualify_fix()` 退回，再修订一轮。
  - 而且 system 组装（`:869`）发生在 `is_open_evidence` 计算（`:984`）之前，写作提示目前无法按同一判定取写法。
- **对用户的影响**：问答首答更容易被退回，多一轮修订，等待时间变长。计划文档声称的「写作—核验—修订同源」没有覆盖问答。
- **根因**：Wave 2B 只给核验侧补了参数，写作侧没有同步。
- **修复方案**：
  1. 把 `is_open_evidence` 的计算前移到 `:867` 之前（它只依赖 `paper_sources`、`include_web`、`origins`，这些在此之前都已就绪）。
  2. 组装 system 时追加：
     ```python
     from ..prompting import VERBATIM_RULE, absence_rule, synthesis_rules
     qa_rules = (
         "\n逐句对照：" + VERBATIM_RULE
         + "\n缺失类表述：" + absence_rule(is_open_evidence)
         + synthesis_rules(policy.accept_analysis)
     )
     system = leaf_system_prompt(_SYSTEM + (scoped_system if paper_sources is not None else "") + qa_rules, ...)
     ```
     `policy` 也要前移计算。
  3. `_SYSTEM` 里「素材不足以回答时，直接说明「现有检索结果不足以回答」」改为：
     > 素材不足以回答时，写明「本次核验的证据不足以回答……」，并建议可以换的检索方向。

     这与核验者的 non_factual 示例（「现有证据不足以确认……」）和程序正则 `_EVIDENCE_SCOPE` 同源。
  4. 问答回答要简短。`VERBATIM_RULE` 约 400 字，可以接受；不要再追加长篇规则。
- **预期效果**：精读问答中缺失类表述一次通过的比例上升；问答 `claim` 类修订轮次（`qa_claim_max_revisions` 的消耗）下降。
- **验证方法**：在 `tests/test_wave2b_writing_triangle_and_qa.py::test_p1_7_verified_qa_open_evidence_...` 中断言：写作 system 含 `VERBATIM_RULE` 片段；`open_evidence=False` 时含「本次取得的全文文本中未见」，`True` 时含「本次核验的证据未给出」。
- **依赖与风险**：依赖 BE-PROMPT-06 定稿后的 `VERBATIM_RULE` 文本，否则要二次调整。问答答案缓存键 `qa_api.py` 的 `request_identity` 不含 system 文本，问答检查点恢复不受影响。
- **改动范围**：
  - 修改 `deep_research/workbench/qa.py`
  - 修改 `tests/test_wave2b_writing_triangle_and_qa.py`
- **前置依赖**：BE-PROMPT-06（`VERBATIM_RULE` 措辞定稿）
- **完成判据**：
  - [ ] 精读问答写作 system 含「本次取得的全文文本中未见」与 `VERBATIM_RULE` 首句
  - [ ] 联网问答写作 system 含「本次核验的证据未给出」
  - [ ] `_SYSTEM` 不再出现「现有检索结果不足以回答」
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2b_writing_triangle_and_qa.py tests/test_qa*.py` 全部通过
- **工作量**：M

---

### BE-PROMPT-10（P2）方法节数值放行依赖偏 ML 的结果指标正则

- **位置**：`deep_research/guardrails.py:376-385`（`_verify_quantity`：`method` 章节从「一律拒绝」改为「仅拒绝结果指标」）、`:1362-1379`（`_BENCHMARK_OUTCOME_METRICS`、`_is_benchmark_outcome_metric`）；配套提示 `deep_research/agents/researcher.py` 中「method 方法章节仅对架构规格或超参数…填写 quantity」。
- **现象与证据**：探针输出 `_is_benchmark_outcome_metric(m)`，以下结果类指标都返回 **False**，即会被当作架构参数放行：`SNR`、`spectral angle mapper`、`光谱角`、`runtime`、`inference time`、`reconstruction error`、`重建误差`、`error rate`、`相对误差`、`UIQI`、`Q2n`、`速度`、`dB`。正确识别的只有 `PSNR/RMSE/top-1 accuracy/PSNR gain` 等 ML/CV 常见名。
- **对用户的影响**：方法节里常见的「预告式结果」（如 our method improves SNR by 3 dB）会作为数值发现入库，进入对比表和正文。数值在原文里确实存在，没有越过「无依据数值」硬门，但证据等级被抬高（预告不等于实验结果），HSI 领域首当其冲。
- **根因**：放宽方法节的初衷是允许超参数和波段数这类架构数值入库，这是合理的，但判定用的是不完整的结果指标黑名单。
- **修复方案**：
  1. 黑名单改成白名单：方法节只放行**架构或训练设定类**指标。新增 `_ARCHITECTURE_METRICS` 正则，覆盖：层数、阶段、stage、block、深度、depth、宽度、隐藏维、hidden、channel、通道、窗口、window、patch、head、头数、参数量、params、FLOPs、MACs、波段、bands、batch、学习率、learning rate、epoch、iteration、迭代、权重衰减、weight decay、分辨率、resolution、尺寸、size、掩模尺寸、步长、stride。
  2. `_verify_quantity`：`normalized_section == "method"` 时，只有 `_ARCHITECTURE_METRICS.search(metric)` 命中才继续，其余按 `quantity_section_not_allowed:method` 处理，与 HEAD 一致。
  3. `researcher.py` 提示措辞保持不变，它已经写的是「仅对架构规格或超参数」，和白名单同源。
  4. 注意：被拒绝的只是 quantity 字段，发现可以降级为定性陈述，不会整条丢失（与 abstract/introduction 现有处理一致）。
- **预期效果**：方法节里的 SNR、光谱角、耗时类数值不再作为结构化数值入库；超参数、波段数照常入库（`test_method_section_admits_architecture_specs_while_blocking_outcome_metrics` 的正例继续通过）。
- **验证方法**：补充参数化反例：`SNR`、`spectral angle mapper`、`inference time`、`重建误差` 在 method 节被拒；`bands`、`stages`、`learning rate` 被放行。
- **依赖与风险**：入库规则变化会影响证据缓存签名，`EvidenceVerifier` 的结果按发现逐条计算，影响有限。不属于 support 核验规则，不需要递增 `SUPPORT_POLICY_VERSION`。
- **改动范围**：
  - 修改 `deep_research/guardrails.py`
  - 修改 `tests/test_wave2a_prompts_and_extraction.py`
- **前置依赖**：无
- **完成判据**：
  - [ ] method 节 metric ∈ {SNR, spectral angle mapper, inference time, 重建误差} 返回 `("unsupported", "quantity_section_not_allowed:method")`
  - [ ] method 节 metric ∈ {bands, stages, learning rate, params} 不因章节被拒
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2a_prompts_and_extraction.py tests/test_guardrails.py` 全部通过
- **工作量**：S

---

### BE-PROMPT-11（P3）残留异源与陈旧文案

- **位置与证据**：
  1. `deep_research/workbench/writers.py:1780-1786` 的 `_PAPER_TRIAGE`（精读和评审写作者共用）：「素材未覆盖的检查项**写成待核查**，不写成论文缺陷」。而 `absence_rule(False)` 的写法是「写成不含缺失判断的核查建议」；程序 `fulltext_review._UNRESOLVED` 会把「【待核查】」当作未决标记，送去全文回查。这条异源指令没有被清掉。
  2. `deep_research/workbench/contract.py:300`：`evidence_rules` 冻结在契约 JSON 里。旧任务续写、修订、补交付时，非 compact 渲染（幻灯片、导图、legacy 写作者、`api.py:260` 的契约展示）仍会给出旧文本「无法确认的信息标注「未核实」」。
  3. `deep_research/workbench/quality.py:162`：设置页说明仍是「检查…成对套话句式（如「不是……而是……」「既……又……」）」，而 `scholarly._PAIRED_FRAMES` 已经删掉这几项，前端设置文案与实际行为不一致。
  4. `deep_research/prompting.py:100-140`：开放检索的示例「在**本文**纳入的公开文献中」里「本文」指报告本身，全文限定示例「**本文**正文与附录未披露」里「本文」指被读论文，同一提示体系里有两种指代；`scholarly.writing_rules` 还要求「不连续以「本文」「我们」起句」。
  5. `deep_research/workbench/scholarly.py:691-697` 的 `revision_brief`：「交代证据边界（不写生产过程用语）」，而规范写法的首选示例是「本次核验的证据未给出……」，模型可能把「核验」当成生产过程用语而回避规范句式。
- **影响**：每条单独都是小问题，但都会制造写作者与核验者或程序之间的口径摩擦，引起偶发的多余修订。
- **修复方案**：
  1. `_PAPER_TRIAGE` 改后原文：「…类型只用于确定重点，不单独成节；素材未覆盖的检查项写成不含缺失判断的核查建议（如「建议核对……」），不写成论文缺陷。」
  2. `contract.py` 的 `render()` 渲染 `evidence_rules` 时，把冻结文本里的旧句（「无法确认的信息标注「未核实」」）替换为当前 `_EVIDENCE_RULES` 的第二条。只改渲染，不改冻结数据，不破坏历史契约的读取兼容：
     ```python
     _LEGACY_RULE_REWRITES = {
         "区分论文事实、归纳判断与待验证假设；无法确认的信息标注「未核实」。": _EVIDENCE_RULES[1],
         "只使用通过逐字证据核验的发现；每个事实性段落都要带 [n] 引用。": _EVIDENCE_RULES[0],
     }
     rules = [_LEGACY_RULE_REWRITES.get(item, item) for item in self.evidence_rules]
     ```
  3. `quality.py:162` 改为「检查口语化措辞、修辞腔过重的成对句式（如「不在于……而在于……」「看似……实则……」）、…」。
  4. 全文限定示例统一为「**该文**正文与附录未披露……」。`prompting.absence_rule(False)`、`absence_qualify_fix()`、`support._SYSTEM` 三处同步修改；程序正则 `_FULLTEXT_WORDING`、`_SCOPED_ABSENCE` 已经接受「该文」，无需改动。
  5. `revision_brief` 的括号改为「（不写「本系统」「素材」「用户上传」这类生产过程用语）」，把禁用词写具体。
- **预期效果**：消除五处小的口径摩擦，设置页文案与行为一致。
- **验证方法**：`grep` 断言加上已有测试。
- **依赖与风险**：第 4 点改的是写作/核验措辞，属于「范围限定措辞升级」，与 BE-PROMPT-02/04/06 同批处理策略版本。
- **改动范围**：
  - 修改 `deep_research/workbench/writers.py`
  - 修改 `deep_research/workbench/contract.py`
  - 修改 `deep_research/workbench/quality.py`
  - 修改 `deep_research/prompting.py`
  - 修改 `deep_research/workbench/support.py`
  - 修改 `deep_research/workbench/scholarly.py`
  - 修改 `tests/test_wave2b_writing_triangle_and_qa.py`
- **前置依赖**：BE-PROMPT-06（同改 `prompting.py`，避免冲突）
- **完成判据**：
  - [ ] `grep -rn "写成待核查" deep_research/` 无结果
  - [ ] 旧契约（`evidence_rules` 含「未核实」）`render()` 后不含「未核实」
  - [ ] `quality.py` 说明不再列「不是……而是……」
  - [ ] `grep -rn "本文正文与附录" deep_research/prompting.py deep_research/workbench/support.py` 无结果
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2b_writing_triangle_and_qa.py tests/test_quality.py tests/test_fulltext*.py` 全部通过
- **工作量**：S

---

### BE-PROMPT-12（P3）增量核验结论缓存键不含核验器配置

- **位置**：`deep_research/workbench/support.py:865-890`（`review()` 开头从 `current_writing_progress` 恢复全部已保存结论）、`:1020-1034`、`:1170-1190`（落盘）；缓存键 `digest([asdict(unit), selected])`。
- **现象与证据**：同一草稿生命周期内，正文、表格、概念图、导图等多个 `SupportReviewer` 共用 `current_writing_progress` 的 `unit_verdicts`。缓存键只含单元和证据，不含 `self.system`（`system_rules`、`ANALYSIS_RULES`、`STATISTICS_RULES`）和 `accept_analysis`。只要单元字典相同，例如表格行同时出现在正文核验和表格核验里，就可能复用另一套规则下的结论。恢复时只校验 `policy_version`。
- **影响**：概率低，但违背「核验结论与规则绑定」的原则。
- **修复方案**：在 `SupportReviewer.__init__` 中计算 `self._rules_key = digest([self.system, self.accept_analysis, self.open_evidence])`。持久化记录增加 `"rules_key"`，恢复时要求相等；内存缓存键也并入 `rules_key`。
- **预期效果**：不同核验器不再互相复用结论。
- **验证方法**：新增测试：两个 `system_rules` 不同的 reviewer 共享同一 progress，第二个不会复用第一个的结论。
- **依赖与风险**：无。已保存的旧记录没有 `rules_key`，按不复用处理，只多一次核验调用。
- **改动范围**：
  - 修改 `deep_research/workbench/support.py`
  - 修改 `tests/test_wave2b_writing_triangle_and_qa.py`
- **前置依赖**：BE-PROMPT-07（同改 `support.py`，同批或顺序合入）
- **完成判据**：
  - [ ] 新测试 `test_persisted_unit_verdicts_bound_to_reviewer_rules` 通过
  - [ ] `test_p1_10_short_f_tokens_empty_conditions_and_incremental_unit_verdicts` 仍然通过
- **工作量**：S

---

### BE-PROMPT-13（P3）HSI 意图守卫只看当前句，忽略上下文和领域方法名

- **位置**：`deep_research/intent/cascade.py:108-112`（`_guard_hsi_intent(intent, query)` 调用 `rules.has_hsi_domain_qualifier(query)` 时没有传 `context`）；`deep_research/intent/rules.py:226-238`（`_HSI_DOMAIN_QUALIFIER` 不含 MST、CASSI 变体以外的领域方法名和数据集名，如 KAIST、CAVE、TSA-Net、DAUHST）。
- **现象**：多轮追问（「那它在 KAIST 上比 DAUHST 好多少？」），或只写方法名和数据集的问法，会被降级为通用意图，失去 HSI 专属回答模式。这和领域档案的判定同口径（同样不识别方法名），所以不算新引入的不一致，但 HSI 用户省略「高光谱」时的能力损失会放大。
- **修复方案**：
  1. `_guard_hsi_intent` 增加 `context` 参数，传入对话历史或已消解的问题（cascade 中已有的 `history` 或 `target`），调用 `has_hsi_domain_qualifier(query, context)`。
  2. 在 `_HSI_DOMAIN_QUALIFIER` 增加高精度的领域数据集名：`kaist|cave|icvl|harvard|arad`，配合 `(?<![a-z0-9])` 边界；方法名不加，以免误伤。
- **预期效果**：HSI 多轮对话和数据集点名问题保留 HSI 意图；非光学问题不受影响。
- **验证方法**：`tests/test_wave2a_prompts_and_extraction.py::test_generic_surveys_never_drift_into_hsi_intent_or_four_table_contract` 仍然通过；新增「MST 在 KAIST 上的 PSNR 对比」保持 HSI 意图。
- **依赖与风险**：`_HSI_DOMAIN_QUALIFIER` 也被领域档案使用，扩展词表会让领域档案在点名这些数据集时启用。需要确认这是期望行为；如有疑问，先只做第 1 步。
- **改动范围**：
  - 修改 `deep_research/intent/cascade.py`
  - 修改 `deep_research/intent/rules.py`（可选，第 2 步）
  - 修改 `tests/test_wave2a_prompts_and_extraction.py`
- **前置依赖**：BE-PROMPT-01（同属意图层，同批可减少冲突）
- **完成判据**：
  - [ ] 带 HSI 历史的追问不被降级为通用意图（新测试）
  - [ ] `test_generic_surveys_never_drift_into_hsi_intent_or_four_table_contract` 通过
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_intent*.py tests/test_domain_profile*.py` 全部通过
- **工作量**：S

---

### BE-PROMPT-14（P3）一致性核查分窗后，跨窗矛盾会被漏检，而被检条目仍标 clear

- **位置**：`deep_research/guardrails.py` 的 `ClaimConsistencyVerifier._plan_windows`（约 676-708 行）与 `verify_batch` 末尾的合并逻辑（约 895-905 行）。
- **现象**：条目超过单次容量时，按「实体 → 指标 → claim_id」排序后分窗，相邻窗只重叠 1-3 条。实体名写法不同（「MST-L」和「MST」）、而本应对比的两条落在不相邻的窗时，矛盾不会被比对；这两条又都在 `checked_claim_ids` 里，状态被写成 `clear`。HEAD 的行为是：超容量就整体失败，全部标 `not_checked`。
- **影响**：只在超大证据集触发。「clear」意味着已比对、无矛盾，在这种情况下给出的保证过强。
- **修复方案**：给 `_with_consistency` 记录 `scope="windowed"`，或者在 reason 中写明「分窗核查，跨窗未比对」；前端和交付状态里把它展示为「部分核查」，不再是「无矛盾」。另外，排序键改用 `normalize`（去连字符、大小写、`-L/-S` 等尺寸后缀）后的实体名，让同族方法落进同一窗。
- **预期效果**：如实说明核查范围，同族方法的矛盾检出率上升。
- **验证方法**：在 `test_non_hsi_extraction_scrubs_hallucinated_optical_conditions_and_consistency_batches` 的分窗段落中断言 reason 或 scope 含「windowed」。
- **依赖与风险**：无。
- **改动范围**：
  - 修改 `deep_research/guardrails.py`
  - 修改 `tests/test_wave2a_prompts_and_extraction.py`
- **前置依赖**：BE-PROMPT-10（同改 `guardrails.py`，顺序合入）
- **完成判据**：
  - [ ] 分窗路径产出的发现在一致性记录中带 `windowed` 标记
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_wave2a_prompts_and_extraction.py tests/test_guardrails.py` 全部通过
- **工作量**：S

---

### BE-PROMPT-15（P3）SUPPORT_POLICY_VERSION 9 对在途任务和缓存的影响需要写进发布说明

- **位置**：`deep_research/workbench/support.py:82`；引用处 `writing_progress.py:391`、`publish.py:261`、`qa_api.py:1002`、`prose_review.py:642`、`tables.py:783`、`figure_review.py:164`、`mindmap_contract.py:254`、`support.py:877`。
- **现象**：版本递增的效果如下：
  - 写作进度身份（`for_writer` 的 inputs）变化：发布时正在写作的任务，恢复后从首稿重新开始；
  - 交付指纹（`delivery_fingerprint`）全部失效，历史任务下次下载时重建交付包。**重建时所有历史核验记录被判 `record_stale`，HTML/Word/PDF 被扣，这是 P0 回归，见 BE-PROMPT-REG-02**，本条只保留说明类内容；
  - 问答请求身份变化：发布前中断的问答无法从检查点续答；
  - 增量单元结论（新功能）按 `policy_version` 过滤。

  已完成任务的正文**不会**被重新核验。
- **修复方案**：先完成 BE-PROMPT-REG-02，再在 `docs/RELEASE.md` 的本次发布条目中写明以上影响，以及「历史核验记录按兼容版本继续有效」；沿用现有的「切换前研究/问答活动数为 0」检查。若 BE-PROMPT-02/04/06/11 在 v9 首次发布前合入，**不再递增**；若 v9 已发布，统一递增到 10，并把 9 加入 REG-02 的兼容集合。
- **预期效果**：发布者知晓在途任务会重写，避免误判为回归。
- **改动范围**：
  - 修改 `docs/RELEASE.md`（随实际发布时记录）
- **前置依赖**：BE-PROMPT-REG-02、BE-PROMPT-02、BE-PROMPT-04、BE-PROMPT-06、BE-PROMPT-11
- **完成判据**：
  - [ ] 发布记录中写明策略版本号及上述四项影响
  - [ ] `grep -n "SUPPORT_POLICY_VERSION = " deep_research/workbench/support.py` 的值与发布记录一致
- **工作量**：S

---

### BE-PROMPT-REG-02（P0）策略版本递增使全部历史核验记录失效：历史任务重建交付时 HTML/Word/PDF 被扣

- **对应失败用例**（HEAD 干净副本全部通过，当前工作区失败，测试文件未改动）：
  - `tests/test_statistic_revalidation.py::test_old_binding_errors_are_rechecked_without_changing_original_judgments`（:44，`'fail' == 'pass'`）
  - `tests/test_statistic_revalidation.py::test_current_binding_corruption_and_missing_bindings_still_fail`（:80，`assert False`）
  - `tests/test_statistic_revalidation.py::test_binding_upgrade_invalidates_delivery_cache_and_generates_promised_formats`（:109，交付包只有 `{md, png, xlsx}`）
- **位置**：
  - `deep_research/workbench/support.py:82`（`SUPPORT_POLICY_VERSION = 9`）
  - `deep_research/workbench/prose_review.py:634-670`（`signature()` 把 `support_policy` 写入 `input_hash`）、`:713-721`（`refresh_statistics` 在 `input_hash != signature` 时直接原样返回）、`:877-880`（`check_findings` 在 hash 不符时返回 `record_stale`）
  - `deep_research/workbench/tables.py:779-790`（`_signature` 含 `support_policy`）
  - `deep_research/workbench/figure_review.py:155-168`、`deep_research/workbench/mindmap_contract.py:248-257`（同样把 `SUPPORT_POLICY_VERSION` 写进记录身份）
  - `deep_research/workbench/publish.py:256-262`（`delivery_fingerprint` 含 `support_policy`，版本一变，全部历史交付缓存失效并触发重建）、`:343-373`（重建时调用 `check_findings`）
- **现象与证据**：
  1. 冻结夹具 `tests/fixtures/statistic_binding_frozen_report_20261116.json` 代表一份真实历史任务，`prose_review.input_hash` 按 v8 计算。在 v9 下 `refresh_statistics` 不迁移，8 条旧绑定问题原样保留，`status=fail`（探针 `probe_stat.py`：当前工作区 `status fail`，HEAD 副本 `status pass` 且带 `statistics_revalidation.version=2`）。
  2. 把 `support / prose_review / tables / figure_review / mindmap_contract` 中的 `SUPPORT_POLICY_VERSION` 运行时打回 8 后重跑（`run_with_v8.py`、`probe_bundle.py`）：上述测试 1、2 通过，交付包恢复为 `['docx','html','md','pdf','png','png','xlsx']`。根因因此锁定为版本递增本身。
  3. 不打补丁时，`build_bundle` 的门结果是：
     - `prose_evidence: fail`（「正文、证据或核验规则已变更，原终稿核验记录不再适用」）；
     - `table_evidence: fail`（「缺少与当前表格和来源一致的逐格核验」）；
     - `render: fail`（阅读版、Word、PDF 都是「正文或证据核验未通过，需要先修订研究内容」）。
  4. 这条路径不只影响统计任务：`check_findings` 和表格签名对所有模板通用。只要历史任务的交付指纹失效，下次下载就会重建，于是都会失败。版本递增恰好让所有指纹同时失效。
- **对用户的影响**：发布后，所有已完成历史任务（课题调研、综述、精读、评审、数据分析）再次下载时，正式格式（HTML/Word/PDF）被扣下，页面显示「需要先修订研究内容」，用户被迫重跑或修订本来已经合格的报告。这属于「交付失败」，而且是全量历史，按 P0 处理。它也直接违背计划的「完整保留历史 checkpoint 读取兼容」，以及用户「不能因局部问题扣整份交付」的要求。
- **根因**：`SUPPORT_POLICY_VERSION` 同时承担两种语义：「在途工作按新规则重做」（写作进度身份），以及「已完成核验记录是否仍然有效」（`input_hash`、表格、图、导图签名）。后一种语义不应因为规则**放宽**而作废历史结论，因为 v9 相对 v8 整体是放宽的，v8 下判过的结论在 v9 下只会更容易成立。
- **修复方案**（代码回归，修代码，不改测试）：
  1. `support.py` 新增常量，并加注释：「这些版本做出的已完成核验结论，在正文、证据、范围不变时继续有效；只有规则收紧、旧结论可能不再成立时才移出集合」：
     ```python
     SUPPORT_POLICY_VERSION = 9
     # 已完成核验记录的兼容版本：规则放宽时旧结论仍然成立，交付与复核继续承认。
     COMPATIBLE_SUPPORT_POLICIES: frozenset[int] = frozenset({8, 9})
     ```
  2. `prose_review.ProseReviewer.signature(markdown, *, policy_version: int = SUPPORT_POLICY_VERSION)`：把 `"support_policy"` 改用参数值。新增：
     ```python
     def record_matches(self, markdown: str, record: Any) -> bool:
         return isinstance(record, dict) and any(
             record.get("input_hash") == self.signature(markdown, policy_version=v)
             for v in sorted(COMPATIBLE_SUPPORT_POLICIES, reverse=True)
         )
     ```
     `refresh_statistics`（:713-716）和 `check_findings`（:877）都用 `record_matches` 替换直接的 hash 比较。对于按旧版本匹配的记录，`check_findings` 追加一条**非阻断**提示 `finding("legacy_policy", f"本报告的核验结论形成于核验规则 v{v}，内容未变，继续有效")`；要在 `issue_tiers` 中登记为建议级，不进 `blocking_issues`。
  3. `tables.py` 的 `_signature(tables, *, policy_version=SUPPORT_POLICY_VERSION)`，以及表格记录比对处（`table_issues` 里用 `_signature` 比较的地方），同样遍历 `COMPATIBLE_SUPPORT_POLICIES`。
  4. `figure_review.py:155-168` 和 `mindmap_contract.py:248-257` 的 hash 函数增加 `policy_version` 参数，比对处同样遍历兼容集合。
  5. `delivery_fingerprint`（`publish.py:261`）可以保留 `support_policy`。缓存失效后重建能通过门，结果一致；也可以改为写入 `sorted(COMPATIBLE_SUPPORT_POLICIES)`，减少无谓重建，二选一即可，推荐保留。
  6. **不改**写作进度身份（`writing_progress.py:391`）和问答请求身份（`qa_api.py:1002`）：在途工作仍按新规则重做。
- **预期效果**：上述 3 个测试恢复通过；历史任务重建交付后正式格式齐全，门结果里只多一条建议级「核验规则 v8 形成、内容未变」；正文或证据一旦被改动，hash 不再匹配，仍按 `record_stale` 要求重核，安全性不变。
- **验证方法**：`rtk bypass python -m pytest -q -p no:cacheprovider --tb=short tests/test_statistic_revalidation.py tests/test_publish*.py tests/test_tables*.py tests/test_mindmap*.py tests/test_figure*.py`；用 `D:\Cursor-edit\Project_test\_review_tmp\probe_bundle.py <repo> `（不带版本参数）确认交付包含 docx/html/pdf。
- **依赖与风险**：
  - 后续若有**收紧**型规则变更，必须把旧版本移出兼容集合，否则旧结论会被错误沿用。
  - 若 BE-PROMPT-02/04/06 收紧了 v9 的局部放宽，那么 v9 相对 v8 仍是放宽，但相对「Gemini 原 v9」是收紧。如果原 v9 从未发布，兼容集合只需要 `{8, 新版本}`；如果原 v9 已发布，新版本应为 10，集合写 `{8, 10}`，并评估是否保留 9。
- **改动范围**：
  - 修改 `deep_research/workbench/support.py`
  - 修改 `deep_research/workbench/prose_review.py`
  - 修改 `deep_research/workbench/tables.py`
  - 修改 `deep_research/workbench/figure_review.py`
  - 修改 `deep_research/workbench/mindmap_contract.py`
  - 修改 `deep_research/workbench/issue_tiers.py`（登记 `legacy_policy` 为建议级）
  - 修改 `tests/test_wave2b_writing_triangle_and_qa.py`（新增兼容性测试；不修改 `tests/test_statistic_revalidation.py`）
- **前置依赖**：无（应最先执行）
- **完成判据**：
  - [ ] `tests/test_statistic_revalidation.py` 全部 9 个用例通过（含 :44、:80、:109 三处）
  - [ ] 新测试 `test_completed_records_from_compatible_policy_remain_deliverable`：用 v8 hash 的记录调用 `check_findings`，返回 `(True, [...])`，其中只有 `legacy_policy` 建议项
  - [ ] 新测试：v8 记录对应的正文改动 1 个字，`check_findings` 仍返回 `record_stale`
  - [ ] `probe_bundle.py` 不带版本参数时，输出含 `docx`、`html`、`pdf`，并且没有 `prose_evidence`/`table_evidence` fail
  - [ ] `python -m pytest -q -p no:cacheprovider -m "not pg"` 中与 publish、tables、mindmap、figure 相关的文件全部通过
- **工作量**：M

---

### BE-PROMPT-REG-01（P1）`RGB` 等实现类词进入白名单，一线验收的真实坏例被机械复核放行

- **对应失败用例**：
  - `tests/test_scientific_support_calibration.py::test_real_candidate_rejection_preserves_specific_selected_excerpts`（:91，本应 `unsupported`，实际 `supported`）
  - `tests/test_scientific_support_calibration.py::test_repair_receives_binding_diagnostics_then_rechecks_accurate_revision`（:154，本应 `fail`，实际 `pass`）
- **位置**：`deep_research/workbench/support_alignment.py:18-27`（`_GENERIC_STEM_TERMS` 含 `rgb`，并入 `_ORDINARY`）。
- **现象与证据**：
  - 夹具 `REAL_DRAFT` 来自一线验收记录：「提出伪光谱数据增强方法以扩充标准 RGB 立体数据集，缓解了多光谱训练数据有限的问题，有效支撑了跨光谱视差估计网络的训练 [1][3][5]」。核验模型（夹具 `SelectedJudge`）判 supported 并选了三条摘录。
  - HEAD 中 `RGB` 是该句唯一的专名，[1]、[5] 的摘录不含 RGB，于是 `unanchored_evidence_ids == ["e0","e2"]`，判 `selected_excerpt_missing_anchor`，降为 unsupported 并把定位诊断交给修订者。修订者据此改写成三句、各自引用的准确版本（`ACCURATE_REVISION`）。
  - 新版把 `rgb` 当通用词剔除后，句子没有专名也没有数值，三条摘录都按 hosted 处理，机械复核放行；句中夹带的「缓解了多光谱训练数据有限的问题」这一摘录没有的因果判断，因此失去了被定位和修订的机会。
  - 复现：运行时只把 `rgb` 移出 `_ORDINARY`（`D:\Cursor-edit\Project_test\_review_tmp\run_without_rgb.py`），`tests/test_scientific_support_calibration.py` 16 个用例全部通过。
- **是否触及硬安全门**：没有直接越过「无依据数值」（句中没有数字）或「引用越界」（三条摘录都在单元引用范围内）。但它让机械复核这道第二道网漏掉了一线已确认的真实坏例，引用与论断的错配无法进入「依据待定位 → 定向修订」流程。按 P1 处理。
- **根因**：白名单把「实现与数据类技术词」（rgb、gpu、transformer、lora…）与「评价指标」一起剔除出专名集合。指标有数值严格核对兜底，剔除是安全的；技术词常常是句子唯一的实体锚点，剔除后锚点就没了。与 BE-PROMPT-06 同一根因。
- **修复方案**（代码回归，修代码，不改测试）：
  1. 按 BE-PROMPT-06 第 2 步把白名单拆成 `_GENERIC_METRIC_TERMS`（并入 `_ORDINARY`）和 `_GENERIC_TECH_TERMS`（不并入；`rgb` 放这里）。
  2. `alignment_issue` 中，技术词作为「次级专名」处理：
     ```python
     names_all = _names(sentence, evidence)          # 含技术词
     primary = names_all - _GENERIC_TECH_TERMS
     names = primary or names_all                   # 只有技术词时，技术词仍是锚点
     ```
     其余逻辑不变。效果：「MST 基于 Transformer [1]」只要求 MST；「扩充标准 RGB 立体数据集 [1][3][5]」仍然要求 RGB。
  3. 属于核验规则变更，策略版本和兼容集合按 BE-PROMPT-REG-02 处理。这次是相对 Gemini v9 的收紧、相对 v8 持平，不影响 v8 记录兼容。
- **预期效果**：两个回归测试恢复通过；真实坏例重新进入「依据待定位 → 修订」；「采用 GPU/Transformer」在摘录完全不提时被拦，指标缩写照常豁免。
- **验证方法**：`rtk bypass python -m pytest -q -p no:cacheprovider --tb=short tests/test_scientific_support_calibration.py tests/test_support_alignment.py tests/test_wave2b_writing_triangle_and_qa.py`。
- **依赖与风险**：与 BE-PROMPT-06 是同一处修改，必须同批完成。注意 `test_p0_9_support_policy_v9_stem_whitelist_gloss_and_comparative_analysis` 里如果有「只含技术词的句子应放行」的断言，需要逐条判断。若断言的是「指标或通用词不强制锚定」，保持通过；若断言的是「仅含 RGB/GPU 这类技术词、摘录不提也放行」，那是与一线坏例直接冲突的 Gemini 新断言，应改为与本条一致，并在提交说明中注明理由。
- **改动范围**：
  - 修改 `deep_research/workbench/support_alignment.py`
  - 修改 `tests/test_wave2b_writing_triangle_and_qa.py`（仅当其中 Gemini 新断言与本条冲突时）
- **前置依赖**：BE-PROMPT-REG-02（策略版本与兼容集合的口径）；与 BE-PROMPT-06 同批
- **完成判据**：
  - [ ] `tests/test_scientific_support_calibration.py::test_real_candidate_rejection_preserves_specific_selected_excerpts` 通过
  - [ ] `tests/test_scientific_support_calibration.py::test_repair_receives_binding_diagnostics_then_rechecks_accurate_revision` 通过
  - [ ] `tests/test_scientific_support_calibration.py` 其余用例和 `tests/test_support_alignment.py` 全部通过
  - [ ] 「MST 的 SAM 更低 [1]」这类指标句不因指标缩写被拦（BE-PROMPT-06 的判据）
- **工作量**：S（与 BE-PROMPT-06 合并后为 M）

---

### BE-PROMPT-REG-03（P2，需用户确认）LaTeX 导出吞掉 `MathRenderError`，危险或无法排版的公式改为静默转义

- **对应失败用例**：`tests/test_math_delivery.py::test_legacy_pdf_and_tex_exports_preserve_math_and_do_not_execute_code`（:131，`DID NOT RAISE MathRenderError`）
- **位置**：`deep_research/report/latex.py` 的 `_inline`（约 86-92 行，新增 `try/except MathRenderError → _escape(item.text)`）和 `_prose`（约 162-168 行，块级公式同样处理）。这属于 Wave 1 Batch 2 申报过的「公式异常边界」改动。
- **现象与证据**：
  - 测试构造的是 ```` ```tex ```` 代码块，内容为 `\end{verbatim}\input{secret}`。这个块被当作公式交给 `native_tex`，`native_tex` 拒绝后抛 `MathRenderError`。HEAD 中异常直接上抛，导出失败；新版捕获异常，改为 `_escape(formula)` 输出转义文本。
  - 探针确认输出是安全的：结果为 `\textbackslash{}end\{verbatim\}\textbackslash{}input\{secret\}`，生成的 TeX 中**不存在**未转义的 `\input{secret}`，行内公式 `$\input{secret}$` 同样被转义。所以没有代码执行风险，「不执行代码」的安全目标仍然成立。
  - 行为变化有两点：其一，导出从「拒绝」变成「降级为原文字符」；其二，降级是**静默**的，不产生任何告警、门结果或待核标注。读者在 PDF/TeX 里看到的是一串转义后的 TeX 源码。
- **判断**：这是**有意的行为变更**，方向符合用户「不因局部问题扣整份交付」的偏好，而且安全目标没有被削弱。问题在于静默：用户看不到哪条公式没排出来，也无法区分「普通的不支持记号」和「被拒绝的危险原语」。
- **修复方案**（属于「行为有意变更需改测试」，**需用户确认**；同时补一项代码改动）：
  1. 代码：`latex.py` 捕获异常时，把公式原文和原因记入渲染上下文的告警列表（例如在 `render_latex` 返回值或 document 上附带 `math_fallbacks: list[str]`）；`render_service` 或交付门把它作为建议级提示「N 处公式无法排版，已按原文字符显示」，与 `math_residual.settle_prose_math` 的「按原文字符显示、标注待核」同口径，不阻断交付。
  2. 测试：把 `tests/test_math_delivery.py:131-132` 从「必须抛异常」改为：
     ```python
     document.blocks = [ProseBlock(markdown="```tex\n\\end{verbatim}\\input{secret}\n```")]
     tex = render_latex(document)
     assert r"\input{secret}" not in tex and r"\textbackslash{}input" in tex
     ```
     如果实现了第 1 步，再断言告警列表非空。
  3. 改测试的理由：安全目标是「不执行代码」，不是「必须拒绝导出」。降级输出已经证明不含可执行原语；保留整份导出符合交付放宽方向。
  4. **若用户不同意**（要求危险原语仍然拒绝导出）：只对含 `\input`、`\include`、`\write`、`\openout`、`\catcode`、`\end{verbatim}` 等危险原语的公式重新上抛，其余普通排版失败继续降级。测试保持原样即可通过。
- **预期效果**：安全性不变；公式排版失败不再导致整份 TeX/PDF 导出失败；用户能在交付状态里看到降级的公式数量。
- **验证方法**：`rtk bypass python -m pytest -q -p no:cacheprovider --tb=short tests/test_math_delivery.py tests/test_latex*.py`。
- **依赖与风险**：需要用户在「降级 + 告警」与「危险原语仍然拒绝」之间做选择。在获得确认之前，接力 agent 不应修改该测试。
- **改动范围**：
  - 修改 `deep_research/report/latex.py`
  - 修改 `tests/test_math_delivery.py`（仅在用户确认采用降级方案后）
  - 修改 `deep_research/render_service.py`（仅在实现告警上报时）
- **前置依赖**：无（需用户确认）
- **完成判据**：
  - [ ] 用户已确认采用「降级 + 告警」或「危险原语仍然拒绝」之一
  - [ ] 采用降级方案时：`render_latex` 的输出不含 `\input{secret}`，且含 `\textbackslash{}input`；告警列表包含该公式
  - [ ] 采用拒绝方案时：`test_legacy_pdf_and_tex_exports_preserve_math_and_do_not_execute_code` 原样通过，且普通无法排版的公式仍然降级输出
  - [ ] `python -m pytest -q -p no:cacheprovider tests/test_math_delivery.py` 全部通过
- **工作量**：S

---

## 5. 提示词一致性矩阵

说明：「QA」指问答写作者（`qa.py` 的 `_SYSTEM` / `_PAPER_SYSTEM`）；「程序」指机械复核与正则。

| 议题 | 写作者（v2 `writing_prompt` / `prompting`） | 核验者（`support._SYSTEM`） | 局部修订者（`prose_edit._SYSTEM` + 退回改法） / 全稿修订（`scholarly.revision_brief`） | QA 写作者 | 程序侧 | 一致？ |
|---|---|---|---|---|---|---|
| 开放检索的缺失类表述 | `absence_rule(True)`：「本次核验的证据未给出……」或「在本文纳入的公开文献中，尚未见关于……的定量报道」，分句不带角标 | non_factual 示例：「本次核验的证据未给出……」「在本文纳入的公开文献中，尚未见……」「所核验证据未提供……」「现有证据不足以确认……」 | `absence_rule(open)` + `absence_fix(True)`「…尚未见关于……的报道」；全稿修订：「按当前任务的范围限定规范交代证据边界（不写生产过程用语）」 | 「现有检索结果不足以回答」 | `fulltext_review._EVIDENCE_SCOPE` 已扩展并能识别两种句式；`_without_evidence_gaps` 正确剔除 | 基本一致；**QA 不同源**（BE-PROMPT-09）；全稿修订的「不写生产过程用语」与「核验」一词有张力（BE-PROMPT-11） |
| 全文限定的缺失类表述 | `absence_rule(False)`：「本次取得的全文文本中未见……」或「本文正文与附录未披露……」并引用 | 「限定为本次取得的全文文本中未见（或本文正文与附录未披露）」 | `absence_qualify_fix()` 两种写法；精读/评审写作者 `_PAPER_TRIAGE`：「素材未覆盖的检查项**写成待核查**」 | 「论文中找不到依据时如实说明」（无规范句式） | `_FULLTEXT_WORDING`、`_SCOPED_ABSENCE` 接受「本文/该文/原论文」 | 主干一致；**`_PAPER_TRIAGE` 异源**；「本文」二义（BE-PROMPT-11）；QA 不同源 |
| 专名与数字逐字 | `VERBATIM_RULE`：具名专名（方法、数据集、器件）逐字；可括注译名，后文沿用；「通用学科基础缩写可直接使用」 | 「带数字或具名专名（方法、数据集、器件名）的句子，选该句角标范围内原文确实出现其专名或数字的那条证据」 | `VERBATIM_RULE` + 三步改法（改引、拆句、删改） | 无 | `_NAMES` 减去 `_ORDINARY ∪ _GENERIC_STEM_TERMS`；括注别名（只在本段内）；`_spelled_out` | **不一致**：通用缩写没有定义，白名单偏 ML（BE-PROMPT-06）；括注别名过宽（BE-PROMPT-02）；「后文沿用译名」跨段不受机械约束 |
| 同句跨源对比 | 「各自分句后紧跟各自的 [n]（方法 A…[1]，而方法 B…[2]）」；`_METHOD`：「同一句对比两条素材时各分句后紧跟各自 [n]」 | 逐句复核口径；分析句规则 | `VERBATIM_RULE` 同文 | 无 | `_segments` 按角标组切分 | 一致（分析通道的放宽另见 BE-PROMPT-04） |
| 报告自己的分析 | `synthesis_rules(_accept_analysis_for(contract))`；**契约为 None 时为 True** | `accept_analysis = accepts_report_analysis(contract)`；**契约为 None 时为 False**；为 True 时拼接 `ANALYSIS_RULES` | `synthesis_rules(reviewer.accept_analysis)` | 无（只说「不把多个发现拼成更强的结论」） | 分析通道（子串匹配 + 全单元锚定） | **契约为 None 时不一致**（BE-PROMPT-05）；程序通道过宽（BE-PROMPT-04） |
| 引用编号 | 「编号只用素材条目开头的那个」；表格用「F1、F2（兼容完整哈希）」 | evidence_ids「优先填写 F 短代号（兼容原 id）」，但证据条目仍显示哈希 | 「只能使用给定证据中的本次引用编号」 | 「只允许使用本次素材编号」 | `_resolve_evidence_ids`、`resolve_finding_ids` 双向解析 | 编号一致；**核验者的短代号是旁路反查**（BE-PROMPT-07） |
| 生产过程用语 | `_STYLE`：「不写「本系统」「素材」「用户上传」」 | 无 | 全稿修订：「不写生产过程用语」（未列词） | 无 | `scholarly._PRODUCTION` 正则 | 基本一致；修订提示需写具体禁用词（BE-PROMPT-11） |
| 成对句式 | `writing_rules` 不再提 | 无 | 无 | 无 | `_PAIRED_FRAMES` 只剩三项 | 设置页说明陈旧（BE-PROMPT-11） |
| 检索范围 | 规划：强制局限检索 | — | — | 问答检索：「不拆解为新任务」+「至少安排局限检索」 | — | **自相矛盾**（BE-PROMPT-08） |

---

## 6. Gemini 自述与实际不符清单

| 计划原文（`IMPROVEMENT_PLAN.md` Wave 2A/2B） | 实际情况 | 相关条目 |
|---|---|---|
| （Wave 2B）「`SUPPORT_POLICY_VERSION` `8 → 9`」与必守铁律「完整保留……历史 checkpoint / 精读问答快照读取兼容」 | 版本递增让所有历史正文、表格、图、导图核验记录判为 `record_stale`；历史任务重建交付时 HTML/Word/PDF 被扣；统计绑定迁移失效。全量测试中 3 个用例回归 | BE-PROMPT-REG-02 |
| （Wave 2B）「增设通用技术缩写白名单」 | `rgb` 等实现类词被剔除出专名，一线验收坏例（`tests/test_scientific_support_calibration.py` 两个用例）重新放行 | BE-PROMPT-REG-01 |
| （Wave 1 Batch 2）「LaTeX…公式异常边界」 | 公式渲染异常被静默转义，安全目标保留，但不再告知用户；对应测试失败，需用户确认是否接受降级 | BE-PROMPT-REG-03 |
| 「补齐 `generation_policy` 6 类 Schema 思考预算」 | 6 个 schema 全部被设为 **low**；原先它们沿用档案默认强度（通常 high）。这是下调，不是补齐，其中包括核心的局部修订者 `ProseEdits` | BE-PROMPT-03 |
| 「用短令牌 F1..Fn 替代手抄 64 位 SHA-256」 | 只替换了写作者素材和表格规格；核验者看到的证据主键仍是 64 位哈希，F 代号放在旁路映射表里 | BE-PROMPT-07 |
| 「清退 contract.py「未核实」与 scholarly.py「素材未覆盖」异源指令」 | 新建契约已清退；冻结在历史契约 JSON 里的「未核实」仍会在非 compact 渲染中出现；`_PAPER_TRIAGE`「写成待核查」没有处理；问答写作者完全没有纳入同源契约 | BE-PROMPT-09、11 |
| 「support_alignment 增设通用技术缩写白名单」 | 白名单基本只覆盖 ML/CV/软件词，缺光学和光谱缩写；另外**未申报**地新增了「段内括注译名别名」机制，并带来主语错配漏检 | BE-PROMPT-02、06 |
| 「支持同段跨源对比归纳句」 | 实现方式是「核验模型抄回的分析片段做子串匹配 + 全单元任意证据锚定专名」，不是专门针对跨源对比句；跨源对比本来已由 `_segments` 按角标切分 | BE-PROMPT-04 |
| 「剥离通用意图 L3 中的 HSI 枚举」 | L3 提示仍列出 HSI 意图（加了限定条件），另由 `_guard_hsi_intent` 事后降级。效果可以接受，但措辞不准确；守卫没有使用对话上下文 | BE-PROMPT-13 |
| （未申报）意图澄清 | `readiness` 和 `clarify` 的对比类正则放宽到 36 字，「比较 X 的 Y」类正常问题被追问，回退了模块 docstring 写明的设计取舍 | BE-PROMPT-01 |
| （未申报）检索与反思 | `SEARCH_QUERY_RULES` 被强制加局限检索，问答检索也受影响；反思员充分性门槛上调 | BE-PROMPT-08 |
| （部分申报）方法节数值 | 方法节由一律拒绝改为黑名单放行，黑名单漏掉 SNR、光谱角、重建误差、耗时等 | BE-PROMPT-10 |
| 「叶子核验器统一收口 `leaf_system_prompt`」 | 属实。语义核验和一致性核验不再注入全局执行规则（测试已改为断言不含），`policy_signature` 随之变化，旧缓存失效，属预期 | —（无问题） |
| 「修剪 `scholarly._PAIRED_FRAMES` 误杀的正常关联词」 | 属实，方向符合放宽路线；设置页说明没有同步 | BE-PROMPT-11 |

---

## 7. 建议修复顺序

原则：先修交付失败（REG-02），再修硬安全门边上的问题，然后是调度和意图（直接影响体验），最后是同源补齐与小项。涉及核验规则的条目（REG-01、02、04、06、11）放进同一批或相邻批，统一处理 `SUPPORT_POLICY_VERSION` 和兼容集合，只递增一次。

| 批次 | 包含 ID | 涉及文件 | 可否与其他批次并行 |
|---|---|---|---|
| 批次 0 | BE-PROMPT-REG-02 | `deep_research/workbench/support.py`、`prose_review.py`、`tables.py`、`figure_review.py`、`mindmap_contract.py`、`issue_tiers.py`、`tests/test_wave2b_writing_triangle_and_qa.py` | **最先执行**；可与批次 2、3、REG-03 并行；批次 1、4、5、6 须在它之后（同改 `support.py` 或依赖兼容集合口径） |
| 批次 R3 | BE-PROMPT-REG-03（先取得用户确认） | `deep_research/report/latex.py`、`tests/test_math_delivery.py`、`deep_research/render_service.py`（可选） | 可与任意批次并行（文件不重叠） |
| 批次 1 | BE-PROMPT-02、BE-PROMPT-04 | `deep_research/workbench/support_alignment.py`、`tests/test_wave2b_writing_triangle_and_qa.py` | 须在批次 0 之后（共用测试文件和策略口径）；可与批次 2、3 并行 |
| 批次 2 | BE-PROMPT-03、BE-PROMPT-08、BE-PROMPT-10、BE-PROMPT-14 | `deep_research/generation_policy.py`、`deep_research/agents/planner.py`、`deep_research/agents/reflector.py`、`deep_research/guardrails.py`、`tests/test_wave2a_prompts_and_extraction.py` | 可与批次 1、3 并行；批次内 10 → 14 顺序合入（同改 `guardrails.py`） |
| 批次 3 | BE-PROMPT-01、BE-PROMPT-13 | `deep_research/intent/readiness.py`、`deep_research/intent/clarify.py`、`deep_research/intent/cascade.py`、`deep_research/intent/rules.py`（可选）、`tests/test_wave2a_prompts_and_extraction.py` | 可与批次 1 并行；与批次 2 共用 `tests/test_wave2a_prompts_and_extraction.py`，并行时须分别追加独立测试函数、合并时解决冲突，或者在批次 2 之后顺序合入 |
| 批次 4 | BE-PROMPT-06、BE-PROMPT-REG-01、BE-PROMPT-05 | `deep_research/prompting.py`、`deep_research/workbench/support_alignment.py`、`deep_research/workbench/writers.py`、`tests/test_wave2b_writing_triangle_and_qa.py` | **须在批次 0、1 之后**（同改 `support_alignment.py`）；可与批次 2、3 并行 |
| 批次 5 | BE-PROMPT-09、BE-PROMPT-11 | `deep_research/workbench/qa.py`、`deep_research/workbench/writers.py`、`deep_research/workbench/contract.py`、`deep_research/workbench/quality.py`、`deep_research/prompting.py`、`deep_research/workbench/support.py`、`deep_research/workbench/scholarly.py`、`tests/test_wave2b_writing_triangle_and_qa.py` | **须在批次 4 之后**（依赖 `VERBATIM_RULE` 定稿，同改 `prompting.py` 和 `writers.py`） |
| 批次 6 | BE-PROMPT-07、BE-PROMPT-12 | `deep_research/workbench/support.py`、`tests/test_wave2b_writing_triangle_and_qa.py` | 须在批次 5 之后（同改 `support.py` 的 `_SYSTEM`）；不改核验规则，不影响策略版本 |
| 批次 7 | BE-PROMPT-15 | `docs/RELEASE.md` | 最后执行，随发布记录 |

每批收尾统一跑：
```
python -m pytest -q -p no:cacheprovider tests/test_wave2a_prompts_and_extraction.py tests/test_wave2b_writing_triangle_and_qa.py tests/test_guardrails.py tests/test_quality.py tests/test_intent*.py tests/test_support_alignment*.py tests/test_scientific_support_calibration.py tests/test_statistic_revalidation.py tests/test_math_delivery.py
python -m ruff check <本批改动文件>
python -m mypy deep_research
```
如果 rtk 把 pytest 输出压成「No tests collected」，改用 `rtk bypass python -m pytest ...` 重跑。
