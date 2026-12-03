"""H1 (specs/agent-harness-reliability.md 5.1): the sidecar's compaction rule runs the same cases as contextPolicy.ts."""
import json
from pathlib import Path

import multi_agent_sidecar as s

CASES = json.loads((Path(__file__).parent / "fixtures" / "context_policy_cases.json").read_text())["cases"]


def test_thresholds():
    assert (s.COMPACT_AT, s.COMPACT_TO, s.KEEP_ROUNDS) == (0.6, 0.5, 3)


def test_shared_cases():
    for case in CASES:
        out = s.plan_compaction(case["messages"], case["window"], case.get("extraTokens", 0))
        assert {"stub": out["stub"], "over": out["over"]} == case["expect"], case["name"]
