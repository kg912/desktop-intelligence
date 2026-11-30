// D19 (f): packaged-app smoke test. Usage: node scripts/smoke-packaged-vm.mjs ["dist/mac-arm64/Desktop Intelligence.app"]
// Checks the built app's signature, that the VM runtime is unpacked with msb's hypervisor entitlement, that no
// non-darwin binary was packaged, then boots a VM with the packaged app's own Electron binary (as Node) loading the
// packaged SDK, with an MSB_HOME that holds no runtime (so only the app's msb can run it). Prints no signing identity.
import { execFileSync, spawnSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync, readdirSync, statSync } from 'fs'
import { join, resolve } from 'path'

const app = resolve(process.argv[2] ?? 'dist/mac-arm64/Desktop Intelligence.app')
const unpacked = join(app, 'Contents/Resources/app.asar.unpacked')
const msb = join(unpacked, 'node_modules/@superradcompany/microsandbox-darwin-arm64/bin/msb')
const fail = (m) => { console.error(`FAIL ${m}`); process.exit(1) }
const ok = (m) => console.log(`ok   ${m}`)

const verify = spawnSync('codesign', ['--verify', '--deep', '--strict', app], { encoding: 'utf8' })
if (verify.status !== 0) fail(`codesign --verify --deep --strict: ${verify.stderr.trim()}`)
ok('signature verifies (deep, strict)')
const ents = execFileSync('codesign', ['-d', '--entitlements', '-', msb], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
if (!ents.includes('com.apple.security.hypervisor')) fail('msb lacks com.apple.security.hypervisor')
ok('msb has com.apple.security.hypervisor')

const foreign = []
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); const s = statSync(p, { throwIfNoEntry: false }); if (!s) continue; if (s.isDirectory()) walk(p); else if (s.size > 1024 && /^(ELF|PE32|MS-DOS)|x86_64/.test(execFileSync('file', ['-b', p], { encoding: 'utf8' }))) foreign.push(p.slice(unpacked.length + 1)) } }
walk(unpacked)
if (foreign.length) fail(`non-darwin-arm64 binaries packaged: ${foreign.join(', ')}`)
ok('no non-darwin-arm64 binary in app.asar.unpacked')

const home = mkdtempSync('/tmp/di-smoke-')
const script = join(home, 'boot.mjs')
// Resolve the SDK exactly as the app's main bundle does (from inside app.asar), then load it the way vmRuntime does
// (unpackedEntry): loading it from the asar path makes the engine look for libkrunfw beside a path that is not real.
writeFileSync(script, `const { pathToFileURL } = await import('node:url')
const { createRequire } = await import('node:module')
const { sep } = await import('node:path')
const resolved = createRequire(process.argv[2] + '/app.asar/out/main/index.js').resolve('microsandbox')
if (!resolved.includes(sep + 'app.asar' + sep)) throw new Error('SDK did not resolve inside app.asar: ' + resolved)
const msb = await import(pathToFileURL(resolved.replace(sep + 'app.asar' + sep, sep + 'app.asar.unpacked' + sep)).href)
const t0 = Date.now()
const s = await msb.Sandbox.builder('di-smoke').image('alpine:3.22').replace().network((n) => n.policy({ defaultEgress: 'deny', defaultIngress: 'deny', rules: [] })).create()
const o = await s.shell('echo booted; uname -m')
console.log(o.stdout().trim().replace('\\n', ' '), Date.now() - t0)
await s.stop(); await msb.Sandbox.remove('di-smoke').catch(() => {})
`)
const exe = join(app, 'Contents/MacOS', readdirSync(join(app, 'Contents/MacOS'))[0])
const r = spawnSync(exe, [script, join(app, 'Contents/Resources')], { encoding: 'utf8', timeout: 300_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', MSB_HOME: join(home, 'msb') } })
rmSync(home, { recursive: true, force: true })
const m = /^booted aarch64 (\d+)$/m.exec(r.stdout ?? '')
if (!m) fail(`VM boot from the packaged runtime: ${(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').slice(-3).join(' | ')}`)
ok(`VM booted from the packaged runtime and ran a command in ${m[1]} ms`)
