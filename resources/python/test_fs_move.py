"""H10 (specs/agent-harness-reliability.md 5.7): fs_move and fs_delete are worker write tools: offered to workers,
counted as writes (repeat memory, no-progress), and their paths are the step's changed files."""
import json

import multi_agent_sidecar as s


def test_move_and_delete_are_worker_write_tools():
    assert s.FS_WORKER_TOOLS[-2:] == ("fs_move", "fs_delete")
    assert {"builtin__fs_move", "builtin__fs_delete"} <= s.FS_WRITE_TOOLS
    assert {"builtin__fs_move", "builtin__fs_delete"} <= s.FOLLOW_UP_EXCLUDED


def test_changed_paths_names_both_ends_of_a_move_and_a_deleted_file():
    cfg = s.Config(maxAgents=1, budgetCapUsd=1, models={}, reflectionPassThreshold=3, maxRetriesPerAgent=0, hitlTimeoutMs=1_000)
    run = s.Run("rm", s.RunRequest(runId="rm", chatId="c", task="t", config=cfg, openRouterApiKey="k", currentDateTime="x"))
    run.evidence = {"1.1": {
        "c1": {"name": "builtin__fs_move", "args": json.dumps({"from": "/Users/you/project/img/logo-sml.png", "to": "/Users/you/project/img/logo-small.png"}), "ok": True},
        "c2": {"name": "builtin__fs_delete", "args": json.dumps({"path": "/Users/you/project/old.md"}), "ok": True},
        "c3": {"name": "builtin__fs_delete", "args": json.dumps({"path": "/Users/you/project/kept.md"}), "ok": False},
    }}
    assert s.changed_paths(run, "1.1") == ["/Users/you/project/img/logo-sml.png", "/Users/you/project/img/logo-small.png", "/Users/you/project/old.md"]


def test_worker_map_in_an_ask_first_folder_says_changes_are_saved_after_approval():
    """H8: in the VM copy, a step's write set inside an "edits ask first" folder is applied after the apply dialog."""
    sh = s.ShellRunContext(workspace=s.ShellWorkspace(roots=[s.ShellWorkspaceRoot(path="/Users/you/project", guestPath="/work/project", files="read, edits ask you first")]))
    step = {"id": "1.1", "writes": ["/Users/you/project/README.md"], "shell": "write"}
    assert s.worker_map(sh, step) == ["/work/project: files read, edits ask you first | shell limited to: /work/project/README.md; changes are saved after you approve them"]
    assert s.worker_map(sh, {**step, "writes": []}) == ["/work/project: files read, edits ask you first | shell sandbox copy only, nothing is written back"]
