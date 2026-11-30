# Agent shell goal: state (specs/agent-shell-and-parity.md v2, section 10)

Edited in place after every unit (unlike `progress.md`). Status: `todo`, `doing`, `done`, `waiting` (a dependency is
blocked), `blocked-interrupted`, `blocked-decision`.

| Unit | Status | Commit | Note |
|---|---|---|---|
| Phase 0b | done | 3.4.79 | Spikes done (`agent-shell-spikes.md`, "VM"). User decisions 2026-11-30 recorded in D19: pinned pair microsandbox@0.8.3 + platform package; image derived locally from a digest-pinned base and patched; MSB_HOME via a short symlink. Remaining spikes for U15: symlink socket path, setuid removal by patching. User step: clean-account DMG install check. B4 third-party run: not run (skipped by the user). |
| U1 | done | 3.4.60 | `buildShellPolicy` (neutral `ShellPolicy`, hash), `shellScopeKey`, `isBareHostName`; v1 `buildShellSpec` unchanged |
| U2 | done | 3.4.62 | `ShellBackend` / `ShellHandle` (mounts at start; jobs and ptys stream to sinks; the job ring and `readJob` belong to JobTable, U18), `FakeShellBackend` |
| U3 | done | 3.4.61 | `frameCommand` (builtin printf), `FrameParser` (streams, holds a possible frame prefix), `OutputCap` / `capOutput` |
| U4 | done | 3.4.63 | `ShellSession.ts` over an injected process (ChildProcess or a VM adapter); the parked test returned unchanged (14) plus 6; written once, no interruption this time |
| U5 | done | 3.4.64 | `SeatbeltShellBackend` (ShellSession over spawnPersistent, jobs as sibling sandboxed shells, RSS watch; no pty or escalation on this profile). Real-sandbox X1–X5, X8, X9, X14, X18, X23 pass; found and fixed the hooks deny glob (srt strips a trailing `/**`). |
| U6 | done | 3.4.65 | `stageRoot` (clone, `cp -c` probe, caps, filters), `pullRoot` (real side wins), `walkTree`, `excluded` |
| U7 | done | 3.4.66 | `planApply` (filters, consent, ledger, per-command caps) and `executeApply` (journal hook, temp+rename, manifests); staging now recreates empty folders |
| U8 | done | 3.4.67 | `gateCheck`, `gateMessage`, `gatedApply` (thresholds, journal-cap ask, approve or discard), `discardCopy` |
| U9 | done | 3.4.68 | `parseCommand` (strict lexer, simple commands, redirects, wrapper forms), `visibleWords` |
| U10 | done | 3.4.69 | `decide` (deny → bypass → ask → allow → trust → mode), `matchesRule`, `isSafe`, `suggestPattern`, `sanitizeAgentRules`; X32 corpus 66, fuzz 10,000 |
| U11 | done | 3.4.70 | `ShellToolingSettings` in its own record `AppSettings.shellTooling` (contradiction recorded in row 548: Phase 2 lists the fields in AgentToolsSettings but also requires the existing two-key tests to pass), `sanitizeShellToolingSettings`, IPC `shell:getSettings` / `shell:saveSettings`, preload |
| U12 | done | 3.4.71 | `ShellService` (scopes, staging, pull/apply/gate per command, caps 60/240, FIFO cap queue, idle stop, end of scope/chat/run, launch sweep with a temp-file log); `kept` set for unapplied guest changes |
| U13 | done | 3.4.72, 3.4.73 | a: `shellTools.ts`, `authorizeWorkerExec` / `shellLayers` / `shellDialog`; b: `workerShellTools.ts`, coordinator routing and shell lifecycle, `shellInstance.ts` (Seatbelt backend only; VM not ready until U15), launch sweep and quit |
| U14 | done | 3.4.74 | `ShellRunContext` in `fs.shell`; planner and worker SHELL paragraphs; per-step `shell` access; D10 rounds via `shellToolRounds`; follow-ups without the shell; coordinator sends `fs.shell` (only with file access, recorded) |
| U15 | done | 3.4.81–3.4.85 | runtime + MSB_HOME link, locally derived image with our hash, `VmShellBackend` (guest modes in apply), readiness + self-test (336 ms), wiring and IPC, packaged runtime boots (291 ms). User steps: clean-account DMG install check; signed builds need the hypervisor entitlement inherited (signing currently fails on onnxruntime-node, pre-existing). Known: HTTPS through domain rules fails on 0.8.3 (registries, custom hosts, escalation work for HTTP only) |
| U16 | done | 3.4.75 | `shellJournal.ts` (pre-images, call attribution, cap → gate, commit/abort), `revertShellCall`; wired for runs and single chat (`commands`); `revertShellCommand` (IPC and UI in U22). Not covered: the Seatbelt journal of 3.6B (no unit in Appendix A) |
| U17 | done | 3.4.76 | ChatService: shell schemas after the file tools (not in MTPLX lite), SHELL part after FILE ACCESS, dispatch (native and mid-stream) through ShellTools with the turn signal and call id, `CHAT_STREAM_TOOL_OUTPUT`; chat delete ends the shell. Acceptance run (real provider) not run: VM not ready, keys are the user's |
| U18 | done | 3.4.78 | `JobTable.ts` (1 MB ring, cursor, cap, lifetime, exit lines), `bash { background }`, `bash_output`, `bash_kill` (never prompt), idle stop deferred while jobs run, jobs end with the scope; dev-server acceptance not run (needs the VM; Seatbelt forbids binding) |
| U19 | done | 3.4.86 | `pty_start/write/read/close`; start always asks with the two choices; per-input approval unless typing allowed (trust and bypass imply it); ANSI-stripped transcript in a second JobTable (2 per scope, 15-min idle from last input); VM tty exec; Seatbelt refuses; Phase 5c acceptance passes on a real VM |
| U20 | done | 3.4.77 | X37 trace to `shell-events.jsonl`: shell_decision, shell_profile, shell_escalation, shell_start, shell_exec (applied counts, refusals, not applied, gate, duration), shell_end, each with agent, scope, backend, VM id, policy hash; renderer run events (exec_output etc.) wait for U22 |
| U21 | done | 3.4.87 | v2 mockups approved by the user 2026-11-30; label "Run directly on the Mac" (spec updated, copy test unchanged) |
| N1 | done | 3.4.88 | D19 (g): named hosts and escalation hidden (`NAMED_HOSTS_HTTPS`, pin test); Public internet built behind `PUBLIC_INTERNET_X24` and NOT offered: X24 fails under the engine's public profile (host port 53 reachable), and without it no name resolves |
| P1 | done | 3.4.90 | entitlementsInherit (hypervisor), non-darwin binaries excluded, signing fixed (Apple timestamp service retried per call), `npm run smoke:packaged-vm` passes on the signed build; clean-account checklist is the user's step |
| U22 | todo | | UI |
| U23 | todo | | close-out |
