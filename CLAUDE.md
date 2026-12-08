# CLAUDE.md — Desktop Intelligence

> Project briefing for an agent working in this repo. Everything here is taken from
> the code at the version in `package.json`, not from memory. When this file and the
> code disagree, the code is right — fix this file in the same commit.

---

## 0. HOW TO START A SESSION

1. **Read this file.** It is the map.
2. **Do not read `progress.md` end to end.** It is ~650 lines. Read the last
   15 rows for current context, then grep it for your area:
   `grep -n "shell\|journal\|sidecar" progress.md | tail -20`.
3. **Read the spec for your area** under `specs/` before changing it. The specs carry
   the decisions (D-numbers) that code comments cite.
4. **Work.** Then append one row to `progress.md` and bump `package.json`.

### progress.md row format (append only, never edit existing rows)

```
| {next} | {YYYY-MM-DD} | {files} | {what was done — be specific} | ✅ Done |
```

Status: `✅ Done` · `🔴 OPEN` · `🟡 Minor` · `🚧 In Progress` · `❌ Abandoned`

Row numbers are not unique — row 16 appears twice. Use `max + 1`, not `count + 1`.
Rows say what changed, what was found and fixed, how it was tested, and what was
deliberately not done.

### Commit rules

- Bump `package.json` version in the same commit as the change.
- Commit locally. **Never push** — the user pushes.
- The husky pre-commit hook runs `npm test`.
- **Never use git worktrees.** Work in the main checkout, on whatever branch is
  checked out. Abandoned worktrees piled up with unmerged commits before.

---

## 1. WHAT THIS IS

An Electron desktop app that orchestrates local and cloud LLMs. Single chat with
tools, plus a multi-agent mode that plans a dependency graph and runs workers in
parallel. Built-in renderers (matplotlib, ECharts, Mermaid, SVG, KaTeX), a sandboxed
Python sidecar, a sandboxed agent shell, a skills framework, and MCP tool connections.

The target user is the author. Optimise for capability and honesty over polish.

---

## 2. MACHINE & PERFORMANCE BASELINE

- MacBook Pro 14", M5 Pro, 18-core CPU, 20-core GPU, 64 GB, 1 TB.
- Primary local model: `mlx-community/Qwen3.5-35B-A3B-6bit` via LM Studio, ~71 tok/s.

Mandates: never block the main thread (heavy work goes to a worker, a forked process or
the sidecar); stream tokens as they arrive; every turn owns an `AbortController`.

---

## 3. STACK (FROZEN — ASK BEFORE ADDING A DEPENDENCY)

**Shell:** Electron 44, electron-vite 2, Vite 5, TypeScript 5.5 strict.

**Renderer:** React 18, Tailwind CSS 3.
- **No shadcn/ui, no Radix, no Zustand.** Form primitives are hand-rolled in
  `src/renderer/src/components/ui/controls.tsx`, styled by `.ui-field`, `.ui-select`,
  `.ui-range`, `.ui-check` in `globals.css`.
- Icons: `lucide-react` only.
- State: React Context (`ModelStore.tsx`, split into `ModelConfigContext` and
  `ModelRuntimeContext` so streaming does not re-render the tree) **plus**
  `@preact/signals-react` for volatile state (`runtimeSignals.ts`,
  `signals/chatSignals.ts`).
- Markdown: `react-markdown` + `remark-gfm` + `remark-math` + `rehype-katex` +
  `rehype-highlight`. Diagrams: `mermaid` 11. Charts: `echarts` 6.

**Main process:** Node via Electron. IPC is a typed channel enum — `IPC_CHANNELS` in
`src/shared/types.ts:406`. Preload (`src/preload/index.ts`) exposes a
typed API; no raw `ipcRenderer` in components.

**Native modules** (must stay in `asarUnpack`): `better-sqlite3`, `hnswlib-node`
(deprecated, see §11), `tiktoken`, `onnxruntime-node`, `sqlite-vec`, `microsandbox`,
`@xenova/transformers`, `sharp`.

**Other:** `pdf-parse`, `@xenova/transformers` (MiniLM embeddings),
`@modelcontextprotocol/sdk`, `@anthropic-ai/sandbox-runtime` (Seatbelt),
`microsandbox` (libkrun VM).

**Python sidecar:** `resources/python/multi_agent_sidecar.py`, 3,960 lines with 47
pytest modules. Runs in a venv at `node_modules/.cache/di-sidecar-venv`
(`npm run test:sidecar:setup`).

---

## 4. PROVIDERS

`BackendProvider` (`src/shared/types.ts:207`):
`'lmstudio' | 'nvidia' | 'ollama' | 'openrouter' | 'mtplx'`.
`nvidia` is in `DISABLED_PROVIDERS` (`types.ts:216`), so it is not selectable.
Fallback is `lmstudio`.

All endpoint, base-URL and header logic lives in
**`src/main/services/providerEndpoint.ts`** — one helper, shared by `ChatService` and
the skill screener. Do not hardcode a URL anywhere else.

| Provider | Endpoint | Auth |
|---|---|---|
| lmstudio | `http://localhost:1234/v1/chat/completions` | none |
| mtplx | `{base}/v1/chat/completions`, default `http://localhost:8000` | none |
| ollama | `{base}/api/chat` (native, not OpenAI-shaped) | optional key |
| openrouter | `https://openrouter.ai/api/v1/chat/completions` | required |
| nvidia | `https://integrate.api.nvidia.com/v1/chat/completions` | required (disabled) |

`normalizeMtplxBaseUrl` strips a trailing `/v1` — the MTPLX app tells users to paste
one, and every caller appends `/v1` itself, so a saved `/v1` used to 404.

Daemons: `LMSDaemonManager`, `MTPLXDaemonManager`, `ModelConnectionManager` (8 s timeout, 2 failures before
offline). LM Studio is polled at `/api/v1/models` (`/v1/models` lists every download): selected model not loaded is
`not-loaded`, not offline.

### LM Studio loading (`specs/lms-load-controls.md`)

`services/lms/`: every load goes through `LmsRuntime` → `LMSModelLoader` (`@lmstudio/sdk`, lazy import), never `lms`.
One load at a time; a matching loaded model is not touched. Per-model `lmsLoadSettings` (keep in memory, mmap, lazy,
TTL, warm-up, KV cache, MTP (draft max 1); unset = LM Studio default). A send waits in `lms:ensureReady` (renderer: one queued message,
`LmsLoadDock`); a down server is started first. After a load a 1-token warm-up primes the KV cache (`ChatService.warmUp`); `/think`/`/no_think`
prefixes every user message so the prefix stays stable. `ggufTable.ts` reads the n-gram table size and MTP head from the GGUF header.

**Never hardcode a model string.** Read from settings / `ModelStore`.

### Settings → Provider (`specs/provider-settings.md`)

One tab, `ProviderSettingsPanel`; old tab ids `model`/`backend` resolve to `provider`. Save takes one path per field
class (`shared/restartRequirements.ts`, run by `renderer/lib/providerSave.ts`): **instant** — sampling, prompt, effort
via `settings:saveGeneration`; keys, Ollama URL, slugs via `settings:saveBackend`, no restart (a slug also sets the
selected model, which the request names). **reload** — context, GPU offload, LM Studio model and load settings via
`settings:reloadModel`. **restart** — provider, `mtplxBaseUrl`, boot-read fields.

`shared/providerParams.ts` `samplingPayload` builds every sampling field of the body and the Request preview.
`repeat_penalty` is LM Studio only; OpenRouter caps `max_tokens` at 32768; `contextLength` is never sent. Pinned by
`ChatService.samplingContract.test.ts`: never edit it to make a change pass.

---

## 5. ARCHITECTURE

### Processes

```
Renderer (React + signals)
   │  typed IPC via preload
Main (Electron)
   ├─ ChatService            the single-chat turn and tool loop
   ├─ MultiAgentRunCoordinator
   │     └─ Python sidecar   plans, reasons, emits AgentEvents
   ├─ fsWorker (forked)      sandboxed file ops
   ├─ sandbox policy host    forked per network policy
   └─ shell backends         VM (libkrun) or Seatbelt
```

The sidecar **never** gets a shell or an MCP transport. Electron is the sole authority
for tools, permissions, persistence and UI. Every run ends with exactly one terminal
event (`task_complete` / `task_failed`), synthesised in the coordinator if the sidecar
dies.

### One chat turn

```
useChat → IPC chat:send → ChatService.send
  ├─ BASE_SYSTEM_PROMPT (SystemPromptService.ts)
  ├─ project context (ProjectContextService: CLAUDE.md / AGENTS.md per root)
  ├─ skills index (only skills whose required tools are offered this turn)
  ├─ shell system part (only when the shell is offered)
  ├─ RAG context
  └─ history + user message
→ providerEndpoint.chatEndpoint(provider) → SSE
→ LineFramer / streamPolicy → IPC chat:streamChunk → signals → render
```

Every request gets its own `AbortController` linked to the turn's controller, so an
internal abort (text tool call, repetition detector, idle timer) ends one request, not
the whole turn.

**Agent turns** (file or shell tools offered) end with a transcript of every call (real
arguments, exact results) in `chat_messages.transcript`, replayed as is next turn. Older
results are stubbed only above 60 % of the window (`contextPolicy.ts`, shared with the
sidecar); the last 3 rounds never. A mid-stream failure is resent up to 2 times.

### Chat list — `ChatArea.tsx` (`specs/chat-renderer-rebuild.md`)

Flat rows (`lib/chatRows.ts`, one `chatRows` computed) windowed in normal flow; heights in a per-chat `RowHeightCache`;
`scrollController` is the only scroll writer. Expansion lives in `lib/uiState.ts`, not in components. Motion is
`useMotionBody` (WAAPI); collapsed bodies are not in the DOM. Gates: `smoke:chat-scroll -- --parity`, `smoke:shell-motion`.

### Loop budgets — `src/main/services/streamPolicy.ts`

| Constant | Value | Meaning |
|---|---|---|
| `MAX_TOOL_ROUNDS` | 30 | tools-off turns: tool rounds, all tools together |
| agent round limit | 100 | agent turns; Settings → Provider → Agent limits: 10..200 or Unlimited, plus an OpenRouter spend cap |
| `MAX_IDENTICAL_CALLS` | 2 | tools-off; agent turns use `RepeatMemory` (cleared by a write; shell exempt) |
| no progress | 3 / 6 | `progressGuard.ts`: a note after 3 rounds with nothing new, pause after 6 |
| `MAX_FS_CALLS_PER_AGENT` | 80 | `FsToolService.ts:37` |
| `MAX_SEARCH_LOOPS` | from settings | web search only; only Brave counts |

At a cap a tools-off turn forces a final answer (`capHit`). An agent turn pauses
(`step_limit`, `no_progress`, `spend_cap`) with no extra request and a Continue button.

---

## 6. TOOL SURFACE

Nine file tools, eight shell tools plus `git_commit`, search, fetch, stock, skills, MCP. That is the
whole surface. **There is no `run_python` tool.**

| Tool | Notes |
|---|---|
| `fs_request_access` | ask for one folder; denial is final for the chat |
| `fs_list` `fs_glob` `fs_grep` `fs_read` | read side; `fs_read` is numbered lines |
| `fs_edit` | exact string, must match once unless `replace_all` |
| `fs_write` | create, or overwrite a file already read |
| `fs_move` `fs_delete` | files only; move never overwrites (case-only renames work); single-chat delete always asks |
| `bash` | persistent session in a sandbox; `background` when jobs are on |
| `bash_output` `bash_kill` | job control |
| `bash_request_network` | ask for host names, per chat or per agent |
| `pty_start` `pty_write` `pty_read` `pty_close` | only when `shellPty` is on |
| `git_commit` | single chat only; host-side commit, dialog every time (bypass-all excepted) |
| `web_search` | Brave or Exa; a `lite` variant for MTPLX |
| `web_fetch` | public http/https only; refuses loopback, private, CGNAT, link-local; no credentials in the URL |
| `get_ticker_price` `get_stock_chart` | |
| `load_skill` `skill_scan` | skills framework |
| MCP tools | deferred above a token threshold; `load_tools` makes them callable |

MCP deferral (`toolDeferral.ts`): above the threshold the schemas are not sent, the
system prompt gets a name-only index, and the model calls `load_tools`.

---

## 7. FILE ACCESS MODEL

`src/main/services/fs/`:

- **`FsGrantStore`** — which folders this chat may touch, read or write.
- **`FsReadLedger`** — read-before-edit. `fs_edit` on a file not read is refused.
- **`pathPolicy`** — resolves and confines. Control files are never written by an
  agent: git config, git hooks, Claude Code project settings.
- **`FsChangeJournal`** — pre-image blobs + `journal.jsonl` in
  `<userData>/fs-journal/<chatId>/<runId>/`. 14-day retention, 200 MB/run cap. Fails
  closed: if the journal cannot be written, the edit is refused before the file is
  touched.
- **`fsWorker`** — forked and sandboxed; the only thing that touches user files.
- **`ProjectContextService`** — reads `CLAUDE.md`, else `AGENTS.md`, directly in each
  granted root, in grant order. **24,000 character cap across all roots.** That cap is
  why this file must stay short.

### ⚠️ Known asymmetry — single-chat file writes are not journaled

A worker's writes are journaled; a single chat's `fs_*` writes have **no undo**, while its
shell changes do ("Changes made by commands"). Closing this is the highest-value small
change in the repo.

---

## 8. AGENT SHELL

`src/main/services/shell/`. Off by default.

**Backends:** `VmShellBackend` (libkrun microVM, the default), `SeatbeltShellBackend`
(this Mac), `FakeShellBackend` (tests).

**Settings** (`ShellToolingSettings`, `src/shared/agentTools.ts`):

| Setting | Default |
|---|---|
| `shell` | `false` |
| `shellIsolation` | `'vm'` |
| `shellApproval` | `'ask'` (`ask-unless-safe`, `auto-in-sandbox`) |
| `shellNetwork` | `'none'` (`registries`, `custom`, `public`) |
| `shellCpus` / `shellMemoryMb` | `2` / `'auto'` (1536 agent, 2048 chat) |
| `shellTimeoutMs` | `120000` |
| `shellMaxJobs` / `shellPty` | `4` / `false` |
| `shellApplyGate` | 20 files deleted, 5 %, 500 changed |
| `shellGuestOnlyPaths` | `node_modules`, `.venv`, `__pycache__`, `.tox`, `target`, `.gradle`, `.next/cache` |

`auto-in-sandbox` is refused outside the VM and falls back to asking — it never
silently runs.

**Git (v3).** Git writes (`commit`, `add`, `checkout`, …) are refused before they run,
whatever the rules or mode (`git branch` with only `--show-current`, `--list`, `-a`, `-r`,
`-v` is a read; a refused compound says nothing ran and names the part); the VM mounts each copy's `.git` read-only; apply never
writes inside any `.git`; Seatbelt denies writes to all of `.git`. Commits are made on
the host by `GitCommitService` (`src/main/services/git/`, loaded lazily): `git_commit`
in a chat, **Commit…** in a run's changes panel; hooks, fsmonitor and filters off,
exact paths only, never push. Workers cannot commit.

**Staging and apply-back:** each granted root is copied into the guest, commands run
against the copy, then changes are applied back through `applyGate`. Guest-only paths
never cross the boundary in either direction. In an ask-first folder a command's changes
go through the apply dialog (Decline resets the copy); while a copy differs from the real
folder every result starts with the drift line. Every result carries `reachedDisk` (one
outcome per changed path); anything not saved puts a banner on the **first** line,
and a refused, failed or declined change is a tool error (`isError`; for workers the
sidecar's `toolError`, never "denied"). The prompt's FILES AND THE SHELL block maps
each folder to what each tool does there. Still: confirm a saved file with `fs_read`.
stdout and stderr are one stream (`2>&1` in the framing); do not split them.

### ⚠️ `rawFs` is load-bearing

Electron's `fs` treats any `*.asar` file as a directory. This repo contains
`dist/…/app.asar`, so staging threw `Invalid package` in the packaged app while every
test passed under plain Node. Any shell code that walks, copies, applies or deletes
inside user folders must use **`rawFs`** (`original-fs` under Electron, plain `fs`
elsewhere). A test keeps those five modules off `fs`. Do not "tidy" this away.

---

## 9. MULTI-AGENT

`MultiAgentRunCoordinator.ts` (716 lines) + `MultiAgentSidecarManager.ts` +
`multiAgentRuntime.ts` (process-wide handle, created in `index.ts`).

- **Model roles:** `orchestrator`, `worker`, `reflection`, `synthesizer`. Config keys:
  `planner`, `worker`, `judge`, `synthesizer`.
- **Plans are a dependency graph** (`dependsOn`). A step starts as soon as its
  dependencies pass, up to the agent cap. The planner gets one correction if it returns
  a pure chain.
- **Reflection is a real gate.** The reviewer sees tool evidence and a rubric. Empty,
  very short or refusal-only answers fail without a model call. An unusable verdict is
  "gate unavailable" — a failure, never a pass.
- **Worker round limit** 10..200, default 100 (a saved 12 is migrated once).
- **Planner** reads first (4 read tools, 12 rounds; Electron refuses others for agent
  `planner`), cap 16,000, one checklist correction; a cut-off reply is re-asked; a missing
  `writes` path not in `creates` gets the write correction. `commit: {message}` opens
  the run's Commit… dialog prefilled at run end. Workers never commit.
- **Retries:** transient failures ×3; a failed step spares dependants with another passing
  dependency; the answer ends "Not changed: …".
- **Reviewer** sees what a step with `writes` changed; changed nothing and named nothing
  fails without a model call.
- **Sidecar reliability:** sandboxed to openrouter.ai + loopback, per-launch auth
  token, 10 s health check, restart with backoff, exits on stdin EOF so it cannot
  outlive Electron.

---

## 10. SKILLS

`src/main/services/skills/`. Format is `SKILL.md`: YAML frontmatter + markdown body,
parsed with js-yaml `CORE_SCHEMA` (no custom tags, no timestamps).

- **Screener** has three layers: `rules`, `jev`, `llm`. Risk tiers: `builtin`, `low`,
  `moderate`, `elevated`, `high`, `review`, `unscanned`. Trust: `quarantined`, `ready`,
  `override`.
- **Serious checks** force review (list: the screener's check ids in `skills/`).
- Triggers: `slash` (`/name`), `auto`, `model`.
- `.claude/skills/e2e-smoke/SKILL.md` is a working example (drives the app over CDP).

---

## 11. RAG (v2 — sqlite-vec, not hnswlib)

`src/main/services/rag/`: `RagChunker`, `RagIngestionService`, `RagRetrievalService`,
`RagVectorStore`, `RerankerService`, `sqliteVecLoader`, `RagEvalService`.

Vectors live in a **`chunks_vec` sqlite-vec virtual table** in the same better-sqlite3
database. `sqlite-vec` is loaded as an extension before migration.

**`VectorStoreService.ts` is dead code** (`hnswlib-node` via ESM import: `HierarchicalNSW`
was `undefined`, no vector was ever stored). Do not resurrect it or add to it.

Full document text is also stored in `documents.content`, so retrieval works even if
the vector table is unavailable.

---

## 12. UI AESTHETIC (NON-NEGOTIABLE)

**No white backgrounds. Ever. No light mode.**

Real palette from `tailwind.config`:

```
background   DEFAULT #0f0f0f   secondary #141414   tertiary #1a1a1a   elevated #1f1f1f
surface      DEFAULT #1c1c1c   hover #242424       active #2a2a2a      border #2d2d2d
accent       500 #dc2626  600 #b91c1c  700 #991b1b  900 #8b0000  950 #450a0a
content      primary #f5f5f5
ma-*         bg #0a0a0a  bg1 #0e0e0e  bg2 #131313  bg3 #191919
             text #ebebeb  soft #cfcfcf  mute #8b8b8b  dim #5a5a5a
             red #e53935  redtext #ff7571  ok #43cf8f  amber #e2a93b
```

- Glow: `box-shadow: 0 0 12px rgba(220, 38, 38, 0.3)`.
- Scrollbars: thin, dark, webkit-styled (`#2a2a2a` thumb).
- Fonts: system stack. No external font imports.
- `color-scheme: dark` on `:root` so native popups render dark.
- User messages: `bg-red-950/30` with a red-tinted border. Assistant: no bubble,
  left-aligned, full width. Thinking: collapsed accordion, dimmed.

---

## 13. PACKAGING

Config lives in the `build` block of `package.json` — there is no
`electron-builder.config.js` and no `afterPack` script.

- `dmg` / `arm64`; `asarUnpack`: the native modules of §3 plus the microsandbox packages
  (see the block); `resources/python` → `python`; inherited entitlements: hypervisor.
- `npm run package` builds, then electron-builder with `scripts/codesign-retry` on `PATH`.

Rules:
- After any native-module install: `electron-builder install-app-deps`.
- `app.getPath('userData')` for DB, journal and VM paths (never `__dirname`); logs: `'logs'`.
- **Test the packaged `.dmg`, not just dev.** Native modules, asar paths and the VM SDK
  all behave differently there. `npm run smoke:packaged-vm` exists for this.
- The VM SDK loads from `app.asar.unpacked`; inside the asar it finds no `libkrunfw`.

---

## 14. TESTING & GATES

| Command | What |
|---|---|
| `npm test` | `npm rebuild better-sqlite3 && vitest run` — also the husky pre-commit hook |
| `npm run typecheck` | `tsc` on `tsconfig.json` + `tsconfig.node.json` |
| `npm run test:faults` | fault harness + HITL chat faults |
| `npm run smoke:packaged-vm` | packaged VM boot |
| `npm run test:sidecar:setup` | create the Python venv |

338 test files. Vitest 4, `isolate: true`, `.ts` → node, `.tsx` → jsdom.

**Known standing state:** main-process `typecheck` is clean; the **renderer tsc has 64
pre-existing errors** (`tsconfig.web.json`). Do not report those as regressions, and do
not "fix" them in an unrelated change.

`npm test` rebuilds `better-sqlite3` for Node, `npm run dev` for Electron (~20 s each
switch; expected).

---

## 15. DIAGNOSTICS

Electron swallows stdout in the packaged app. To see logs, launch from Terminal:

```bash
/Applications/"Desktop Intelligence.app"/Contents/MacOS/"Desktop Intelligence"
```

**The real debug path is `ObservabilityService`** (Settings → Debug, off by default).
When on, each multi-agent run gets a folder: every model request and raw response, every
tool call, and `run.md`. A single chat logs every request of a turn and its loop events.
Keys and MCP credentials are stripped; a test checks it.

---

## 16. KNOWN STATE (verified, not aspirational)

Recorded so the next session does not re-derive it or mistake it for a bug:

- A ```` ```python ```` block only runs when `isPlottingPython()` (matplotlib); stdout is discarded.
- **No `apply_patch`, no `fs_outline`, no `update_plan`.** Multi-file edits are N
  sequential `fs_edit` calls, each a full model round.
- **Agent shell v3 and agent reliability are in** (`specs/research/*-closeout.md`).
- **`AGENTS.md` is a one-line pointer to this file.** Keep it that way.
- **`fs_read` refuses binary files** and caps at 20 MB; `fs_grep` skips files over 2 MB.
  Perf traces (26–35 MB) cannot be read with the file tools.
- **Dev build and installed app share `~/.di-vm`** but use different data folders, so
  whichever sets up second is refused with "not the app's link".

---

## 17. WORKING PRINCIPLES

1. **Read the file before editing it.** State what you found.
2. **Trace the whole path** from the click to the provider's payload; find the actual point.
3. **Fix one thing at a time.** No refactors inside a bug fix, no features inside a
   refactor.
4. **Show the diff and the reasoning before applying.** Apply when the logic holds.
5. **Append a `progress.md` row and bump the version.** Mandatory.
6. **Test the packaged app** for anything touching native modules, asar, IPC or the VM.
7. **Never assume it works because the code looks right.** Verify with output (§11).
8. **Preserve the aesthetic.** §12.
9. **Respect the frozen stack.** Flag any new dependency and get approval.
10. **When in doubt, ask.** 30 seconds beats 30 minutes of wrong work. Under a `/goal`,
    follow the goal's stop conditions instead of asking.
11. **Never use git worktrees.** §0.

---

## 18. FILE MAP

```
src/main/
  index.ts           app entry, window, IPC registration, coordinator wiring
  ipc/ managers/     handlers; LMS, MTPLX and connection daemons
  services/
    ChatService.ts (3831)   the turn, the tool loop, streaming
    SystemPromptService.ts  BASE_SYSTEM_PROMPT
    streamPolicy.ts         round caps, end reasons
    providerEndpoint.ts     every endpoint, base URL and header
    MultiAgentRunCoordinator.ts (716), MultiAgentSidecarManager.ts, ObservabilityService.ts
    fs/  shell/  sandbox/  rag/  skills/  search/  web/
src/shared/            types.ts (IPC_CHANNELS, BackendProvider), agentTools, agentEvents, fsAccess
src/renderer/src/
  store/ signals/ hooks/ (useChat, useMultiAgentRun)
  components/chat|layout|settings/   gallery/ (shellGallery etc.: visual work without a run)
scripts/e2e/di.mjs     CDP driver for the real app
specs/                 specs + specs/research (decisions live here)
```

---

*Last updated: 2026-12-08 | Version: 3.4.171 | Maintained by: the agent — update this on every session*
