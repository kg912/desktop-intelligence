// The VM's guest image (specs/agent-shell-and-parity.md 3.2.3, X36; the user's decision of 2026-11-30). Built on the
// user's Mac at first enable, never hosted by us: the public base pinned by its linux/arm64 manifest digest (a digest
// change is a code change), plus local patches applied to every sandbox's root at create: every setuid/setgid file
// removed, rg and jq (with jq's libraries) added from Debian's signed archive. Our own SHA-256 of every image file and
// every extra is recorded at setup and checked before boots (the engine does not check its cache: spike X36).
// The extras folder is written by the setup VM, so only regular files (and soname links inside their own folder) are
// accepted; nothing there is ever followed.

import { createHash } from 'crypto'
import { createReadStream, promises as fsp } from 'fs'
import { join, relative } from 'path'

/** node:24-bookworm, linux/arm64 manifest (bash, coreutils, git, curl, Node LTS with npm, Python 3, a C toolchain). */
export const VM_BASE_IMAGE = 'node@sha256:ac64809a8efb131e69ba488389d48cabac18d0256faf8348d39636db85cda903'
/** From the base's own Debian sources over plain HTTP (apt checks the signed indexes). */
export const VM_EXTRA_PACKAGES: readonly string[] = ['ripgrep', 'jq', 'libjq1', 'libonig5']
const EXTRA_DIRS = ['usr/bin', 'usr/lib']

export interface VmImageManifest {
  version: 1
  base: string
  /** Image files under MSB_HOME (layers by diffId, the image's fsmeta), with our hash. */
  files: { path: string; sha256: string; size: number }[]
  /** Setuid/setgid files of the base, removed from every sandbox's root. */
  setuid: string[]
  extras: { guestPath: string; sha256: string; mode: number }[]
  links: { guestPath: string; target: string }[]
}

export function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(path).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')))
  })
}

async function walkExtras(root: string): Promise<{ files: string[]; links: { guestPath: string; target: string }[] }> {
  const files: string[] = []
  const links: { guestPath: string; target: string }[] = []
  const visit = async (dir: string): Promise<void> => {
    let names: import('fs').Dirent[] = []
    try { names = await fsp.readdir(join(root, dir), { withFileTypes: true }) } catch { return }
    for (const d of names) {
      const rel = `${dir}/${d.name}`
      const guestPath = `/${rel}`
      if (d.isDirectory()) { await visit(rel); continue }
      if (d.isFile()) { files.push(guestPath); continue }
      if (d.isSymbolicLink() && rel.startsWith('usr/lib/')) {
        const target = await fsp.readlink(join(root, rel))
        if (target.includes('/')) throw new Error(`${guestPath} links outside its folder; the image was not set up.`)
        links.push({ guestPath, target })
        continue
      }
      throw new Error(`${guestPath} is not a regular file; the image was not set up.`)
    }
  }
  for (const d of EXTRA_DIRS) await visit(d)
  return { files: files.sort(), links: links.sort((a, b) => a.guestPath.localeCompare(b.guestPath)) }
}

export async function buildManifest(i: { msbHome: string; extrasRoot: string; diffIds: string[]; manifestDigest: string; setuid: string[] }): Promise<VmImageManifest> {
  const imageFiles = [
    ...i.diffIds.map((d) => join(i.msbHome, 'cache', 'layers', `${d.replace(':', '_')}.erofs`)),
    join(i.msbHome, 'cache', 'fsmeta', `${i.manifestDigest.replace(':', '_')}.erofs`),
  ]
  const files = await Promise.all(imageFiles.map(async (f) => ({ path: relative(i.msbHome, f), sha256: await hashFile(f), size: (await fsp.stat(f)).size })))
  const ex = await walkExtras(i.extrasRoot)
  const extras = await Promise.all(ex.files.map(async (g) => ({ guestPath: g, sha256: await hashFile(join(i.extrasRoot, g)), mode: g.startsWith('/usr/bin/') ? 0o755 : 0o644 })))
  return { version: 1, base: VM_BASE_IMAGE, files, setuid: [...new Set(i.setuid)].sort(), extras, links: ex.links }
}

const mismatch = (what: string) => ({ ok: false as const, reason: `The virtual machine image does not match its recorded hash (${what}). Set the shell up again in Settings.` })

/** Full check: every recorded file is a regular file with its hash; every link is the recorded link. */
export async function verifyImage(m: VmImageManifest, msbHome: string, extrasRoot: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (m.version !== 1 || m.base !== VM_BASE_IMAGE) return mismatch('the base image changed')
  const regular = async (p: string) => (await fsp.lstat(p).catch(() => null))?.isFile() ?? false
  for (const f of m.files) {
    const p = join(msbHome, f.path)
    if (!(await regular(p)) || (await hashFile(p)) !== f.sha256) return mismatch(f.path)
  }
  for (const e of m.extras) {
    const p = join(extrasRoot, e.guestPath)
    if (!(await regular(p)) || (await hashFile(p)) !== e.sha256) return mismatch(e.guestPath)
  }
  for (const l of m.links) {
    const target = await fsp.readlink(join(extrasRoot, l.guestPath)).catch(() => null)
    if (target !== l.target) return mismatch(l.guestPath)
  }
  return { ok: true }
}

interface PatchLike {
  remove(path: string): PatchLike
  copyFile(src: string, dst: string, opts: { mode: number }): PatchLike
  symlink(target: string, link: string): PatchLike
}

/** The patches every sandbox gets at create: setuid files out, extras in. */
export const imagePatches = (m: VmImageManifest, extrasRoot: string) => <P extends PatchLike>(p: P): P => {
  for (const f of m.setuid) p.remove(f)
  for (const e of m.extras) p.copyFile(join(extrasRoot, e.guestPath), e.guestPath, { mode: e.mode })
  for (const l of m.links) p.symlink(l.target, l.guestPath)
  return p
}

const SETUID_FIND = 'find / -xdev \\( -perm -4000 -o -perm -2000 \\) -type f 2>/dev/null | sort'
/** Fixed text (no model or user input): Debian's signed indexes and the four packages, extracted for the patches. */
const DERIVE_SCRIPT = `set -e; cd /extras; apt-get -qq update; apt-get -qq download ${VM_EXTRA_PACKAGES.join(' ')}; for f in *.deb; do dpkg-deb -x "$f" root; done; rm -f *.deb`
type Sdk = typeof import('microsandbox')

/**
 * First enable (3.2.3): pull the pinned base, list its setuid files, fetch the extras in a one-time VM that can reach
 * only deb.debian.org over HTTP, and record our manifest. `onProgress` gets plain sentences for Settings.
 */
export async function setupImage(sdk: Sdk, o: { msbHome: string; extrasDir: string; manifestPath: string; onProgress?: (s: string) => void }): Promise<VmImageManifest> {
  const none = { defaultEgress: 'deny' as const, defaultIngress: 'deny' as const, rules: [] }
  o.onProgress?.('Downloading the Linux image (about 1 GB, once).')
  const probe = await sdk.Sandbox.builder('di-shell-setup-probe').image(VM_BASE_IMAGE).replace().label('di-shell', 'setup').network((n) => n.policy(none)).create()
  const setuid = (await probe.shell(SETUID_FIND)).stdout().split('\n').filter(Boolean)
  await probe.stop()
  await sdk.Sandbox.remove('di-shell-setup-probe').catch(() => {})
  o.onProgress?.('Adding ripgrep and jq from Debian.')
  await fsp.rm(o.extrasDir, { recursive: true, force: true })
  await fsp.mkdir(o.extrasDir, { recursive: true, mode: 0o700 })
  const bindDir = await fsp.realpath(o.extrasDir)
  const http = { direction: 'egress' as const, destination: { kind: 'domain' as const, domain: 'deb.debian.org' }, protocols: ['tcp' as const], ports: [{ start: 80, end: 80 }], action: 'allow' as const }
  const derive = await sdk.Sandbox.builder('di-shell-setup-derive').image(VM_BASE_IMAGE).replace().label('di-shell', 'setup')
    // The engine refuses a bind path that passes through a symlink: bind the resolved folder.
    .network((n) => n.policy({ defaultEgress: 'deny', defaultIngress: 'deny', rules: [http] })).volume('/extras', (m) => m.bind(bindDir)).create()
  const r = await derive.shell(DERIVE_SCRIPT)
  await derive.stop()
  await sdk.Sandbox.remove('di-shell-setup-derive').catch(() => {})
  if (r.code !== 0) throw new Error(`ripgrep and jq could not be added (${(r.stderr() || r.stdout()).trim().split('\n').at(-1) ?? 'unknown error'}).`)
  o.onProgress?.('Checking the image.')
  const info = await sdk.Image.inspect(VM_BASE_IMAGE)
  const m = await buildManifest({
    msbHome: o.msbHome, extrasRoot: join(o.extrasDir, 'root'),
    diffIds: (info.layers ?? []).map((l: { diffId: string }) => l.diffId), manifestDigest: VM_BASE_IMAGE.split('@')[1], setuid,
  })
  await fsp.writeFile(o.manifestPath, JSON.stringify(m, null, 2), { mode: 0o600 })
  return m
}
