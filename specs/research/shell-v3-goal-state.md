# Agent shell v3 goal: state (specs/agent-shell-v3.md, section 10)

Edited in place after every unit (unlike `progress.md`). Status: `todo`, `doing`, `done`, `waiting` (a dependency is
blocked), `blocked-interrupted`, `blocked-decision`. Baseline: version 3.4.95 (CLAUDE.md rewrite, progress row 573).

Mockups: all four screens of `specs/designs/agent-shell-v3-mockups.html` approved by the user 2026-12-01 (screen 4 is
multi-agent and the run commit panel). No unit is waiting on a decision.

| Unit | Status | Commit | Note |
|---|---|---|---|
| W1 | todo | | Reproduce the incident as failing tests; findings file |
| W2 | todo | | PathOutcome / ReachedDisk, exhaustiveness property test |
| W3 | todo | | Banner, isError, ChatService minimal diff |
| W4 | todo | | Worker bridge isError to the sidecar tool-error path |
| W5 | todo | | Workspace map and capability notes |
| W6 | todo | | .git policy: spikes S1, S2; git write refusals; guard; banner |
| W7 | todo | | GitCommitService and canary tests |
| W8 | todo | | git_commit tool, dialog kind, wiring |
| W9 | todo | | Routing block, tool descriptions, single-chat prompt, goldens |
| W10 | todo | | Worker SHELL paragraph, RunRequest context, pytest, goldens |
| W11 | todo | | Round-budget notice, both surfaces |
| W12 | todo | | Observability events |
| W13 | todo | | Multi-agent structured view transport and store |
| W14 | todo | | useAccordion, CSS motion, reduced motion |
| W15 | todo | | shellResult view model |
| W16 | todo | | ShellBlock, grouping, gallery |
| W17 | todo | | ShellPane drawer |
| W18 | todo | | Mockup screen 4 approved by the user 2026-12-01 |
| W19 | todo | | Mockup screen 4 approved by the user 2026-12-01 |
| W20 | todo | | Copy sweep |
| W21 | done | 3.4.118 | Y18 replay (VM+Seatbelt, chat+worker); CDP motion check all pass after two fixes; 200 blocks 75 ms; packaged smoke pass |
| W22 | todo | | Close-out, CLAUDE.md shell sections |
