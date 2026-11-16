# Agent parity, part 2: project context and web_fetch (no shell)

**Status:** Ready for `/goal`, written 2026-11-17 from the code at version 3.4.14 (last progress row 485).
**Relationship to `specs/agent-shell-and-parity.md` (the "original spec"):** this spec carries out the parts of the original that never run model-written commands. The design, decisions (D1 to D13) and security tests there still stand; where this spec and the original disagree for the work below, this spec wins. The shell itself (`ShellService`, `ShellSession`, the shell tools, the Shell Tooling tab, Phases 3 to 5, the shell half of Phase 9) is **parked, not dropped** (section 5). Nothing in this spec renames, splits or rewords that work to get it through; it is simply not part of this goal.
**Read first:** `CLAUDE.md`, `progress.md` (rows 484 and 485 matter most), the original spec's sections 3.7 (project context), 3.8 (`web_fetch`), 3.3 (the guard rows), 5 (X19, X20, X21, X22), 6 and 8, `docs/exfiltration-guard.md`, `specs/designs/agent-shell-settings-mockups.html` (third tab only), and the Phase 0 golden fixtures and tests listed in row 484.
**Rules:** TDD (failing test first, every time). No new dependencies (`jsdom` and `pdf-parse` are installed). No keyword or regex heuristics for semantic decisions. Every path decision goes through `pathPolicy.ts`. Fail closed. Public repository: no personal machine details anywhere. Surgical diffs; append-only `progress.md`; bump the version each phase; commit without pushing; never use git worktrees.

---

## 1. What is already done (checked against the repo on 2026-11-17)

| Original spec item | State |
|---|---|
| Phase 0: audit, spikes, goldens | **Done**, committed (3.4.13, row 484). Goldens: `ChatServiceShellGolden.test.ts`, `MultiAgentShellGolden.test.ts`, `test_shell_goldens.py` and their fixtures. |
| Decisions D1 to D13, X5, X9, X23 recorded | **Done**, committed (3.4.14, row 485). |
| X23, file-tool half (`fs_write` and `fs_edit` refuse git config, hooks, `.claude/settings*.json`) | **Done**, committed (`src/shared/controlFiles.ts`, `pathPolicy.ts`). |
| Phase 1: `denyWrite` and `envReplace` in `SrtBackend`/`SandboxRunSpec`, `shellPolicy.ts` and tests | **Done but uncommitted** (sandbox suites 84/84, `shellPolicy` 11/11). Step 0 commits them. |
| Phase 1: `ShellSession`, `ShellService`, shell tools, real-sandbox tests | **Not done; parked.** `ShellSession.test.ts` exists untracked and fails (no module). |
| Phases 2, 6, 7, 8 (non-shell parts), 9 (non-shell rows) | **Not started.** No `ProjectContextService`, `WebFetchService` or `agentTools` settings exist. This spec covers them. |
| Phases 3, 4, 5 and the Shell Tooling tab | **Parked** (section 5). |

---

## 2. Step 0: commit the finished work, park the unfinished test

1. Move `src/main/services/shell/__tests__/ShellSession.test.ts` to `src/main/services/shell/__parked__/ShellSession.test.ts.parked` (a file vitest does not collect), so `npm test` is green and the test is not lost. Do not create `ShellSession.ts` in this goal.
2. Commit the `SrtBackend` changes, `types.ts`, `shellPolicy.ts`, their tests and the parked file as 3.4.15, with a progress row that says exactly what is done and what is parked and why (a safety filter interrupted the shell session module three times; the work was not retried).
3. Gates as in section 6 must pass before the commit.

---

## 3. Design

### 3.1 Settings (original Phase 2, non-shell part)

`AgentToolsSettings { projectContext: boolean (true), webFetch: boolean (true) }` on `AppSettings` (beside `fsAccess` in `SettingsStore.ts`), with a `sanitizeAgentToolsSettings` that fills defaults, in `src/shared/agentTools.ts`. IPC get and save and the preload surface follow the `fsGetSettings` / `fsSaveSettings` pattern. **No shell settings in this goal** (no master switch, network, toolchain or limits): a switch that controls nothing must not ship.

### 3.2 Project context (original 3.7, decisions D8, D13)

`ProjectContextService` (pure core, injected reads) in `src/main/services/fs/`:
- For each granted root (read or write), in grant order: `CLAUDE.md`, else `AGENTS.md`, directly in the root (not nested). Read through the existing file stack (`FsToolService.rawRequest` or the equivalent seam Phase 0 identified) so path policy, symlink resolution and grants apply; a symlink resolving outside the root is refused.
- Total cap 24,000 characters across roots; a cut file ends with `[truncated; read the rest with fs_read <path>]`. Cache by mtime and size.
- Output a delimited block per file naming its source path (as `displayPath`) and stating it is project guidance from a file, not a system rule.
- **It counts as file content received (D8):** the chat (single chat) or the run (multi-agent, `taintRun` at run start) is tainted so the exfiltration guard applies. Add `taintChat(chatId)` to `ExfilGuard` if it has no equivalent. Add tests for both.
- Single chat: appended where `fileAccessSystemPart` is appended in `ChatService.ts` (a minimal diff; D4 permits touching `ChatService.ts`). Skipped in MTPLX lite mode (payload weight); the code says why.
- Multi-agent: carried in `RunRequest.fs.projectContext: list[{ path, text, truncated }]` (additive; the pydantic default keeps old requests valid) and appended to the planner and worker system prompts by pure functions beside `planner_file_access` in `multi_agent_sidecar.py`, only when the list is non-empty.
- Off (setting false), no roots, or no such file: nothing is added anywhere (goldens, section 4).

### 3.3 `web_fetch` (original 3.8, decisions D7, D9)

`src/main/services/web/WebFetchService.ts`, one choke point:
- `http` and `https` only. Resolve the host, **refuse loopback, link-local, private, unique-local, multicast and cloud-metadata addresses** (IPv4, IPv6, IPv4-mapped forms), connect to the validated address (no second lookup, so rebinding fails), follow at most 5 redirects re-validating every hop, 10 s timeout, 5 MB body cap. No cookies, no credentials, no custom headers from the model.
- `text/html`: `jsdom` with scripts disabled; drop `script`, `style`, `nav`, `footer`; keep headings, lists, links and tables as plain text. `application/pdf`: `pdf-parse`. `text/*` and JSON: as is. Anything else: a plain refusal.
- Tool arguments `{ url: string, max_chars?: number }`; default 20,000, maximum 50,000 characters, with a continue note. The result goes through the existing EOS-token sanitiser (`sanitizeToolResult` for workers; the equivalent path in `handlers.ts` and `ChatService.ts` for single chat) and the per-provider tool-result limits (Ollama 12,000).
- Workers: `builtin__web_fetch` registered in `WorkerBuiltinTools.ts`. Single chat: the schema beside the web search schema in the tool assembly, in `validToolNames`, and in the dispatch and dedupe paths where `web_search` is handled. Not offered in MTPLX lite mode. Offered only when `webFetch` is on.
- Caps (constants beside the file caps): `MAX_FETCH_CALLS_PER_AGENT = 30`, `MAX_FETCH_CALLS_PER_RUN = 120`, answered `"Page fetch limit reached for this step. Write your findings now."`
- **Guard (D7):** `web_fetch` is a non-file tool, so once a chat or agent has received file content every call waits for a per-call approval showing the exact URL. It must not appear in `isGuardExempt`. Test it, including under project-context taint.
- Follow-up (assess) steps may use it (read-only).

### 3.4 UI (original Phase 8, non-shell part; decisions D12, D13)

- File System Access: a "Project instructions" section with the toggle and the helper text from the mockup's third tab (24,000 characters; counts as file content, so web search and other tools ask first).
- Web Search pane: a "Read web pages" toggle with the mockup's helper text.
- Tool blocks and agent lane: a label for `web_fetch` calls (host and path), reusing the existing tool-label helpers.
- **Copy sweep (D13):** every user-facing string in the renderer (settings panels, dialogs, tool labels, empty states) that says "DI" is reworded to "agents" or plain wording. Model-facing prompts and tool descriptions are not touched. Tests assert the exact new strings; a gate fails if a renderer user-facing string still matches `\bDI\b` (identifiers and comments excepted).
- No Shell Tooling tab.

---

## 4. Tests and the no-regression contract

| # | Property | Test |
|---|---|---|
| F1 | Off is identical | With `projectContext` and `webFetch` both false, the single-chat tool list and system prompt, the worker tool list, the `RunRequest` JSON and the planner and worker prompts are **byte-identical** to the Phase 0 goldens. The existing golden tests are changed to run with both settings false so they keep proving this. |
| F2 | Defaults are reviewed | With defaults on, new golden fixtures show exactly the added `web_fetch` schema, the project-context block and the request field, nothing else. The progress row lists the diff. |
| X19 | `web_fetch` SSRF | `127.0.0.1`, `[::1]`, `localhost`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.169.254`, IPv4-mapped IPv6, a name resolving to a private address, a rebinding fixture, a redirect to a private address, and the app's own local ports (LM Studio, Ollama, sidecar) are all refused |
| X20 | `web_fetch` content | Oversized, slow, non-text, malformed HTML and a page containing `<\|endoftext\|>`: capped, timed out, refused, parsed and sanitised respectively; no cookies or credentials sent |
| X21 | Project context | A symlinked `CLAUDE.md` pointing outside the root is refused; an oversized file is truncated with the pointer; a nested file is ignored; `CLAUDE.md` wins over `AGENTS.md`; the guard activates (single chat and run); the toggle off removes it entirely |
| F3 | Guard | After project context loads, `web_search`, `web_fetch` and MCP calls each ask with exact arguments; file tools and evidence tools do not |
| F4 | Caps and lifecycle | The fetch caps answer with the documented text; aborting a run cancels in-flight fetches |
| F5 | Copy sweep | The `\bDI\b` gate passes; model-facing prompts are unchanged (F1 proves it) |

Existing file tools, grants, ledger, guard, journal, HITL layers and the chart renderer keep their behaviour and tests. Budget: a typical page fetch (parse included) median under 1.5 s on a fast connection; project-context read under 20 ms when cached.

---

## 5. Parked (not in this goal)

`ShellSession`, `ShellService`, `shellTools`, `workerShellTools`, real-sandbox integration tests, original Phases 3, 4, 5, the Shell Tooling tab, the shell half of Phase 9 (X1 to X18, X23's shell half), the D10 round limits (they apply only when the shell is offered), and the approval-modes and judge discussion. They resume only after the interruption is understood or removed; the original spec remains the design record, and `src/main/services/shell/shellPolicy.ts` and the `SrtBackend` fields stay committed for that day.

## 6. Phases and gates

Every phase: failing tests first; implementation; then `npm test`, `pytest resources/python` from the sidecar venv, `npm run typecheck`, `npx tsc --noEmit -p tsconfig.web.json`; a `progress.md` row (what changed, tests added, gates and results, `Decision:` lines, anything not verified); a version bump; a commit without pushing.

- **Phase A:** Step 0 (section 2).
- **Phase B:** 3.1 settings, then F1's golden changes (tests run with both off).
- **Phase C:** 3.2 project context, with X21, F3 and the new golden (F2).
- **Phase D:** 3.3 `web_fetch`, with X19, X20, F3, F4 and the new golden (F2).
- **Phase E:** 3.4 UI and the copy sweep, with F5.
- **Phase F:** close-out: run every row in section 4 and report pass or fail with evidence; one real multi-agent run and one single-chat turn on this Mac that use `web_fetch` and a project file; budgets with measured numbers; anything not verified.

## 7. `/goal` prompt

> Implement `specs/agent-parity-part-2.md` end to end, Phases A to F, without stopping for confirmation. Read CLAUDE.md, progress.md (rows 484 and 485 especially), the sections of `specs/agent-shell-and-parity.md` that the spec names, `docs/exfiltration-guard.md` and the whole spec first. Do not create `ShellSession.ts` or any other shell module in this goal. If any safety filter or automated interruption stops a reply, stop immediately, record exactly what was being written, and do not re-attempt, reword or split that content; report it to the user instead. For every phase: failing tests first, then the implementation, then the gates in section 6; append a progress.md row, bump the version, commit without pushing. Honour F1: with `projectContext` and `webFetch` off, the Phase 0 goldens stay byte-identical. Never weaken an X19, X20, X21 or F-row test to make it pass. No new dependencies. No personal machine details in any file. Do not change the decisions recorded in the original spec; where the code contradicts this spec, record the contradiction in the progress row and stop rather than guess.
