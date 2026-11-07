"""Multi-agent file access, no-regression contract R1 (spec section 6): with file access off (no `fs` in the run request),
the planner's and the workers' prompts and the worker tool list stay byte-identical to the Phase 0 capture.
Regenerate only on purpose: DI_WRITE_GOLDENS=1 python -m pytest test_fs_goldens.py (and name the reason in progress.md)."""
import json
import os
from pathlib import Path

import fake_harness as h

GOLDEN = Path(__file__).parent / "tests" / "fixtures" / "fs-goldens" / "prompts.json"
PLAN = {"steps": [{"id": "1.1", "label": "Find the train times", "role": "Rail researcher", "dependsOn": [], "axis": "entity", "covers": ["r1"]},
                  {"id": "2.1", "label": "Check the connection for the train 1.1 found", "role": "Connection checker", "dependsOn": ["1.1"],
                   "axis": "entity", "covers": ["r2"]}],
        "checklist": [{"id": "r1", "text": "train times", "scope": "1.1"}, {"id": "r2", "text": "connection", "scope": "2.1"}]}
FACTS = {"1.1": [("The 08:10 train arrives at 10:40", "r1", "verified")], "2.1": [("The connection takes 20 minutes", "r2", "verified")]}


def capture():
    _, fake = h.run(PLAN, h.researcher(FACTS))
    planner = fake.of("planner")[0][1]
    workers = {}
    for agent, body in fake.of("worker"):
        workers.setdefault(agent, body)  # each agent's first request
    return {"planner": {"system": planner["messages"][0]["content"], "user": planner["messages"][1]["content"]},
            "workers": {agent: {"system": body["messages"][0]["content"], "user": body["messages"][1]["content"],
                                "tools": [t["name"] for t in body["tools"] or []]} for agent, body in sorted(workers.items())}}


def test_prompts_and_worker_tools_equal_the_phase0_capture():
    got = capture()
    if os.environ.get("DI_WRITE_GOLDENS") == "1":
        GOLDEN.parent.mkdir(parents=True, exist_ok=True)
        GOLDEN.write_text(json.dumps(got, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    assert got == json.loads(GOLDEN.read_text(encoding="utf-8"))
