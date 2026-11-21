// skillScriptPolicy — the ONLY place a skill script's sandbox profile is decided (SKILLS_SPEC_V2 §09), in the style of
// shell/shellPolicy.ts. Pure: no Electron, no fs.
//
// The command is the constant SCRIPT_LAUNCHER; model text never reaches it. The interpreter, the script path and every
// argument travel as data in the replaced environment (DI_INTERP, DI_SCRIPT, DI_ARGC, DI_ARG_0 … DI_ARG_n) and the
// launcher turns them into argv with bash indirect expansion, so nothing the model wrote is ever parsed by a shell.

import type { SandboxRunSpec } from '../sandbox/types'
import { SHELL_EXTRA_PROCESSES, srtDefaultWritePaths } from '../shell/shellPolicy'

/** Interpreter by extension. Anything else is refused. */
export const SCRIPT_INTERPRETERS: Readonly<Record<string, string>> = { '.py': 'python3', '.sh': 'bash', '.js': 'node', '.mjs': 'node' }
export const scriptInterpreter = (path: string): string | null => {
  const m = path.match(/\.[a-z0-9]+$/i)
  return m ? SCRIPT_INTERPRETERS[m[0].toLowerCase()] ?? null : null
}

/**
 * Constant launcher: process cap first (fails closed), TMPDIR back to the temp folder (srt's wrapper forces
 * TMPDIR=/tmp/claude, which is denied; the agent shell does the same in shellInitScript), argv from the environment,
 * then exec.
 */
export const SCRIPT_LAUNCHER =
  'ulimit -u "$DI_NPROC" || exit 126; export TMPDIR="$HOME"; ' +
  'args=(); for ((i=0;i<DI_ARGC;i++)); do v="DI_ARG_$i"; args+=("${!v}"); done; ' +
  'exec "$DI_INTERP" "$DI_SCRIPT" "${args[@]}"'

export const SCRIPT_TIMEOUT_MS = 60_000
export const SCRIPT_MAX_RSS_MB = 512
export const MAX_SCRIPT_ARGS = 32
export const MAX_SCRIPT_ARG_BYTES = 8 * 1024
/** Folders searched for an interpreter after the app's own PATH (a Finder-launched app has a minimal PATH). */
export const SCRIPT_SYSTEM_PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']

/** Why these arguments cannot be passed, or null. Env values cannot hold NUL, so neither can an argument. */
export function scriptArgsProblem(args: unknown): string | null {
  if (args === undefined) return null
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) return 'args must be a list of strings'
  if (args.length > MAX_SCRIPT_ARGS) return `at most ${MAX_SCRIPT_ARGS} arguments`
  if ((args as string[]).some((a) => a.includes('\0'))) return 'an argument contains a NUL byte'
  if ((args as string[]).reduce((n, a) => n + Buffer.byteLength(a), 0) > MAX_SCRIPT_ARG_BYTES) return `arguments total more than ${MAX_SCRIPT_ARG_BYTES} bytes`
  return null
}

export interface SkillScriptPolicyInput {
  slug: string
  /** Real path of the skill folder. Readable, never writable. */
  skillDir: string
  /** Real path of the script, inside skillDir. */
  script: string
  /** Absolute path of the interpreter. */
  interpreter: string
  /** Roots re-allowed for reading so the interpreter can load itself (only those under home; see interpreterReadRoots). */
  interpreterReadRoots: string[]
  /** Real path of this run's temporary folder: the only writable place, also HOME and TMPDIR. */
  temp: string
  home: string
  args: string[]
  /** The user's process count at spawn (the cap is this + SHELL_EXTRA_PROCESSES, as for the agent shell). */
  userProcessCount: number
}

export function buildSkillScriptSpec(i: SkillScriptPolicyInput): SandboxRunSpec {
  const interpDir = i.interpreter.slice(0, i.interpreter.lastIndexOf('/')) || '/'
  return {
    workspaceDir: i.temp,
    command: SCRIPT_LAUNCHER,
    executionProfile: 'lightweight',
    allowedDomains: [],
    allowLocalBinding: false,
    allowWrite: [i.temp],
    denyWrite: [i.skillDir, ...srtDefaultWritePaths(i.home)],
    denyRead: ['/Users', '/Volumes'],
    allowRead: [...new Set([i.skillDir, i.temp, ...i.interpreterReadRoots])],
    envReplace: true,
    env: {
      PATH: [...new Set([interpDir, ...SCRIPT_SYSTEM_PATH])].join(':'),
      HOME: i.temp,
      TMPDIR: i.temp,
      LANG: 'en_US.UTF-8',
      NO_COLOR: '1',
      DI_INTERP: i.interpreter,
      DI_SCRIPT: i.script,
      DI_NPROC: String(i.userProcessCount + SHELL_EXTRA_PROCESSES),
      DI_ARGC: String(i.args.length),
      ...Object.fromEntries(i.args.map((a, n) => [`DI_ARG_${n}`, a])),
    },
    timeoutMs: SCRIPT_TIMEOUT_MS,
    maxRssMb: SCRIPT_MAX_RSS_MB,
    callerLabel: `skill:${i.slug}`,
  }
}

/**
 * Read roots for an interpreter: none when its real path is outside home (system and Homebrew installs are readable
 * already), else its install root, two levels above the real binary (…/versions/<v>/bin/python3 → …/versions/<v>).
 */
export function interpreterReadRoots(realBinary: string, home: string): string[] {
  if (!realBinary.startsWith(home + '/')) return []
  const parts = realBinary.split('/')
  return [parts.slice(0, Math.max(parts.length - 2, home.split('/').length + 1)).join('/')]
}
