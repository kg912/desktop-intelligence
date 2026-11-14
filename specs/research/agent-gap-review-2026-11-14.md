## What I verified

I read the actual tool-assembly paths rather than the specs. Two places build the model-facing tool list:

- **Single chat** — `ChatService.ts:1632-1639`: `web_search`, `get_ticker_price`, `get_stock_chart`, `fsToolService.getToolSchemas()`, plus MCP.
- **Multi-agent workers** — `MultiAgentRunCoordinator.ts:300`: `workerBuiltinTools` (web_search + ticker only, `WorkerBuiltinTools.ts:19-23`), the `builtin__`-prefixed fs tools (`fsToolSchemas.ts:25-89`), plus sandbox-reviewed MCP. The sidecar then appends `read_evidence`/`grep_evidence`, which read the *evidence store*, not the filesystem.

That's the entire surface. Seven file tools, one search, one ticker. Everything below is measured against that.

---

## The structural finding

**You already have a working, hardened sandbox — and it is wired to exactly one thing: turning Python into a PNG.**

`PythonWorkerService.fallbackRender()` (`PythonWorkerService.ts:371-446`) calls `sandboxService.run()` with a fixed command, writes model code to a scratch file (never shell-interpolated), applies domain allowlists, a 512 MB RSS cap, and a process-tree kill. That is the hard part of a shell tool, and it's done.

But the return type is `{ success, imageBase64?, error? }`. The EPILOGUE at `:390-400` writes the PNG to `stdout.buffer` — so **any `print()` in the model's code is discarded**. There is no exit code, no stderr, no text result. The one execution primitive you own is a chart renderer that swallows everything except pixels.

So the gap isn't "you lack a sandbox." It's that the sandbox has no text-mode interface, and nothing else in the app can run a process.

---

## What's missing, ranked by what actually blocks the work

| Missing | Evidence | Why it blocks |
|---|---|---|
| **Shell / command execution** | No model-facing exec anywhere. Grep for `run_command\|run_shell\|execute_command` returns only highlight.js language imports and SrtBackend internals. | Claude Code's entire loop is bash. Without it the agent can read and edit but never *verify*. |
| **Python as a tool, not a fence** | `markdownUtils.ts:310-317`: `python` → `'code'`. `MarkdownRenderer.tsx:1233` only routes it to `MatplotlibBlock` if `isPlottingPython()` is true. | A plain ```` ```python ```` block that computes something is syntax-highlighted as text and never runs. Even when it runs, output is a PNG. No REPL. |
| **Test / build runner** | `package.json` has `typecheck`, `test`, `build`. Nothing invokes them. | This is the feedback loop that makes an agent useful: edit → run → read failure → fix. |
| **Project context loading** | `AGENTS.md` (19 KB) and `CLAUDE.md` (19.5 KB) sit at repo root. Nothing in `src/main` reads them — the only hit is a comment in `SrtBackend.ts:105`. | Claude Code loads these automatically. Your agent starts every task with no knowledge of the repo's conventions. |
| **Git awareness** | No git tool. `FsChangeJournal.ts` tracks only DI's own writes. | The agent can't see what changed outside its own edits, can't diff against HEAD, can't recover from a bad state. |
| **Web fetch** | Only `web_search` (Brave/Exa). Grep for `web_fetch\|fetch_url` → nothing. | Can't read a specific doc, issue, or trace URL. Search returns snippets; you can't follow them. |
| **Binary / image reading** | `fsOps.ts:253` throws on binary. No PDF, PNG, or screenshot path. | Can't look at a screenshot of the jank. Can't read the perf traces either — they're 26-35 MB and `READ_MAX_FILE` is 20 MB (`fsOps.ts:48`). |
| **Persistent shell state** | `fs_glob` rejects `..` and absolute patterns; no cwd concept anywhere. | Even with exec added, there's no session, no working directory, no env. Every call would be stateless. |
| **Long tool loops** | `maxToolRounds` default **12**, max 50 (`multi_agent_sidecar.py:106`). `MAX_FS_CALLS_PER_AGENT = 80` (`FsToolService.ts:38`). | 12 rounds is roughly "read three files and answer." Real work needs 50+. |
| **Streaming tool output** | Tool calls are request/response. | A 60-second test run is a 60-second blind spot. |

Two more worth naming: `MicrosandboxBackend.spawnPersistent()` throws `NOT_IMPLEMENTED` (`:31`), so the `untrusted-heavy` profile is non-functional and only Seatbelt-backed `lightweight` works — that caps how much you could safely run even after adding exec. And `FsGrantStore.ts:2` is in-memory only, so grants vanish on restart.

---

## The three that matter for the perf investigation specifically

1. **No exec** → the agent cannot build the app, cannot run `perf-scroll-capture.mjs`, cannot read a trace. It can only read source and theorise. That is precisely the failure mode you've hit five times.
2. **No binary read** → even with the traces copied locally, `fs_read` refuses them and `fs_grep` caps at 2 MB (`fsOps.ts:47`) against 26 MB files.
3. **No project context** → `PERF_AGENT.md` and `PERF_PROFILE_AGENT.md` exist at root and are never loaded, so each run re-derives methodology from scratch.

---

## One thing to be deliberate about

`specs/multi-agent-file-system-access.md:72` lists the exclusions explicitly:

> Delete, move, rename, chmod, shell commands (as in the single-chat spec).

So this isn't an oversight — shell was scoped out on purpose, and the safety work (ExfilGuard taint tracking, read ledger, pre-image hashes, HITL layers, RSS governor) was built around that decision. Adding exec isn't a small feature; it reopens the threat model that the rest of the codebase is currently clean against.

The cheapest path that respects that: **add a text-mode result to the existing sandbox call** — `{ stdout, stderr, exitCode }` alongside the PNG — and expose it as a `run_python` tool. You get a REPL, a test runner, and a build runner through a path that already has domain allowlists and a memory cap, without granting a general shell. That's a much smaller surface than bash, and it unblocks the verification loop that's been missing for six months.

The honest summary: your safety infrastructure is better than Claude Code's. Your capability is a fraction of it. The gap is wiring, not architecture.