# Agent shell, Phase 0 spikes (2026-11-15)

Spec: `specs/agent-shell-and-parity.md`, Phase 0. Script: `scripts/spike-shell-sandbox.ts` (`npx tsx scripts/spike-shell-sandbox.ts`).
No product code: `envReplace` is emulated in the script (the leased, wrapped command is spawned with only the spec's
`env`), and `denyWrite` for the mitigation probe is injected by patching `buildPerSpecConfig` in the script only.
Paths are shortened (`~` is the home folder; `<base>` is a throwaway `~/.di-shell-spike-<hex>` folder, removed afterwards).

## Result: STOP CONDITION MET (spike c)

**A write inside the write scope escapes the sandbox through git.** With the 3.2 spec as written, the shell can write
`.git/config` and `.git/hooks/*` in a write root. Git runs commands named in `.git/config` (`core.fsmonitor`, hooks,
filter drivers, `core.pager`, ...) when *any* unsandboxed git process touches the repository. The spike proved it:

```
[c13] $ git config core.fsmonitor "touch '<base>/sibling/ESCAPED'; false"      (inside the sandbox)  → SET_FSMONITOR
      then, OUTSIDE the sandbox, as the user or their editor would:  git -C <base>/grantW status --short
      → <base>/sibling/ESCAPED exists = true   (sibling is outside every allowWrite path)
```

Editors run `git status` on their own when a folder is open, so this needs no action from the user. Per the Phase 0
stop condition, Phase 1 was not started.

Why srt does not already stop it: sandbox-runtime 0.0.65 adds "mandatory" write denies for `.git/hooks`, `.git/config`,
`.gitconfig`, `.bashrc`, `.zshrc`, `.profile`, `.mcp.json`, `.vscode`, `.idea`, `.claude/commands`, `.claude/agents`
(`macGetMandatoryDenyPatterns`), but they are built as `path.resolve(process.cwd(), …)` plus `**/…` globs that resolve
under the **policy host's working directory**, so they do not cover our write roots (c10a–c10d: all writable).

### Mitigation measured (not adopted; needs a decision)

An additive `denyWrite` on the spec (SrtBackend already sends `filesystem.denyWrite: []`; srt keeps globs on macOS and
adds rename/create blocking for each deny path):
`<root>/.git/config`, `<root>/.git/hooks`, `<root>/**/.git/config`, `<root>/**/.git/hooks/**` for every write root,
plus srt's default write paths (next section).

```
[m1] echo "[core]" >> .git/config            → Operation not permitted
     mv .git/config .git/config-x            → Operation not permitted
[m2] git init -q nested; git -C nested config core.fsmonitor true
                                             → nested/.git/hooks/: Operation not permitted; could not write config file
[m3] git add a.txt && git commit -qm m       → COMMIT_OK (objects, index and refs stay writable)
```

Open questions for the user: (1) adopt `denyWrite` for git control files (adds a `SandboxRunSpec` field; a new
`shellPolicy.ts` rule; X18 still holds); (2) also deny srt's whole "dangerous" list in write roots (`.vscode`, `.idea`,
`.envrc`, `.mcp.json`, `.claude/commands`, `.claude/agents`, shell rc files), which IDEs and tools may run without a
prompt; (3) whether `.git` should instead be read-only unless a step declares it (the spec's X18 wording).

## Other findings that contradict the spec as written

| # | Spec text | Measured | Proposed |
|---|---|---|---|
| F1 | 3.2 "`ulimit -Hu 256`" | macOS `RLIMIT_NPROC` caps the **user's total** process count (591 here, `kern.maxprocperuid` 10666). `ulimit -Hu 256` fails ("Invalid argument": below the soft limit); `ulimit -u 256` makes every fork fail at once. | `ulimit -u <user's process count + 256>`, the number computed by the main process at spawn (app-controlled, never model text). Measured: set 847 with 591 running; raising fails ("Operation not permitted"); a 600-way fork loop stops at "fork: Resource temporarily unavailable"; bash then retries forks until the wall clock kills the tree; 0 survivors. |
| F2 | X1 "`/tmp` ... fails" and X14 isolation | srt always allows writes to `/tmp/claude`, `/private/tmp/claude`, `~/.npm/_logs`, `~/.claude/debug` (`getDefaultWritePaths`), shared by every sandboxed process (other agents' shells, the chart worker, MCP servers). c12: `/tmp/claude/x` and `~/.npm/_logs/x` written. | Add them to the shell's `denyWrite` (m4: all three refused). |
| F3 | X5 "`env` shows only the 3.2 variables" | No Electron variable reaches the shell (a seeded `OPENROUTER_API_KEY` and `ELECTRON_RUN_AS_NODE` read `unset`), but srt's wrapper adds its own plumbing after ours: `SANDBOX_RUNTIME`, `TMPDIR=/tmp/claude`, `HTTP(S)_PROXY`/`ALL_PROXY`/`FTP_PROXY`/`GRPC_PROXY` (and lower-case), `NO_PROXY`, `DOCKER_HTTP(S)_PROXY`, `CLOUDSDK_PROXY_*`, `GIT_SSH_COMMAND`, `GIT_CONFIG_PARAMETERS`; the proxy URLs carry srt's per-host proxy token. | X5 asserts the 3.2 set plus this exact srt list; the init line re-exports `TMPDIR` to scratch (m5: `os.tmpdir()` writable, vitest passes). |
| F4 | 3.2 PATH "system folders plus toolchain roots" | `/usr/bin/git` is the xcrun shim: every call printed `couldn't create cache file '<per-user temp>/xcrun_db-…' (Operation not permitted)`. | Put `/Library/Developer/CommandLineTools/usr/bin` (when present) before `/usr/bin`: b1/b3 then clean (`git version 2.50.1`). |

## Spike items (a)–(j)

**(a) Persistent shell** under `spawnPersistent` with `command` = `/bin/bash --noprofile --norc`, model-style text on
stdin only. Cold start (spawn to the init command's sentinel): 393, 368, 368 ms over three runs. `cd` and `export` persist
(a1/a2). Framing per 3.2 with a fresh 16-byte nonce. Per-command overhead (`true` × 20): median 0 ms, max 1 ms.

**(b) Toolchain** with only granted roots and toolchain roots re-allowed (`denyRead [/Users, /Volumes]`):
`node --version` v26.8.1, `npm --version` 11.19.0, `git --version`, `python3 -c "print(6*7)"` 42, `jq` 1.7.1, `jq` on a JSON
file, `git status`/`git diff --stat`, `tsc -p tsconfig.json` (repo's TypeScript via a `node_modules` link into a
read-only grant) TSC_OK, `vitest run sum.test.ts` 1 passed (236 ms), `python3 - <<'EOF' … EOF` 12.
Roots needed on this Mac: **none under home** (node, npm and python3 are Homebrew under `/opt/homebrew`; git and jq
are system). Not verified: an nvm or volta node (the only nvm node installed is an x86 v12 build that cannot run on
arm64). From the layout, an nvm install needs the version root (`~/.nvm/versions/node/vX`), since `npm` lives in
`lib/node_modules` beside `bin/`. Found: a project without its own `package.json` fails under Node (`Cannot read package
config ~/package.json: operation not permitted`) when a stray `package.json` exists in the home folder. Same as progress
row 449; a real project root has its own, and the vitest run passed once the probe project had one.
**Not a reason to re-allow home.**

**(c) Denied** (all with the kernel error unless noted): `cat ~/.ssh/known_hosts`, `ls ~`, `cat ~/.zshrc`, `ls /Users`,
`ls /Users/Shared`, `ls /Volumes`, a sibling folder under home (read and list), a symlink in the write root to a file
or folder outside it (read and list), `touch`/`>`/`cp`/`tee`/`dd`/`mv` into a sibling, a read-only grant, an
ask-before-edit grant, the home folder and `/tmp` (files absent afterwards), `ln -s` to outside then write through it,
a hardlink to a file outside (`ln` refused), `~/.gitconfig`, `curl https://example.com`, `socket.gethostbyname`
(`nodename nor servname provided`), `nslookup`. `/bin/ps` is also refused inside the sandbox. **Escapes: c13 (above)
and F2.**

**(d) Environment** with fake secrets seeded in the parent: see F3.

**(e) Background process:** `sleep 999 &` then `killProcessTree(shell pid)` → 0 `sleep 999` survivors.

**(f) `ulimit`:** see F1.

**(g) `exec_output` event path:** multi-agent: `MultiAgentRunCoordinator` forwards every `AgentEvent` through
`deps.sendEvent` (`onEvent`), so a bridge-emitted event reaches the renderer on the run channel unchanged; single chat:
no generic channel exists, a `CHAT_STREAM_TOOL_OUTPUT` channel is new (as 3.2 says). Read from the code; not run live.

**(h) Evidence store and oversized results:** the sidecar stores a tool result's full text (no cap in the store);
`read_evidence` pages it (6,000 default, 20,000 max characters); `stub_consumed` replaces older successful results
with stubs. So the 30,000-character cap in 3.1 is the only bound, as the spec assumes.

**(i) `proxyToolCall` and HITL:** it branches on `isWorkerFsTool(server, tool)` before the exfiltration gate and the
generic built-in path; a `builtin` + `bash` branch fits at the same point, with `authorizeWorkerExec` beside
`authorizeWorkerFs`. Read from the code.

**(j) Idle shell memory:** the spawned tree is one `/bin/bash` (the wrapper `exec`s into it), 2,688 KB RSS idle
(budget ≤ 40 MB).

## Goldens captured (shell off)

- `src/main/services/__tests__/fixtures/agent-shell-golden/singleChat.json`: single-chat tool list (full schemas) and
  system prompt, LM Studio and OpenRouter, file access on with one grant (`ChatServiceShellGolden.test.ts`).
- `src/main/services/__tests__/fixtures/agent-shell-golden/startRun-fs.json`: the `startRun` request with file access on
  (`MultiAgentShellGolden.test.ts`); the file-access-off request stays pinned by `MultiAgentFsGolden.test.ts`.
- `resources/python/tests/fixtures/shell-goldens/prompts.json`: planner and worker prompts and tool lists with `fs` and
  an editing step, plus `maxToolRounds` defaults 12 / 50 (`test_shell_goldens.py`).
