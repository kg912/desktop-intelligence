// shellPolicy — the ONLY place the agent shell's sandbox spec is decided (specs/agent-shell-and-parity.md 3.2, with
// the 2026-11-15 decisions in progress rows 484–485). Pure: no Electron, no fs.
//
// The command is the constant SHELL_COMMAND; model text only ever reaches the shell on stdin. Stdin to bash IS a
// shell, so quoting is not the boundary — the kernel sandbox below is (write scope, read confinement, network,
// replaced environment, denied control files).

import { createHash } from 'crypto'
import { basename } from 'path'
import type { SandboxRunSpec } from '../sandbox/types'
import type { FsGrant } from '../fs/pathPolicy'
import { isInside } from '../fs/pathPolicy'
import { DEFAULT_GUEST_ONLY_PATHS, isBareHostName, isGuestOnlyEntry, type ShellApprovalMode, type ShellIsolation, type ShellNetworkMode } from '../../../shared/agentTools'

export const SHELL_COMMAND = '/bin/bash --noprofile --norc'
export type ShellNetwork = 'none' | 'registries' | 'custom' | 'public'
/** HTTPS hosts for `registries` (npm, PyPI, GitHub downloads). */
export const REGISTRY_HOSTS: readonly string[] = [
  'registry.npmjs.org',
  'pypi.org',
  'files.pythonhosted.org',
  'github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
]
const SYSTEM_PATH = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
/** Extra processes the shell may start above the user's current count (macOS RLIMIT_NPROC is per user; F1). */
export const SHELL_EXTRA_PROCESSES = 256

export interface ShellPolicyInput {
  /** Per-session scratch folder (real path). Always writable; exempt from the control-file denies. */
  scratch: string
  home: string
  /** The chat's (or run's) effective grants, real paths. */
  grants: FsGrant[]
  /** Worker: the step's resolved write set (real paths; [] = read-only step). Undefined = single chat. */
  writeSet?: string[]
  /** Detected toolchain: bin folders for PATH and the roots re-allowed for reading (only those under home). */
  toolchain: { pathDirs: string[]; readRoots: string[] }
  /** CommandLineTools bin folder when it exists (so git is not the xcrun shim), else null. */
  commandLineTools: string | null
  network: ShellNetwork
  customHosts: string[]
  maxRssMb: number
  /** The user's process count at spawn (the cap is this + SHELL_EXTRA_PROCESSES). */
  userProcessCount: number
}

const GLOB_CHARS = /[*?[\]{}]/

/** Write roots for the shell (D5, D6): never a root that asks before edits; a path with glob characters stays read-only. */
export function shellWriteRoots(i: Pick<ShellPolicyInput, 'grants' | 'writeSet'>): { roots: string[]; refused: string[] } {
  const writable = i.grants.filter((g) => g.access === 'write' && !g.askBeforeEdit).map((g) => g.path)
  const candidates = i.writeSet === undefined ? writable : i.writeSet.filter((p) => writable.some((root) => isInside(root, p)))
  const roots: string[] = []
  const refused: string[] = []
  for (const p of [...new Set(candidates)]) (GLOB_CHARS.test(p) ? refused : roots).push(p)
  return { roots, refused }
}

const ci = (s: string): string => s.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`)

/**
 * X23: case-insensitive globs (APFS is case-insensitive; srt turns globs into regexes and blocks create, rename and
 * unlink of each) for git control files at any depth below `root` — the .git entry itself, and config, config.worktree
 * and hooks of any git folder inside it (submodules, worktrees, nested repos) — and Claude Code project settings.
 * Broader than controlFiles.ts on purpose (any `config`/`hooks` under a .git): fail closed. No entry may end in `/**`
 * (srt drops that suffix; see the hooks entry).
 */
export function controlFileDenyGlobs(root: string): string[] {
  const git = `${root}/**/.${ci('git')}`
  const claude = `${root}/**/.${ci('claude')}/${ci('settings')}`
  return [
    git,
    `${git}/**/${ci('config')}`,
    `${git}/**/${ci('config')}.${ci('worktree')}`,
    `${git}/**/${ci('hooks')}`,
    // Not `/**`: srt strips a trailing `/**` from denyWrite entries (removeTrailingGlobSuffix), which turned this into
    // a regex for the hooks folder alone and let a hook file be written (found by the real-sandbox X23 test, row 542).
    `${git}/**/${ci('hooks')}/**/*`,
    // v3 V4, V15: nothing inside a git folder is written by the shell (HEAD, refs, objects, index): commits are the
    // host's git_commit, never the agent's.
    `${git}/**/*`,
    `${claude}.${ci('json')}`,
    `${claude}.${ci('local')}.${ci('json')}`,
  ]
}

/** srt's built-in write paths, shared by every sandboxed process (F2): denied to the shell. */
export const srtDefaultWritePaths = (home: string): string[] => ['/tmp/claude', '/private/tmp/claude', `${home}/.npm/_logs`, `${home}/.claude/debug`]

export function buildShellSpec(i: ShellPolicyInput): SandboxRunSpec {
  const { roots } = shellWriteRoots(i)
  const allowedDomains = i.network === 'registries' ? [...REGISTRY_HOSTS] : i.network === 'custom' ? [...i.customHosts] : []
  return {
    workspaceDir: i.scratch,
    command: SHELL_COMMAND,
    executionProfile: 'lightweight',
    allowedDomains,
    allowLocalBinding: false,
    allowWrite: [i.scratch, ...roots],
    denyWrite: [...roots.flatMap(controlFileDenyGlobs), ...srtDefaultWritePaths(i.home)],
    denyRead: ['/Users', '/Volumes'],
    allowRead: [...new Set([...i.grants.map((g) => g.path), i.scratch, ...i.toolchain.readRoots])],
    envReplace: true,
    env: {
      PATH: [...(i.commandLineTools ? [i.commandLineTools] : []), ...i.toolchain.pathDirs, ...SYSTEM_PATH].join(':'),
      LANG: 'en_US.UTF-8',
      TERM: 'dumb',
      HOME: i.scratch,
      TMPDIR: i.scratch,
      GIT_CONFIG_GLOBAL: `${i.scratch}/gitconfig`,
      GIT_TERMINAL_PROMPT: '0',
      // v3 V4c: git status and friends never write the index.
      GIT_OPTIONAL_LOCKS: '0',
      CI: '1',
      npm_config_cache: `${i.scratch}/.npm`,
      PIP_CACHE_DIR: `${i.scratch}/.pip`,
      NO_COLOR: '1',
    },
    timeoutMs: 0,
    maxRssMb: i.maxRssMb,
    callerLabel: 'shell',
  }
}

/** The scratch gitconfig (GIT_CONFIG_GLOBAL): any repo is safe to read, a neutral identity. */
export const SCRATCH_GITCONFIG = '[safe]\n\tdirectory = *\n[user]\n\tname = agent\n\temail = agent@localhost\n'

/** POSIX single-quoting (always quoted, so the text is predictable). */
export const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** First input to a new shell. App values only (paths, the process cap), shell-quoted. */
export function shellInitScript(i: ShellPolicyInput): string {
  const start = shellWriteRoots(i).roots[0] ?? i.grants[0]?.path ?? i.scratch
  return `cd ${sq(start)} && ulimit -u ${i.userProcessCount + SHELL_EXTRA_PROCESSES} && set +o history && export TMPDIR="$HOME"`
}

// ---- v2 (3.2.1): the backend-neutral policy. Each backend translates it; nothing else decides roots, network, env or
// limits. The Seatbelt translator above (buildShellSpec) is the v1 design kept for the Seatbelt profile (D2). ----

/** Guest home folder (VM). Never a host path. */
export const VM_GUEST_HOME = '/home/agent'
export { DEFAULT_GUEST_ONLY_PATHS }

export interface ShellRoot {
  realPath: string
  /** write: changes may be applied back (subject to the apply filters); read: never applied back (D5, D6). */
  access: 'write' | 'read'
  /** Mount point of this root's working copy in the guest; app-built from the folder name, never model text. */
  guestPath: string
  /** Worker only: the declared write-set entries inside this root (what apply may change). */
  writeSet?: string[]
  /** access 'read' only: why nothing is applied back (v3 V2; the result names it). */
  readWhy?: 'read-only-root' | 'ask-before-edit-root' | 'outside-write-set'
  /** H8 (specs/agent-harness-reliability.md 5.7): an "edits ask first" folder. Still access 'read' (the kernel and
   *  Seatbelt keep it read-only); in the VM copy its changes are applied after the apply dialog approves them. */
  askFirst?: true
}

export interface ShellLimits { cpus: number; memoryMb: number; pids: number; diskMb: number; commandTimeoutMs: number; maxJobs: number; maxPty: number }
export interface ApplyGateThresholds { deleteFiles: number; deletePercent: number; changedFiles: number }

export interface ShellPolicy {
  scope: string
  isolation: ShellIsolation
  roots: ShellRoot[]
  scratch: string
  network: { mode: ShellNetworkMode; hosts: string[] }
  /** The guest's whole environment (VM). Seatbelt: {}; buildShellSpec adds its toolchain PATH and scratch paths. */
  env: Record<string, string>
  limits: ShellLimits
  /** File-access blocked names: left out of working copies and never applied (3.2.4). */
  blockedNames: string[]
  guestOnlyPaths: string[]
  applyGate: ApplyGateThresholds
  approval: { mode: ShellApprovalMode }
  /** Stable hash of everything above; every trace event and dialog carries it (X37). */
  hash: string
}

export interface ShellPolicyV2Input {
  scope: string
  isolation: ShellIsolation
  scratch: string
  grants: FsGrant[]
  /** Worker: the step's resolved write set (real paths; [] = read-only step). Undefined = single chat. */
  writeSet?: string[]
  blockedNames: string[]
  network: ShellNetworkMode
  customHosts: string[]
  approval: ShellApprovalMode
  limits?: Partial<Pick<ShellLimits, 'cpus' | 'memoryMb' | 'commandTimeoutMs' | 'maxJobs'>>
  applyGate?: Partial<ApplyGateThresholds>
  guestOnlyPaths?: string[]
}

export const shellScopeKey = (s: { chatId: string } | { runId: string; agentId: string }): string =>
  'chatId' in s ? `chat:${s.chatId}` : `run:${s.runId}:agent:${s.agentId}`

const clamp = (v: number | undefined, lo: number, hi: number, dflt: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dflt

/** `/work/<name>`: the folder name with every character outside [A-Za-z0-9._-] replaced, a leading dot escaped, numbered on collision. */
function guestPaths(roots: string[]): string[] {
  const used = new Set<string>()
  return roots.map((r) => {
    let name = [...basename(r)].map((c) => (/^[A-Za-z0-9._-]$/.test(c) ? c : '_')).join('') || '_'
    if (name.startsWith('.')) name = `_${name}`
    let candidate = name
    for (let n = 2; used.has(candidate); n++) candidate = `${name}-${n}`
    used.add(candidate)
    return `/work/${candidate}`
  })
}

export function buildShellPolicy(i: ShellPolicyV2Input): ShellPolicy {
  const worker = i.writeSet !== undefined
  const guest = guestPaths(i.grants.map((g) => g.path))
  const roots: ShellRoot[] = i.grants.map((g, n) => {
    const writable = g.access === 'write' && !g.askBeforeEdit
    const entries = worker ? i.writeSet!.filter((p) => isInside(g.path, p)) : []
    const access = writable && (!worker || entries.length > 0) ? 'write' : 'read'
    const readWhy = g.access !== 'write' ? 'read-only-root' as const : g.askBeforeEdit ? 'ask-before-edit-root' as const : 'outside-write-set' as const
    const askFirst = g.access === 'write' && g.askBeforeEdit
    return {
      realPath: g.path, access, guestPath: guest[n], ...(worker && (access === 'write' || askFirst) ? { writeSet: entries } : {}), ...(access === 'read' ? { readWhy } : {}),
      ...(askFirst ? { askFirst: true as const } : {}),
    }
  })
  const hosts = i.network === 'registries' ? [...REGISTRY_HOSTS] : i.network === 'custom' ? [...new Set(i.customHosts.map((h) => h.toLowerCase()).filter(isBareHostName))] : []
  const lim = i.limits ?? {}
  const gate = i.applyGate ?? {}
  const policy: Omit<ShellPolicy, 'hash'> = {
    scope: i.scope,
    isolation: i.isolation,
    roots,
    scratch: i.scratch,
    network: { mode: i.network, hosts },
    env: i.isolation === 'vm'
      ? { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME: VM_GUEST_HOME, TMPDIR: '/tmp', LANG: 'C.UTF-8', TERM: 'dumb', CI: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1', GIT_CONFIG_GLOBAL: `${VM_GUEST_HOME}/.gitconfig`, GIT_OPTIONAL_LOCKS: '0' }
      : {},
    limits: {
      cpus: clamp(lim.cpus, 1, 4, 2),
      memoryMb: clamp(lim.memoryMb, 512, 4096, worker ? 1536 : 2048),
      pids: 1024,
      diskMb: 4096,
      commandTimeoutMs: clamp(lim.commandTimeoutMs, 1000, 600_000, 120_000),
      maxJobs: clamp(lim.maxJobs, 1, 4, 4),
      maxPty: 2,
    },
    blockedNames: [...i.blockedNames],
    guestOnlyPaths: i.guestOnlyPaths
      ? i.guestOnlyPaths.filter(isGuestOnlyEntry)
      : [...DEFAULT_GUEST_ONLY_PATHS],
    applyGate: {
      deleteFiles: clamp(gate.deleteFiles, 1, 1_000_000, 20),
      deletePercent: clamp(gate.deletePercent, 1, 100, 5),
      changedFiles: clamp(gate.changedFiles, 1, 1_000_000, 500),
    },
    // auto-in-sandbox is refused outside the VM (3.3): the mode falls back to asking, never to running.
    approval: { mode: i.approval === 'auto-in-sandbox' && i.isolation !== 'vm' ? 'ask' : i.approval },
  }
  return { ...policy, hash: createHash('sha256').update(JSON.stringify(policy)).digest('hex').slice(0, 16) }
}
