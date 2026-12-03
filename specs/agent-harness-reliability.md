# Agent harness reliability: no lost context, no dead ends, no false claims (single chat and multi-agent)

**Status:** written 2026-12-03 from the working tree at version 3.4.146 (HEAD `789e283` plus uncommitted shell-block work) and from the observability logs of one failed multi-agent documentation run and the single-chat follow-up to it. Not implemented.
**Run it:** section 9 is the `/goal` prompt, section 10 the resume prompt. State file: `specs/research/agent-reliability-goal-state.md` (create it in unit R0, edit it in place after every unit).
**Mockup:** `specs/designs/agent-reliability-mockups.html` (open in a browser). It is the visual source of truth for section 5.6 and 5.8.
**Read first:** `CLAUDE.md`, `specs/provider-settings.md`, the last 20 rows of `progress.md`, `specs/agent-shell-v3.md` (decisions V1 to V15), `specs/agent-loop-fault-harness.md` (invariants I1 onward), `specs/multi-agent-reliability-and-cost.md` (Phase 6, which this spec reverses in part), then the source files named per unit.

## Rules

- **TDD.** Failing test first, seen to fail for the stated reason, then the fix.
- **No new dependencies.** No keyword or regex heuristics for semantic decisions. Command reading goes through `commandGrammar.ts`; paths through `pathPolicy.ts`; grants through `FsGrantStore`.
- **Fail closed** on anything that writes. No weakening of the VM boundary, network policy, apply gate thresholds, or `GitCommitService` protections.
- **A turn with no file or shell tools offered keeps today's behaviour byte for byte** (request bodies and prompts), except the two defect fixes marked "all turns" (R3, R11).
- The repository is public: no personal machine details, usernames, real folder names, run ids or log excerpts containing them. Fixtures use `/Users/you/project`.
- Never use git worktrees. Commit per unit, never push. Never put a chat or session link in a commit message, file or PR.
- Each commit: bump `package.json` (and lockfile), append one `progress.md` row. Uncommitted changes that are not yours stay out of your commits; do not stash, reset or revert them.
- UI text uses plain words; no "DI".

## 1. What happened

Task: update the public docs from the README outward, embed six new screenshots, and commit. A multi-agent run completed with three of six steps failed. A single-chat follow-up then needed several turns and still could not rename a file or commit.

| # | Observed | Cause in code |
|---|---|---|
| F1 | One worker read the README once, then alternated `read_evidence` on its chunks for about 40 of 47 rounds. Two other workers repeated reads the same way. Two hit the round limit with zero edits. The largest request in the looping worker was about 92k characters, far below the model's window. | `stub_consumed()` (`multi_agent_sidecar.py`) shrinks **every** tool result older than the latest round to a stub, unconditionally. A model can never hold two large reads at once. |
| F2 | A worker's stream started, went silent for about 120 s and ended with an in-band "upstream idle timeout". The step failed at once; both dependent steps failed with it. | `ask()` / `_stream_openrouter` have no retry. `run_worker` catches only `BudgetReached`. `workers_node.fail` cascades. |
| F3 | The planner assigned a step to pages under `docs/` that the README does not link to, left root docs without a clear owner, and planned a "release committer" although workers cannot commit. | The planner has no tools and is not told what workers cannot do. |
| F4 | The first plan hit the planner's 4,000-token cap. The retry returned steps without a checklist, so assessment and follow-up waves were off. | `ROLE_MAX_TOKENS["planner"]`; `parse_checklist` accepts none. |
| F5 | A step owning "root docs" scored 5/5 while `INSTALLATION.md` and `FEATURES.md` were untouched. | The reviewer is not shown which files the step was meant to change and which it did. |
| F6 | In single chat, earlier turns reached the model as one tool call each, with `{}` arguments for file tools, `[Previous tool call: x]` results and answers cut to 150 characters. | `lib/wireMessages.ts` keeps only the last done block per message; `ChatService.buildMessages` truncates and stubs. |
| F7 | A requested file rename was impossible: no rename tool, and the folder was "edits ask first", so shell changes were never written back. | `fsToolSchemas.ts`; `shellPolicy.ts` (`ask-before-edit-root`). |
| F8 | The shell copy kept an earlier, unsaved `mv`. A later link check ran against the copy, reported every link resolving, and the answer repeated it. | The private copy keeps policy-unsaved changes (v3 V2a); `pullRoot` only re-copies paths that changed in the real folder. |
| F9 | A command containing `git status` and `git branch --show-current` was refused as a git write; the model concluded git was blocked. | `gitWrite()` in `shellRules.ts` treats `branch` with any argument as a write. |
| F10 | The system prompt told the agent to call as few tools as possible and to stop after one failure (file tools excepted). | `BASE_SYSTEM_PROMPT` is a chat prompt and is used unchanged for agent turns. |
| F11 | The user's custom instructions appeared twice in the system prompt. | `useChat.ts` sends `settings.systemPrompt` in `payload.systemPrompt`; `ipc/handlers.ts` prepends it again. |
| F12 | A turn stopped at 30 tool steps with a forced answer. The wrap-up instruction speaks of "search results". | `MAX_TOOL_ROUNDS = 30`, `forceFinalAnswer` message in `ChatService.ts`. |

Code risks found while reading, not seen firing in these logs (still fixed here): `MAX_IDENTICAL_CALLS = 2` refuses a third identical `git status` or test run even after files changed; single-chat history budget uses a saved `contextLength` for OpenRouter models, which can shrink history to a few thousand tokens (confirm with a test in R1 before changing).

## 2. Goals

1. An agent never loses information it still needs while there is room for it.
2. A transient provider failure never loses finished work.
3. The agent can do ordinary repository work: edit, rename, delete, inspect git, commit with approval.
4. What the agent reports about the files is true of the user's folder.
5. The user chooses the tool-round limit, and reaching it is a pause, not a failure.
6. The documentation task from section 1 passes as an automated replay.

## 3. Decisions

| # | Decision |
|---|---|
| H1 | **Compaction only under pressure**, one rule for both surfaces: nothing is stubbed until the estimated request exceeds 60 % of the model's context window (unknown window: assume 128,000 tokens for OpenRouter, the configured context length for local providers). Then stub oldest first until under 50 %. Never stub the last 3 tool rounds. A stub keeps tool name, real arguments and how to get the text back. |
| H2 | **Single chat keeps a real transcript.** Every tool call of a turn, with its real arguments and the exact text the model got, is persisted with the assistant message and replayed on later turns. |
| H3 | **Repair the existing single-chat loop.** No framework replacement in this goal. |
| H4 | **Retry, then degrade.** Transient model-call failures are retried up to 3 times with backoff. If a step still fails, dependants that have at least one successful dependency run and are told what is missing. |
| H5 | **Agent round limit is a setting.** Single chat: 10 to 200 or Unlimited, default **100** when file or shell tools are offered. Turns without them keep 30. Multi-agent: the existing per-worker setting, extended to 10 to 200 or Unlimited, default 100 with the shell, 12 without. |
| H6 | **At the limit, pause.** No forced answer. The message shows why it paused and a **Continue** button giving a fresh allowance on the same transcript. |
| H7 | **Unlimited is still bounded** by Stop, stall timeouts, the context window, the no-progress detector (5.5) and the optional spend cap. |
| H8 | **Edits-ask-first folders get shell changes through an approval**, not a silent drop: after a command that changed such a folder, the existing apply dialog lists the changes. Approve writes them (journaled); decline resets those paths in the copy. This replaces v2 D6 and v3 V2(a) for `ask-before-edit` roots only. Read-only roots and write-set limits are unchanged, except H9. |
| H9 | **Drift is always announced.** While a copy differs from the real folder in any tracked, non-guest-only path, every shell result in that scope begins with a line saying so and naming up to 10 paths. |
| H10 | **New tools `fs_move` and `fs_delete`**, same grants, approvals, read ledger and journal rules as `fs_write`. Delete moves the pre-image into the journal for workers; in single chat it always asks. |
| H11 | **Multi-agent commits are one host step after the run.** Workers still never commit and the planner never plans a commit. If the task asks for a commit, the planner records `commit: {message}` in its JSON, and when the run ends the app opens the existing run **Commit…** dialog, prefilled. Nothing is committed without the user's click. |
| H12 | **Agent turns get an agent prompt.** The chat-minimalism sections are not sent when file or shell tools are offered. |

## 4. Out of scope

Replacing the loop with a framework; new providers; changing isolation, network or approval modes; journaling single-chat `fs_edit` / `fs_write` (known gap, own spec); `node_modules` or network in the guest; push, amend or branch operations; reviewer cost tuning beyond 5.10.

## 5. Behaviour

### 5.1 Context compaction (H1; F1)
- New pure policy, written once in TypeScript (`src/main/services/contextPolicy.ts`) and once in the sidecar, with a shared JSON fixture of cases (`resources/python/fixtures/context_policy_cases.json`) that both test suites run.
- Sidecar: remove the unconditional `stub_consumed()` call from the worker loop. `compact_to_fit` applies H1 thresholds. Evidence tools stay. A `read_evidence` for text that is still unstubbed in the request returns one line saying where it already is.
- Update the system-prompt sentence that says earlier results are shown as stubs; update `replay.py`, `test_evidence_stubs.py` and goldens. Record in `specs/multi-agent-reliability-and-cost.md` that H1 replaces Phase 6's "consumed" rule. The Phase 6 token ceiling no longer applies to runs under 60 % of the window.
- Single chat applies the same policy inside a turn, before each request.

### 5.2 Single-chat transcript (H2; F6)
- `CHAT_STREAM_END` carries `transcript`: the wire messages this turn added (assistant `tool_calls` with real arguments, `tool` results as sent, the final text). No reasoning blocks, no image data (a placeholder with size).
- Persisted in a new nullable `messages.transcript` column (migration, idempotent). Capped at 400,000 characters per message by stubbing its oldest results.
- `buildWireMessages` replays `transcript` when present. Messages without it behave as today.
- `buildMessages` must not apply the 150-character truncation, the `[Previous Search Results for query]` rewrite or one-call collapsing to transcript messages. Over budget: apply H1 stubs first, then drop whole oldest turns; never split a call from its result.
- A turn that errors, is stopped or pauses still persists what ran, with a result for every call.
- Test with a history budget case for OpenRouter with a saved `contextLength` of 32,768: if history is cut below the model's window, use the catalogue window for OpenRouter.

### 5.3 Provider failures (H4; F2)
- Sidecar `ask()`: retry transport errors, socket timeouts, in-band stream errors, HTTP 408, 429 and 5xx, and a stream that ends without a finish reason. 3 retries, exponential backoff with jitter, honour `Retry-After`. Never retry context overflow, 400, 401, 403, 404, budget or cancel. A failed request's tool calls have not run, so replaying the same request is safe; assert that in a test.
- Partial tokens of a failed try are cleared from the card (new `model_retry` event) and their estimated cost is charged to the budget.
- Final failure of a step: its journaled writes remain listed under it. `workers_node`: a dependant runs if at least one dependency succeeded, with `[<id> FAILED: reason]` in its context; it fails only if all failed. Synthesis must list every planned file no step changed.
- The run view offers **Retry failed steps** using the existing resume/rerun path.
- Single chat, agent turns only: a stream failure after content started is retried up to 2 times when no tool from that request has run, discarding that request's partial text with the existing reset sentinel. Turns without file or shell tools keep today's behaviour.

### 5.4 Agent prompt (H12; F10)
- When file or shell tools are offered, replace the AGENT LOOP, FAILURE IS DEFINITIVE INFORMATION, MINIMUM TOOL PRINCIPLE and shell-discouraging sentences with one short agent block: inspect before editing; use as many tool calls as the task needs; read an error and try a corrected call; a denial is final; verify changes against the real folder; report what was not done. Chart and renderer rules stay available through skills.
- Measure the agent prompt with `scripts/measure-system-prompt.cjs`; it must be smaller than today's.

### 5.5 Repeat guard and no-progress detector (H7; F12 risk)
- Replace `MAX_IDENTICAL_CALLS` for agent turns. A successful write, move, delete, approved apply or commit clears the identical-call memory. Shell commands and job tools are never refused for being identical.
- **No progress:** a round makes no progress when every result in it is byte-identical to a result already unstubbed in the request (or is an evidence re-read of unstubbed text) and nothing was written. After 3 consecutive such rounds, append one line to the last result saying so. After 3 more, pause (single chat) or end the attempt with its findings (worker). Exact comparison only.

### 5.6 Tool-round limit and pause (H5, H6; F12)
- Settings: `agentMaxToolRounds: number | null` (default 100) and `agentTurnBudgetUsd: number | null` (default null, OpenRouter only, uses reported cost). Card "Agent limits" in the Settings → **Provider** tab (`ProviderSettingsPanel.tsx`), for all four providers. One value each, not per provider. Both apply from the next turn: saving them never shows the restart banner, reloads a model or changes a sampling field, and stays enabled while a provider restart is pending; each has a named test, and the contract in `specs/provider-settings.md` keeps passing. The spend cap is dimmed and labelled "Not used by <provider>" off OpenRouter.
- Multi-agent: slider 10 to 200 plus Unlimited. Remove the "12 means 30" rule in `shellToolRounds`; migrate a saved 12 to the new default once; keep any other saved value. Sidecar bounds follow.
- Round notice keeps its 70 % and cap-minus-2 lines.
- At the limit, no-progress pause or spend cap: no extra model request, no `forceFinalAnswer`. `endReason: "step_limit" | "no_progress" | "spend_cap"`; the footer names the reason and count and shows **Continue**. Continue sends a short fixed user message ("Continue from where you paused.") with a fresh allowance.
- Web-search-only limits (`MAX_SEARCH_LOOPS`) are unchanged. Where `forceFinalAnswer` remains (search limit, non-agent turns), the wording no longer assumes search when the cap was not a search cap.

### 5.7 Workspace (H8, H9, H10; F7, F8, F9)
- Implement H8 in `workspaceApply.ts` / `ShellService.apply`. Workers' approvals go through the existing per-run approval surface; bypass mode applies without asking, as for other writes.
- H9: compute drift from the staged manifests after apply; builds' outputs in guest-only paths never count.
- `fs_move(from, to)` and `fs_delete(path)`: schemas, `FsToolService`, `fsWorker`, worker bridge, sidecar write-tool sets, change journal and run revert, diff UI. Both ends must be inside write grants and inside a worker's write set. Case-only renames work on a case-insensitive volume. Binary files can be moved.
- `git branch` is a read when every argument is a read flag (`--show-current`, `--list`, `-a`, `-r`, `-v`, `-vv`), defined as a `FlagSpec`; anything else stays refused. When a compound command is refused, the message says nothing ran, names the refused part and says the rest may be run without it.

### 5.8 Multi-agent commit (H11; F3)
- Planner JSON gains optional `commit: {"message": string}`. On run end with saved changes, the app opens the run Commit… dialog prefilled; with a failed step the dialog says which. `GitCommitService` is unchanged. Renames and deletes made by `fs_move` / `fs_delete` are committable.

### 5.9 Planner (F3, F4)
- The planner may call `fs_list`, `fs_glob`, `fs_grep`, `fs_read` (read-only, granted roots, at most 12 rounds) before answering. No other tools.
- Its prompt states: workers cannot commit, push or reach the network unless granted; never plan a commit step; every `writes` entry is an existing path in its on-disk spelling or is listed in `creates`.
- Cap raised to 16,000. When tools are granted, a plan without a checklist gets one correction; a truncated reply is re-asked for the same object including the checklist. Fallback stays visible.
- Plan check (mechanical): a `writes` file that does not exist and is not in `creates` triggers the one write-scope correction.

### 5.10 Reviewer (F5)
- For a step with `writes`, the sidecar gives the reviewer the list of files the step actually changed (from write results). A step that changed nothing and does not name each unchanged `writes` file with a reason fails without a model call.
- A directory entry in `writes` is listed with the changed files under it.

### 5.11 Defects fixed for all turns
- **F11:** custom instructions are sent once. `handlers.ts` stops prepending `settings.systemPrompt` when the payload already carries it; one owner (the renderer, which also merges per-chat instructions). Test at the request body.
- Observability: single chat records every request of a turn (messages added since the previous one, tool set, usage, end reason), not only the last, plus `round_limit`, `no_progress`, `model_retry` and `compaction` events.

## 6. Units

| Unit | What | Depends on |
|---|---|---|
| R0 | State file; confirm every row of section 1 against the tree with a failing test or a written note; record any that no longer reproduce | none |
| R1 | `contextPolicy.ts`, shared cases, sidecar change (5.1) | R0 |
| R2 | Transcript: type, column, migration, stream end, replay, budget (5.2) | R1 |
| R3 | Duplicate instructions (5.11 F11) | R0 |
| R4 | Sidecar retry, degrade, retry-failed-steps (5.3) | R0 |
| R5 | Single-chat mid-stream retry (5.3) | R2 |
| R6 | Agent prompt and goldens (5.4) | R0 |
| R7 | Repeat guard and no-progress, both surfaces (5.5) | R1 |
| R8 | Limits, pause, Continue, settings UI per mockup (5.6) | R2, R7 |
| R9 | `fs_move`, `fs_delete` (5.7) | R0 |
| R10 | Apply approval for ask-first roots, drift line (5.7) | R0 |
| R11 | `git branch` read flags and refusal text (5.7; all turns with the shell) | R0 |
| R12 | Planner tools, cap, checklist, write checks (5.9) | R1, R4 |
| R13 | Reviewer changed-files gate (5.10) | R9 |
| R14 | Run-end commit dialog (5.8) | R9, R12 |
| R15 | Observability (5.11) | R2, R4, R7 |
| R16 | Replay acceptance (section 7) | all above |
| R17 | `CLAUDE.md` (replace text, stay under the 24,000-character project-context cap), `FEATURES.md`, `CHANGELOG.md`, close-out report `specs/research/agent-reliability-closeout.md` | R16 |

## 7. Acceptance

Build a small fixture repository (README linking `FEATURES.md`, `INSTALLATION.md`, `CHANGELOG.md`; stale content; six small PNGs, one misspelled; a `docs/` folder the README does not link; README about 19,000 characters). Drive both surfaces with scripted models (`faultHarness` for chat, the sidecar's fake harness for runs). Scripts must react to what is in the request, so that stubbing or lost history changes their behaviour.

| # | Must hold |
|---|---|
| A1 | A worker that reads the README and two other large files has all three in full in its next request. No `read_evidence` is needed. |
| A2 | Above 60 % of a deliberately small window, oldest results are stubbed, the last 3 rounds are not, and the request fits. |
| A3 | Second chat turn: the request contains every earlier call with its real arguments and results. |
| A4 | An injected mid-stream idle timeout on one worker: the run still completes all steps; no write is applied twice. |
| A5 | The same timeout on all retries: dependants with another successful dependency run; the synthesis names the files not changed. |
| A6 | Rename of the misspelled PNG reaches the real folder through `fs_move`, and through `mv` in an ask-first folder after approval; declined, the copy is reset. |
| A7 | In a read-only folder, after a shell `mv`, the next result starts with the drift line. |
| A8 | `git status && git branch --show-current` runs. `git branch -D x` is refused. |
| A9 | Limit 10: the turn pauses after 10 rounds with no eleventh request; Continue finishes the task. Unlimited with a model that repeats one read pauses through the no-progress rule within 7 rounds. |
| A10 | The run ends with every linked doc changed or explicitly explained, and the commit dialog open with the changed and renamed files; nothing committed without the click. |
| A11 | Custom instructions occur exactly once in the request. |
| A12 | With file and shell tools off, request bodies match the pre-change goldens except A11. |

Gates: `npm test`, `npm run typecheck`, `npm run test:faults`, the sidecar pytest suite, and the renderer `tsc` error count not above its baseline.

## 8. Stop conditions and what only the user can do

Stop a unit (mark `blocked-decision`, continue with independent ones) only if: it would need a new dependency; it would weaken a section "Rules" protection; or the tree contains conflicting uncommitted work in the same lines. No pauses between units otherwise. Not done inside the goal, listed in the close-out for the user: a live run of the original documentation task with a real OpenRouter key, and checking the packaged app by hand.

## 9. `/goal` prompt

> Implement `specs/agent-harness-reliability.md` end to end, every unit R0 to R17 in dependency order, without stopping for confirmation. Start with `git status` and `git log -5`; leave uncommitted changes that are not yours untouched and out of your commits. Read the "Read first" list and open `specs/designs/agent-reliability-mockups.html`. For every unit: write the failing test, see it fail for the stated reason, implement, run the gates that cover it, bump the version, append a progress.md row, commit without pushing, and update `specs/research/agent-reliability-goal-state.md`. Follow section 8 for blockers. The goal is complete only when A1 to A12 pass and the gates in section 7 are green, or every remaining item is marked blocked with its reason. Never put a chat or session link anywhere. Finish with one report: what changed, test results, anything blocked, and the checks only I can run.

## 10. `/goal resume` prompt

> Resume `specs/agent-harness-reliability.md`. Read CLAUDE.md, the last 10 rows of progress.md, `specs/research/agent-reliability-goal-state.md` and the spec. Run `git status` and `git log -15`; if the state file and the tree differ, trust the tree and correct the file in your first commit. Continue from the first unit not done whose dependencies are done. Section 9 applies unchanged.
