"""Agent shell, no-regression contract (specs/agent-shell-and-parity.md section 6, X22): with no `shell` in the run
request, the planner's and the workers' prompts and tool lists (file access on, one write root) and the maxToolRounds
defaults stay byte-identical to the Phase 0 capture.
Regenerate only on purpose: DI_WRITE_GOLDENS=1 python -m pytest test_shell_goldens.py (and name the reason in progress.md)."""
import asyncio
import json
import os
from pathlib import Path

import pytest
from pydantic import ValidationError

import fake_harness as h
import multi_agent_sidecar as s

GOLDEN = Path(__file__).parent / "tests" / "fixtures" / "shell-goldens" / "prompts.json"
ROOTS = [{"path": "/Users/you/projects/app", "access": "write"}, {"path": "/Users/you/notes", "access": "read"}]
TOOLS = [{"name": f"builtin__{n}", "description": "", "parameters": {"type": "object"}} for n in
         ("web_search", "fs_request_access", "fs_list", "fs_glob", "fs_grep", "fs_read", "fs_edit", "fs_write")]
PLAN = {"steps": [{"id": "1.1", "label": "Fix the parser bug", "role": "Editor", "dependsOn": [], "writes": ["/Users/you/projects/app/src"]},
                  {"id": "2.1", "label": "Review the fix", "role": "Reviewer", "dependsOn": ["1.1"], "writes": []}],
        "checklist": []}


def worker(_agent_id, _body):
    return {"content": h.answer("Done.", [])}


def capture():
    fake = h.Fake({"planner": h.planner(PLAN), "worker": worker, "judge": h.passing_judge, "synthesis": lambda _a, _b: {"content": "Final."}})
    s._stream_openrouter = fake
    config = s.Config(maxAgents=2, budgetCapUsd=1, models={"orchestrator": "m/o", "worker": "m/w", "reflection": "m/r", "synthesizer": "m/s"},
                      reflectionPassThreshold=3, maxRetriesPerAgent=0, hitlTimeoutMs=60_000)
    r = s.Run("run", s.RunRequest(runId="run", chatId="c", task="Fix the failing parser test", config=config, tools=TOOLS,
                                  openRouterApiKey="k", currentDateTime="Current date and time: x.", fs={"roots": ROOTS}))

    async def approve(agent_id, *_a, **_k):
        return (True, "")

    r.wait_for_approval = approve
    asyncio.run(s.orchestrate(r))
    planner = fake.of("planner")[0][1]
    workers = {}
    for agent, body in fake.of("worker"):
        workers.setdefault(agent, body)
    return {"planner": {"system": planner["messages"][0]["content"], "user": planner["messages"][1]["content"]},
            "workers": {agent: {"system": body["messages"][0]["content"], "user": body["messages"][1]["content"],
                                "tools": [t["name"] for t in body["tools"] or []]} for agent, body in sorted(workers.items())},
            "request_dump_keys": sorted(r.request.model_dump().keys()),
            "fs_dump": r.request.model_dump()["fs"]}


def test_prompts_and_tools_with_file_access_and_no_shell_equal_the_phase0_capture():
    got = capture()
    if os.environ.get("DI_WRITE_GOLDENS") == "1":
        GOLDEN.parent.mkdir(parents=True, exist_ok=True)
        GOLDEN.write_text(json.dumps(got, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    assert got == json.loads(GOLDEN.read_text(encoding="utf-8"))


def test_max_tool_rounds_defaults_without_shell_are_12_and_200():  # H5: bounds 200
    base = dict(maxAgents=1, budgetCapUsd=1, models={}, reflectionPassThreshold=1, maxRetriesPerAgent=0, hitlTimeoutMs=1_000)
    assert s.Config(**base).maxToolRounds == 12
    assert s.Config(**base, maxToolRounds=200).maxToolRounds == 200
    with pytest.raises(ValidationError):
        s.Config(**base, maxToolRounds=201)
