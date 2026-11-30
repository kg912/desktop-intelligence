// specs/agent-shell-and-parity.md 3.2.3 "Guest image" and X36, with the user's decision of 2026-11-30: the image is the
// pinned public base plus local patches (setuid files removed, rg and jq added); our own hash of every image file and
// extra is recorded and checked; a planted symlink among the extras is refused. Pure over real temp files.
import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { VM_BASE_IMAGE, VM_EXTRA_PACKAGES, buildManifest, verifyImage, imagePatches, type VmImageManifest } from '../vmImage'

let base = ''
afterEach(() => { if (base) rmSync(base, { recursive: true, force: true }); base = '' })

function world() {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'di-vmimage-')))
  const msbHome = join(base, 'msb')
  mkdirSync(join(msbHome, 'cache', 'layers'), { recursive: true })
  mkdirSync(join(msbHome, 'cache', 'fsmeta'), { recursive: true })
  writeFileSync(join(msbHome, 'cache', 'layers', 'sha256_aaa.erofs'), 'layer a')
  writeFileSync(join(msbHome, 'cache', 'layers', 'sha256_bbb.erofs'), 'layer b')
  writeFileSync(join(msbHome, 'cache', 'fsmeta', 'sha256_mmm.erofs'), 'meta')
  const extras = join(base, 'extras', 'root')
  mkdirSync(join(extras, 'usr', 'bin'), { recursive: true })
  mkdirSync(join(extras, 'usr', 'lib', 'aarch64-linux-gnu'), { recursive: true })
  writeFileSync(join(extras, 'usr', 'bin', 'rg'), 'rg-binary')
  writeFileSync(join(extras, 'usr', 'bin', 'jq'), 'jq-binary')
  writeFileSync(join(extras, 'usr', 'lib', 'aarch64-linux-gnu', 'libjq.so.1.0.4'), 'libjq')
  symlinkSync('libjq.so.1.0.4', join(extras, 'usr', 'lib', 'aarch64-linux-gnu', 'libjq.so.1'))
  mkdirSync(join(extras, 'usr', 'share', 'doc'), { recursive: true })
  writeFileSync(join(extras, 'usr', 'share', 'doc', 'README'), 'docs are not copied')
  return { msbHome, extras }
}
const input = (w: ReturnType<typeof world>) => ({ msbHome: w.msbHome, extrasRoot: w.extras, diffIds: ['sha256:aaa', 'sha256:bbb'], manifestDigest: 'sha256:mmm', setuid: ['/usr/bin/su', '/usr/bin/passwd'] })

describe('the pinned base (X36)', () => {
  it('is a digest, never a tag; the extras are the four Debian packages', () => {
    expect(VM_BASE_IMAGE).toMatch(/^node@sha256:[0-9a-f]{64}$/)
    expect(VM_EXTRA_PACKAGES).toEqual(['ripgrep', 'jq', 'libjq1', 'libonig5'])
  })
})

describe('buildManifest and verifyImage', () => {
  it('records every image file and extra with its hash and mode, and the soname links as text', async () => {
    const w = world()
    const m = await buildManifest(input(w))
    expect(m.base).toBe(VM_BASE_IMAGE)
    expect(m.files.map((f) => f.path)).toEqual(['cache/layers/sha256_aaa.erofs', 'cache/layers/sha256_bbb.erofs', 'cache/fsmeta/sha256_mmm.erofs'])
    expect(m.files[0].sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(m.extras.map((e) => [e.guestPath, e.mode])).toEqual([['/usr/bin/jq', 0o755], ['/usr/bin/rg', 0o755], ['/usr/lib/aarch64-linux-gnu/libjq.so.1.0.4', 0o644]])
    expect(m.links).toEqual([{ guestPath: '/usr/lib/aarch64-linux-gnu/libjq.so.1', target: 'libjq.so.1.0.4' }])
    expect(m.setuid).toEqual(['/usr/bin/passwd', '/usr/bin/su'])
    expect(await verifyImage(m, w.msbHome, w.extras)).toEqual({ ok: true })
  })

  it('a modified layer, a modified extra, or a missing file refuses, naming it', async () => {
    const w = world()
    const m = await buildManifest(input(w))
    writeFileSync(join(w.msbHome, 'cache', 'layers', 'sha256_bbb.erofs'), 'layer B')
    expect(await verifyImage(m, w.msbHome, w.extras)).toEqual({ ok: false, reason: 'The virtual machine image does not match its recorded hash (cache/layers/sha256_bbb.erofs). Set the shell up again in Settings.' })
    const w2 = world()
    const m2 = await buildManifest(input(w2))
    writeFileSync(join(w2.extras, 'usr', 'bin', 'jq'), 'evil')
    expect((await verifyImage(m2, w2.msbHome, w2.extras)).ok).toBe(false)
    rmSync(join(w2.extras, 'usr', 'bin', 'jq'))
    expect(await verifyImage(m2, w2.msbHome, w2.extras)).toEqual({ ok: false, reason: 'The virtual machine image does not match its recorded hash (/usr/bin/jq). Set the shell up again in Settings.' })
  })

  it('an extra that is a symlink (planted by the derivation VM) is refused, never followed', async () => {
    const w = world()
    rmSync(join(w.extras, 'usr', 'bin', 'rg'))
    writeFileSync(join(base, 'host-secret'), 'secret')
    symlinkSync(join(base, 'host-secret'), join(w.extras, 'usr', 'bin', 'rg'))
    await expect(buildManifest(input(w))).rejects.toThrow('/usr/bin/rg is not a regular file; the image was not set up.')
    const ok = world()
    const m = await buildManifest(input(ok))
    rmSync(join(ok.extras, 'usr', 'bin', 'rg'))
    symlinkSync('/etc/passwd', join(ok.extras, 'usr', 'bin', 'rg'))
    expect((await verifyImage(m, ok.msbHome, ok.extras)).ok).toBe(false)
  })

  it('a link whose target leaves its folder is refused', async () => {
    const w = world()
    symlinkSync('../../../../etc/passwd', join(w.extras, 'usr', 'lib', 'aarch64-linux-gnu', 'libonig.so.5'))
    await expect(buildManifest(input(w))).rejects.toThrow('/usr/lib/aarch64-linux-gnu/libonig.so.5 links outside its folder; the image was not set up.')
  })
})

describe('imagePatches', () => {
  it('removes every setuid file, copies the extras with their modes and adds the links, in that order', async () => {
    const w = world()
    const m: VmImageManifest = await buildManifest(input(w))
    const ops: unknown[] = []
    const p = {
      remove: (x: string) => { ops.push(['remove', x]); return p },
      copyFile: (s: string, d: string, o: { mode: number }) => { ops.push(['copy', s.slice(w.extras.length), d, o.mode]); return p },
      symlink: (t: string, l: string) => { ops.push(['link', t, l]); return p },
    }
    imagePatches(m, w.extras)(p)
    expect(ops).toEqual([
      ['remove', '/usr/bin/passwd'], ['remove', '/usr/bin/su'],
      ['copy', '/usr/bin/jq', '/usr/bin/jq', 0o755], ['copy', '/usr/bin/rg', '/usr/bin/rg', 0o755], ['copy', '/usr/lib/aarch64-linux-gnu/libjq.so.1.0.4', '/usr/lib/aarch64-linux-gnu/libjq.so.1.0.4', 0o644],
      ['link', 'libjq.so.1.0.4', '/usr/lib/aarch64-linux-gnu/libjq.so.1'],
    ])
  })
})

export { readFileSync, readdirSync, statSync }
