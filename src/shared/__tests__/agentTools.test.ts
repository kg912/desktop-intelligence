// specs/agent-parity-part-2.md 3.1: agent tool settings (project context, web_fetch), on by default.
import { describe, it, expect } from 'vitest'
import { sanitizeAgentToolsSettings, defaultAgentToolsSettings } from '../agentTools'

describe('sanitizeAgentToolsSettings', () => {
  it('defaults both on', () => {
    expect(defaultAgentToolsSettings()).toEqual({ projectContext: true, webFetch: true })
    expect(sanitizeAgentToolsSettings(undefined)).toEqual({ projectContext: true, webFetch: true })
    expect(sanitizeAgentToolsSettings('x')).toEqual({ projectContext: true, webFetch: true })
  })

  it('only an explicit false turns a setting off; unknown keys are dropped', () => {
    expect(sanitizeAgentToolsSettings({ projectContext: false, webFetch: 0, shell: true })).toEqual({ projectContext: false, webFetch: true })
    expect(sanitizeAgentToolsSettings({ webFetch: false })).toEqual({ projectContext: true, webFetch: false })
  })
})

// specs/agent-shell-and-parity.md Phase 2: the shell settings, a separate record (AppSettings.shellTooling) so the
// tests above, which pin the agent-tools record to two keys, keep passing (see progress row 548).
import { sanitizeShellToolingSettings, defaultShellToolingSettings, DEFAULT_GUEST_ONLY_PATHS, NAMED_HOSTS_HTTPS, PUBLIC_INTERNET_X24 } from '../agentTools'

describe('sanitizeShellToolingSettings', () => {
  const DEFAULTS = {
    shell: false,
    shellIsolation: 'vm',
    shellApproval: 'ask',
    shellRules: { deny: [], ask: [], allow: [] },
    shellNetwork: 'none',
    shellNetworkHosts: [],
    shellNetworkEscalation: false,
    shellCpus: 2,
    shellMemoryMb: 'auto',
    shellTimeoutMs: 120_000,
    shellBackground: true,
    shellMaxJobs: 4,
    shellPty: false,
    shellApplyGate: { deleteFiles: 20, deletePercent: 5, changedFiles: 500 },
    shellGuestOnlyPaths: [...DEFAULT_GUEST_ONLY_PATHS],
    toolchainRoots: 'auto',
  }

  it('defaults: off, VM, ask, offline, escalation and jobs on, terminals off', () => {
    expect(defaultShellToolingSettings()).toEqual(DEFAULTS)
    expect(sanitizeShellToolingSettings(undefined)).toEqual(DEFAULTS)
    expect(sanitizeShellToolingSettings([1])).toEqual(DEFAULTS)
  })

  it('only an explicit true turns an off setting on and only an explicit false turns an on setting off', () => {
    expect(sanitizeShellToolingSettings({ shell: 'yes', shellPty: 1, shellNetworkEscalation: 0, shellBackground: null })).toMatchObject({ shell: false, shellPty: false, shellBackground: true })
    expect(sanitizeShellToolingSettings({ shell: true, shellPty: true, shellNetworkEscalation: false, shellBackground: false })).toMatchObject({ shell: true, shellPty: true, shellNetworkEscalation: false, shellBackground: false })
  })

  it('enumerations keep only known values', () => {
    expect(sanitizeShellToolingSettings({ shellIsolation: 'seatbelt', shellApproval: 'auto-in-sandbox' })).toMatchObject({ shellIsolation: 'seatbelt', shellApproval: 'auto-in-sandbox' })
    expect(sanitizeShellToolingSettings({ shellIsolation: 'docker', shellApproval: 'never', shellNetwork: 'all' })).toMatchObject({ shellIsolation: 'vm', shellApproval: 'ask', shellNetwork: 'none' })
  })

  it('named hosts are hidden while HTTPS to allowed names fails on the pinned engine (D19 g): registries, custom and escalation are not selectable', () => {
    expect(NAMED_HOSTS_HTTPS).toBe(false)
    expect(sanitizeShellToolingSettings({ shellNetwork: 'registries', shellNetworkEscalation: true })).toMatchObject({ shellNetwork: 'none', shellNetworkEscalation: false })
    expect(sanitizeShellToolingSettings({ shellNetwork: 'custom' }).shellNetwork).toBe('none')
    // Public internet is selectable only while X24 passes under it (it does not on 0.8.3).
    expect([PUBLIC_INTERNET_X24, sanitizeShellToolingSettings({ shellNetwork: 'public' }).shellNetwork]).toEqual([false, 'none'])
  })

  it('hosts are bare host names, lower-cased, de-duplicated; schemes, IPs, wildcards and local names are dropped', () => {
    expect(sanitizeShellToolingSettings({ shellNetworkHosts: ['Example.COM', 'example.com', 'https://x.com', '10.0.0.1', '*.x.com', 'localhost', 'api.github.com', 7] }).shellNetworkHosts).toEqual(['example.com', 'api.github.com'])
  })

  it('rules are trimmed strings of at most 200 characters, de-duplicated, in three lists', () => {
    const long = 'x'.repeat(201)
    expect(sanitizeShellToolingSettings({ shellRules: { deny: [' git push * ', 'git push *', long, 3, ''], ask: ['npm publish *'], allow: 'all', extra: ['*'] } }).shellRules).toEqual({ deny: ['git push *'], ask: ['npm publish *'], allow: [] })
    expect(sanitizeShellToolingSettings({ shellRules: { allow: ['x'.repeat(200)] } }).shellRules.allow).toEqual(['x'.repeat(200)])
  })

  it('numbers are clamped to the documented ranges; non-numbers take the default', () => {
    expect(sanitizeShellToolingSettings({ shellCpus: 9, shellMemoryMb: 99_999, shellTimeoutMs: 1e9, shellMaxJobs: 0 })).toMatchObject({ shellCpus: 4, shellMemoryMb: 4096, shellTimeoutMs: 600_000, shellMaxJobs: 1 })
    expect(sanitizeShellToolingSettings({ shellCpus: 0, shellMemoryMb: 10, shellTimeoutMs: 5 })).toMatchObject({ shellCpus: 1, shellMemoryMb: 512, shellTimeoutMs: 1000 })
    expect(sanitizeShellToolingSettings({ shellCpus: 'x', shellMemoryMb: 'big', shellTimeoutMs: Number.NaN })).toMatchObject({ shellCpus: 2, shellMemoryMb: 'auto', shellTimeoutMs: 120_000 })
    expect(sanitizeShellToolingSettings({ shellApplyGate: { deleteFiles: 0, deletePercent: 500, changedFiles: 'x' } }).shellApplyGate).toEqual({ deleteFiles: 1, deletePercent: 100, changedFiles: 500 })
  })

  it('guest-only paths are relative entries without . or ..; toolchain roots are absolute paths or auto', () => {
    expect(sanitizeShellToolingSettings({ shellGuestOnlyPaths: ['node_modules', 'build/cache', '../x', '/abs', '', 'a b', 5] }).shellGuestOnlyPaths).toEqual(['node_modules', 'build/cache'])
    expect(sanitizeShellToolingSettings({ shellGuestOnlyPaths: [] }).shellGuestOnlyPaths).toEqual([])
    expect(sanitizeShellToolingSettings({ toolchainRoots: ['/opt/tools', '~/x', 'rel', '/a/../b', '/opt/tools'] }).toolchainRoots).toEqual(['/opt/tools'])
    expect(sanitizeShellToolingSettings({ toolchainRoots: 'manual' }).toolchainRoots).toBe('auto')
  })

  it('unknown keys are dropped', () => {
    expect(Object.keys(sanitizeShellToolingSettings({ shell: true, sneaky: 1 })).sort()).toEqual(Object.keys(DEFAULTS).sort())
  })
})
