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

## Escape found: a guest commit reaches the host `.git` (stop-condition finding)

On a VM root the shell may write (write access, no "Ask before edits"), everything a guest `git commit` writes under
`.git` is applied back to the user's real repository: `HEAD`, `index`, `refs/`, `objects/`, `logs/`. Only `config`,
`config.worktree` and `hooks` are control files. Test `Y7 at apply` reproduced it: the host `HEAD` became the guest's
`ref: refs/heads/evil`.

- No repository code runs on the host. But the guest **can change the user's git history**, which is exactly what V4
  forbids. CLAUDE.md §8 says the opposite ("a guest `git commit` … is dropped at apply"); that is wrong for writable
  roots.
- The Seatbelt profile writes the real folder directly. Its deny globs cover the `.git` entry, `config` and `hooks`,
  but not `HEAD` or `refs`. So a Seatbelt `git commit` changes the real repository by design (v1 X18), and V15 and Y7
  bring it under V4.
- **Handling:** this is the section 11 stop condition ("a test shows the guest can change the host's `.git`"), found
  **before** the fix. The fix only tightens the boundary, so the line of work continues with the strictest version:
  - W2: apply refuses every path under any `.git` folder, not just control files.
  - W6: V4a (refuse git write commands up front), V4b (guard the guest's `.git`), and the Seatbelt deny for the whole
    `.git` folder.
  - Nothing is relaxed, and no rule or test is weakened.
  - If a later test still shows a change to the host `.git` after those fixes, the line stops as section 11 says.

## Reproduced (failing until fixed)

- **Y2** (W3): an `askBeforeEdit` root plus `echo x >> progress.md` on a 1 MB file. The result's first line is
  `exit 0 …`, not the policy banner.
- **Y6** (W6): `git add -A && git commit -m …` reaches the guest (the fake backend answers `command not found`; the
  real VM runs it).
- **Y7 at apply** (W2): a guest commit on a writable root moves the host `HEAD` (above).
- **Y4** (W4): a worker change refused at apply (a blocked name) gives `{ approved: true }` with no `isError`.
