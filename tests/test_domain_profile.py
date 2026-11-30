"""领域档案：判定规则、建任务冻结、规划约定、报告文档默认值与状态继承。

领域档案与工作流正交——课题调研 / 文献综述走各自的 ``research`` / ``lit_review*`` 流程，
题目显式落在高光谱 / 计算光学领域时再叠加该学科的取证约定和固定表。这里锁住的契约：

* 只有调研与综述、且题目带显式领域限定词才启用；
* 档案在建任务时冻结进 checkpoint，规划器、报告文档、修订与补充研究读同一份结论；
* 报告文档「未指定则按档案」，显式 true / false 的行为与引入档案之前完全一致；
* 验收记录与渲染回执登记的是解析后的布尔值，登记时与回读时指向同一份文档。
"""

from __future__ import annotations

import hashlib

import httpx
import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.intent_router import INTENT_POLICY_KEY, INTENT_ROUTE_KEY
from deep_research.agents.planner import Planner
from deep_research.domain_profile import (
    DOMAIN_PROFILE_KEY,
    HSI_PROFILE,
    hsi_tables_enabled,
    resolve_domain_profile,
    stored_domain_profile,
)
from deep_research.models import ExperimentConditions, Quantity, Report, ResearchResult, Source
from deep_research.observability import Tracer
from deep_research.orchestrator import create_initial_execution
from deep_research.persistence.repository import RunDetail
from deep_research.report import assemble_document
from deep_research.report.hsi_tables import (
    DATASET_PROTOCOL_TABLE_ID,
    EVIDENCE_STRENGTH_TABLE_ID,
    OPTICAL_CODING_TABLE_ID,
    RECONSTRUCTION_TABLE_ID,
)
from deep_research.report.service import ReportService, include_hsi_tables_for
from deep_research.workbench.acceptance_models import AcceptanceRequest
from deep_research.workbench.acceptance_store import resolved_request
from deep_research.workbench.content_revision import (
    content_state,
    prepare_revision,
    source_version,
)
from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
from deep_research.workbench.delivery_store import _digest
from deep_research.workbench.derivation import prepare_derivation
from deep_research.workbench.render_operations import (
    RenderOperationRequest,
    _resolved_operation,
    operation_alias,
)
from deep_research.workbench.research_continuation import prepare_continuation
from deep_research.workbench.templates import get_template
from tests.fakes import FakeLLM, FakeSearch, verified_finding
from tests.test_workbench import _execution
from tests.test_workbench import api_repo as api_repo

HSI_TABLE_IDS = {
    OPTICAL_CODING_TABLE_ID,
    RECONSTRUCTION_TABLE_ID,
    DATASET_PROTOCOL_TABLE_ID,
    EVIDENCE_STRENGTH_TABLE_ID,
}
HSI_QUERY = "高光谱压缩成像重建方法对比"
GENERIC_QUERY = "大语言模型幻觉检测方法的研究进展"
SOURCE_URL = "https://example.org/mst"
CONTRACT_MARKER = "HSI 结构化报告策略"


def _client(app) -> httpx.AsyncClient:  # type: ignore[no-untyped-def]
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


def _hsi_blocks(document) -> set[str]:  # type: ignore[no-untyped-def]
    return {getattr(block, "id", "") for block in document.blocks} & HSI_TABLE_IDS


def _hsi_block_ids(payload: dict) -> set[str]:
    return {block.get("id", "") for block in payload["blocks"]} & HSI_TABLE_IDS


def _scratch(detail) -> dict:  # type: ignore[no-untyped-def]
    return detail.orchestration.checkpoint["scratch"]


def _metric_result() -> tuple[ResearchResult, Source]:
    """一条带数值与实验条件、已通过核验的发现：固定表里应当出现它这一行。"""
    quote = "MST-L reaches 35.18 dB PSNR on the KAIST simulation scenes"
    source = Source(url=SOURCE_URL, title="MST", content=quote, locator="Table 2")
    source.content_hash = hashlib.sha256(quote.encode()).hexdigest()
    finding = verified_finding("MST-L 在 KAIST 上的 PSNR 为 35.18 dB", SOURCE_URL, quote)
    finding.entity = "MST-L"
    finding.quantity = Quantity(metric="PSNR", value=35.18, unit="dB", rendered="35.18")
    finding.conditions = ExperimentConditions(dataset="KAIST", bands=28)
    finding.verification.quantity_status = "verified"
    finding.verification.source_content_hash = source.content_hash
    return ResearchResult(sub_question="重建指标", findings=[finding]), source


async def _seed(api, repo, tmp_path, *, profile: bool, query: str = HSI_QUERY) -> str:  # type: ignore[no-untyped-def]
    """已定稿的课题调研任务；``profile`` 决定 checkpoint 里是否冻结了 hsi 档案。"""
    api.app.state.settings.artifact_root = str(tmp_path)
    _, execution = _execution(query, "autoResearch", api.app.state.settings)
    if profile:
        execution.checkpoint["scratch"][DOMAIN_PROFILE_KEY] = HSI_PROFILE
    run = await repo.create_run(query, execution=execution)
    result, source = _metric_result()
    await repo.save_report(
        run,
        Report(
            query=query,
            markdown="## 方法\n\nMST-L 在 KAIST 上达到 35.18 dB [1]。",
            citations=[SOURCE_URL],
        ),
    )
    await repo.save_result(run, result)
    await repo.save_sources(run, [source])
    await repo.set_status(run, "done")
    return run


def _parent(settings, key: str = "autoResearch", *, profile: bool = True) -> RunDetail:  # type: ignore[no-untyped-def]
    """修订 / 补充研究的父任务：已定稿、带契约，按需带档案。"""
    template = get_template(key)
    assert template is not None
    execution = create_initial_execution(HSI_QUERY, template.workflow_for("quick"), settings)
    scratch = execution.checkpoint["scratch"]
    scratch[CONTRACT_SCRATCH_KEY] = build_contract(
        template, HSI_QUERY, strategy="quick", quality=settings.quality
    ).model_dump(mode="json")
    if profile:
        scratch[DOMAIN_PROFILE_KEY] = HSI_PROFILE
    result, source = _metric_result()
    return RunDetail(
        id="parent",
        query=HSI_QUERY,
        status="needs_review",
        orchestration=execution,
        report=Report(query=HSI_QUERY, markdown="MST-L 达到 35.18 dB [1]", citations=[SOURCE_URL]),
        results=[result],
        sources=[source],
    )


# --------------------------------------------------------------------------- 判定规则


@pytest.mark.parametrize("template", ["autoResearch", "litReview"])
@pytest.mark.parametrize(
    "query",
    [
        "高光谱压缩成像重建方法对比",
        "快照式光谱成像系统综述",
        "编码孔径与衍射光学元件的联合设计",
        "CASSI reconstruction with deep unfolding networks",
        "hyperspectral image reconstruction benchmarks",
    ],
)
def test_explicit_hsi_topics_enable_the_profile(template: str, query: str) -> None:
    assert resolve_domain_profile(template, query) == HSI_PROFILE


def test_resolved_follow_up_question_can_carry_the_qualifier() -> None:
    """多轮追问的原话没有领域词，消解后的完整问题有：任一文本命中即启用。"""
    assert resolve_domain_profile("autoResearch", "那第二种呢") is None
    assert (
        resolve_domain_profile("autoResearch", "那第二种呢", "高光谱重建里的第二种方法")
        == HSI_PROFILE
    )


@pytest.mark.parametrize("template", ["autoResearch", "litReview"])
@pytest.mark.parametrize(
    "query",
    [
        "大语言模型幻觉检测方法的研究进展",
        "钙钛矿太阳能电池稳定性文献综述",
        "图神经网络在药物发现中的方法对比与数据集",
        "survey of retrieval augmented generation benchmarks",
        "",
    ],
)
def test_generic_disciplines_do_not_enable_the_profile(template: str, query: str) -> None:
    """通用学科即便是「综述 / 方法对比 / 数据集」题目也不启用高光谱口径。"""
    assert resolve_domain_profile(template, query) is None


@pytest.mark.parametrize(
    "template", ["paperRead", "peerReview", "slides", "mindmap", "dataAnalysis", None, "unknown"]
)
def test_profile_only_applies_to_research_and_review(template: str | None) -> None:
    """单篇论文的精读 / 评审与只换交付形式的任务不逐行对照多篇工作，不启用档案。"""
    assert resolve_domain_profile(template, HSI_QUERY) is None


def test_stored_profile_reads_only_a_known_frozen_value() -> None:
    assert stored_domain_profile({DOMAIN_PROFILE_KEY: HSI_PROFILE}) == HSI_PROFILE
    assert stored_domain_profile({}) is None
    assert stored_domain_profile({DOMAIN_PROFILE_KEY: "chemistry"}) is None
    assert stored_domain_profile({DOMAIN_PROFILE_KEY: True}) is None
    assert stored_domain_profile(None) is None
    assert stored_domain_profile("hsi") is None


def test_explicit_table_choice_wins_over_the_profile_in_both_directions() -> None:
    profiled, history = {DOMAIN_PROFILE_KEY: HSI_PROFILE}, {"requested_workflow": "hsi_review"}
    assert hsi_tables_enabled(profiled) is True
    assert hsi_tables_enabled(profiled, None) is True
    assert hsi_tables_enabled(profiled, False) is False
    assert hsi_tables_enabled(profiled, True) is True
    # 没有档案记录的历史任务（含旧 hsi_review）：未指定仍等同 false，显式 true 照办
    assert hsi_tables_enabled(history) is False
    assert hsi_tables_enabled(history, False) is False
    assert hsi_tables_enabled(history, True) is True
    assert hsi_tables_enabled(None) is False


# --------------------------------------------------------------------------- 建任务


@pytest.mark.parametrize(
    ("payload", "workflow"),
    [
        ({"template": "autoResearch"}, "research"),
        ({"template": "autoResearch", "strategy": "quick"}, "research_quick"),
        ({"template": "litReview"}, "lit_review"),
        ({"template": "litReview", "strategy": "quick"}, "lit_review_quick"),
    ],
)
async def test_created_run_freezes_the_profile_and_keeps_its_own_workflow(
    api_repo, payload: dict, workflow: str
) -> None:
    api, repo = api_repo
    async with _client(api.app) as client:
        created = await client.post(
            "/api/runs", json={"query": HSI_QUERY, "clarified": True, **payload}
        )
        assert created.status_code == 202, created.text
        run_id = created.json()["run_id"]
        shown = await client.get(f"/api/runs/{run_id}/template")
    detail = await repo.get_run(run_id)
    assert detail is not None and detail.orchestration is not None
    # 档案不换工作流：仍是模板自己的流程，而不是 hsi_review
    assert detail.orchestration.workflow_name == workflow
    assert _scratch(detail)[DOMAIN_PROFILE_KEY] == HSI_PROFILE
    assert shown.status_code == 200 and shown.json()["domain_profile"] == HSI_PROFILE


async def test_generic_topics_and_single_paper_tasks_are_created_without_a_profile(
    api_repo,
) -> None:
    api, repo = api_repo
    async with _client(api.app) as client:
        generic = await client.post(
            "/api/runs",
            json={"query": GENERIC_QUERY, "template": "autoResearch", "clarified": True},
        )
        paper = await client.post(
            "/api/runs",
            json={
                "query": "精读这篇高光谱成像论文 https://arxiv.org/abs/2205.10102",
                "template": "paperRead",
            },
        )
        review = await client.post(
            "/api/runs",
            json={
                "query": "评审这篇 CASSI 重建论文 https://arxiv.org/abs/2205.10102",
                "template": "peerReview",
            },
        )
        assert generic.status_code == paper.status_code == review.status_code == 202
        shown = await client.get(f"/api/runs/{generic.json()['run_id']}/template")
    for response in (generic, paper, review):
        detail = await repo.get_run(response.json()["run_id"])
        assert detail is not None
        assert DOMAIN_PROFILE_KEY not in _scratch(detail)
    assert shown.json()["domain_profile"] is None


# --------------------------------------------------------------------------- 规划器


@pytest.mark.parametrize(
    "workflow", ["research", "research_quick", "lit_review", "lit_review_quick"]
)
def test_profile_adds_the_hsi_contract_to_template_workflows(workflow: str) -> None:
    bb = Blackboard(
        query=HSI_QUERY,
        scratch={
            DOMAIN_PROFILE_KEY: HSI_PROFILE,
            "requested_workflow": workflow,
            INTENT_ROUTE_KEY: {"applied": False},
        },
    )

    constraints = Planner._constraints(bb)

    assert CONTRACT_MARKER in constraints
    for table_id in HSI_TABLE_IDS:
        assert table_id in constraints
    assert "缺失值保留为未报告" in constraints


@pytest.mark.parametrize("profile", [None, "chemistry", ""])
def test_template_workflows_without_a_profile_keep_the_generic_prompt(profile) -> None:  # type: ignore[no-untyped-def]
    scratch: dict = {"requested_workflow": "research", INTENT_ROUTE_KEY: {"applied": False}}
    if profile is not None:
        scratch[DOMAIN_PROFILE_KEY] = profile

    constraints = Planner._constraints(Blackboard(query=GENERIC_QUERY, scratch=scratch))

    assert CONTRACT_MARKER not in constraints
    assert not any(table_id in constraints for table_id in HSI_TABLE_IDS)


def test_profile_and_legacy_hsi_markers_add_the_contract_only_once() -> None:
    """档案与旧的 hsi_review / 意图策略标记同时成立时，约定只追加一次。"""
    bb = Blackboard(
        query=HSI_QUERY,
        scratch={
            DOMAIN_PROFILE_KEY: HSI_PROFILE,
            "requested_workflow": "hsi_review",
            INTENT_POLICY_KEY: {"workflow": "hsi_review", "answer_mode": "literature_review"},
            INTENT_ROUTE_KEY: {
                "applied": True,
                "workflow": "hsi_review",
                "execution_policy": {"answer_mode": "benchmark_survey"},
            },
        },
    )

    assert Planner._constraints(bb).count(CONTRACT_MARKER) == 1


class _PromptCapture(FakeLLM):
    def __init__(self) -> None:
        super().__init__()
        self.users: list[str] = []

    async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
        self.users.append(user)
        return await super().parse(system, user, schema, **kwargs)


async def _planned_prompt(settings, scratch: dict, query: str = HSI_QUERY) -> str:  # type: ignore[no-untyped-def]
    llm = _PromptCapture()
    await Planner(llm, Tracer(), settings).step(
        Blackboard(query=query, scratch=scratch),
        RunContext(llm=llm, search_tool=FakeSearch(), tracer=Tracer(), settings=settings),
    )
    assert len(llm.users) == 1
    return llm.users[0]


async def test_profile_reaches_the_llm_prompt_without_changing_the_budget(settings) -> None:
    settings.max_sub_questions = 5
    plain = await _planned_prompt(settings, {"requested_workflow": "research"})
    profiled = await _planned_prompt(
        settings, {"requested_workflow": "research", DOMAIN_PROFILE_KEY: HSI_PROFILE}
    )

    assert CONTRACT_MARKER not in plain
    assert CONTRACT_MARKER in profiled and "hsi_dataset_protocol" in profiled
    # 档案只追加取证约定：子问题上限仍由用户配置与意图预算决定
    assert "请给出不超过 5 个子问题" in plain
    assert "请给出不超过 5 个子问题" in profiled
    # 除了中间追加的约定，问题与预算两段和不带档案时逐字相同
    question, budget = plain.split("\n\n", 1)
    assert profiled.startswith(question + "\n\n") and profiled.endswith("\n\n" + budget)

    tightened = await _planned_prompt(
        settings,
        {DOMAIN_PROFILE_KEY: HSI_PROFILE, INTENT_POLICY_KEY: {"max_sub_questions": 2}},
    )
    assert "请给出不超过 2 个子问题" in tightened


async def test_checkpoint_of_a_created_run_drives_the_planner_prompt(api_repo, settings) -> None:
    """端到端：建任务写入的档案原样进入规划提示词；通用题目的任务不带约定。"""
    api, repo = api_repo
    async with _client(api.app) as client:
        profiled = await client.post(
            "/api/runs",
            json={"query": HSI_QUERY, "template": "autoResearch", "clarified": True},
        )
        generic = await client.post(
            "/api/runs",
            json={"query": GENERIC_QUERY, "template": "autoResearch", "clarified": True},
        )
    prompts = []
    for response in (profiled, generic):
        detail = await repo.get_run(response.json()["run_id"])
        assert detail is not None
        prompts.append(await _planned_prompt(settings, dict(_scratch(detail)), query=detail.query))

    assert prompts[0].count(CONTRACT_MARKER) == 1
    assert CONTRACT_MARKER not in prompts[1]


async def test_frozen_profile_survives_a_real_review_run(settings) -> None:
    """走完整条 lit_review 流程：档案进入规划提示词，并原样留到定稿后的 checkpoint。

    报告文档「未指定则按档案」读的是任务结束时的 checkpoint；如果引擎在执行途中丢掉
    这个键，规划阶段仍然正常，定稿后的固定表却会悄悄消失。
    """
    from deep_research.orchestrator import DeepResearchAgent
    from deep_research.persistence.memory_repository import InMemoryRepository
    from tests.test_workbench import WorkbenchLLM

    class PlanCapture(WorkbenchLLM):
        def __init__(self, body: str) -> None:
            super().__init__(body)
            self.plans: list[str] = []

        async def parse(self, system, user, schema, *, temperature=0.2, retries=2):  # type: ignore[no-untyped-def]
            if schema.__name__ == "ResearchPlan":
                self.plans.append(user)
            return await super().parse(
                system, user, schema, temperature=temperature, retries=retries
            )

    query = "高光谱重建综述"
    body = "\n\n".join(
        f"## {title}\n发现X [1]"
        for title in ("摘要", "引言", "主题综述", "方法对比", "开放问题", "结论")
    )
    template, execution = _execution(query, "litReview", settings)
    execution.checkpoint["scratch"][DOMAIN_PROFILE_KEY] = HSI_PROFILE
    repo = InMemoryRepository()
    run_id = await repo.create_run(query, execution=execution)
    llm = PlanCapture(body)
    agent = DeepResearchAgent(
        settings,
        llm=llm,
        search_tool=FakeSearch(),
        workflow=template.workflow,
        repo=repo,
        run_id=run_id,
        initial_execution=execution,
    )

    await agent.run(query)

    detail = await repo.get_run(run_id)
    assert detail is not None and detail.orchestration is not None
    assert detail.orchestration.workflow_name == "lit_review"
    assert llm.plans and llm.plans[0].count(CONTRACT_MARKER) == 1
    assert _scratch(detail)[DOMAIN_PROFILE_KEY] == HSI_PROFILE
    assert _hsi_blocks(await ReportService(repo).document(run_id)) == HSI_TABLE_IDS
    assert not _hsi_blocks(await ReportService(repo).document(run_id, include_hsi_tables=False))


# --------------------------------------------------------------------------- 报告文档


async def test_unspecified_document_follows_the_profile_and_explicit_choice_wins(
    api_repo, tmp_path
) -> None:
    api, repo = api_repo
    run = await _seed(api, repo, tmp_path, profile=True)
    service = ReportService(repo)

    unspecified = await service.document(run)
    with_tables = await service.document(run, include_hsi_tables=True)
    without_tables = await service.document(run, include_hsi_tables=False)

    assert _hsi_blocks(unspecified) == HSI_TABLE_IDS
    # 未指定 == 显式 true：同一份文档、同一个版本
    assert unspecified.model_dump_json() == with_tables.model_dump_json()
    assert not _hsi_blocks(without_tables)
    assert without_tables.content_version != unspecified.content_version
    # 固定表由代码按已核验发现渲染：数值来自 finding，而不是正文
    reconstruction = next(
        block for block in unspecified.blocks if getattr(block, "id", "") == RECONSTRUCTION_TABLE_ID
    )
    assert [row.label for row in reconstruction.rows] == ["MST-L"]
    assert reconstruction.rows[0].cell("psnr").value == "35.18 dB"
    assert reconstruction.rows[0].citation == 1


async def test_history_runs_without_a_profile_are_unchanged(api_repo, tmp_path) -> None:
    api, repo = api_repo
    run = await _seed(api, repo, tmp_path, profile=False)
    service = ReportService(repo)

    unspecified = await service.document(run)
    explicit_false = await service.document(run, include_hsi_tables=False)
    explicit_true = await service.document(run, include_hsi_tables=True)

    assert not _hsi_blocks(unspecified)
    assert unspecified.model_dump_json() == explicit_false.model_dump_json()
    assert _hsi_blocks(explicit_true) == HSI_TABLE_IDS

    # 旧的 hsi_review 任务没有档案记录：未指定仍不附表，显式 true 才附
    legacy = create_initial_execution(
        HSI_QUERY, "hsi_review", api.app.state.settings, requested_workflow="hsi_review"
    )
    legacy_run = await repo.create_run(HSI_QUERY, execution=legacy)
    result, source = _metric_result()
    await repo.save_report(
        legacy_run, Report(query=HSI_QUERY, markdown="MST-L [1]", citations=[SOURCE_URL])
    )
    await repo.save_result(legacy_run, result)
    await repo.save_sources(legacy_run, [source])
    assert not _hsi_blocks(await service.document(legacy_run))
    assert _hsi_blocks(await service.document(legacy_run, include_hsi_tables=True)) == HSI_TABLE_IDS

    # 连编排记录都没有的最早期任务同样不受影响
    bare = await repo.create_run("no orchestration")
    assert not _hsi_blocks(await service.document(bare))


async def test_assembler_receives_exactly_the_explicit_choice(api_repo, tmp_path) -> None:
    """服务层唯一的变化是传给装配器的布尔值：显式值原样下传，未指定才按档案。"""
    api, repo = api_repo
    profiled = await _seed(api, repo, tmp_path / "profiled", profile=True)
    history = await _seed(api, repo, tmp_path / "history", profile=False)
    seen: list[object] = []

    def spy(*args, **kwargs):  # type: ignore[no-untyped-def]
        seen.append(kwargs["include_hsi_tables"])
        return assemble_document(*args, **kwargs)

    service = ReportService(repo, assembler=spy)
    for run in (profiled, history):
        await service.document(run)
        await service.document(run, include_hsi_tables=None)
        await service.document(run, include_hsi_tables=False)
        await service.document(run, include_hsi_tables=True)

    assert seen == [True, True, False, True, False, False, False, True]
    assert all(type(value) is bool for value in seen)


async def test_document_endpoint_resolves_an_omitted_parameter_by_profile(
    api_repo, tmp_path
) -> None:
    api, repo = api_repo
    profiled = await _seed(api, repo, tmp_path / "profiled", profile=True)
    history = await _seed(api, repo, tmp_path / "history", profile=False)
    async with _client(api.app) as client:
        base = f"/api/runs/{profiled}/document"
        omitted = await client.get(base)
        explicit_true = await client.get(base, params={"include_hsi_tables": "true"})
        explicit_false = await client.get(base, params={"include_hsi_tables": "false"})
        assert omitted.status_code == explicit_true.status_code == explicit_false.status_code == 200
        version = omitted.json()["content_version"]
        # 预览拿到的版本可以原样用于后续请求；显式 false 指向另一份文档，按版本冲突拒绝
        same = await client.get(base, params={"version": version})
        other = await client.get(base, params={"version": version, "include_hsi_tables": "false"})
        old = await client.get(f"/api/runs/{history}/document")
        old_false = await client.get(
            f"/api/runs/{history}/document", params={"include_hsi_tables": "false"}
        )
        old_true = await client.get(
            f"/api/runs/{history}/document", params={"include_hsi_tables": "true"}
        )

    assert _hsi_block_ids(omitted.json()) == HSI_TABLE_IDS
    assert omitted.content == explicit_true.content
    assert omitted.headers["x-content-version"] == explicit_true.headers["x-content-version"]
    assert not _hsi_block_ids(explicit_false.json())
    assert same.status_code == 200
    assert other.status_code == 409
    assert other.json()["detail"]["code"] == "document_version_changed"
    # 历史任务：不带参数与显式 false 的响应逐字节相同
    assert old.content == old_false.content
    assert not _hsi_block_ids(old.json())
    assert _hsi_block_ids(old_true.json()) == HSI_TABLE_IDS


# --------------------------------------------------------------------------- 验收记录


def _legacy_request(request_id: str, version: str, include_hsi_tables: bool) -> dict:
    """引入档案之前 ``AcceptanceRequest.model_dump(mode="json")`` 的形状。"""
    return {
        "request_id": request_id,
        "document_version": version,
        "delivery_version": None,
        "include_hsi_tables": include_hsi_tables,
        "phase": "initial",
        "first_attempt_status": "unknown",
        "parent_record_id": None,
        "conclusion": "pending",
        "issues": [],
        "note": "",
    }


async def test_acceptance_record_stores_the_choice_its_document_was_built_with(
    api_repo, tmp_path
) -> None:
    api, repo = api_repo
    run = await _seed(api, repo, tmp_path, profile=True)
    endpoint = f"/api/runs/{run}/acceptance/records"
    async with _client(api.app) as client:
        document = (await client.get(f"/api/runs/{run}/document")).json()
        version = document["content_version"]
        context = await client.get(
            f"/api/runs/{run}/acceptance/context", params={"version": version}
        )
        assert context.status_code == 200, context.text
        assert any(row["kind"].startswith("table") for row in context.json()["locations"])
        body = {"request_id": "profile-default", "document_version": version}
        saved = await client.post(endpoint, json=body)
        assert saved.status_code == 201, saved.text
        record = saved.json()
        # 记录里是解析后的布尔值，而不是「未指定」
        assert record["include_hsi_tables"] is True
        assert record["document_version"] == version
        assert record["request_hash"] == _digest(_legacy_request("profile-default", version, True))

        # 回读：按记录里登记的取值与版本，重新打开的正是当时那份文档
        reopened = await client.get(
            f"/api/runs/{run}/acceptance/context",
            params={"version": record["document_version"], "include_hsi_tables": "true"},
        )
        assert reopened.status_code == 200
        assert reopened.json() == context.json()
        stored = await client.get(endpoint + "/" + record["id"])
        assert stored.json() == record

        # 未指定与显式 true 是同一个请求；显式 false 指向另一份文档，不能冒用同一标识
        replay = await client.post(endpoint, json={**body, "include_hsi_tables": True})
        assert replay.status_code == 201 and replay.json() == record
        conflict = await client.post(endpoint, json={**body, "include_hsi_tables": False})
        assert conflict.status_code == 409
        assert conflict.json()["detail"]["code"] == "acceptance_request_conflict"
        # 显式 false 配上带表文档的版本：版本不符，不落记录
        mismatch = await client.post(
            endpoint,
            json={
                "request_id": "profile-explicit-false",
                "document_version": version,
                "include_hsi_tables": False,
            },
        )
        assert mismatch.status_code == 409
        assert mismatch.json()["detail"]["code"] == "document_version_changed"

        plain = (
            await client.get(f"/api/runs/{run}/document", params={"include_hsi_tables": "false"})
        ).json()
        explicit = await client.post(
            endpoint,
            json={
                "request_id": "profile-explicit-false",
                "document_version": plain["content_version"],
                "include_hsi_tables": False,
            },
        )
        assert explicit.status_code == 201, explicit.text
        assert explicit.json()["include_hsi_tables"] is False


async def test_acceptance_request_hash_of_history_runs_is_unchanged(api_repo, tmp_path) -> None:
    """历史任务上省略该字段的旧请求，哈希与记录内容和旧默认值 false 完全一致。"""
    api, repo = api_repo
    run = await _seed(api, repo, tmp_path, profile=False)
    endpoint = f"/api/runs/{run}/acceptance/records"
    async with _client(api.app) as client:
        version = (await client.get(f"/api/runs/{run}/document")).json()["content_version"]
        omitted = await client.post(
            endpoint, json={"request_id": "history-omitted", "document_version": version}
        )
        assert omitted.status_code == 201, omitted.text
        record = omitted.json()
        assert record["include_hsi_tables"] is False
        assert record["request_hash"] == _digest(_legacy_request("history-omitted", version, False))
        # 旧记录的幂等重放：再次省略或显式 false 都返回原记录
        again = await client.post(
            endpoint, json={"request_id": "history-omitted", "document_version": version}
        )
        explicit = await client.post(
            endpoint,
            json={
                "request_id": "history-omitted",
                "document_version": version,
                "include_hsi_tables": False,
            },
        )
        assert again.json() == record and explicit.json() == record

        explicit_only = await client.post(
            endpoint,
            json={
                "request_id": "history-explicit",
                "document_version": version,
                "include_hsi_tables": False,
            },
        )
        assert explicit_only.status_code == 201
        ignored = {"id", "request_id", "request_hash", "created_at", "initial_record_id", "sha256"}
        assert {k: v for k, v in explicit_only.json().items() if k not in ignored} == {
            k: v for k, v in record.items() if k not in ignored
        }


def test_resolved_acceptance_request_only_fills_the_unspecified_value(settings) -> None:
    version = "a" * 64
    profiled, history = _parent(settings), _parent(settings, profile=False)
    omitted = AcceptanceRequest(request_id="request-1", document_version=version)
    assert omitted.include_hsi_tables is None

    assert resolved_request(profiled, omitted).include_hsi_tables is True
    assert resolved_request(history, omitted).include_hsi_tables is False
    assert resolved_request(history, omitted).model_dump(mode="json") == _legacy_request(
        "request-1", version, False
    )
    for explicit in (True, False):
        body = AcceptanceRequest(
            request_id="request-1", document_version=version, include_hsi_tables=explicit
        )
        for detail in (profiled, history):
            assert resolved_request(detail, body) is body
        assert body.model_dump(mode="json") == _legacy_request("request-1", version, explicit)


# --------------------------------------------------------------------------- 渲染回执


def _legacy_export(request_id: str, version: str, include_hsi_tables: bool) -> dict:
    """引入档案之前导出回执里登记的 specification。"""
    return {
        "kind": "export",
        "request_id": request_id,
        "version": version,
        "format": "md",
        "include_hsi_tables": include_hsi_tables,
        "table_id": None,
        "profile": "academic",
        "template": "ctexart",
    }


async def test_export_receipt_registers_the_resolved_choice(
    api_repo, tmp_path, monkeypatch
) -> None:
    from deep_research.render_service import service_for

    api, repo = api_repo
    profiled = await _seed(api, repo, tmp_path, profile=True)
    history = await _seed(api, repo, tmp_path, profile=False)
    service = service_for(repo, api.app.state.settings)
    # 只登记回执，不真正渲染：这里核对的是幂等比对与版本绑定
    monkeypatch.setattr(service, "wake", lambda: None)
    try:
        async with _client(api.app) as client:
            # ---- 带档案：不带参数的导出对的是带表文档
            version = (await client.get(f"/api/runs/{profiled}/document")).json()["content_version"]
            endpoint = f"/api/runs/{profiled}/render-operations"
            body = {
                "kind": "export",
                "format": "md",
                "version": version,
                "request_id": "profile-export",
            }
            first = await client.post(endpoint, json=body)
            assert first.status_code == 202, first.text
            alias = operation_alias(await repo.get_run(profiled), service.root, "profile-export")
            assert alias is not None
            assert alias["specification"] == _legacy_export("profile-export", version, True)
            replay = await client.post(endpoint, json={**body, "include_hsi_tables": True})
            assert replay.status_code == 202
            assert replay.json()["operation_id"] == first.json()["operation_id"]
            conflict = await client.post(endpoint, json={**body, "include_hsi_tables": False})
            assert conflict.status_code == 409
            assert conflict.json()["detail"]["code"] == "render_request_conflict"
            mismatch = await client.post(
                endpoint,
                json={**body, "request_id": "profile-export-plain", "include_hsi_tables": False},
            )
            assert mismatch.status_code == 409
            assert mismatch.json()["detail"]["code"] == "document_version_changed"

            # ---- 历史任务：省略字段的旧回执与显式 false 是同一份，可以照常重放
            old_version = (await client.get(f"/api/runs/{history}/document")).json()[
                "content_version"
            ]
            old_endpoint = f"/api/runs/{history}/render-operations"
            old_body = {
                "kind": "export",
                "format": "md",
                "version": old_version,
                "request_id": "history-export",
            }
            explicit = await client.post(
                old_endpoint, json={**old_body, "include_hsi_tables": False}
            )
            assert explicit.status_code == 202, explicit.text
            old_alias = operation_alias(await repo.get_run(history), service.root, "history-export")
            assert old_alias is not None
            assert old_alias["specification"] == _legacy_export(
                "history-export", old_version, False
            )
            omitted = await client.post(old_endpoint, json=old_body)
            assert omitted.status_code == 202, omitted.text
            assert omitted.json()["operation_id"] == explicit.json()["operation_id"]
    finally:
        await service.close()


def test_bundle_and_retry_receipts_keep_the_legacy_default(settings) -> None:
    """交付包与单格式修复不读这个字段：未指定时回执里仍是旧默认值 false。"""
    profiled = _parent(settings)
    bundle = RenderOperationRequest(kind="bundle", request_id="bundle-request")
    retry = RenderOperationRequest(
        kind="retry", request_id="retry-request", version="b" * 64, format="pdf"
    )
    export = RenderOperationRequest(
        kind="export", request_id="export-request", version="b" * 64, format="md"
    )

    assert _resolved_operation(profiled, bundle).include_hsi_tables is False
    assert _resolved_operation(profiled, retry).include_hsi_tables is False
    assert _resolved_operation(profiled, export).include_hsi_tables is True
    assert _resolved_operation(_parent(settings, profile=False), export).include_hsi_tables is False
    assert _resolved_operation(profiled, export).model_dump(mode="json") == _legacy_export(
        "export-request", "b" * 64, True
    )
    for explicit in (True, False):
        for request in (bundle, retry, export):
            chosen = request.model_copy(update={"include_hsi_tables": explicit})
            assert _resolved_operation(profiled, chosen) is chosen


# --------------------------------------------------------------------------- 状态继承


async def test_revision_child_inherits_the_profile(settings) -> None:
    parent = _parent(settings)
    before = parent.orchestration.model_dump_json()

    child, _ = await prepare_revision(parent, settings)

    scratch = child.checkpoint["scratch"]
    assert scratch[DOMAIN_PROFILE_KEY] == HSI_PROFILE
    assert scratch["content_revision"]["parent_run_id"] == "parent"
    # 子任务的报告文档未指定时继续附固定表
    inherited = RunDetail(id="child", query=HSI_QUERY, status="done", orchestration=child)
    assert include_hsi_tables_for(inherited) is True
    assert include_hsi_tables_for(inherited, False) is False
    assert parent.orchestration.model_dump_json() == before


async def test_revision_of_a_history_parent_stays_without_a_profile(settings) -> None:
    parent = _parent(settings, profile=False)

    child, _ = await prepare_revision(parent, settings)

    assert DOMAIN_PROFILE_KEY not in child.checkpoint["scratch"]
    assert DOMAIN_PROFILE_KEY not in content_state(parent)
    assert (
        include_hsi_tables_for(
            RunDetail(id="child", query=HSI_QUERY, status="done", orchestration=child)
        )
        is False
    )


def test_profile_is_part_of_the_revision_source_only_when_present(settings) -> None:
    """没有档案的历史任务：修订所绑定的 source_version 输入不含这个键，取值不变。"""
    history, profiled = _parent(settings, profile=False), _parent(settings)

    assert content_state(profiled)[DOMAIN_PROFILE_KEY] == HSI_PROFILE
    assert DOMAIN_PROFILE_KEY not in content_state(history)
    assert source_version(history) != source_version(profiled)
    # 给历史任务补一个无关的运行期键不影响它的 source_version
    baseline = source_version(history)
    _scratch(history)["_runtime_metrics"] = {"elapsed": 1}
    assert source_version(history) == baseline


async def test_continuation_child_inherits_the_profile_and_replans_with_it(settings) -> None:
    parent = _parent(settings)

    child, _ = await prepare_continuation(parent, settings, ["缺少真实采集数据上的对比"])

    scratch = child.checkpoint["scratch"]
    assert scratch[DOMAIN_PROFILE_KEY] == HSI_PROFILE
    assert scratch["research_continuation"]["parent_run_id"] == "parent"
    # 补充研究会重新规划：规划器继续按同一学科口径取证
    assert any(step.get("agent") == "planner" for step in child.definition["steps"])
    constraints = Planner._constraints(Blackboard.model_validate(child.checkpoint))
    assert constraints.count(CONTRACT_MARKER) == 1

    plain, _ = await prepare_continuation(
        _parent(settings, profile=False), settings, ["缺少真实采集数据上的对比"]
    )
    assert DOMAIN_PROFILE_KEY not in plain.checkpoint["scratch"]
    assert CONTRACT_MARKER not in Planner._constraints(Blackboard.model_validate(plain.checkpoint))


def test_derived_slides_and_mindmaps_do_not_carry_the_profile(settings) -> None:
    """派生任务只换交付形式，不逐行对照多篇工作：档案不随之带走。"""
    parent = _parent(settings)
    for target in ("slides", "mindmap"):
        child, _ = prepare_derivation(parent, settings, target)
        assert DOMAIN_PROFILE_KEY not in child.checkpoint["scratch"]
