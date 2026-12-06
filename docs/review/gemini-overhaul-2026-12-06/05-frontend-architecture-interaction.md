# 05 · 前端应用架构 / 状态与数据流 / 交互逻辑 / 性能 / 测试质量 审查报告

> 审查对象：Gemini 大版本改进（相对 HEAD `10242e4` 的全部未提交前端改动）
> 审查日期：2026-12-06 · 审查方式：只读静态审查 + 运行时探针
> 不含：阅读器 PDF 组件（PdfViewer / PdfWordLookup / ReaderPage 内部）与纯视觉 CSS（另有专人审查）

---

## 1. 范围与方法

**覆盖文件**：`src/App.tsx`、`src/main.tsx`、`pages/{RunPage,QaPage,NewResearchPage,HistoryPage,LibraryPage,SettingsPage,AgentSquarePage}.tsx`、`components/{ToastProvider,ConfirmDialog,EventTimeline,EvidencePanel,ReportView,ReportActions,DeliverablesPanel,RunTaskSummary,WorkflowStatePanel,StatsBar,ObservationDeck,QaMessage,ModelProfileEditor,SearchProfilesManager,SearchKeyCard,TagEditor,AttachmentDropzone,TaskTemplatePicker,BuiltinRoleGallery}.tsx`、`hooks/{useResearchStream,useQaStreamSession,useWorkbench,useConversations,useThreadScroll,useFocusTrap,useEvidenceFocus}.ts`、`lib/{motion,hsiTables,theme,onboarding,behaviors,researchDraft}.ts`，以及被删除文件（`ReaderViewSwitch.tsx`、`lib/pageBackdrop.ts`、`ReaderTranslationPanel*`、`UploadedPaperReader.tsx`、`usePdfTranslationLocation.ts`、`reader-translation.css`）的残留引用。

**方法**：
1. `git diff HEAD -- <file>` 与 `git show HEAD:<path>` 逐文件对照新旧行为；
2. 以「新建任务 → 运行 → 报告/证据 → 导出 → 追问/续跑；问答；设置模型与 Key；角色分配；资料库导入；任务记录」逐流程走查；
3. 对关键假设写运行时探针：`D:\Cursor-edit\Project_test\_review_tmp\probe_mutate_callbacks.mjs`（直接驱动 `@tanstack/query-core@5.101.0` 的 `MutationObserver`，验证同一 mutation 连续 `mutate` 时 per-call 回调的触发次数）；
4. 统计各 `*.test.tsx` 中被删除/新增的 `expect` 与 `it`，逐条看被删断言是否属于「放宽」。

**已知基线（调度方提供，本路未重复）**：tsc / eslint 零错误；vitest 97 文件 788 用例全过；build 与 check:bundle 通过（CSS gzip 69,762B，高于计划目标 ≤55 KiB 与旧基线 61.8 KiB）。

**删除文件残留检查**：`ReaderViewSwitch`、`pageBackdrop`、`usePdfTranslationLocation`、`UploadedPaperReader`、`ReaderTranslationPanel/Passages`、`reader-translation.css`、`controlled-reader-translation.spec.ts` 在 `src/`、`tests/`、样式与配置中均**无残留引用**（CONFIRMED）。`usePageBackdrop`（指针跟随台灯）随 `App.tsx` 一并移除，属有意的视觉删减；`ReaderViewSwitch` 的功能替代属阅读器范畴，交由阅读器审查路线判断。

---

## 2. 总体结论

1. 静态检查全绿掩盖了一处**确认的 P0**：角色分配矩阵 V2 的批量保存在 ≥2 项变更时永久卡在「正在保存…」，且之后再也无法保存任何矩阵改动（直到刷新页面）；根因是 React Query v5 同一 `useMutation` 连续 `mutate` 只回调最后一次，已用探针复现。
2. 另有 3 条 P1：矩阵绑定模型会静默**重新启用**用户已停用的自定义角色卡（连同其自定义指令）；资料库「停止导入」只是放弃等待、不终止服务端请求，进行中的文件被误报为「未导入」并保留，重试即重复入库；批量保存部分失败完全无提示。
3. Toast / ConfirmDialog 基础设施本身质量尚可（焦点陷阱、Esc、遮罩误触、Promise 悬空都处理了），但页面级单测全部走 `window.confirm` 降级分支，真实对话框路径没有任何页面集成测试；矩阵保存、停止导入、TOC 跳转等新交互也都没有测试覆盖到行为本身。
4. 多项 Gemini 自述与实际不符：「多 Key 池单 Key 熔断/冷却控制」完全不存在，「50 字微样本试跑探针」只是复用原有 `testModel` 接口，「实时翻译低思考锁 已自动启用」是写死的静态文案，`ElapsedTicker` 的 250ms/1000ms 分档未实现，「采用真实 UI 确认框并同步升级单测」未做。
5. 体验层面的主要回归集中在：首访深链用户中途回首页被欢迎扉页整屏遮挡、完成态默认折叠「任务摘要/工作流状态」（含高光谱领域档案说明）、首页删除了高光谱领域档案提示、任务记录对访客与未完成任务展示必然走不通的「继续追问」。
6. SSE 重连改为无上限指数退避、QA 活动批处理、`useConversations` 稳定引用、`QaMessageView` memo 恢复、`ReportView` 拆分 `ActiveCitationContext` 等性能/稳健性改动经核对**基本正确**，未发现竞态或泄漏。

---

## 3. 问题清单总表

| ID | 级别 | 标题 | 文件 | 置信度 |
|---|---|---|---|---|
| FE-ARCH-01 | P0 | 角色矩阵批量保存在 ≥2 项变更时永久卡死，且部分失败无任何提示 | pages/AgentSquarePage.tsx | CONFIRMED（探针复现） |
| FE-ARCH-02 | P1 | 矩阵绑定模型会静默重新启用已停用的自定义角色卡（含自定义指令） | pages/AgentSquarePage.tsx | CONFIRMED |
| FE-ARCH-03 | P1 | 资料库「停止导入」不终止服务端请求，进行中文件被误报为未导入并保留，重试导致重复入库 | pages/LibraryPage.tsx | CONFIRMED |
| FE-UX-04 | P2 | 首访经深链进入的用户，会话中途点「工作台」被欢迎扉页整屏遮挡 | App.tsx | CONFIRMED |
| FE-UX-05 | P2 | 任务记录「继续追问」对访客与未完成任务也展示，访客点后进入权限拦截页 | pages/HistoryPage.tsx | CONFIRMED |
| FE-UX-06 | P2 | 任务记录「带入工作台」静默覆盖工作台已有草稿，且丢失原场景 | pages/HistoryPage.tsx | CONFIRMED |
| FE-ARCH-07 | P2 | 未保存变更保护不完整：设置页只拦 `<a>`，顶栏按钮/浏览器后退不拦；角色矩阵完全无离开保护 | pages/SettingsPage.tsx、pages/AgentSquarePage.tsx | CONFIRMED |
| FE-UX-08 | P2 | 完成态默认折叠遥测抽屉，「任务摘要 / 工作流状态 / 领域档案」被隐藏；且 `hidden` 仍全量渲染 | pages/RunPage.tsx | CONFIRMED |
| FE-UX-09 | P2 | 首页删除高光谱领域档案提示，测试被反转为断言「不出现」 | pages/NewResearchPage.tsx、NewResearchPage.test.tsx | CONFIRMED（需用户表态） |
| FE-ARCH-10 | P2 | 报告章节 TOC 以「下标」对齐 DOM 标题，回退分支与非常规标题下会跳错章节 | pages/RunPage.tsx | 回退分支 CONFIRMED / 其余 PLAUSIBLE |
| FE-UX-11 | P2 | 导出菜单把所有可用文件标为「已验收正式交付」，忽略单项质量状态 | components/ReportActions.tsx | CONFIRMED |
| FE-ARCH-12 | P3 | 右栏对勘页签显示「位置编号」而非正文中的文献编号；无 URL 的引用会切到空白右栏 | pages/RunPage.tsx、components/ReportView.tsx | CONFIRMED |
| FE-ARCH-13 | P3 | 证据面板在宽/窄断点切换时 portal 容器变化，`useEvidenceFocus` 持有旧节点导致面板内点击即关闭 | hooks/useEvidenceFocus.ts、components/EvidencePanel.tsx | PLAUSIBLE |
| FE-UX-14 | P3 | 首页资源预检在每次窗口 focus 时先清空再请求，阻断提示闪烁、与预检面板重复请求 | pages/NewResearchPage.tsx | CONFIRMED |
| FE-UX-15 | P3 | 问答页窄屏会话抽屉无 Esc 关闭与焦点管理 | pages/QaPage.tsx | CONFIRMED |
| FE-UX-16 | P3 | 运行页审定刻度条「核验文献/核验记录」计数口径混用（含未核验来源数） | pages/RunPage.tsx | CONFIRMED |
| FE-ARCH-17 | P3 | Toast 嵌套 live region 重复播报；被挤出队列的悬停 Toast 计时器条目残留 | components/ToastProvider.tsx | CONFIRMED |
| FE-ARCH-18 | P3 | 设置页 Ctrl+S 在保存进行中可重复提交 | pages/SettingsPage.tsx | CONFIRMED |
| FE-UX-19 | P3 | 角色控制台侧栏「实时翻译低思考锁 已自动启用」为写死文案，不反映真实配置 | pages/AgentSquarePage.tsx | CONFIRMED |

---

## 4. 详细条目

### FE-ARCH-01（P0）角色矩阵批量保存在 ≥2 项变更时永久卡死，且部分失败无任何提示

- **位置**：`frontend/src/pages/AgentSquarePage.tsx:198-250`（`commitMatrixChanges`），`:621`（错误展示）。
- **现象与证据**：
  ```ts
  for (const { role, nextProfileId } of dirtyEntries) {
    const doneOne = (ok: boolean) => { if (!ok) failed += 1; remaining -= 1
      if (remaining <= 0) { setSavingBatch(false); if (failed === 0) { setDraftBindings(new Map()); toast.show(...) } } }
    if (existing) agentM.update.mutate({...}, { onSuccess: () => doneOne(true), onError: () => doneOne(false) })
    else agentM.create.mutate({...}, { onSuccess: () => doneOne(true), onError: () => doneOne(false) })
  }
  ```
  `@tanstack/query-core@5.101.0` 的 `MutationObserver.mutate()` 每次都会覆盖 `#mutateOptions` 并把 observer 从上一次 mutation 上摘下（`mutationObserver.js:57-61`），因此**同一 hook 上连续 `mutate` 只有最后一次的 per-call 回调会触发**。探针 `_review_tmp/probe_mutate_callbacks.mjs` 运行结果：`mutate 调用 4 次，per-call onSuccess 触发次数 = 1 值 = [4]`。
  于是只要变更集中有 ≥2 项走 `update`（或 ≥2 项走 `create`），`remaining` 永远到不了 0：`savingBatch` 恒为 `true`。
  另：`failed > 0` 分支没有任何 toast/错误展示；`:621` 只显示 `agentM.update.error`——它只反映最后一次 mutation，前面失败的项不可见。
- **对用户的影响**：管理员在「角色分配矩阵」点「套用至『推理与核验组』」（4 个角色）→「保存 4 项变更」。请求其实全部发出且大概率成功，但按钮一直显示「正在保存…」、无成功提示；服务端数据回刷后脏变更栏消失，看似完成。随后再改任何一个角色，「保存」「撤销变更」按钮都处于禁用（`disabled={savingBatch}`），Ctrl+S 也被 `if (... savingBatch) return` 拦下——**直到刷新页面都无法再保存矩阵**。若部分失败，用户完全不知道哪几个角色没生效。
- **根因**：把「每次调用的回调」当成每个 mutation 独立的完成通知使用；且失败汇总缺失。
- **修复方案**：
  1. 改为 `mutateAsync` + `Promise.allSettled`，每个 mutation 的 promise 独立 resolve（`execute()` 返回各自的 promise，不受 observer 覆盖影响）；
  2. 用 ref 防重入，`finally` 中必定复位 `savingBatch`；
  3. 成功项从 `draftBindings` 删除，失败项保留并汇总提示：
  ```ts
  const savingRef = useRef(false)
  const commitMatrixChanges = useCallback(async () => {
    if (!dirtyEntries.length || savingRef.current) return
    savingRef.current = true
    setSavingBatch(true)
    try {
      const results = await Promise.allSettled(
        dirtyEntries.map(({ role, nextProfileId }) => {
          const existing = overridesMap.get(role.name)
          return existing
            ? agentM.update.mutateAsync({ id: existing.id, body: { enabled: true, model_profile_id: nextProfileId } })
            : agentM.create.mutateAsync({ name: role.name, display_name: roleDisplayLabel(role),
                behavior: BUILTIN_BEHAVIORS[role.name], model_profile_id: nextProfileId,
                prompt_mode: 'append', system_prompt: '' })
        }),
      )
      const failedRoles = dirtyEntries.filter((_, i) => results[i].status === 'rejected')
      setDraftBindings((prev) => {
        const next = new Map(prev)
        dirtyEntries.forEach(({ role }, i) => { if (results[i].status === 'fulfilled') next.delete(role.name) })
        return next
      })
      if (failedRoles.length === 0) toast.show({ tone: 'success', title: `已保存 ${dirtyEntries.length} 项角色模型分配` })
      else toast.show({ tone: 'error', title: `${failedRoles.length} 项未保存`,
        detail: failedRoles.map((e) => roleDisplayLabel(e.role)).join('、') + '，可再次保存重试' })
    } finally {
      savingRef.current = false
      setSavingBatch(false)
    }
  }, [dirtyEntries, overridesMap, agentM, toast])
  ```
  4. 页面内同时在脏变更栏下渲染一条 `role="alert"` 的失败清单（不只依赖 Toast 自动消失）。
  5. 如后续担心并发写同一 agents 表导致后端冲突，可改为串行 `for…of await`，逻辑不变。
- **预期效果**：保存 N 项后按钮在请求结束时立即恢复；全部成功显示「已保存 N 项」；部分失败时明确列出失败角色、保留其草稿可重试；之后可以继续修改并保存，无需刷新。
- **验证方法**：在 `AgentSquarePage.test.tsx` 新增用例：`agentUpdate`/`agentCreate` 改为返回 promise 的 `mutateAsync` mock；套用职能组产生 ≥3 项 → 点保存 → 断言按钮恢复「保存」、出现成功提示、脏栏消失；再构造一项 reject → 断言出现失败清单且该行保留「已变更」。注意现有 mock 只提供 `mutate`，需补 `mutateAsync`。
- **依赖与风险**：与 FE-ARCH-02 改同一函数，建议同批；`enabled: true` 的取舍由 FE-ARCH-02 决定。
- **改动范围**：
  - 修改 `frontend/src/pages/AgentSquarePage.tsx`
  - 修改 `frontend/src/pages/AgentSquarePage.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] `npx vitest run src/pages/AgentSquarePage.test.tsx` 通过，且新增用例「批量保存 ≥3 项后按钮恢复可用并提示成功」「部分失败时列出失败角色并保留草稿」
  - [ ] 代码中 `commitMatrixChanges` 不再在循环中调用 `.mutate(`（`grep -n "\.mutate(" AgentSquarePage.tsx` 在该函数内无命中）
  - [ ] 手动：套用职能组→保存→再改一项→可再次保存，无需刷新
- **工作量**：S

---

### FE-ARCH-02（P1）矩阵绑定模型会静默重新启用已停用的自定义角色卡

- **位置**：`frontend/src/pages/AgentSquarePage.tsx:219-230`（update body），`components/BuiltinRoleGallery.tsx`（`isMuted`、`savedProfileId` 计算）。
- **现象与证据**：用户在「已保存的角色专属契约」里把某角色卡「停用」（`enabled:false`），该卡可能带有自定义 `system_prompt` / 检索档案。矩阵把停用卡视为「跟随默认」（`savedProfileId = override.enabled ? ... : null`），用户在矩阵里给这个角色选一个模型后保存，代码发出：
  ```ts
  agentM.update.mutate({ id: existing.id, body: { enabled: true, model_profile_id: nextProfileId } })
  ```
  `enabled: true` 会把整张卡（含停用前的自定义指令）重新启用，界面上没有任何提示。
- **对用户的影响**：用户只想「给 critic 换个模型」，结果之前主动停用的实验性提示词重新进入所有新任务，报告风格/审稿口径悄然变化，且很难追溯原因。
- **根因**：矩阵把「模型绑定」与「角色卡启用」耦合在同一次写入里。
- **修复方案**：
  1. 在 `BuiltinRoleGallery` 行内，对 `override && !override.enabled && override.system_prompt.trim()` 的角色显示一条小字：「该角色有已停用的自定义指令，绑定模型将一并启用」；
  2. `commitMatrixChanges` 开头收集此类条目，若非空先 `await confirm({ title: '将同时启用已停用的自定义指令', message: 角色名列表, confirmLabel: '启用并保存' })`，取消则只保存其余项；
  3. 对 `override && !override.enabled && !override.system_prompt.trim()`（纯模型卡）保持当前行为即可。
- **预期效果**：用户在保存前明确知道哪些角色的自定义指令会恢复生效，可选择继续或放弃。
- **验证方法**：`AgentSquarePage.test.tsx` 新增：mock 一张 `enabled:false` 且带 `system_prompt` 的 override，矩阵改模型→保存→断言出现确认框（无 Provider 时走 `window.confirm` 降级，spy 返回 false）→断言未调用 update。
- **依赖与风险**：与 FE-ARCH-01 同函数，同批改。
- **改动范围**：
  - 修改 `frontend/src/pages/AgentSquarePage.tsx`
  - 修改 `frontend/src/components/BuiltinRoleGallery.tsx`
  - 修改 `frontend/src/pages/AgentSquarePage.test.tsx`
- **前置依赖**：FE-ARCH-01
- **完成判据**：
  - [ ] 新增用例「停用且带自定义指令的角色改模型时先确认」通过
  - [ ] 行内出现「绑定模型将一并启用」提示（测试中 `getByText` 可断言）
  - [ ] 纯模型卡（无 system_prompt）保存不弹确认
- **工作量**：S

---

### FE-ARCH-03（P1）资料库「停止导入」不终止服务端请求，造成误报与重复入库

- **位置**：`frontend/src/pages/LibraryPage.tsx:23-41`（`raceWithAbort`）、`:240`（`stopImport`）、`:259/:288`（`stopped.push(...files.slice(index))`）、`:300`；`hooks/useLibrary.ts:121-129`；`api/client.ts:519`（`importLibrarySource` 无 signal 参数）。
- **现象与证据**：
  ```ts
  const created = await raceWithAbort(importSource.mutateAsync({...}), controller.signal)
  ...
  if (controller.signal.aborted || cause.name === 'AbortError') { stopped.push(...files.slice(index)); break }
  ```
  `raceWithAbort` 只让前端放弃等待，`importSource.mutateAsync` 的 HTTP 请求照常完成、服务端照常入库，`onSuccess` 照常刷新来源列表。但 `files.slice(index)` 把**正在上传的那份文件**也计入「剩余未导入」，提示「剩余 N 个未导入文件已保留」。
- **对用户的影响**：批量导入 10 篇 PDF，第 4 篇上传时点「停止导入」→ 提示剩 7 篇未导入并保留在待导入列表 → 稍后点导入 → 第 4 篇被**重复入库**（两份同名资料、两套分块），后续检索和逐字核验会出现重复证据。
- **根因**：把「取消等待」当作「取消操作」；前端没有真正可中止的请求，后端也无幂等去重。
- **修复方案**（推荐「当前文件完成后停止」语义，避免半上传的不确定状态）：
  1. 去掉对 `mutateAsync` 与 `file.arrayBuffer()` 的 `raceWithAbort` 包裹，改为在**每个文件开始前**检查 `stopRequestedRef.current`；
  2. 按钮文案改为「停止后续导入」，点击后变为禁用态「当前文件完成后停止…」；
  3. 结束提示：`已停止：已完成 ${succeeded} 个，剩余 ${notStarted.length} 个未开始的文件已保留`，`notStarted` 只含未开始的文件；
  4. 单源导入（DOI/URL/正文）同样不要伪中止：要么隐藏「停止」按钮，要么同样等待当前请求结束；
  5. 删除不再使用的 `raceWithAbort`。
- **预期效果**：停止后列表中只保留真正没导入的文件；不会出现重复资料；用户理解「停止」何时生效。
- **验证方法**：`LibraryPage.test.tsx` 新增：`importLibrarySource` 第 2 次调用返回可控 deferred promise；上传 3 个文件 → 第 2 个进行中点击「停止后续导入」→ resolve 第 2 个 → 断言 `importLibrarySource` 共调用 2 次、待导入列表只剩第 3 个、提示含「剩余 1 个」。
- **依赖与风险**：若产品坚持「立即中断」，需后端支持幂等导入（按内容 hash 去重）并给 `importLibrarySource` 传 `signal`，属 BE 改动，不在本条范围。
- **改动范围**：
  - 修改 `frontend/src/pages/LibraryPage.tsx`
  - 修改 `frontend/src/pages/LibraryPage.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] 新增用例「停止后续导入不重复导入进行中文件」通过
  - [ ] `grep -n raceWithAbort frontend/src/pages/LibraryPage.tsx` 无命中
  - [ ] 停止后提示中的剩余数量 = 未开始文件数
- **工作量**：S

---

### FE-UX-04（P2）首访深链用户会话中途回「工作台」被欢迎扉页整屏遮挡

- **位置**：`frontend/src/App.tsx:243`、`:506`；`lib/onboarding.ts`。
- **现象与证据**：
  ```ts
  const showIntro = location.pathname === '/welcome' || (location.pathname === '/' && !introDone)
  ```
  `showIntro` 随每次路由重新计算。首次使用的用户（无 `sr_intro_seen`）从分享链接进入 `/runs/xxx`，正常看报告；随后点顶栏品牌或「工作台」导航到 `/`，欢迎扉页立即以 `data-intro-stage="covered"` 盖住整屏，必须点「进入」才能继续。`App.test.tsx:176` 甚至把「深链后 `/` 显示扉页」写成了预期（只是分两次挂载）。
- **对用户的影响**：工作进行到一半突然被全屏介绍页打断，像是页面跳错；清缓存用户同样会遇到。
- **根因**：「仅首次在 `/` 展示」被实现成「在 `/` 且未看过就展示」，没有区分「入口」与「会话中导航」。
- **修复方案**：
  1. 在 `App` 挂载时冻结入口资格：`const [introEligible] = useState(() => !hasSeenIntro() && (location.pathname === '/' || location.pathname === '/welcome'))`；
  2. `showIntro = location.pathname === '/welcome' || (introEligible && location.pathname === '/' && !introDone)`；
  3. 深链进入（`introEligible=false`）时不标记已看过，下次以 `/` 开新会话仍会展示一次（符合「首次在首页展示」）；
  4. 首次用户从深链进入时，引导 Tour 仍由 `showTour` 控制，不受影响。
- **预期效果**：只有「打开应用即落在首页」的首访会看到扉页；会话内导航永不被扉页打断；显式访问 `/welcome` 照旧可看。
- **验证方法**：`App.test.tsx` 新增用例：`MemoryRouter initialEntries={['/runs/r1']}` 渲染 → 点击「工作台」导航链接 → 断言 `.app-shell` 无 `data-intro-stage`。
- **依赖与风险**：无。
- **改动范围**：
  - 修改 `frontend/src/App.tsx`
  - 修改 `frontend/src/App.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] 新增用例「深链进入后会话内回首页不出现扉页」通过
  - [ ] 原用例「首访 `/` 展示扉页」「`/welcome` 可重看」仍通过
- **工作量**：S

---

### FE-UX-05（P2）任务记录「继续追问」对访客与未完成任务也展示

- **位置**：`frontend/src/pages/HistoryPage.tsx:510-518`（`history-quick-btn` 的 `<Link to="/qa?run=...">`）；对照 `App.tsx:512-514`（reader 访问 `/qa` 即 `forbidden`）、`RunPage.tsx` 中 `canFollowUp` 的状态判定。
- **现象与证据**：「继续追问」链接没有任何条件包裹，`canCreate`（非 reader）只包住了「带入工作台」和删除。reader 角色点击后进入「当前身份没有此操作权限」页；对 `running/error/cancelled` 任务点击后，问答页提示「任务尚未完成…暂不能提问」或「暂无可回查的原文材料」。
- **对用户的影响**：访客看到一列永远走不通的按钮；研究者对运行中/出错任务点「继续追问」得到一个不能提问的页面，属于死按钮。
- **根因**：快捷列没有复用 RunPage 已有的 `canFollowUp` 规则。
- **修复方案**：
  ```tsx
  const canFollowUpRun = canCreate && (run.status === 'done' || run.status === 'needs_review')
  {canFollowUpRun && <Link ...>继续追问</Link>}
  ```
  其余状态不渲染（或渲染禁用按钮并 `title="任务完成后可追问"`，二选一，推荐不渲染以保持表格简洁）。
- **预期效果**：只有能真正追问的行出现「继续追问」；访客的操作列只剩可用操作。
- **验证方法**：`HistoryPage.test.tsx` 新增：reader 上下文 + done 行 → 无「继续追问」；researcher + running 行 → 无；researcher + done 行 → 有且 href 正确。
- **依赖与风险**：无。
- **改动范围**：
  - 修改 `frontend/src/pages/HistoryPage.tsx`
  - 修改 `frontend/src/pages/HistoryPage.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] 新增 3 个场景断言通过
  - [ ] `npx vitest run src/pages/HistoryPage.test.tsx` 全绿
- **工作量**：S

---

### FE-UX-06（P2）「带入工作台」静默覆盖已有草稿且丢失原场景

- **位置**：`frontend/src/pages/HistoryPage.tsx:524-532`；`lib/researchDraft.ts:70`。
- **现象与证据**：
  ```ts
  saveResearchDraft({ query: run.query, params: {}, project_id: '' })
  navigate('/')
  ```
  直接覆写 `localStorage.dr_research_draft`。若工作台里已有用户写了一半的命题，会被无提示替换；`RunSummary` 没有模板字段，带入后场景回到工作台当前默认，原任务是「文献综述」也会变成默认场景。自述称其为「续跑」快捷列，实际只是带入文字。
- **对用户的影响**：写了半小时的研究命题草稿被一次点击清掉且不可恢复。
- **根因**：未检查已有草稿；语义与名称不符。
- **修复方案**：
  1. 点击时 `const existing = loadResearchDraft()`；若 `existing && existing.query.trim() && existing.query.trim() !== run.query.trim()`，先 `await confirm({ title: '替换工作台草稿？', message: '工作台已有未提交的研究命题，带入后将被替换。', confirmLabel: '替换并前往', tone: 'danger' })`；
  2. `title` 改为「仅带入研究命题文字，场景与参数需在工作台重新选择」；
  3. 若后端列表接口后续补了 `template` 字段，再 `navigate('/?template=...')`（本条不改后端）。
- **预期效果**：不会再静默丢草稿；用户对带入内容有正确预期。
- **验证方法**：`HistoryPage.test.tsx`：预置 `localStorage.dr_research_draft` → 点「带入工作台」→ `window.confirm` spy 返回 false → 断言草稿未变、未导航。
- **依赖与风险**：无。
- **改动范围**：
  - 修改 `frontend/src/pages/HistoryPage.tsx`
  - 修改 `frontend/src/pages/HistoryPage.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] 新增用例「已有草稿时带入前确认」通过
  - [ ] 无草稿时直接带入并导航（原行为）仍通过
- **工作量**：S

---

### FE-ARCH-07（P2）未保存变更保护不完整

- **位置**：`frontend/src/pages/SettingsPage.tsx:331-383`（`onDocumentClick` 只匹配 `a[href]`）；`App.tsx:604-607`、`:639`、`:690`（按钮内 `navigate('/welcome')`、`navigate('/history')`）；`pages/AgentSquarePage.tsx`（`draftBindings` 无任何离开保护）。
- **现象与证据**：设置页的守卫在捕获阶段拦截站内 `<a>`；但顶栏「搜索任务记录」「欢迎扉页」按钮以及抽屉里的「欢迎扉页」均为 `<button onClick={() => navigate(...)}>`，不经过守卫；浏览器后退键也不拦（项目用 `createBrowserRouter`，`useBlocker` 可用但未用）。角色矩阵的 `draftBindings` 只是页面 state，切路由即丢，无 `beforeunload`、无拦截。
- **对用户的影响**：改了 6 项设置后点顶栏放大镜去搜记录 → 改动全部丢失且无提示；矩阵里套用了一组模型未保存就点侧栏「设置」→ 草稿丢失。
- **根因**：用 DOM 点击拦截模拟路由守卫，覆盖面不完整。
- **修复方案**：
  1. 新增 `frontend/src/hooks/useUnsavedChangesGuard.ts`，基于 react-router 的 `useBlocker(hasChanges)` + `beforeunload`：
  ```ts
  export function useUnsavedChangesGuard(when: boolean, message: string) {
    const confirm = useConfirm()
    const blocker = useBlocker(({ currentLocation, nextLocation }) =>
      when && currentLocation.pathname + currentLocation.search !== nextLocation.pathname + nextLocation.search)
    useEffect(() => {
      if (blocker.state !== 'blocked') return
      void confirm({ title: '有未保存的更改', message, confirmLabel: '放弃更改并离开', tone: 'danger' })
        .then((ok) => (ok ? blocker.proceed() : blocker.reset()))
    }, [blocker, confirm, message])
    useEffect(() => {
      if (!when) return
      const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
      window.addEventListener('beforeunload', onBeforeUnload)
      return () => window.removeEventListener('beforeunload', onBeforeUnload)
    }, [when])
  }
  ```
  2. SettingsPage 删除 `onDocumentClick` 捕获逻辑与 `beforeunload`，改用该 hook（保留 Ctrl+S 监听）；
  3. AgentSquarePage 以 `dirtyEntries.length > 0` 调用该 hook；
  4. 单测使用 `MemoryRouter` 时 `useBlocker` 需要 data router：页面测试改用 `createMemoryRouter` + `RouterProvider`，或在 hook 内 `try/catch` 降级为不拦截（推荐前者，保证测到真实行为）。
- **预期效果**：任何站内导航方式（链接、按钮、后退）离开有未保存改动的设置页/矩阵时都会弹确认。
- **验证方法**：SettingsPage.test 改为 data router 渲染：改一个数值 → `router.navigate('/history')` → 断言出现确认框；AgentSquarePage.test 同理。
- **依赖与风险**：`useBlocker` 依赖 data router，`main.tsx` 已是 `createBrowserRouter`，生产可用；测试渲染方式需调整（风险在测试改造量）。
- **改动范围**：
  - 新增 `frontend/src/hooks/useUnsavedChangesGuard.ts`
  - 修改 `frontend/src/pages/SettingsPage.tsx`
  - 修改 `frontend/src/pages/AgentSquarePage.tsx`
  - 修改 `frontend/src/pages/SettingsPage.test.tsx`
  - 修改 `frontend/src/pages/AgentSquarePage.test.tsx`
- **前置依赖**：FE-ARCH-01（同文件，避免冲突）
- **完成判据**：
  - [ ] SettingsPage：通过按钮式 `navigate` 与后退离开均出现确认框（新增用例）
  - [ ] AgentSquarePage：有草稿时导航离开出现确认框（新增用例）
  - [ ] `grep -n "onDocumentClick" SettingsPage.tsx` 无命中
- **工作量**：M

---

### FE-UX-08（P2）完成态默认折叠遥测抽屉，任务摘要/工作流状态/领域档案被隐藏

- **位置**：`frontend/src/pages/RunPage.tsx:700-707`（`telemetryOpen = telemetryOpenOverride ?? !dbFinished`）、`:975-1007`（`.run-telemetry-drawer hidden`）；`components/RunTaskSummary.tsx:15,165`（高光谱领域档案说明在此组件内）。
- **现象与证据**：HEAD 中 `RunTaskSummary`、`WorkflowStatePanel` 位于独立的 `.run-dossier`，始终可见；现在与 StatsBar/ObservationDeck 一起放进 `hidden={!telemetryOpen}` 的抽屉，完成态默认隐藏。`RunTaskSummary` 里展示了场景、取证策略和「高光谱计算成像（规划按该学科口径取证…）」领域档案说明。另外 `hidden` 只是 CSS 隐藏，抽屉内组件在流式期间与完成态仍全量渲染，没有 Phase 4 宣称的性能收益。
- **对用户的影响**：打开一份已完成的文献综述，看不到「这次是按什么场景、什么策略、是否按高光谱口径做的」，需要知道去点「展开调度谱系」——这个按钮名称也不暗示里面有任务摘要。
- **根因**：把「诊断遥测」与「任务身份信息」混放在同一抽屉。
- **修复方案**：
  1. 把 `<RunTaskSummary>` 与 `<WorkflowStatePanel>` 移出抽屉，恢复为抽屉之外始终渲染的 `.run-dossier`（保持 HEAD 结构）；`RoleBindingSummary`、`ModelReasoningPanel` 仅运行中显示，可留在抽屉；
  2. 抽屉收起时不挂载重组件：`{telemetryOpen && <div className="run-telemetry-bay">…</div>}`，保留 `ObservationDeck` 的 `key={id}`；若担心展开时丢失 ObservationDeck 内部状态，可只对完成态做条件挂载；
  3. 按钮文案「展开调度谱系」改为「运行遥测」类直白名称（文案约定：按钮保持直白）。
- **预期效果**：完成态首屏仍能直达正文，同时任务身份信息一眼可见；完成态少渲染一批重组件。
- **验证方法**：修改 `RunPage.test.tsx` 中「终态默认折叠遥测抽屉…」用例：断言抽屉收起时 `RunTaskSummary` 文本（如场景名）仍可见；新增 domain_profile='hsi' 场景断言「高光谱计算成像」可见。
- **依赖与风险**：RunPage.layout.test 可能有布局断言需同步；与视觉审查路线的 run-stage.css 结论协调。
- **改动范围**：
  - 修改 `frontend/src/pages/RunPage.tsx`
  - 修改 `frontend/src/pages/RunPage.test.tsx`
  - 修改 `frontend/src/pages/RunPage.layout.test.tsx`（如有断言受影响）
- **前置依赖**：无
- **完成判据**：
  - [ ] 完成态默认可见任务摘要（含领域档案）的用例通过
  - [ ] 抽屉收起时 DOM 中不存在 `.stats-bar`（或等价 StatsBar 根类名）
  - [ ] `npx vitest run src/pages/RunPage*.test.tsx` 全绿
- **工作量**：S

---

### FE-UX-09（P2，需用户表态）首页删除高光谱领域档案提示

- **位置**：`frontend/src/pages/NewResearchPage.tsx`（HEAD 第 938 行附近的提示已删除）；`NewResearchPage.test.tsx`（两条断言被反转为 `not.toBeInTheDocument()`）。
- **现象与证据**：HEAD 在课题调研/文献综述场景下显示「题目属于高光谱 / 计算光学成像时，课题调研与文献综述会自动按该学科口径取证，并在报告中附上由代码渲染的对照表。」新版删除，测试改名为「omits hardcoded HSI domain notes」并反转断言。根据 2026-11-21 产品结构决策，高光谱能力的唯一入口就是「领域档案」自动判定，首页提示是用户唯一能知道这项能力存在的地方；叠加 FE-UX-08，运行页上的领域档案说明也默认被折叠。
- **对用户的影响**：做高光谱方向的用户不再知道系统会按学科口径取证并附对照表，核心差异化能力失去可发现性。
- **根因**：Gemini 将其视为「硬编码文案」清理。
- **修复方案**：恢复该提示，但改为非硬编码：仅当所选模板为课题调研/文献综述时显示，用 `InfoTip` 或一行白话小字呈现（符合「题句 + 白话小字」风格）；恢复两条测试断言为正向。若用户确认要删，则保持现状并在 FE-UX-08 中保证运行页可见。
- **预期效果**：用户在首页即知道高光谱题目会被特殊处理。
- **验证方法**：恢复 `NewResearchPage.test.tsx` 中「keeps a primary deep link and shows the domain note only for topic tasks」的正向断言。
- **依赖与风险**：产品取舍，修复前先向用户确认。
- **改动范围**：
  - 修改 `frontend/src/pages/NewResearchPage.tsx`
  - 修改 `frontend/src/pages/NewResearchPage.test.tsx`
- **前置依赖**：无（需用户确认）
- **完成判据**：
  - [ ] 用户已表态（记录于修复 PR 描述）
  - [ ] 若恢复：课题调研/文献综述可见提示、同行评审/论文精读不可见，两条用例通过
- **工作量**：S

---

### FE-ARCH-10（P2）报告章节 TOC 以下标对齐 DOM 标题，可能跳错章节

- **位置**：`frontend/src/pages/RunPage.tsx:68-113`（`extractReportHeadings`）、`:655-694`（滚动高亮与 `jumpToTocHeading`）；`components/ReportView.tsx:445-470`。
- **现象与证据**：TOC 由原始 markdown 正则提取（仅 ATX `##/###`、跳过代码围栏和「参考文献/参考来源」），而跳转用 `card.querySelectorAll('.markdown-content h2, .markdown-content h3, .structured-document-preview h2, …')[headingIndex]`。两边规则不一致：
  - **回退分支（CONFIRMED）**：markdown 无标题时 TOC 取 `document.sections`，但 `StructuredDocumentPreview` 不把章节标题渲染成 h2/h3（只有一个 `<h3>结构化报告</h3>` 和 h4），点任何 TOC 项都会跳到「结构化报告」或「参考文献」；
  - **PLAUSIBLE**：Setext 标题（`===`/`---` 下划线）、列表/引用块内的 `##`、`$$` 公式块里以 `##` 开头的行、`ReportView` 自身渲染的标题等，会让 DOM 与 TOC 下标错位，其后所有条目跳偏；
  - 新增测试只断言 TOC 条目文字存在，没有测跳转目标。
- **对用户的影响**：长报告里点「第三章」却落到第二章或参考文献，滚动高亮也指错位置。
- **根因**：用两套独立解析结果按下标配对。
- **修复方案**：
  1. 不再自行解析 markdown，改为**从 DOM 构建 TOC**：在报告渲染完成后（`!streaming` 且 markdown/document 变化时）用 `useLayoutEffect` 查询实际 h2/h3，为每个节点设置稳定 `id`（如 `report-sec-${i}`），TOC 渲染 `{ id, level, text: node.textContent }`；
  2. 排除 `.report-references` 内的标题与「结构化报告」标题；
  3. 跳转用 `document.getElementById(id)`，高亮用 `IntersectionObserver`（替代每次 scroll 遍历 `getBoundingClientRect`）；
  4. 删除 `extractReportHeadings` 的 `document.sections` 回退分支。
- **预期效果**：TOC 条目与正文标题一一对应，点击必达对应章节。
- **验证方法**：`RunPage.test.tsx` 新增：markdown 含 Setext 标题 + `## 参考文献` 居中 → 点击 TOC 第 N 项 → 断言 `window.scrollTo` 的目标对应正确标题（mock `getBoundingClientRect`）；以及无 markdown 标题时不渲染 TOC。
- **依赖与风险**：ReportView 懒加载完成时机需等待（`DeferredReportView`），在 effect 中依赖 markdown、document 与渲染完成信号；可借 `MutationObserver` 监听 `.run-report-card` 子树。
- **改动范围**：
  - 修改 `frontend/src/pages/RunPage.tsx`
  - 修改 `frontend/src/pages/RunPage.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] 新增「TOC 点击跳到对应标题」用例通过（含 Setext 与中间参考文献两种情况）
  - [ ] `extractReportHeadings` 中不再有 `document.sections` 回退
- **工作量**：M

---

### FE-UX-11（P2）导出菜单把所有可用文件标为「已验收正式交付」

- **位置**：`frontend/src/components/ReportActions.tsx:200-207`、`:303`。
- **现象与证据**：`readyDeliverables` 只过滤 `item.available !== false` 与格式白名单，不看 `item.status`（`GateStatus`）或 `registry.status`，分组标题却写「已验收正式交付」。对照 `DeliverablesPanel.tsx:558` 会显示 `item.status !== 'pass'` 的状态标签。
- **对用户的影响**：未通过质量门/待复核的 .docx 在顶栏被标成「已验收」，用户据此直接外发，违背「标注后交付」原则（交付不拦，但必须如实标注）。
- **根因**：标题文案与筛选条件不一致。
- **修复方案**：分组标题改为「交付文件」；每项按钮文案后附状态：`item.status === 'pass' ? '' : \` · ${STATUS_META[item.status].label}\``（`STATUS_META` 从 DeliverablesPanel 抽到 `lib/` 共享，或在 ReportActions 内用同一映射）；不阻止下载。
- **预期效果**：下载入口保留，状态如实标注。
- **验证方法**：`ReportActions.test.tsx` 新增：registry 含一项 `status: 'warn'` → 断言菜单项文字含对应状态标签、分组标题不含「已验收」。
- **依赖与风险**：如抽 `STATUS_META`，需同时改 DeliverablesPanel 的 import。
- **改动范围**：
  - 修改 `frontend/src/components/ReportActions.tsx`
  - 修改 `frontend/src/components/ReportActions.test.tsx`
  - 修改 `frontend/src/components/DeliverablesPanel.tsx`（仅当抽取共享映射时）
  - 新增 `frontend/src/lib/deliverableStatus.ts`（仅当抽取共享映射时）
- **前置依赖**：无
- **完成判据**：
  - [ ] `grep -n "已验收正式交付" frontend/src` 无命中
  - [ ] 非 pass 项菜单文字含状态标签的用例通过
- **工作量**：S

---

### FE-ARCH-12（P3）右栏对勘页签编号错位；无 URL 引用切到空白右栏

- **位置**：`frontend/src/pages/RunPage.tsx:1342`；`components/ReportView.tsx:233-235`（`onActiveCitationChange(activeCitation)`）、`:532`（`activeCitation != null && activeUrl` 才渲染 EvidencePanel）。
- **现象与证据**：页签文字 `原位引文对勘 [{activeCitation}]` 用的是引用「位置索引」，正文与证据面板用 `documentNumber(catalog, n)`（文献编号）。有 bibliography catalog 时两者不同（`lib/bibliography.ts:41`）。另外 `onActiveCitationChange` 在 `activeUrl` 为空时也会通知非空，RunPage 把右栏切到 evidence 页签，但 portal 中没有内容，产物与活动被隐藏，只剩空白。
- **对用户的影响**：正文点 [3]，右栏页签显示 [7]；点到没有 URL 的引用时右栏变空白。
- **修复方案**：
  1. `ReportView` 改为回调 `{ location: number, display: number } | null`，且仅在 `activeUrl` 存在时上报非空；
  2. RunPage 页签显示 `display`。
- **预期效果**：编号一致；无证据时右栏保持产物视图。
- **验证方法**：`ReportView.test.tsx` 新增：catalog 映射 location 5→document 2，点击引用，断言回调参数 `display===2`；无 URL 引用时回调为 null。
- **依赖与风险**：无。
- **改动范围**：
  - 修改 `frontend/src/components/ReportView.tsx`
  - 修改 `frontend/src/pages/RunPage.tsx`
  - 修改 `frontend/src/components/ReportView.test.tsx`
- **前置依赖**：FE-ARCH-10（同在 RunPage，建议同批顺序修改）
- **完成判据**：
  - [ ] 新增编号映射与空 URL 两条用例通过
- **工作量**：S

---

### FE-ARCH-13（P3，PLAUSIBLE）断点切换时证据面板点击即关闭

- **位置**：`frontend/src/hooks/useEvidenceFocus.ts:10-51`（effect 依赖 `[]`，闭包捕获 `panel = ref.current`）；`components/EvidencePanel.tsx:446-450`（`portalTarget` 存在时 portal 到右栏，否则 portal 到 body）；`RunPage.tsx:1197`。
- **现象与证据**：证据面板打开时把窗口从 ≥1180px 拖窄（或反向），`evidencePortalTarget` 在右栏宿主与 `null` 之间切换，`createPortal` 容器变化会让面板 DOM 重新挂载，而 `useEvidenceFocus` 的 effect 不重跑，`outside` 处理器里的 `panel` 仍指向已卸载节点，于是在新面板内的任何点击都被判为「外部点击」并关闭面板。
- **对用户的影响**：旋转平板/拖动窗口后，证据面板一点就关。
- **修复方案**：`outside`/`onKey` 内改读 `ref.current`（而非闭包里的 `panel`），`otherPanel` 比较也用 `ref.current`；或在 EvidencePanel 上以 `key={portalTarget ? 'rail' : 'overlay'}` 强制整组件重挂（推荐前者，改动更小）。
- **预期效果**：断点切换后面板仍可正常交互。
- **验证方法**：`EvidencePanel` 相关测试新增：渲染时 `portalTarget=A`，rerender 为 `null`，点击面板内部按钮 → 断言 `onClose` 未被调用。
- **依赖与风险**：无。
- **改动范围**：
  - 修改 `frontend/src/hooks/useEvidenceFocus.ts`
  - 修改或新增 `frontend/src/components/EvidencePanel.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] 新增「portal 容器切换后内部点击不关闭」用例通过
- **工作量**：S

---

### FE-UX-14（P3）首页资源预检在每次窗口 focus 时清空重查

- **位置**：`frontend/src/pages/NewResearchPage.tsx:178-215`（`window.addEventListener('focus', runCheck)`、`setPreflight(null)`）。
- **现象与证据**：每次切回浏览器标签都会 `setPreflight(null)` 再请求 `/api/resource-preflight`，期间 `modelUnready`/`searchUnready` 变 false，阻断提示消失、开始按钮短暂可用，结果回来后又被阻断；与 `ResourcePreflightPanel` 的请求重复。代码里 `'checkResourcePreflight' in apiClient` 的探测写法是为迁就测试 mock，属生产代码迁就测试。
- **修复方案**：改用 React Query：`useQuery({ queryKey: ['resource-preflight', plannedWorkflow || 'deep'], queryFn: ({signal}) => checkResourcePreflight(...), staleTime: 30_000, refetchOnWindowFocus: true })`，React Query 在重取期间保留旧数据（无闪烁）且与 `ResourcePreflightPanel` 共享缓存（若该面板用同一 key）；`dr:config-changed` 事件里 `invalidateQueries(['resource-preflight'])`；删除 `in apiClient` 探测，测试改为 `vi.mock` 提供该函数。
- **预期效果**：切换标签不再闪烁；请求去重。
- **验证方法**：NewResearchPage.guards.test 新增：preflight 返回 `model_ready:false` → 触发 `window` focus → 断言阻断文案始终存在。
- **依赖与风险**：需确认 `ResourcePreflightPanel` 的 query key，统一之。
- **改动范围**：
  - 修改 `frontend/src/pages/NewResearchPage.tsx`
  - 修改 `frontend/src/components/ResourcePreflightPanel.tsx`（仅统一 query key 时）
  - 修改 `frontend/src/pages/NewResearchPage.guards.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] focus 期间阻断文案不消失的用例通过
  - [ ] `grep -n "'checkResourcePreflight' in apiClient" NewResearchPage.tsx` 无命中
- **工作量**：S

---

### FE-UX-15（P3）问答页窄屏会话抽屉无 Esc 与焦点管理

- **位置**：`frontend/src/pages/QaPage.tsx:104`、`:392-420`、`:555-562`；`styles/views/dialogue.css:2526-2561`。
- **现象与证据**：`sidebarOpen` 仅能通过遮罩或关闭按钮关闭；无 Esc 监听、打开时焦点不移入抽屉、关闭后不回到「会话目录」按钮；宽屏下若抽屉处于打开状态再拉宽窗口，`sidebarOpen` 残留为 true（scrim 不可见但状态未复位）。对照同页 `contextOpen` 已实现 Esc 与焦点回归。
- **修复方案**：仿照 `contextOpen` 的 effect：打开时 `requestAnimationFrame(() => closeBtnRef.current?.focus())`，Esc 关闭并聚焦 toggle 按钮；`matchMedia('(max-width: …)')` change 到宽屏时 `setSidebarOpen(false)`。
- **预期效果**：键盘与读屏用户可正常开合会话目录。
- **验证方法**：QaPage.test 新增：点击「会话目录」→ 按 Esc → 断言 `aria-expanded="false"` 且焦点回到按钮。
- **改动范围**：
  - 修改 `frontend/src/pages/QaPage.tsx`
  - 修改 `frontend/src/pages/QaPage.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] Esc 关闭与焦点回归用例通过
- **工作量**：S

---

### FE-UX-16（P3）审定刻度条计数口径混用

- **位置**：`frontend/src/pages/RunPage.tsx:713`。
- **现象与证据**：`verifiedSourceCount = citations.length || stream.stats?.sources || evidenceFindings.length || stream.findings`，`citations` 为空时退到 `stream.stats.sources`（检索到的来源数，未经核验），标签却是「条核验记录」。
- **修复方案**：只用已核验口径：`citations.length > 0 ? {n: citations.length, label: '篇核验文献'} : {n: evidenceFindings.length || stream.findings, label: '条核验发现'}`，去掉 `stats.sources`。
- **验证方法**：RunPage.test 新增：无 citations、`stats.sources=20`、findings=3 → 断言显示「3 条核验发现」。
- **改动范围**：
  - 修改 `frontend/src/pages/RunPage.tsx`
  - 修改 `frontend/src/pages/RunPage.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] 上述用例通过
- **工作量**：S

---

### FE-ARCH-17（P3）Toast 嵌套 live region 与计时器残留

- **位置**：`frontend/src/components/ToastProvider.tsx:144-156`、`:121`。
- **现象与证据**：容器 `aria-live="polite"`，每个条目又是 `role="status"/"alert"` 并带 `aria-live`，嵌套 live region 在 NVDA/VoiceOver 下会重复播报。`setItems(prev => [...prev.slice(-3), …])` 把旧条目挤出时不清理其 `timers` 条目；若该条目正处于悬停暂停状态（`timer: undefined`），条目永远留在 Map 中（轻微泄漏）。
- **修复方案**：容器去掉 `aria-live`，保留 `role="region"` + `aria-label`；条目只用 `role`，删除条目上的 `aria-live`。`push` 中计算被挤出的 id，同步 `clearTimeout` 并 `timers.current.delete`。
- **验证方法**：FeedbackProviders.test 新增：连续 push 5 条 → 断言只剩 4 条，且 `timers` 大小（可通过导出测试钩子或观察被挤出条目不会再触发 dismiss）正确；断言容器无 `aria-live`。
- **改动范围**：
  - 修改 `frontend/src/components/ToastProvider.tsx`
  - 修改 `frontend/src/components/FeedbackProviders.test.tsx`
- **前置依赖**：无
- **完成判据**：
  - [ ] 容器不含 `aria-live` 属性的断言通过
  - [ ] 队列上限 4 条的断言通过
- **工作量**：S

---

### FE-ARCH-18（P3）设置页 Ctrl+S 可在保存进行中重复提交

- **位置**：`frontend/src/pages/SettingsPage.tsx:302-326`（`save`）、`:338-343`（Ctrl+S）。
- **现象与证据**：`save` 未检查 `update.isPending`，保存按钮虽禁用，连按 Ctrl+S 仍会发出第二个带相同 `version` 的请求，后端乐观锁大概率返回冲突错误，页面显示保存失败而实际第一次已成功。
- **修复方案**：`save` 开头 `if (!form || hasInvalidNumDraft || update.isPending) return`。
- **验证方法**：SettingsPage.test：mock 更新为 pending promise，连续两次 Ctrl+S → 断言 `updateConfig` 只调用一次。
- **改动范围**：
  - 修改 `frontend/src/pages/SettingsPage.tsx`
  - 修改 `frontend/src/pages/SettingsPage.test.tsx`
- **前置依赖**：FE-ARCH-07（同文件，后做）
- **完成判据**：
  - [ ] 双击 Ctrl+S 只提交一次的用例通过
- **工作量**：S

---

### FE-UX-19（P3）角色控制台「实时翻译低思考锁 已自动启用」为写死文案

- **位置**：`frontend/src/pages/AgentSquarePage.tsx:411-425`。
- **现象与证据**：`<dd className="is-ok">已自动启用</dd>` 无任何数据来源，始终显示「已启用」；`BuiltinRoleGallery` 中的「实时交互防呆」提示也只是按模型名正则推断。用户会误以为系统强制了低思考档。
- **修复方案**：删除该行；或仅在后端配置可读到对应开关时显示真实状态（当前前端无此字段，推荐删除）。
- **验证方法**：AgentSquarePage.test 断言侧栏不含「实时翻译低思考锁」。
- **改动范围**：
  - 修改 `frontend/src/pages/AgentSquarePage.tsx`
  - 修改 `frontend/src/pages/AgentSquarePage.test.tsx`
- **前置依赖**：FE-ARCH-01（同文件）
- **完成判据**：
  - [ ] 侧栏不再出现写死的「已自动启用」
- **工作量**：S

---

## 5. 核心用户流程走查表

| 流程步骤 | 当前行为 | 问题 | 关联 ID |
|---|---|---|---|
| 首次打开应用（落在 `/`） | 显示欢迎扉页，进入后写 localStorage，之后不再出现 | 正常 | — |
| 首次经分享链接进入 `/runs/x`，再点「工作台」 | 回首页时扉页整屏盖住 | 会话中被打断 | FE-UX-04 |
| 首页输入命题，Ctrl/Cmd+Enter 提交 | `start()` 内有 `submitBlock/busy` 守卫，IME 组合中不触发 | 正常 | — |
| 论文场景粘贴超 2000 字 | 自动分流到正文槽 | 正常（超过正文上限时静默截断，提示未写明，可接受） | — |
| 首页资源预检阻断 | 每次切回标签闪烁 | 提示闪烁、重复请求 | FE-UX-14 |
| 了解高光谱领域处理 | 首页提示已删 | 能力不可发现 | FE-UX-09 |
| 运行页实时流 | SSE 无上限指数退避重连（上限 15s），≥3 次空连接显示断线并启用 4s 详情轮询；终态后停止 | 正常 | — |
| 运行页取消/恢复 | 有 Toast；恢复基线逻辑正确，二次失败可再恢复 | 正常 | — |
| 完成后查看任务信息 | 任务摘要/工作流状态被折叠进「展开调度谱系」 | 关键信息默认不可见 | FE-UX-08 |
| 点 TOC 章节 | 按下标跳转 | 特定报告结构下跳错 | FE-ARCH-10 |
| 点正文引用 [n] | 宽屏在右栏原位对勘 | 页签编号可能与正文不同；无 URL 引用时右栏空白 | FE-ARCH-12、FE-ARCH-13 |
| 导出 | 顶栏菜单含交付文件、Markdown、文档导出，Toast 反馈 | 「已验收」标注失真 | FE-UX-11 |
| 追问（运行页） | 仅 done/needs_review 且非 reader 可见 | 正常 | — |
| 追问（任务记录快捷列） | 所有行、所有角色可见 | 访客/未完成任务走不通 | FE-UX-05 |
| 续跑/带入工作台（任务记录） | 覆写工作台草稿，丢场景 | 草稿丢失 | FE-UX-06 |
| 问答：示例点击 | 仅填草稿、文献检索示例自动勾联网 | 正常（与自述一致） | — |
| 问答：流式中切换会话 | 卸载即中止连接，返回会话后自动续接未完成请求 | 正常（HEAD 中会话列表本就未锁） | — |
| 问答：窄屏会话目录 | 抽屉可开合 | 无 Esc/焦点管理 | FE-UX-15 |
| 设置：改参数后离开 | 只拦截链接点击 | 按钮导航/后退丢改动 | FE-ARCH-07 |
| 设置：Ctrl+S | 可保存 | 保存中可重复提交 | FE-ARCH-18 |
| 角色矩阵：套用职能组 → 保存 | 永久「正在保存…」，之后无法再保存 | 核心配置流程卡死 | FE-ARCH-01 |
| 角色矩阵：给已停用自定义角色绑模型 | 静默重新启用自定义指令 | 任务行为悄然改变 | FE-ARCH-02 |
| 角色矩阵：未保存离开 | 草稿直接丢 | 无保护 | FE-ARCH-07 |
| 模型档案：微样本实测 | 调用原 `/api/models/{id}/test` | 功能可用，但非自述的新探针 | §7 |
| 资料库：批量导入中途停止 | 误报剩余、重试重复入库 | 数据重复 | FE-ARCH-03 |
| 删除会话/任务/资料/档案 | 统一 ConfirmDialog（危险主按钮、默认焦点在「取消」、Esc 取消），成功 Toast | 正常 | — |

---

## 6. 测试被弱化/缺失清单

| 类别 | 位置 | 说明 |
|---|---|---|
| 真实确认框无页面集成测试 | `HistoryPage.test.tsx:114`、`LibraryPage.test.tsx:187`、`SettingsPage.test.tsx:218` | 页面测试不挂 `ConfirmProvider`，全部走 `window.confirm` 降级分支；生产中的 `ConfirmModal` 路径只有 `FeedbackProviders.test.tsx` 的孤立 harness 覆盖。Phase 3 自述「采用真实 UI 确认框并同步升级对应单测」未兑现。建议至少给 HistoryPage 删除流程补一条带 Provider 的用例（点击删除→对话框→确认→断言调用删除）。 |
| 断言反转（产品行为改变） | `NewResearchPage.test.tsx`「keeps a primary deep link…」「说明高光谱…」 | 原断言「文献综述显示学科口径提示」被改为「不显示」，属功能删除被测试固化，见 FE-UX-09。 |
| 新交互只测存在不测行为 | `AgentSquarePage.test.tsx` 新用例 | 只验证套用后出现「已变更」与保存按钮可用，从未点击保存；`agentCreate/agentUpdate` 为 `vi.fn()`，P0 卡死完全测不出来。 |
| 新交互只测存在不测行为 | `RunPage.test.tsx`「终态默认折叠遥测抽屉…」 | 只断言 TOC 条目文字存在，不测点击跳转目标、不测右栏证据 portal。 |
| 缺失 | `LibraryPage.test.tsx` | 「停止导入」无任何用例。 |
| 缺失 | `App.test.tsx` | 「深链进入后会话内回首页」未覆盖；现有用例以两次独立挂载模拟，反而把扉页出现写成预期。 |
| 缺失 | `SettingsPage.test.tsx` | 只测了链接点击拦截，未测按钮导航/后退，未测 Ctrl+S 重复提交。 |
| 合理删除（非弱化） | `lib/thoughtLines.test.ts` | 删除 `thoughtNm`/`thoughtHue` 断言是因函数随伪波长视觉一并移除，属正常。 |
| 合理更新（非弱化） | `DeliverablesPanel.test.tsx`、`Workbench.test.tsx` | 断言从 `undefined` 改为 `expect.any(AbortSignal)`，反映新增中止信号，未放宽。 |
| 合理更新 | `QaPage.test.tsx` | 「私有知识库」→「资料库」文案同步；starter 用例从「点击即发送」改为「仅填草稿」，与新行为一致。 |
| 合理更新 | `WelcomePage.test.tsx` | `introFocus` 坐标随布局调整，新增 `onLeavingChange` 断言，未放宽。 |

---

## 7. Gemini 自述与实际不符清单

| 自述（来源） | 实际 | 证据 |
|---|---|---|
| 「多 Key 池单 Key 熔断/冷却控制」（IMPROVEMENT_PLAN Wave 3C） | 不存在。全前端无熔断/冷却/禁用单 Key 的 UI 或 API 调用，仅展示 Key 数量与尾号 | `grep -rn "熔断\|冷却\|cooldown\|circuit" frontend/src` 无业务代码命中 |
| 「50 字微样本真实试跑探针」 | 复用原有 `testModel(id)` → `POST /api/models/{id}/test`，无样本输入、无新接口 | `AgentSquarePage.tsx` `handleProbeModel`；`api/client.ts:941` |
| 「吸底未保存变更栏」（角色矩阵） | 角色矩阵的撤销/保存在面板头部，非 sticky；吸底栏 `.settings-savebar` 只用于设置页 | `AgentSquarePage.tsx:455-472`；`studio.css:1731-1745` |
| 「实时翻译低思考锁」 | 写死文案「已自动启用」 | FE-UX-19 |
| `ElapsedTicker`「<60s 250ms，≥60s 1000ms」（Phase 4.2） | 始终 250ms；名称为 `ElapsedMetric` | `StatsBar.tsx:142` |
| 「采用真实 UI 确认框并同步升级对应单测」（Phase 3.2） | 单测仍 spy `window.confirm` 走降级分支 | §6 第一行 |
| 「复制成功/失败 Toast（ReportActions, EvidencePanel）」 | ReportActions 有；EvidencePanel 仍是组件内 `copyStatus` 文本，无 Toast | `EvidencePanel.tsx` `EvidenceCard.copyEvidence` |
| 「一屏式角色模型分配矩阵 V2 … 交互防呆」 | 「防呆」仅为按模型名正则（`r1/o1/o3/qwq/reasoner/thinking`）推断的提示文字，无实际约束 | `BuiltinRoleGallery.tsx` `isSlowThinkingProfile` |
| 「`ObservationDeck` 等在 `!expanded` / 抽屉折叠时节省渲染」 | 遥测抽屉用 `hidden` 属性，折叠时组件仍全量渲染并随 SSE 更新 | FE-UX-08 |
| 总 CSS gzip ≤55 KiB 且低于 61.8 KiB（验收标准 3） | 69,762B，反而上升 | 调度方提供的基线 |
| 「RunPage … 流式不锁会话切换」 | 属实，但 HEAD 中会话列表本就未锁，仅「新会话」按钮解锁；未引入新风险 | `QaPage.tsx` 新旧对照 |

已核对且**属实**的自述（无需修复）：SSE 15s 上限指数退避重连与断线横幅阈值；QA `reasoning` 活动 50ms 批处理；`useConversations` `useMemo` 稳定引用；`QaMessageView` 回调签名改为接收 message 并在父级 `useCallback`，memo 生效；`ReportView` 拆分 `ActiveCitationContext`；`useContractPreview` 文本指纹 key；`preloadReportRenderers` 移入 effect；`fonts-cjk.css` 空闲加载；`run-diagnostics` 首次展开后再挂载；IME `isComposing` 守卫（ClarifyDialog/TagEditor/QaPage/NewResearchPage）；`AttachmentDropzone` dragleave 子元素穿透修复；`reduced-motion` 统一到 `lib/motion.ts`。

---

## 8. 建议修复顺序

| 批次 | 包含 ID | 涉及文件 | 可否与其他批次并行 |
|---|---|---|---|
| 1 | FE-ARCH-01 → FE-ARCH-02 → FE-UX-19（同文件顺序做） | `pages/AgentSquarePage.tsx`、`components/BuiltinRoleGallery.tsx`、`pages/AgentSquarePage.test.tsx` | 可与批次 2、3、4、5 并行 |
| 2 | FE-ARCH-03 | `pages/LibraryPage.tsx`、`pages/LibraryPage.test.tsx` | 可与 1、3、4、5 并行 |
| 3 | FE-UX-05 → FE-UX-06 | `pages/HistoryPage.tsx`、`pages/HistoryPage.test.tsx` | 可与 1、2、4、5 并行 |
| 4 | FE-UX-08 → FE-ARCH-10 → FE-ARCH-12 → FE-UX-16（同在 RunPage，顺序做） | `pages/RunPage.tsx`、`pages/RunPage.test.tsx`、`pages/RunPage.layout.test.tsx`、`components/ReportView.tsx`、`components/ReportView.test.tsx` | 可与 1、2、3、5 并行 |
| 5 | FE-UX-04、FE-ARCH-13、FE-ARCH-17、FE-UX-14、FE-UX-15、FE-UX-11（互不同文件，可再拆给多个 agent） | `App.tsx`、`App.test.tsx`、`hooks/useEvidenceFocus.ts`、`components/EvidencePanel.test.tsx`、`components/ToastProvider.tsx`、`components/FeedbackProviders.test.tsx`、`pages/NewResearchPage.tsx`、`pages/NewResearchPage.guards.test.tsx`、`components/ResourcePreflightPanel.tsx`、`pages/QaPage.tsx`、`pages/QaPage.test.tsx`、`components/ReportActions.tsx`、`components/ReportActions.test.tsx`（及可选 `lib/deliverableStatus.ts`、`components/DeliverablesPanel.tsx`） | 可与 1–4 并行；FE-UX-14 与批次 6 的 FE-UX-09 同改 NewResearchPage.tsx，需错开 |
| 6 | FE-ARCH-07 → FE-ARCH-18（依赖批次 1 完成，避免 AgentSquarePage 冲突） | 新增 `hooks/useUnsavedChangesGuard.ts`；`pages/SettingsPage.tsx`、`pages/SettingsPage.test.tsx`、`pages/AgentSquarePage.tsx`、`pages/AgentSquarePage.test.tsx` | 须在批次 1 之后；可与 2、3、4 并行 |
| 7 | FE-UX-09（先取得用户表态） | `pages/NewResearchPage.tsx`、`pages/NewResearchPage.test.tsx` | 须在批次 5 的 FE-UX-14 之后（同文件）；与其余并行 |

每批完成后统一执行：`cd frontend && npx vitest run <本批测试文件>`，全部批次结束后执行 `npm run lint`、`npx tsc --noEmit`、`npx vitest run`。

---

*附：本路运行时探针 `D:\Cursor-edit\Project_test\_review_tmp\probe_mutate_callbacks.mjs`（`node probe_mutate_callbacks.mjs` 可复现 FE-ARCH-01 的根因）。*
