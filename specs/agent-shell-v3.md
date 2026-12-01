# Agent shell v3: honest results, safe git, clear routing, and the new shell block (single chat and multi-agent)

**Status:** written 2026-12-01 from the code at version 3.4.94 (the working tree also holds the uncommitted CLAUDE.md rewrite at 3.4.95, progress row 573). Decisions below are made; the user changes any of them *before* running the goal, not during. Extends `specs/agent-shell-and-parity.md` (v2); v2 stays in force wherever this spec is silent.
**Read first:** `CLAUDE.md`, `progress.md` (last 20 rows; rows 569 to 573 matter most), `specs/agent-shell-and-parity.md` (decisions D1 to D20, sections 3.2, 3.3, 3.4, 3.6, 3.9, 5, 6 and 10), `specs/research/agent-shell-closeout.md`, `specs/research/shell-v3-goal-state.md`, `specs/designs/agent-shell-v3-mockups.html` (open it; screens 1 to 3 are approved, screen 4 is not yet), `src/main/services/shell/` (all of it), `src/renderer/src/components/chat/{ShellToolBlock,ToolCallNotification,AgentFocusView,ClaimsDrawer,FsRunChangesPanel,MessageBubble}.tsx`, `src/renderer/src/lib/shellResult.ts`, `src/renderer/src/styles/globals.css` (`.accordion-body`, reduced-motion rules), `resources/python/multi_agent_sidecar.py` (`worker_shell`, `tool_round_limit`, the tool loop around `tool_done`) and `resources/python/test_shell_sidecar.py`.
**Rules:** TDD (failing test first, every time, see it fail for the right reason). **No new dependencies.** No keyword or regex heuristics for semantic decisions; the command grammar parser from v2 is the only way commands are read. Every path decision goes through `pathPolicy.ts`; every grant through `FsGrantStore`; the spawn spec only in `shellPolicy.ts`. Fail closed. **With the shell setting off, nothing changes** (section 6). The repository is public: no personal machine details (usernames, home folder names, hostnames) in specs, tests, fixtures, docs or screenshots; use `/Users/you/...`. Never use git worktrees. Commit without pushing.

## Why this exists

On 2026-12-01 the user asked Desktop Intelligence to rewrite `CLAUDE.md`. Four things went wrong at once, in one conversation (transcript kept by the user; the evidence below is quoted from it):

1. **The turn ran out of rounds while reading.** All 30 tool steps went on reading and listing; the model then pasted the finished file and a commit message into chat instead of writing them. The user: "you have both file system and shell tooling and you still couldn't write this?"
2. **The shell said success while nothing reached disk.** `git commit` ran in the sandbox copy and printed a new hash. Apply-back refused the write, and the only trace was a bracket note *after* an `exit 0`: `not applied: 5 files in /Users/you/desktop-intelligence (read-only)`. The model trusted the sandbox's `git log` and told the user twice "the commit is real" (it was not), plus a false "38 commits ahead of origin".
3. **Two write paths with different truths.** `fs_*` writes the real folder directly; shell writes are staged and applied. For the same folder, `fs_edit` worked and the shell's writes (including a 1.07 MB `progress.md`) were dropped. The model discovered this by probing, three turns late.
4. **No routing guidance.** The model had no rule for when to use the shell and when the file tools. The base system prompt even says "Never use shell access to run Python" (an exception clause aside) and "You do not need a shell"; the tool descriptions do not mention each other.

Two more facts from the same session: the shell block is a giant always-open box (command and output together, up to 420 px high), and the guest had no `node_modules`, so `npm test` could not run there (`vitest: not found`, husky failed with 127, the model used `--no-verify`).

The user's requirements for v3: a new collapsed-by-default shell block with command and output separate, expanding in place and into a pane (mockups approved 2026-12-01); the sandbox failures fixed; clear shell-vs-filesystem routing; **all of it applies to multi-agent runs too** (user, 2026-12-01).

## Decisions (made 2026-12-01)

| # | Decision | Why |
|---|---|---|
| V1 | **Apply outcome is part of the result and comes first.** Every shell result carries a structured `reachedDisk` (per root: `saved`, `none`, `direct`, with per-path reasons). When anything the command changed did not reach the user's folder, the model-visible text **starts** with a one-paragraph banner, before the command output. | The only warning was a footnote after `exit 0`. The model reads the top. |
| V2 | **Two kinds of "not saved", two behaviours.** (a) *Policy*: the root is never applied by design (read-only grant, `askBeforeEdit`, or the path is outside a worker step's write set). The command **succeeds**, and the banner says plainly that nothing was written to the folder and which tool to use instead. Builds and tests legitimately write caches into a private copy, so this is not an error. (b) *Refused or failed*: a blocked name, a control file, a size limit, a failed apply, the apply gate denied or declined. The result is a **tool error** (`isError`), and the banner names each path and reason. | v2 D5 deliberately lets a private copy be written so tests and builds work; making every such write an error would make `npm test` look broken. Errors are for things the model asked for and did not get. |
| V3 | **No read-only mount.** v2's writable private copy stays. (Considered and rejected: EROFS on read-only roots. It would break verification runs that write caches or outputs, which is the point of the shell.) | See V2. Loud reporting replaces silent dropping. |
| V4 | **The guest never changes the user's git history.** (a) Git write subcommands (`add`, `commit`, `checkout`, `switch`, `restore`, `reset`, `merge`, `rebase`, `stash`, `tag`, `branch` with arguments, `cherry-pick`, `am`, `apply`, `clean`, `rm`, `mv`, `pull`, `push`, `fetch`, `remote`, `config`, `worktree`, `gc`, `prune`, `update-ref`, `init`, `clone`) are **refused before they run**, with the reason and the right path (V5). (b) Defence in depth: the guest's `.git` is made read-only (preferred: a nested read-only mount, spike S1) or, if the engine cannot nest mounts, **re-synced from the host after every command** so a commit made through `sh -c` or a script never leaves a phantom HEAD in the guest. (c) `GIT_OPTIONAL_LOCKS=0` in the guest so `git status` needs no write. (d) If a command changed anything under the guest's `.git` anyway, the result starts with `[git ran on the sandbox copy; your repository is unchanged]`. | The phantom commit was the most damaging part of the incident. Control files stay filtered at apply (v2 D18); this adds the missing "say so" and "refuse early". |
| V5 | **Commits are made by the host, never by the guest.** One `GitCommitService` (main process) runs `git` with `execFile` (no shell), `-c core.hooksPath=<an empty folder>`, `-c core.fsmonitor=false`, `-c commit.gpgsign=false`, `--no-verify`, `--no-optional-locks` where it applies, a scrubbed environment, and only: `git add -- <paths>` then `git commit --only -m <message> -- <paths>`. Never `-a`, never amend, never push, never touches other staged files, never changes branches. Paths must be changes that reached the user's folder through apply or `fs_*` in **this** chat or run (the journal). It needs the user's own `user.name` and `user.email`; if missing it fails with a plain message and invents nothing. Result returns the host's `git rev-parse HEAD`. **Single chat:** a `git_commit` tool; the user approves every call in a dialog (message, file list, branch, "hooks are not run"); auto modes and rules never approve it; only the per-chat bypass-all does. **Multi-agent:** workers never commit and have no commit tool; the run's changes panel gets a **Commit…** button over the same service. | Hooks and repository config are code that would run on the host with the user's identity; the app does not run repository scripts on the Mac. The test gate husky provides is not lost silently: the dialog and the result say hooks were not run, and the routing text tells the agent to run the test command in the shell first. |
| V6 | **Workspace map.** A pure function turns the shell policy into one line per root, telling the model what each tool does there (saved / sandbox copy only / read-only for the shell / limited to the step's write set), and capability facts (for example `node_modules: not in the sandbox, npm test and vitest cannot run here`). It appears in the shell prompt block and at the top of the first `bash` result of a scope. | The model had to discover by probing that shell writes were dropped and that tests could not run. |
| V7 | **Routing rules in the prompt, both surfaces.** One block (text in 3.4), added only when the shell is offered: read with either; **change files with `fs_edit` / `fs_write` unless the map says the shell saves there**; run things with the shell; a change counts only when the result says it was saved or `fs_read` shows it; commit with `git_commit` or leave it to the user; write the deliverable before two thirds of the rounds are gone. The block states that it replaces the base prompt's older advice about shell use for Python and Node inside a project folder. Tool descriptions of `bash`, `fs_edit`, `fs_write` and `git_commit` cross-reference each other. | One rule in one place beats five hints. Shell-off prompts stay byte-identical (section 6). |
| V8 | **Round-budget notice, cap unchanged.** At 70 % of the round cap and again at cap minus 2, the next tool result gets one trailing line: `[round 21 of 30: if you still have to write a file or finish, do it now]`. Both surfaces. The cap (D10) does not change. | Raising 12 to 30 treated the symptom; the model needs to see the budget. |
| V9 | **No claim without proof.** Structurally: `git_commit` returns the host HEAD; shell results carry `reachedDisk`. In the prompt (V7): never say something was committed, saved or applied unless a result says so. | The false "committed" and "38 commits ahead" claims. |
| V10 | **One `ShellBlock` component for single chat and multi-agent.** It replaces `ShellToolBlock`; the multi-agent `ToolCard` (focus view timeline and "Tool calls" tab) renders it for shell tools. Collapsed by default in every state, including running; one line like the search block; expands in place into separate **Command** and **Output** sections (caps about 6 and 12 lines, each scrolls inside itself); "Open in pane" opens the full view. Consecutive successful commands group as "Ran N commands". Mockup: `specs/designs/agent-shell-v3-mockups.html`. | User's brief and approved mockups. |
| V11 | **The pane is a right-hand drawer built like `ClaimsDrawer`** (fixed, overlay, slides in), 520 px, so nothing reflows. The mockup shows the chat narrowed beside it only for clarity. One pane at a time, mounted once above both the chat and the multi-agent view. | The app already has this pattern, in both views' layers; a split layout would reflow the chat and the focus view. |
| V12 | **Motion (required).** Expand and collapse animate **height and opacity together, 280 ms, `cubic-bezier(0.4, 0, 0.2, 1)`**, using the existing `.accordion-body` technique (grid rows `0fr` to `1fr`, opacity 0 to 1 over 220 ms); the body stays mounted until the close finishes (about 300 ms, as `ToolCallNotification` does). The chevron turns 90 degrees in 150 ms. Group rows ("Ran N commands") use the same animation. The pane slides 16 px and fades in over 180 ms (`ma-slide-in`) and out over 140 ms. Status chips cross-fade in 120 ms when a block goes from running to done. Streaming output has no per-line animation; it follows the bottom unless the user has scrolled up. **With `prefers-reduced-motion: reduce`, every duration is 0** (the same media-query pattern as `globals.css`). One shared hook, `useAccordion`. | User, 2026-12-01: specify animating expand and collapse. |
| V13 | **Multi-agent result transport.** The sidecar event schema stays as it is (`tool_start` and `tool_done` carry previews only). The main process, which already runs every worker shell call, sends the **structured view** of each call (command, description, isolation, exit, duration, capped output, `reachedDisk`, notes) to the renderer over a new IPC channel keyed by `(runId, agentId, callId)` and keeps it in a capped per-run store on disk (user data folder, 2 MB ring per run) so a finished or resumed run still shows it. The renderer joins by `callId`; without a view it falls back to today's preview card. | Previews are cut for the model's context; the UI needs the whole command and output, and `tool_done` must not grow. |
| V14 | **Multi-agent behaviour parity.** The same service runs worker and chat calls, so V1, V2, V4 and V6 apply to both by construction; the extra work is: the worker bridge today returns `approved: r.ok`, which the sidecar renders as "Tool request denied", so a refusal or failure must travel as a **tool error**, not a denial (`isError`, using the sidecar's existing `tool_error` path); the worker SHELL paragraph gets the workspace map, the routing rules and the round notice; plan write sets are reported by path in the banner. | Without this the multi-agent model would read "denied by user" for a size limit. |
| V15 | **Seatbelt profile.** Writes go to the real folder directly (v1 3.6B), so `reachedDisk` is `direct` for writable roots and the kernel denies the rest; the git write refusal (V4a) applies as well, because a kernel `Operation not permitted` on `.git` is unreadable to the model. | One behaviour on both profiles. |
| V16 | **Deferred, not in this goal:** `apply_patch`; journaling and undo for single-chat `fs_edit` / `fs_write` (the safe path has no undo, the risky path has; recorded in CLAUDE.md "Known state", its own spec); running repository hooks or the test gate inside the VM before a commit; `node_modules` and network in the guest (v2's open limitation; V6 only tells the model); worker commits; a split (non-overlay) pane layout; push, amend and branch operations through the app. | Each needs its own decision. |

## 0. Facts the design depends on (the first unit re-verifies each)

- `ShellService.apply` (`ShellService.ts`) builds the apply outcome as bracket lines appended to the text (`[applied to ...]`, `[not applied: ...]`, `[refused: ...]`); `ShellRunResult` has `applied` and `refused` but no per-path "did not reach disk" record, and nothing orders the banner before the output.
- D6 (v2): a root that is read-only, or has `askBeforeEdit`, is never applied back. **Which of these the user's folder was in the incident is not known** (the note said "read-only" although `fs_edit` worked there, which fits `askBeforeEdit` or a root the shell scope treats as not-applied). Unit W1 reproduces it and records the cause.
- `.git` handling: control files are filtered at apply (v2 D18), so guest commits are dropped; `GIT_SAFE` in `shellRules.ts` only decides what may auto-run, it does not stop a guest `git commit`.
- The `bash` tool description says changes are applied back "except git configuration, hooks, secrets and files you may not edit"; the model read `.git` objects and refs as applied.
- Worker bridge: `createWorkerShellBridge` returns `{ approved: r.ok, text }` (`workerShellTools.ts`); the sidecar turns `approved == False` into "Tool request denied: ..." (`multi_agent_sidecar.py`, near the `tool_done` emit).
- Base prompt (`SystemPromptService.ts`, about lines 47 and 108) tells the model no shell is needed and not to use the shell for Python; the single-chat prompt has no shell block at all; only the sidecar has a SHELL paragraph (`worker_shell`).
- UI: `ShellToolBlock.tsx` (87 lines) is used only by `MessageBubble`; multi-agent tool calls render in `ToolCard` (`AgentFocusView.tsx`) from `tool_start` / `tool_done` previews.
- `.accordion-body` and the 300 ms mounted-after-close pattern already exist (`globals.css`, `ToolCallNotification.tsx`); `ClaimsDrawer` is the drawer pattern (`ma-slide-in_180ms_ease-out`).

## 1. Goals and non-goals

**Goals.** A shell result never claims success for work that did not reach the user's folder. The agent cannot create a commit that exists only in the sandbox, and can make a real one only with the user's approval. The agent knows, per folder, which tool changes what. The shell block is quiet by default and complete on demand. Everything holds in single chat and in multi-agent runs.
**Non-goals.** See V16. No change to isolation, network policy, approval modes, rules semantics, the apply gate thresholds, or the VM boundary. No weakening of any v2 section 5 row.

## 2. Research (what each choice borrows)

- Claude Code and Codex both keep file edits and command execution as separate tools with separate approvals, and show tool calls collapsed with expansion on demand; v3 keeps the file tools as the way to change files and makes the shell's file effects explicit.
- Read the current pages before implementing (behaviour changes): Claude Code tool permissions and Git guidance (`https://code.claude.com/docs/en/permissions`), Codex approvals (`https://developers.openai.com/codex/agent-approvals-security`).
- Git's own safety knobs: `core.hooksPath`, `core.fsmonitor`, `GIT_OPTIONAL_LOCKS` (git documentation, read the current pages).

## 3. Design

### 3.1 Result contract (V1, V2, V9, V14, V15)

```ts
type PathOutcome =
  | { path: string; outcome: 'saved'; kind: 'created' | 'modified' | 'deleted' }
  | { path: string; outcome: 'policy'; why: 'read-only-root' | 'ask-before-edit-root' | 'outside-write-set' | 'guest-only' }
  | { path: string; outcome: 'refused'; why: string }   // blocked name, control file, size limit, ...
  | { path: string; outcome: 'failed'; why: string }
  | { path: string; outcome: 'declined'; why: 'gate-denied' | 'gate-declined' }
type ReachedDisk = { root: string; mode: 'saved' | 'none' | 'direct'; paths: PathOutcome[] }[]
```

- **Exhaustive:** every path the command changed appears **exactly once** with an outcome and, unless `saved`, a reason. A property test (random mixes of created, modified, deleted, oversized, blocked and out-of-set paths) proves nothing is dropped silently.
- `ShellRunResult.reachedDisk` is the structure; `text` is built from it. The v2 bracket lines remain below the output for people and existing parsers.
- **Banner** (first line of `text` when any path is not `saved`). Exact forms (tests assert them):
  - policy only: `[Nothing was written to your folder: <root> is <read-only | one you edit with fs_edit, which asks you first | outside this step's write set>. N files changed in the sandbox copy only. Use fs_edit or fs_write to change files there.]`
  - refused, failed or declined: `[N changes were NOT saved to your folder: <path> (<reason>), ... Fix the cause or use fs_edit.]` and `isError` is true.
  - guest git: `[git ran on the sandbox copy; your repository is unchanged. Commits are made with git_commit.]` (multi-agent wording: `...; the user commits from the run's changes panel.`)
- `ShellCallResult` gains `isError?: boolean`. Single chat: an `isError` result is shown as the block's `failed` state and sent to the model as a tool error. Multi-agent: the bridge returns `{ approved: true, text, isError }` and the sidecar's existing tool-error path produces `tool_done ok:false` with the banner text, never "Tool request denied".
- Seatbelt: `mode: 'direct'` for writable roots (no banner); roots the kernel denies report as today, plus V4a.

### 3.2 Workspace map (V6)

`describeWorkspace(policy, stageFacts)` returns one line per root and a list of capability notes. Line format (exact, tests assert it):

`/work/<name>: files <read and edit | read only | read, edits ask you first> | shell <changes are saved here | sandbox copy only, nothing is written back | limited to: <paths>>`

Capability notes (each only when true): `node_modules is not in the sandbox: npm test, vitest and tsc from node_modules cannot run here; ask the user to use "Run directly on the Mac" or run them yourself`; `network is off`; `background jobs are off`. `stageFacts` comes from the stage manifest (`package.json` present and `node_modules` absent, and so on); no guessing from file contents.

### 3.3 `.git` (V4)

- `shellRules.ts` gets a `GIT_WRITE` set beside `GIT_SAFE`; matching is on the parsed simple command's program and first non-option word. A refusal is a `deny` decision with a fixed message: `git <sub> is not run in the sandbox: it would not reach your repository. <Single chat: Use the git_commit tool. | Multi-agent: the user commits from the run's changes panel.>` It cannot be overridden by rules or modes. Commands the parser does not accept are never auto-allowed (v2 D16), and V4b covers what slips through (`sh -c`, scripts).
- Spike S1 decides V4b: can the VM engine nest a read-only mount for `<root>/.git` inside the writable root copy? If yes, use it (a guest `git commit` then fails by itself). If not, after every command the stage layer restores the guest's `.git` control paths (`HEAD`, `index`, `refs/`, `packed-refs`, `config`, `hooks/`, `logs/`) from the host and removes guest-only objects; budget in section 7. Both variants share the same tests (Y8, Y9).
- Guest `git status` accuracy: spike S2 checks that clone mtimes and inodes do not make every file look modified; if they do, set `core.trustctime=false` and `core.checkstat=minimal` through `GIT_CONFIG_COUNT` environment entries in the guest only.

### 3.4 Routing block (V7), single chat (model-facing text; tests assert the rule sentences)

```
FILES AND THE SHELL
Folders you can use, and what each tool does there:
<workspace map>
- Read or search: fs_read, fs_grep, fs_list, or the shell when one command replaces several reads (rg, wc, jq, sed -n).
- Change a file: fs_edit or fs_write. Change files with the shell only in a folder whose line says shell changes are saved, and check that the result says they were.
- Run something (tests, typecheck, build, scripts, git status, git diff, git log): the shell. It works on a private copy; its output describes that copy.
- A change or a commit exists only when a result says it was saved, or fs_read shows it. Never say something was committed or saved because a shell command printed it. Commit with git_commit; the shell cannot commit.
- Write the file you were asked for before about two thirds of your tool rounds are gone; do not read for the whole budget.
- This block replaces any earlier advice not to use the shell, or to use only code blocks for Python, inside a project folder.
```

Worker variant (sidecar `worker_shell`): the same rules with "Change a file: fs_edit or fs_write for paths in your write set" and "You cannot commit; the user commits from the run's changes panel". The planner paragraph keeps its current content.

### 3.5 `GitCommitService` and `git_commit` (V5)

- Input `{ paths: string[]; message: string }`. Paths are resolved through `pathPolicy.ts` and must be in the change journal of this chat or run (`FsChangeJournal`, shell and `fs_*` entries). The message is the model's (single chat) or the user's (run panel); never empty.
- Environment: only `PATH`, `HOME`, `LANG`, `GIT_CONFIG_NOSYSTEM=1`; no `GIT_*` from the app's environment; `GIT_TERMINAL_PROMPT=0`. If the repository has an unmerged state (merge, rebase, cherry-pick in progress) the commit is refused.
- Result: `committed <short hash> on <branch>: N files; hooks not run; not pushed.` plus the host's `git rev-parse HEAD`. Errors are plain sentences.
- Dialog: `ShellPermissionDialog` gets a `git` kind (message, files, branch, the sentence "Git hooks are not run; nothing is pushed"). It is not auto-allowable: the rules engine has no rule form for it.

### 3.6 Round-budget notice (V8)

`streamPolicy.ts` already owns `MAX_TOOL_ROUNDS`. Add a pure `roundNotice(round, cap)` returning the text at 70 % and at cap minus 2, once each; `ChatService` appends it to the tool result (minimal diff); the sidecar does the same for workers using `tool_round_limit`.

### 3.7 Multi-agent transport (V13)

New IPC `SHELL_CALL_VIEW` (main to renderer) with `{ chatId, runId, agentId, callId, view }`, written by the worker bridge after each call; `SHELL_CALL_VIEWS` (renderer asks for a run's stored views when a run opens). Store: `<userData>/shell/views/<runId>.json`, a ring capped at 2 MB per run, written atomically; contains commands and capped output, so the same secret-scrubbing rules as the journal apply (never environment values). Cleaned with the run's other state.

### 3.8 UI (V10 to V12; mockup `agent-shell-v3-mockups.html`)

- **Header (collapsed):** terminal icon, action title (the model's `description`), one-line command preview, isolation chip, status chip (`exit N · time`, `running · job N`, `failed`, `changes not applied`, `not run`), chevron. Height equals the search block header (within 1 px). Failed: red left edge; not saved: amber.
- **Expanded:** Command section (copy; about 6 lines, scrolls) and Output section (copy; about 12 lines, scrolls; stderr in red; "N more lines, open in pane" when cut), then the footer (working folder, "Open in pane", for a changed command "Undo this command" as today). A not-saved banner (amber note) sits under the output.
- **Pane (drawer):** title, meta row (isolation, exit, time, approval), full command, All / stdout / stderr tabs, line numbers, find, wrap, the not-saved note, the per-file "Written to your folder" list from `reachedDisk`. Opens from "Open in pane" or from a collapsed block's header while a pane is open; Esc closes and returns focus to the header that opened it. Output over 2,000 lines is windowed.
- **Group row:** "Ran N commands · total time · show" for 2 or more consecutive successful, non-running blocks.
- **Multi-agent:** `ToolCard` renders `ShellBlock` for `builtin__bash` and the other shell tools from the stored view (V13); the run's changes panel (`FsRunChangesPanel`) shows `reachedDisk` per file with the agent that made it and a **Commit…** button (message prefilled from the run goal, editable, same dialog sentences as 3.5).
- **Motion:** V12, one `useAccordion` hook and the existing CSS classes; `prefers-reduced-motion` handled in CSS and in the hook.

## 4. Phases and units (Appendix A has the dependency table)

- **Phase A (W1 to W4):** reproduce, structured outcome, banner and errors, worker error path.
- **Phase B (W5 to W8):** workspace map, `.git` policy, `GitCommitService`, `git_commit`.
- **Phase C (W9 to W12):** routing prompts (both surfaces), round notice, observability.
- **Phase D (W13 to W19):** multi-agent view transport, motion hook, view model, `ShellBlock`, pane, multi-agent integration, run commit panel.
- **Phase E (W20 to W22):** copy sweep, incident replay and motion checks, close-out.

Gates after every unit: `npm test`, `npm run typecheck`, `npx tsc --noEmit -p tsconfig.web.json` (64 known renderer errors must not grow), `pytest resources/python` from the sidecar venv for Python changes, and the real-VM and real-Seatbelt tests for anything tagged `vm` or `integration`, run and passing on this Mac. Phase E also runs the packaged-build smoke test (`npm run package`, `npm run smoke:packaged-vm`).

## 5. Acceptance (every row is a test; the close-out reports each as pass, fail or `not run: blocked`)

Rows marked **both** run on the single-chat and the multi-agent (worker bridge) path; rows marked **vm** use the real VM; **seatbelt** use the real Seatbelt backend.

| # | Property | Test |
|---|---|---|
| Y1 | Nothing dropped silently (both, vm) | Property test: random mixes of created, modified, deleted, oversized (over the stage limit), blocked-name, control-file, outside-write-set and read-only-root paths; each changed path appears exactly once in `reachedDisk` with an outcome and, unless saved, a reason |
| Y2 | The incident, reproduced (both, vm) | A root treated as not-applied: `echo x >> progress.md` with a 1 MB file: the result starts with the policy banner, names the root and tells the model to use `fs_edit`; the command is not an error (V2) |
| Y3 | Refusals are errors (both, vm) | A blocked name, a size-limit drop, a failed apply and a declined gate each give `isError: true` and a banner naming path and reason; a denied gate and a declined gate are distinguishable |
| Y4 | Multi-agent error path (both) | pytest and vitest: a worker call with `isError` reaches the sidecar as a tool error; `tool_done` has `ok:false`; the model-visible text is the banner; the string "Tool request denied" never appears for it; a real denial still says so |
| Y5 | Banner first (both) | The banner is the first line of `text` whenever any path is not saved, and never present when everything was saved; Seatbelt writable roots have no banner |
| Y6 | Git writes refused up front (both, vm, seatbelt) | Each `GIT_WRITE` subcommand, alone and in `a && b`, gives the fixed refusal naming `git_commit` (chat) or the run panel (worker); `git status`, `diff`, `log`, `show`, `rev-parse`, `ls-files` run |
| Y7 | The host repository is never changed by the guest (vm, seatbelt) | Before and after hashes of the host `.git` (HEAD, refs, packed-refs, index, config, hooks, object count) are identical after `sh -c 'git commit ...'`, a script that writes `.git/HEAD`, `git update-ref`, and a hook planted in the guest's `.git/hooks` |
| Y8 | No phantom commit (vm) | After a guest-side commit that got past the refusal (via `sh -c`), the next command's `git log -1` shows the host's HEAD; the result of the committing command starts with the guest-git banner |
| Y9 | `git status` is honest (vm) | After staging a clean repo, guest `git status` reports no changes; after one `fs_edit`, it reports exactly that file; no write to `.git` is needed (`GIT_OPTIONAL_LOCKS=0`) |
| Y10 | `git_commit` is exact (both of the service's callers) | Commits exactly the listed paths; another staged file stays staged and uncommitted; the returned hash equals the host `rev-parse HEAD`; no push, no amend, no `-a`; branch unchanged; a path outside this chat or run's journal is refused; a path outside the repository is refused; no identity configured: plain error and no commit; an unmerged state: refused |
| Y11 | Repository code never runs (the commit service) | Canaries: a `pre-commit` hook, a `core.fsmonitor` command and a `.gitattributes` filter whose command is in `.git/config` each try to write a marker file; no marker exists after `git_commit` |
| Y12 | Approval is not skippable (chat) | `git_commit` always opens the dialog in `ask`, `ask-unless-safe` and `auto-in-sandbox`; allow rules and project files cannot approve it; per-chat bypass-all does; declining returns a plain refusal |
| Y13 | Workers never commit (multi-agent) | No commit tool in the worker schemas; a worker's `git commit` gets the worker refusal text; the run panel's **Commit…** commits only the run's journal paths through the same service, with the same canaries and approval sentence |
| Y14 | Workspace map exact (both) | The line format and capability notes of 3.2 for: saved, read-only, `askBeforeEdit`, step write set, `node_modules` absent, network off; absent entirely with the shell off |
| Y15 | Routing text (both) | Single chat: the block of 3.4 appears once when the shell is offered and never when it is not; worker: the sidecar paragraph has the worker variant; `bash`, `fs_edit`, `fs_write` and `git_commit` descriptions cross-reference each other; the tests assert the rule sentences |
| Y16 | Goldens (both) | Shell off: single-chat prompt and tool list, worker tool list, planner and worker prompts, and the `RunRequest` JSON are byte-identical to the v2 goldens; shell on: new goldens, reviewed in the progress row |
| Y17 | Round notice (both) | Exact text at 70 % and cap minus 2, once each, on the tool result; the cap is unchanged (30 with the shell, 12 without) |
| Y18 | Incident replay (both, vm, seatbelt) | A scripted provider repeats the incident: reads, a shell write to a not-applied root, `git commit` in the shell, a final claim. Results: policy banner; git refusal; after `git_commit` is approved the host HEAD moved and the scripted final message can read it; for the worker path, the same up to the refusal and the run panel commit |
| Y19 | Collapsed by default (UI) | Every state (done, failed, not saved, running, job, refused) renders collapsed; the header is one line; the status chip text for each state is exact |
| Y20 | Separate sections (UI) | Command and Output are separate DOM sections; the Command section never contains output text; caps and "N more lines" text exact; copy buttons copy exactly their section |
| Y21 | Motion (UI) | jsdom: `open` class, `aria-expanded`, body mounted until about 300 ms after collapse (fake timers); the CSS test finds the reduced-motion rules; the hook returns 0 durations under reduced motion. Real app (CDP, `scripts/e2e`): 100 ms after a click the body height is strictly between 0 and its final height, opening and closing; the pane's first frames are translated and partly transparent; with reduced motion emulated, the height is final in the first frame |
| Y22 | Pane (UI) | Opens from the block and from a collapsed header while open; one at a time; Esc closes and focus returns to the opener; All / stdout / stderr filter; line numbers; find; per-file list from `reachedDisk`; works from the chat and from the multi-agent focus view; output over 2,000 lines is windowed |
| Y23 | Grouping (UI) | 2 or more consecutive successful commands group; a failed, not-saved or running block breaks the group and stays visible; expanding the group animates |
| Y24 | Multi-agent block (UI, both) | A worker's shell call renders `ShellBlock` in the timeline and the Tool calls tab from the stored view; with no stored view it falls back to the preview card; a finished run reopened after a restart still shows the views; the store never exceeds 2 MB per run |
| Y25 | Run changes panel (UI) | Lists every path with `reachedDisk` outcome and agent; **Commit…** is disabled with a reason when nothing reached disk; the dialog text is exact |
| Y26 | Hygiene | No environment values or file contents in traces or the view store beyond the capped output; no personal machine details in any new file or fixture; no "DI" in new user-facing text |
| Y27 | No regression | The whole v2 section 5 suite and `npm run smoke:packaged-vm` pass; Seatbelt callers outside the shell behave identically |

### 5.1 Accepted trade-offs

- Policy-class "not saved" is a banner, not an error, because verification runs write caches into private copies (V2, V3).
- Commits skip repository hooks. The app never runs repository scripts on the Mac; the dialog and result say so (V5). The test gate before a commit stays the agent's job (routing text) until V16's deferred item.
- The pane is an overlay drawer, not a split (V11).

## 6. No-regression contract

- Shell off: single-chat tool list and system prompt, worker tool list, planner and worker prompts, and the `RunRequest` JSON are byte-identical to the v2 goldens; no VM module is imported; no `GitCommitService` code runs; the view store does not exist; startup time is unchanged.
- Shell on: only the intended text changes (banner, map, routing block, round notice, `git_commit`, worker paragraph), each reviewed as a golden diff.
- The existing `fs_*` tools, grants, journal, HITL layers, the apply gate thresholds, rules semantics, approval modes and every v2 security row keep their behaviour and tests. `ShellToolBlock`'s tests are ported, not deleted.

## 7. Budgets

- Apply report and banner construction: ≤ 5 ms median for 1,000 changed paths.
- `.git` guard: nested mount adds 0 ms per command; restore-after-command (if S1 forces it) ≤ 30 ms median when nothing changed, ≤ 120 ms with a changed index.
- Workspace map: ≤ 2 ms.
- `GitCommitService.commit` for 10 files: ≤ 400 ms excluding the user's wait.
- Block header render: 200 collapsed blocks mount in ≤ 150 ms (jsdom, same machine); pane open to first paint ≤ 100 ms with a 30,000-character output.
- Motion: 280 ms expand and collapse, 180 ms pane in, 140 ms out, measured through CDP within 40 ms.
- View store: ≤ 2 MB per run; write ≤ 20 ms per call.
- If a budget fails, record the number and the fix in the progress row; do not relax it silently.

## 8. Engineering practices for the agent

- TDD as in v2 section 8: exact values, real temporary folders and symlinks, mock only Electron and process boundaries, clean up in `afterEach`, seeded randomness. Tests tagged `vm` are real-VM tests; never swap in the fake backend to make a row pass.
- One choke point per concern: apply outcome in `workspaceApply.ts` / `ShellService.ts`; rules in `shellRules.ts`; git in `GitCommitService` only; prompt text in one module per surface; paths in `pathPolicy.ts`.
- Never interpolate model input into a spawn command: `GitCommitService` uses `execFile` with an argument array; the message goes after `-m`; paths after `--`.
- Python: pure functions beside `worker_shell`; do not refactor `multi_agent_sidecar.py`; new tests in `resources/python/test_*.py`.
- Surgical diffs: no reformatting, no unrelated refactors. `ChatService.ts` changes stay minimal (notice append, `isError`, `git_commit` routing). Renderer: replace `ShellToolBlock` by `ShellBlock` without touching other blocks' behaviour.
- Errors to the model are short, plain and actionable; to the person, plain sentences.
- Units of Appendix A: one concern and one commit per unit, each file written in a single piece, tests first. Update the state file after every unit. `progress.md` is append-only: one row per unit or phase, version bumped, commit without pushing. Row text: what changed, tests added (counts), gates and their results, `Decision: ...` lines, anything not verified.
- Public-repo hygiene (top of this spec) applies to every file, fixtures and screenshots included.

## 9. Sources

- This repository: v2 spec and close-out; `specs/designs/agent-shell-v3-mockups.html`; the CLAUDE.md rewrite session of 2026-12-01 (the user keeps the transcript; cite it in the W1 finding without personal paths).
- Claude Code permissions: `https://code.claude.com/docs/en/permissions`. Codex approvals: `https://developers.openai.com/codex/agent-approvals-security`. Git documentation for `core.hooksPath`, `core.fsmonitor`, `GIT_OPTIONAL_LOCKS`. Read the current pages.

---

## 10. Running the goal (v2 section 10 applies unchanged)

The interruption protocol of `specs/agent-shell-and-parity.md` section 10 holds exactly: no retry, reword, shorten or split of interrupted content; record it; continue with independent units; report it. State file: `specs/research/shell-v3-goal-state.md` (statuses `todo`, `doing`, `done`, `waiting`, `blocked-interrupted`, `blocked-decision`; updated in the same commit as each unit). Stops that are not failures: W18 and W19 are `blocked-decision` until the user approves **mockup screen 4** (multi-agent and the run commit panel); the user flips them to `todo` in the state file or says so in the resume message. Everything else is independent of that approval. Spikes S1 and S2 are inside W6 and have the fallbacks written in 3.3; they never need a user decision.

## 11. `/goal` prompt (v3)

> Implement `specs/agent-shell-v3.md` end to end, in the units of Appendix A, following section 10 (and v2 section 10), without stopping for confirmation. The only planned stops are units marked `blocked-decision` in `specs/research/shell-v3-goal-state.md` (W18, W19, until the user approves mockup screen 4) and a stop condition below; continue with every independent unit meanwhile. Start by running `git status` and `git log -5`: the tree must be clean at the version the state file names; if it is not, stop and report, do not stash, reset or commit anything that is not yours. Then read CLAUDE.md, the last 20 rows of progress.md, `specs/agent-shell-and-parity.md` (decisions, sections 3.2, 3.3, 3.4, 3.6, 3.9, 5, 6, 10), `specs/research/agent-shell-closeout.md`, the state file, `specs/designs/agent-shell-v3-mockups.html` and the whole of `specs/agent-shell-v3.md`. For every unit: failing tests first (see them fail for the right reason), then the minimum implementation, then the gates in section 4 (`npm test`, `npm run typecheck`, `npx tsc --noEmit -p tsconfig.web.json` without growing its 64 known errors, `pytest resources/python` from the sidecar venv for Python changes, and the real-VM and real-Seatbelt tests passing on this Mac); append a progress.md row, bump the version, commit without pushing, update the state file in the same commit. Honour section 6: with the shell setting off, the v2 goldens stay byte-identical and nothing of the VM or `GitCommitService` is loaded. Apply the fixes to **both** surfaces: every Y row marked **both** must pass on the single-chat path and on the multi-agent worker path, and the UI must work in the chat and in the multi-agent focus view. The boundary is the product: never weaken a `shellPolicy.ts` rule, an apply filter, a rules-engine test, a v2 section 5 row, or the apply gate to make something pass. **Stop conditions:** a spike or test shows the guest can change the host's `.git` or run repository code on the host; a v2 section 5 row starts failing and cannot be fixed without weakening it; the code contradicts a decision in this spec. In each case record the exact finding in the progress row and the state file and stop that line of work, do not guess. Never fall back from the VM to Seatbelt without the user's explicit choice. Never interpolate model input into a spawn command or a mount path. No new dependencies. No git worktrees. No personal machine details in any file. W1 first: reproduce the incident as failing tests and write down the actual cause of the "(read-only)" refusal in `specs/research/agent-shell-v3-findings.md`; if the cause differs from section 0, record it and continue with the design as written unless it contradicts a decision. Phase E's close-out (`specs/research/agent-shell-v3-closeout.md`) must report every Y row as pass, fail or `not run: blocked` with the evidence, the section 7 budgets with measured numbers, the motion measurements, and anything not verified; update CLAUDE.md's shell sections (Known state, tool surface) in the same unit.

## 12. `/goal resume` prompt

> Resume `specs/agent-shell-v3.md`. Read CLAUDE.md, the last 10 rows of progress.md, `specs/research/shell-v3-goal-state.md`, sections 10 and 11 and Appendix A of the spec. Run `git status` and `git log -15` and confirm the state file matches the tree; if they differ, trust the tree and correct the file in your first commit. Continue from the first unit that is `todo` or `doing` and whose dependencies are `done`. Treat every unit marked `blocked-interrupted` or `blocked-decision` as blocked unless the user's message says otherwise (for example that mockup screen 4 is approved, which turns W18 and W19 into `todo`); never retry, reword, shorten or split an interrupted unit on your own. Everything else in section 11 applies unchanged.

## Appendix A. Work units and dependencies

| Unit | What | Depends on | Phase |
|---|---|---|---|
| W1 | Reproduce the incident as failing tests (not-applied root, big file, guest `git commit`, worker error path); write `specs/research/agent-shell-v3-findings.md` with the actual cause of the "(read-only)" note | none | A |
| W2 | `PathOutcome` / `ReachedDisk` in `workspaceApply.ts` and `ShellService.ts`; exhaustiveness property test (Y1); Seatbelt `direct` | W1 | A |
| W3 | Banner builder, `isError` rules, `ShellCallResult.isError`, `bash` description text, ChatService error handling (minimal diff) (Y2, Y3, Y5) | W2 | A |
| W4 | Worker bridge `isError` to the sidecar tool-error path; `tool_done ok:false`; pytest and vitest (Y4) | W3 | A |
| W5 | `describeWorkspace` and capability notes, with stage facts (Y14) | W2 | B |
| W6 | `.git` policy: spikes S1 and S2, `GIT_WRITE` refusals in `shellRules.ts`, nested read-only mount or restore-after-command, `GIT_OPTIONAL_LOCKS`, guest-git banner (Y6 to Y9) | W3 | B |
| W7 | `GitCommitService` (host-side, hooks off, paths-only, identity, unmerged check) and its canary tests (Y10, Y11) | W1 | B |
| W8 | `git_commit` tool, dialog kind, authorisation, ChatService wiring (Y12) | W7, W3 | B |
| W9 | Routing block and tool description cross-references, single-chat prompt wiring, goldens (Y15, Y16) | W5, W8 | C |
| W10 | Worker SHELL paragraph (map, routing, no commits, write set by path), `RunRequest` context, pytest, goldens (Y15, Y16, Y13 first half) | W5, W4 | C |
| W11 | `roundNotice` in `streamPolicy.ts`, ChatService append, sidecar append (Y17) | none | C |
| W12 | Observability: `shell.apply_report`, `git_commit` events, trace fields (Y26) | W2, W7 | C |
| W13 | Structured view transport and store for multi-agent (V13): IPC, preload, per-run ring file, renderer store (Y24 data half) | W2 | D |
| W14 | `useAccordion` hook, CSS classes, reduced-motion rules (Y21 jsdom half) | none | D |
| W15 | `lib/shellResult.ts` view model: header, sections, caps, groups, `reachedDisk` (Y19, Y20, Y23 logic) | W2 | D |
| W16 | `ShellBlock` replacing `ShellToolBlock`; grouping in `MessageBubble`; `shellGallery.tsx` updated (Y19, Y20, Y23) | W14, W15 | D |
| W17 | `ShellPane` drawer host mounted above chat and focus view; tabs, find, lines, windowing (Y22) | W16 | D |
| W18 | Multi-agent `ToolCard` renders `ShellBlock` from stored views, with preview fallback (Y24). **Needs mockup screen 4 approved** | W13, W16, W17 | D |
| W19 | Run changes panel: `reachedDisk` per file and agent, **Commit…** over `GitCommitService` (Y13 second half, Y25). **Needs mockup screen 4 approved** | W7, W13, W17 | D |
| W20 | Settings and UI copy sweep (read-only wording, git paragraph, no "DI") (Y26) | W16 | E |
| W21 | Incident replay on both surfaces and both profiles (Y18); CDP motion check script (Y21 real half); packaged smoke test (Y27) | W9, W10, W16, W17 | E |
| W22 | Close-out report, CLAUDE.md shell sections (the file must stay under 24,000 characters, the project-context cap; it is about 22,240 now, so edit by replacing text, not adding), version and progress row | all unblocked units | E |

If W7 is blocked: W8, W9 (git part), W19 and W21's commit steps wait; everything else proceeds. If W6's spike S1 fails, the restore-after-command variant is the design (3.3), not a blocker. If W13 is blocked: W18 waits and multi-agent keeps the preview card; W2 to W12 still deliver the behaviour fixes to multi-agent.
