# Agent shell v3: findings (W1)

Spec: `specs/agent-shell-v3.md`. Re-verified from the code at 3.4.95 on 2026-12-01. Tests:
`src/main/services/shell/__tests__/shellV3Incident.test.ts` (the incident as `it.fails` cases; each unit that fixes one
turns it into `it`).

## The cause of the "(read-only)" note

The user's folder was granted **with write access and "Ask before edits" on**. Not a read-only grant.

- `buildShellPolicy` (`shellPolicy.ts`) gives a root `access: 'write'` only when `g.access === 'write' && !g.askBeforeEdit`.
  Every other root becomes `access: 'read'`, so the `askBeforeEdit` reason is lost there.
- `planApply` (`workspaceApply.ts`) counts every change under a root with `access !== 'write'` as `skipped.readOnly` and
  writes `[not applied: N files in <root> (read-only)]`. One word covers two different causes.
- `fs_edit` worked in the same folder because the file tools ask per edit under "Ask before edits" (the inline approval
  card). The shell never applies such a root back (v2 D6), and its note named the wrong reason.
- Test: `cause of "(read-only)"` (passes, documenting today's behaviour). The 1 MB `progress.md` played no part: the
  file is far under the 50 MB per-file limit, so it was dropped for the root's policy, not its size.

V2's split follows from this: the root needs its own reason (`ask-before-edit-root` as opposed to `read-only-root`).
`ShellRoot` therefore has to carry why it is not applied (W2).

## Section 0 facts: checked

| Fact | Result |
|---|---|
| `ShellService.apply` builds the outcome as bracket lines after the output; no per-path "not reached" record; nothing orders a banner first | Confirmed (`ShellService.apply`, `runNow`: `text += after.lines`). |
| D6: read-only and `askBeforeEdit` roots are never applied | Confirmed. The incident root was `askBeforeEdit` (above). |
| `.git`: control files filtered at apply; `GIT_SAFE` only decides auto-run | Confirmed. Under `auto-in-sandbox` on the VM every parsed command runs without asking, `git commit` included (`shellRules.decide`). Only `.git/config` and hooks are filtered. Objects, refs and `HEAD` written by a guest commit are **not** control files, so they reach the user's `.git` when the root is applied back. That is worse than the spec assumed. In the incident the root was not applied, so nothing reached disk. Shell git must therefore be refused up front (V4a), and the guest's `.git` must also be guarded (V4b). |
| `bash` description says changes are applied "except git configuration, hooks, secrets and files you may not edit" | Confirmed (`BASH_TOOL`). |
| Worker bridge returns `{ approved: r.ok, text }`; the sidecar shows `approved == False` as "Tool request denied" | Confirmed, but only for **pre-run** refusals (deny rule, not ready, consent refused, blocked agent). A change refused or dropped **at apply** comes back as `ok: true` with a bracket note, so the worker sees success, not a denial (test `Y4`). Either way the model never gets a tool error. The sidecar already has a recoverable tool-error path (`HitlResponse.toolError`, used by the file tools), so W4 reuses it. |
| Base prompt says no shell is needed and not to use the shell for Python; **the single-chat prompt has no shell block at all** | **Differs.** The base prompt lines are confirmed (`SystemPromptService.ts` 47 and 108). But single chat already has a `SHELL` system part, `ShellTools.systemPart`, added by `ChatService` when the shell is offered. It states where commands run and that changes are "applied back, except git configuration, hooks, secret files and files in folders you may not edit". It says nothing about per-root apply or routing. W9 replaces it with the routing block of 3.4; it does not add a second block. Shell-off output is unchanged either way. |
| `ShellToolBlock.tsx` is used only by `MessageBubble`; multi-agent renders `ToolCard` from previews | Confirmed. |
| `.accordion-body` and the 300 ms mounted-after-close pattern; `ClaimsDrawer` is the drawer pattern | Confirmed (checked again in W14 and W17). |

None of these contradicts a decision. The design proceeds as written.

## Guest commits reach the host `.git`: v2 by design, reversed by V4

On a VM root the shell may write (write access, no "Ask before edits"), everything a guest `git commit` writes under
`.git` is applied back to the user's real repository: `HEAD`, `index`, `refs/`, `objects/`, `logs/`. Only `config`,
`config.worktree` and `hooks` are control files. Test `Y7 at apply` reproduced it: the host `HEAD` became the guest's
`ref: refs/heads/evil`.

- **It is v2's designed behaviour, not an escape.** v2 row X18 says "`git commit` works only when `.git` is in the write
  set", and `workspaceApply.test` asserted it ("a git commit in the copy applies objects, refs and the index but never
  config or hooks"). No repository code runs on the host, because config and hooks are filtered.
- The spec's section 0 and CLAUDE.md §8 both assumed guest commits were dropped at apply. **That assumption was wrong.**
  In the incident the root was `askBeforeEdit`, so nothing was applied, and that is the only reason the phantom commit
  stayed in the sandbox.
- V4 ("the guest never changes the user's git history") replaces X18's commit clause with something stricter.
  Strengthening a v2 row is allowed; weakening one is not. W2 refuses every path under any `.git` folder at apply
  (`policy: git`), and the v2 test is ported to the v3 rule.
- W6 adds V4a (refuse up front) and V4b (guard the guest's `.git`). It also applies V4 to the Seatbelt profile, whose
  deny globs leave `HEAD` and `refs` writable (v1 X18 again).
- It was first recorded (W1, progress row 575) as a section 11 stop-condition finding. On reading v2 X18 it is not a
  boundary failure, only the old rule, which this goal replaces. The section 11 stop still applies if a test shows a
  host `.git` change **after** W2 and W6.

## Reproduced (failing until fixed)

- **Y2** (W3): an `askBeforeEdit` root plus `echo x >> progress.md` on a 1 MB file. The result's first line is
  `exit 0 …`, not the policy banner.
- **Y6** (W6): `git add -A && git commit -m …` reaches the guest (the fake backend answers `command not found`; the
  real VM runs it).
- **Y7 at apply** (W2): a guest commit on a writable root moves the host `HEAD` (above).
- **Y4** (W4): a worker change refused at apply (a blocked name) gives `{ approved: true }` with no `isError`.

## W7: where `git_commit`'s allowed paths come from

3.5 says paths must be in "the change journal of this chat or run (`FsChangeJournal`, shell and `fs_*` entries)". In a
**single chat**, only shell changes are in a journal: `fs_edit` and `fs_write` are not journaled (CLAUDE.md §7, deferred
by V16). If 3.5 were read literally, a file written with `fs_write` in a chat could never be committed. That is the
incident's own case: rewrite `CLAUDE.md`, then commit it.

`GitCommitService` therefore takes the allowed paths from its caller. W8 builds the single-chat list from the shell
journal (`commands` run) plus an in-memory record of the paths `fs_edit` and `fs_write` changed in that chat. That record
holds paths only: no pre-image and no undo, so it is not the journaling V16 defers. Workers' `fs_*` writes and shell
applies are both in `FsChangeJournal`, which the run panel (W19) reads.

## W15: stdout and stderr cannot be told apart

3.8 and Y22 ask for a stderr filter in the pane ("All / stdout / stderr", "stderr in red"). The v2 framing runs every
command as `{ <command>; } 2>&1 </dev/null` in `framing.ts` and the Seatbelt and VM job paths, so both backends return
one merged stream. X7 (framing cannot be spoofed) rests on that single stream and its sentinel line.

Telling the streams apart would mean changing the framing, and an async marker on stderr could be reordered past the
sentinel. That weakens a v2 section 5 boundary, which this goal forbids, so it is not done. Instead:

- the view model keeps one `output`;
- the pane has the All tab, with stdout and stderr shown but disabled, carrying the reason "Commands run with stderr
  merged into stdout (2>&1), so the two cannot be told apart.";
- the close-out reports Y22's stdout and stderr filter as **fail (by design: merged stream)**, not as pass.
