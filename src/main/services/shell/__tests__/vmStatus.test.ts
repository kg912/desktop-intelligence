// specs/agent-shell-and-parity.md 3.2.3 "Readiness and self-test" and X34: the VM is ready only when the runtime, the
// MSB_HOME link, the image (set up and verified) and the self-test all pass; otherwise the first reason is reported,
// nothing switches to Seatbelt, and readiness is never assumed before a check has run.
import { describe, it, expect } from 'vitest'
import { VmStatus, type VmStatusDeps } from '../vmStatus'

function deps(over: Partial<VmStatusDeps> = {}): VmStatusDeps & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    runtime: () => { calls.push('runtime'); return { ok: true } },
    msbHome: () => { calls.push('msbHome'); return { ok: true, msbHome: '/Users/you/.di-vm', real: '/data/vm' } },
    manifest: async () => { calls.push('manifest'); return { version: 1 } as never },
    verify: async () => { calls.push('verify'); return { ok: true } },
    selfTest: async () => { calls.push('selfTest'); return { ok: true, ms: 1200 } },
    setup: async () => { calls.push('setup'); return { version: 1 } as never },
    ...over,
  }
}

describe('VmStatus', () => {
  it('not ready until checked; then ready after runtime, link, image, verify and self-test, in that order', async () => {
    const d = deps()
    const s = new VmStatus(d)
    expect(s.ready()).toEqual({ ok: false, reason: 'The virtual machine has not been checked yet.' })
    await s.check()
    expect([s.ready(), d.calls]).toEqual([{ ok: true }, ['runtime', 'msbHome', 'manifest', 'verify', 'selfTest']])
  })

  it('reports the first failing step and stops there', async () => {
    const cases: [Partial<VmStatusDeps>, string][] = [
      [{ runtime: () => ({ ok: false, reason: 'The virtual machine runtime is missing from this build.' }) }, 'The virtual machine runtime is missing from this build.'],
      [{ msbHome: () => ({ ok: false, reason: 'link refused' }) }, 'link refused'],
      [{ manifest: async () => null }, 'Set up the virtual machine in Settings first (it downloads about 1 GB once).'],
      [{ verify: async () => ({ ok: false, reason: 'image changed' }) }, 'image changed'],
      [{ selfTest: async () => ({ ok: false, reason: 'egress to the host was not refused' }) }, 'The virtual machine self-test failed: egress to the host was not refused'],
      [{ selfTest: async () => ({ ok: true, ms: 7000 }) }, 'The virtual machine self-test took 7.0 s (at most 5 s).'],
      [{ selfTest: async () => { throw new Error('boom') } }, 'The virtual machine self-test failed: boom'],
    ]
    for (const [over, reason] of cases) {
      const s = new VmStatus(deps(over))
      await s.check()
      expect(s.ready()).toEqual({ ok: false, reason })
    }
  })

  it('verifies the image fully once per launch, then only re-tests when asked', async () => {
    const d = deps()
    const s = new VmStatus(d)
    await s.check()
    await s.check()
    expect(d.calls.filter((c) => c === 'verify').length).toBe(1)
    await s.check({ full: true })
    expect(d.calls.filter((c) => c === 'verify').length).toBe(2)
  })

  it('setup runs the image setup, then a full check; progress passes through; a failed setup is the reason', async () => {
    const d = deps()
    const s = new VmStatus(d)
    const seen: string[] = []
    await s.setup((p) => seen.push(p))
    expect([s.ready(), d.calls]).toEqual([{ ok: true }, ['runtime', 'msbHome', 'setup', 'runtime', 'msbHome', 'manifest', 'verify', 'selfTest']])
    const bad = new VmStatus(deps({ setup: async () => { throw new Error('ripgrep and jq could not be added (403).') } }))
    await bad.setup(() => {})
    expect(bad.ready()).toEqual({ ok: false, reason: 'The virtual machine could not be set up: ripgrep and jq could not be added (403).' })
  })
})

describe('VmStatus before any check', () => {
  it('with no image set up, ready() says to set it up (Settings shows the setup button) without loading anything', () => {
    const d = deps()
    expect(new VmStatus(d, { imageSetUp: () => false }).ready()).toEqual({ ok: false, reason: 'Set up the virtual machine in Settings first (it downloads about 1 GB once).' })
    expect(new VmStatus(d, { imageSetUp: () => true }).ready()).toEqual({ ok: false, reason: 'The virtual machine has not been checked yet.' })
    expect(d.calls).toEqual([])
  })
})
