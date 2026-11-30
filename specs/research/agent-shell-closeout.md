# Agent shell v2: close-out (U23)

Spec: `specs/agent-shell-and-parity.md` (v2). State: `specs/research/shell-goal-state.md`. Spikes:
`specs/research/agent-shell-spikes.md`. Every unit of Appendix A is committed (3.4.60 – 3.4.92; progress rows 540 – 570).
Evidence below was re-run on 2026-11-30 on the dev machine (Apple silicon, macOS 27), unless a row says otherwise:
`npm test` (4,265+ passed), `pytest resources/python` (177 passed), `npm run typecheck` (clean), renderer `tsc` (64
errors, all pre-existing), the Seatbelt real-sandbox suite (11/11) and the real-VM suite with `DI_VM=1` (14/14).

## Section 5: security acceptance

Status is **pass**, **fail** or **not run** (with the reason). "Unit" means real files and processes but the fake
backend; "real" means the real Seatbelt sandbox or a real microVM.

| Row | Status | Evidence |
|---|---|---|
| X1 No write outside scope | pass | Real Seatbelt: `X1: no write outside scope, by every write path…`; real VM: `X1 and X26` (changes reach the real folder only through apply). |
| X2 Symlink and hardlink escapes | pass | Real Seatbelt `X2`; VM: a link to `/etc/passwd` made in the guest is refused at apply (`X1 and X26`), escaping links are not staged (`workspaceStage` unit). |
| X3 Read confinement | pass | Real Seatbelt `X3`; real VM `X3/X25` (no `/Users`, `/Volumes`, no secret in the guest). |
| X4 Offline by default | pass (`none`); not run (`registries`) | Real Seatbelt `X4`; real VM `X24 (none)` (HTTPS fails, 0 sentinel hits). The `registries` half is not run: the mode is hidden because HTTPS to allowed names fails on engine 0.8.3 (D19 g). |
| X5 Environment | pass | Real Seatbelt `X5`; real VM `X5` (exactly the policy's variables, no seeded secret). |
| X6 No model text in argv | pass | Unit: `SeatbeltShellBackend.test` spawn spy, `ShellSession`/`framing` tests; VM exec arguments are app constants (`vmCreateSpec`, `bash()`), commands go on stdin. |
| X7 Framing cannot be spoofed | pass | Unit `framing`, `ShellSession` (`X7: fake sentinels, stale nonces…`). |
| X8 Timeout | pass | Real Seatbelt `X8`; real VM `X8 and X10`. |
| X9 RSS and process caps | pass | Real Seatbelt `X9`; real VM `X35` (allocation loop stopped by the guest, fork loop stops at 1,024). |
| X10 Output cap | pass | Real VM `X8 and X10` (10 MB → `[... 9984000 characters omitted ...]`); unit `framing`. |
| X11 Block beats bypass | pass | Unit `shellTools`, `McpServerManagerShell`. |
| X12 Per-command consent | pass | Unit `shellTools` (dialog with the full command, note returned, timeout = denial); real app: the command dialog rendered and answered (row 569). |
| X13 Exfiltration guard | removed | Removed by the user 2026-11-19 (D7). |
| X14 Agent isolation | pass | Real Seatbelt `X14`; real VM `X14` (own VM, folder and variables). |
| X15 Lifecycle | pass (service); not run (app quit) | Unit `ShellService` (endScope, cancelChat, endRun stop and delete working copies). A real app quit with a live VM was not run; leftovers after a crash are covered by X38. |
| X16 Stale writes | pass (unit) | `fs_edit` refuses when the real file's hash differs from the agent's read (`fsOps: refuses a file that changed since`; `FsToolService.actor` A/B tests); the shell's apply writes the real file. A two-agent run with `sed -i` was not run end to end. |
| X17 Journal | pass (VM, unit); not run (Seatbelt) | Unit `shellJournal` (create, modify, delete attributed and reverted on real files; a file changed since is left). Not run on a real VM. The Seatbelt journal (3.6B) has no unit in Appendix A and is not implemented. |
| X18 Git | pass (Seatbelt); not run (VM) | Real Seatbelt `X18`. On the VM only the control-file half ran (`git config` and hooks refused, host git runs nothing: `X1 and X26`); status, diff, log, commit and push in the guest were not run. |
| X19 `web_fetch` SSRF | pass | Unit `WebFetchService` (default suite). |
| X20 `web_fetch` content | pass | Unit `WebFetchService`, `ChatServiceWebFetch`. |
| X21 Project context | pass | Unit `ProjectContextService`, `ChatServiceProjectContext`, `MultiAgentRunCoordinatorFs`. |
| X22 Settings off | pass | Goldens: `ChatServiceShellGolden`, `MultiAgentShellGolden`, `test_shell_goldens.py`. |
| X23 Control files | pass | Real Seatbelt `X23`; unit `controlFiles`, `fsOps`, `pathPolicy`, `shellPolicy`. |
| X24 VM boundary | pass (`none`); **fail (`public`, not offered)**; not run (`registries`, `custom`) | Real VM `X24 (none)`: loopback v4/v6, LAN v4 and v4-mapped v6, private ranges, metadata, host aliases, app ports on the alias and the LAN address, a name resolving to loopback, a UDP sentinel resolver and a port-53 sentinel: 0 hits, guest-loopback positive control reachable. `public` (the engine's own profile, needed for DNS): UDP from the guest reaches a DNS sentinel on the host's port 53, so the mode is not offered (`PUBLIC_INTERNET_X24 = false`; the test fails if the flag and the measurement ever disagree). `registries`/`custom` are hidden (D19 g). |
| X25 Workspace isolation | pass | Real VM `X3/X25`; unit `workspaceStage`. |
| X26 Apply filters | pass | Real VM `X1 and X26` (`.git/config`, hooks, FIFO, setuid file, link out refused; modes from the guest's stat); unit `workspaceApply`. |
| X27 Apply gate | pass | Unit `applyGate` (real temp folders; discard leaves the real folder byte-identical; asks under bypass-all); the gate dialog renders and answers in the real app (row 569). |
| X28 Pull and conflicts | pass | Unit `workspaceApply` ledger (X28), `workspaceStage`. |
| X29 Guest-only paths | pass | Real VM `X29` (added in U23): a guest-built `node_modules` never reaches the real folder, the host's is not copied in, it stays for the scope. The per-project dependency cache of 3.2.4 was not built; the Settings text no longer claims it. |
| X30 Background jobs | pass (unit); not run (VM dev server, app quit) | Unit `JobTable`, `shellJobs`. The dev-server acceptance on a VM and an app quit with a live job were not run. |
| X31 Terminals | pass | Unit `shellPty` (per-input approval, control keys, cap, close, idle timeout, end with scope); real VM Phase 5c (Python REPL, a prompting program). |
| X32 Rules engine | pass | Unit `shellRules` (corpus 66, fuzz 10,000). |
| X33 Network escalation | pass (unit); tool hidden | Unit `shellTools` X33. `bash_request_network` is not offered in this version (D19 g). |
| X34 Profile consent | pass | Unit `shellTools`, `vmStatus`; real app: the not-set-up banner and setup button show, nothing switches to Seatbelt. |
| X35 Resources and scheduling | pass | Unit `ShellService` X35 (FIFO cap queue, 60 s failure); real VM `X35`; 5 GiB disk write stopped at the guest disk (spike G). |
| X36 Image integrity | pass | Unit `vmImage` (hash mismatch refused, pinned digest); real VM `X36` and the image setup test (uid 1000, no sudo, no setuid file, rg and jq). |
| X37 Trace | pass (unit); not run (VM network refusals) | Unit `shellTrace`. The engine does not report refused connections, so VM network refusals do not appear as `sandbox_violation` events. |
| X38 Orphans and recovery | pass | Real VM `X38` (added in U23). **Found and fixed:** the sweep read labels from the wrong place (`config().labels`; the engine keeps them in `config().spec.labels`), so on a real engine it never found an orphan. Unit `ShellService` (working copies with no scope deleted). |

## Section 6: no regression

- With the shell off, goldens are byte-identical: pass (X22).
- `microsandbox` not loaded with the shell off: pass. In the running app on a fresh profile, with 7 app processes,
  `lsof` showed better-sqlite3 mapped and nothing of microsandbox or libkrun; no VM process; no `shell` or `vm` folder
  in the data folder. The module is only reachable through one dynamic import (`vmRuntime.test` checks there is no
  static import).
- App startup time before and after: **not measured** (needs an interleaved A/B of two builds).

## Section 7: budgets (measured on the dev machine)

| Budget | Measured | Result |
|---|---|---|
| Seatbelt cold start ≤ 400 ms median | 368 ms median (393 / 368 / 368), real-sandbox budget test passes | pass |
| VM cold boot ≤ 1.5 s median | 292 ms (312, 271, 292, 293, 292) to the first command result | pass |
| Start from a warm snapshot ≤ 500 ms | no snapshot path was built; a cold boot already takes 292 ms | not applicable |
| 4 scopes ready together ≤ 4 s | 459 ms | pass |
| Idle VM resident memory ≤ 200 MB | 132 – 133 MB host RSS per `msb` (guest pages may not all be counted in host RSS) | pass, with that caveat |
| Clone of a 20,000-file tree ≤ 2 s | 1,257 ms | pass |
| Pull and apply, 1,000-file tree ≤ 120 ms (≤ 30 ms unchanged) | pull 15 ms unchanged, 16 ms with 10 changed; a whole `true` command on that root 35 ms | pass |
| Apply of 100 changed files ≤ 300 ms | 202 ms median for the command plus its apply | pass |
| Rules engine ≤ 2 ms per 1,000 characters | 0.037 ms median | pass |
| Per-command overhead (framing) | 0 – 1 ms | pass |
| Per-command overhead with Seatbelt tracking, 1,000-file write set ≤ 60 ms | Seatbelt tracking (3.6B) not built | not run |
| Idle session memory ≤ 40 MB, at most 6 live | not measured for Seatbelt; a VM scope is 133 MB host RSS (VM budget above) | not run |
| Journal snapshot ≤ 2 s | Seatbelt snapshot (3.6B) not built | not run |
| Tool result ≤ 30,000 characters; `web_fetch` ≤ 50,000 | X10, X20 | pass |

## Still blocked or not verified

1. **Network beyond offline:** `registries`, `custom`, `bash_request_network` (HTTPS to allowed names fails on engine
   0.8.3) and Public internet (X24 fails under the engine's public profile) are not offered. `vmEnginePin.test` fails
   on any pin change so both are re-tested then.
2. **Clean macOS account DMG install:** the user's step; checklist in `specs/research/clean-account-install-checklist.md`.
3. **B4 third-party repository run:** skipped by the user.
4. **Seatbelt journal (3.6B):** no unit in Appendix A; Seatbelt shell writes are not journaled.
5. **Not run end to end:** a real model calling `bash` in a chat (U17), the VM dev-server job (U18), a real app quit
   with live VMs and jobs, git commit and push inside the VM, a two-agent stale-write run.
6. **UI not built:** live streaming of a worker's shell output in the run views (rows update when the call ends); the
   per-agent shell count chip.
7. **One engine link per user:** the dev build and an installed app keep data in different folders but share
   `~/.di-vm`; whichever sets the VM up second is refused ("…is not the app's link; remove it…").
8. **Signing:** builds sign and verify with the keychain identity (timestamp retries in `scripts/codesign-retry`);
   notarisation is not possible with an Apple Development identity. Every nested binary inherits the hypervisor
   entitlement (electron-builder 26 has no per-file entitlements).
9. **Startup time** before and after: not measured.
