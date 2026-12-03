"""specs/agent-harness-reliability.md section 7, the run rows (A1, A2, A4, A5, A10) replayed on the fixture repository
(fixture_repo.py) through the real orchestrate(): planner, workers, reviewer and synthesis. The scripted models react to
what is in each request (a file not yet in the conversation is read; an edit not yet reported is made), so lost or
stubbed history changes what they do. "Electron" is a fake host that runs the file tools on the real temporary folder."""
import asyncio
import json
import re
from pathlib import Path

import pytest

import fake_harness as h
import fixture_repo
import multi_agent_sidecar as s

COMMIT = "docs: update public documentation"
TOOLS = [{"name": f"builtin__{n}", "description": "", "parameters": {"type": "object"}} for n in
         ("fs_list", "fs_glob", "fs_grep", "fs_read", "fs_edit", "fs_write", "fs_move", "fs_delete")]


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    monkeypatch.setattr(s, "RETRY_BASE_S", 0.0)


class Host:
    """The file tools as Electron runs them, on the real fixture folder. Records every write."""

    def __init__(self, root: Path):
        self.root, self.writes, self.reads = root, [], []

    async def __call__(self, agent_id, _role, _model, tool, _server, args):
        if agent_id == "orchestrator":
            return True, ""
        path = Path(str(args.get("path") or args.get("from") or ""))
        if tool == "fs_read":
            self.reads.append((agent_id, path.read_text()))
            return True, self.reads[-1][1]
        if tool == "fs_list":
            rows = [f"dir  {p.name}/" if p.is_dir() else f"file {p.stat().st_size} B  {p.name}" for p in sorted(path.iterdir())] if path.is_dir() else []
            return True, f"Folder: {path}\n" + "\n".join(rows)
        if tool == "fs_edit":
            text = path.read_text()
            assert args["old_string"] in text, f"edit applied twice to {path}"
            path.write_text(text.replace(args["old_string"], args["new_string"], 1))
            self.writes.append(("edit", str(path)))
            return True, f"Edited {path}"
        if tool == "fs_move":
            path.rename(args["to"])
            self.writes.append(("move", str(path)))
            return True, f"Moved {path} to {args['to']}"
        return True, f"{tool} done"


def call(name, args, n):
    return {"tool_calls": [{"id": f"c{n}", "type": "function", "function": {"name": f"builtin__{name}", "arguments": json.dumps(args)}}]}


def tool_text(body):
    return "\n".join(str(m["content"]) for m in body["messages"] if m["role"] == "tool")


def planner(root: Path, extra_steps=()):
    """Reads the README, then plans one editing step per document it links (and the README with the image)."""
    def reply(_agent, body):
        seen = tool_text(body)
        if "# Project" not in seen:
            return call("fs_read", {"path": str(root / "README.md")}, 0)
        links = list(dict.fromkeys(re.findall(r"\]\(([A-Z]+\.md)\)", seen)))
        steps = [{"id": "1.1", "label": "Update the README and fix the misspelled image", "role": "Editor", "dependsOn": [],
                  "writes": [str(root / "README.md"), str(root / "app_images")], "covers": ["r0"]}]
        steps += [{"id": f"1.{i + 2}", "label": f"Update {doc}", "role": "Editor", "dependsOn": [], "writes": [str(root / doc)], "covers": [f"r{i + 1}"]}
                  for i, doc in enumerate(links)]
        checklist = [{"id": f"r{i}", "text": f"{doc} says Version 2.0", "scope": "global"} for i, doc in enumerate(["README.md", *links])]
        return {"content": json.dumps({"steps": steps + list(extra_steps), "checklist": checklist, "commit": {"message": COMMIT}})}
    return reply


def editor(root: Path, fail=lambda agent, phase: False):
    """Reads what it needs (1.1 also reads two linked docs), edits its file, 1.1 renames the image, then answers.
    fail(agent, phase) → True raises an upstream idle timeout for that request."""
    def reply(agent, body):
        seen = tool_text(body)
        system = body["messages"][0]["content"]
        found = re.search(r"Your step may modify: (/.*?)\.\n", system)
        if not found:  # a read-only step
            return {"content": h.answer(f"Step {agent} checked the documents for consistency and found them consistent.", [])}
        target = Path(found.group(1).split(", ")[0])
        reads = [root / "README.md", root / "FEATURES.md", root / "INSTALLATION.md"] if agent == "1.1" else [target]
        for n, p in enumerate(reads):
            if p.read_text().split("\n")[0] not in seen and "Edited" not in seen:
                if fail(agent, "read"):
                    raise s.TransientModelError("OpenRouter error: upstream idle timeout")
                return call("fs_read", {"path": str(p)}, n)
        if fail(agent, "edit"):
            raise s.TransientModelError("OpenRouter error: upstream idle timeout")
        if f"Edited {target}" not in seen:
            return call("fs_edit", {"path": str(target), "old_string": "Version 1.0", "new_string": "Version 2.0"}, 10)
        if agent == "1.1" and "Moved" not in seen:
            return call("fs_move", {"from": str(root / "app_images/sanbox.png"), "to": str(root / "app_images/sandbox.png")}, 11)
        return {"content": h.answer(f"Updated {target.name} from Version 1.0 to Version 2.0" + (" and renamed sanbox.png to sandbox.png." if agent == "1.1" else "."), [])}
    return reply


def run(root, routes, max_agents=4, pricing=None):
    fake = h.Fake({"judge": h.passing_judge, "synthesis": lambda _a, body: {"content": "Final summary."},
                   "assess": lambda _a, _b: {"content": '{"decision": "done", "reason": "every document is covered"}'}, **routes})
    s._stream_openrouter = fake
    config = dict(maxAgents=max_agents, budgetCapUsd=1, models={"orchestrator": "m/o", "worker": "m/w", "reflection": "m/r", "synthesizer": "m/s"},
                  reflectionPassThreshold=3, maxRetriesPerAgent=0, hitlTimeoutMs=60_000)
    r = s.Run("run", s.RunRequest(runId="run", chatId="c", task="Update the public docs to Version 2.0, fix the misspelled sandbox image, and commit.",
                                  config=s.Config(**config), tools=TOOLS, openRouterApiKey="k", currentDateTime="Current date and time: x.",
                                  fs={"roots": [{"path": str(root), "access": "write"}]}, **({"pricing": pricing} if pricing else {})))
    host = Host(root)
    r.wait_for_approval = host
    asyncio.run(s.orchestrate(r))
    return r, fake, host


def events(r, kind):
    return [e for e in r.events if e["type"] == kind]


def test_a1_a4_a10_the_doc_task(tmp_path):
    root = fixture_repo.build(tmp_path / "project")["root"]
    tries = {"n": 0}

    def fail(agent, phase):  # A4: one mid-stream idle timeout on step 1.2, right before its edit
        if agent == "1.2" and phase == "edit" and tries["n"] == 0:
            tries["n"] += 1
            return True
        return False

    r, fake, host = run(root, {"planner": planner(root), "worker": editor(root, fail)})
    # A10: the planner read the README, planned a step per linked doc, and recorded the commit; nothing planned a commit step.
    plan = events(r, "orchestrator_plan")[0]
    assert [st["id"] for st in plan["steps"]] == ["1.1", "1.2", "1.3", "1.4"] and plan["commit"] == {"message": COMMIT}
    assert events(r, "task_complete") and not events(r, "agent_failed")
    for doc in ("README.md", *fixture_repo.LINKED):
        assert "Version 2.0" in (root / doc).read_text() and "Version 1.0" not in (root / doc).read_text().split("\n\n")[1]
    assert (root / "app_images/sandbox.png").exists() and not (root / "app_images/sanbox.png").exists()
    # A4: the timeout was retried and the run completed; no write was applied twice.
    assert [e["agentId"] for e in events(r, "model_retry")] == ["1.2"]
    assert sorted(host.writes) == sorted({w for w in host.writes})
    # A1: after reading the README and two other large files, step 1.1's next request has all three in full.
    after_reads = next(b for a, b in fake.of("worker") if a == "1.1" and "# Installation" in tool_text(b))
    plain = lambda text: re.sub(r"\s+", " ", re.sub(r"\[callId: [^\]]+\]|\[S\d+\.\d+\] ", "", text))  # the view's markers
    shown = plain(tool_text(after_reads))
    read_by_1_1 = [text for agent, text in host.reads if agent == "1.1"]
    assert len(read_by_1_1) == 3 and all(plain(text).strip() in shown for text in read_by_1_1)
    assert "shown as a stub" not in shown
    assert not any(c["function"]["name"] == "read_evidence" for _a, b in fake.of("worker") for m in b["messages"] for c in m.get("tool_calls") or [])


def test_a5_one_step_fails_every_try(tmp_path):
    root = fixture_repo.build(tmp_path / "project")["root"]
    check = {"id": "2.1", "label": "Check the documents agree", "role": "Reviewer", "dependsOn": ["1.2", "1.3"], "writes": []}
    r, fake, host = run(root, {"planner": planner(root, [check]), "worker": editor(root, lambda agent, _phase: agent == "1.3")}, max_agents=5)
    failed = {e["agentId"]: e["reason"] for e in events(r, "agent_failed")}
    assert set(failed) == {"1.3"} and "upstream idle timeout" in failed["1.3"]
    assert any(e["agentId"] == "2.1" for e in events(r, "agent_complete"))  # its other dependency succeeded
    final = events(r, "task_complete")[0]["finalOutput"]  # the synthesis always ends with the unchanged files (H4)
    assert final.endswith(f"Not changed: {root / 'INSTALLATION.md'}")
    assert "Version 1.0" in (root / "INSTALLATION.md").read_text() and ("edit", str(root / "INSTALLATION.md")) not in host.writes


def test_a2_a_small_window_stubs_the_oldest_keeps_the_last_three_and_fits(tmp_path):
    root = fixture_repo.build(tmp_path / "project")["root"]
    files = [root / "README.md", *(root / d for d in fixture_repo.LINKED), root / "docs/internal.md"]

    def surveyor(_agent, body):  # reads each file whose first line is not in the conversation yet
        seen = tool_text(body)
        for n, p in enumerate(files):
            if p.read_text().split("\n")[0] not in seen:
                return call("fs_read", {"path": str(p)}, n)
        return {"content": h.answer("Surveyed the README, the three linked documents and the internal notes; all say Version 1.0.", [])}

    survey = lambda _a, b: {"content": json.dumps({"steps": [{"id": "1.1", "label": "Survey the docs", "role": "Reader", "dependsOn": [], "writes": []}],
                                                   "checklist": []})} if "# Project" in tool_text(b) else call("fs_read", {"path": str(files[0])}, 0)
    window = 12_000
    r, fake, _ = run(root, {"planner": survey, "worker": surveyor}, pricing={"m/w": s.Pricing(prompt=0, completion=0, contextLength=window)})
    last = fake.of("worker")[-1][1]["messages"]
    results = [str(m["content"]) for m in last if m["role"] == "tool"]
    assert len(results) == 5 and "shown as a stub" in results[0]
    assert all("shown as a stub" not in t for t in results[-3:])
    assert s.estimate_tokens(json.dumps(last)) <= window * 0.6
    assert events(r, "context_compacted")
