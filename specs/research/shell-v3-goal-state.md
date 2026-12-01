# Agent shell v3 goal: state (specs/agent-shell-v3.md, section 10)

Edited in place after every unit (unlike `progress.md`). Status: `todo`, `doing`, `done`, `waiting` (a dependency is
blocked), `blocked-interrupted`, `blocked-decision`. Baseline: version 3.4.95 (CLAUDE.md rewrite, progress row 573).

Mockups: screens 1 to 3 of `specs/designs/agent-shell-v3-mockups.html` approved by the user 2026-12-01. **Screen 4
(multi-agent and the run commit panel) is not yet approved**: W18 and W19 stay `blocked-decision` until the user says so
(change them to `todo`, or say so in the resume message).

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
| W18 | blocked-decision | | Needs user approval of mockup screen 4 |
| W19 | blocked-decision | | Needs user approval of mockup screen 4 |
| W20 | todo | | Copy sweep |
| W21 | todo | | Incident replay, CDP motion check, packaged smoke |
| W22 | todo | | Close-out, CLAUDE.md shell sections |
