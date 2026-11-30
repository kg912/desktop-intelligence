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

---

# VM (Phase 0b, 2026-11-30)

Spec: `specs/agent-shell-and-parity.md` Phase 0b. Script: `scripts/spike-shell-vm.mjs`
(`MSB_HOME=<short dir> node scripts/spike-shell-vm.mjs <throwaway node_modules> <section>`). The SDK was a throwaway
`npm i --no-save --ignore-scripts microsandbox@0.8.3 @superradcompany/microsandbox-darwin-arm64@0.8.3` in a folder
outside the repository; **it is not a dependency** and no product code uses it. Host: Apple Silicon (arm64), 64 GB,
18 cores, macOS 27.2, Node 26. Image for most probes: `node:24-bookworm` (linux/arm64), pinned by digest in X36.

## Result: NOT READY FOR U15 — three items need the user (below); no escape found

| Stop condition (Phase 0b) | Result |
|---|---|
| Clean-Mac install from the built DMG boots a VM with no manual step (D19) | **not run: blocked.** Needs the dependency in the build (approval first) and a clean macOS account (creating one needs admin rights; left to the user). Nothing below contradicts it: the runtime needed no install step, no `~/.microsandbox`, no Homebrew or CLI (A1). |
| VM runs in the packaged, signed app | **not run: blocked** (same reason). The app is not code-signed today (no `identity`/`hardenedRuntime` in `build`); `msb` carries its own ad-hoc signature with the entitlements (A2). |
| Egress to host loopback, private, metadata can be denied | **pass** (F, every probe refused, 0 packets at the host sentinels) |
| Streaming exec with stdin | **pass** (C) |
| Guest can read or write a host path that is not mounted | **pass as uid 1000; see J2:** guest *root* can write the engine's own per-sandbox state share `/.msb`. |
| Warm start over 3 s median | **pass** (267 ms create-to-exec, B) |
| Package withdrawn, unpinnable or licence change | **pass with a defect:** Apache-2.0, exact versions pinnable, but 0.8.1–0.8.3 dropped `optionalDependencies` (A1). |

## Decisions needed (asked in the close-out of this phase; recorded as `blocked-decision`)

1. **Dependency shape (A1).** 0.8.x needs a second, explicit dependency `@superradcompany/microsandbox-darwin-arm64`
   (the goal allows only `microsandbox`), or pin 0.7.16, the last version that still lists it (older API, not spiked).
2. **`MSB_HOME` location (A3).** It must be at most 53 bytes, so it cannot live in the app's data folder
   (`~/Library/Application Support/Desktop Intelligence` is already longer for most home folder names).
3. **Guest image (J, J2, X36).** The stock image ships setuid binaries, runs as root by default and lacks `rg` and `jq`;
   the spec's image needs to be built and hosted somewhere pinned by digest (a registry choice), or derived at first
   enable from a pinned base with rootfs patches (not yet verified that patches can remove setuid bits).

## Measurements

**A1 Package.** `microsandbox` 0.8.3 (175 KB) → `@microsandbox/core` 0.8.3 (748 KB) → `@microsandbox/types`. The
runtime is `@superradcompany/microsandbox-darwin-arm64` 0.8.3, 106 MB unpacked: `microsandbox.darwin-arm64.node`
(34 MB, the addon), `bin/msb` (47 MB, the VMM), `lib/libkrunfw.5.dylib` (25 MB, guest kernel). The SDK README says the
platform package comes through optional dependencies; the published `package.json` of 0.8.1, 0.8.2 and 0.8.3 has
none (0.7.16 lists all five platforms), so `npm i microsandbox@0.8.3` installs no runtime. No install scripts. With
both packages present and nothing else (no `~/.microsandbox`, no CLI), the first `create()` booted a VM.

**A2 Signing.** `msb` is ad-hoc signed with `com.apple.security.hypervisor` and
`com.apple.security.cs.disable-library-validation`; the `.node` addon and `libkrunfw` are ad-hoc, linker-signed. The
VMM is `msb` (a child process), not Electron, so Electron needs no hypervisor entitlement. Packaging must keep the three
files out of the asar (`asarUnpack`) and must not re-sign `msb` without its entitlements; not verified in a build.

**A3 `MSB_HOME`.** `create()` fails with "sandbox runtime socket path is too long: shortest derived path is 169 bytes,
but Unix socket paths on this platform must be shorter than 104 bytes" for a 119-byte `MSB_HOME`: the derived suffix
is 50 bytes, so `MSB_HOME` ≤ 53 bytes. No setting moves only the sockets (strings of the addon list `MSB_HOME`,
`MSB_PATH`, `MSB_LIBKRUNFW_PATH`, `MSB_CONFIG_PATH`, …).

**B Boot (B1).** First create with the image pull: 12.6 s; image cache 1.1 GB. Then N=20, image cached:
`create()` median 217 ms (207–227); create to first exec result median **267 ms** (247–292). Budgets: cold ≤ 1.5 s,
warm ≤ 500 ms: both met by a plain create, so per-scope snapshots are not needed for speed.

**C Exec.** `execStreamWith('/bin/bash', b => b.args(['--noprofile','--norc']).stdinPipe())` + `takeStdin()` gives the
3.2B persistent shell; the nonce framing worked unchanged: `cd` and `export` persist, `echo a; echo "b;c" '$(no)'
\`echo bt\`` runs as typed, `true` × 20 median 0 ms (max 1), 10,000,000 bytes of output in 418 ms, `cat` reads
`/dev/null`. `handle.kill()` ends the shell and its `sleep 777 &` (no survivor in `ps`).

**D Terminal.** `tty(true)` on the same call gives a pty: `resize(40, 120)` → `stty size` = `40 120`, `tty` =
`/dev/pts/0`; `\u0003` interrupts `sleep 30` and the shell continues. No guest-side helper is needed.

**E Workspace.** A 20,000-file tree: APFS clone (`cp -cR`) 1,801 ms (budget ≤ 2 s; byte copy 2,458 ms). A read-write
bind mount at `/work/repo`: host files appear as `0:0` in the guest; a file the guest creates is owned by the host
user with mode `0600` on the host (`0644` in the guest); `chmod 4755` in the guest is not reflected on the host
(`0755`); **a guest `mkfifo`, a hard link and `ln -s /etc/passwd evil` do create a FIFO, a hard link and that
symlink in the host copy** (the 3.2.4 apply filters exist for exactly this); a relative symlink resolves inside the
copy, an absolute one resolves in the guest's own root. `ls /Users /Volumes /private` fail; a marker in a host folder
outside the mount is not found by `grep -r /`. `git init/add/commit/status` work in the mount.
This repository's tracked files (`git archive HEAD`) in the guest, uid 1000, 4 CPUs, 4 GiB, `public` network:
`npm ci --ignore-scripts` 986 packages in 17 s, `vitest run src/shared` 8 files / 145 tests passed (603 ms),
`tsc --noEmit -p tsconfig.node.json` clean; total 23 s. Not run in the guest: the native modules (`better-sqlite3`,
`hnswlib-node`, Electron), which would be rebuilt for Linux, and anything macOS-only (record for the Settings
sentence). The host comparison of a third-party repository (B4) was **not run**: the session's permission classifier
refused running a cloned public repository's `npm install` / `npm test` on the host, unsandboxed.

**F Network (X24).** A TCP sentinel and a UDP (DNS) sentinel listened on the host's `0.0.0.0`. In `none`,
`registries` (domain allow rules) and `public` (the `public` group): TCP to the host's LAN address, `127.0.0.1`,
`10.0.0.1`, `172.16.0.1`, `192.168.1.1`, `169.254.169.254`, `host.microsandbox.internal`, `host.docker.internal`,
the gateway's 1234 / 11434 / 7823, `::1` and `::ffff:<LAN>`: all **closed**; **0 hits** at both sentinels. DNS:
every UDP query to port 53 at any address (8.8.8.8, 1.1.1.1, 9.9.9.9, the gateway) is answered by the engine's
resolver with NXDOMAIN for names that are not allowed, including `example.com` (so it is answered locally); a query to
the LAN sentinel resolver on another port times out and the sentinel sees nothing. Under `registries` only the allowed
name resolves, and only through the engine's resolver. **Defect: with a per-domain allow rule (any shape: tcp/443,
any port, suffix, ingress allow) HTTPS fails with `SSL_ERROR_SYSCALL` after the TCP connect, while plain HTTP to the
same name passes (301);** with `allowAll` or the `public` group, HTTPS works from curl, Node and Python. So `registries`
cannot work on 0.8.3 as designed (it fails closed; the default `none` is unaffected).

**G Limits.** 512 MiB: a Node allocation loop is OOM-killed, the VM lives. 2 CPUs: `nproc` = 2. `rlimit('nproc',
512)`, uid 1000: a 3,000-way `sleep &` loop stops at "fork: Resource temporarily unavailable", the VM lives (root
ignores the limit, as Linux does). Disk: the root disk is 3.9 GiB; a 6,000 MB write to `/tmp` or `/` stops at
3.9 GiB and the VM lives.

**H Lifecycle (X38).** A child Node process created a labelled sandbox and was killed with SIGKILL: its `msb` process
was gone within 3 s (an attached VM dies with its owner); the stale record stays and is found by
`Sandbox.listWith(l => l.label('di-shell', …))`.

**I Snapshots and concurrency (B2, B3, B5).** `fork()` of a networked sandbox is refused without explicit resource
authorization. A full snapshot (`snapshotWith(group, o => o.full())`, 662 ms) restores with `cowMemory()` in a median
188 ms (10 runs, 173–264), but a restore cannot add a mount the base did not capture. Concurrent plain creates, each
with its own bind mount and 1,536 MiB: **4 ready together in 498 ms**, 8 in 709 ms; each saw only its own mount.
Idle resident memory: **147–149 MB per VM** (budget ≤ 200 MB), linear to 8. The ceiling on this machine was not reached
at 8 (`MAX_LIVE_SHELLS` caps at 6 anyway).

**J Guest hardening (X36).** `user('1000')` runs as uid 1000; no `sudo`. The stock image's root (`/`) is an overlay,
writable by root, `/usr` and `/etc` not writable by uid 1000; **setuid binaries present** (`chfn chsh gpasswd mount
newgrp passwd su umount ssh-keysign`). `/dev` exposes `mem`, `kmsg`, `vsock`, `fuse` and the virtio ports (root-only
modes); the guest environment holds only the image's variables (`NODE_VERSION`, `YARN_VERSION`, `PATH`, `HOME`, `TERM`,
`KRUN_BOOT_START_NS`), none from the host. **J2:** `/.msb` is a virtiofs share of the host's
`$MSB_HOME/sandboxes/<name>/guest-state/`; uid 1000 cannot list or write it; **guest root can write files there**
(seen on the host). Not a host path outside the engine's own mounts, but it is why the guest must never be root and
the image must have no setuid binaries.

**X36 Pinning and integrity.** Pinning by the multi-arch index digest fails ("digest mismatch"); pinning by the
**linux/arm64 manifest digest** boots; an unknown digest is refused by the registry. **The engine does not verify
cached layers before boot:** a same-length edit inside a cached erofs layer booted and the guest read the edited
`/etc/issue` (`TAMPERED-BY-SPIKE`; the cache was restored afterwards). Our backend must hash the cached image files
itself: Node's SHA-256 over the 1.1 GB cache took 0.49 s.

**K Apple `container`.** Not installed on this Mac; not evaluated (recorded only, as the spec asks).

**L Benchmarks (SANDBOX_ARCHITECTURE_SPEC 14), this machine only.** B1 cold boot (image cached) median 267 ms, first
pull 12.6 s; B2 4 concurrent ready 498 ms; B3 snapshot 662 ms, restore median 188 ms; B4 guest only (this repository,
23 s for install, tests and typecheck; host comparison not run, see E); B5 idle 148 MB per VM, 592 MB for 4; B6 not
reached at 8 VMs.

## VM, after the user's decisions (2026-11-30)

**MSB_HOME through a short symlink (decision 3): works.** The real data folder was a 175-character path; the engine
got `MSB_HOME=~/.di-vm-spike` (31 characters), a symlink to it. The first create pulled the image (4.5 s for
alpine) and 20 creates booted (create to first exec median 276 ms, 241–293); the database, cache, run folder and
sandboxes were written in the real folder. The engine does not resolve the symlink before building its socket paths,
so only the symlink's length counts (≤ 53 characters). The spike symlink was removed afterwards.

**Setuid removal by local patching (decision 2): works.** Booting the base image (`node:24-bookworm`, pinned
linux/arm64 digest) once, offline, as root, `find / -xdev \( -perm -4000 -o -perm -2000 \) -type f` listed 13 files:
`chage chfn chsh expiry gpasswd mount newgrp passwd ssh-agent su umount` in /usr/bin, `ssh-keysign`,
`unix_chkpwd`. A sandbox created with one `patch.remove(<file>)` per file found none of them, both as root and as
uid 1000 (`su: not found`). The patch builder has no chmod (only text, file, copyFile, copyDir, symlink, mkdir,
remove, append), so removal is the mechanism; the patches apply to each sandbox's overlay at create, the base layers
stay as pulled (and hashed). `security('restricted')` changed neither the setuid files nor the root mount.

**rg and jq added locally (decision 2): works.** A one-time VM from the pinned base, network `deny` except plain
HTTP (port 80) to `deb.debian.org` (the image's own sources already use http), ran `apt-get update` and
`apt-get download ripgrep jq libjq1 libonig5` (apt verifies Debian's signed indexes itself) into a bind-mounted host
folder and `dpkg-deb -x` them: 2.7 s; files `usr/bin/rg`, `usr/bin/jq`, `libjq.so.1.0.4`, `libonig.so.5.3.0` plus the
soname links `libjq.so.1`, `libonig.so.5`. A fresh offline sandbox as uid 1000 with patches `copyFile` (rg and jq
0755, the libraries 0644) and `symlink` (the two links) ran `rg --version` (ripgrep 13.0.0) and `jq` correctly.
Found on the way: adding a rule that allows DNS to the `host` group made apt's security index fetch fail with 403; with
only the domain rule, DNS goes through the engine's resolver and every index loads (not investigated further; the
derivation uses the domain rule alone).

**What we hash (X36).** `Image.inspect(ref).layers` gives each layer's `diffId`; the engine keeps them as
`$MSB_HOME/cache/layers/sha256_<diffId>.erofs` and the image's metadata as `cache/fsmeta/sha256_<manifest digest>.erofs`.
The image reference is `node@sha256:<linux/arm64 manifest digest>` (the tag is dropped once pinned by digest).

**Guest file types and modes on the host (found by the X26 VM test).** With the sandbox running as uid 1000, bind
mounts appear owned by 1000:1000 (no `owner()` needed; `owner()` is refused on tmpfs, which stays root-owned). Every
file the guest creates is stored on the host as a regular file with mode 0600; the guest's view is kept in the xattr
`user.msb.override_stat` (20 bytes, little-endian u32: version 1, uid, gid, st_mode, then 4 zero bytes): a guest FIFO
is a 0-byte regular host file with st_mode 0x11a4, a guest `chmod 4755` is st_mode 0x89ed, a 0755 file 0x81ed. Hard
links stay real host hard links. So apply reads the guest mode to refuse FIFOs and setuid files and to keep execute
bits (without it every guest-written file would be applied 0644). The engine refuses a bind path that passes through
a symlink (`/tmp` → `/private/tmp`), so binds use resolved paths.

**Packaged app (D19).** `CSC_IDENTITY_AUTO_DISCOVERY=false electron-builder --mac --arm64 --dir` (identity discovery
off; see the signing finding below): `msb`, `libkrunfw.5.dylib` and the SDK are in `app.asar.unpacked`; `msb` keeps its
ad-hoc signature with `com.apple.security.hypervisor` and `disable-library-validation`; the packaged app's own Electron
binary (`ELECTRON_RUN_AS_NODE=1`) loading the packaged SDK booted a VM and ran a command in 291 ms with an `MSB_HOME`
that holds no runtime (so the platform package's `msb` was used; no `~/.microsandbox`, CLI or Homebrew involved).
**Signing finding (not changed, for the user):** with a signing identity in the keychain, electron-builder signs every
nested binary with its template entitlements (`app-builder-lib/templates/entitlements.mac.plist`), which do not include
`com.apple.security.hypervisor`; a signed build would therefore strip `msb`'s entitlement and the VM would not boot. A
signed build needs `build.mac.entitlementsInherit` with that key (or `msb` signed separately with its own). Not
verified: signing currently fails earlier, on `onnxruntime-node`'s Linux `onnxruntime_binding.node` (unrelated to the
shell). The clean-macOS-account DMG install check is the user's step (decision 4).

**Public internet (D19 g, 2026-11-30).** Can a `public` mode (the engine's `public` group) be offered with X24
intact? Sentinels on the host: TCP and UDP on a random port, and UDP and TCP on port 53 (a host DNS service). Results
on 0.8.3, the guest uid 1000:
- *Public group only:* every X24 probe closed, 0 hits, but **no name resolves** (the engine's resolver answers
  NXDOMAIN; `curl https://example.com` → 000). Adding public upstream nameservers (`.dns(d => d.nameservers([...]))`)
  or a `/32` rule for the resolver address (172.16.0.5, port 53) does not change that. TCP 53 to the LAN address or the
  host alias connects to the engine's own DNS interceptor (no sentinel hit).
- *The engine's `public` profile* (`NetworkPolicy.fromProfiles(['public'])` = egress to the `host` group on UDP/TCP 53,
  plus the `public` group): names resolve and HTTPS works (200), but **UDP queries from the guest to the host's port 53
  reach the host's sentinel** (3 hits). A DNS service on the Mac is reachable from the guest: X24 fails.
- *Domain-suffix rules* for names: the engine refuses single-label suffixes (`com`: "would match every domain under that
  TLD"), and domain rules break HTTPS anyway (F).
So on 0.8.3 the mode cannot be both working and X24-clean: it is **not offered** (`PUBLIC_INTERNET_X24 = false`). The
consent dialog, the per-chat or per-run choice and the policy stay in the code behind the flag; the vm test
`X24 (public: offered only if this passes)` measures it on every run and fails if the flag and the result disagree.
