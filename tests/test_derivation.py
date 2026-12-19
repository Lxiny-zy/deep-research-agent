"""用本结果继续：已完成任务的已核验证据直接生成幻灯片与思维导图，不重新检索。

开放检索的调研 / 综述沿用原检索策略；指定材料的综述与论文精读派生出的仍是「仅指定材料」
任务，原任务登记的材料随任务带走，指定材料门照常逐份核对。
"""

from __future__ import annotations

import json
from copy import deepcopy

from deep_research.agents.base import Blackboard
from deep_research.models import Report, ResearchResult, Source
from deep_research.orchestrator import DeepResearchAgent, create_initial_execution
from deep_research.workbench.attachments import parse_attachment
from deep_research.workbench.content_revision import REVISION_KEY, source_version
from deep_research.workbench.contract import (
    CONTRACT_SCRATCH_KEY,
    build_contract,
    contract_from_scratch,
    provided_material,
)
from deep_research.workbench.derivation import (
    DERIVATION_KEY,
    derivation_offer,
    prepare_derivation,
)
from deep_research.workbench.intake import PAPER_SOURCES_KEY, _record, pasted_sources
from deep_research.workbench.publish import build_bundle
from deep_research.workbench.support import SupportDecisions
from deep_research.workbench.templates import get_template
from deep_research.workbench.writers import Mindmap, SlideDeck
from tests.fakes import FakeLLM, FakeSearch, verified_finding
from tests.status_helpers import force_status
from tests.test_content_revision import failed_parent, service  # noqa: F401  （夹具）

FILES = (
    ("alpha.txt", b"Alpha uses spectral attention."),
    ("beta.txt", b"Beta uses spatial filters."),
)
PAPER = "https://arxiv.org/abs/2205.10102 重点看误差是如何建模的"
SECTIONS = (
    "The method models reconstruction error with a learned prior.",
    "Experiments compare the method against unfolding baselines.",
)


def _derive(client, parent, mode: str, request_id: str, **headers):  # type: ignore[no-untyped-def]
    return client.post(
        f"/api/runs/{parent.id}/revise",
        json={"source_version": source_version(parent), "request_id": request_id, "mode": mode},
        headers=headers or None,
    )


def _with_contract(detail, template_key: str, strategy: str):  # type: ignore[no-untyped-def]
    copy = deepcopy(detail)
    template = get_template(template_key)
    assert template is not None
    copy.orchestration.checkpoint["scratch"][CONTRACT_SCRATCH_KEY] = build_contract(
        template, "快照光谱成像", strategy=strategy
    ).model_dump(mode="json")
    return copy


async def _material_parent(  # type: ignore[no-untyped-def]
    repo, settings, template_key: str, query: str, *, files=(), sections=(), unread=(), extra=None
):
    """只读指定材料的已完成任务；材料登记与论文导入写入 checkpoint 的记录相同。

    ``files`` 是上传文件，``sections`` 是指定论文链接取回的章节，两者都没有时
    ``query`` 本身就是粘贴的论文文本。``unread`` 里的文件没有任何已核验发现；
    ``extra`` 是原任务 checkpoint 里的其他状态。
    """
    template = get_template(template_key)
    assert template is not None
    execution = create_initial_execution(query, template.workflow_for("none"), settings)
    bb = Blackboard(query=query, scratch={**execution.checkpoint["scratch"], **(extra or {})})
    contract = build_contract(
        template,
        query,
        strategy="none",
        quality=settings.quality,
        request_is_document=False if files else None,
    )
    bb.scratch[CONTRACT_SCRATCH_KEY] = contract.model_dump(mode="json")
    attachments = [await parse_attachment(raw, name) for name, raw in files]
    if attachments:
        bb.scratch["attachments"] = [item.model_dump(mode="json") for item in attachments]
    sources = [source for item in attachments for source in item.sources()]
    if sections:
        paper = contract.papers[0]
        fetched = [
            Source(title="指定论文", url=f"{paper.url}?dr_section={index}", content=text)
            for index, text in enumerate(sections)
        ]
        document = {
            "input_url": paper.url,
            "title": paper.value,
            "source_urls": [source.url for source in fetched],
        }
        _record(bb, "papers", contract.papers, fetched, [], [document])
    elif attachments:
        fetched = []
        _record(bb, "attachments", [], sources, [])
    else:
        fetched = pasted_sources(query)
        _record(bb, "pasted", [], fetched, [], [])
    if fetched:
        bb.scratch[PAPER_SOURCES_KEY] = [source.model_dump(mode="json") for source in fetched]
        sources += fetched
    skipped = {
        source.url for item in attachments if item.filename in unread for source in item.sources()
    }
    results = [
        ResearchResult(
            sub_question=source.title,
            findings=[verified_finding(source.content, source.url, source.content)],
        )
        for source in sources
        if source.url not in skipped
    ]
    report = Report(
        query=query,
        markdown="## 原任务正文\n\n"
        + "\n\n".join(f"{source.content} [{i}]" for i, source in enumerate(sources, 1)),
        citations=[source.url for source in sources],
    )
    bb.results, bb.report = results, report
    execution.checkpoint = bb.model_dump(mode="json")
    run_id, _ = await repo.create_run_once(
        query, request_hash="", execution=execution, owner_id="alice"
    )
    for result in results:
        await repo.save_result(run_id, result)
    await repo.save_report(run_id, report)
    await repo.set_status(run_id, "done")
    return await repo.get_run(run_id), sources


class NoSearch(FakeSearch):
    async def search(self, *args, **kwargs):  # type: ignore[no-untyped-def]
        raise AssertionError("派生任务不得重新检索")


class MaterialLLM(FakeLLM):
    """只复述已核验素材的假模型：每页、每个分支逐份引用原任务的材料。"""

    def __init__(self, sources: list[Source]) -> None:
        super().__init__()
        self.sources = sources

    async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
        if schema is SlideDeck:
            template = get_template("slides")
            assert template is not None
            return SlideDeck(
                title="材料汇报",
                slides=[
                    {
                        "title": title,
                        "bullets": [source.content for source in self.sources],
                        "notes": f"本页讨论{title}。",
                        "citations": list(range(1, len(self.sources) + 1)),
                    }
                    for title in template.section_titles()[1:]
                ],
            )
        if schema is Mindmap:
            return Mindmap(
                root="指定材料",
                branches=[
                    {"label": source.content, "kind": "claim", "citations": [index]}
                    for index, source in enumerate(self.sources, 1)
                ],
            )
        response = await super().parse(system, user, schema, **kwargs)
        if schema is SupportDecisions:
            data = json.loads(user)
            for unit, decision in zip(data["units"], response.decisions, strict=True):
                # 页面级引用同时列出各份材料，但每条要点只由与它原句一致的证据支持
                matching = [
                    evidence["id"]
                    for evidence in data["evidence"]
                    if evidence["citation"] in unit["citations"]
                    and evidence["statement"] in unit["text"]
                ]
                if matching:
                    decision.evidence_ids = matching
        return response


async def _run_next(repo, settings, llm):  # type: ignore[no-untyped-def]
    claim = await repo.claim_next_run("derive-worker")
    assert claim is not None
    agent = DeepResearchAgent(
        settings,
        llm=llm,
        search_tool=NoSearch(),
        repo=repo,
        run_id=claim.run_id,
        workflow=claim.execution.workflow_name,
        initial_execution=claim.execution,
        lease_owner=claim.lease_owner,
    )
    try:
        await agent.run(claim.execution.input["query"])
    finally:
        await agent.aclose()
    return await repo.get_run(claim.run_id)


def _corpus_gate(detail):  # type: ignore[no-untyped-def]
    bundle = build_bundle(detail)
    return bundle, next(gate for gate in bundle.gates if gate.name == "provided_corpus")


async def test_research_results_seed_slides_and_mindmap_tasks(service):  # noqa: F811
    client, repo, settings = service
    parent = await failed_parent(repo, settings)
    offer = (await client.get(f"/api/runs/{parent.id}/deliverables")).json()["derivation"]
    assert offer["available"] and offer["targets"] == ["slides", "mindmap"]
    for mode, writer in (("slides", "slide_writer"), ("mindmap", "mindmap_writer")):
        response = await _derive(client, parent, mode, f"derive-{mode}-request")
        assert response.status_code == 202, response.text
        child = await repo.get_run(response.json()["run_id"])
        scratch = child.orchestration.checkpoint["scratch"]
        assert scratch[DERIVATION_KEY]["parent_run_id"] == parent.id
        assert scratch[DERIVATION_KEY]["from_template"] == "autoResearch"
        assert scratch[CONTRACT_SCRATCH_KEY]["template"] == mode
        assert scratch[CONTRACT_SCRATCH_KEY]["strategy"] == "quick"
        # 不是修订：不带原任务的正文、审核记录与修订标记
        assert REVISION_KEY not in scratch and "prose_review" not in scratch
        assert child.orchestration.checkpoint["report"] is None
        assert [s["agent"] for s in child.orchestration.definition["steps"]] == [writer]
        assert len(child.orchestration.checkpoint["results"]) == len(parent.results)
        assert child.owner_id == "alice"
    replay = await _derive(client, parent, "slides", "derive-slides-request")
    assert replay.status_code == 202 and replay.headers.get("Idempotency-Replayed") == "true"
    assert (await _derive(client, parent, "mindmap", "derive-slides-request")).status_code == 409
    # 开放检索的任务若带上传文件，文件随任务带走（写作者要读），契约仍是开放检索
    name, raw = FILES[0]
    attachment = (await parse_attachment(raw, name)).model_dump(mode="json")
    uploaded = deepcopy(parent)
    uploaded.orchestration.checkpoint["scratch"]["attachments"] = [attachment]
    # 服务端在建原任务时写下的原件登记随派生任务带走，派生幻灯片才能读原文图页
    registry = {attachment["id"]: {"owner": "alice", "sha256": "0" * 64, "size": len(raw)}}
    uploaded.orchestration.checkpoint["scratch"]["attachment_originals"] = registry
    execution, _ = prepare_derivation(uploaded, settings, "slides")
    scratch = execution.checkpoint["scratch"]
    assert scratch["attachments"] == [attachment]
    assert scratch["attachment_originals"] == registry
    assert not provided_material(contract_from_scratch(scratch))


async def test_derived_slides_cite_parent_evidence_without_searching(service):  # noqa: F811
    client, repo, settings = service
    parent = await failed_parent(repo, settings)
    original = parent.orchestration.model_dump_json()
    response = await _derive(client, parent, "slides", "run-derived-slides")
    assert response.status_code == 202, response.text
    child = await _run_next(repo, settings, FakeLLM())
    assert child.status in {"done", "needs_review"}
    assert child.sources == parent.sources
    deck = child.orchestration.checkpoint["scratch"]["workbench"]["extras"]["deck"]
    assert deck["slides"] and all(slide["citations"] == [1] for slide in deck["slides"])
    after = await repo.get_run(parent.id)
    assert after.orchestration.model_dump_json() == original


async def test_derivation_needs_a_finished_task_with_verified_evidence(service):  # noqa: F811
    client, repo, settings = service
    parent = await failed_parent(repo, settings)
    assert derivation_offer(_with_contract(parent, "litReview", "deep"))["available"]
    # 只读指定材料的任务却没有登记任何材料：新任务过不了逐份核对，创建之前就说明
    for key in ("litReview", "paperRead"):
        closed = derivation_offer(_with_contract(parent, key, "none"))
        assert not closed["available"] and closed["targets"] == []
        assert "指定材料" in closed["reason"]
    empty = deepcopy(parent)
    empty.results = []
    assert "核验" in derivation_offer(empty)["reason"]
    legacy = deepcopy(parent)
    del legacy.orchestration.checkpoint["scratch"][CONTRACT_SCRATCH_KEY]
    assert "缺少任务信息" in derivation_offer(legacy)["reason"]
    for token, expected in [("revision-bob", 404), ("revision-reader", 403)]:
        result = await _derive(
            client, parent, "slides", f"derive-{token}", Authorization=f"Bearer {token}"
        )
        assert result.status_code == expected
    # Guarded set_status cannot resurrect a finished run; force the fixture state.
    await force_status(repo, parent.id, "running")
    running = await repo.get_run(parent.id)
    assert derivation_offer(running)["targets"] == []
    assert (await _derive(client, running, "slides", "derive-running")).status_code == 409


async def test_review_and_analysis_tasks_explain_why_they_cannot_be_derived(service):  # noqa: F811
    client, repo, settings = service
    review, _ = await _material_parent(
        repo, settings, "peerReview", "请评审上传的论文", files=FILES[:1]
    )
    offer = derivation_offer(review)
    assert not offer["available"] and offer["targets"] == []
    # 原因说明评审交付的是什么，并指出可行的做法
    assert "同行评审" in offer["reason"] and "论文精读" in offer["reason"]
    for mode in ("slides", "mindmap"):
        refused = await _derive(client, review, mode, f"derive-review-{mode}")
        assert refused.status_code == 409 and "同行评审" in refused.text
    assert await repo.claim_next_run("worker") is None

    open_parent = await failed_parent(repo, settings)
    analysis = derivation_offer(_with_contract(open_parent, "dataAnalysis", "none"))
    assert not analysis["available"] and analysis["targets"] == []
    assert "数据分析" in analysis["reason"]
    # 幻灯片与导图是交付形式，不再作为派生的起点
    deck = derivation_offer(_with_contract(open_parent, "slides", "quick"))
    assert not deck["available"] and "论文精读" in deck["reason"]


async def test_closed_material_tasks_seed_closed_tasks_with_their_material(service):  # noqa: F811
    client, repo, settings = service
    # 原任务里只供综述、精读写作者使用的记录，以及原任务的正文与审核状态
    own = {
        "paper_abstracts": {"version": 1, "items": []},
        "review_coverage": {"version": 1},
        "workbench": {"template": "parent", "extras": {}},
    }
    review, _ = await _material_parent(
        repo, settings, "litReview", "比较上传的两份材料的方法与结论", files=FILES, extra=own
    )
    reading, _ = await _material_parent(
        repo, settings, "paperRead", PAPER, sections=SECTIONS, extra=own
    )
    for parent, origin in ((review, "litReview"), (reading, "paperRead")):
        original = parent.orchestration.model_dump_json()
        assert derivation_offer(parent)["targets"] == ["slides", "mindmap"]
        material = parent.orchestration.checkpoint["scratch"]
        assert all(key in material for key in own)
        for mode, writer in (("slides", "slide_writer"), ("mindmap", "mindmap_writer")):
            response = await _derive(client, parent, mode, f"derive-{origin}-{mode}")
            assert response.status_code == 202, response.text
            child = await repo.get_run(response.json()["run_id"])
            scratch = child.orchestration.checkpoint["scratch"]
            contract = contract_from_scratch(scratch)
            # 目标契约仍是「仅指定材料」，指定材料门因此照常执行
            assert contract.template == mode and contract.strategy == "none"
            assert provided_material(contract)
            assert contract.papers == contract_from_scratch(material).papers
            assert scratch[DERIVATION_KEY]["from_template"] == origin
            # 门与写作者读取的材料原样带走
            for key in ("attachments", "intake_sources", "paper_sources"):
                assert scratch.get(key) == material.get(key), key
            assert scratch["intake_sources"]["documents"]
            # 不带：只供原写作者使用的记录，以及原任务的正文、审核与修订状态
            for key in ("paper_abstracts", "review_coverage", "workbench", REVISION_KEY):
                assert key not in scratch, key
            assert child.orchestration.checkpoint["report"] is None
            assert [s["agent"] for s in child.orchestration.definition["steps"]] == [writer]
            assert len(child.orchestration.checkpoint["results"]) == len(parent.results)
            assert child.owner_id == "alice"
        replay = await _derive(client, parent, "slides", f"derive-{origin}-slides")
        assert replay.headers.get("Idempotency-Replayed") == "true"
        denied = await _derive(
            client, parent, "slides", f"derive-{origin}-bob", Authorization="Bearer revision-bob"
        )
        assert denied.status_code == 404
        assert (await repo.get_run(parent.id)).orchestration.model_dump_json() == original


async def test_derived_closed_slides_are_checked_against_every_supplied_file(service):  # noqa: F811
    client, repo, settings = service
    parent, sources = await _material_parent(
        repo, settings, "litReview", "比较上传的两份材料的方法与结论", files=FILES
    )
    original = parent.orchestration.model_dump_json()
    response = await _derive(client, parent, "slides", "run-closed-slides")
    assert response.status_code == 202, response.text
    child = await _run_next(repo, settings, MaterialLLM(sources))
    assert child.status in {"done", "needs_review"}
    bundle, gate = _corpus_gate(child)
    assert gate.status == "pass", gate.issues
    assert {"pptx", "md"} <= {file.format for file in bundle.files}
    deck = child.orchestration.checkpoint["scratch"]["workbench"]["extras"]["deck"]
    assert deck["slides"] and all(slide["citations"] == [1, 2] for slide in deck["slides"])
    assert (await repo.get_run(parent.id)).orchestration.model_dump_json() == original

    # 正文漏引一份指定材料：门失败，不因为其余材料齐全而放行
    omitted = deepcopy(child)
    omitted.report.markdown = omitted.report.markdown.replace("[2]", "")
    _, gate = _corpus_gate(omitted)
    assert gate.status == "fail" and "beta.txt" in str(gate.issues)
    # 材料清单里多出一份没有已核验证据的文件：门失败，缺口标注待核；
    # 覆盖缺口不涉及事实真伪，正式文件照常生成，不拦下交付。
    from deep_research.workbench.issue_tiers import hard_issues

    extra = await parse_attachment(b"Gamma is another required material.", "gamma.txt")
    missing = deepcopy(child)
    missing.orchestration.checkpoint["scratch"]["attachments"].append(extra.model_dump())
    flagged, gate = _corpus_gate(missing)
    assert gate.status == "fail" and "gamma.txt" in str(gate.issues)
    assert not hard_issues(gate) and "pptx" in {file.format for file in flagged.files}
    from io import BytesIO

    from pptx import Presentation

    pptx = next(file for file in flagged.files if file.format == "pptx")
    # 渲染器可能另加封面；标记绑定的是原始内容页而非固定的物理页码。
    slides = Presentation(BytesIO(pptx.data)).slides
    first_note = next(
        slide.notes_slide.notes_text_frame.text
        for slide in slides
        if "本页讨论" in slide.notes_slide.notes_text_frame.text
    )
    assert "覆盖或处理缺口" in first_note
    # 材料登记整份丢失：没有可核对的材料，记录完整性问题仍是硬门
    stripped = deepcopy(child)
    for key in ("attachments", "intake_sources"):
        del stripped.orchestration.checkpoint["scratch"][key]
    _, gate = _corpus_gate(stripped)
    assert gate.status == "fail" and hard_issues(gate)


async def test_paper_reading_seeds_slides_and_mindmap_from_the_paper(service):  # noqa: F811
    client, repo, settings = service
    uploaded, file_sources = await _material_parent(
        repo, settings, "paperRead", "精读上传的论文，重点看方法", files=FILES[:1]
    )
    linked, section_sources = await _material_parent(
        repo, settings, "paperRead", PAPER, sections=SECTIONS
    )
    for parent, mode, sources, formats in (
        (uploaded, "slides", file_sources, {"pptx", "md"}),
        (linked, "mindmap", section_sources, {"html", "png", "md"}),
    ):
        response = await _derive(client, parent, mode, f"run-reading-{mode}")
        assert response.status_code == 202, response.text
        child = await _run_next(repo, settings, MaterialLLM(sources))
        assert child.status in {"done", "needs_review"}
        scratch = child.orchestration.checkpoint["scratch"]
        assert scratch[DERIVATION_KEY]["from_template"] == "paperRead"
        bundle, gate = _corpus_gate(child)
        assert gate.status == "pass", gate.issues
        assert formats <= {file.format for file in bundle.files}
        assert f"[{len(sources)}]" in child.report.markdown


async def test_incomplete_or_pasted_material_is_refused_before_a_task_is_created(service):  # noqa: F811
    client, repo, settings = service
    # 一份上传文件没有任何已核验发现：派生不重新读取材料，新任务补不回这份缺口
    partial, _ = await _material_parent(
        repo,
        settings,
        "litReview",
        "比较上传的两份材料的方法与结论",
        files=FILES,
        unread=("beta.txt",),
    )
    offer = derivation_offer(partial)
    assert not offer["available"] and offer["targets"] == []
    assert "指定材料" in offer["reason"] and "beta.txt" in offer["reason"]
    refused = await _derive(client, partial, "slides", "derive-partial-material")
    assert refused.status_code == 409 and "beta.txt" in refused.text

    # 只取得作者摘要的指定论文不算读完，「仅指定材料」的任务不能据此交付
    abstract_only, _ = await _material_parent(
        repo, settings, "paperRead", PAPER, sections=SECTIONS[:1]
    )
    truncated = deepcopy(abstract_only)
    intake = truncated.orchestration.checkpoint["scratch"]["intake_sources"]
    intake["documents"][0]["truncated"] = True
    assert "未完整导入" in derivation_offer(truncated)["reason"]

    # 粘贴的论文文本既不是文件也不是链接，没有可以逐份核对的材料
    pasted, _ = await _material_parent(
        repo, settings, "paperRead", "Snapshot spectral imaging reconstructs a cube. " * 8
    )
    assert pasted.orchestration.checkpoint["scratch"]["intake_sources"]["mode"] == "pasted"
    offer = derivation_offer(pasted)
    assert not offer["available"] and "粘贴" in offer["reason"]
    refused = await _derive(client, pasted, "mindmap", "derive-pasted-paper")
    assert refused.status_code == 409 and "粘贴" in refused.text
    assert await repo.claim_next_run("worker") is None
