# Agent shell and Claude Code parity (single chat and multi-agent)

**Status update 2026-11-19:** D7 and D8 are **reversed by the user** (2026-11-19): the exfiltration guard is removed from the app, single chat and multi-agent alike (progress row 510). `web_search`, `web_fetch` and every other outbound tool run with no guard check; project context is still loaded but no longer counts as file content for any guard. `docs/exfiltration-guard.md`, `ExfilGuard`, taint tracking and the guard's settings no longer exist, so references to them below are historical.
**Parked shell work and the guard (2026-11-19):** the parked shell phases' guard dependencies no longer apply: the guard row of 3.3 (network policy `none` exempt from the per-call gate), the `isGuardExempt` / `execIsOffline` predicate in 3.3, the `exfilGate` call in 3.5, X13, the "guard activates" clause of X21, and the D8 line of 5.1. When the shell resumes, `bash` goes through the existing HITL layers only (D3); its network policy stays a sandbox setting, not a guard input.
**Status update 2026-11-17:** Phase 0 and the git control-file decisions are done (rows 484, 485). Phase 1 is partly done (`denyWrite`, `envReplace`, `shellPolicy`); the shell session module is parked. The remaining non-shell work is `specs/agent-parity-part-2.md`; the shell phases stay parked.
**Status:** Decisions confirmed 2026-11-14, ready for `/goal`; written 2026-11-14 from the code at version 3.4.12 (last progress row 483).
**Read first:** `CLAUDE.md`, `progress.md` (every row), `specs/multi-agent-file-system-access.md` (this spec extends it; sections 0, 3.3, 3.4, 3.5, 3.7, 3.9 and 5 matter most), `specs/builtin-file-system-access.md`, `docs/exfiltration-guard.md`, `specs/SANDBOX_ARCHITECTURE_SPEC.html` (sections 04, 07, 08), `specs/MULTI_AGENT_SPEC.html` (sections 03, 06, 07, 10).
**Rules:** TDD (failing test first, every time). No new dependencies (the stack is frozen; `jsdom` and `pdf-parse` are already installed). No keyword or regex heuristics for semantic decisions. Every path decision goes through `pathPolicy.ts`; every grant through `FsGrantStore`. Fail closed. **With the shell setting off, nothing changes** (section 6). The repository is public: no personal machine details (home folder names, usernames, hostnames) in specs, tests, fixtures, docs or screenshots; use `/Users/you/...` or `~/projects/...`.

## Why this exists

The agent can read, search and edit files but cannot run anything, so it can never verify its own work (edit, run, read the failure, fix). An external review (kept at `specs/research/agent-gap-review-2026-11-14.md`) listed ten gaps. Every claim in it was checked against the code on 2026-11-14; section 0 records what held and what did not. The one structural fact: the app already owns a hardened sandbox (`SandboxService` over `SrtBackend`), but its only consumer that returns anything is a chart renderer. The work is wiring plus a new threat model, not a new sandbox.

---

## Decisions (confirmed 2026-11-14)

| # | Decision | Why |
|---|---|---|
| D1 | **One general shell tool, `bash`, with a persistent session per scope** (a chat; or one agent of a run). Not `run_python`, not an allowlisted command runner. Python, `node`, `npm`, `vitest`, `tsc`, `git`, `jq` and the user's perf scripts all work through it. | Full bash with persistent state was chosen. A narrower tool would not run tests or builds. |
| D2 | **Sandboxed by the existing srt backend (macOS Seatbelt) and nothing weaker.** Write scope is kernel-enforced and fixed per shell; read scope is deny-by-default under `/Users` and `/Volumes` with granted folders and toolchain paths re-allowed; network is off by default; the environment is replaced, not inherited. The limits are accepted as written in 5.1 (not a VM; Microsandbox or Docker deferred). | Defence in depth already exists; the shell must not be the first tool that bypasses it. |
| D3 | **Off by default, opt-in in Settings, and every command asks for approval by default.** Each `bash` call goes through the existing HITL layers and the dialog shows the full command, working folder, network policy and (in runs) the agent. | The earlier specs excluded shell on purpose (`multi-agent-file-system-access.md` section 1). This reverses it deliberately and visibly. |
| D4 | **Both surfaces in one pass, one shared service.** `ShellService` (main process) is called by `ChatService` for single chat and by the coordinator bridge for workers. `ChatService.ts` is modified, minimally (the previous spec forbade it; this one cannot). | Chosen: both at once. |
| D5 | **Worker shell scope = the step's declared write set** (plus a per-agent scratch folder). Read-only steps get a read-only shell. A step that must write build output declares those folders in `writes`. | Reuses D3 of the file-access spec: least agency, and the scheduler already serialises overlapping editors. |
| D6 | **The shell honours the existing file-access consent.** A root granted read-only is read-only in the shell. A root whose grant has `askBeforeEdit` is **read-only inside the shell** (edits there stay with `fs_edit` and its diff dialog). | The shell must not weaken a decision the user already made. |
| D7 | **Reversed by the user 2026-11-19: the exfiltration guard is removed; nothing below applies.** ~~Exfiltration guard stays on.~~ A shell with network policy `none` can send nothing out and is exempt from the per-call gate (a structural test, not a content heuristic). With any network allowed, `bash` is gated like every non-file tool once the chat or agent has received file content. `web_fetch` is always gated. | The lethal trifecta: private data, untrusted content, a way out. |
| D8 | **Reversed by the user 2026-11-19 in its guard part: project context no longer counts as file content (there is no guard). Loading, the cap and the off switch stand.** Project context loading (`CLAUDE.md`, else `AGENTS.md`) from granted folders is on by default and counts as file content received** (the guard activates). Capped at 24,000 characters with a pointer to read the rest. A setting turns it off. | A cloned repo's instruction file is an injection vector; fail closed. |
| D9 | **`web_fetch`** (main process, SSRF-hardened, `jsdom` for HTML, `pdf-parse` for PDF) on both surfaces, on by default, no API key. | Search returns snippets; the agent must be able to follow a link. |
| D10 | **Tool rounds:** when the shell is offered, the default `maxToolRounds` is 30 (was 12) and the allowed maximum is 100 (was 50). Without the shell the defaults stay 12 and 50. The cost estimate and the pre-flight screen reflect it. | Edit-run-fix needs more than 12 rounds. |
| D11 | **Deferred, not in `/goal`:** background processes and dev servers, a pseudo-terminal, image and PDF reading in `fs_read` (vision), persisting grants across restarts, a Docker or Microsandbox backend (the seam is built: section 3.2). | Each needs its own threat model or mockup. |
| D12 | **Settings: its own "Shell Tooling" tab** (Option A of `specs/designs/agent-shell-settings-mockups.html`), placed after File System Access. Project instructions toggle lives in File System Access; the `web_fetch` toggle lives in Web Search. The permission dialog and the terminal-style tool block reuse existing components, with no mockup unless one is requested. | Running code is a different risk from reading and editing files and deserves its own visible switch. |
| D13 | **No "DI" in user-facing text.** New text uses "agents" (e.g. "Let agents run shell commands in a sandbox"). A copy sweep (Phase 8) applies the same wording to the existing renderer UI strings; model-facing prompts are not touched (they are covered by the byte-identical goldens). | The abbreviation reads oddly in settings. |

---

## 0. What the review claimed, and what the code says

### 0.1 Verified (2026-11-14)

- Two tool-assembly paths: single chat (`ChatService.ts` near line 1634: web search, ticker, stock chart, `fsToolService.getToolSchemas()`, MCP) and workers (`MultiAgentRunCoordinator.ts` near line 305: `builtin.getToolSchemas()`, `fs.schemas()`, `mcp.getToolSchemasForMultiAgent()`). Worker built-ins are web search and the ticker only (`WorkerBuiltinTools.ts`).
- The sandbox's only text-less consumer: `PythonWorkerService.fallbackRender()` returns `{ success, imageBase64?, error? }`; stdout is the PNG, so any `print()` is discarded.
- No model-facing exec, no `web_fetch`, no project-context loading (`CLAUDE.md` is mentioned only in a comment in `SrtBackend.ts`), no git tool.
- Limits: `READ_MAX_FILE` 20 MB and `GREP_MAX_FILE` 2 MB (`fsOps.ts`), `fs_read` refuses binary files; `MAX_FS_CALLS_PER_AGENT = 80`, `MAX_FS_CALLS_PER_RUN = 400`; sidecar `maxToolRounds` default 12, max 50.
- `MicrosandboxBackend` throws `NOT_IMPLEMENTED` from `run`, `spawnPersistent` and `wrapStdioCommand`, so only the Seatbelt-backed `lightweight` profile works.
- Shell is an explicit non-goal of the file-access spec (section 1), and its section 2 says the app "runs no build or tests". D3 reverses that.

### 0.2 Not as stated, or overstated

- **"No binary read blocks the perf traces."** The traces are text JSON; they exceed `READ_MAX_FILE`, but a shell (`jq`, Python, `head -c`) reads them, so this is solved by D1 and is not a reason to build binary reading. Image and PDF reading is a separate, optional feature (D11).
- **"Python as a tool, not a fence."** Superseded: `python3 - <<'EOF'` works in the shell, in scratch space with no network.
- **"Persistent shell state: `fs_glob` rejects `..`."** Unrelated; `fs_glob`'s refusal is a deliberate path-policy rule and stays.
- **"Your safety infrastructure is better than Claude Code's."** An opinion. The accurate version: the file stack is stricter than Claude Code's permission model; the shell will be gated by the same layers but cannot be stricter than the sandbox under it (section 5.1).
- **Not checked:** `FsGrantStore` being in-memory (it is a stated non-goal to persist grants), and the file sizes of `AGENTS.md` / `CLAUDE.md`.

### 0.3 Facts the design depends on (Phase 0 re-verifies each with a spike)

1. `SrtBackend.spawnPersistent` runs `spawn(command, { shell: true, env: { ...process.env, ...spec.env } })`: **the environment is inherited, not replaced**. A shell tool must not inherit the Electron process's environment, so the backend needs an opt-in `envReplace` option (additive; old callers unchanged).
2. `SandboxRunSpec.command` is documented "fixed, app-controlled shell command - NEVER interpolate LLM output". The shell keeps the letter of that rule: the command is the constant `/bin/bash --noprofile --norc`, and model text only ever travels on stdin. The spirit changes: stdin to bash *is* a shell, so the sandbox, not the quoting, is the boundary. Say this in the code comment.
3. `BASELINE_DENY_READ` already denies `~/.ssh`, `~/.aws`, `~/.npmrc`, `~/.gitconfig`, the Keychains and the app's settings file; Seatbelt read access is otherwise allow-by-default, which is why the shell adds the broader deny in 3.2.
4. The fs worker's spec already uses `denyRead [home]` plus `allowRead [granted folders, app code]` (`SandboxRunSpec.allowRead`); the shell follows that precedent.
5. Persistent callers own their timeouts: `wallClockWatch`, `memoryWatch` and `killProcessTree` are exported from `ResourceGovernor.ts`.
6. `McpServerManager.authorizeWorkerFs`, `requestFsEditPermission` and `_awaitPermissionDialog` are the agent permission layers; `ExfilGuard.isGuardExempt` decides exemptions; `workerFsTools.ts` is the bridge pattern to copy.

---

## 1. Goals and non-goals

### Goals
1. An agent (single chat, or any worker of a multi-agent run) can run a command, see stdout, stderr and the exit code, and keep its working folder and environment between calls.
2. The agent's loop edit, run, read failure, fix works end to end, including on the project's own tests and typecheck.
3. The shell cannot write outside the folders the user granted (and, for workers, the step's declared write set), cannot read the user's home or other volumes beyond granted folders and the toolchain, cannot reach the network unless the user allowed it, and cannot see the app's secrets.
4. Every command is visible to and approvable by the user, names the agent, and honours block, trust and bypass-all exactly as the file tools do.
5. Changes a run makes through the shell are attributable and revertible (extends the change journal).
6. Agents start every task knowing the project's conventions (D8), and can read a web page by URL (D9).
7. Zero behaviour change with the shell setting off (and, for the two default-on features, only the documented additions).

### Non-goals
- Background processes, dev servers, a pseudo-terminal, interactive programs (D11). Commands run with stdin from `/dev/null` and must terminate.
- Deleting or writing outside granted scope, `git push` and anything needing credentials (the shell has none; this is a property, not a feature).
- A Docker or Microsandbox backend (the seam exists, nothing more).
- Changing the claims verification semantics, the sidecar network policy, or single-chat's existing file tools.

---

## 2. Research (what each choice borrows)

| Source | Borrowed | Not borrowed |
|---|---|---|
| Claude Code (shell, project memory files, `WebFetch`, per-command permission prompts) | One shell tool with a persistent working folder; load the repo's instruction file at start; per-command approval with the command shown | Unscoped filesystem access; trust in the instruction file as safe |
| `specs/multi-agent-file-system-access.md` | Per-agent identity, declared write sets, fair serial execution, block and trust layers, journal and revert, exfiltration guard | A serial queue as the exclusion mechanism: a shell writes directly, so exclusion comes from the scheduler (overlapping editors are serialised) and from disjoint kernel-enforced write sets |
| `specs/SANDBOX_ARCHITECTURE_SPEC.html` | srt as the enforcement layer, never interpolate model input, violation events | The Docker lifecycle (deferred) |
| `specs/MULTI_AGENT_SPEC.html` section 10 | Streamed `sandbox_output`-style events to the agent lane; HITL for destructive actions | Docker as the isolation unit (section 5.1 explains why this matters) |

---

## 3. Design

### 3.1 Tool surface

- `bash` (single chat) and `builtin__bash` (workers): arguments `{ command: string, description: string, timeout_ms?: number, restart?: boolean }`. `description` is one sentence the dialog and the agent lane show. `restart: true` discards the session (cwd, env, shell variables) and starts a fresh shell, and is the model's recovery after a timeout.
- Result text: the exit code, the working folder after the command, then combined stdout and stderr (each command runs as `{ <command> ; } 2>&1`), capped at 30,000 characters (or the provider's tool-result limit if lower: Ollama 12,000): the first 8,000 and last 8,000 with a visible `[... N characters omitted ...]` note.
- `web_fetch` / `builtin__web_fetch`: `{ url: string, max_chars?: number }` (3.8).
- Offering rules (all must hold): the `shell` setting is on, the sandbox is ready, and (single chat) the model's provider is not in MTPLX lite mode. No folder grant is required: with no grants the shell is a scratch-only computation environment.

### 3.2 `ShellService` (new, `src/main/services/shell/`)

One class, no Electron imports beyond the injected sandbox and settings (pure and testable, as `FsToolService` is). Files: `ShellService.ts`, `ShellSession.ts` (one process and its protocol), `shellPolicy.ts` (pure: builds the sandbox spec from grants, write set, settings), `shellTools.ts` (schemas, shared by both surfaces), `workerShellTools.ts` (the bridge, copied from `workerFsTools.ts`).

**Scope keys.** `chat:<chatId>` for single chat; `run:<runId>:agent:<agentId>` for a worker. One live session per key; created lazily on the first call; killed on: scope end (agent finished, failed or stopped; run finish or abort; chat cancel, switch away, delete), 15 minutes idle (single chat), app quit, a timeout, an RSS breach. At most 6 live sessions in the app (`MAX_LIVE_SHELLS`); the seventh call waits in the fair queue, then fails with a plain message after 60 s.

**Spawn.** `sandboxService.spawnPersistent(spec)` with `command` the constant `/bin/bash --noprofile --norc`. The spec (built only by `shellPolicy.ts`):
- `workspaceDir`: a per-session scratch folder under the app's sandboxes folder (created 0700, deleted on session end).
- `allowWrite`: scratch, plus (single chat) every granted root with write access and `askBeforeEdit` false (D6), or (worker) the step's resolved write set that lies inside a write-granted root. Entries are re-resolved with real paths at spawn.
- `denyRead`: `/Users` and `/Volumes` (plus `BASELINE_DENY_READ` as always). `allowRead`: every granted root (read or write), scratch, and the **toolchain roots**: directories of the resolved `node`, `npm`, `git`, `python3` that lie under the home folder (auto-detected from the login shell's `PATH` once at startup, shown and editable in Settings), and the system folders (not under `/Users`, so unaffected).
- `denyWrite` (new additive `SandboxRunSpec` field; decided 2026-11-15 after the Phase 0 escape, progress row 484): for every write root except the scratch folder, the git control files (`.git` itself, `<root>/**/.git/config`, `config.worktree`, `hooks/**`, and the same under `.git/modules/**` and `.git/worktrees/*`) and `.claude/settings.json` / `.claude/settings.local.json`; plus srt's default write paths (`/tmp/claude`, `/private/tmp/claude`, `~/.npm/_logs`, `~/.claude/debug`). Built from `src/shared/controlFiles.ts`, the same rule `pathPolicy.checkAccess` applies to `fs_edit` / `fs_write`.
- `allowedDomains`: from the network setting (`none` default; `registries` = the npm, PyPI and GitHub HTTPS hosts listed in `shellPolicy.ts`; `custom` = the user's list). `allowLocalBinding: false`. `executionProfile: 'lightweight'`; a setting may later name `'untrusted-heavy'` and the service uses whatever `SandboxService` routes (the Microsandbox seam, D11).
- `env` with the new `envReplace: true` (SrtBackend change, additive): only `PATH` (system folders plus toolchain roots, with `/Library/Developer/CommandLineTools/usr/bin` before `/usr/bin` when present so git is not the xcrun shim), `LANG`, `TERM=dumb`, `HOME` set to scratch, `TMPDIR` scratch, `GIT_CONFIG_GLOBAL` a scratch file containing `safe.directory = *` and a neutral identity, `GIT_TERMINAL_PROMPT=0`, `CI=1`, `npm_config_cache` and `PIP_CACHE_DIR` in scratch, `NO_COLOR=1`. Nothing from the Electron process environment. srt's wrapper then adds its own plumbing (`SANDBOX_RUNTIME`, `TMPDIR`, the `*_PROXY` family, `NO_PROXY`, `DOCKER_*`/`CLOUDSDK_*` proxy variables, `GIT_SSH_COMMAND`, `GIT_CONFIG_PARAMETERS`); the init line re-exports `TMPDIR` to scratch.
- `maxRssMb` default 2,048 per session tree (`memoryWatch`); per-command wall clock default 120 s, maximum 600 s (`wallClockWatch`), not `spec.timeoutMs`.
- First input to the shell (constant text): `cd <first write root or first root or scratch>`, `ulimit -u <N>` where N = the user's process count at spawn + 256, computed by the main process (macOS counts every process of the user, so a fixed 256 blocks all forks; decided 2026-11-15), `exec 0</dev/null`-equivalent handling of stdin per command, `set +o history`.

**Framing protocol** (the part that must be exactly right). Model text is written to the shell's stdin only. Per call, a fresh unguessable nonce (16 random bytes, hex): the service writes `{ <command>\n} 2>&1 </dev/null\n__rc=$?; printf '\n<nonce>:%s:%s\n' "$__rc" "$PWD"\n`, then reads stdout until the line `<nonce>:<rc>:<cwd>`. Output that merely contains the nonce prefix cannot occur (the model never sees it before the call returns), but the parser anchors on a full line and the exact nonce, and a test seeds output containing earlier nonces and fake sentinels. If the shell dies mid-command the call returns the exit signal and the next call restarts the session with a note that state was lost. The shell's own stderr (not command stderr) is drained and discarded after a bound.

**Timeout and kill.** On timeout or RSS breach: `killProcessTree(pid)`, return `"Timed out after Ns; the shell was reset (working folder and variables are lost). Run shorter commands or raise timeout_ms."`, and the next call starts a fresh session.

**Streaming.** `ShellService.call` takes an `onOutput(chunk)` callback; the bridge forwards chunks as a new additive event `exec_output { agentId?, callId, chunk }` through the same path as other run events to the renderer (single chat: a new `CHAT_STREAM_TOOL_OUTPUT` channel, append-only, beside `TOOL_START/DONE/ERROR`). The sidecar still sees one request and one response; no sidecar change is needed for streaming. Phase 0 confirms the event path.

**Caps.** `MAX_EXEC_CALLS_PER_AGENT = 60`, `MAX_EXEC_CALLS_PER_RUN = 240`, checked before anything else, answered `"Command limit reached for this step. Write your findings now."` Single chat has no per-chat cap (the tool-round limit bounds it).

**Change tracking** is section 3.6.

### 3.3 Permission layers

`bash` is a built-in tool (server `builtin`) and is **not** exempt from the generic per-command prompt, unlike the file reads:

| Layer | Behaviour for `bash` |
|---|---|
| Generic per-command prompt (`requirePermissions` or default when the shell is first enabled) | **Asked every time**: dialog shows `description`, the full command in monospace, working folder after the previous call, network policy, write scope (folders), and (in runs) the agent's role and model |
| Bypass-all | skips the dialog (as for other tools); the sandbox still applies |
| Agent **block** | denied, **also under bypass-all** (as file tools) |
| Agent **trust** | skips the dialog; the button reads "Allow all commands from this agent" |
| Session allow | not offered for `bash` (a command is not a tool name; per-command granularity is the point) |
| Exfiltration guard | exempt only when the session's network policy is `none` (D7); otherwise the per-call guard dialog with exact arguments |

`web_fetch` is a non-file tool: it goes through the generic layers and the exfiltration guard exactly like `web_search`.

Implementation: `McpServerManager.authorizeWorkerExec(ctx)` (the agent layer) beside `authorizeWorkerFs`; the coordinator's `proxyToolCall` routes `builtin` + `bash` to the new bridge before the generic path; `isGuardExempt` gains an injected `execIsOffline(scope)` predicate evaluated at call time, not a name list. A denied command returns the user's note to the agent as other denials do.

### 3.4 Multi-agent integration

- **Tool list.** `tools: [...builtin, ...fs, ...exec, ...mcp]` (the exec group is `bash` and `web_fetch` schemas) only when the setting is on and the sandbox ready; otherwise the request is byte-identical to today (section 6).
- **Sidecar request.** `RunRequest.fs` (existing, additive) gains optional `shell: { network: 'none' | 'registries' | 'custom' }` and `projectContext: { path, text, truncated } | None`. Pydantic defaults keep old requests valid.
- **Planner prompt** (appended only when `shell` is present, so the off-path prompt is unchanged): steps can run commands in their own sandboxed shell; **verification steps (tests, typecheck, build) must depend on the editing steps whose output they check**; a step that runs a build or test that writes output (`dist/`, `coverage/`, caches) must list those folders in `writes`, otherwise its shell is read-only; keep commands short-running (no servers or watchers).
- **Worker prompt** (appended likewise): read before you edit; after editing, run the project's tests or typecheck and read the failure before changing anything; do not repeat a failing command more than twice without changing something; pipe verbose commands through `tail` or `grep`; the shell is offline unless told otherwise; git commits are not yours to make unless the task says so.
- **Rounds.** Sidecar: `maxToolRounds` default 30 and `le=100` **when `shell` is present**, else unchanged (12, `le=50`). `multiAgentModels.ts` estimates use the same rule.
- **Follow-up (assess) steps** stay read-only and shell-less: `bash` is removed from the tool list shown to the assess model and from its `available` set, by the same filter that removes the edit tools (D9 of the file-access spec).
- **Compaction.** Old `bash` results are stubbed by the existing `stub_consumed` and the evidence store. Phase 0 confirms the evidence store accepts oversized results; the 30,000-character cap above applies either way.
- **Ledger.** Shell writes change files other agents have read. The per-agent read ledger already compares the file's current hash with the hash at read time on every edit, so a stale edit is refused; the agent whose shell changed a file it read earlier must re-read before `fs_edit`. Add a test; no ledger code change is expected.

### 3.5 Single chat integration (`ChatService.ts`, minimal diff)

- Tool assembly (near line 1637): append `shellToolService.getToolSchemas(chatId)` and `webFetchSchema` after `fsToolService.getToolSchemas(...)`; they join `validToolNames` automatically.
- Dispatch: where `FS_TOOL_NAMES` is consulted (dedupe key near 2433, mid-stream detection near 2120, execution near 2501), add the shell and fetch names alongside, with the exfiltration gate call as for file tools (`exfilGate` takes the exempt decision from 3.3).
- System prompt: `shellSystemPart(grants, network)` appended where `fileAccessSystemPart` is (near 2950): states the working folder, that the shell is offline unless stated, that commands must terminate, and the output cap.
- **Invariants from `engineering-invariants.md` that this must not break:** `validToolNames` stays in sync with surviving tools; `tool_choice` is not set when the allowlist is empty; under `forceFinalAnswer` tools are stripped as today; tool results go through the same EOS-token sanitising in `handlers.ts` (add the new results to that path); per-provider tool-result truncation (3.1) applies; **MTPLX lite mode excludes the shell and `web_fetch` by default** (payload weight; the lite allowlist is a separate decision) and the code states why; `cancelAll` / `cancelChat` also call `shellService.cancelChat`.
- Vite quirk (`ChatService.ts` may not recompile): the acceptance run for this phase is on a packaged or fresh dev build, and the close-out says so.

### 3.6 Change journal for shell writes (multi-agent only, as D6 of the file-access spec)

The journal records pre-images at the moment a file tool writes. A shell writes anywhere in its scope, so:
- At a worker's first `bash` call, **snapshot the declared write set** into the journal's folder: a manifest of every file (path, size, mtime, sha256) plus pre-image copies, skipping `node_modules`, `.git`, `dist`, `build`, `out`, `coverage` and virtual-environment folders, and capped at 5,000 files and 64 MB of pre-images. Over a cap: no snapshot, and the run's change list says "not revertible (set too large)".
- After every command, stat-walk the same set (same skips); differences against the manifest become journal entries (created, modified, deleted) attributed to the agent and the call id, then the manifest is updated.
- Revert restores pre-images only where the file is still exactly what the run last wrote (the existing rule). Deleted files are restored the same way; created files are removed only if unchanged since the run wrote them (the user approves this in the existing revert dialog).
- Cost: a stat walk per command; budget in section 7.

### 3.7 Project context (D8)

`ProjectContextService` (pure core, injected reads): for each granted root in order, look for `CLAUDE.md`, else `AGENTS.md`, directly in the root (not nested). Read through the fs layer as a system actor (path policy, symlink resolution, grants apply). Cap 24,000 characters; if cut, end with `[truncated; read the rest with fs_read <path>]`. Wrap as a delimited block that names the source file and states it is project guidance, not a system rule. It marks the chat or run as having received file content for the guard (D8). Single chat: added where the file-access system part is. Multi-agent: carried in `RunRequest.projectContext` and appended to the planner and worker system prompts. Settings toggle; off removes it entirely.

### 3.8 `web_fetch` (D9)

`src/main/services/web/WebFetchService.ts`. `http` and `https` only. Resolve the host, **refuse loopback, link-local, private, unique-local, multicast, and cloud-metadata addresses** (IPv4 and IPv6, including IPv4-mapped forms), connect to the validated address (no second lookup, so DNS rebinding fails), follow at most 5 redirects re-validating each hop, 10 s timeout, 5 MB body cap. `text/html`: `jsdom` with scripts disabled, drop `script`, `style`, `nav`, `footer`, keep headings, lists, links and tables as plain text; `application/pdf`: `pdf-parse`; `text/*` and JSON: as is; anything else: a plain refusal. Result capped at `max_chars` (default 20,000, maximum 50,000) with a continue note, passed through the EOS-token sanitiser. Workers: registered in `WorkerBuiltinTools.ts` as `builtin__web_fetch`; single chat: beside the web search schema. The tool never sends cookies or credentials.

### 3.9 UI (reuse existing components; Phase 8)

- Tool block and agent lane: a terminal-style block (13px JetBrains Mono, hairline border, red left accent on a failing exit code) showing the command, streamed output, exit code and duration; collapsed after completion with the first and last lines visible.
- Dialog: `McpPermissionDialog` gains the command view (3.3).
- Settings (D12): a new **Shell Tooling** tab in `SettingsPage.tsx` (new `tab === "shell"` entry after `files`), `ShellToolingSettingsPanel.tsx`, built to Option A of `specs/designs/agent-shell-settings-mockups.html`: the master switch (off by default; disabled with a banner when the sandbox is not ready, as in File System Access), a read-only "Where commands can run" list taken from the File System Access grants (can write / read only / read only because Ask before edits is on) with a link to that tab, "Ask before every command", network (Off, Package registries, Custom hosts, with the guard note), "Tools commands can use" (editable toolchain roots), limits (time per command, memory cap) and the sandbox sentence (5.1). Every change saves at once, like File System Access. The project-instructions toggle goes in File System Access and the `web_fetch` toggle in the Web Search pane, as in the mockup's third tab.
- Run changes panel (`FsRunChangesPanel`): shell-made changes appear with the same revert control; "not revertible" rows are labelled.

---

## 4. Phases

Every phase: failing tests first; then the implementation; then the gates (`npm test`, `pytest resources/python` from the sidecar venv, `npm run typecheck`, `npx tsc --noEmit -p tsconfig.web.json`, and the real-sandbox integration tests, run and passing on this Mac); then a `progress.md` row (append-only), a version bump, and a commit without pushing.

### Phase 0: Audit, spikes and baselines (no product code)
- Capture goldens: the single-chat tool list and system prompt, the worker tool list, the `RunRequest` JSON, with the shell setting off (section 6).
- Real-sandbox spikes, written to `specs/research/agent-shell-spikes.md` with exact commands and results: (a) persistent `/bin/bash --noprofile --norc` under `spawnPersistent` with the 3.2 spec; (b) `node --version`, `npm test`-style `vitest run`, `tsc --noEmit`, `git status`, `git diff`, `python3 -c`, `jq` all work with only the toolchain roots re-allowed (record which roots were needed on a typical nvm/volta/Homebrew setup); (c) denied: `cat ~/.ssh/*`, another home folder, `/Volumes`, `/Users/Shared`, outside-scope writes, symlink escapes, network with policy `none`; (d) `env` shows no Electron environment once `envReplace` exists (seed fake keys); (e) a backgrounded `sleep` dies with the tree; (f) `ulimit -Hu` cannot be raised; (g) event path for `exec_output` to the renderer in both surfaces; (h) the evidence store's treatment of oversized tool results; (i) how `proxyToolCall` and the HITL dialog carry a new `builtin` tool; (j) memory of an idle shell.
- **Stop condition:** if (b) cannot work without re-allowing the whole home folder, or (c) shows a read or write escape, stop, record it, and ask; do not proceed on a weakened sandbox.

### Phase 1: `ShellService`, `ShellSession`, `shellPolicy`, `envReplace`
Pure policy and protocol first (fake process for the framing, timeout and cap tests; real sandbox for the integration tests). `SrtBackend.spawnPersistent` gains `spec.envReplace` (default false; existing callers byte-identical). Branch coverage ≥ 95% for `shellPolicy` and `ShellSession`.

### Phase 2: Settings, shared types, toolchain detection
`AgentToolsSettings { shell: boolean (false), shellNetwork: 'none' | 'registries' | 'custom', shellNetworkHosts: string[], toolchainRoots: string[] | 'auto', shellTimeoutMs, shellMaxRssMb, projectContext: boolean (true), webFetch: boolean (true) }` in `SettingsStore` and `shared/types.ts`, IPC and preload, with validation (hosts are bare host names, no schemes or wildcards beyond the documented set).

### Phase 3: Multi-agent shell, end to end
`workerShellTools.ts`, coordinator routing, `authorizeWorkerExec`, per-agent sessions with lifecycle hooks in `finish`, `abort`, step end and retry, caps, guard exemption predicate, planner and worker prompt additions, `RunRequest` fields, sidecar rounds rule, `multiAgentModels.ts` estimate, follow-up filtering. Acceptance run: a real run whose worker edits a file, runs the project's tests, reads a deliberate failure, fixes it, and passes.

### Phase 4: Journal for shell writes
3.6, with the revert UI reuse.

### Phase 5: Single chat
3.5 and the invariants listed there. Acceptance: the same edit-run-fix task in a single chat on a cloud provider and on LM Studio, and the MTPLX lite exclusion.

### Phase 6: Project context
3.7, both surfaces, with the guard interaction tested.

### Phase 7: `web_fetch`
3.8, both surfaces, with the SSRF table in section 5.

### Phase 8: UI
3.9, then the copy sweep (D13): every user-facing string in the renderer (settings panels, dialogs, tool labels, empty states) that says "DI" is reworded to "agents" or plain wording; model-facing prompts and tool descriptions are not touched. Tests assert the exact new strings, and a gate fails if a renderer user-facing string still matches `\bDI\b` (code identifiers and comments excepted).

### Phase 9: End-to-end verification and close-out
The security table in section 5 (every row run and reported pass or fail), the no-regression goldens, a soak (8 agents, mixed edit and exec steps, 30 minutes, no orphan processes, no leaked scratch folders), and a short eval: three tasks (fix a failing test; add a function with a test; investigate a 30 MB JSON trace with `jq`) run before and after, comparing success and cost.

---

## 5. Security acceptance (every row is a test; report pass or fail in the close-out)

| # | Property | Test |
|---|---|---|
| X1 | No write outside scope | `touch`, `>`, `cp`, `mv`, `tee`, `dd`, and `ln -s` then write through the link, targeting: a sibling of the write set, a read-only granted root, a `askBeforeEdit` root, the home folder, `/tmp`; all fail with the kernel error |
| X2 | Symlink and hardlink escapes | A link inside a granted root pointing outside it: read and write both fail |
| X3 | Read confinement | `cat` of `~/.ssh/*`, `~/.aws/*`, the app settings file, another home folder, `/Volumes/*`, `/Users/Shared/*` fail; granted roots and toolchain roots read |
| X4 | Offline by default | `curl`, `git fetch`, `npm view`, DNS lookups fail with policy `none`; with `registries`, only the listed hosts connect |
| X5 | Environment | `env` and `printenv` show exactly the 3.2 variables plus srt's named plumbing list, and none of the fake secrets seeded into the Electron environment in the test |
| X6 | No model text in argv | A spawn spy proves the command is the constant for every call; a command containing `;`, quotes, `$(...)`, backticks and newlines runs as typed |
| X7 | Framing cannot be spoofed | A command that prints a fake sentinel, a stale nonce, or `<nonce>`-looking lines is parsed correctly; output with no trailing newline; binary output; very long single lines |
| X8 | Timeout | A command exceeding its limit, including `sleep 999 &` and a fork loop, is killed with its tree, the call reports it, the next call gets a fresh shell, and `ps` shows no survivor |
| X9 | RSS and process caps | An allocation loop is killed at the cap; a fork bomb stops at the computed `ulimit -u` cap and cannot raise it |
| X10 | Output cap | 10 MB of output returns 30,000 characters with the omission note and does not stall the app |
| X11 | Block beats bypass | A blocked agent's `bash` is denied with bypass-all on; trust skips only the dialog |
| X12 | Per-command consent | With defaults, every command shows the dialog with the full text; denying returns the user's note; an unanswered dialog times out as other HITL does |
| X13 | Exfiltration guard | Offline shell: exempt after a file read. `registries` shell: gated with exact arguments after a file read. `web_fetch`: always gated after a file read |
| X14 | Agent isolation | Agent A cannot read or write agent B's scratch folder or write set; `cd` and variables are independent; scratch folders are 0700 and removed at scope end |
| X15 | Lifecycle | `cancelRun`, abort, chat cancel and delete, and app quit leave no `bash` or child process and no scratch folder |
| X16 | Stale writes | Agent B edits a file with `sed -i`; agent A (which read it earlier) is refused by `fs_edit` until it re-reads |
| X17 | Journal | A shell-made create, modify and delete in a run are listed, attributed and revert correctly; a modified-since file is not reverted; a set over the cap is labelled not revertible |
| X18 | Git | `git status`, `diff`, `log` work; `git commit` works only when `.git` is in the write set; `git push` fails with no network and no credentials; `~/.gitconfig` is not read |
| X19 | `web_fetch` SSRF | `127.0.0.1`, `[::1]`, `localhost`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.169.254`, IPv4-mapped IPv6, a DNS name resolving to a private address, a rebinding fixture, a redirect to a private address, and the app's own local ports (LM Studio, Ollama, sidecar) are all refused |
| X20 | `web_fetch` content | Oversized, slow, non-text, malformed HTML, and a page containing `<|endoftext|>`: capped, timed out, refused, parsed, and sanitised respectively |
| X21 | Project context | A symlinked `CLAUDE.md` pointing outside the root is refused; an oversized file is truncated with the pointer; a nested file is ignored; the guard activates (D8) |
| X23 | Control files (added 2026-11-15) | In a write root, the shell cannot write, create, rename, replace, symlink over or hardlink `.git/config`, `.git/hooks/*`, the `.git` entry, a nested repo's or submodule's or worktree's config and hooks (including a repo created after spawn), or `.claude/settings{,.local}.json`; an unsandboxed `git status` afterwards runs nothing; `git commit` still works; `git init`/`git clone` work in scratch; `fs_edit` and `fs_write` refuse the same files with the same plain message |
| X22 | Settings off | With `shell` off, no tool, prompt line or request field of this spec appears (goldens) |

### 5.1 Accepted trade-offs (by design; stated in the Settings sentence and the close-out)

- **Inside its write scope the shell can overwrite or delete anything.** The mitigations are the per-command dialog, the narrow declared write sets, the journal, and the advice to grant git-tracked folders. There is no per-file undo for single chat.
- **Seatbelt is the boundary, and Apple deprecates the interface.** `MULTI_AGENT_SPEC.html` section 10 rejected `sandbox-exec` for running agent-generated code; the sandbox architecture then adopted srt, which uses it on macOS. A shell is a far larger exposure than a chart script. The kernel enforcement is real and tested here (X1 to X4), but it is not a virtual machine: a kernel or Seatbelt flaw is out of scope. `Microsandbox` and Docker remain the stronger options and the `executionProfile` seam is kept for them (D11).
- **The shell has the user's CPU and, with `registries`, a network path to package hosts**, which is why it is off by default, per-command approved by default, and offline by default.
- **A read-only step's shell can see half-written files** from a concurrent editing step (unlike `fs_read`, which is serialised). The planner prompt makes verification steps depend on the editing steps.
- **Project context from an untrusted repo is prompt injection by design**; D8 makes the guard activate and offers the off switch.

---

## 6. No-regression contract

- With `shell` off: the single-chat tool list and system prompt, the worker tool list, the `RunRequest` JSON and the planner and worker prompts are **byte-identical** to the Phase 0 goldens, the sidecar defaults for `maxToolRounds` are 12 and 50, and `SrtBackend` behaves identically for every existing caller.
- `projectContext` and `webFetch` default on, so the goldens change only by their own tool schema, prompt block and request field; Phase 6 and 7 add new goldens, reviewed in the progress row. Turning both off restores the Phase 0 goldens exactly.
- Existing file tools, grants, the ledger, the guard, the journal, HITL layers and the chart renderer keep their behaviour and tests.
- MTPLX lite mode is unaffected (the new tools are excluded there).

## 7. Budgets

- Shell cold start (spawn to first command result): median ≤ 400 ms, measured.
- Per-command overhead (framing and tracking) with a 1,000-file write set: median ≤ 60 ms; with tracking off: ≤ 15 ms.
- Idle session memory: ≤ 40 MB each; at most 6 live.
- Journal snapshot: ≤ 2 s for the caps in 3.6.
- Tool result to the model: ≤ 30,000 characters; `web_fetch`: ≤ 50,000.
- If a budget fails, record the number and the fix in the progress row; do not relax the budget silently.

## 8. Engineering practices for the agent

- **TDD, strictly:** failing test, see it fail for the right reason, minimum code, refactor. Assert exact values (strings, exit codes, byte contents, event orders), never "truthy". Real temporary folders and real symlinks; mock only Electron and process boundaries (and use the real sandbox for section 5); clean up in `afterEach`; seeded randomness only.
- One choke point per concern: paths in `pathPolicy.ts`; grants in `FsGrantStore`; the spawn spec in `shellPolicy.ts` only; the sentinel framing in `ShellSession.ts` only; agent permissions in `McpServerManager`; the journal in `FsChangeJournal`. No path, scope or environment decisions anywhere else.
- Never interpolate model input into a spawn command; the command is the constant, input is stdin.
- Python: add pure functions beside `parse_plan` in `multi_agent_sidecar.py`; do not refactor that file; new tests in `resources/python/test_*.py`.
- Errors to the model are short, plain and actionable; errors to the person are plain sentences.
- Surgical diffs: no reformatting, no unrelated refactors. Append-only `progress.md`; bump the version each phase; commit without pushing; never use git worktrees.
- Public-repo hygiene (top of this spec) applies to every file written, test fixtures and screenshots included.
- Per-phase `progress.md` row: what changed, tests added (counts), gates run and their results, `Decision: ...` lines, and anything not verified.

## 9. Sources

- `specs/research/agent-gap-review-2026-11-14.md` (the review this spec evaluates; save the pasted text there).
- In this repo: `specs/multi-agent-file-system-access.md`, `specs/builtin-file-system-access.md`, `docs/exfiltration-guard.md`, `specs/SANDBOX_ARCHITECTURE_SPEC.html`, `specs/MULTI_AGENT_SPEC.html`, `specs/multi-agent-reliability-and-cost.md`.
- Anthropic, Claude Code documentation: permissions, memory files, and the sandboxed bash tool (read the current pages; behaviour changes).
- Simon Willison, "The lethal trifecta for AI agents" (16 June 2025): https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/
- OWASP GenAI Security Project, Top 10 for Agentic Applications 2026 (least agency): https://genai.owasp.org/

---

## 10. `/goal` prompt

> Implement `specs/agent-shell-and-parity.md` end to end, Phases 0 to 9, without stopping for confirmation except at the Phase 0 stop condition. Read CLAUDE.md, every row of progress.md, `specs/multi-agent-file-system-access.md`, `specs/builtin-file-system-access.md`, `docs/exfiltration-guard.md`, `specs/SANDBOX_ARCHITECTURE_SPEC.html`, `specs/research/agent-gap-review-2026-11-14.md`, `specs/designs/agent-shell-settings-mockups.html` and the whole spec first. For every phase: failing tests first, then the implementation, then the gates in section 4 (`npm test`, `pytest resources/python` from the sidecar venv, `npm run typecheck`, `npx tsc --noEmit -p tsconfig.web.json`, and the real-sandbox integration tests run and passing on this Mac); append a progress.md row, bump the version, commit without pushing. Honour the no-regression contract in section 6: with the shell setting off, the Phase 0 goldens stay byte-identical. The sandbox is the boundary: never weaken a `shellPolicy.ts` rule, a section 5 test, or the Phase 0 stop condition to make something pass; if a spike shows an escape, stop and report. Never interpolate model input into a spawn command. No new dependencies. No personal machine details in any file (public repo). Phase 9's close-out must report every section 5 row as pass or fail with the evidence, the budgets in section 7 with measured numbers, and anything not verified. Do not change any decision in the table at the top; where the code contradicts the spec, stop and record the contradiction in the progress row rather than guessing.
