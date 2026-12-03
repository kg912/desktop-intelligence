"""Spec A Phase 6: consumed tool results become stubs in the worker's history; read_evidence / grep_evidence
re-read them from the evidence store (no Electron round trip, no approval)."""
import json

import fixture_run
import multi_agent_sidecar as s
from test_reflection_evidence import events, run_one_step

BRAVE = ("[1] Istanbul to Nevsehir flights\nhttps://a.example/x\nDirect flights take about an hour and 20 minutes.\n\n"
         "[2] Nevsehir airport guide\nhttps://b.example/y\nThe airport is 40 km from Goreme.")
RAIL = "[1] Izmir rail\nhttps://c.example/z\nThe IZBAN train runs every 30 minutes to Selcuk."


def tool_call(cid, path):
    return {"tool_calls": [{"id": cid, "type": "function", "function": {"name": "fs__read_file", "arguments": json.dumps({"path": path})}}]}


def test_stub_text():
    entry = {"name": "builtin__brave_web_search", "args": '{"query": "IST NAV"}', "ok": True, "attempt": 0, "result": BRAVE,
             "snippets": s.split_snippets(BRAVE, 3)}
    assert s.evidence_stub("call_x", entry) == (
        '[callId: call_x] builtin__brave_web_search {"query": "IST NAV"}: 2 snippets S3.1–S3.2, 0.2 KB — titles: '
        "Istanbul to Nevsehir flights; Nevsehir airport guide — an earlier result shown as a stub; "
        'use read_evidence("S3.1") or grep_evidence to see its text]')


def test_read_and_grep_evidence():
    store = {"call_x": {"name": "b", "args": "{}", "ok": True, "attempt": 0, "result": BRAVE, "snippets": s.split_snippets(BRAVE, 1)},
             "call_y": {"name": "b", "args": "{}", "ok": True, "attempt": 0, "result": RAIL, "snippets": s.split_snippets(RAIL, 2)}}
    assert s.evidence_tool("read_evidence", '{"ref": "S1.2"}', store) == (
        "[S1.2] (chars 0–76 of 76)\nNevsehir airport guide\nhttps://b.example/y\nThe airport is 40 km from Goreme.")
    assert s.evidence_tool("read_evidence", '{"ref": "call_y", "start": 4, "length": 10}', store) == "[call_y] (chars 4–14 of 83)\nIzmir rail"
    assert s.evidence_tool("read_evidence", '{"ref": "S9.9"}', store).startswith("No snippet or call S9.9. Known: S1.1, S1.2, S2.1")
    assert s.evidence_tool("grep_evidence", '{"pattern": "airport|train"}', store) == (
        "[S1.2] Nevsehir airport guide\n[S1.2] The airport is 40 km from Goreme.\n[S2.1] The IZBAN train runs every 30 minutes to Selcuk.")
    assert s.evidence_tool("grep_evidence", '{"pattern": "train", "callId": "call_x"}', store) == "No match for train."
    assert s.evidence_tool("grep_evidence", '{"pattern": "[unclosed"}', store) == "No match for [unclosed."  # bad regex → literal


def test_under_60_percent_every_result_stays_in_full_and_snippets_verify():
    """H1 replaces Phase 6's "consumed" rule: with room in the window, no result is stubbed."""
    calls = iter([tool_call("call_a", "/a"), tool_call("call_b", "/b"),
                  {"content": "Flights take 1 h 20 [c1]; the IZBAN train runs every 30 minutes [c2].\n\n```claims\n"
                              + json.dumps([{"id": "c1", "claim": "flights 1 h 20", "snippets": ["S1.1"]},
                                            {"id": "c2", "claim": "IZBAN every 30 minutes", "snippets": ["S2.1"]}]) + "\n```"}])
    run, fake = run_one_step(lambda role, body: {"content": '{"score": 5, "reason": "ok", "issues": []}'} if role == "judge"
                             else next(calls) if role == "worker" else {"content": "done [1.1]"},
                             tool_result=lambda n: (BRAVE, RAIL)[n - 1])
    last = fake.of("worker")[-1]["messages"]
    tools = [m["content"] for m in last if m["role"] == "tool"]
    assert tools[0].startswith("[callId: call_a]\n[S1.1] Istanbul to Nevsehir flights")  # not stubbed
    assert tools[1] == "[callId: call_b]\n[S2.1] Izmir rail\nhttps://c.example/z\nThe IZBAN train runs every 30 minutes to Selcuk."
    [result] = events(run, "reflection_result")
    assert result["passed"] and result["claimStatuses"] == {"c1": "verified", "c2": "verified"}
    assert not events(run, "context_compacted")
    # The evidence tools are offered, and the system prompt says when results become stubs.
    assert {"read_evidence", "grep_evidence"} <= {t["name"] for t in fake.of("worker")[0]["tools"]}
    assert "nears the model's context window" in fake.of("worker")[0]["messages"][0]["content"]


BIG_FILES = {n: f"file {n} " + "".join(f"line {i} of file {n}\n" for i in range(1200)) for n in (1, 2, 3)}


def test_a1_three_large_reads_are_all_in_full_in_the_next_request():
    """A1: a worker that reads the README and two other large files has all three in full in its next request."""
    calls = iter([tool_call("call_r", "/Users/you/project/README.md"), tool_call("call_f", "/Users/you/project/FEATURES.md"),
                  tool_call("call_i", "/Users/you/project/INSTALLATION.md"), {"content": "All three read." + "\n\n```claims\n[]\n```"}])
    run, fake = run_one_step(lambda role, body: {"content": '{"score": 5, "reason": "ok", "issues": []}'} if role == "judge"
                             else next(calls) if role == "worker" else {"content": "done [1.1]"},
                             tool_result=lambda n: BIG_FILES[n])
    answer_request = fake.of("worker")[3]["messages"]
    shown = "\n".join(str(m["content"]) for m in answer_request if m["role"] == "tool")
    assert all(text in shown for text in BIG_FILES.values())
    assert not any(c["function"]["name"] == "read_evidence" for r in fake.of("worker") for m in r["messages"] for c in m.get("tool_calls") or [])


def test_a2_over_60_percent_of_a_small_window_stubs_oldest_keeps_last_3_rounds_and_fits():
    """A2: above 60 % of a deliberately small window the oldest results are stubbed, the last 3 rounds are not."""
    paths = ["/a", "/b", "/c", "/d", "/e"]
    calls = iter([tool_call(f"call_{i}", p) for i, p in enumerate(paths)] + [{"content": "Done.\n\n```claims\n[]\n```"}])
    run, fake = run_one_step(lambda role, body: {"content": '{"score": 5, "reason": "ok", "issues": []}'} if role == "judge"
                             else next(calls) if role == "worker" else {"content": "done [1.1]"},
                             tool_result=lambda n: BIG_FILES[1].replace("file 1", f"file {n}"),
                             request={"pricing": {"m/w": s.Pricing(prompt=0, completion=0, contextLength=40_000)}})
    last = fake.of("worker")[-1]["messages"]
    tools = [str(m["content"]) for m in last if m["role"] == "tool"]
    assert [t.startswith("[callId: ") and "shown as a stub" in t for t in tools] == [True, True, False, False, False]
    assert s.estimate_tokens(json.dumps(last)) <= 40_000 * 0.6
    [compacted, *_] = events(run, "context_compacted")
    assert compacted["stubbed"] >= 1


def test_read_evidence_needs_no_approval_and_is_not_evidence():
    calls = iter([tool_call("call_a", "/a"), tool_call("call_b", "/b"),
                  {"tool_calls": [{"id": "call_r", "type": "function", "function": {"name": "read_evidence", "arguments": '{"ref": "S1.2"}'}}]},
                  {"content": "The airport is 40 km from Goreme, as the guide says [c1].\n\n```claims\n"
                              + json.dumps([{"id": "c1", "claim": "40 km", "snippets": ["S1.2"]}]) + "\n```"}])
    approvals = []
    run, fake = run_one_step(lambda role, body: {"content": '{"score": 5, "reason": "ok", "issues": []}'} if role == "judge"
                             else next(calls) if role == "worker" else {"content": "done [1.1]"},
                             tool_result=lambda n: approvals.append(n) or (BRAVE, RAIL)[n - 1])
    assert approvals == [1, 2]  # two Electron round trips; read_evidence never asked
    assert set(run.evidence["1.1"]) == {"call_a", "call_b"}
    read = [m for m in fake.of("worker")[-1]["messages"] if m["role"] == "tool"][-1]["content"]
    assert read == "[S1.2] is already shown in full above, in the result of call_a; read it there."  # H1: still in full
    done = [e for e in events(run, "tool_done") if e["callId"] == "call_r"]
    assert done and done[0]["ok"] and events(run, "reflection_result")[0]["passed"]


def test_fixture_worker_prompts_under_h1():
    """H1 replaces Phase 6's ceiling. Each recorded worker request rebuilt from its agent's history (a 131,072 window,
    the fixture model's): a request at or under 60 % goes out unchanged; a larger one is stubbed and fits."""
    fx = fixture_run.load()
    window, untouched, stubbed = 131_072, 0, 0
    for agent in fixture_run.worker_agents(fx):
        workers = [r for r in fx["records"][agent] if r["kind"] == "model" and r["role"] == "worker"]
        history = workers[-1]["request"]["messages"]
        for r in workers:
            prompt = history[:r["request"].get("messageCount", len(r["request"]["messages"]))]
            plan = s.plan_compaction([{"role": m.get("role"), "tokens": s.estimate_tokens(json.dumps(m)), "toolCalls": bool(m.get("tool_calls")),
                                       "stubTokens": 60} for m in prompt], window)
            if plan["stub"]:
                stubbed += 1
                assert plan["total"] <= window * s.COMPACT_TO or plan["over"]
                assert plan["total"] < window
            else:
                untouched += 1
                assert plan["total"] <= window * s.COMPACT_AT
    assert untouched + stubbed == 40 and untouched >= 30  # most of that run never needed a stub
