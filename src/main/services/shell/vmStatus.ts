// VM readiness (specs/agent-shell-and-parity.md 3.2.3 "Readiness and self-test"; D2, X34). `ready()` is what the
// offering rules read (synchronously); `check()` refreshes it: the runtime is in this build, the MSB_HOME link is the
// app's, the image is set up and matches our hash (in full once per launch), and a self-test passes in under 5 s.
// Not ready means no shell tool is offered and Settings shows the reason; nothing ever switches to Seatbelt.

import type { VmImageManifest } from './vmImage'

type Result = { ok: true } | { ok: false; reason: string }

export interface VmStatusDeps {
  runtime(): Result
  msbHome(): { ok: true; msbHome: string; real: string } | { ok: false; reason: string }
  manifest(): Promise<VmImageManifest | null>
  verify(m: VmImageManifest): Promise<Result>
  selfTest(m: VmImageManifest): Promise<{ ok: true; ms: number } | { ok: false; reason: string }>
  setup(onProgress: (s: string) => void): Promise<VmImageManifest>
}

const SELF_TEST_MAX_MS = 5000

export class VmStatus {
  private state: Result = { ok: false, reason: 'The virtual machine has not been checked yet.' }
  private verified: VmImageManifest | null = null

  constructor(private readonly d: VmStatusDeps) {}

  ready(): Result {
    return this.state
  }

  /** The verified manifest (backends start sandboxes from it); null until a check passed. */
  image(): VmImageManifest | null {
    return this.state.ok ? this.verified : null
  }

  async check(o: { full?: boolean } = {}): Promise<Result> {
    this.state = await this.run(o.full === true)
    return this.state
  }

  private async run(full: boolean): Promise<Result> {
    const rt = this.d.runtime()
    if (!rt.ok) return rt
    const home = this.d.msbHome()
    if (!home.ok) return home
    let m = full ? null : this.verified
    if (!m) {
      const read = await this.d.manifest()
      if (!read) return { ok: false, reason: 'Set up the virtual machine in Settings first (it downloads about 1 GB once).' }
      const v = await this.d.verify(read)
      if (!v.ok) return v
      m = read
      this.verified = read
    }
    try {
      const t = await this.d.selfTest(m)
      if (!t.ok) return { ok: false, reason: `The virtual machine self-test failed: ${t.reason}` }
      if (t.ms > SELF_TEST_MAX_MS) return { ok: false, reason: `The virtual machine self-test took ${(t.ms / 1000).toFixed(1)} s (at most ${SELF_TEST_MAX_MS / 1000} s).` }
    } catch (e) {
      return { ok: false, reason: `The virtual machine self-test failed: ${(e as Error).message}` }
    }
    return { ok: true }
  }

  /** First enable (with the user's consent in Settings): build the image, then a full check. */
  async setup(onProgress: (s: string) => void): Promise<Result> {
    const rt = this.d.runtime()
    if (!rt.ok) return (this.state = rt)
    const home = this.d.msbHome()
    if (!home.ok) return (this.state = home)
    try {
      await this.d.setup(onProgress)
    } catch (e) {
      return (this.state = { ok: false, reason: `The virtual machine could not be set up: ${(e as Error).message}` })
    }
    this.verified = null
    return this.check({ full: true })
  }
}
