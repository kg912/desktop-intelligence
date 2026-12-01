# Agent shell v3 goal: state (specs/agent-shell-v3.md, section 10)

Edited in place after every unit (unlike `progress.md`). Status: `todo`, `doing`, `done`, `waiting` (a dependency is
blocked), `blocked-interrupted`, `blocked-decision`. Baseline: version 3.4.95 (CLAUDE.md rewrite, progress row 573).

Mockups: all four screens of `specs/designs/agent-shell-v3-mockups.html` approved by the user 2026-12-01 (screen 4 is
multi-agent and the run commit panel). No unit is waiting on a decision.

| Unit | Status | Commit | Note |
|---|---|---|---|
| W1 | done | 3.4.97 | Cause: askBeforeEdit shown as read-only; guest .git reaching the host was v2 X18 by design (corrected in W2) |
| W2 | done | 3.4.98 | PathOutcome/ReachedDisk; .git internals never applied; Y1 property test |
| W3 | done | 3.4.99 | Banner first; isError; kept entries survive pulls |
| W4 | done | 3.4.100 | Worker isError -> toolError; only denials are not approved |
| W5 | done | 3.4.101 | describeWorkspace and notes; first result of a scope |
| W6 | done | 3.4.102 | S1 passed (nested read-only .git mount); S2 passed; git write refusals; guest-git banner; Seatbelt .git deny |
| W7 | done | 3.4.103 | GitCommitService; Y10/Y11 canaries |
| W8 | done | 3.4.104 | git_commit tool, dialog in every mode; lazy load |
| W9 | done | 3.4.105 | FILES AND THE SHELL block; cross-referenced descriptions; shell-on golden |
| W10 | done | 3.4.106 | Worker block with per-step map; workers cannot commit |
| W11 | done | 3.4.107 | Round notice at 70 % and cap - 2, both surfaces |
| W12 | done | 3.4.108 | shell_apply_report and git_commit traces |
| W13 | done | 3.4.109 | Worker views: per-run 2 MB store, IPC, useShellViews |
| W14 | done | 3.4.110 | useAccordion and motion CSS |
| W15 | done | 3.4.111 | View model; stderr merged (finding) |
| W16 | done | 3.4.112 | ShellBlock, groups; ShellToolBlock removed |
| W17 | done | 3.4.113 | ShellPane drawer |
| W18 | done | 3.4.114 | Focus view renders ShellBlock from views |
| W19 | done | 3.4.115 | Run changes panel and Commit… |
| W20 | done | 3.4.116 | Copy sweep |
| W21 | done | 3.4.118 | Y18 replay (VM+Seatbelt, chat+worker); CDP motion check all pass after two fixes; 200 blocks 75 ms; packaged smoke pass |
| W22 | done | 3.4.119 | Close-out and CLAUDE.md |
