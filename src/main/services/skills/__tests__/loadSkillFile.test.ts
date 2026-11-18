// SKILLS_SPEC_V2 §05 level 3: load_skill(name, file) — path validation, caps, and the "body first" rule.
import { describe, it, expect } from 'vitest'
import { mkdtempSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { makeService } from './helpers'
import { LOAD_SKILL_TOOL, MAX_SKILL_FILE_BYTES, safeSkillPath } from '../SkillService'

const ctx = { provider: 'lmstudio' }
const files = { 'reference.md': '# Ref\nUse table B.', 'scripts/extract.py': 'print("hi")', 'logo.png': '\u0000PNG' }
const setup = () => {
  const m = makeService()
  const s = m.add('pdf-tools', 'Read reference.md for the table.', { files })
  return { ...m, s }
}
const load = (m: ReturnType<typeof setup>, file: string, chat = 'c', turn: Set<string> = new Set()) => m.svc.loadForModel('pdf-tools', chat, ctx, turn, file)

describe('load_skill file (level 3)', () => {
  it('the tool schema takes an optional file', () => {
    expect(LOAD_SKILL_TOOL.function.parameters.required).toEqual(['name'])
    expect(Object.keys(LOAD_SKILL_TOOL.function.parameters.properties)).toEqual(['name', 'file'])
  })

  it('the body lists the bundled text files with sizes (binaries left out)', () => {
    const m = setup()
    expect(m.svc.loadForModel('pdf-tools', 'c', ctx).content).toBe(
      '[Skill: pdf-tools]\nRead reference.md for the table.\n\nBundled files (read one with load_skill name="pdf-tools" file="<path>"): reference.md (18 bytes), scripts/extract.py (11 bytes)\n[End of skill: pdf-tools]')
  })

  it('refused before the body is loaded in this chat; allowed after, in a later turn too, at the same hash', () => {
    const m = setup()
    expect(load(m, 'reference.md').content).toBe('Load the skill "pdf-tools" first (load_skill with only the name), then request its files.')
    m.svc.loadForModel('pdf-tools', 'c', ctx)
    const r = load(m, 'reference.md')
    expect(r.content).toBe('[Skill file: pdf-tools/reference.md]\n# Ref\nUse table B.\n[End of skill file: pdf-tools/reference.md]')
    expect([r.block!.phase, r.block!.trigger, r.block!.files.map((f) => f.path)]).toEqual(['done', 'model', ['reference.md']])
    expect(load(m, 'reference.md', 'other-chat').content).toContain('first') // per chat
  })

  it('allowed when the body was loaded this turn (slash) or the skill is pinned', () => {
    const m = setup()
    expect(load(m, 'reference.md', 'c', new Set(['pdf-tools'])).content).toContain('Use table B.')
    m.svc.setPinned('pdf-tools', true)
    expect(load(m, 'reference.md', 'c2').content).toContain('Use table B.')
  })

  it('traversal and absolute paths are refused without touching the disk', () => {
    const m = setup()
    m.svc.loadForModel('pdf-tools', 'c', ctx)
    for (const bad of ['../x/SKILL.md', 'scripts/../../x', '/etc/passwd', './reference.md', 'scripts//extract.py', 'C:\\x', 'a\\..\\b']) {
      expect(load(m, bad).content, bad).toBe(`"${bad}" is not a valid file path. Use a path relative to the skill folder, exactly as listed.`)
    }
    expect(['reference.md', 'scripts/extract.py'].every(safeSkillPath)).toBe(true)
  })

  it('a symlink inside the skill folder is never followed', () => {
    const m = setup()
    const outside = join(mkdtempSync(join(tmpdir(), 'di-outside-')), 'secret.txt')
    writeFileSync(outside, 'TOP SECRET')
    symlinkSync(outside, join(m.dir, m.s.id, 'link.md'))
    m.svc.loadForModel('pdf-tools', 'c', ctx)
    const r = load(m, 'link.md')
    expect(r.content).toBe('No file "link.md" in the skill "pdf-tools". Files: reference.md, scripts/extract.py.')
    expect(r.content).not.toContain('TOP SECRET')
    expect(r.block!.phase).toBe('error')
  })

  it('binary files are refused', () => {
    const m = setup()
    m.svc.loadForModel('pdf-tools', 'c', ctx)
    expect(load(m, 'logo.png').content).toBe('"logo.png" is a binary file and cannot be loaded as text.')
  })

  it('a file over 32 KB is cut with a truncation note', () => {
    const m = makeService()
    m.add('big', 'See data.md.', { files: { 'data.md': 'a'.repeat(MAX_SKILL_FILE_BYTES + 100) } })
    m.svc.loadForModel('big', 'c', ctx)
    const r = m.svc.loadForModel('big', 'c', ctx, new Set(), 'data.md')
    expect(r.content).toBe(`[Skill file: big/data.md]\n${'a'.repeat(MAX_SKILL_FILE_BYTES)}\n[Truncated: the first 32,768 of 32,868 bytes.]\n[End of skill file: big/data.md]`)
  })

  it('a file changed after install is refused and the skill re-recorded (never read from an unreviewed version)', () => {
    const m = setup()
    m.svc.loadForModel('pdf-tools', 'c', ctx)
    writeFileSync(join(m.dir, m.s.id, 'reference.md'), 'changed')
    expect(load(m, 'reference.md').content).toBe('The skill "pdf-tools" changed since it was installed and must be reviewed in the Skills browser. Answer without it.')
    expect(m.svc.get('pdf-tools')!.contentHash).not.toBe(m.s.contentHash)
    expect(load(m, 'reference.md').content).toContain('first') // the earlier body load was for the old hash
  })

  it('built-ins have no files; locked and unknown skills keep their existing errors', () => {
    const m = setup()
    m.svc.loadForModel('graphics-svg', 'c', ctx)
    expect(m.svc.loadForModel('graphics-svg', 'c', ctx, new Set(), 'x.md').content).toBe('The skill "graphics-svg" has no bundled files.')
    m.svc.setEnabled('pdf-tools', false)
    expect(load(m, 'reference.md').content).toBe('The skill "pdf-tools" cannot be loaded: Turned off in the Skills browser. Answer without it.')
    expect(m.svc.loadForModel('nope', 'c', ctx, new Set(), 'a.md').content).toMatch(/^No skill named "nope"/)
  })
})
