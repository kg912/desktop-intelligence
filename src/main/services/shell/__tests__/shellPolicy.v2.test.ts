// specs/agent-shell-and-parity.md 3.2.1 (v2): the backend-neutral ShellPolicy, built in shellPolicy.ts and nowhere
// else. Pure; exact values.
import { describe, it, expect } from 'vitest'
import {
  buildShellPolicy,
  shellScopeKey,
  REGISTRY_HOSTS,
  DEFAULT_GUEST_ONLY_PATHS,
  VM_GUEST_HOME,
  type ShellPolicyV2Input,
} from '../shellPolicy'
import { isBareHostName } from '../../../../shared/agentTools'

const HOME = '/Users/you'
const base = (over: Partial<ShellPolicyV2Input> = {}): ShellPolicyV2Input => ({
  scope: 'chat:c1',
  isolation: 'vm',
  scratch: `${HOME}/Library/Application Support/DI/shell/c1/scratch`,
  grants: [
    { path: `${HOME}/projects/app`, access: 'write', askBeforeEdit: false },
    { path: `${HOME}/projects/lib`, access: 'write', askBeforeEdit: true },
    { path: `${HOME}/notes`, access: 'read', askBeforeEdit: true },
  ],
  blockedNames: ['.env*', '*.pem'],
  network: 'none',
  customHosts: [],
  approval: 'ask',
  ...over,
})

describe('shellScopeKey', () => {
  it('chat and worker scope keys', () => {
    expect(shellScopeKey({ chatId: 'c1' })).toBe('chat:c1')
    expect(shellScopeKey({ runId: 'r1', agentId: 'a2' })).toBe('run:r1:agent:a2')
  })
})

describe('buildShellPolicy (3.2.1)', () => {
  it('single chat on the VM: roots per D6, guest paths, VM environment, chat limits, defaults', () => {
    const p = buildShellPolicy(base())
    expect({ ...p, hash: undefined }).toEqual({
      scope: 'chat:c1',
      isolation: 'vm',
      roots: [
        { realPath: `${HOME}/projects/app`, access: 'write', guestPath: '/work/app' },
        { realPath: `${HOME}/projects/lib`, access: 'read', guestPath: '/work/lib', readWhy: 'ask-before-edit-root', askFirst: true },
        { realPath: `${HOME}/notes`, access: 'read', guestPath: '/work/notes', readWhy: 'read-only-root' },
      ],
      scratch: base().scratch,
      network: { mode: 'none', hosts: [] },
      env: {
        PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        HOME: '/home/agent',
        TMPDIR: '/tmp',
        LANG: 'C.UTF-8',
        TERM: 'dumb',
        CI: '1',
        GIT_TERMINAL_PROMPT: '0',
        NO_COLOR: '1',
        GIT_CONFIG_GLOBAL: '/home/agent/.gitconfig',
        GIT_OPTIONAL_LOCKS: '0',
      },
      limits: { cpus: 2, memoryMb: 2048, pids: 1024, diskMb: 4096, commandTimeoutMs: 120_000, maxJobs: 4, maxPty: 2 },
      blockedNames: ['.env*', '*.pem'],
      guestOnlyPaths: [...DEFAULT_GUEST_ONLY_PATHS],
      applyGate: { deleteFiles: 20, deletePercent: 5, changedFiles: 500 },
      approval: { mode: 'ask' },
    })
    expect(VM_GUEST_HOME).toBe('/home/agent')
    expect(p.hash).toMatch(/^[0-9a-f]{16}$/)
  })

  it('guest-only paths default to the spec list', () => {
    expect(DEFAULT_GUEST_ONLY_PATHS).toEqual(['node_modules', '.venv', 'venv', '__pycache__', '.tox', 'target', '.gradle', '.next/cache'])
  })

  it('v3 V2: a writable root with no declared writes in a worker step says why it is not applied', () => {
    const p = buildShellPolicy(base({ scope: 'run:r1:agent:a1', writeSet: [`${HOME}/notes/a.md`] }))
    expect(p.roots[0]).toEqual({ realPath: `${HOME}/projects/app`, access: 'read', guestPath: '/work/app', readWhy: 'outside-write-set' })
  })

  it('worker: a root is write only where the step declared writes inside it (D5); worker memory 1,536 MiB', () => {
    const writeSet = [`${HOME}/projects/app/src`, `${HOME}/projects/app/test`, `${HOME}/projects/lib/x`, `${HOME}/notes/a.md`, '/tmp/elsewhere']
    const p = buildShellPolicy(base({ scope: 'run:r1:agent:a1', writeSet }))
    expect(p.roots).toEqual([
      { realPath: `${HOME}/projects/app`, access: 'write', guestPath: '/work/app', writeSet: [`${HOME}/projects/app/src`, `${HOME}/projects/app/test`] },
      // H8: an ask-first folder keeps the step's write set inside it (applied after the apply dialog).
      { realPath: `${HOME}/projects/lib`, access: 'read', guestPath: '/work/lib', writeSet: [`${HOME}/projects/lib/x`], readWhy: 'ask-before-edit-root', askFirst: true },
      { realPath: `${HOME}/notes`, access: 'read', guestPath: '/work/notes', readWhy: 'read-only-root' },
    ])
    expect(p.limits.memoryMb).toBe(1536)
  })

  it('worker with an empty write set (read-only step): every root is read-only', () => {
    expect(buildShellPolicy(base({ scope: 'run:r1:agent:a1', writeSet: [] })).roots.map((r) => r.access)).toEqual(['read', 'read', 'read'])
  })

  it('guest paths are app-built: unsafe characters replaced, dot names escaped, duplicates numbered', () => {
    const grants = [
      { path: `${HOME}/a/app`, access: 'read' as const, askBeforeEdit: true },
      { path: `${HOME}/b/app`, access: 'read' as const, askBeforeEdit: true },
      { path: `${HOME}/my proj;$(x)`, access: 'read' as const, askBeforeEdit: true },
      { path: `${HOME}/x/..`, access: 'read' as const, askBeforeEdit: true },
      { path: `${HOME}/.hidden`, access: 'read' as const, askBeforeEdit: true },
      { path: `${HOME}/ünï`, access: 'read' as const, askBeforeEdit: true },
    ]
    expect(buildShellPolicy(base({ grants })).roots.map((r) => r.guestPath)).toEqual([
      '/work/app',
      '/work/app-2',
      '/work/my_proj___x_',
      '/work/_..',
      '/work/_.hidden',
      '/work/_n_',
    ])
  })

  it('network: registries lists the registry hosts, custom keeps only bare host names, none ignores hosts', () => {
    expect(buildShellPolicy(base({ network: 'registries' })).network).toEqual({ mode: 'registries', hosts: [...REGISTRY_HOSTS] })
    const customHosts = ['example.com', 'API.Example.org', 'http://x.com', '1.2.3.4', '*.x.com', 'localhost', 'a..b.com', 'metadata.google.internal', 'example.com']
    expect(buildShellPolicy(base({ network: 'custom', customHosts })).network).toEqual({ mode: 'custom', hosts: ['example.com', 'api.example.org'] })
    expect(buildShellPolicy(base({ network: 'none', customHosts: ['example.com'] })).network).toEqual({ mode: 'none', hosts: [] })
  })

  it('limits are clamped to the documented ranges', () => {
    const p = buildShellPolicy(base({ limits: { cpus: 9, memoryMb: 99_999, commandTimeoutMs: 1e9, maxJobs: 50 } }))
    expect(p.limits).toEqual({ cpus: 4, memoryMb: 4096, pids: 1024, diskMb: 4096, commandTimeoutMs: 600_000, maxJobs: 4, maxPty: 2 })
    const q = buildShellPolicy(base({ limits: { cpus: 0, memoryMb: 1, commandTimeoutMs: -5, maxJobs: 0 } }))
    expect(q.limits).toMatchObject({ cpus: 1, memoryMb: 512, commandTimeoutMs: 1000, maxJobs: 1 })
    expect(buildShellPolicy(base({ limits: { cpus: Number.NaN, memoryMb: Number.POSITIVE_INFINITY } })).limits).toMatchObject({ cpus: 2, memoryMb: 2048 })
  })

  it('apply-gate thresholds come from settings, clamped to at least 1', () => {
    expect(buildShellPolicy(base({ applyGate: { deleteFiles: 3, deletePercent: 0, changedFiles: 100 } })).applyGate).toEqual({ deleteFiles: 3, deletePercent: 1, changedFiles: 100 })
  })

  it('guest-only paths from settings replace the defaults; unsafe entries are dropped', () => {
    expect(buildShellPolicy(base({ guestOnlyPaths: ['node_modules', 'build/cache', '../x', '/abs', '', 'a\nb'] })).guestOnlyPaths).toEqual(['node_modules', 'build/cache'])
  })

  it('auto-in-sandbox never applies outside the VM: on Seatbelt the mode is ask (3.3)', () => {
    expect(buildShellPolicy(base({ approval: 'auto-in-sandbox' })).approval).toEqual({ mode: 'auto-in-sandbox' })
    expect(buildShellPolicy(base({ approval: 'auto-in-sandbox', isolation: 'seatbelt' })).approval).toEqual({ mode: 'ask' })
    expect(buildShellPolicy(base({ approval: 'ask-unless-safe', isolation: 'seatbelt' })).approval).toEqual({ mode: 'ask-unless-safe' })
  })

  it('the hash is stable for the same input and changes with anything that changes the boundary', () => {
    const h = buildShellPolicy(base()).hash
    expect(buildShellPolicy(base()).hash).toBe(h)
    for (const over of [{ network: 'registries' as const }, { isolation: 'seatbelt' as const }, { writeSet: [] }, { scope: 'chat:c2' }, { blockedNames: [] }]) {
      expect(buildShellPolicy(base(over)).hash).not.toBe(h)
    }
  })
})

describe('isBareHostName', () => {
  it('accepts lower-cased public host names only', () => {
    for (const ok of ['example.com', 'a.b.example.co.uk', 'x-y.io', 'registry.npmjs.org']) expect(isBareHostName(ok)).toBe(true)
    for (const bad of ['', 'com', 'Example.com', 'http://example.com', 'example.com/x', 'example.com:443', '1.2.3.4', '[::1]', '::1', '*.example.com',
      'localhost', 'foo.localhost', 'printer.local', 'metadata.google.internal', 'host.docker.internal', 'router.lan', 'nas.home.arpa',
      '-a.com', 'a-.com', 'a..com', '.a.com', 'a.com.', 'a.1com', `${'a'.repeat(64)}.com`, `${'a.'.repeat(130)}com`, 'ex ample.com', 'exämple.com']) {
      expect([bad, isBareHostName(bad)]).toEqual([bad, false])
    }
  })
})
