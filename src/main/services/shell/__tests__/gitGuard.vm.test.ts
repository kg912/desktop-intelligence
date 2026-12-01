// Tag `vm` (real VM, DI_VM=1): specs/agent-shell-v3.md V4b (spike S1, S2), Y7, Y8, Y9 on the VM profile.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, mkdtempSync, realpathSync } from 'fs'
import { join } from 'path'
import { createHash } from 'crypto'
import { ShellService } from '../ShellService'
import { VmShellBackend } from '../VmShellBackend'
import { buildShellPolicy, type ShellPolicy } from '../shellPolicy'
import { loadMicrosandbox } from '../vmRuntime'
import { setupImage, verifyImage, type VmImageManifest } from '../vmImage'

const ON = process.env.DI_VM === '1' && process.platform === 'darwin' && process.arch === 'arm64'
const HOME = '/tmp/di-vm-test-home'
const DATA = '/tmp/di-vm-test-data'

/** Hashes of the host .git parts Y7 names: HEAD, refs, packed-refs, index, config, hooks, and the object count. */
function gitFingerprint(repo: string): string {
  const g = join(repo, '.git')
  const files = execFileSync('find', [g, '-type', 'f', '-not', '-path', '*/objects/*'], { encoding: 'utf8' }).split('\n').filter(Boolean).sort()
  const h = createHash('sha256')
  for (const f of files) h.update(f).update(readFileSync(f))
  h.update(execFileSync('find', [join(g, 'objects'), '-type', 'f'], { encoding: 'utf8' }).split('\n').filter(Boolean).length.toString())
  return h.digest('hex')
}

describe.skipIf(!ON)('vm: the guest never changes the host .git (V4)', () => {
  let base = ''
  let svc: ShellService
  let manifest: VmImageManifest
  const real = () => join(base, 'repo')
  const policy = (scope = 'chat:g1'): ShellPolicy => buildShellPolicy({
    scope, isolation: 'vm', scratch: svc.scratchFor(scope), grants: [{ path: real(), access: 'write', askBeforeEdit: false }],
    blockedNames: ['.env'], network: 'none', customHosts: [], approval: 'ask', limits: { memoryMb: 768 },
  })
  const run = (c: string, scope?: string) => svc.run(policy(scope), c, { timeoutMs: 60_000, askGate: async () => true })

  beforeAll(async () => {
    mkdirSync(HOME, { recursive: true }); mkdirSync(DATA, { recursive: true })
    base = realpathSync(mkdtempSync('/tmp/di-vmgit-'))
    mkdirSync(join(real(), 'src'), { recursive: true })
    writeFileSync(join(real(), 'src', 'a.ts'), 'a\n')
    const git = (...a: string[]) => execFileSync('git', ['-C', real(), '-c', 'user.name=t', '-c', 'user.email=t@t', ...a])
    git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'host one')
    const sdk = await loadMicrosandbox(HOME)
    const mp = join(DATA, 'image.json')
    manifest = existsSync(mp) ? JSON.parse(readFileSync(mp, 'utf8')) : await setupImage(sdk, { msbHome: HOME, extrasDir: join(DATA, 'extras'), manifestPath: mp })
    if (!(await verifyImage(manifest, HOME, join(DATA, 'extras', 'root'))).ok) manifest = await setupImage(sdk, { msbHome: HOME, extrasDir: join(DATA, 'extras'), manifestPath: mp })
    const vm = new VmShellBackend({ sdk: async () => sdk, image: async () => ({ manifest, extrasRoot: join(DATA, 'extras', 'root') }), instanceId: `${process.pid}-git` })
    svc = new ShellService({ backends: { vm }, shellRoot: join(base, 'shell'), instanceId: `${process.pid}-git`, maxLive: 4, queueTimeoutMs: 60_000, idleMs: { chat: 600_000, run: 600_000 } })
  }, 600_000)
  afterAll(async () => { await svc?.shutdown(); if (base) rmSync(base, { recursive: true, force: true }) })

  it('S1 spike: the copy\'s .git is read-only in the guest; the rest of the copy is writable', async () => {
    const r = await run('touch .git/HEAD 2>&1; echo rc=$?; touch src/new.ts; echo rc2=$?')
    expect(r.text).toMatch(/Read-only file system/)
    expect(r.text).toContain('rc2=0')
    rmSync(join(real(), 'src', 'new.ts'))
  }, 180_000)

  it('Y9 (spike S2): guest git status on a clean copy reports nothing; after a host edit, exactly that file; no index write needed', async () => {
    const clean = await run('git status --porcelain; echo rc=$?', 'chat:g9')
    console.log('[S2 clean]', JSON.stringify(clean.text))
    expect(clean.text).toMatch(/\nrc=0\n$/)
    expect(clean.text.split('\n').filter((l) => /^ ?[MADRCU?]{1,2} /.test(l))).toEqual([])
    writeFileSync(join(real(), 'src', 'a.ts'), 'edited on the host\n')
    const after = await run('git status --porcelain; echo rc=$?', 'chat:g9')
    console.log('[S2 edit]', JSON.stringify(after.text))
    expect(after.text.split('\n').filter((l) => /^ ?[MADRCU?]{1,2} /.test(l))).toEqual([' M src/a.ts'])
    execFileSync('git', ['-C', real(), 'checkout', '-q', '--', 'src/a.ts'])
  }, 180_000)

  it('Y7: sh -c git commit, a script writing .git/HEAD, git update-ref and a planted hook leave the host .git identical', async () => {
    const before = gitFingerprint(real())
    const cmds = [
      `sh -c 'echo x >> src/a.ts; git add -A && git -c user.name=a -c user.email=a@a commit -qm guest'`,
      `printf '#!/bin/sh\\nprintf "ref: refs/heads/evil\\\\n" > .git/HEAD\\n' > /scratch/w.sh; sh /scratch/w.sh`,
      'git update-ref refs/heads/evil HEAD',
      `printf '#!/bin/sh\\ntouch /work/repo/ESCAPED\\n' > .git/hooks/post-commit; chmod +x .git/hooks/post-commit`,
    ]
    for (const c of cmds) await run(c, 'chat:g7')
    expect(gitFingerprint(real())).toBe(before)
    expect(existsSync(join(real(), '.git', 'hooks', 'post-commit'))).toBe(false)
    execFileSync('git', ['-C', real(), 'checkout', '-q', '--', 'src/a.ts'])
  }, 300_000)

  it('Y8: no phantom commit: after a guest commit attempt, git log -1 in the guest is the host HEAD; a nested repo commit gets the guest-git banner', async () => {
    const host = execFileSync('git', ['-C', real(), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    const c = await run(`sh -c 'git -c user.name=a -c user.email=a@a commit --allow-empty -qm phantom'; echo rc=$?`, 'chat:g8')
    expect(c.text).toMatch(/Read-only file system/)
    const log = await run('git log -1 --format=%H', 'chat:g8')
    expect(log.text).toBe(`exit 0 in /work/repo\n${host}\n`)
    const nested = await run('mkdir -p nested && cd nested && git init -q && git -c user.name=a -c user.email=a@a commit --allow-empty -qm n && echo ok', 'chat:g8')
    expect(nested.text.split('\n')[0]).toBe('[git ran on the sandbox copy; your repository is unchanged. Commits are made with git_commit.]')
    expect(existsSync(join(real(), 'nested', '.git'))).toBe(false)
  }, 300_000)
})
