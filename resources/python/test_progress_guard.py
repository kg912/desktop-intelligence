"""H7 (specs/agent-harness-reliability.md 5.5): the worker's repeat guard and no-progress detector. Same constants and
line as src/main/services/progressGuard.ts."""
import json
import re

import multi_agent_sidecar as s
from test_reflection_evidence import run_one_step, events, ANSWER, NO_CLAIMS

TS = open("../../src/main/services/progressGuard.ts").read()
OK_JUDGE = {"content": '{"score": 5, "reason": "ok", "issues": []}'}


def test_same_constants_and_line_as_single_chat():
    assert f"NO_PROGRESS_LINE =\n  '{s.NO_PROGRESS_LINE}'" in TS
    assert f"NO_PROGRESS_NOTE_AFTER = {s.NO_PROGRESS_NOTE_AFTER}" in TS and f"NO_PROGRESS_STOP_AFTER = {s.NO_PROGRESS_STOP_AFTER}" in TS
    assert set(re.search(r"REPEAT_EXEMPT: ReadonlySet<string> = new Set\(\[(.*?)\]\)", TS).group(1).replace("'", "").split(", ")) == s.REPEAT_EXEMPT


def test_pure_rules():
    m = s.RepeatMemory()
    assert [m.refuse("fs_read", "{}") for _ in range(3)] == [False, False, True]
    m.clear()
    assert not m.refuse("fs_read", "{}") and not any(m.refuse("bash", "{}") for _ in range(5))
    assert not s.round_is_new(["A"], [("A", False)], False) and s.round_is_new(["A"], [("A", False)], True)
    assert s.round_is_new(["A"], [("A ", False)], False) and not s.round_is_new([], [("x", True)], False)
    idle, actions = 0, []
    for _ in range(6):
        idle, action = s.next_idle(idle, False)
        actions.append(action)
    assert actions == ["none", "none", "note", "none", "none", "pause"]


def read_forever():
    n = [0]

    def route(role, body):
        if role == "judge":
            return OK_JUDGE
        if role != "worker":
            return {"content": "done [1.1]"}
        if body["tools"] is None:  # the wrap-up round: no tools offered
            return {"content": ANSWER + NO_CLAIMS}
        n[0] += 1
        return {"tool_calls": [{"id": f"c{n[0]}", "type": "function", "function": {"name": "fs__read_file", "arguments": '{"path": "/big.txt"}'}}]}
    return route


def test_a_worker_that_keeps_reading_the_same_file_ends_its_attempt_with_its_findings():
    run, fake = run_one_step(read_forever(), tool_result=lambda n: "same text every time", maxToolRounds=50)
    worker = fake.of("worker")
    tool_rounds = [b for b in worker if b["tools"]]
    assert len(tool_rounds) <= 7, len(tool_rounds)
    wrap = [b for b in worker if b["tools"] is None][0]
    assert wrap["messages"][-1]["content"] == s.NO_PROGRESS_WRAP
    tool_texts = [m["content"] for m in wrap["messages"] if m["role"] == "tool"]
    assert sum(s.NO_PROGRESS_LINE in t for t in tool_texts) == 1
    assert any("You already called fs__read_file" in t for t in tool_texts)  # the third identical call was refused
    assert run.events[-1]["type"] == "task_complete" and not events(run, "agent_failed")


def test_a_successful_write_clears_the_memory():
    calls = iter([("fs__read_file", {"path": "/a"}), ("fs__read_file", {"path": "/a"}), ("builtin__fs_edit", {"path": "/a", "old_string": "x", "new_string": "y"}),
                  ("fs__read_file", {"path": "/a"})])
    approvals = []

    def route(role, body):
        if role == "judge":
            return OK_JUDGE
        if role != "worker":
            return {"content": "done [1.1]"}
        nxt = next(calls, None)
        if nxt is None:
            return {"content": ANSWER + NO_CLAIMS}
        return {"tool_calls": [{"id": f"c{len(approvals)}{nxt[0]}", "type": "function", "function": {"name": nxt[0], "arguments": json.dumps(nxt[1])}}]}
    tools = [{"name": "fs__read_file", "description": "", "parameters": {"type": "object"}}, {"name": "builtin__fs_edit", "description": "", "parameters": {"type": "object"}}]
    import test_reflection_evidence as tre
    original, tre.TOOLS = tre.TOOLS, tools
    try:
        run_one_step(route, tool_result=lambda n: approvals.append(n) or f"result {n}")
    finally:
        tre.TOOLS = original
    assert len(approvals) == 4  # read, read, edit, read: nothing refused


def test_electron_wrote_flag_counts_as_progress_and_clears_the_memory():
    import asyncio
    route = read_forever()
    calls = [0]

    def bounded(role, body):
        if role == "worker" and body["tools"] is not None and calls[0] >= 9:
            return {"content": ANSWER + NO_CLAIMS}
        if role == "worker" and body["tools"] is not None:
            calls[0] += 1
        return route(role, body)
    holder = {}

    def capture_run(n):
        holder["run"].approval_meta["1.1"] = {"wrote": True}  # what /hitl stores when Electron sends wrote: true
        return "same text every time"
    import test_reflection_evidence as tre
    original = tre.asyncio.run

    def run_capturing(coro):
        holder["run"] = coro.cr_frame.f_locals["run"]
        return original(coro)
    tre.asyncio.run = run_capturing
    try:
        run, fake = run_one_step(bounded, tool_result=capture_run, maxToolRounds=50)
    finally:
        tre.asyncio.run = original
    tool_texts = [m["content"] for b in fake.of("worker") for m in b["messages"] if m["role"] == "tool"]
    assert not any("You already called" in t or s.NO_PROGRESS_LINE in t for t in tool_texts)
    assert not any(b["messages"][-1]["content"] == s.NO_PROGRESS_WRAP for b in fake.of("worker"))
