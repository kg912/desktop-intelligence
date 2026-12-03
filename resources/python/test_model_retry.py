"""H4 (specs/agent-harness-reliability.md 5.3; F2, A4, A5): transient model-call failures are retried; a step that still
fails no longer takes dependants that have another successful dependency with it; synthesis names unchanged files."""
import asyncio
import json

import pytest

import multi_agent_sidecar as s
from test_reflection_evidence import FakeOpenRouter, run_one_step, events, CALL, ANSWER, NO_CLAIMS

OK_JUDGE = {"content": '{"score": 5, "reason": "ok", "issues": []}'}


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    monkeypatch.setattr(s, "RETRY_BASE_S", 0.0)




class Raising(FakeOpenRouter):
    """FakeOpenRouter whose route may raise (a failed try): the request is recorded first, partial text streamed."""

    def __call__(self, _key, model, messages, tools, _max_tokens, on_delta, _cancelled, *_a, **_k):
        body = json.loads(json.dumps({"model": model, "messages": messages, "tools": tools}))
        from test_reflection_evidence import role_of
        role = role_of(body)
        self.requests.append((role, body))
        reply = self.route(role, body)
        if isinstance(reply, Exception):
            on_delta("content", "partial text that will be cleared ")
            raise reply
        reply = json.loads(json.dumps(reply))
        if reply.get("content"):
            on_delta("content", reply["content"])
        return {"role": "assistant", "content": reply.get("content", ""), **({"tool_calls": reply["tool_calls"]} if reply.get("tool_calls") else {}),
                "finish_reason": "tool_calls" if reply.get("tool_calls") else "stop"}, {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2, "cost": 0}


def run_with(route, **kw):
    import test_reflection_evidence as tre
    original = tre.FakeOpenRouter
    tre.FakeOpenRouter = Raising
    try:
        return run_one_step(route, **kw)
    finally:
        tre.FakeOpenRouter = original


def scripted(failing_tries):
    """Worker: the first `failing_tries` requests fail transiently; then tool call, then answer."""
    left = [failing_tries]

    def route(role, body):
        if role == "judge":
            return OK_JUDGE
        if role != "worker":
            return {"content": "done [1.1]"}
        if left[0]:
            left[0] -= 1
            return s.TransientModelError("OpenRouter error: upstream idle timeout")
        return {"content": ANSWER + NO_CLAIMS} if any(m["role"] == "tool" for m in body["messages"]) else CALL
    return route


def test_a4_a_transient_failure_is_retried_and_the_run_completes():
    approvals = []
    run, fake = run_with(scripted(1), tool_result=lambda n: approvals.append(n) or "file text")
    [retry] = events(run, "model_retry")
    assert retry["agentId"] == "1.1" and retry["try"] == 1 and "upstream idle timeout" in retry["reason"]
    assert run.events[-1]["type"] == "task_complete" and not events(run, "agent_failed")
    first, second = fake.of("worker")[:2]
    assert first == second  # the failed request is replayed unchanged
    assert approvals == [1]  # no tool ran twice


def test_a_failure_after_a_tool_call_is_streamed_never_runs_the_tool_twice():
    tries = iter([s.TransientModelError("stream ended without a finish reason"), CALL])

    def route(role, body):
        if role == "judge":
            return OK_JUDGE
        if role != "worker":
            return {"content": "done [1.1]"}
        if any(m["role"] == "tool" for m in body["messages"]):
            return {"content": ANSWER + NO_CLAIMS}
        return next(tries)
    approvals = []
    run, fake = run_with(route, tool_result=lambda n: approvals.append(n) or "file text")
    assert approvals == [1] and run.events[-1]["type"] == "task_complete"


@pytest.mark.parametrize("status", [400, 401, 403, 404])
def test_permanent_errors_are_not_retried(status):
    def route(role, body):
        if role == "worker":
            return RuntimeError(f"OpenRouter HTTP {status}: bad")
        return OK_JUDGE if role == "judge" else {"content": "done"}
    run, fake = run_with(route)
    assert len(fake.of("worker")) == 1 and not events(run, "model_retry")
    assert events(run, "agent_failed")


def test_context_overflow_is_not_retried():
    def route(role, body):
        return s.ContextExceeded("Context window exceeded for m/w: too long") if role == "worker" else OK_JUDGE
    run, fake = run_with(route)
    assert len(fake.of("worker")) == 1 and not events(run, "model_retry")


def test_three_retries_then_the_step_fails():
    run, fake = run_with(scripted(10))
    assert len(fake.of("worker")) == 4 and [e["try"] for e in events(run, "model_retry")] == [1, 2, 3]
    [failed] = events(run, "agent_failed")
    assert "upstream idle timeout" in failed["reason"]


def test_retry_delay_backoff_and_retry_after(monkeypatch):
    monkeypatch.setattr(s, "RETRY_BASE_S", 1.0)
    assert s.retry_delay(0, None, rand=lambda: 0) == 1.0 and s.retry_delay(2, None, rand=lambda: 0) == 4.0
    assert 1.0 <= s.retry_delay(0, None) <= 1.25
    assert s.retry_delay(1, 7.0) == 7.0


def test_transient_classification():
    assert s.is_transient_status(408) and s.is_transient_status(429) and s.is_transient_status(503)
    assert not any(s.is_transient_status(c) for c in (400, 401, 403, 404, 413))


def test_a_failed_try_is_charged_to_the_budget():
    pricing = {"m/w": s.Pricing(prompt=0.001, completion=0.002, contextLength=100_000)}
    run, _ = run_with(scripted(1), request={"pricing": pricing})
    [retry] = events(run, "model_retry")
    assert retry["chargedUsd"] > 0
    assert run.total_cost >= retry["chargedUsd"]


# ── Degrade instead of cascade (A5) ──────────────────────────────────────────

PLAN3 = [{"id": "1.1", "label": "Edit README", "role": "Readme", "dependsOn": []},
         {"id": "1.2", "label": "Edit INSTALLATION", "role": "Install", "dependsOn": []},
         {"id": "2.1", "label": "Edit CHANGELOG", "role": "Changelog", "dependsOn": ["1.1", "1.2"]},
         {"id": "2.2", "label": "Check install links", "role": "Links", "dependsOn": ["1.2"]}]


def run_plan3():
    def route(role, body):
        system = body["messages"][0]["content"]
        if role == "planner":
            return {"content": json.dumps(PLAN3)}
        if role == "judge":
            return OK_JUDGE
        if role == "synthesis":
            return {"content": "Summary of the run."}
        if "Install agent" in system:
            return s.TransientModelError("OpenRouter error: upstream idle timeout")
        return {"content": "Done with my part of the documentation update." + NO_CLAIMS}
    fake = Raising(route)
    s._stream_openrouter = fake
    cfg = s.Config(maxAgents=4, budgetCapUsd=1, models={"orchestrator": "m/o", "worker": "m/w", "reflection": "m/r", "synthesizer": "m/s"},
                   reflectionPassThreshold=3, maxRetriesPerAgent=0, hitlTimeoutMs=60_000)
    run = s.Run("r3", s.RunRequest(runId="r3", chatId="c", task="Update the docs", config=cfg, openRouterApiKey="k",
                                   currentDateTime="Current date and time: x.", tools=[]))

    async def approve(*_a, **_k):
        return True, ""
    run.wait_for_approval = approve
    asyncio.run(s.orchestrate(run))
    return run, fake


def test_a5_a_dependant_with_another_successful_dependency_runs_and_is_told():
    run, fake = run_plan3()
    failed = {e["agentId"]: e["reason"] for e in run.events if e["type"] == "agent_failed"}
    assert set(failed) == {"1.2", "2.2"}
    assert "upstream idle timeout" in failed["1.2"] and failed["2.2"] == "dependency 1.2 failed"
    changelog = [b for r, b in fake.requests if r == "worker" and "Changelog agent" in b["messages"][0]["content"]][0]
    assert "[1.2 FAILED: " in changelog["messages"][1]["content"] and "[1.1] " in changelog["messages"][1]["content"]
    assert run.events[-1]["type"] == "task_complete"


def test_synthesis_names_every_planned_file_no_step_changed():
    fake = Raising(lambda role, body: {"content": "The docs were updated."})
    s._stream_openrouter = fake
    cfg = s.Config(maxAgents=1, budgetCapUsd=1, models={"synthesizer": "m/s"}, reflectionPassThreshold=3, maxRetriesPerAgent=0, hitlTimeoutMs=1_000)
    run = s.Run("rs", s.RunRequest(runId="rs", chatId="c", task="Update the docs", config=cfg, openRouterApiKey="k", currentDateTime="x"))
    steps = [{"id": "1.1", "label": "Docs", "role": "Docs", "dependsOn": [], "writes": ["/Users/you/project/README.md", "/Users/you/project/INSTALLATION.md"]},
             {"id": "1.2", "label": "Changelog", "role": "Log", "dependsOn": [], "writes": ["/Users/you/project/CHANGELOG.md"]}]
    run.evidence = {"1.1": {"c1": {"name": "builtin__fs_edit", "args": json.dumps({"path": "/Users/you/project/README.md"}), "ok": True, "result": "Edited"}},
                    "1.2": {}}
    state = {"run": run, "steps": steps, "outputs": {"1.1": "README done"}, "failures": {"1.2": "upstream idle timeout"}}
    asyncio.run(s.synthesize_node(state))
    prompt = [b for r, b in fake.requests][0]["messages"][1]["content"]
    assert "/Users/you/project/INSTALLATION.md" in prompt and "/Users/you/project/CHANGELOG.md" in prompt
    final = run.events[-1]["finalOutput"]
    assert run.events[-1]["type"] == "task_complete"
    assert "Not changed: /Users/you/project/INSTALLATION.md, /Users/you/project/CHANGELOG.md" in final
    assert "README.md" not in final.split("Not changed:")[1]


def test_rerun_failed_targets_every_failed_step(tmp_path, monkeypatch):
    monkeypatch.setattr(s, "STATE", s.StateStore(str(tmp_path / "state.db")))
    run, _ = run_plan3()
    run.finished = True
    s.RUNS[run.run_id] = run
    rerun, state = s.prepare_rerun(run.run_id, "failed", api_key="k")
    # Both failed steps; 2.1 ran without 1.2's output, so it is marked stale (or re-run, with its dependants).
    assert rerun.resume_event["steps"] == ["1.2", "2.2"] and rerun.resume_event["stale"] == ["2.1"] and state["rerun"]
    assert "1.2" not in state["failures"] and "2.2" not in state["failures"]
    run, _ = run_plan3()  # prepare_rerun dropped the failed agents from the saved state: a fresh run for the second variant
    run.finished = True
    s.RUNS[run.run_id] = run
    rerun, _ = s.prepare_rerun(run.run_id, "failed", api_key="k", with_dependents=True)
    assert rerun.resume_event["steps"] == ["1.2", "2.2", "2.1"]
