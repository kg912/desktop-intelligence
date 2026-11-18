// SKILLS spec §07 import: every source goes through quarantine and validation and installs disabled; zip-slip,
// symlink escape, oversize and zip-bomb inputs are rejected before anything is installed (Definition of done).
import { describe, it, expect, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { makeService } from './helpers'
import { SkillImporter, parseGithubUrl } from '../SkillImporter'
import { writeZip, ZIP_LIMITS } from '../zip'

const md = (name: string, body = 'Do it.') => `---\nname: ${name}\ndescription: Use when ${name}.\n---\n\n${body}\n`
const setup = (fetchImpl?: typeof fetch) => {
  const m = makeService()
  const staging = mkdtempSync(join(tmpdir(), 'di-stage-'))
  return { ...m, staging, imp: new SkillImporter({ svc: m.svc, stagingDir: staging, fetch: fetchImpl }) }
}
const tmpZip = (files: Parameters<typeof writeZip>[0]) => { const p = join(mkdtempSync(join(tmpdir(), 'di-zip-')), 'a.zip'); writeFileSync(p, writeZip(files)); return p }

describe('preview + commit', () => {
  it('pasted SKILL.md: one candidate, quarantined, installs disabled as imported', async () => {
    const { imp, svc, staging } = setup()
    const p = await imp.preview({ kind: 'paste', text: md('pasted') })
    expect(p.skills.map((s) => [s.dir, s.name, s.errors, s.collision])).toEqual([['', 'pasted', [], false]])
    expect(readdirSync(join(staging, p.importId))).toEqual(['SKILL.md'])
    expect(svc.get('pasted')).toBeNull() // nothing live before commit
    const [s] = imp.commit(p.importId, {})
    expect([s.slug, s.origin, s.enabled, s.tier]).toEqual(['pasted', 'imported', false, 'unscanned'])
    expect(existsSync(join(staging, p.importId))).toBe(false)
  })

  it('a repo-shaped zip with several skills lists each; nested files stay with their own skill', async () => {
    const { imp, svc } = setup()
    const p = await imp.preview({ kind: 'zip', path: tmpZip([
      { path: 'README.md', data: 'repo' },
      { path: 'skills/a/SKILL.md', data: md('skill-a') }, { path: 'skills/a/scripts/run.sh', data: 'echo a', mode: 0o100755 },
      { path: 'skills/a/sub/SKILL.md', data: md('skill-sub') }, { path: 'skills/a/sub/notes.md', data: 'n' },
      { path: 'skills/b/SKILL.md', data: md('skill-b') },
    ]) })
    expect(p.skills.map((s) => [s.dir, s.name, s.files.map((f) => `${f.path}:${f.kind}`)])).toEqual([
      ['skills/a', 'skill-a', ['SKILL.md:instructions', 'scripts/run.sh:script']],
      ['skills/a/sub', 'skill-sub', ['SKILL.md:instructions', 'notes.md:resource']],
      ['skills/b', 'skill-b', ['SKILL.md:instructions']],
    ])
    imp.commit(p.importId, { 'skills/b': 'skip' })
    expect(svc.files('skill-a').map((f) => f.path)).toEqual(['SKILL.md', 'scripts/run.sh'])
    expect(svc.get('skill-b')).toBeNull()
    expect(svc.list().filter((s) => s.origin === 'imported').every((s) => !s.enabled)).toBe(true)
  })

  it('an invalid candidate shows its errors and is never installed', async () => {
    const { imp, svc } = setup()
    const p = await imp.preview({ kind: 'paste', text: '---\nname: Bad Name\ndescription: x\n---\n' })
    expect(p.skills[0].errors[0]).toMatch(/must be lowercase/)
    expect(imp.commit(p.importId, { '': 'install' })).toEqual([])
    expect(svc.list().some((s) => s.origin === 'imported')).toBe(false)
  })

  it('re-import of an existing name: install refused, replace, keep both (renamed), skip; built-ins only rename', async () => {
    const { imp, svc } = setup()
    imp.commit((await imp.preview({ kind: 'paste', text: md('dup', 'v1') })).importId, {})
    const p1 = await imp.preview({ kind: 'paste', text: md('dup', 'v2') })
    expect(p1.skills[0].collision).toBe(true)
    expect(() => imp.commit(p1.importId, { '': 'install' })).toThrow('"dup" already exists: choose replace, keep both or skip')
    const p2 = await imp.preview({ kind: 'paste', text: md('dup', 'v2') })
    imp.commit(p2.importId, { '': 'replace' })
    expect(svc.fileText('dup', 'SKILL.md')).toContain('v2')
    const p3 = await imp.preview({ kind: 'paste', text: md('dup', 'v3') })
    expect(imp.commit(p3.importId, { '': 'rename' }).map((s) => s.slug)).toEqual(['dup-2'])
    expect(svc.fileText('dup-2', 'SKILL.md')).toBe('---\nname: dup-2\ndescription: Use when dup.\n---\n\nv3\n')
    const p4 = await imp.preview({ kind: 'paste', text: md('charts-echarts') })
    expect(p4.skills[0].collisionBuiltin).toBe(true)
    expect(() => imp.commit(p4.importId, { '': 'replace' })).toThrow('built in and cannot be replaced')
  })

  it('no SKILL.md anywhere is an error', async () => {
    await expect(setup().imp.preview({ kind: 'zip', path: tmpZip([{ path: 'README.md', data: 'x' }]) })).rejects.toThrow('No SKILL.md found')
  })

  it('cancel drops the quarantine; an expired import cannot commit', async () => {
    const { imp, staging } = setup()
    const p = await imp.preview({ kind: 'paste', text: md('x') })
    imp.cancel(p.importId)
    expect(existsSync(join(staging, p.importId))).toBe(false)
    expect(() => imp.commit(p.importId, {})).toThrow('This import has expired')
  })
})

describe('rejections (Definition of done)', () => {
  it('zip-slip: an entry escaping the folder', async () => {
    await expect(setup().imp.preview({ kind: 'zip', path: tmpZip([{ path: 'SKILL.md', data: md('a') }, { path: '../../.zshrc', data: 'evil' }]) })).rejects.toThrow(/leaves the folder/)
  })
  it('zip bomb', async () => {
    await expect(setup().imp.preview({ kind: 'zip', path: tmpZip([{ path: 'SKILL.md', data: md('a') }, { path: 'pad.txt', data: Buffer.alloc(3 * 1024 * 1024) }]) })).rejects.toThrow(/zip bomb/)
  })
  it('oversize file in a folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'di-src-'))
    writeFileSync(join(dir, 'SKILL.md'), md('a'))
    writeFileSync(join(dir, 'huge.bin'), Buffer.alloc(ZIP_LIMITS.maxEntryBytes + 1))
    await expect(setup().imp.preview({ kind: 'folder', path: dir })).rejects.toThrow(/too large/)
  })
  it('symlink escape in a folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'di-src-'))
    writeFileSync(join(dir, 'SKILL.md'), md('a'))
    mkdirSync(join(dir, 'resources'))
    symlinkSync('/etc/hosts', join(dir, 'resources', 'hosts'))
    await expect(setup().imp.preview({ kind: 'folder', path: dir })).rejects.toThrow('"resources/hosts" is a symbolic link; links are not imported')
  })
  it('a folder import keeps executable bits (so scripts classify as scripts)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'di-src-'))
    writeFileSync(join(dir, 'SKILL.md'), md('a'))
    writeFileSync(join(dir, 'tool'), 'x', { mode: 0o755 })
    const p = await setup().imp.preview({ kind: 'folder', path: dir })
    expect(p.skills[0].files.map((f) => `${f.path}:${f.kind}`)).toEqual(['SKILL.md:instructions', 'tool:script'])
  })
})

describe('GitHub', () => {
  const SHA = 'a'.repeat(40), SHA2 = 'b'.repeat(40)
  const gh = (sha: string, zip: Buffer) => vi.fn(async (url: string) => {
    if (url === 'https://api.github.com/repos/o/r') return new Response(JSON.stringify({ default_branch: 'main' }))
    if (url.startsWith('https://api.github.com/repos/o/r/commits/')) return new Response(sha)
    if (url === `https://codeload.github.com/o/r/zip/${sha}`) return new Response(new Uint8Array(zip))
    return new Response('nf', { status: 404 })
  }) as unknown as typeof fetch

  it('parseGithubUrl', () => {
    expect(parseGithubUrl('https://github.com/o/r')).toEqual({ owner: 'o', repo: 'r', path: '' })
    expect(parseGithubUrl('github.com/o/r.git')).toEqual({ owner: 'o', repo: 'r', path: '' })
    expect(parseGithubUrl('https://github.com/o/r/tree/v1.2/skills/x')).toEqual({ owner: 'o', repo: 'r', ref: 'v1.2', path: 'skills/x' })
    expect(parseGithubUrl('https://github.com/o/r/blob/main/skills/x/SKILL.md')).toEqual({ owner: 'o', repo: 'r', ref: 'main', path: 'skills/x' })
    expect(parseGithubUrl('http://github.com/o/r')).toBeNull()
    expect(parseGithubUrl('https://gitlab.com/o/r')).toBeNull()
    expect(parseGithubUrl('https://github.com/o')).toBeNull()
  })

  it('resolves the default branch, pins the SHA, keeps only the sub-folder, records the source', async () => {
    const zip = writeZip([{ path: `r-${SHA}/README.md`, data: 'x' }, { path: `r-${SHA}/skills/x/SKILL.md`, data: md('gx') }, { path: `r-${SHA}/other/SKILL.md`, data: md('other') }])
    const f = gh(SHA, zip)
    const { imp } = setup(f)
    const p = await imp.preview({ kind: 'github', url: 'https://github.com/o/r/tree/main/skills/x' })
    expect(p.source).toEqual({ kind: 'github', label: `o/r/skills/x @ aaaaaaa`, url: 'https://github.com/o/r/tree/main/skills/x', ref: SHA })
    expect(p.skills.map((s) => s.name)).toEqual(['gx'])
    const [s] = imp.commit(p.importId, {})
    expect([s.sourceUrl, s.sourceRef]).toEqual(['https://github.com/o/r/tree/main/skills/x', SHA])
    expect((f as any).mock.calls.every(([, o]: [string, { headers: Record<string, string> }]) => o.headers['User-Agent'] === 'desktop-intelligence-skills')).toBe(true)
    expect(await imp.checkUpdate('gx')).toEqual({ updateAvailable: false, currentRef: SHA, latestRef: SHA, url: 'https://github.com/o/r/tree/main/skills/x' })
  })

  it('check for update reports a newer commit and never applies it', async () => {
    const zip = writeZip([{ path: `r-${SHA}/SKILL.md`, data: md('gy') }])
    let sha = SHA
    const f = vi.fn(async (url: string) => (gh(sha, zip) as any)(url)) as unknown as typeof fetch
    const { imp, svc } = setup(f)
    imp.commit((await imp.preview({ kind: 'github', url: 'https://github.com/o/r' })).importId, {})
    sha = SHA2
    expect((await imp.checkUpdate('gy')).updateAvailable).toBe(true)
    expect(svc.get('gy')!.sourceRef).toBe(SHA)
  })

  it('a missing repo or ref is an error in words', async () => {
    const { imp } = setup(vi.fn(async () => new Response('nf', { status: 404 })) as unknown as typeof fetch)
    await expect(imp.preview({ kind: 'github', url: 'https://github.com/o/r' })).rejects.toThrow('GitHub: repository not found or not accessible (404)')
    await expect(imp.preview({ kind: 'github', url: 'https://example.com/o/r' })).rejects.toThrow('Not a GitHub repository URL')
  })
})

