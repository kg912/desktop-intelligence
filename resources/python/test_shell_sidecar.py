"""Agent shell, sidecar side (specs/agent-shell-and-parity.md 3.4; D5, D10): RunRequest.fs.shell, the planner's and
the workers' SHELL paragraphs (only when the shell is present), per-step shell access, the rounds rule, and follow-up
steps without the shell. The no-shell prompts stay byte-identical (test_shell_goldens.py)."""
import asyncio

import pytest
from pydantic import ValidationError

import fake_harness as h
import multi_agent_sidecar as s

ROOTS = [{"path": "/Users/you/projects/app", "access": "write"}]
NAMES = ("web_search", "fs_list", "fs_read", "fs_edit", "fs_write", "bash", "bash_request_network")
TOOLS = [{"name": f"builtin__{n}", "description": "", "parameters": {"type": "object"}} for n in NAMES]
SHELL = {"network": "none", "isolation": "vm", "approval": {"mode": "ask"}, "jobs": False, "pty": False, "networkEscalation": True, "maxToolRounds": 30}


def config(**over):
    return s.Config(maxAgents=3, budgetCapUsd=1, models={"orchestrator": "m/o", "worker": "m/w", "reflection": "m/r", "synthesizer": "m/s"},
                    reflectionPassThreshold=3, maxRetriesPerAgent=0, hitlTimeoutMs=60_000, **over)


def request(shell=SHELL, **over):
    fs = {"roots": ROOTS, **({"shell": shell} if shell is not None else {})}
    return s.RunRequest(runId="run", chatId="c", task="Fix the failing parser test", config=over.pop("config", config()), tools=TOOLS,
                        openRouterApiKey="k", currentDateTime="Current date and time: x.", fs=fs, **over)


def capture(plan, shell=SHELL):
    fake = h.Fake({"planner": h.planner(plan), "worker": lambda _a, _b: {"content": h.answer("The parser fix is in place and the project tests were run; all of them passed.", [])}, "judge": h.passing_judge,
                   "synthesis": lambda _a, _b: {"content": "Final."}})
    s._stream_openrouter = fake
    r = s.Run("run", request(shell))

    async def approve(*_a, **_k):
        return (True, "")

    r.wait_for_approval = approve
    asyncio.run(s.orchestrate(r))
    workers = {}
    for agent, body in fake.of("worker"):
        workers.setdefault(agent, body)
    return r, fake.of("planner")[0][1], workers


PLAN = {"steps": [{"id": "1.1", "label": "Fix the parser", "role": "Editor", "dependsOn": [], "writes": ["/Users/you/projects/app/src"]},
                  {"id": "2.1", "label": "Run the tests", "role": "Tester", "dependsOn": ["1.1"], "writes": []},
                  {"id": "2.2", "label": "Read the docs", "role": "Reader", "dependsOn": [], "writes": [], "shell": "none"}],
        "checklist": []}


def test_request_shell_context_defaults_and_dump():
    r = request({"network": "registries"})
    assert r.fs.shell.model_dump() == {"network": "registries", "isolation": "vm", "approval": {"mode": "ask"}, "jobs": False, "pty": False,
                                       "networkEscalation": True, "maxToolRounds": 30}
    assert "shell" not in request(None).model_dump()["fs"]
    assert request().model_dump()["fs"]["shell"]["maxToolRounds"] == 30
    for bad in ({"network": "all"}, {"isolation": "docker"}, {"approval": {"mode": "never"}}, {"maxToolRounds": 101}, {"maxToolRounds": 0}):
        with pytest.raises(ValidationError):
            request(bad)


def test_rounds_rule_d10():
    assert s.tool_round_limit(s.Run("a", request(None))) == 12
    assert s.tool_round_limit(s.Run("b", request())) == 30
    assert s.tool_round_limit(s.Run("c", request({**SHELL, "maxToolRounds": 100}))) == 100
    assert s.tool_round_limit(s.Run("d", request({**SHELL, "maxToolRounds": None}))) is None


def test_parse_plan_keeps_a_valid_step_shell_only():
    steps = s.parse_plan('{"steps":[{"id":"a","label":"x","shell":"none"},{"id":"b","label":"y","shell":"root"},{"id":"c","label":"z","shell":"READ"}]}', config())
    assert [st.get("shell") for st in steps] == ["none", None, "read"]
    assert [s.step_shell(st) for st in ({"writes": ["/a"]}, {"writes": []}, {}, {"shell": "none", "writes": ["/a"]}, {"shell": "read", "writes": ["/a"]})] == [
        "write", "read", "read", "none", "read"]


def test_planner_and_worker_prompts_with_the_shell():
    r, planner, workers = capture(PLAN)
    system = planner["messages"][0]["content"]
    assert s.planner_shell(r) in system
    assert s.planner_shell(r).startswith("\n\nSHELL\n")
    assert "Verification steps (tests, typecheck, build) must depend on the editing steps whose output they check" in system
    assert "Background jobs and terminals are not available in this run." in system
    editor = workers["1.1"]["messages"][0]["content"]
    assert s.worker_shell(r, {"id": "1.1", "writes": ["/Users/you/projects/app/src"]}) in editor
    assert "Your shell: builtin__bash, a Linux virtual machine" in editor
    assert "Changes you make there are applied back only inside: /Users/you/projects/app/src." in editor
    tester = workers["2.1"]["messages"][0]["content"]
    assert "Changes you make there are never applied back (this step is read-only); use them to run tests and builds." in tester
    reader = workers["2.2"]
    assert "SHELL" not in reader["messages"][0]["content"]
    assert [t["name"] for t in reader["tools"] if t["name"].startswith("builtin__bash")] == []
    assert "builtin__bash" in [t["name"] for t in workers["1.1"]["tools"]]


def test_seatbelt_profile_wording():
    r, planner, workers = capture(PLAN, {**SHELL, "isolation": "seatbelt", "network": "registries"})
    assert "must list those output folders in \"writes\"" in planner["messages"][0]["content"]
    editor = workers["1.1"]["messages"][0]["content"]
    assert "runs directly on the Mac in a restricted profile and writes the granted folders" in editor
    assert "The shell can reach the package registries (npm, PyPI, GitHub) only." in editor


def test_no_shell_no_paragraph_and_follow_ups_never_get_the_shell():
    r = s.Run("x", request(None))
    assert s.planner_shell(r) == "" and s.worker_shell(r, {"id": "1"}) == ""
    names = [t["name"] for t in s.follow_up_tools(s.Run("y", request()))]
    assert "builtin__bash" not in names and "builtin__bash_request_network" not in names
    assert "builtin__fs_edit" not in names and "builtin__fs_read" in names


def test_jobs_on_adds_the_background_line_for_workers_and_planner():
    r, planner, workers = capture(PLAN, {**SHELL, "jobs": True})
    assert "servers and watchers go in background jobs and are stopped before the step ends" in planner["messages"][0]["content"]
    assert "- Servers and watchers: bash with background: true; read them with bash_output and stop them with bash_kill before you finish." in workers["1.1"]["messages"][0]["content"]
    r2, _, workers2 = capture(PLAN)
    assert "bash_output" not in workers2["1.1"]["messages"][0]["content"]


def test_public_network_is_accepted_and_stated():
    # D19 (g): not offered on 0.8.3, but the sidecar must accept it when the app's flag allows it.
    r, planner, workers = capture(PLAN, {**SHELL, "network": "public"})
    assert "The shell can reach the public internet (not the user's Mac or local network)." in workers["1.1"]["messages"][0]["content"]


# ---- v3 Y4 (W4): a worker shell call whose changes were not saved is a tool error, never "Tool request denied" ----

BANNER = "[1 change was NOT saved to your folder: /Users/you/projects/app/.env (matches a blocked file name (.env)). Fix the cause or use fs_edit.]"


def _bash_run(answer):
    """One worker step that calls builtin__bash once; `answer(r)` plays Electron's reply. Returns (run, tool message)."""
    holder = {}

    def worker(agent_id, body):
        tool_msgs = [m for m in body["messages"] if m["role"] == "tool"]
        if not tool_msgs:
            return {"tool_calls": [{"id": "call_b", "type": "function", "function": {"name": "builtin__bash", "arguments": '{"command": "echo K=1 > .env", "description": "Write"}'}}]}
        holder["msg"] = tool_msgs[0]["content"]
        return {"content": h.answer("The env file could not be written into the project folder, as the result says.", [])}

    fake = h.Fake({"planner": h.planner({"steps": [{"id": "1.1", "label": "Write env", "role": "Editor", "dependsOn": [], "writes": ["/Users/you/projects/app"]}], "checklist": []}),
                   "worker": worker, "judge": h.passing_judge, "synthesis": lambda _a, _b: {"content": "Final."}})
    s._stream_openrouter = fake
    r = s.Run("run", request())

    async def approve(agent_id, role, model, tool, server, args):
        if agent_id == "orchestrator":
            return True, ""
        return answer(r, agent_id)

    r.wait_for_approval = approve
    asyncio.run(s.orchestrate(r))
    return r, holder.get("msg")


def test_y4_a_not_saved_shell_result_is_a_tool_error_with_the_banner_not_a_denial():
    def answer(r, agent_id):
        r.approval_meta[agent_id] = {"toolError": True}
        return True, BANNER + "\nexit 0 in /work/app\n"

    r, msg = _bash_run(answer)
    assert msg.split("\n")[0] == BANNER
    assert "Tool request denied" not in msg
    done = [e for e in r.events if e["type"] == "tool_done"][0]
    assert done["ok"] is False and done["resultPreview"].startswith(BANNER[:40])


def test_y4_a_real_denial_still_says_so():
    r, msg = _bash_run(lambda r, agent_id: (False, "denied by user"))
    assert msg == "Tool request denied: denied by user"
    assert [e for e in r.events if e["type"] == "tool_done"][0]["ok"] is False
