# Contributing to Desktop Intelligence

Thanks for helping. This file describes how work lands in this repo. It mirrors the
rules in `CLAUDE.md`; when the two disagree, the code and `CLAUDE.md` win — fix this
file in the same change.

## Getting started

1. Read `CLAUDE.md` — it is the map of the codebase (stack, providers, architecture,
   tool surface, file-access model, agent shell, multi-agent, skills, RAG, UI, testing).
2. Read the spec for your area under `specs/` before changing it. Specs carry the
   decision numbers (D-numbers) that code comments cite.
3. Do **not** read `progress.md` end to end. Read the last ~15 rows for current
   context, then grep it for your area.

## Setup

```bash
npm install
npm run test:sidecar:setup   # create the Python sidecar venv
```

Native modules must stay in `asarUnpack` (see `CLAUDE.md` §3). After any native-module
install, run `electron-builder install-app-deps`.

## Making a change

- **Read the file before editing it.** State what you found.
- **Trace the whole path** — a bug lives between the user's click and the provider's
  payload. Find the actual point, not the plausible one.
- **Fix one thing at a time.** No refactors inside a bug fix, no features inside a
  refactor.
- **Respect the frozen stack.** Ask before adding a dependency (`CLAUDE.md` §3).
- **Preserve the aesthetic** — dark only, no white backgrounds (`CLAUDE.md` §12).
- **Never use git worktrees.** Work in the main checkout.

## Testing & gates

| Command | What it runs |
|---|---|
| `npm test` | `npm rebuild better-sqlite3 && vitest run` (also the pre-commit hook) |
| `npm run typecheck` | `tsc` on `tsconfig.json` + `tsconfig.node.json` |
| `npm run test:faults` | fault harness + HITL chat faults |
| `npm run test:geometry` | separate config |
| `npm run smoke:packaged-vm` | packaged VM boot |

The renderer `tsc` (`tsconfig.web.json`) has pre-existing errors — do not report them
as regressions and do not "fix" them in an unrelated change.

Test the packaged `.dmg`, not just dev, for anything touching native modules, asar,
IPC or the VM.

## Commit rules

- Bump `package.json` version in the same commit as the change.
- Append **one** row to `progress.md` (append only, never edit existing rows). Use
  `max + 1` for the row number, not `count + 1`.
- Commit locally. **Never push** — the maintainer pushes.
- The husky pre-commit hook runs `npm test`.

### `progress.md` row format

```
| {next} | {YYYY-MM-DD} | {files} | {what was done — be specific} | ✅ Done |
```

Status: `✅ Done` · `🔴 OPEN` · `🟡 Minor` · `🚧 In Progress` · `❌ Abandoned`

Rows are long and detailed by design: what changed, what was found and fixed, what was
tested and how, and what was deliberately not done.

## Documentation

- `ReadMe.MD` and the docs it links are the public-facing documentation. Keep them in
  step with shipped features.
- `CHANGELOG.md` records notable changes. Add an entry for user-visible work.
- `AGENTS.md` is a one-line pointer to `CLAUDE.md`. Keep it that way.
