"""Multi-agent file access Phase 4 (spec 3.5): declared write sets — validation, one correction round, fail-closed
demotion, serialising overlapping editors, pre-flight edits and follow-ups."""
import asyncio
import json

import fake_harness as h
import multi_agent_sidecar as s

P = "/Users/you/projects/foo"
ROOTS = [{"path": P, "access": "write"}, {"path": "/Users/you/notes", "access": "read"}]
FS_TOOLS = [{"name": f"builtin__{n}", "description": "", "parameters": {"type": "object"}} for n in
            ("fs_request_access", "fs_list", "fs_glob", "fs_grep", "fs_read", "fs_edit", "fs_write")]
CONFIG = dict(maxAgents=4, budgetCapUsd=1, models={"orchestrator": "m/o", "worker": "m/w", "reflection": "m/r", "synthesizer": "m/s"},
              reflectionPassThreshold=3, maxRetriesPerAgent=0, hitlTimeoutMs=60_000)


def st(id_, writes=None, deps=()):
    return {"id": id_, "label": f"Step {id_}", "role": "Editor", "dependsOn": list(deps), **({"writes": writes} if writes is not None else {})}


def roots():
    return [s.FsRoot(**r) for r in ROOTS]


def parsed(*steps):
    out = s.parse_plan(json.dumps(list(steps)), s.Config(**CONFIG))
    for x in out:  # as plan_node does before settling writes
        x.pop("chainReason", None)
    return out


def test_parse_plan_carries_writes_only_when_the_planner_wrote_them():
    a, b, c = parsed(st("1.1"), st("1.2", []), st("1.3", [f"{P}/src/a.ts"]))
    assert ("writes" in a, b["writes"], c["writes"]) == (False, [], [f"{P}/src/a.ts"])


def test_write_scope_problems_names_every_bad_entry():
    steps = parsed(st("1.1", ["src/a.ts", f"{P}/src/**", f"{P}/../x", "/etc/hosts", "/Users/you/notes/n.md", f"{P}/ok.ts"]),
                   st("1.2", [f"{P}/f{i}.ts" for i in range(9)]), st("1.3", [42]))
    assert s.write_scope_problems(steps, roots()) == [
        'Step 1.1: "src/a.ts" is not an absolute path.',
        f'Step 1.1: "{P}/src/**" is a pattern; name files or folders exactly.',
        f'Step 1.1: "{P}/../x" uses "..".',
        'Step 1.1: "/etc/hosts" is not inside a folder granted read and write.',
        'Step 1.1: "/Users/you/notes/n.md" is not inside a folder granted read and write.',
        "Step 1.2 lists 9 writes; at most 8.",
        "Step 1.3: 42 is not an absolute path.",
    ]


def test_demotion_keeps_only_valid_entries_and_records_the_dropped_ones():
    steps = parsed(st("1.1", ["src/a.ts", f"{P}/ok.ts/", "/etc/hosts"]), st("1.2", [f"{P}/f{i}.ts" for i in range(9)]), st("1.3"))
    s.demote_writes(steps, roots())
    assert (steps[0]["writes"], steps[0]["writesDropped"]) == ([f"{P}/ok.ts"], ["src/a.ts", "/etc/hosts"])
    assert (steps[1]["writes"], steps[1]["writesDropped"]) == ([f"{P}/f{i}.ts" for i in range(8)], [f"{P}/f8.ts"])
    assert (steps[2]["writes"], "writesDropped" in steps[2]) == ([], False)


def test_serialise_writers():
    def run(*steps):
        out = parsed(*steps)
        s.serialise_writers(out)
        return [(x["id"], x["dependsOn"], x["phase"], x.get("chainReason")) for x in out]

    # disjoint: nothing added
    assert run(st("1.1", [f"{P}/a.ts"]), st("1.2", [f"{P}/b.ts"])) == [("1.1", [], 1, None), ("1.2", [], 1, None)]
    # equal and ancestor/descendant: the later step waits for the earlier one; phases recomputed
    assert run(st("1.1", [f"{P}/a.ts"]), st("1.2", [f"{P}/a.ts"])) == [("1.1", [], 1, None), ("1.2", ["1.1"], 2, "edits files that 1.1 also edits")]
    assert run(st("1.1", [f"{P}/src/a.ts"]), st("1.2", [f"{P}/src"])) == [("1.1", [], 1, None), ("1.2", ["1.1"], 2, "edits files that 1.1 also edits")]
    # already ordered: no extra edge
    assert run(st("1.1", [P]), st("2.1", [f"{P}/a.ts"], ["1.1"])) == [("1.1", [], 1, None), ("2.1", ["1.1"], 2, None)]
    # three editors of one file: a chain, deterministic
    three = (st("1.1", [f"{P}/a.ts"]), st("1.2", [f"{P}/a.ts"]), st("1.3", [f"{P}/a.ts"]))
    assert run(*three) == [("1.1", [], 1, None), ("1.2", ["1.1"], 2, "edits files that 1.1 also edits"),
                           ("1.3", ["1.1", "1.2"], 3, "edits files that 1.1 and 1.2 also edit")]
    assert run(*three) == run(*three)
    # read-only steps never serialise
    assert run(st("1.1", []), st("1.2", [])) == [("1.1", [], 1, None), ("1.2", [], 1, None)]


def plan_run(planner_replies, fs=True, approve=None):
    replies = list(planner_replies)
    fake = h.Fake({"planner": lambda _a, _b: {"content": replies.pop(0) if len(replies) > 1 else replies[0]},
                   "worker": lambda a, b: {"content": h.answer(f"Step {a} is done; it reports what it found and changed nothing.", [])},
                   "judge": h.passing_judge, "synthesis": lambda _a, _b: {"content": "Final."}})
    s._stream_openrouter = fake
    r = s.Run("run", s.RunRequest(runId="run", chatId="c", task="Fix the parser", config=s.Config(**CONFIG), tools=FS_TOOLS if fs else h.TOOLS,
                                  openRouterApiKey="k", currentDateTime="Current date and time: x.", **({"fs": {"roots": ROOTS}} if fs else {})))

    async def default(agent_id, _role=None, _model=None, tool=None, _server=None, args=None):
        if agent_id == "planner" and tool == "fs_list":  # R12: the files these plans name exist
            return True, f"Folder: {args['path']}\ndir  src/\ndir  docs/\nfile 1 B  a.ts\nfile 1 B  b.ts\nfile 1 B  c.ts"
        return True, ""

    r.wait_for_approval = approve or default
    asyncio.run(s.orchestrate(r))
    return r, fake


def plan_events(r):
    return [e for e in r.events if e["type"] == "orchestrator_plan"]


def test_one_correction_round_then_fail_closed_demotion():
    bad = json.dumps({"steps": [st("1.1", ["src/a.ts", f"{P}/b.ts"]), st("1.2", [f"{P}/c.ts"])], "checklist": []})
    still_bad = json.dumps({"steps": [st("1.1", ["/etc/hosts", f"{P}/b.ts"]), st("1.2", [f"{P}/c.ts"])], "checklist": []})
    r, fake = plan_run([bad, still_bad])
    planner_calls = fake.of("planner")
    assert len(planner_calls) == 2
    correction = planner_calls[1][1]["messages"][-1]["content"]
    assert correction == ("Fix the steps' writes, then reply with ONLY the JSON object:\n"
                          '- Step 1.1: "src/a.ts" is not an absolute path.')
    steps = plan_events(r)[0]["steps"]
    assert [(x["id"], x["writes"], x.get("writesDropped")) for x in steps] == [("1.1", [f"{P}/b.ts"], ["/etc/hosts"]), ("1.2", [f"{P}/c.ts"], None)]


def test_overlapping_editors_are_serialised_after_the_pure_chain_check():
    # Two parallel editors of one file: not a pure chain when planned, so no chain correction; serialised afterwards.
    plan = json.dumps({"steps": [st("1.1", [f"{P}/a.ts"]), st("1.2", [f"{P}/a.ts"])], "checklist": []})
    r, fake = plan_run([plan])
    assert len(fake.of("planner")) == 1
    steps = plan_events(r)[0]["steps"]
    assert [(x["id"], x["dependsOn"], x["phase"], x.get("chainReason")) for x in steps] == [
        ("1.1", [], 1, None), ("1.2", ["1.1"], 2, "edits files that 1.1 also edits")]


def test_without_fs_writes_are_ignored_and_the_planner_is_not_told_about_them():
    plan = json.dumps({"steps": [st("1.1", [f"{P}/a.ts"]), st("1.2", [f"{P}/a.ts"])], "checklist": []})
    r, fake = plan_run([plan], fs=False)
    assert [("writes" in x, x["dependsOn"]) for x in plan_events(r)[0]["steps"]] == [(False, []), (False, [])]
    assert "writes" not in fake.of("planner")[0][1]["messages"][0]["content"]


def test_planner_text_for_writes_only_when_a_folder_is_writable():
    r, fake = plan_run([json.dumps({"steps": [st("1.1", [])], "checklist": []})])
    system = fake.of("planner")[0][1]["messages"][0]["content"]
    assert system.endswith(
        "FILE ACCESS\nGranted folders: /Users/you/projects/foo (read and write), /Users/you/notes (read-only)\n"
        "Workers can list, search and read files in these folders with builtin__fs_list, builtin__fs_glob, builtin__fs_grep and builtin__fs_read.\n"
        "You may call builtin__fs_list, builtin__fs_glob, builtin__fs_grep and builtin__fs_read yourself, at most 12 rounds, to look at the folders before you plan; no other tool.\n"
        "Workers cannot commit or push, and reach the network only when it is granted: never plan a commit step.\n"
        "Each step has \"writes\": the absolute files or folders that step may modify, or [] for a read-only step. Use the narrowest paths "
        "that cover the work, only inside folders granted read and write. Do not give two steps the same file; do not split one file's edits "
        "across steps. Editing steps that touch the same files must depend on each other. Prefer one editing step per area of the code, and "
        "sequential edits over parallel ones. Reading and analysis steps stay parallel."
        " Every \"writes\" entry is an existing path in its on-disk spelling, or is also listed in that step's \"creates\": the files it makes new."
        " If the task asks for a commit, do not plan a commit step: add \"commit\": {\"message\": a one-line commit message} to the JSON object, and the app offers that commit to the user when the run ends.\n\nCurrent date and time: x.")  # R12
    req = s.RunRequest(runId="r", chatId="c", task="t", config=s.Config(**CONFIG), openRouterApiKey="k", currentDateTime="d",
                       fs={"roots": [{"path": "/Users/you/notes", "access": "read"}]})
    assert s.planner_file_access(s.Run("r", req)).endswith(
        "never plan a commit step.\nNo folder is granted read and write, so every step is read-only: give each step \"writes\": [].")


def test_the_worker_is_told_its_write_set():
    plan = json.dumps({"steps": [st("1.1", [f"{P}/a.ts", f"{P}/docs"])], "checklist": []})
    _, fake = plan_run([plan])
    assert f"\nYour step may modify: {P}/a.ts, {P}/docs.\n" in fake.of("worker")[0][1]["messages"][0]["content"]


def test_edited_plan_keeps_writes_when_the_key_is_absent_and_honours_an_explicit_empty_list():
    plan = json.dumps({"steps": [st("1.1", [f"{P}/a.ts"]), st("1.2", [f"{P}/b.ts"]), st("1.3", ["/etc/x"])], "checklist": []})

    async def approve(agent_id, role, model, tool, server, args):
        if agent_id != "orchestrator":
            return True, ""
        edited = [{**x, "label": x["label"] + " (edited)"} for x in args["steps"]]
        del edited[0]["writes"]           # absent: keep 1.1's approved writes
        edited[1]["writes"] = []          # explicit []: 1.2 becomes read-only
        edited[2]["writes"] = [f"{P}/b.ts", "rel/x"]  # re-validated: invalid dropped, then serialised behind 1.2? 1.2 is read-only now
        return True, json.dumps({"steps": edited})

    r, _ = plan_run([plan], approve=approve)
    edited = plan_events(r)[1]
    assert edited["edited"] is True
    assert [(x["id"], x["writes"], x.get("writesDropped"), x["dependsOn"]) for x in edited["steps"]] == [
        ("1.1", [f"{P}/a.ts"], None, []), ("1.2", [], None, []), ("1.3", [f"{P}/b.ts"], ["rel/x"], [])]


def test_follow_ups_are_read_only_and_never_see_the_write_tools():
    r = s.Run("run", s.RunRequest(runId="run", chatId="c", task="t", config=s.Config(**CONFIG), tools=FS_TOOLS, openRouterApiKey="k",
                                  currentDateTime="d", fs={"roots": ROOTS}))
    r.checklist = [{"id": "r1", "text": "x", "scope": "global"}]
    r.ledger = {"r1": {"status": "missing", "claimIds": []}}
    text = s.assess_messages(r)[1]["content"]
    assert "builtin__fs_edit" not in text and "builtin__fs_write" not in text and "builtin__fs_read" in text
    reply = {"steps": [{"title": "Fix it", "task": "edit", "covers": ["r1"], "tools": ["builtin__fs_edit"]},
                       {"title": "Look again", "task": "read", "covers": ["r1"], "tools": ["builtin__fs_read"]}]}
    steps, unclosable, coverage = s.plan_follow_up(r, reply, [])
    assert [(x["label"], x["writes"]) for x in steps] == [("Look again", [])]
    assert (coverage, unclosable) == ("partly", [{"checklistId": "r1", "reason": "no available tool can close this gap (needs builtin__fs_edit)"}])
