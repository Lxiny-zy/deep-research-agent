"""内置角色与验收门在前端都要有中文名，否则用户会看到 research_writer 这类内部 ID。"""

from __future__ import annotations

import re
from pathlib import Path

import deep_research.api  # noqa: F401  导入即触发全部内置角色注册
from deep_research.registry import available

WORKBENCH_TS = Path(__file__).resolve().parents[1] / "frontend" / "src" / "lib" / "workbench.ts"


def test_every_builtin_role_has_a_step_label():
    source = WORKBENCH_TS.read_text(encoding="utf-8")
    block = re.search(r"const ROLE_LABEL[^{]*\{(.*?)\n\}", source, re.S)
    assert block, "ROLE_LABEL map not found in workbench.ts"
    labelled = set(re.findall(r"^\s*([a-z_]+):", block.group(1), re.M))
    missing = sorted(set(available()) - labelled)
    assert not missing, f"frontend/src/lib/workbench.ts ROLE_LABEL 缺少角色：{missing}"


PACKAGE = Path(__file__).resolve().parents[1] / "deep_research"
GATE_LABELS_TS = PACKAGE.parent / "frontend" / "src" / "lib" / "gateLabels.ts"


def test_every_gate_the_backend_emits_has_a_label_and_is_counted_by_name():
    emitted: set[str] = set()
    for path in PACKAGE.rglob("*.py"):
        emitted.update(
            re.findall(r'GateResult\(\s*"([a-z_]+)"', path.read_text(encoding="utf-8"))
        )
    assert {"citation", "file_readability", "research_sufficiency"} <= emitted
    source = GATE_LABELS_TS.read_text(encoding="utf-8")
    block = re.search(r"const GATE_LABEL[^{]*\{(.*?)\n\}", source, re.S)
    assert block, "GATE_LABEL map not found in gateLabels.ts"
    labelled = set(re.findall(r"^\s*([a-z_]+):", block.group(1), re.M))
    missing = sorted(emitted - labelled)
    assert not missing, f"frontend/src/lib/gateLabels.ts GATE_LABEL 缺少验收门：{missing}"
    # 运营概览按门名统计待复核原因；漏掉的门会被并进「其他检查」
    from deep_research.workbench.operations_summary import GATE_NAMES

    uncounted = sorted(emitted - GATE_NAMES)
    assert not uncounted, f"operations_summary.GATE_NAMES 缺少验收门：{uncounted}"
