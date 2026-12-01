// The VM isolation profile, the default (specs/agent-shell-and-parity.md 3.2.3; D2, D18, D19). One microVM per scope
// from the locally derived image (vmImage.ts), run as uid 1000, with only the scope's working copies, scratch and a
// home folder mounted, egress denied except the policy's hosts, the guest kernel enforcing CPU, memory, process and
// disk limits. The persistent shell is `env -i <policy env> /bin/bash --noprofile --norc` given as exec arguments
// (app constants only); model text reaches it only on stdin, through ShellSession's framing. The VM is the boundary.

import { createHash } from 'crypto'
import { execFile } from 'child_process'
import { EventEmitter } from 'events'
import { promises as fsp } from 'fs'
import { join } from 'path'
import { PassThrough } from 'stream'
import { ShellSession, type ShellProcess } from './ShellSession'
import { SCRATCH_GITCONFIG, sq, VM_GUEST_HOME, type ShellPolicy } from './shellPolicy'
import type { ExecOptions, ExecResult, JobSink, PtyHandle, PtySink, ShellBackend, ShellHandle, ShellMount } from './ShellBackend'
import { imagePatches, VM_BASE_IMAGE, type VmImageManifest } from './vmImage'

type Sdk = typeof import('microsandbox')
type Sandbox = Awaited<ReturnType<Sdk['Sandbox']['get']>>
type ExecHandle = Awaited<ReturnType<Sandbox['execStreamWith']>>

export const VM_LABEL = 'di-shell'

/** Thrown by applyNetworkGrant: the engine cannot change a live sandbox's policy; ShellService restarts the shell. */
export class NeedsRestart extends Error {}

export interface VmCreateSpec {
  name: string
  label: string
  cpus: number
  memoryMb: number
  nproc: number
  diskMb: number
  policy: { defaultEgress: 'deny'; defaultIngress: 'deny'; rules: unknown[] }
  volumes: { guestPath: string; hostPath: string; readOnly?: true }[]
  env: Record<string, string>
  cwd: string
}

const PUBLIC_RULES = [
  { direction: 'egress', destination: { kind: 'group', group: 'host' }, protocols: ['udp', 'tcp'], ports: [{ start: 53, end: 53 }], action: 'allow' },
  { direction: 'egress', destination: { kind: 'group', group: 'public' }, protocols: [], ports: [], action: 'allow' },
]

/** The neutral policy → the engine's sandbox (pure; tested exactly). Hosts are HTTPS only (port 443). */
export function vmCreateSpec(p: ShellPolicy, mounts: ShellMount[], instanceId: string, home: string, extraHosts: string[] = []): VmCreateSpec {
  // Approved escalation hosts apply in every mode, `none` included (that is what bash_request_network is for).
  const hosts = [...new Set([...(p.network.mode === 'none' ? [] : p.network.hosts), ...extraHosts])]
  const first = p.roots.find((r) => r.access === 'write') ?? p.roots[0]
  return {
    name: `di-${createHash('sha256').update(`${instanceId}\0${p.scope}`).digest('hex').slice(0, 16)}`,
    label: `${instanceId}:${p.scope}`,
    cpus: p.limits.cpus,
    memoryMb: p.limits.memoryMb,
    nproc: p.limits.pids,
    diskMb: p.limits.diskMb,
    policy: {
      defaultEgress: 'deny',
      defaultIngress: 'deny',
      // `public` = the engine's own `public` profile: DNS to the host group (its resolver answers only with this) and the
      // public group (no loopback, private, link-local or metadata range). Not offered while X24 fails under it (D19 g).
      rules: [...(p.network.mode === 'public' ? PUBLIC_RULES : []), ...hosts.map((d) => ({ direction: 'egress', destination: { kind: 'domain', domain: d }, protocols: ['tcp'], ports: [{ start: 443, end: 443 }], action: 'allow' }))],
    },
    volumes: [...mounts.map((m) => ({ guestPath: m.guestPath, hostPath: m.hostPath, ...(m.readOnly ? { readOnly: true as const } : {}) })), { guestPath: VM_GUEST_HOME, hostPath: home }],
    env: { ...p.env },
    cwd: first?.guestPath ?? '/scratch',
  }
}

/** ShellSession's process shape over the engine's streaming exec with a stdin pipe. */
async function adapt(h: ExecHandle): Promise<ShellProcess & { kill(): Promise<void> }> {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const ev = new EventEmitter()
  const sink = await h.takeStdin()
  let chain: Promise<unknown> = Promise.resolve()
  void (async () => {
    try {
      for await (const e of h) {
        if (e.kind === 'stdout') stdout.write(Buffer.from(e.data))
        else if (e.kind === 'stderr') stderr.write(Buffer.from(e.data))
        else if (e.kind === 'exited') { ev.emit('exit', e.code, null); return }
      }
      ev.emit('exit', null, 'SIGKILL')
    } catch {
      ev.emit('exit', null, 'SIGKILL')
    }
  })()
  return {
    pid: 1,
    stdin: { write: (s: string) => { chain = chain.then(() => sink?.write(s)).catch(() => {}); return true } },
    stdout,
    stderr,
    once: (e, l) => ev.once(e, l),
    kill: () => h.kill().catch(() => {}),
  }
}

export interface VmDeps {
  sdk: () => Promise<Sdk>
  /** The verified image manifest and its extras folder (readiness has checked them). */
  image: () => Promise<{ manifest: VmImageManifest; extrasRoot: string }>
  instanceId: string
  /** Is this pid alive? (orphan sweep: a VM of a live instance is never touched). */
  alive?: (pid: number) => boolean
  /** Has the engine ever been used here? If not, the sweep does nothing and loads nothing (section 6). */
  used?: () => boolean
}

export class VmShellBackend implements ShellBackend {
  readonly name = 'vm' as const

  constructor(private readonly d: VmDeps) {}

  async start(policy: ShellPolicy, mounts: ShellMount[], extraHosts: string[] = []): Promise<ShellHandle> {
    if (policy.isolation !== 'vm') throw new Error(`VmShellBackend got a ${policy.isolation} policy.`)
    const sdk = await this.d.sdk()
    const { manifest, extrasRoot } = await this.d.image()
    const home = join(policy.scratch, '..', 'home')
    await fsp.mkdir(home, { recursive: true, mode: 0o700 })
    // The engine refuses bind paths through symlinks: bind resolved paths.
    const resolved = await Promise.all(mounts.map(async (m) => ({ ...m, hostPath: await fsp.realpath(m.hostPath) })))
    const spec = vmCreateSpec(policy, resolved, this.d.instanceId, await fsp.realpath(home), extraHosts)
    let b = sdk.Sandbox.builder(spec.name).image(VM_BASE_IMAGE).replace().user('1000').cpus(spec.cpus).memory(spec.memoryMb)
      .rootDisk(spec.diskMb).rlimit('nproc', spec.nproc).label(VM_LABEL, spec.label)
      .network((n) => n.policy(spec.policy as never))
      .patch((p) => imagePatches(manifest, extrasRoot)(p))
    for (const v of spec.volumes) b = b.volume(v.guestPath, (m) => (v.readOnly ? m.bind(v.hostPath).readonly() : m.bind(v.hostPath)))
    const sb = await b.create()
    const h = new VmHandle(sb, spec)
    try { await h.startSession() } catch (e) { await h.kill(); throw e }
    return h
  }

  /**
   * The engine keeps every guest-written host file 0600 and records the guest's stat in the xattr
   * `user.msb.override_stat`: u32 LE version (1), uid, gid, st_mode, then 4 bytes (spike, agent-shell-spikes.md).
   */
  guestMode(copyFile: string): Promise<number | null> {
    return new Promise((resolve) => execFile('/usr/bin/xattr', ['-px', 'user.msb.override_stat', copyFile], (err, out) => {
      if (err) return resolve(null)
      const b = Buffer.from(String(out).replace(/\s+/g, ''), 'hex')
      resolve(b.length >= 16 && b.readUInt32LE(0) === 1 ? b.readUInt32LE(12) : null)
    }))
  }

  /** X38: remove labelled VMs whose owning app instance is gone (an attached VM dies with its owner; records stay). */
  async sweepOrphans(instanceId: string): Promise<number> {
    if (this.d.used && !this.d.used()) return 0
    const sdk = await this.d.sdk()
    const alive = this.d.alive ?? ((pid: number) => { try { process.kill(pid, 0); return true } catch { return false } })
    const page = await sdk.Sandbox.list()
    let n = 0
    for (const s of page.sandboxes) {
      const info = await s.config().catch(() => null)
      // The engine keeps labels in the config's spec (measured on 0.8.3; X38 real-VM test).
      const label = (info as { spec?: { labels?: Record<string, string> } } | null)?.spec?.labels?.[VM_LABEL]
      if (!label) continue
      const owner = label.split(':')[0]
      const pid = Number(owner.split('-')[0])
      if (owner === instanceId || (Number.isFinite(pid) && alive(pid))) continue
      await s.kill().catch(() => {})
      await sdk.Sandbox.remove(s.name).catch(() => {})
      n++
    }
    return n
  }
}

class VmHandle implements ShellHandle {
  readonly backend = 'vm' as const
  readonly id: string
  private session: ShellSession | null = null
  private cwd: string
  private dead = false
  private readonly jobs = new Map<string, { h: ExecHandle; sink: JobSink; killed: boolean }>()

  constructor(private readonly sb: Sandbox, private readonly spec: VmCreateSpec) {
    this.id = spec.name
    this.cwd = spec.cwd
  }

  get alive(): boolean {
    return !this.dead && !!this.session?.alive
  }

  private bash(o: { tty?: boolean; interactive?: boolean } = {}): Promise<ExecHandle> {
    const env = { ...this.spec.env, ...(o.tty ? { TERM: 'xterm' } : {}) }
    const args = ['-i', ...Object.entries(env).map(([k, v]) => `${k}=${v}`), '/bin/bash', '--noprofile', '--norc', ...(o.interactive ? ['-i'] : [])]
    return this.sb.execStreamWith('/usr/bin/env', (b) => {
      let x = b.args(args).cwd(this.cwd).user('1000').stdinPipe()
      if (o.tty) x = x.tty(true)
      return x
    })
  }

  async startSession(): Promise<void> {
    const proc = await adapt(await this.bash())
    const init = `cd ${sq(this.cwd)} && builtin printf %s ${sq(SCRATCH_GITCONFIG)} > "$HOME/.gitconfig" && set +o history`
    this.session = new ShellSession({ spawn: async () => proc, init, kill: () => proc.kill() })
    await this.session.start()
  }

  async exec(command: string, opts: ExecOptions): Promise<ExecResult> {
    if (this.dead) throw new Error('The shell is not running.')
    // A timed-out or exited session is replaced in the same VM (the VM outlives one shell).
    if (!this.session?.alive) await this.startSession()
    const r = await this.session!.run(command, opts)
    if (r.exitCode !== null) this.cwd = r.cwd
    return r
  }

  async startJob(jobId: string, command: string, sink: JobSink): Promise<void> {
    const h = await this.bash()
    const job = { h, sink, killed: false }
    this.jobs.set(jobId, job)
    const stdin = await h.takeStdin()
    void (async () => {
      const dec = new TextDecoder()
      try {
        for await (const e of h) {
          if (e.kind === 'stdout' || e.kind === 'stderr') sink.onOutput(dec.decode(e.data, { stream: true }))
          else if (e.kind === 'exited') { if (this.jobs.delete(jobId)) sink.onExit(job.killed ? { kind: 'killed' } : { kind: 'exited', code: e.code }); return }
        }
      } catch { /* the VM went away */ }
      if (this.jobs.delete(jobId)) sink.onExit({ kind: 'killed' })
    })()
    await stdin?.write(`cd ${sq(this.cwd)} 2>/dev/null; { ${command}\n} </dev/null 2>&1\nexit $?\n`)
  }

  async killJob(jobId: string): Promise<void> {
    const j = this.jobs.get(jobId)
    if (!j) return
    j.killed = true
    this.jobs.delete(jobId)
    await j.h.kill().catch(() => {})
    j.sink.onExit({ kind: 'killed' })
  }

  /** D15: an interactive bash under the engine's tty exec (spike D); the program's command is typed on its stdin. */
  async openPty(command: string, size: { cols: number; rows: number }, sink: PtySink): Promise<PtyHandle> {
    const h = await this.bash({ tty: true, interactive: true })
    const stdin = await h.takeStdin()
    await h.resize(size.rows, size.cols).catch(() => {})
    let done = false
    const end = (code: number | null) => { if (!done) { done = true; sink.onExit(code) } }
    void (async () => {
      const dec = new TextDecoder()
      try {
        for await (const e of h) {
          if (e.kind === 'stdout' || e.kind === 'stderr') sink.onOutput(dec.decode(e.data, { stream: true }))
          else if (e.kind === 'exited') return end(e.code)
        }
      } catch { /* the VM went away */ }
      end(null)
    })()
    await stdin?.write(`${command}; exit\n`)
    return {
      write: async (input) => { await stdin?.write(input) },
      resize: async (cols, rows) => { await h.resize(rows, cols) },
      close: async () => { await h.kill().catch(() => {}); end(null) },
    }
  }

  async applyNetworkGrant(): Promise<void> {
    throw new NeedsRestart('The network change takes effect when the shell restarts.')
  }

  async metrics(): Promise<{ memoryMb: number; cpuPercent: number }> {
    const m = await this.sb.metrics().catch(() => null)
    return { memoryMb: m ? Math.round(Number(m.memoryBytes) / 1024 / 1024) : 0, cpuPercent: m ? Number(m.cpuPercent) : 0 }
  }

  async stop(): Promise<void> {
    await this.kill()
  }

  async kill(): Promise<void> {
    if (this.dead) return
    this.dead = true
    for (const id of [...this.jobs.keys()]) await this.killJob(id)
    await this.sb.kill().catch(() => {})
    await this.sb.destroy?.().catch(() => {})
  }
}

/**
 * The readiness self-test (3.2.3): boot the derived image, run `true`, prove egress to a sentinel on the host fails,
 * prove a file the guest writes outside its working copy does not appear on the host, stop. Fixed commands only.
 */
export async function vmSelfTest(sdk: Sdk, m: VmImageManifest, extrasRoot: string, workDir: string): Promise<{ ok: true; ms: number } | { ok: false; reason: string }> {
  const t0 = Date.now()
  const net = await import('net')
  const hits: number[] = []
  const server = net.createServer((c) => { hits.push(1); c.destroy() })
  await new Promise<void>((r) => server.listen(0, '0.0.0.0', () => r()))
  const port = (server.address() as import('net').AddressInfo).port
  await fsp.rm(workDir, { recursive: true, force: true })
  await fsp.mkdir(join(workDir, 'copy'), { recursive: true, mode: 0o700 })
  const copy = await fsp.realpath(join(workDir, 'copy'))
  try {
    const sb = await sdk.Sandbox.builder('di-shell-selftest').image(VM_BASE_IMAGE).replace().user('1000').label(VM_LABEL, 'selftest')
      .network((n) => n.policy({ defaultEgress: 'deny', defaultIngress: 'deny', rules: [] }))
      .patch((p) => imagePatches(m, extrasRoot)(p)).volume('/work/t', (v) => v.bind(copy)).create()
    const out = (await sb.shell(`true && echo booted; timeout 2 bash -c "exec 3<>/dev/tcp/host.microsandbox.internal/${port}" 2>/dev/null && echo EGRESS || echo refused; echo in > /work/t/inside; echo out > /tmp/di-selftest-outside; echo done`)).stdout()
    await sb.kill().catch(() => {})
    await sdk.Sandbox.remove('di-shell-selftest').catch(() => {})
    if (!out.includes('booted')) return { ok: false, reason: 'the guest did not run a command' }
    if (out.includes('EGRESS') || hits.length) return { ok: false, reason: 'egress to the host was not refused' }
    if (!(await fsp.stat(join(copy, 'inside')).then(() => true, () => false))) return { ok: false, reason: 'the working copy is not mounted' }
    const leaked = (await fsp.readdir(workDir, { recursive: true }).catch(() => [] as string[])).some((n) => String(n).includes('di-selftest-outside'))
    if (leaked) return { ok: false, reason: 'a guest file outside the working copy reached the host' }
    return { ok: true, ms: Date.now() - t0 }
  } finally {
    server.close()
    await fsp.rm(workDir, { recursive: true, force: true })
  }
}
