# Agent shell v3: close-out (W22)

Spec: `specs/agent-shell-v3.md`. State: `specs/research/shell-v3-goal-state.md`. Findings:
`specs/research/agent-shell-v3-findings.md`. Units W1–W22 are committed (3.4.96 – 3.4.119, progress rows 574 – 596).
The evidence was run on 2026-12-01 on the dev machine (Apple silicon):

- `npm test`: 4,375 passed, 36 skipped (the skips are the `DI_VM` / `DI_BUDGETS` tests and Seatbelt-less skips).
- `pytest resources/python`: 185 passed.
- `npm run typecheck`: clean.
- Renderer `tsc`: 64 errors, all pre-existing (unchanged).
- Real VM (`DI_VM=1`), Seatbelt and replay suites: VmShellBackend.vm, gitGuard.vm, vmImage.vm, incidentReplay and
  SeatbeltShellBackend.integration: 32 passed, 2 skipped (budget tests that run alone).

Two words in the evidence: **unit** means real files and processes with the fake backend; **real** means the real VM
or the real Seatbelt sandbox.

## Section 5: acceptance

| Row | Status | Evidence |
|---|---|---|
| Y1 Nothing dropped silently | pass (unit, both scopes); vm: by construction | `reachedDisk.test` covers 30 seeded mixes on chat and worker scopes: created, modified, deleted, oversized, blocked, control-file, git-internal, read-only, ask-first and outside-write-set paths, plus declined gates. Every path appears exactly once with a reason. Each outcome kind is also seen on the real VM (`VmShellBackend.vm` X1/X26, `gitGuard.vm`, replay). The random mix itself was not run on the VM. |
| Y2 The incident reproduced | pass (both, vm) | Unit `shellV3Incident` Y2. Real VM replay, chat and worker: the first line is the exact policy banner, and the file is unchanged. |
| Y3 Refusals are errors | pass (both) | Unit `shellBanner`: a blocked name, a size limit, a failed apply (read-only real folder), and a denied vs declined gate are each `isError` with path and reason. Worker: `MultiAgentRunCoordinatorShell`, `shellV3Incident` Y4. Real VM X26 shows the refused paths. |
| Y4 Multi-agent error path | pass | vitest (bridge, coordinator `toolError`), pytest (`test_y4_*`: `tool_done ok:false`, the banner, no "Tool request denied"; a real denial still says so), real replay (worker, both profiles). |
| Y5 Banner first | pass | Unit `shellBanner` (first line; none when saved; Seatbelt `direct` has none), user note after the banner; the real replay asserts the first line. |
| Y6 Git writes refused up front | pass (both, vm, seatbelt) | Unit `shellRules` (every V4 subcommand, alone and in `a && b`, under bypass, trust and allow-all; global options, `env`, a path to git, unparsed); worker text; real replay on the VM and Seatbelt (`git add` refused, HEAD unchanged). |
| Y7 Host `.git` never changed by the guest | pass (vm, seatbelt) | Real VM `gitGuard.vm` Y7 (`sh -c` commit, a script writing HEAD, `update-ref`, a planted hook; fingerprint identical). Real Seatbelt X18 ported (the same plus `git add`/`commit`; byte-identical, no hook). |
| Y8 No phantom commit | pass (vm), with a note | Real VM: a guest commit fails ("Read-only file system", spike S1); the next `git log -1` is the host HEAD. Under the read-only mount the root's `.git` cannot change, so the guest-git banner shows only when something under a `.git` did change: a nested repository commit, tested. |
| Y9 `git status` is honest | pass (vm) | Real VM spike S2: a clean copy shows no changes; after one host edit, exactly ` M src/a.ts`; `GIT_OPTIONAL_LOCKS=0`, no index write, no `trustctime` override needed. |
| Y10 `git_commit` is exact | pass | `GitCommitService.test`: the listed paths only; another staged file stays staged; hash = HEAD; no amend, `-a` or push; branch unchanged; refused paths (not in this chat or run, outside the repository); no identity; unmerged state; argument injection. The run panel uses the same service (`runCommit.test`). |
| Y11 Repository code never runs | pass | Canaries: 5 hooks, a `core.fsmonitor` command, and a filter driver (clean, smudge, process) on a stat-dirty file. No marker after a commit; plain git triggers them (they are live). A filtered path is refused. |
| Y12 Approval not skippable | pass (chat) | `gitCommitTool.test`: the dialog in ask, ask-unless-safe and auto-in-sandbox with an allow-all rule and trust; bypass-all skips it; decline is a plain denial; a failing check never asks. |
| Y13 Workers never commit | pass | No `git_commit` in worker schemas; the worker git refusal (unit and real replay); the run panel commits only the run's journal paths with a canary hook (`runCommit.test`, replay). |
| Y14 Workspace map exact | pass (both) | `workspaceMap.test` (saved, read-only, ask-first, write set, node_modules, network off, jobs off; Seatbelt); the first-result map; `workspaceFacts`; worker map pytest; absent with the shell off (`routingPrompt`, goldens). |
| Y15 Routing text | pass (both) | `routingPrompt.test` (block once, exact rules, Seatbelt variant, absent when not offered, cross-references); pytest worker block and worker cross-reference (coordinator test). |
| Y16 Goldens | pass | Shell off: `ChatServiceShellGolden`, `MultiAgentShellGolden` and `test_shell_goldens.py` unchanged throughout. Shell on: new `singleChat-shellOn-v3.json` and the pytest worker golden, reviewed in rows 583 and 584. |
| Y17 Round notice | pass (both) | Exact text at 21 and 28 of 30 (and 9 and 10 of 12), once each, on the tool result; caps unchanged (vitest ChatService, pytest worker). |
| Y18 Incident replay | pass (both, vm, seatbelt), Seatbelt variant noted | `incidentReplay.integration` (4 real runs). On Seatbelt there is no private copy, so the ask-first write is refused by the kernel ("Operation not permitted", non-zero exit) instead of showing a policy banner. No false success, and the file is unchanged. |
| Y19 Collapsed by default | pass | jsdom `ShellBlock.test` (six states, one-line header, exact chips, edges). CDP: the shell header and the search header are both 13 px. |
| Y20 Separate sections | pass | jsdom: separate Command and Output sections; command never holds output; 6- and 12-line caps; "N more lines" texts; copy copies the section. |
| Y21 Motion | pass | jsdom `useAccordion.test` (class, `aria-expanded`, mounted until ~300 ms, reduced motion 0, CSS rules). CDP numbers are in the motion section below. |
| Y22 Pane | **partial: fail for the stdout / stderr filter (by design)**; pass otherwise | `ShellPane.test` and `AgentFocusShell.test`: opens from the block and from a collapsed header while open; one at a time; Escape and focus return; line numbers; find; per-file list; windowing at 5,000 lines; works from the chat and the focus view. stdout and stderr are one stream in the v2 framing that X7 rests on (`2>&1`), so those tabs are disabled with the reason (findings W15). Splitting them would weaken X7. |
| Y23 Grouping | pass | jsdom (MessageBubble: three successful commands then one failed then one successful gives one group plus two single blocks; the group expands); the view-model test. |
| Y24 Multi-agent block | pass | `shellViewStore.test` (ring ≤ 2 MB, restart, atomic, ids, the bridge view), `useShellViews.test`, `AgentFocusShell.test` (stored view → ShellBlock in the timeline and the Tool calls tab; preview fallback). |
| Y25 Run changes panel | pass | `RunCommitPanel.test` (rows with outcome and agent; disabled with the reason; live waits; exact dialog text; Commit sends the message); `runCommit.test`. |
| Y26 Hygiene | pass | `shellTrace` (no env values, file contents or message text in events); the view store holds only the capped model text; `ShellSettingsCopy` (no "DI" in v3 strings); a scan of v3 files for the user's name and host name found only `package.json`'s existing author field. |
| Y27 No regression | pass | The whole v2 section 5 suite (default `npm test` plus real VM and Seatbelt), with these rows changed by v3 decisions, all stricter: X18 (commits) and X26 (control files now also unwritable in the guest; filter exercised on a nested repo). Packaged: `npm run package` and `npm run smoke:packaged-vm`, all 4 checks (VM boot 3,149 ms). Seatbelt callers outside the shell: `SrtBackend`, `SandboxService` and fs worker tests unchanged (one test race fixed, row 594). |

## Section 6: no regression

- Shell off, the goldens are byte-identical: pass (Y16).
- Nothing of the VM loaded with the shell off: unchanged from v2 (`vmRuntime.test`; the SDK is a dynamic import).
- `GitCommitService` not loaded with the shell off: pass.
  - It is reachable only by dynamic import (`gitCommitTool.test` static-import scan), and is its own build chunk
    (`out/main/chunks/GitCommitService-*.js`).
  - The run panel's plan IPC returns `null` with the shell off, before any import.
- The view store does not exist with the shell off: pass by construction (created on the first worker shell call).
- Startup time: **not measured** (needs an interleaved A/B of two builds).

## Section 7: budgets (measured)

| Budget | Measured | Result |
|---|---|---|
| Apply report and banner, 1,000 paths ≤ 5 ms | median 0.107 ms | pass |
| `.git` guard: nested mount 0 ms per command | the read-only mount is set at VM create; no per-command step (spike S1 passed, so restore-after-command was not built) | pass |
| Workspace map ≤ 2 ms | median 0.001 ms | pass |
| `GitCommitService.commit`, 10 files ≤ 400 ms | 109, 109, 111, 111, 124 (median 111) | pass |
| 200 collapsed blocks mount ≤ 150 ms (jsdom) | 74, 76, 75 | pass |
| Pane open to first paint ≤ 100 ms, 30,000 characters | 61 ms (CDP, Electron) | pass |
| Motion: 280 ms expand and collapse, pane 180 in and 140 out, within 40 ms | 291 / 267 / 177 / 148 ms | pass |
| View store ≤ 2 MB per run; write ≤ 20 ms | ≤ 2 MB enforced (test); write median 2.62 ms | pass |
| v2 budgets re-run | rules engine 0.064 ms; Seatbelt cold start median 72 ms alone | pass |

## Motion (CDP, `npm run smoke:shell-motion`)

Measured in the app's own Electron (its Chromium and the app's CSS) on the shell gallery page: the real ShellBlock,
ShellPane and search block with fixed data, using requestAnimationFrame sampling.

| Check | Result |
|---|---|
| Header heights | shell 13 px, search 13 px |
| Expand | at 100 ms 101 of 359 px (strictly between); settles at 291 ms |
| Collapse | at 100 ms 174 of 359 px; gone at 267 ms |
| Pane first frame | opacity 0, translateX(16 px); in 177 ms; out 148 ms; first paint 61 ms |
| Reduced motion (emulated) | final height in the first frame |

The first run found two bugs, both fixed in W21:

- Opening did not animate: the body mounted already open.
- The header was 18 px, not 13 px.

## Not verified, or different from the spec

1. **No live model in the app.** The incident was replayed with a scripted call sequence through the real ShellTools,
   bridge, ShellService, backends and GitCommitService. No real model ran the incident in the app.
2. **Motion on the gallery page.** It was measured in Electron on the gallery page, not inside a live chat or a live
   focus view. The components, CSS and Chromium are the same.
3. **Seatbelt has no policy banner.** There is no private copy to be "not saved"; the kernel refuses the write.
4. **stdout and stderr are not split** (Y22, by design; findings W15).
5. **Status instead of approval.** The pane's meta row shows Status where 3.8 has "approval": results do not record
   how a command was approved (the `shell_decision` trace does).
6. **Single-chat commit paths.** `git_commit` allows the chat's saved shell changes plus an in-memory, paths-only
   record of `fs_edit` / `fs_write` writes. Single-chat fs writes are still not journaled or undoable (V16).
7. **View store layout.** Keyed `shell/views/<chatId>/<runId>.json` (not `views/<runId>.json`) so a chat delete
   removes it; the launch sweep skips `views`.
8. **No restore-after-command variant.** Spike S1 passed on engine 0.8.3, so it was not built. If an engine update
   drops nested read-only mounts, `gitGuard.vm` S1 and Y7 fail.
9. **Startup time** before and after: not measured.
10. **Still the user's steps from v2:** the clean-account DMG install check and B4.
