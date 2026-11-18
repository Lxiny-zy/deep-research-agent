"""A missing target never rerolls successfully classified source assertions."""
import json

import pytest

from deep_research.workbench.fulltext_review import FullTextReviewer, FullTextTargets, _unit_hash
from deep_research.workbench.support import SupportUnit
from tests.test_fulltext_absence import make_corpus


@pytest.mark.parametrize("failure", ["omit", "duplicate", "repeat_omit", "transport"])
async def test_only_missing_or_duplicate_targets_receive_one_protocol_repair(failure):
    _, corpus = make_corpus(complete=True)
    units = [SupportUnit(f"u{index}", "原文是否说明设置？", citations=[1]) for index in range(4)]

    class Targets:
        batches = []

        async def parse(self, system, user, schema, **kwargs):
            assert schema is FullTextTargets
            payload = json.loads(user)
            self.batches.append([item["unit"]["id"] for item in payload["units"]])
            if len(self.batches) == 2 and failure == "transport":
                raise TimeoutError("provider unavailable")
            rows = [{"unit_id": item["unit"]["id"], "target": {
                "kind": "absence", "document_ids": [item["documents"][0]["id"]],
                "reason": "original target",
            }} for item in payload["units"]]
            if len(self.batches) == 1:
                rows = rows[:-1] + (rows[-1:] * 2 if failure == "duplicate" else [])
            elif failure == "repeat_omit":
                rows = []
            return FullTextTargets.model_validate({"targets": rows})

    llm = Targets()
    reviewer = FullTextReviewer(llm, corpus, 50000)
    await reviewer.prepare(units)
    assert llm.batches == [["u0", "u1", "u2", "u3"], ["u3"]]
    assert all(not isinstance(reviewer.targets[_unit_hash(unit)], Exception) for unit in units[:3])
    assert isinstance(reviewer.targets[_unit_hash(units[3])], Exception) == (
        failure in {"repeat_omit", "transport"}
    )


async def test_initial_transport_failure_does_not_fan_out_into_individual_calls():
    _, corpus = make_corpus(complete=True)

    class Failed:
        calls = 0

        async def parse(self, *args, **kwargs):
            self.calls += 1
            raise TimeoutError("provider unavailable")

    llm = Failed()
    reviewer = FullTextReviewer(llm, corpus, 50000)
    units = [SupportUnit(f"u{i}", "原文是否说明设置？", citations=[1]) for i in range(4)]
    await reviewer.prepare(units)
    assert llm.calls == 1
    assert all(isinstance(reviewer.targets[_unit_hash(unit)], Exception) for unit in units)


async def test_long_target_list_is_split_without_dropping_or_repeating_units():
    _, corpus = make_corpus(complete=True)

    class Targets:
        batches = []

        async def parse(self, system, user, schema, **kwargs):
            payload = json.loads(user)
            self.batches.append([item["unit"]["id"] for item in payload["units"]])
            return FullTextTargets.model_validate({"targets": [{
                "unit_id": item["unit"]["id"], "target": {
                    "kind": "absence", "document_ids": [item["documents"][0]["id"]],
                    "reason": "original target",
                },
            } for item in payload["units"]]})

    llm = Targets()
    units = [SupportUnit(f"u{i}", "原文是否说明设置？", citations=[1]) for i in range(35)]
    reviewer = FullTextReviewer(llm, corpus, 500000)
    await reviewer.prepare(units)
    assert [len(batch) for batch in llm.batches] == [16, 16, 3]
    assert [key for batch in llm.batches for key in batch] == [unit.id for unit in units]
    assert len(reviewer.targets) == len(units)
