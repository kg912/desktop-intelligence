"""specs/agent-harness-reliability.md 5.9 (R12): the planner reads before it plans (four read tools, at most 12 rounds),
is told what workers cannot do, has a 16,000-token cap, gets one checklist correction, re-asks a truncated reply, and a
`writes` entry that does not exist and is not in `creates` triggers the one write-scope correction."""
import asyncio
import json

import fake_harness as h
import multi_agent_sidecar as s

P = "/Users/you/project"
ROOTS = [{"path": P, "access": "write"}]
READ = ("fs_list", "fs_glob", "fs_grep", "fs_read")
FS_TOOLS = [{"name": f"builtin__{n}", "description": "", "parameters": {"type": "object"}} for n in
            ("fs_request_access", *READ, "fs_edit", "fs_write", "fs_move", "fs_delete")]
CONFIG = dict(maxAgents=4, budgetCapUsd=1, models={"orchestrator": "m/o", "worker": "m/w", "reflection": "m/r", "synthesizer": "m/s"},
              reflectionPassThreshold=3, maxRetriesPerAgent=0, hitlTimeoutMs=60_000)
# The folder as fs_list shows it (depth 1, hidden included).
LISTING = {P: f"Folder: {P}\ndir  docs/\nfile 120 B  README.md", f"{P}/docs": f"Folder: {P}/docs\nfile 2.0 KB  guide.md"}


def step(id_, writes=(), creates=None):
    return {"id": id_, "label": f"Step {id_}", "role": "Editor", "dependsOn": [], "writes": list(writes), **({"creates": creates} if creates is not None else {})}


def plan(*steps, checklist=True):
    return json.dumps({"steps": list(steps), **({"checklist": [{"id": "r1", "text": "docs updated", "scope": "global"}]} if checklist else {})})


def call(name, args, n=1):
    return {"tool_calls": [{"id": f"t{n}", "type": "function", "function": {"name": f"builtin__{name}", "arguments": json.dumps(args)}}]}


def planned(replies, fs=True, truncated=()):
    """orchestrate() with scripted planner replies (each a dict, or a str of content). Returns (run, planner bodies, tool calls)."""
    replies = list(replies)
    tool_calls = []
    fake = h.Fake({"planner": lambda _a, _b: (lambda r: r if isinstance(r, dict) else {"content": r})(replies.pop(0) if len(replies) > 1 else replies[0]),
                   "worker": lambda a, b: {"content": h.answer(f"Step {a} is done; it reports what it found and changed nothing at all.", [])},
                   "judge": h.passing_judge, "synthesis": lambda _a, _b: {"content": "Final."}})
    n = {"planner": 0}

    def stream(*a, **k):
        message, usage = fake(*a, **k)
        if h.role_of(fake.calls[-1][2]) == "planner":
            n["planner"] += 1
            if n["planner"] in truncated:
                message["finish_reason"] = "length"
        return message, usage

    s._stream_openrouter = stream
    r = s.Run("run", s.RunRequest(runId="run", chatId="c", task="Update the docs", config=s.Config(**CONFIG), tools=FS_TOOLS if fs else h.TOOLS,
                                  openRouterApiKey="k", currentDateTime="Current date and time: x.", **({"fs": {"roots": ROOTS}} if fs else {})))

    async def approve(agent_id, _role, _model, tool, _server, args):
        if agent_id != "planner":
            return True, ""
        tool_calls.append((tool, args))
        if tool == "fs_list":
            if args.get("path") in LISTING:
                return True, LISTING[args["path"]]
            r.approval_meta["planner"] = {"toolError": True}
            return True, f"{args.get('path')} does not exist."
        return True, f"{tool} result"

    r.wait_for_approval = approve
    asyncio.run(s.orchestrate(r))
    return r, [b for _a, b in fake.of("planner")], tool_calls


def steps_of(r):
    return next(e for e in r.events if e["type"] == "orchestrator_plan")["steps"]


def test_cap_is_16000():
    assert s.ROLE_MAX_TOKENS["planner"] == 16_000


def test_the_planner_is_offered_the_four_read_tools_and_its_reads_reach_electron_as_the_planner():
    r, bodies, calls = planned([call("fs_read", {"path": f"{P}/README.md"}), plan(step("1.1", [f"{P}/README.md"]))])
    assert [t["name"] for t in bodies[0]["tools"]] == [f"builtin__{n}" for n in READ]
    assert ("fs_read", {"path": f"{P}/README.md"}) in calls
    tool_msg = bodies[1]["messages"][-1]
    assert (tool_msg["role"], tool_msg["content"]) == ("tool", "fs_read result")
    assert [x["id"] for x in steps_of(r)] == ["1.1"]


def test_at_most_12_tool_rounds_then_the_tools_are_withdrawn():
    r, bodies, calls = planned([call("fs_read", {"path": f"{P}/README.md"})] * 13 + [plan(step("1.1"))])
    reads = [c for c in calls if c[0] == "fs_read"]
    assert len(reads) == 12
    assert "tools" not in bodies[12] or not bodies[12]["tools"]


def test_without_file_tools_the_planner_gets_no_tools_and_no_new_rules():
    r, bodies, _ = planned([json.dumps([{"id": "1.1", "label": "Look", "role": "R", "dependsOn": []}])], fs=False)
    assert not bodies[0].get("tools")
    assert "never plan a commit step" not in bodies[0]["messages"][0]["content"]
    assert len(bodies) == 1  # no checklist correction without file tools


def test_the_prompt_says_what_workers_cannot_do_and_how_writes_are_spelled():
    _r, bodies, _ = planned([plan(step("1.1"))])
    system = bodies[0]["messages"][0]["content"]
    assert "Workers cannot commit or push, and reach the network only when it is granted: never plan a commit step." in system
    assert 'Every "writes" entry is an existing path in its on-disk spelling, or is also listed in that step\'s "creates": the files it makes new.' in system
    assert "builtin__fs_list, builtin__fs_glob, builtin__fs_grep and builtin__fs_read yourself" in system


def test_a_plan_without_a_checklist_gets_one_correction():
    r, bodies, _ = planned([plan(step("1.1"), checklist=False)])
    assert len(bodies) == 2
    assert bodies[1]["messages"][-1]["content"] == s.CHECKLIST_CORRECTION
    assert steps_of(r)  # the second answer is accepted either way


def test_a_truncated_reply_is_re_asked_for_the_whole_object():
    r, bodies, _ = planned(['{"steps": [{"id": "1.1", "lab', plan(step("1.1"))], truncated=(1,))
    assert bodies[1]["messages"][-1]["content"] == s.TRUNCATED_CORRECTION
    assert r.checklist and [x["id"] for x in steps_of(r)] == ["1.1"]


def test_a_missing_write_not_in_creates_triggers_the_write_scope_correction():
    r, bodies, _ = planned([plan(step("1.1", [f"{P}/README.MD", f"{P}/docs/new.md"])), plan(step("1.1", [f"{P}/README.md"]))])
    assert bodies[1]["messages"][-1]["content"] == (s.WRITES_CORRECTION + "\n"
                                                     f'- Step 1.1: "{P}/README.MD" does not exist; use its on-disk spelling, or list it in "creates" if the step makes it.\n'
                                                     f'- Step 1.1: "{P}/docs/new.md" does not exist; use its on-disk spelling, or list it in "creates" if the step makes it.')
    assert steps_of(r)[0]["writes"] == [f"{P}/README.md"]


def test_existing_paths_and_listed_creations_pass_without_a_correction():
    r, bodies, _ = planned([plan(step("1.1", [f"{P}/README.md", f"{P}/docs", f"{P}/docs/new.md", f"{P}/a/b.md"], creates=[f"{P}/docs/new.md", f"{P}/a/b.md"]))])
    assert len(bodies) == 1
    assert steps_of(r)[0]["writes"] == [f"{P}/README.md", f"{P}/docs", f"{P}/docs/new.md", f"{P}/a/b.md"]
    assert "creates" not in steps_of(r)[0]


# ---- R14 (5.8, H11): the planner never plans a commit; it records the message and the app offers it after the run. ----
def test_a_commit_message_in_the_plan_reaches_the_plan_event():
    reply = json.dumps({**json.loads(plan(step("1.1", [f"{P}/README.md"]))), "commit": {"message": "  docs: update the docs  "}})
    r, bodies, _ = planned([reply])
    assert next(e for e in r.events if e["type"] == "orchestrator_plan")["commit"] == {"message": "docs: update the docs"}
    assert ('If the task asks for a commit, do not plan a commit step: add "commit": {"message": a one-line commit message} '
            "to the JSON object, and the app offers that commit to the user when the run ends.") in bodies[0]["messages"][0]["content"]


def test_no_commit_key_or_an_unusable_one_adds_nothing():
    for extra in ({}, {"commit": "yes"}, {"commit": {"message": "  "}}):
        r, _, _ = planned([json.dumps({**json.loads(plan(step("1.1"))), **extra})])
        assert "commit" not in next(e for e in r.events if e["type"] == "orchestrator_plan")
