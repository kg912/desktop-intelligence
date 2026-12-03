# Agent harness reliability: close-out (R17)

Spec: `specs/agent-harness-reliability.md`. State: `specs/research/agent-reliability-goal-state.md`. Units R0–R17 are
committed (3.4.147 – 3.4.164, progress rows 628 – 645). Baseline before R0: 3.4.146. The evidence below was run on
2026-12-03 on the dev machine:

- `npm test` (the pre-commit hook): 4,827 passed, 36 skipped (the skips are the VM, Seatbelt-less and budget tests).
- `npm run test:faults`: 617 passed.
- `pytest resources/python`: 230 passed.
- `npm run typecheck`: clean.
- Renderer `tsc -p tsconfig.web.json`: 64 errors, all pre-existing (the baseline).

"Agent turn" means a turn that offers file or shell tools. "Fixture" means the section 7 repository
(`resources/python/fixture_repo.py`, `src/main/services/__tests__/acceptance/fixtureRepo.ts`).

## Section 7: acceptance

Every row is replayed on the fixture with scripted models that react to the request: a file not yet in the conversation
is read, an edit not yet reported is made. So lost or stubbed history changes what they do. Most rows also have a
narrower test from the unit that built them.

| Row | Status | Evidence |
|---|---|---|
| A1 Three large reads in full | pass | `test_acceptance_runs.py` (step 1.1 reads the README and two linked docs; its next request has all three exactly as the host returned them, no stub, no `read_evidence`). Unit: `test_evidence_stubs.py` A1. |
| A2 Small window | pass | `test_acceptance_runs.py` (12,000-token window, five fixture files: the README is stubbed, the last 3 results are in full, the request is ≤ 60 %). Unit: `test_evidence_stubs.py` A2; chat: `contextCompaction.test.ts`. |
| A3 Second turn keeps every call | pass | `faultHarness/acceptance.test.ts`: the second turn is one request with both calls' real arguments and full results, and nothing is read again. Unit: `transcript.test.ts`. |
| A4 One idle timeout | pass (sidecar) | `test_acceptance_runs.py`: one mid-stream timeout on step 1.2 gives `model_retry`; the run completes all steps and every write is applied once. Unit: `test_model_retry.py`. Single chat: `midStreamRetry.test.ts`. |
| A5 Timeout on every try | pass (sidecar) | `test_acceptance_runs.py`: 1.3 fails; 2.1 (depends on 1.2 and 1.3) still runs; the answer ends `Not changed: …/INSTALLATION.md`; the file is untouched. Unit: `test_model_retry.py` A5. |
| A6 PNG rename reaches the folder | pass | `shell/__tests__/acceptanceFixture.test.ts`: `fs_move` renames in the real folder. `mv` in an ask-first folder: declined, the folder is unchanged and the copy is reset (no drift); approved, it reaches the folder. Units: `fsMoveDelete.test.ts` (service, journal, revert, case-only), `askFirstApply.test.ts`. |
| A7 Drift line | pass | `acceptanceFixture.test.ts`: after `mv` in a read-only folder, the next result's first line names both paths. Unit: `askFirstApply.test.ts` H9. |
| A8 `git branch` | pass | `acceptanceFixture.test.ts`: `git status && git branch --show-current` reaches the guest; `git branch -D x` is refused and never runs. Unit: `shellRules.test.ts` R11. |
| A9 Limit and no progress | pass | `faultHarness/acceptance.test.ts`: at limit 10 the turn makes exactly 10 requests and ends `step_limit`; Continue reads only the remaining seven files and answers. Unlimited with one repeated read ends `no_progress` within 7 requests. Units: `agentLimits.test.ts`, `noProgress.test.ts`, `PauseContinue.test.tsx`. |
| A10 Every doc changed, commit dialog | pass (run + renderer, separately) | `test_acceptance_runs.py`: the planner reads the README and plans a step for each linked doc. Every doc ends at Version 2.0 on disk, the PNG is renamed, and the plan carries the commit message and no commit step. `RunCommitPanel.test.tsx` R14: when the run ends, the dialog opens prefilled, names a failed step and commits nothing without the click. `GitCommitService.test.ts` R14: renames, including case-only, commit cleanly. Not tested together in the packaged app (see below). |
| A11 Instructions once | pass | `faultHarness/acceptance.test.ts` (every request of an agent turn), `customInstructions.test.ts` (4 providers), `chatSendPerRequest.test.ts` (the handler). |
| A12 Tools-off bodies unchanged | pass | `toolsOffGolden.test.ts` compares every request body of a tools-off turn on four providers with the golden captured at R0. `acceptanceFixture.test.ts` checks that R0 is the golden's only commit. The 16,000 planner cap changes multi-agent planner requests for every run; that is a run, not a chat turn, and the spec asks for it. |

## What changed, by unit

| Unit | Version | Change |
|---|---|---|
| R0 | 3.4.147 | Every section 1 finding confirmed in code; tools-off request golden captured. |
| R1 | 3.4.148 | `contextPolicy.ts`: stubs only above 60 % of the window, never the last 3 rounds; the same cases in TS and Python. `stub_consumed` removed. |
| R2 | 3.4.150 | Agent-turn transcript on stream end, `chat_messages.transcript`, replayed without the legacy rewrites; the OpenRouter catalogue window is used. |
| R3 | 3.4.149 | The handler adds the saved instructions only when the payload has none. |
| R4 | 3.4.151 | Sidecar: transient model failures retried ×3 (`model_retry`, cost charged); degrade instead of cascade; "Not changed:" line; Retry failed steps. |
| R5 | 3.4.152 | Single chat: a stream that fails after content started is resent up to 2 times. |
| R6 | 3.4.153 | Agent prompt on file and shell turns (the minimalism sections replaced). |
| R7 | 3.4.154 | `RepeatMemory` and the no-progress detector (note at 3, pause at 6) in single chat and workers. |
| R8 | 3.4.155 | Agent limits setting (10–200, Unlimited, default 100; spend cap), pause and Continue, multi-agent 10–200 with a one-time move from 12. |
| R9 | 3.4.156 | `fs_move` and `fs_delete`. |
| R10 | 3.4.157 | Apply dialog for ask-first folders; drift line. |
| R11 | 3.4.158 | `git branch` read flags; compound refusal text. |
| R12 | 3.4.159 | Planner read tools (Electron refuses anything else), commit and `creates` rules, cap 16,000, checklist and truncation re-asks, missing-write correction. |
| R13 | 3.4.160 | Reviewer changed-files gate. |
| R14 | 3.4.161 | Planner `commit: {message}`; run-end Commit… dialog; case-only rename commit fixed in `GitCommitService`. |
| R15 | 3.4.162 | Every request of a turn in the log; `compaction`, `no_progress`, `round_limit`, `model_retry` written. |
| R16 | 3.4.163 | A1–A12 on the fixture; `Scenario.reactive` in the fault harness. |
| R17 | 3.4.164 | `CLAUDE.md` (23,828 characters, under the 24,000 cap), `FEATURES.md`, `CHANGELOG.md`, this report. |

## Found along the way

- **Observability events never reached the log.** `compaction`, `no_progress` and `round_limit` were captured by
  ChatService since R1/R7/R8, but `ObservabilityService.capture` had no case for them, so the log never showed them.
  Fixed in R15.
- **Case-only renames did not commit.** On a case-insensitive disk the old spelling resolves to the new file, so
  `git add` never staged the removal, and `commit --only` re-reads the path from disk. The commit kept both names.
  R14 detects the stale spelling, drops its index entry, and commits the index without a pathspec. It does this only
  when nothing else is staged; otherwise it refuses with a message. Hooks, fsmonitor, filters and signing stay off,
  and only the allowed paths are committed. The spec says `GitCommitService` is unchanged; this is a bug fix inside
  it, with no protection relaxed.

## Decisions taken without asking (section 8 allowed them)

- The checklist correction and the truncated-reply re-ask apply to runs with file tools only, so research runs keep
  their planner requests. The 16,000 cap applies to every run, as the spec states.
- A checklist given as an explicit `[]` counts as the planner's choice; only a missing key is corrected.
- The R13 naming check is mechanical: each unchanged `writes` entry must appear in the answer by full path or file name.
  Whether the reason is good stays the reviewer's call. No keyword list is used.
- The planner's existence check asks Electron with `fs_list` of each parent. The sidecar cannot read user folders.
  A parent that cannot be listed counts as missing (one correction at most).

## Not done, with the reason

- The text-stream (non-native) tool-call path keeps the old identical-call guard (R7); the repeat memory and the
  no-progress rule cover native tool calls only.
- In the run's Commit… dialog a rename shows as its two applied rows, not one "rename a → b" row (mockup card 7).
- The planner's existence check reads one `fs_list` per parent folder; a folder with more entries than `fs_list` shows
  may draw one needless correction.
- Single-chat `fs_*` writes are still not journaled (pre-existing, recorded in `CLAUDE.md` §7).

Nothing is blocked: no unit needed a new dependency, weakened a protection, or met conflicting uncommitted work.

## Checks only the user can run

1. **A live run of the original documentation task** on OpenRouter with a real key: a multi-agent run on a copy of a
   repository whose README links FEATURES.md, INSTALLATION.md and CHANGELOG.md, asking for the docs to be updated, the
   misspelled image renamed, and a commit. Expect the planner to read first, no commit step, every linked doc changed
   or explained, and the Commit… dialog open at the end with the changed and renamed files.
2. **The spend cap** (Settings → Provider → Agent limits) against OpenRouter's reported `usage.cost`: a single-chat
   agent turn should pause before the request that would pass the cap.
3. **The packaged app** (`npm run package`, then the `.dmg`): the Agent limits card, Pause/Continue on a long agent
   turn, `fs_move` of a misspelled file, `mv` in an ask-first folder (the apply dialog), the drift line in a read-only
   folder, and the run-end Commit… dialog. Native modules, asar paths and the VM differ there.
