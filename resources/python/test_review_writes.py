"""specs/agent-harness-reliability.md 5.10 (R13, F5): for a step with `writes` the reviewer is shown which files the
step changed (from its write results; a folder entry lists the changed files under it). A step that changed nothing
and does not name each unchanged `writes` entry fails without a model call."""
import asyncio
import json

import fake_harness as h
import multi_agent_sidecar as s

P = "/Users/you/project"
CONFIG = dict(maxAgents=4, budgetCapUsd=1, models={"orchestrator": "m/o", "worker": "m/w", "reflection": "m/r", "synthesizer": "m/s"},
              reflectionPassThreshold=3, maxRetriesPerAgent=0, hitlTimeoutMs=60_000)
LONG = "The step looked at the documentation and reports what it did in some detail here."


def review(writes, store, output=LONG):
    fake = h.Fake({"judge": h.passing_judge})
    s._stream_openrouter = fake
    r = s.Run("run", s.RunRequest(runId="run", chatId="c", task="Update the docs", config=s.Config(**CONFIG),
                                  openRouterApiKey="k", currentDateTime="d", fs={"roots": [{"path": P, "access": "write"}]}))
    step = {"id": "1.1", "label": "Update root docs", "role": "Editor", "dependsOn": [], **({"writes": writes} if writes is not None else {})}
    out = asyncio.run(s.reflect(r, step, output, {}, store))
    return out, [b for _a, b in fake.of("judge")]


def w(name, args, ok=True, wrote=False):
    return {"name": f"builtin__{name}", "args": json.dumps(args), "ok": ok, "attempt": 0, "result": "done", **({"wrote": True} if wrote else {})}


def test_changed_nothing_and_unnamed_fails_without_a_model_call():
    (score, passed, reason, issues, judge), bodies = review([f"{P}/INSTALLATION.md", f"{P}/FEATURES.md"], {}, LONG + " It covers INSTALLATION.md.")
    assert (score, passed, judge, bodies) == (1, False, "deterministic precheck", [])
    assert reason == f"Precheck: the step changed no file and did not say why for: {P}/FEATURES.md"


def test_changed_nothing_but_each_entry_named_goes_to_the_reviewer_with_the_list():
    out = LONG + " INSTALLATION.md and FEATURES.md were already correct, so neither was changed."
    (_s, passed, *_), bodies = review([f"{P}/INSTALLATION.md", f"{P}/FEATURES.md"], {"c1": w("fs_read", {"path": f"{P}/FEATURES.md"})}, out)
    assert passed and len(bodies) == 1
    assert (f"Files this step may change and what its write results show:\n- {P}/INSTALLATION.md: not changed\n- {P}/FEATURES.md: not changed"
            in bodies[0]["messages"][1]["content"])


def test_a_changed_file_and_a_folder_with_files_changed_under_it():
    store = {"c1": w("fs_edit", {"path": f"{P}/README.md"}), "c2": w("fs_write", {"path": f"{P}/docs/a.md"}),
             "c3": w("fs_move", {"from": f"{P}/docs/b.md", "to": f"{P}/docs/c.md"}), "c4": w("fs_edit", {"path": f"{P}/FEATURES.md"}, ok=False)}
    (_s, passed, *_), bodies = review([f"{P}/README.md", f"{P}/docs", f"{P}/FEATURES.md"], store)
    assert passed
    assert (f"- {P}/README.md: changed\n- {P}/docs: changed under it: {P}/docs/a.md, {P}/docs/b.md, {P}/docs/c.md\n- {P}/FEATURES.md: not changed"
            in bodies[0]["messages"][1]["content"])


def test_a_shell_command_that_saved_changes_counts_as_a_change():
    (_s, passed, *_), bodies = review([f"{P}/docs"], {"c1": w("bash", {"command": "mv a b"}, wrote=True)})
    assert passed and len(bodies) == 1
    assert "A shell command in this step saved changes to the folder; those paths are not listed." in bodies[0]["messages"][1]["content"]


def test_a_read_only_step_is_unchanged():
    for writes in (None, []):
        (_s, passed, *_), bodies = review(writes, {})
        assert passed and "Files this step may change" not in bodies[0]["messages"][1]["content"]
