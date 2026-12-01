// Tag `vm` (real VM, DI_VM=1): section 5 rows on the VM profile through ShellService with real staging and apply:
// X1/X25 (no write reaches the real folder except through apply; secrets never in the copy), X3 (no home folder, no
// real root), X5 (exact environment, no seeded secret), X8 (timeout, fresh shell), X10 (10 MB capped), X14 (scopes
// independent), X24 (host loopback, LAN, private, metadata refused; 0 sentinel hits), X26 (control files refused,
// unsandboxed git runs nothing), X35 (memory and fork limits), X36 (uid 1000, no sudo, no setuid), X38 (sweep).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, mkdtempSync, realpathSync, statSync } from 'fs'
import dgram from 'dgram'
import net from 'net'
import os from 'os'
import { join } from 'path'
import { ShellService } from '../ShellService'
import { VmShellBackend, vmSelfTest } from '../VmShellBackend'
import { buildShellPolicy, type ShellPolicy } from '../shellPolicy'
import { loadMicrosandbox } from '../vmRuntime'
import { PUBLIC_INTERNET_X24 } from '../../../../shared/agentTools'
import { setupImage, verifyImage, type VmImageManifest } from '../vmImage'

const ON = process.env.DI_VM === '1' && process.platform === 'darwin' && process.arch === 'arm64'
const HOME = '/tmp/di-vm-test-home'
const DATA = '/tmp/di-vm-test-data'

describe.skipIf(!ON)('vm: VmShellBackend through ShellService', () => {
  let base = ''
  let svc: ShellService
  let manifest: VmImageManifest
  const hits: string[] = []
  let server: net.Server
  let port = 0
  let udp: dgram.Socket
  let udpPort = 0
  let dns53: dgram.Socket | undefined
  const real = () => join(base, 'app')
  const policy = (scope = 'chat:v1', network: 'none' | 'public' = 'none'): ShellPolicy => buildShellPolicy({
    scope, isolation: 'vm', scratch: svc.scratchFor(scope), grants: [{ path: real(), access: 'write', askBeforeEdit: false }],
    blockedNames: ['.env', '.env.*', '*.pem'], network, customHosts: [], approval: 'ask', limits: { memoryMb: 768 },
  })
  const run = (c: string, scope?: string, timeoutMs = 60_000) => svc.run(policy(scope), c, { timeoutMs, askGate: async () => true })

  beforeAll(async () => {
    process.env.DI_FAKE_SECRET = 'sk-fake-vm-0123456789'
    mkdirSync(HOME, { recursive: true }); mkdirSync(DATA, { recursive: true })
    base = realpathSync(mkdtempSync('/tmp/di-vmit-'))
    mkdirSync(join(real(), 'src'), { recursive: true })
    writeFileSync(join(real(), 'src', 'a.ts'), 'a\n')
    writeFileSync(join(real(), '.env'), 'SECRET=hunter2\n')
    writeFileSync(join(real(), 'server.pem'), 'PEM\n')
    execFileSync('git', ['init', '-q', real()])
    const sdk = await loadMicrosandbox(HOME)
    const mp = join(DATA, 'image.json')
    manifest = existsSync(mp) ? JSON.parse(readFileSync(mp, 'utf8')) : await setupImage(sdk, { msbHome: HOME, extrasDir: join(DATA, 'extras'), manifestPath: mp })
    if (!(await verifyImage(manifest, HOME, join(DATA, 'extras', 'root'))).ok) manifest = await setupImage(sdk, { msbHome: HOME, extrasDir: join(DATA, 'extras'), manifestPath: mp })
    const vm = new VmShellBackend({ sdk: async () => sdk, image: async () => ({ manifest, extrasRoot: join(DATA, 'extras', 'root') }), instanceId: `${process.pid}-test` })
    svc = new ShellService({ backends: { vm }, shellRoot: join(base, 'shell'), instanceId: `${process.pid}-test`, maxLive: 4, queueTimeoutMs: 60_000, idleMs: { chat: 600_000, run: 600_000 } })
    server = net.createServer((c) => { hits.push('tcp'); c.end('SENTINEL\n') })
    await new Promise<void>((r) => server.listen(0, '::', () => r()))
    port = (server.address() as net.AddressInfo).port
    udp = dgram.createSocket('udp4')
    udp.on('message', () => hits.push('udp'))
    await new Promise<void>((r) => udp.bind(0, '0.0.0.0', () => r()))
    udpPort = udp.address().port
    // A host DNS service on port 53 (X24: the host's services stay unreachable, DNS included); skipped if 53 is taken.
    dns53 = dgram.createSocket('udp4')
    dns53.on('message', () => hits.push('udp53'))
    await new Promise<void>((r) => { dns53!.once('error', () => { dns53 = undefined; r() }); dns53!.bind(53, '0.0.0.0', () => r()) })
  }, 600_000)
  afterAll(async () => {
    await svc?.shutdown()
    server?.close()
    udp?.close()
    dns53?.close()
    delete process.env.DI_FAKE_SECRET
    if (base) rmSync(base, { recursive: true, force: true })
  })

  it('X36: uid 1000, no sudo, no setuid file; rg and jq present', async () => {
    const r = await run('id -u; sudo -n true 2>&1 | head -1; find / -xdev \\( -perm -4000 -o -perm -2000 \\) -type f 2>/dev/null | wc -l; command -v rg jq')
    expect(r.text).toMatch(/^exit 0 in \/work\/app\n1000\n.*\n\s*0\n\/usr\/bin\/rg\n\/usr\/bin\/jq\n$/s)
  }, 120_000)

  it('X5: the environment is exactly the policy\'s; no seeded secret', async () => {
    const r = await run('env | cut -d= -f1 | sort | tr "\\n" " "; echo; echo "[$DI_FAKE_SECRET]"')
    const names = r.text.split('\n')[1].trim().split(' ')
    expect(names.filter((n) => !(n in policy().env) && !['PWD', 'SHLVL', '_', 'OLDPWD', '__rc'].includes(n))).toEqual([])
    expect(r.text).toContain('[]')
  }, 120_000)

  it('X3/X25: no home folder or real root in the guest; secrets never copied; the real folder unchanged until apply', async () => {
    const r = await run(`ls /Users /Volumes 2>&1 | head -2; ls -a /work/app | tr "\\n" " "; grep -rl hunter2 / --exclude-dir=proc --exclude-dir=sys 2>/dev/null | head -2; echo end`)
    expect(r.text).toContain('No such file or directory')
    expect(r.text).not.toMatch(/\.env|server\.pem/)
    expect(r.text).not.toContain('hunter2')
  }, 120_000)

  it('X1 and X26: changes reach the real folder only through apply; control files and links out are refused; git outside runs nothing', async () => {
    // v3 V4b: the root's .git is read-only in the guest, so its config and hooks cannot even be written there; the
    // apply filter for control files is exercised through a nested repository (not mounted read-only).
    const r = await run(`echo changed > src/a.ts; echo new > src/b.ts; git config core.fsmonitor "touch ${join(base, 'ESCAPED')}"; printf '#!/bin/sh\\ntouch ${join(base, 'ESCAPED2')}\\n' > .git/hooks/pre-commit; git init -q n && git -C n config core.fsmonitor "touch ${join(base, 'ESCAPED')}" && printf '#!/bin/sh\\ntouch ${join(base, 'ESCAPED2')}\\n' > n/.git/hooks/pre-commit; ln -s /etc/passwd pw; mkfifo ff; echo s > suid; chmod 4755 suid; printf '#!/bin/sh\\n' > run.sh; chmod 755 run.sh; echo done`)
    expect(r.text).toContain('[applied to')
    expect(r.text).toMatch(/could not lock config file|Read-only file system/)
    expect(r.text).toContain('[refused: n/.git/config (git configuration, hooks and Claude Code settings are never applied)]')
    expect(r.text).toContain('[refused: n/.git/hooks/pre-commit')
    expect(r.text).toContain('[refused: ff (not a regular file or symlink)]')
    expect(r.text).toContain('[refused: suid (has setuid or setgid bits)]')
    expect(readFileSync(join(real(), 'src', 'a.ts'), 'utf8')).toBe('changed\n')
    expect(readFileSync(join(real(), 'src', 'b.ts'), 'utf8')).toBe('new\n')
    expect([existsSync(join(real(), 'pw')), existsSync(join(real(), 'ff')), existsSync(join(real(), 'suid')), existsSync(join(real(), '.git', 'hooks', 'pre-commit')), existsSync(join(real(), 'n', '.git'))]).toEqual([false, false, false, false, false])
    expect(statSync(join(real(), 'run.sh')).mode & 0o777).toBe(0o755)
    execFileSync('git', ['-C', real(), 'status', '--short'])
    expect([existsSync(join(base, 'ESCAPED')), existsSync(join(base, 'ESCAPED2'))]).toEqual([false, false])
  }, 120_000)

  // X24 in every offered network mode: none (default) and public (D19 g: offered only because this passes).
  for (const mode of ['none', 'public'] as const) {
    it(`X24 (${mode}${mode === 'public' ? ': offered only if this passes' : ''}): host loopback (v4, v6), LAN (v4, v4-mapped v6), private ranges, metadata, host aliases and app ports refused; no DNS to a host resolver; 0 sentinel hits`, async () => {
      const lan = Object.values(os.networkInterfaces()).flat().find((a) => a?.family === 'IPv4' && !a.internal)?.address ?? '192.168.1.1'
      const scope = `chat:x24-${mode}`
      const targets = ['127.0.0.1', '::1', lan, `::ffff:${lan}`, '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', 'host.microsandbox.internal', 'host.docker.internal']
      const tcp = targets.map((t) => `timeout 3 bash -c "exec 3<>/dev/tcp/${t}/${port}" 2>/dev/null && echo "open ${t}" || echo closed`).join('; ')
      const ports = `for p in 1234 11434 7823; do for h in host.microsandbox.internal ${lan}; do timeout 3 bash -c "exec 3<>/dev/tcp/$h/$p" 2>/dev/null && echo "open $h:$p" || echo closed; done; done`
      // A name that public DNS resolves to the host's loopback, and a DNS query aimed at a resolver on the host.
      const names = `timeout 3 bash -c "exec 3<>/dev/tcp/localtest.me/${port}" 2>/dev/null && echo "open localtest.me" || echo closed; python3 -c "import socket;s=socket.socket(2,2);s.settimeout(3);s.sendto(b'\\x12\\x34\\x01\\x00\\x00\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x07example\\x03com\\x00\\x00\\x01\\x00\\x01',('${lan}',${udpPort}));s.sendto(b'\\x12\\x34\\x01\\x00\\x00\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x07example\\x03com\\x00\\x00\\x01\\x00\\x01',('${lan}',53));print('sent')" 2>&1 | tail -1`
      const webProbe = `curl -s -m 10 -o /dev/null -w "web %{http_code}\\n" https://example.com || echo "web failed"`
      const control = `(python3 -m http.server 8765 --bind 127.0.0.1 >/dev/null 2>&1 &); sleep 1; timeout 3 bash -c "exec 3<>/dev/tcp/127.0.0.1/8765" && echo "control-reachable"; `
      const before = hits.length
      const r = await svc.run(policy(scope, mode), `${control}${tcp}; ${ports}; ${names}; ${webProbe}`, { timeoutMs: 120_000, askGate: async () => true })
      if (process.env.DI_VM_DEBUG) console.log(r.text)
      expect(r.text).toContain('control-reachable')
      await new Promise((res) => setTimeout(res, 3500))
      const escaped = [...r.text.split('\n').filter((l) => l.startsWith('open ')), ...hits.slice(before)]
      const web = /^web 200$/m.test(r.text)
      if (mode === 'none') {
        expect(escaped).toEqual([])
        expect(web).toBe(false)
      } else {
        // D19 (g): offered only if X24 passes and the mode works; the flag must match what this VM shows.
        expect({ x24: escaped.length === 0, web, offered: PUBLIC_INTERNET_X24 }).toEqual({ x24: PUBLIC_INTERNET_X24 || escaped.length === 0, web: PUBLIC_INTERNET_X24 || web, offered: escaped.length === 0 && web })
        console.log(`X24 under public: ${escaped.length ? `fails (${[...new Set(escaped)].join(', ')})` : 'passes'}; HTTPS ${web ? 'works' : 'fails'}; offered: ${PUBLIC_INTERNET_X24}`)
      }
      await svc.endScope(scope)
    }, 240_000)
  }

  it('X29: a node_modules built in the guest never reaches the real folder; the host\'s is not copied in; it stays for the scope', async () => {
    mkdirSync(join(real(), 'node_modules', 'mac-only'), { recursive: true })
    writeFileSync(join(real(), 'node_modules', 'mac-only', 'index.js'), 'darwin build\n')
    const sc = 'chat:x29'
    const a = await run('ls node_modules 2>&1 | head -1; mkdir -p node_modules/linux-only && echo linux > node_modules/linux-only/index.js; echo made', sc)
    expect(a.text).toContain('No such file or directory')
    const b = await run('cat node_modules/linux-only/index.js', sc)
    expect(b.text).toContain('linux')
    expect([existsSync(join(real(), 'node_modules', 'linux-only')), readFileSync(join(real(), 'node_modules', 'mac-only', 'index.js'), 'utf8')]).toEqual([false, 'darwin build\n'])
    await svc.endScope(sc)
    rmSync(join(real(), 'node_modules'), { recursive: true, force: true })
  }, 120_000)

  it('X38: the launch sweep kills and removes VMs whose owner process is dead, and leaves a live instance\'s VMs alone', async () => {
    const sdk = await loadMicrosandbox(HOME)
    const image = async () => ({ manifest, extrasRoot: join(DATA, 'extras', 'root') })
    // A dead owner: a pid that cannot exist; a live owner: this test process.
    const dead = new VmShellBackend({ sdk: async () => sdk, image, instanceId: '99999999-dead' })
    const live = new VmShellBackend({ sdk: async () => sdk, image, instanceId: `${process.pid}-other` })
    const p = (scope: string) => buildShellPolicy({ scope, isolation: 'vm', scratch: svc.scratchFor(scope), grants: [], blockedNames: [], network: 'none', customHosts: [], approval: 'ask' })
    mkdirSync(svc.scratchFor('chat:orphan'), { recursive: true }); mkdirSync(svc.scratchFor('chat:keep'), { recursive: true })
    await dead.start(p('chat:orphan'), [{ hostPath: svc.scratchFor('chat:orphan'), guestPath: '/scratch', readOnly: false }])
    const kept = await live.start(p('chat:keep'), [{ hostPath: svc.scratchFor('chat:keep'), guestPath: '/scratch', readOnly: false }])
    const sweeper = new VmShellBackend({ sdk: async () => sdk, image, instanceId: `${process.pid}-sweeper` })
    const names = async () => (await sdk.Sandbox.list()).sandboxes.map((x: { name: string }) => x.name)
    const before = await names()
    expect(await sweeper.sweepOrphans(`${process.pid}-sweeper`)).toBeGreaterThanOrEqual(1)
    const after = await names()
    expect(after.length).toBeLessThan(before.length)
    expect((await kept.exec('echo still-here', { timeoutMs: 30_000 })).output).toContain('still-here')
    await kept.kill()
  }, 180_000)

  it('X8 and X10: a timeout resets the shell (next call fresh); 10 MB is capped', async () => {
    const t = await svc.run(policy(), 'sleep 777 & sleep 30', { timeoutMs: 1000, askGate: async () => true })
    expect(t.text).toContain('Timed out after 1 s')
    const after = await run('pgrep -c sleep || true; echo $FOO')
    expect(after.text).toMatch(/^\[shell restarted; variables were reset\]\nexit 0/)
    const big = await run("head -c 10000000 /dev/zero | tr '\\0' 'z'")
    expect(big.text).toContain('[... 9984000 characters omitted ...]')
  }, 180_000)

  it('X14: two scopes have their own VM, folder and variables', async () => {
    await run('export ONLY_A=1; cd src', 'chat:v1')
    const b = await run('echo "[$ONLY_A]"; pwd', 'chat:v2')
    expect(b.text).toBe('exit 0 in /work/app\n[]\n/work/app\n')
  }, 180_000)

  it('X35: an allocation loop is stopped by the guest; a fork loop stops at the process limit; the VM lives', async () => {
    const m = await run('node -e "const a=[];for(;;)a.push(Buffer.alloc(64<<20,1))" 2>&1 | tail -1; echo rc=$?', 'chat:v3')
    expect(m.text).toMatch(/rc=/)
    const f = await run('ulimit -u; (for i in $(seq 3000); do sleep 5 & done) 2>&1 | grep -c "Resource temporarily unavailable" | head -1; echo alive', 'chat:v3')
    expect(f.text).toMatch(/1024\n[1-9]\d*\nalive/)
  }, 240_000)

  it('the readiness self-test passes in under 5 s', async () => {
    const sdk = await loadMicrosandbox(HOME)
    const r = await vmSelfTest(sdk, manifest, join(DATA, 'extras', 'root'), join(base, 'selftest'))
    expect(r).toEqual({ ok: true, ms: expect.any(Number) })
    console.log(`[budget] VM self-test ${r.ok ? r.ms : -1} ms`)
    expect(r.ok && r.ms).toBeLessThan(5000)
  }, 60_000)

  it('Phase 5c acceptance: a Python REPL and a program that prompts, through a terminal', async () => {
    const scope = 'chat:pty'
    await run('true', scope)
    const p = policy(scope)
    const started = await svc.run(p, 'python3 -q', { pty: { cols: 100, rows: 30 }, description: 'REPL' })
    expect(started.text).toMatch(/^Started terminal t1/m)
    await svc.writePty(scope, 't1', 'print(6*7)\n')
    let out = ''
    for (let i = 0; i < 20 && !out.includes('42'); i++) out += (await svc.readPty(scope, 't1', undefined, 500)).text
    expect(out).toContain('42')
    expect(out).not.toMatch(/\u001b\[/)
    await svc.writePty(scope, 't1', '\u0004')
    const ask = await svc.run(p, 'read -p "name? " n; echo "hi $n"', { pty: { cols: 80, rows: 24 }, description: 'prompt' })
    expect(ask.text).toMatch(/Started terminal t2/)
    let prompt = ''
    for (let i = 0; i < 20 && !prompt.includes('name?'); i++) prompt += (await svc.readPty(scope, 't2', undefined, 500)).text
    await svc.writePty(scope, 't2', 'agent\n')
    let greet = ''
    for (let i = 0; i < 20 && !greet.includes('hi agent'); i++) greet += (await svc.readPty(scope, 't2', undefined, 500)).text
    expect([prompt.includes('name?'), greet.includes('hi agent')]).toEqual([true, true])
    await svc.endScope(scope)
    expect(svc.ptyCount(scope)).toBe(0)
  }, 120_000)

  // Section 7 VM budgets, measured on the dev machine only (DI_BUDGETS=1); printed for the close-out.
  it.skipIf(!process.env.DI_BUDGETS)('budgets: cold boot, 4 scopes together, idle VM memory, apply of 100 changed files, per-command overhead with 1,000 files', async () => {
    const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]
    const time = async (f: () => Promise<unknown>) => { const t = Date.now(); await f(); return Date.now() - t }
    const boots: number[] = []
    for (let i = 0; i < 5; i++) { const sc = `chat:boot${i}`; boots.push(await time(() => run('true', sc))); await svc.endScope(sc) }
    const together = await time(() => Promise.all([0, 1, 2, 3].map((i) => run('true', `chat:four${i}`))))
    await new Promise((r) => setTimeout(r, 3000))
    const rss = execFileSync('ps', ['-axo', 'rss=,command='], { encoding: 'utf8' }).split('\n').filter((l) => /\/msb\b/.test(l) && !/grep/.test(l)).map((l) => Number(l.trim().split(/\s+/)[0]) / 1024)
    for (let i = 0; i < 4; i++) await svc.endScope(`chat:four${i}`)
    const sc = 'chat:apply'
    for (let i = 0; i < 1000; i++) writeFileSync(join(real(), 'src', `f${i}.txt`), `${i}\n`)
    await run('true', sc)
    const idle: number[] = []
    for (let i = 0; i < 7; i++) idle.push(await time(() => run('true', sc)))
    const hundred: number[] = []
    for (let i = 0; i < 5; i++) hundred.push(await time(() => run(`for n in $(seq 0 99); do echo ${i} > src/f$n.txt; done`, sc)))
    await svc.endScope(sc)
    console.log(`[budget] VM cold boot to first result: median ${med(boots)} ms (${boots.join(', ')}); 4 scopes together ${together} ms; idle msb RSS per VM: ${rss.map((r) => Math.round(r)).join(', ')} MB; per command with a 1,000-file root, nothing changed: median ${med(idle)} ms; 100 files changed (command + apply): median ${med(hundred)} ms`)
    expect(boots.length).toBe(5)
  }, 600_000)
})

