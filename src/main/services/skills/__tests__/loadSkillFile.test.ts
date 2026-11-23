// SKILLS_SPEC_V2 §05 level 3: load_skill(name, file) — path validation, caps, and the "body first" rule.
import { describe, it, expect } from 'vitest'
import { mkdtempSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { makeService } from './helpers'
import { MAX_SKILL_FILE_BYTES, SKILL_FILES_MARKER, loadSkillTool, safeSkillPath } from '../SkillService'
import { SKILLS_INDEX_HEADER } from '../../SystemPromptService'
import { builtinsOff } from './helpers'

const ctx = { provider: 'lmstudio' }
const files = { 'reference.md': '# Ref\nUse table B.', 'scripts/extract.py': 'print("hi")', 'logo.png': '\u0000PNG' }
const setup = () => {
  const m = makeService()
  const s = m.add('pdf-tools', 'Read reference.md for the table.', { files })
  return { ...m, s }
}
const load = (m: ReturnType<typeof setup>, file: string, chat = 'c', turn: Set<string> = new Set()) => m.svc.loadForModel('pdf-tools', chat, ctx, turn, file)

describe('load_skill file (level 3)', () => {
  it('the tool schema takes an optional file only when a skill has files', () => {
    expect(loadSkillTool(true).function.parameters.required).toEqual(['name'])
    expect(Object.keys(loadSkillTool(true).function.parameters.properties)).toEqual(['name', 'file'])
    expect(Object.keys(loadSkillTool(false).function.parameters.properties)).toEqual(['name'])
    expect(loadSkillTool(true).function.parameters.properties.file?.description).toContain(SKILL_FILES_MARKER)
  })

  it('built-ins only: the index has no file marker and load_skill offers no file; a folder skill with files turns both on', () => {
    const m = makeService()
    expect(m.svc.indexHasFiles(ctx)).toBe(false)
    expect(m.svc.buildIndex(ctx)).not.toContain(SKILL_FILES_MARKER)
    m.add('notes-only', 'Body') // SKILL.md alone: no files
    expect(m.svc.indexHasFiles(ctx)).toBe(false)
    m.add('pdf-tools', 'Body', { files })
    expect(m.svc.indexHasFiles(ctx)).toBe(true)
    const lines = m.svc.buildIndex(ctx).split('\n')
    expect(lines).toContain(`- pdf-tools ${SKILL_FILES_MARKER}: Use when pdf-tools is needed.`)
    expect(lines).toContain('- notes-only: Use when notes-only is needed.')
  })

  it('index format with a marker (one short marker, no new prose)', () => {
    const m = makeService()
    builtinsOff(m.svc)
    m.add('pdf-tools', 'Body', { files })
    expect(m.svc.buildIndex(ctx)).toBe(`${SKILLS_INDEX_HEADER}\n- pdf-tools ${SKILL_FILES_MARKER}: Use when pdf-tools is needed.`)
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

  it('screenshot 1: load charts-matplotlib, then a file of it → success text, no second row, nothing recorded as failed', () => {
    const m = setup()
    const first = m.svc.loadForModel('charts-matplotlib', 'c', ctx)
    expect(first.block?.phase).toBe('done')
    const again = m.svc.loadForModel('charts-matplotlib', 'c', ctx, new Set(['charts-matplotlib']), 'none')
    expect(again).toEqual({ content: 'The skill "charts-matplotlib" has no bundled files. Its full instructions are already in the conversation. Continue from them.' })
    // a later turn (body known from chat_skills) behaves the same
    expect(m.svc.loadForModel('charts-matplotlib', 'c', ctx, new Set(), 'x.md').block).toBeUndefined()
    const statuses = m.db.prepare("SELECT status FROM chat_skills WHERE slug = 'charts-matplotlib'").all()
    expect(statuses).toEqual([{ status: 'loaded' }])
  })

  it('a file of a built-in not yet loaded returns the body with the note, as one normal skill row', () => {
    const m = setup()
    const r = m.svc.loadForModel('graphics-svg', 'c', ctx, new Set(), 'x.md')
    expect(r.content.startsWith('The skill "graphics-svg" has no bundled files. Its full instructions follow; continue from them.\n\n[Skill: graphics-svg]')).toBe(true)
    expect([r.block?.phase, r.block?.kind]).toEqual(['done', undefined])
  })

  it('a folder skill with an empty file list is treated like a built-in', () => {
    const m = makeService()
    m.add('solo', 'Solo body')
    m.svc.loadForModel('solo', 'c', ctx)
    expect(m.svc.loadForModel('solo', 'c', ctx, new Set(), 'a.md')).toEqual({ content: 'The skill "solo" has no bundled files. Its full instructions are already in the conversation. Continue from them.' })
  })

  it('a missing file of a skill with files is a file failure (kind file) that lists the files that exist', () => {
    const m = setup()
    m.svc.loadForModel('pdf-tools', 'c', ctx)
    const r = load(m, 'references/api.md')
    expect(r.content).toBe('No file "references/api.md" in the skill "pdf-tools". Files: reference.md, scripts/extract.py.')
    expect([r.block!.phase, r.block!.kind, r.block!.files[0].path]).toEqual(['error', 'file', 'references/api.md'])
    expect(r.block!.reason).toBe('No file named references/api.md. The model was given the list of files that exist.')
  })

  it('a skill that is blocked keeps the skill-failure kind', () => {
    const m = setup()
    m.svc.setEnabled('pdf-tools', false)
    const r = load(m, 'reference.md')
    expect(r.content).toBe('The skill "pdf-tools" cannot be loaded: Turned off in the Skills browser. Answer without it.')
    expect([r.block!.phase, r.block!.kind ?? 'skill']).toEqual(['blocked', 'skill'])
    expect(m.svc.loadForModel('nope', 'c', ctx, new Set(), 'a.md').content).toMatch(/^No skill named "nope"/)
  })
})
