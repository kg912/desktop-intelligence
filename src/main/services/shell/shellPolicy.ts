// shellPolicy — the ONLY place the agent shell's sandbox spec is decided (specs/agent-shell-and-parity.md 3.2, with
// the 2026-11-15 decisions in progress rows 484–485). Pure: no Electron, no fs.
//
// The command is the constant SHELL_COMMAND; model text only ever reaches the shell on stdin. Stdin to bash IS a
// shell, so quoting is not the boundary — the kernel sandbox below is (write scope, read confinement, network,
// replaced environment, denied control files).

import type { SandboxRunSpec } from '../sandbox/types'
import type { FsGrant } from '../fs/pathPolicy'
import { isInside } from '../fs/pathPolicy'

export const SHELL_COMMAND = '/bin/bash --noprofile --norc'
export type ShellNetwork = 'none' | 'registries' | 'custom'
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
 * Broader than controlFiles.ts on purpose (any `config`/`hooks` under a .git): fail closed.
 */
export function controlFileDenyGlobs(root: string): string[] {
  const git = `${root}/**/.${ci('git')}`
  const claude = `${root}/**/.${ci('claude')}/${ci('settings')}`
  return [
    git,
    `${git}/**/${ci('config')}`,
    `${git}/**/${ci('config')}.${ci('worktree')}`,
    `${git}/**/${ci('hooks')}`,
    `${git}/**/${ci('hooks')}/**`,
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
