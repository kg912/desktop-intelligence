// specs/agent-shell-and-parity.md 3.2 (with the 2026-11-15 decisions, progress rows 484–485): the shell's sandbox
// spec is built here and nowhere else. Pure; exact values.
import { describe, it, expect } from 'vitest'
import {
  SHELL_COMMAND,
  REGISTRY_HOSTS,
  shellWriteRoots,
  controlFileDenyGlobs,
  buildShellSpec,
  shellInitScript,
  type ShellPolicyInput,
} from '../shellPolicy'

const HOME = '/Users/you'
const input = (over: Partial<ShellPolicyInput> = {}): ShellPolicyInput => ({
  scratch: `${HOME}/Library/Application Support/DI/sandboxes/shell/s1`,
  home: HOME,
  grants: [
    { path: `${HOME}/projects/app`, access: 'write', askBeforeEdit: false },
    { path: `${HOME}/projects/lib`, access: 'write', askBeforeEdit: true },
    { path: `${HOME}/notes`, access: 'read', askBeforeEdit: true },
  ],
  toolchain: { pathDirs: [`${HOME}/.nvm/versions/node/v22.1.0/bin`], readRoots: [`${HOME}/.nvm/versions/node/v22.1.0`] },
  commandLineTools: '/Library/Developer/CommandLineTools/usr/bin',
  network: 'none',
  customHosts: [],
  maxRssMb: 2048,
  userProcessCount: 591,
  ...over,
})

describe('shellWriteRoots (D5, D6)', () => {
  it('single chat: write grants that do not ask before edits; ask-before-edit and read-only roots are read-only', () => {
    expect(shellWriteRoots(input())).toEqual({ roots: [`${HOME}/projects/app`], refused: [] })
  })

  it('worker: the declared write set, only where it lies inside a write grant that does not ask', () => {
    const writeSet = [`${HOME}/projects/app/src`, `${HOME}/projects/lib/x`, `${HOME}/notes/a.md`, '/tmp/elsewhere']
    expect(shellWriteRoots(input({ writeSet }))).toEqual({ roots: [`${HOME}/projects/app/src`], refused: [] })
    expect(shellWriteRoots(input({ writeSet: [] }))).toEqual({ roots: [], refused: [] })
  })

  it('a root containing glob characters stays read-only (the deny globs could not be anchored to it)', () => {
    const grants = [{ path: `${HOME}/odd[1]`, access: 'write' as const, askBeforeEdit: false }]
    expect(shellWriteRoots(input({ grants }))).toEqual({ roots: [], refused: [`${HOME}/odd[1]`] })
  })
})

describe('controlFileDenyGlobs (X23)', () => {
  it('anchors case-insensitive globs for git control files and Claude Code settings under the root', () => {
    expect(controlFileDenyGlobs('/r')).toEqual([
      '/r/**/.[gG][iI][tT]',
      '/r/**/.[gG][iI][tT]/**/[cC][oO][nN][fF][iI][gG]',
      '/r/**/.[gG][iI][tT]/**/[cC][oO][nN][fF][iI][gG].[wW][oO][rR][kK][tT][rR][eE][eE]',
      '/r/**/.[gG][iI][tT]/**/[hH][oO][oO][kK][sS]',
      '/r/**/.[gG][iI][tT]/**/[hH][oO][oO][kK][sS]/**/*',
      '/r/**/.[gG][iI][tT]/**/*',
      '/r/**/.[cC][lL][aA][uU][dD][eE]/[sS][eE][tT][tT][iI][nN][gG][sS].[jJ][sS][oO][nN]',
      '/r/**/.[cC][lL][aA][uU][dD][eE]/[sS][eE][tT][tT][iI][nN][gG][sS].[lL][oO][cC][aA][lL].[jJ][sS][oO][nN]',
    ])
  })
})

describe('denyWrite entries survive srt', () => {
  it('no entry ends in /** (srt removeTrailingGlobSuffix would reduce it to the folder alone)', () => {
    expect(buildShellSpec(input()).denyWrite!.filter((d) => d.endsWith('/**'))).toEqual([])
  })
})

describe('buildShellSpec', () => {
  it('builds the 3.2 spec exactly: constant command, confinement, deny list, replaced environment', () => {
    const i = input()
    const spec = buildShellSpec(i)
    expect(spec).toEqual({
      workspaceDir: i.scratch,
      command: '/bin/bash --noprofile --norc',
      executionProfile: 'lightweight',
      allowedDomains: [],
      allowLocalBinding: false,
      allowWrite: [i.scratch, `${HOME}/projects/app`],
      denyWrite: [
        ...controlFileDenyGlobs(`${HOME}/projects/app`),
        '/tmp/claude',
        '/private/tmp/claude',
        `${HOME}/.npm/_logs`,
        `${HOME}/.claude/debug`,
      ],
      denyRead: ['/Users', '/Volumes'],
      allowRead: [`${HOME}/projects/app`, `${HOME}/projects/lib`, `${HOME}/notes`, i.scratch, `${HOME}/.nvm/versions/node/v22.1.0`],
      envReplace: true,
      env: {
        PATH: [
          '/Library/Developer/CommandLineTools/usr/bin',
          `${HOME}/.nvm/versions/node/v22.1.0/bin`,
          '/opt/homebrew/bin',
          '/opt/homebrew/sbin',
          '/usr/local/bin',
          '/usr/bin',
          '/bin',
          '/usr/sbin',
          '/sbin',
        ].join(':'),
        LANG: 'en_US.UTF-8',
        TERM: 'dumb',
        HOME: i.scratch,
        TMPDIR: i.scratch,
        GIT_CONFIG_GLOBAL: `${i.scratch}/gitconfig`,
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
        CI: '1',
        npm_config_cache: `${i.scratch}/.npm`,
        PIP_CACHE_DIR: `${i.scratch}/.pip`,
        NO_COLOR: '1',
      },
      timeoutMs: 0,
      maxRssMb: 2048,
      callerLabel: 'shell',
    })
    expect(spec.command).toBe(SHELL_COMMAND)
  })

  it('no CommandLineTools: PATH starts at the toolchain', () => {
    expect(buildShellSpec(input({ commandLineTools: null })).env!.PATH.startsWith(`${HOME}/.nvm`)).toBe(true)
  })

  it('network: registries uses the listed hosts, custom the user list, none nothing', () => {
    expect(buildShellSpec(input({ network: 'registries' })).allowedDomains).toEqual([...REGISTRY_HOSTS])
    expect(buildShellSpec(input({ network: 'custom', customHosts: ['example.com'] })).allowedDomains).toEqual(['example.com'])
    expect(REGISTRY_HOSTS).toEqual(['registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org', 'github.com', 'codeload.github.com', 'objects.githubusercontent.com'])
  })

  it('a read-only shell (worker with an empty write set) writes only scratch and still denies the srt defaults', () => {
    const spec = buildShellSpec(input({ writeSet: [] }))
    expect(spec.allowWrite).toEqual([input().scratch])
    expect(spec.denyWrite).toEqual(['/tmp/claude', '/private/tmp/claude', `${HOME}/.npm/_logs`, `${HOME}/.claude/debug`])
  })

  it('never puts the scratch folder under the control-file denies (git init and clone work there)', () => {
    expect(buildShellSpec(input()).denyWrite!.some((d) => d.startsWith(input().scratch))).toBe(false)
  })
})

describe('shellInitScript', () => {
  it('is constant text from app values: cd to the first write root, the process cap, no history, TMPDIR', () => {
    expect(shellInitScript(input())).toBe(
      `cd '${HOME}/projects/app' && ulimit -u 847 && set +o history && export TMPDIR="$HOME"`
    )
  })

  it('falls back to the first root, then scratch, and quotes paths', () => {
    expect(shellInitScript(input({ writeSet: [] }))).toBe(`cd '${HOME}/projects/app' && ulimit -u 847 && set +o history && export TMPDIR="$HOME"`)
    expect(shellInitScript(input({ grants: [] })).startsWith(`cd '${HOME}/Library/Application Support/DI/sandboxes/shell/s1' &&`)).toBe(true)
    const grants = [{ path: `${HOME}/it's`, access: 'read' as const, askBeforeEdit: true }]
    expect(shellInitScript(input({ grants })).startsWith(`cd '${HOME}/it'\\''s' &&`)).toBe(true)
  })
})
