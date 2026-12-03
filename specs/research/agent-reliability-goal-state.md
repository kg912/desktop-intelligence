# Agent harness reliability goal: state (specs/agent-harness-reliability.md)

Edited in place after every unit (unlike `progress.md`). Status: `todo`, `doing`, `done`, `waiting` (a dependency is
blocked), `blocked-decision`. Baseline: version 3.4.146 (HEAD `2e84cf8`). Untracked files that are not this goal's
(`specs/designs/projects-mockups.html`, `specs/designs/shell-edge-colours.html`) stay out of its commits.

Baseline gates (before R0): `npm test` 307 files / 4690 tests passed (6 files, 36 tests skipped); `npm run typecheck`
clean; renderer `tsc -p tsconfig.web.json` 64 errors; sidecar pytest 185 passed.

| Unit | Status | Version | Note |
|---|---|---|---|
| R0 | done | 3.4.147 | Every F row confirmed in code (below); A12 golden captured before any change |
| R1 | done | 3.4.148 | contextPolicy.ts + plan_compaction, shared 10-case fixture; stub_consumed removed; read_evidence of unstubbed text answers in one line; single chat compacts on agent turns; A1 and A2 (sidecar) pass |
| R2 | done | 3.4.150 | transcript on stream end (agent turns), messages.transcript column, replay without legacy rewrites, whole-turn budget, OpenRouter catalogue window; A3 passes |
| R3 | done | 3.4.149 | handler adds the saved prompt only when the payload has none; A11 at handler and body (4 providers) |
| R4 | done | 3.4.151 | sidecar retry ×3 with backoff, model_retry event + cost charged, degrade instead of cascade, "Not changed:" line, Retry failed steps (rerun "failed"); A4, A5 pass at sidecar level |
| R5 | done | 3.4.152 | agent turns retry a mid-stream failure up to 2 times (same request), reset sentinel drops only text since the last tool row; tools-off unchanged |
| R6 | done | 3.4.153 | agentPrompt() on file/shell turns: AGENT WORK block replaces the minimalism sections and the shell-discouraging paragraph; ~300 tok smaller; fs-turn goldens regenerated (diff = the swap only) |
| R7 | done | 3.4.154 | RepeatMemory + no-progress (note at 3, pause/wrap-up at 6) in single chat (agent turns) and workers; shell/job tools exempt; writes clear memory; A9 no-progress half passes |
| R8 | done | 3.4.155 | limit setting, pause + Continue, Agent limits card, multi-agent 10..200 with one-time 12 migration |
| R9 | done | 3.4.156 | fs_move / fs_delete through grants, ledger, approvals, journal and revert (case-only rename included) |
| R10 | done | 3.4.157 | ask-first shell changes through the apply dialog (rows, bypass, decline resets); drift line on every result |
| R11 | done | 3.4.158 | git branch read flags (FlagSpec); compound refusal names the refused part and the rest |
| R12 | done | 3.4.159 | planner read tools (12 rounds), commit/creates rules, cap 16,000, checklist and truncation re-ask, missing-write correction |
| R13 | done | 3.4.160 | reviewer sees changed files per writes entry; changed nothing and unnamed fails without a model call |
| R14 | done | 3.4.161 | planner commit message; run-end Commit… dialog opens prefilled, names failed steps; case-only rename commit fixed |
| R15 | done | 3.4.162 | every request recorded (added messages, tools, usage, end reason); compaction, no_progress, round_limit, model_retry reach the log; F11 was R3 |
| R16 | done | 3.4.163 | A1–A12 replayed on the fixture repo with reactive scripts: test_acceptance_runs.py, faultHarness/acceptance.test.ts, shell/__tests__/acceptanceFixture.test.ts |
| R17 | done | 3.4.164 | CLAUDE.md (23,828 chars), FEATURES.md, CHANGELOG.md, specs/research/agent-reliability-closeout.md |

## R0: section 1 against the tree (3.4.146)

Each row was confirmed by reading the code; the failing test for each is written in the unit that fixes it (a red test
cannot be committed here: the pre-commit hook runs `npm test`).

| # | Still reproduces? | Where |
|---|---|---|
| F1 | yes | `run_worker` calls `stub_consumed(messages, store, compacted)` every round before `compact_to_fit` (`multi_agent_sidecar.py`, worker loop); every tool result before the latest assistant tool turn is stubbed. |
| F2 | yes | `ask()` has no retry around `_stream_openrouter`; `run_worker` catches only `BudgetReached`; `workers_node` cascades: a pending step with any failed dependency is failed (`dependency X failed`). |
| F3 | yes | `plan_node` sends `PLANNER_SYSTEM` with no tools; nothing says workers cannot commit. |
| F4 | yes | `ROLE_MAX_TOKENS["planner"] = 4_000`; `parse_checklist` returns `[]` when the plan carries none. |
| F5 | yes | `reflect()` gets the output, claims and evidence, not the step's `writes` or the files it changed. |
| F6 | yes | `lib/wireMessages.ts` keeps one done search block per message, sends `{}` arguments for non-search tools and `[Previous tool call: x]` results; `ChatService.buildMessages` cuts older tool-turn answers to 150 characters and rewrites older tool results to `[Previous Search Results for query]`. |
| F7 | yes | `fsToolSchemas.ts` has no move or delete; `shellPolicy.ts` marks an `askBeforeEdit` root `ask-before-edit-root` and its changes are never applied. |
| F8 | yes | `pullRoot` (`workspaceStage.ts`) re-copies only paths that changed in the real folder, so a policy-unsaved change stays in the copy. |
| F9 | yes | `gitWrite()` (`shellRules.ts`): `if (sub === 'branch') return words.length > k + 1 ? sub : null`. |
| F10 | yes | `BASE_SYSTEM_PROMPT` (`SystemPromptService.ts`) has AGENT LOOP, FAILURE IS DEFINITIVE INFORMATION and MINIMUM TOOL PRINCIPLE, sent unchanged on agent turns. |
| F11 | yes | `useChat.ts` sends `settings.systemPrompt` (+ per-chat) as `payload.systemPrompt`; `handlers.ts` unshifts `settings.systemPrompt` again. |
| F12 | yes | `MAX_TOOL_ROUNDS = 30`; the forced-answer message ends "using only the search results already provided above" even on the step cap. |
| risk: identical calls | yes | `MAX_IDENTICAL_CALLS = 2` refuses a third identical call for every tool, shell included. |
| risk: OpenRouter history budget | yes | `buildMessages`: `appSettings.contextLength ?? getOpenRouterContextLength(model)`, so a saved 32,768 wins over the catalogue window on OpenRouter. The R2 test pins it before the change. |

**A12 golden:** `src/main/services/__tests__/faultHarness/toolsOffGolden.test.ts` captured every request body of one
tools-off turn (history with an earlier MCP tool call, one MCP call, an answer) on LM Studio, OpenRouter, MTPLX and
Ollama into `fixtures/tools-off-golden/requests.json`, at 3.4.146 before any change. It must pass unchanged through R17.

**Noted conflict, resolved in the spec's favour:** 5.6 rewords the forced-answer line when the cap was not a search cap
("tool results", not "search results"). That line is sent only when a tools-off turn hits 30 rounds or the repeat
guard, which the A12 capture does not reach; it is the one intended byte change for tools-off turns besides R3 and R11.

## Goal complete (3.4.164)

A1–A12 pass (section 7 replay on the fixture: `resources/python/test_acceptance_runs.py`,
`src/main/services/__tests__/faultHarness/acceptance.test.ts`, `src/main/services/shell/__tests__/acceptanceFixture.test.ts`).
Gates green: `npm test` 4,827 passed / 36 skipped, `npm run typecheck` clean, `npm run test:faults` 617, sidecar pytest
230, renderer `tsc` 64 (baseline). Nothing blocked. Close-out: `specs/research/agent-reliability-closeout.md`.
