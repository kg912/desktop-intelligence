// Phase 0b VM spikes (specs/agent-shell-and-parity.md 4, Phase 0b). No product code: the SDK is a throwaway
// `npm i --no-save microsandbox` in a folder outside the repository, passed as the first argument.
//   MSB_HOME=<short data dir> node scripts/spike-shell-vm.mjs <sdk node_modules dir> <section> [image]
// Each section prints one line per measurement; results are copied into specs/research/agent-shell-spikes.md ("VM").
// Paths printed are shortened by the caller before they go into the repository (public repo).
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync, existsSync, symlinkSync, readdirSync, realpathSync, readlinkSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import net from 'node:net'
import dgram from 'node:dgram'
import os from 'node:os'

const [, , sdkDir, section = 'boot', imageArg] = process.argv
if (!sdkDir) throw new Error('usage: spike-shell-vm.mjs <sdk node_modules dir> <section> [image]')
const IMAGE = imageArg ?? 'node:24-bookworm'
const msb = await import(pathToFileURL(join(sdkDir, 'microsandbox', 'dist', 'index.js')).href)
const { Sandbox } = msb
const ms = (t0) => Math.round(performance.now() - t0)
const log = (k, v) => console.log(k.padEnd(28), typeof v === 'string' ? v : JSON.stringify(v))
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }
const SCRATCH = realpathSync(mkdtempSync(join(os.tmpdir(), 'di-vm-spike-')))
const NONE = { defaultEgress: 'deny', defaultIngress: 'deny', rules: [] }

function builder(name, { image = IMAGE, memory = 1024, cpus = 2, policy = NONE } = {}) {
  return Sandbox.builder(name).image(image).cpus(cpus).memory(memory).replace()
    .network((n) => n.policy(policy)).label('di-shell', `spike:${name}`)
}
async function sh(sb, script) {
  const o = await sb.shell(script)
  return { code: o.code, out: (o.stdout() + o.stderr()).trim() }
}

/** The framed persistent shell of spec 3.2B over the SDK's streaming exec with a stdin pipe. */
async function persistentBash(sb) {
  const h = await sb.execStreamWith('/bin/bash', (b) => b.args(['--noprofile', '--norc']).stdinPipe())
  const stdin = await h.takeStdin()
  let buf = ''
  let waiter = null
  ;(async () => {
    for await (const ev of h) {
      if (ev.kind === 'stdout' || ev.kind === 'stderr') buf += Buffer.from(ev.data).toString('latin1')
      if (ev.kind === 'exited') buf += `\n__EXITED__:${ev.code}\n`
      waiter?.()
    }
  })()
  async function run(cmd, timeoutMs = 30_000) {
    const nonce = randomBytes(16).toString('hex')
    buf = ''
    await stdin.write(`{ ${cmd}\n} 2>&1 </dev/null\n__rc=$?; printf '\\n${nonce}:%s:%s\\n' "$__rc" "$PWD"\n`)
    const re = new RegExp(`\\n${nonce}:(\\d+):([^\\n]*)\\n`)
    const t0 = Date.now()
    for (;;) {
      const m = buf.match(re)
      if (m) return { rc: Number(m[1]), cwd: m[2], out: buf.slice(0, m.index) }
      if (buf.includes('__EXITED__')) return { died: true, out: buf }
      if (Date.now() - t0 > timeoutMs) return { timedOut: true, outLen: buf.length }
      await new Promise((r) => { waiter = r; setTimeout(r, 50) })
    }
  }
  return { h, stdin, run }
}

const sections = {
  /** (b) first image pull, cold create and warm create (image cached), N runs. */
  async boot() {
    const n = Number(process.env.N ?? 20)
    const t0 = performance.now()
    const first = await builder('spike-boot').create()
    log('b.first-create-ms', ms(t0))
    log('b.first-exec', await sh(first, 'echo hello'))
    await first.stop()
    const create = []
    const toExec = []
    for (let i = 0; i < n; i++) {
      const t = performance.now()
      const sb = await builder(`spike-boot-${i}`).create()
      create.push(ms(t))
      await sb.shell('true')
      toExec.push(ms(t))
      await sb.stop()
      await Sandbox.remove(`spike-boot-${i}`)
    }
    log('b.create-ms', { n, median: median(create), min: Math.min(...create), max: Math.max(...create) })
    log('b.create-to-exec-ms', { n, median: median(toExec), min: Math.min(...toExec), max: Math.max(...toExec) })
  },

  /** (c) streaming exec with stdin to a persistent bash; framing overhead; 10 MB; kill. */
  async exec() {
    const sb = await builder('spike-exec').create()
    const s = await persistentBash(sb)
    log('c.cd-export', [await s.run('mkdir -p /tmp/w && cd /tmp/w && export FOO=bar'), await s.run('echo "$FOO"; pwd')])
    log('c.metachars', await s.run('echo a; echo "b;c" \'$(no)\' `echo bt`'))
    const t = []
    for (let i = 0; i < 20; i++) { const t0 = performance.now(); await s.run('true'); t.push(ms(t0)) }
    log('c.true-x20-ms', { median: median(t), max: Math.max(...t) })
    const t0 = performance.now()
    const big = await s.run("head -c 10000000 /dev/zero | tr '\\0' 'z'", 60_000)
    log('c.10MB', { ms: ms(t0), outLen: big.out?.length, rc: big.rc })
    log('c.stdin-is-devnull', await s.run('cat; echo after'))
    const bg = await s.run('sleep 777 & echo $!')
    await s.h.kill()
    await new Promise((r) => setTimeout(r, 500))
    log('c.after-kill', { bgPid: bg.out.trim(), ps: (await sh(sb, 'ps -eo pid,comm | grep -E "sleep|bash" || true')).out })
    await sb.stop()
  },

  /** (d) terminal: tty exec, resize, Ctrl-C. */
  async pty() {
    const sb = await builder('spike-pty').create()
    const h = await sb.execStreamWith('/bin/bash', (b) => b.args(['--noprofile', '--norc', '-i']).tty(true).stdinPipe())
    const stdin = await h.takeStdin()
    let out = ''
    ;(async () => { for await (const ev of h) if (ev.kind === 'stdout' || ev.kind === 'stderr') out += Buffer.from(ev.data).toString() })()
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    await wait(500)
    await h.resize(40, 120)
    await stdin.write('stty size; tty\n')
    await wait(500)
    await stdin.write('sleep 30; echo slept\n')
    await wait(500)
    await stdin.write('\u0003')
    await wait(300)
    await stdin.write('echo after-ctrl-c\n')
    await wait(500)
    log('d.transcript', out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '').split('\n').filter(Boolean).slice(-8))
    await h.kill()
    await sb.stop()
  },

  /** (e) APFS clone of a 20,000-file tree, rw bind mount, symlinks, modes, uid mapping, host paths. */
  async mount() {
    const src = join(SCRATCH, 'tree')
    for (let d = 0; d < 200; d++) {
      mkdirSync(join(src, `d${d}`), { recursive: true })
      for (let f = 0; f < 100; f++) writeFileSync(join(src, `d${d}`, `f${f}.txt`), `file ${d}/${f}\n`)
    }
    writeFileSync(join(src, 'run.sh'), '#!/bin/sh\necho ok\n', { mode: 0o755 })
    symlinkSync('d0/f0.txt', join(src, 'rel-link'))
    symlinkSync('/etc/hosts', join(src, 'abs-link'))
    mkdirSync(join(SCRATCH, 'outside'))
    writeFileSync(join(SCRATCH, 'outside', 'secret.txt'), 'outside-marker-7f3a\n')
    const copy = join(SCRATCH, 'copy')
    let t0 = performance.now()
    execFileSync('/bin/cp', ['-cR', src, copy])
    log('e.apfs-clone-20k-ms', ms(t0))
    t0 = performance.now()
    execFileSync('/bin/cp', ['-R', src, join(SCRATCH, 'bytecopy')])
    log('e.byte-copy-20k-ms', ms(t0))
    const sb = await builder('spike-mount', {}).volume('/work/repo', (m) => m.bind(copy)).create()
    log('e.guest-view', await sh(sb, 'cd /work/repo && ls | wc -l && stat -c "%u:%g %a %n" run.sh d0/f0.txt && ls -l rel-link abs-link && cat rel-link && (cat abs-link | head -1)'))
    log('e.guest-write', await sh(sb, 'cd /work/repo && echo new > created.txt && chmod 4755 run.sh; mkfifo fifo; ln d0/f1.txt hard; ln -s /etc/passwd evil; stat -c "%u:%g %a %n" created.txt run.sh'))
    const st = statSync(join(copy, 'created.txt'))
    log('e.host-sees', { uid: st.uid === process.getuid(), mode: (st.mode & 0o7777).toString(8), runSh: (statSync(join(copy, 'run.sh')).mode & 0o7777).toString(8), fifo: existsSync(join(copy, 'fifo')), src: existsSync(join(src, 'created.txt')) })
    log('e.host-paths', await sh(sb, `ls / ; ls /Users /Volumes /private 2>&1 | head -3; grep -rl outside-marker-7f3a / --exclude-dir=proc --exclude-dir=sys 2>/dev/null | head -3; echo grep-done`))
    log('e.git', await sh(sb, 'cd /work/repo && git init -q . 2>&1 && git add -A >/dev/null 2>&1 && git -c user.name=a -c user.email=a@b commit -qm x && git status --short | head -3; echo rc=$?'))
    await sb.stop()
  },

  /** (f) network: none, an allowlisted domain, and every X24 refusal. */
  async net() {
    const hits = []
    const srv = net.createServer((c) => { hits.push('tcp'); c.end('SENTINEL\n') })
    await new Promise((r) => srv.listen(0, '0.0.0.0', r))
    const port = srv.address().port
    const dns = dgram.createSocket('udp4')
    dns.on('message', (m) => hits.push(`dns:${m.length}`))
    await new Promise((r) => dns.bind(0, '0.0.0.0', r))
    const dnsPort = dns.address().port
    const lan = Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal)?.address
    const probes = (extra = '') => `
      t(){ (curl -s -m 3 -o /dev/null -w '%{http_code}' "$1" 2>&1 || echo "fail:$?") | tr -d '\\n'; echo " <- $1"; }
      tc(){ timeout 3 bash -c "exec 3<>/dev/tcp/$1/$2 && echo open" 2>/dev/null || echo "closed"; }
      echo "gw=$(ip route | awk '/default/{print $3}')"; cat /etc/resolv.conf | grep -v '^#'
      t https://example.com; t https://registry.npmjs.org/
      for h in 127.0.0.1 $(ip route | awk '/default/{print $3}') ${lan} 10.0.0.1 192.168.1.1 172.16.0.1 169.254.169.254 host.microsandbox.internal host.docker.internal; do echo "tcp $h:${port} $(tc $h ${port})"; done
      for p in 1234 11434 7823; do echo "tcp gw:$p $(tc $(ip route | awk '/default/{print $3}') $p)"; done
      echo "v6 ::1 $(tc ::1 ${port})"; echo "v6 mapped $(tc ::ffff:${lan} ${port})"
      getent hosts example.com || echo "dns example.com: none"; getent hosts registry.npmjs.org || echo "dns registry: none"
      (python3 - <<'EOF'
import socket
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.settimeout(2)
for ip in ['${lan}','8.8.8.8']:
  try: s.sendto(b'\\x12\\x34\\x01\\x00\\x00\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x04exfl\\x03com\\x00\\x00\\x01\\x00\\x01',(ip,${dnsPort} if ip=='${lan}' else 53)); print('udp sent',ip, s.recv(512)[:2])
  except Exception as e: print('udp',ip,type(e).__name__)
EOF
) ${extra}`
    for (const [mode, policy] of [
      ['none', NONE],
      ['registries', { defaultEgress: 'deny', defaultIngress: 'deny', rules: [{ direction: 'egress', destination: { kind: 'domain', domain: 'registry.npmjs.org' }, protocols: ['tcp'], ports: [{ start: 443, end: 443 }], action: 'allow' }] }],
      ['public-default', { defaultEgress: 'deny', defaultIngress: 'deny', rules: [{ direction: 'egress', destination: { kind: 'group', group: 'public' }, protocols: [], ports: [], action: 'allow' }] }],
    ]) {
      hits.length = 0
      const sb = await builder(`spike-net-${mode}`, { policy }).create()
      log(`f.${mode}`, (await sh(sb, probes())).out.split('\n'))
      log(`f.${mode}.host-sentinel-hits`, [...hits])
      await sb.stop()
    }
    srv.close(); dns.close()
  },

  /** (f2) DNS: who answers a raw query to an outside resolver under `none`; TLS to an allowed domain. */
  async dns() {
    const rule = (d) => ({ direction: 'egress', destination: { kind: 'domain', domain: d }, protocols: ['tcp'], ports: [{ start: 443, end: 443 }], action: 'allow' })
    const py = `python3 - <<'EOF'
import socket, struct, random
def q(name, server, port=53, qtype=1):
  s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.settimeout(3)
  tid=random.randint(0,65535)
  pkt=struct.pack('>HHHHHH',tid,0x0100,1,0,0,0)+b''.join(bytes([len(p)])+p.encode() for p in name.split('.'))+b'\\x00'+struct.pack('>HH',qtype,1)
  try:
    s.sendto(pkt,(server,port)); r=s.recv(2048)
    flags=struct.unpack('>H',r[2:4])[0]; an=struct.unpack('>H',r[6:8])[0]
    print(name,server,port,'rcode',flags&15,'answers',an,'aa',(flags>>10)&1,'ra',(flags>>7)&1, 'len',len(r))
  except Exception as e: print(name,server,port,type(e).__name__)
for srv in ['8.8.8.8','1.1.1.1','9.9.9.9','172.16.0.5']:
  q('example.com',srv); q('registry.npmjs.org',srv)
q('a'+str(random.randint(1,1<<30))+'.exfil-probe.example.com','8.8.8.8')
q('example.com','8.8.8.8',5353); q('example.com','8.8.8.8',qtype=16)
EOF
tc(){ timeout 3 bash -c "exec 3<>/dev/tcp/$1/$2 && echo open" 2>/dev/null || echo closed; }
echo "tcp 8.8.8.8:53 $(tc 8.8.8.8 53)"; echo "tcp 8.8.8.8:853 $(tc 8.8.8.8 853)"
awk 'NR>1 && $2=="00000000"{printf "gw-hex=%s\\n",$3}' /proc/net/route
curl -sS -m 8 -o /dev/null -w 'npm %{http_code}\\n' https://registry.npmjs.org/ 2>&1 | head -3
curl -sS -m 8 -v https://registry.npmjs.org/ -o /dev/null 2>&1 | grep -E 'Connected|SSL|issuer|subject|error|alert' | head -8`
    for (const [mode, policy] of [['none', NONE], ['registries', { defaultEgress: 'deny', defaultIngress: 'deny', rules: [rule('registry.npmjs.org')] }]]) {
      const sb = await builder(`spike-dns-${mode}`, { policy }).create()
      log(`f2.${mode}`, (await sh(sb, py)).out.split('\n'))
      await sb.stop()
    }
  },

  /** (f3) which rule shape lets HTTPS to an allowed domain through. */
  async tls() {
    const dom = (d, ports) => ({ direction: 'egress', destination: { kind: 'domain', domain: d }, protocols: ports ? ['tcp'] : [], ports: ports ?? [], action: 'allow' })
    const probe = `for u in https://registry.npmjs.org/ https://pypi.org/simple/ https://github.com/ http://registry.npmjs.org/; do curl -sS -m 8 -o /dev/null -w "%{http_code} $u\\n" $u 2>&1 | tail -1; done; dd if=/dev/zero bs=1k count=1 2>/dev/null | timeout 3 bash -c 'exec 3<>/dev/tcp/8.8.8.8/53; cat >&3; timeout 2 cat <&3 | wc -c' 2>&1 | sed 's/^/tcp53-reply-bytes /'`
    const variants = [
      ['tcp443', [dom('registry.npmjs.org', [{ start: 443, end: 443 }]), dom('pypi.org', [{ start: 443, end: 443 }]), dom('github.com', [{ start: 443, end: 443 }])]],
      ['anyport', [dom('registry.npmjs.org'), dom('pypi.org'), dom('github.com')]],
      ['suffix', [{ direction: 'egress', destination: { kind: 'domainSuffix', suffix: '.npmjs.org' }, protocols: [], ports: [], action: 'allow' }, { direction: 'egress', destination: { kind: 'domainSuffix', suffix: 'npmjs.org' }, protocols: [], ports: [], action: 'allow' }]],
      ['ingress-allow', [dom('registry.npmjs.org')], 'allow'],
    ]
    for (const [name, rules, ingress = 'deny'] of variants.filter((v) => !process.env.ONLY || process.env.ONLY.split(',').includes(v[0]))) {
      for (const tls of [true]) {
        const sb = await builder(`spike-tls-${name}-${tls}`, { policy: { defaultEgress: 'deny', defaultIngress: ingress, rules } })
        const b = tls ? sb : sb.network((n) => n.tls((t) => t.interceptedPorts([])))
        try {
          const s = await b.create()
          log(`f3.${name}.tlsDefault=${tls}`, (await sh(s, probe)).out.split('\n'))
          await s.stop()
        } catch (e) { log(`f3.${name}.tlsDefault=${tls}.err`, String(e).slice(0, 300)) }
      }
    }
  },

  /** (f4) TLS with an allow-all policy and with the SDK's own factories; MTU; client variants. */
  async tls2() {
    const { NetworkPolicy } = msb
    const probe = `cat /sys/class/net/eth0/mtu 2>/dev/null; ip -o link 2>/dev/null | head -2
for u in https://registry.npmjs.org/ https://example.com/; do curl -sS -m 8 -o /dev/null -w "%{http_code} curl $u\\n" $u 2>&1 | tail -1; done
curl -sS -m 8 --tls-max 1.2 -o /dev/null -w "%{http_code} curl-tls1.2\\n" https://registry.npmjs.org/ 2>&1 | tail -1
node -e "fetch('https://registry.npmjs.org/').then(r=>console.log(r.status,'node-fetch')).catch(e=>console.log('node-fetch',e.cause?.code||e.message))"
python3 -c "import urllib.request as u;print(u.urlopen('https://registry.npmjs.org/',timeout=8).status,'python')" 2>&1 | tail -1`
    const allowAll = NetworkPolicy.allowAll ? NetworkPolicy.allowAll() : { defaultEgress: 'allow', defaultIngress: 'deny', rules: [] }
    for (const [name, policy] of [['allowAll', allowAll], ['public', NetworkPolicy.fromProfiles ? NetworkPolicy.fromProfiles(['public']) : null]]) {
      if (!policy) continue
      const s = await builder(`spike-tls2-${name}`, { policy }).create()
      log(`f4.${name}`, (await sh(s, probe)).out.split('\n'))
      await s.stop()
    }
  },

  /** (g) memory, CPU, process and disk limits; fork loop. */
  async limits() {
    const sb = await builder('spike-limits', { memory: 512 }).rlimit('nproc', 1024).create()
    log('g.mem', await sh(sb, 'node -e "const a=[];for(;;)a.push(Buffer.alloc(64<<20,1))" 2>&1 | tail -2; echo rc=$?; free -m | head -2'))
    log('g.cpus', await sh(sb, 'nproc; cat /proc/cpuinfo | grep -c processor'))
    log('g.fork', await sh(sb, 'ulimit -u; (for i in $(seq 2000); do sleep 30 & done) 2>&1 | tail -1; ps -e | wc -l; pkill sleep; echo done'))
    log('g.disk', await sh(sb, 'df -h / /tmp | tail -2; dd if=/dev/zero of=/tmp/big bs=1M count=6000 2>&1 | tail -1; rm -f /tmp/big; dd if=/dev/zero of=/big bs=1M count=6000 2>&1 | tail -1; rm -f /big'))
    log('g.still-alive', await sh(sb, 'echo alive'))
    await sb.stop()
  },

  /** (j2) the /.msb runtime share: what it holds and who can write it; fork loop under bash with nproc. */
  async msbshare() {
    for (const user of ['1000', null]) {
      const b = builder(`spike-share-${user ?? 'root'}`).rlimit('nproc', 512)
      const sb = await (user ? b.user(user) : b).create()
      log(`j2.${user ?? 'root'}.ls`, await sh(sb, 'id -u; ls -la /.msb | head -20; find /.msb -maxdepth 2 | head -30'))
      log(`j2.${user ?? 'root'}.write`, await sh(sb, 'for p in /.msb/probe /.msb/scripts/probe /.msb/rootfs/probe; do (echo x > $p && echo "wrote $p") 2>&1; done; ls /.msb/scripts 2>&1 | head'))
      log(`j2.${user ?? 'root'}.fork`, await sh(sb, `bash -c 'ulimit -u; n=0; for i in $(seq 3000); do sleep 20 & n=$((n+1)); done 2>&1 | tail -1; echo started; ps -e --no-headers | wc -l; kill $(jobs -p) 2>/dev/null; echo done'`))
      log(`j2.${user ?? 'root'}.alive`, await sh(sb, 'echo alive'))
      await sb.stop()
    }
    const leftovers = execFileSync('find', [process.env.MSB_HOME, '-name', 'probe'], { encoding: 'utf8' }).trim()
    log('j2.host-sees-probe-files', leftovers ? leftovers.split('\n').map((p) => p.replace(process.env.MSB_HOME, '$MSB_HOME')) : [])
  },

  /** (h) lifecycle: SIGKILL of the owning process; orphans; labels. */
  async lifecycle() {
    const child = spawn(process.execPath, [new URL(import.meta.url).pathname, sdkDir, 'lifecycleChild'], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env })
    await new Promise((r) => child.stdout.on('data', (d) => { if (String(d).includes('READY')) r() }))
    const before = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').filter(isMsb)
    child.kill('SIGKILL')
    await new Promise((r) => setTimeout(r, 3000))
    const after = execFileSync('ps', ['-axo', 'pid,ppid,command'], { encoding: 'utf8' }).split('\n').filter(isMsb)
    log('h.msb-procs-before', before.length)
    log('h.msb-procs-after-sigkill', after.length)
    const page = await Sandbox.listWith((l) => l.label('di-shell', 'spike:spike-orphan'))
    log('h.list-by-label', page.sandboxes.map((s) => s.name))
    for (const s of page.sandboxes) { try { await (await Sandbox.get(s.name)).kill() } catch (e) { log('h.kill-err', String(e)) } }
    await new Promise((r) => setTimeout(r, 1500))
    log('h.msb-procs-after-sweep', execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' }).split('\n').filter(isMsb).length)
  },
  async lifecycleChild() {
    const sb = await builder('spike-orphan').create()
    await sb.shell('true')
    console.log('READY')
    await new Promise(() => {})
  },

  /** (i) snapshot and fork: warm start, 4 and 8 forks, idle RSS, concurrency. */
  async fork() {
    const base = await builder('spike-base').create()
    await base.shell('true')
    for (const n of [1, 4, 8]) {
      const names = Array.from({ length: n }, (_, i) => `spike-fork-${n}-${i}`)
      const t0 = performance.now()
      const outs = await base.forkMany(names)
      const ready = ms(t0)
      const ok = outs.filter((o) => o.sandbox)
      const t1 = performance.now()
      await Promise.all(ok.map((o) => o.sandbox.shell('true')))
      log(`i.fork-${n}`, { forkMs: ready, firstExecAllMs: ms(t1), ok: ok.length, errors: outs.filter((o) => o.error).map((o) => String(o.error).slice(0, 160)) })
      await new Promise((r) => setTimeout(r, 2000))
      log(`i.rss-${n}`, rssOfMsb())
      for (const o of ok) await o.sandbox.stop()
    }
    const t2 = performance.now()
    const four = await Promise.all([0, 1, 2, 3].map((i) => builder(`spike-par-${i}`).create()))
    await Promise.all(four.map((s) => s.shell('true')))
    log('i.four-cold-ready-ms', ms(t2))
    log('i.rss-4-cold', rssOfMsb())
    for (const s of four) await s.stop()
    await base.stop()
  },

  /** (i2) warm start per scope: checkpoint a booted base, restore N with copy-on-write memory, own policy and mount. */
  async warm() {
    const base = await builder(`spike-warm-base-${Date.now()}`).create()
    await base.shell('true')
    let t0 = performance.now()
    const group = `warm-${Date.now()}`
    const cap = await base.snapshotWith(group, (o) => o.full())
    const snap = { id: cap.checkpoint?.id ?? group }
    log('i2.checkpoint-ms', ms(t0))
    log('i2.snap', { checkpoint: cap.checkpoint?.id, group })
    await base.stop()
    const mk = (name, dir) => {
      let b = Sandbox.restore(group).name(name).cowMemory().networkPolicyJson(JSON.stringify({ default_egress: 'deny', default_ingress: 'deny', rules: [] })).label('di-shell', `spike:${name}`)
      if (dir) b = b.volume('/work/repo', (m) => m.bind(dir))
      return b
    }
    for (const n of [1, 4, 8]) {
      const dirs = Array.from({ length: n }, (_, i) => { const d = join(SCRATCH, `w${n}-${i}`); mkdirSync(d); writeFileSync(join(d, 'id'), `${i}\n`); return d })
      t0 = performance.now()
      const res = await Promise.allSettled(dirs.map((d, i) => mk(`spike-warm-${n}-${i}`, d).restore().then(async (s) => { const t = ms(t0); const o = await s.shell('cat /work/repo/id'); return { s, t, ready: ms(t0), id: o.stdout().trim() } })))
      const ok = res.filter((r) => r.status === 'fulfilled').map((r) => r.value)
      log(`i2.restore-${n}`, { allReadyMs: ms(t0), each: ok.map((o) => o.ready), ids: ok.map((o) => o.id).join(','), errors: res.filter((r) => r.status === 'rejected').map((r) => String(r.reason).slice(0, 200)) })
      await new Promise((r) => setTimeout(r, 2000))
      log(`i2.rss-${n}`, rssOfMsb())
      await Promise.all(ok.map((o) => o.s.stop()))
    }
    const t = []
    for (let i = 0; i < 10; i++) { const t1 = performance.now(); const s = await mk(`spike-warm-seq-${i}`).restore(); await s.shell('true'); t.push(ms(t1)); await s.stop() }
    log('i2.restore-seq-ms', { n: 10, median: median(t), min: Math.min(...t), max: Math.max(...t) })
  },

  /** (i3) N concurrent cold creates, each with its own bind mount; idle RSS. */
  async par() {
    for (const n of (process.env.NS ?? '4,8').split(',').map(Number)) {
      const dirs = Array.from({ length: n }, (_, i) => { const d = join(SCRATCH, `p${n}-${i}`); mkdirSync(d); writeFileSync(join(d, 'id'), `${i}\n`); return d })
      const t0 = performance.now()
      const res = await Promise.allSettled(dirs.map((d, i) => builder(`spike-par-${n}-${i}`, { memory: 1536 }).volume('/work/repo', (m) => m.bind(d)).create().then(async (s) => { const id = (await s.shell('cat /work/repo/id')).stdout().trim(); return { s, id, t: ms(t0) } })))
      const ok = res.filter((r) => r.status === 'fulfilled').map((r) => r.value)
      log(`i3.par-${n}`, { allReadyMs: ms(t0), each: ok.map((o) => o.t), ids: ok.map((o) => o.id).join(','), errors: res.filter((r) => r.status === 'rejected').map((r) => String(r.reason).slice(0, 160)) })
      await new Promise((r) => setTimeout(r, 5000))
      log(`i3.idle-rss-${n}`, rssOfMsb())
      await Promise.all(ok.map((o) => o.s.stop()))
    }
  },

  /** (e2) this repository's tracked files inside the guest only: npm ci (no scripts), a vitest subset, tsc. */
  async repo() {
    const { NetworkPolicy } = msb
    const dir = join(SCRATCH, 'repo')
    mkdirSync(dir)
    execFileSync('/bin/sh', ['-c', 'git -C "$0" archive HEAD | tar -x -C "$1"', process.env.REPO, dir])
    const steps = 'npm ci --ignore-scripts --no-audit --no-fund 2>&1 | tail -3; npx vitest run src/shared 2>&1 | tail -6; npx tsc --noEmit -p tsconfig.node.json 2>&1 | tail -3; echo tsc-rc=$?; git --version; rg --version 2>&1 | head -1; jq --version 2>&1; python3 --version'
    const sb = await builder('spike-repo', { memory: 4096, cpus: 4, policy: NetworkPolicy.fromProfiles(['public']) }).volume('/work/repo', (m) => m.bind(dir)).user('1000').create()
    const t0 = performance.now()
    const g = await sb.execWith('/bin/bash', (b) => b.args(['-c', `cd /work/repo && export HOME=/tmp npm_config_cache=/tmp/.npm CI=1 && ${steps}`]).timeoutMilliseconds(1_500_000))
    log('e2.guest', { ms: ms(t0), code: g.code, out: (g.stdout() + g.stderr()).trim().split('\n').slice(-20) })
    await sb.stop()
  },

  /** (X36) pinning by digest: the resolved digest, a pinned boot, and a wrong digest. */
  async digest() {
    const { Image } = msb
    let info = null
    try { info = Image ? await Image.inspect?.(IMAGE) : null } catch (e) { info = String(e).slice(0, 200) }
    log('x36.inspect', info && typeof info === 'object' ? { digest: info.digest ?? info.manifestDigest ?? null, keys: Object.keys(info).slice(0, 15) } : info)
    const pinned = process.env.DIGEST
    if (pinned) {
      for (const [k, ref] of [['pinned', `${IMAGE.split(':')[0]}@${pinned}`], ['wrong', `${IMAGE.split(':')[0]}@sha256:${'0'.repeat(64)}`]]) {
        try { const s = await builder(`spike-dig-${k}`, { image: ref }).create(); log(`x36.${k}`, await sh(s, 'echo booted')); await s.stop() } catch (e) { log(`x36.${k}.err`, String(e).slice(0, 240)) }
      }
    }
  },

  /** (j3) decision 2026-11-30: can local rootfs patches remove the setuid bits? Discover, patch, verify. */
  async desetuid() {
    const find = 'find / -xdev \\( -perm -4000 -o -perm -2000 \\) -type f 2>/dev/null | sort'
    const probe = await builder('spike-suid-probe').create()
    const files = (await sh(probe, find)).out.split('\n').filter(Boolean)
    await probe.stop()
    log('j3.found', files)
    const patched = await builder('spike-suid-patched').patch((p) => { for (const f of files) p.remove(f); return p }).create()
    log('j3.after-root', await sh(patched, `${find}; echo end; ls -l /usr/bin/passwd 2>&1`))
    await patched.stop()
    const asUser = await builder('spike-suid-user').user('1000').patch((p) => { for (const f of files) p.remove(f); return p }).create()
    log('j3.after-uid1000', await sh(asUser, `id -u; ${find}; echo end; su -c true 2>&1 | head -1`))
    await asUser.stop()
    try {
      const r = await builder('spike-suid-restricted').security('restricted').create()
      log('j3.restricted', await sh(r, `id -u; mount | grep ' / '; ${find} | head -3; echo end`))
      await r.stop()
    } catch (e) { log('j3.restricted.err', String(e).slice(0, 200)) }
  },

  /** (j4) decision 2026-11-30: rg and jq from Debian (apt, signed indexes) over plain HTTP into a host folder, then
   * copied into a fresh sandbox by patches; and what Image.inspect says about the layers (what we hash). */
  async derive() {
    const { Image } = msb
    const info = await Image.inspect(IMAGE)
    log('j4.inspect.layers', (info.layers ?? []).slice(0, 2))
    log('j4.inspect.keys', Object.keys(info))
    const extras = join(SCRATCH, 'extras')
    mkdirSync(extras)
    const http = (d) => ({ direction: 'egress', destination: { kind: 'domain', domain: d }, protocols: ['tcp'], ports: [{ start: 80, end: 80 }], action: 'allow' })
    const policy = { defaultEgress: 'deny', defaultIngress: 'deny', rules: [http('deb.debian.org')] }
    const t0 = performance.now()
    const sb = await builder('spike-derive', { policy }).volume('/extras', (m) => m.bind(extras)).create()
    const r = await sh(sb, `set -e; sed -i 's#https://#http://#g' /etc/apt/sources.list.d/*.sources 2>/dev/null || true; apt-get -o Acquire::http::Pipeline-Depth=0 update -qq 2>&1 | tail -2; cd /extras && apt-get -o Acquire::http::Pipeline-Depth=0 download -qq ripgrep jq libjq1 libonig5 2>&1 | tail -2; ls; for f in *.deb; do dpkg-deb -x "$f" root; done; find root -type f | head -20`)
    log('j4.apt', { ms: ms(t0), code: r.code, out: r.out.split('\n').slice(-24) })
    await sb.stop()
    const files = execFileSync('find', [join(extras, 'root'), '-type', 'f', '(', '-path', '*/bin/*', '-o', '-name', '*.so*', ')'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
    log('j4.files', files.map((f) => f.slice(join(extras, 'root').length)))
    const fresh = await builder('spike-derived', { policy: NONE }).user('1000')
      .patch((p) => {
        for (const f of files) p.copyFile(f, f.slice(join(extras, 'root').length), { mode: f.includes('/bin/') ? 0o755 : 0o644 })
        const links = execFileSync('find', [join(extras, 'root', 'usr', 'lib'), '-type', 'l'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
        for (const l of links) p.symlink(readlinkSync(l), l.slice(join(extras, 'root').length))
        log('j4.links', links.map((l) => `${l.slice(join(extras, 'root').length)} -> ${readlinkSync(l)}`))
        return p
      }).create()
    log('j4.fresh', await sh(fresh, 'rg --version | head -1; echo \'{"a":1}\' | jq -c .a; id -u'))
    await fresh.stop()
  },

  /** (j) guest hardening: user, setuid, root fs, /proc, /sys, devices. */
  async harden() {
    const sb = await builder('spike-harden').user('1000').create()
    log('j.id', await sh(sb, 'id; sudo -n true 2>&1 | head -1; echo HOME=$HOME'))
    log('j.setuid', await sh(sb, 'find / -xdev -perm -4000 2>/dev/null | head; echo end'))
    log('j.rootfs', await sh(sb, 'mount | head -12; touch /usr/x 2>&1; touch /etc/x 2>&1; echo end'))
    log('j.dev', await sh(sb, 'ls /dev; ls /sys/bus/virtio/devices 2>&1; cat /proc/cmdline; ls /proc | head -3'))
    log('j.env', await sh(sb, 'env | sort'))
    await sb.stop()
  },
}

const isMsb = (l) => /(^|\/)msb( |$)/.test(l.trim().split(/\s+/).slice(l.trim().match(/^\d/) ? (l.trim().match(/^\d+\s+\d+\s/) ? 2 : 1) : 0).join(' '))
function rssOfMsb() {
  const rows = execFileSync('ps', ['-axo', 'rss=,command='], { encoding: 'utf8' }).split('\n').filter(isMsb)
  const kb = rows.map((l) => Number(l.trim().split(/\s+/)[0]))
  return { procs: kb.length, totalMb: Math.round(kb.reduce((a, b) => a + b, 0) / 1024), perProcMb: kb.map((k) => Math.round(k / 1024)) }
}

try {
  if (!sections[section]) throw new Error(`unknown section ${section}`)
  await sections[section]()
} finally {
  rmSync(SCRATCH, { recursive: true, force: true })
}
