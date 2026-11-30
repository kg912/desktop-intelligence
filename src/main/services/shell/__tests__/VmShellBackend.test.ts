// specs/agent-shell-and-parity.md 3.2.3: the neutral policy → the engine's sandbox, exactly (pure).
import { describe, it, expect } from 'vitest'
import { vmCreateSpec } from '../VmShellBackend'
import { buildShellPolicy } from '../shellPolicy'

const policy = (network: 'none' | 'registries' | 'custom' | 'public' = 'none', customHosts: string[] = []) => buildShellPolicy({
  scope: 'run:r1:agent:a1', isolation: 'vm', scratch: '/data/shell/x/scratch',
  grants: [{ path: '/Users/you/p', access: 'write', askBeforeEdit: false }, { path: '/Users/you/docs', access: 'read', askBeforeEdit: true }],
  writeSet: ['/Users/you/p/src'], blockedNames: [], network, customHosts, approval: 'ask',
})
const mounts = [{ hostPath: '/data/shell/x/copies/p', guestPath: '/work/p', readOnly: false }, { hostPath: '/data/shell/x/scratch', guestPath: '/scratch', readOnly: false }]

describe('vmCreateSpec', () => {
  it('limits, label, mounts (copies, scratch, home only), the guest env, start folder, deny-all network', () => {
    const p = policy()
    const s = vmCreateSpec(p, mounts, '123-abcd', '/data/shell/x/home')
    expect(s).toEqual({
      name: expect.stringMatching(/^di-[0-9a-f]{16}$/), label: '123-abcd:run:r1:agent:a1', cpus: 2, memoryMb: 1536, nproc: 1024, diskMb: 4096,
      policy: { defaultEgress: 'deny', defaultIngress: 'deny', rules: [] },
      volumes: [{ guestPath: '/work/p', hostPath: '/data/shell/x/copies/p' }, { guestPath: '/scratch', hostPath: '/data/shell/x/scratch' }, { guestPath: '/home/agent', hostPath: '/data/shell/x/home' }],
      env: p.env, cwd: '/work/p',
    })
    expect(vmCreateSpec(p, mounts, '123-abcd', '/h').name).toBe(s.name)
    expect(vmCreateSpec(p, mounts, '999-ffff', '/h').name).not.toBe(s.name)
  })
  it('registries, custom and escalated hosts become HTTPS domain rules; under none only escalated hosts', () => {
    const rule = (d: string) => ({ direction: 'egress', destination: { kind: 'domain', domain: d }, protocols: ['tcp'], ports: [{ start: 443, end: 443 }], action: 'allow' })
    expect(vmCreateSpec(policy('custom', ['example.com']), mounts, 'i', '/h', ['api.example.org']).policy.rules).toEqual([rule('example.com'), rule('api.example.org')])
    expect(vmCreateSpec(policy('registries'), mounts, 'i', '/h').policy.rules.length).toBe(6)
    expect(vmCreateSpec(policy('none'), mounts, 'i', '/h').policy.rules).toEqual([])
    expect(vmCreateSpec(policy('none'), mounts, 'i', '/h', ['x.org']).policy.rules).toEqual([rule('x.org')])
  })
  it('public is the engine\'s own public profile (DNS to the host group, then the public group)', () => {
    expect(vmCreateSpec(policy('public'), mounts, 'i', '/h').policy).toEqual({ defaultEgress: 'deny', defaultIngress: 'deny', rules: [
      { direction: 'egress', destination: { kind: 'group', group: 'host' }, protocols: ['udp', 'tcp'], ports: [{ start: 53, end: 53 }], action: 'allow' },
      { direction: 'egress', destination: { kind: 'group', group: 'public' }, protocols: [], ports: [], action: 'allow' },
    ] })
  })
})
