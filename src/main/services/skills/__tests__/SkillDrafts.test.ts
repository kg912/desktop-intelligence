// SKILLS spec §08 builder: drafts are the only place the model writes, never loadable, published only by a person;
// the skill-builder built-in is indexed like every skill (SKILLS_SPEC_V2 §02) and reachable by /name and load_skill.
import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { makeService, tok } from './helpers'
import { SkillDrafts, MAX_DRAFT_BODY } from '../SkillDrafts'
import { readZip } from '../zip'

const setup = () => {
  const m = makeService()
  return { ...m, drafts: new SkillDrafts({ dir: mkdtempSync(join(tmpdir(), 'di-drafts-')), svc: m.svc, countTokens: tok }) }
}
const ctx = { provider: 'lmstudio' }

describe('skill-builder built-in', () => {
  it('exists, is loadable by slash and model, and is indexed with the §04 description', () => {
    const { svc } = makeService()
    expect(svc.get('skill-builder')!.origin).toBe('builtin')
    expect(svc.get('skill-builder')!.lockReason).toBeUndefined()
    expect(svc.buildIndex('c', ctx).split('\n').slice(-1)).toEqual(['- skill-builder: Use when the user asks to create, write or change a skill (a reusable instruction file the app can load).'])
    expect(svc.resolveSlash('/skill-builder make a report skill', 'c', ctx).blocks.map((b) => [b.slug, b.phase])).toEqual([['skill-builder', 'done']])
    expect(svc.loadForModel('skill-builder', 'c', ctx).content).toContain('Call save_skill_draft with them. This only saves a DRAFT')
  })
})

describe('drafts', () => {
  it('save/list/get; body capped; drafts are not skills', () => {
    const { drafts, svc } = setup()
    const d = drafts.save({ name: 'weekly-report', description: 'Use when notes.', body: 'Steps.', author: 'model' })
    expect(drafts.list().map((x) => [x.name, x.author])).toEqual([['weekly-report', 'model']])
    expect(drafts.get(d.id)!.body).toBe('Steps.')
    expect(svc.get('weekly-report')).toBeNull()
    expect(svc.resolveSlash('/weekly-report go', 'c', ctx).blocks).toEqual([])
    expect(() => drafts.save({ name: 'x', description: 'Use when x.', body: 'a'.repeat(MAX_DRAFT_BODY + 1), author: 'model' })).toThrow('The body is over 64 KB')
    expect(() => drafts.get('../../etc/passwd')).toThrow('Invalid draft id')
  })

  it('check: errors, linter, exact tokens and the injected text', () => {
    const { drafts } = setup()
    expect(drafts.check({ name: 'Bad Name', description: '', body: 'x' }).errors).toEqual(['Name: lowercase letters, digits and hyphens, at most 64 characters.', 'Add a description: it decides when the skill loads.'])
    expect(drafts.check({ name: 'charts-echarts', description: 'Use when x.', body: 'x' }).errors).toEqual(['A skill named "charts-echarts" already exists.'])
    const c = drafts.check({ name: 'ok-name', description: 'Use when the user wants it.', body: 'Do it.' })
    expect(c.errors).toEqual([])
    expect(c.lint.map((l) => l.ok)).toEqual([true, true, true])
    expect(c.injected).toBe('[Skill: ok-name]\nDo it.\n[End of skill: ok-name]')
    expect(c.bodyTokens).toBe(tok(c.injected))
    expect(c.indexTokens).toBe(tok('- ok-name: Use when the user wants it.'))
  })

  it('publish: a new created skill, disabled until the user enables it; the draft is gone', () => {
    const { drafts, svc } = setup()
    const d = drafts.save({ name: 'weekly-report', description: 'Use when notes.', body: 'Steps.', author: 'model' })
    const r = drafts.publish(d.id)
    const s = svc.get(r.skillId)!
    expect([s.slug, s.origin, s.enabled, r.existed]).toEqual(['weekly-report', 'created', false, false])
    expect(drafts.get(d.id)).toBeNull()
    expect(() => drafts.publish(d.id)).toThrow('This draft no longer exists')
  })

  it('publish refuses an invalid draft', () => {
    const { drafts } = setup()
    const d = drafts.save({ name: 'Bad', description: 'x', body: 'y', author: 'user' })
    expect(() => drafts.publish(d.id)).toThrow(/Name:/)
  })

  it('edit publishes in place (same id, enabled kept); the hash moves so an override no longer applies', () => {
    const { drafts, svc, add } = setup()
    const s = add('notes', 'v1')
    svc.setTier(s.id, s.contentHash, 'moderate', 'rules')
    svc.override('notes')
    const d = drafts.fromSkill('notes', 'edit')
    expect([d.name, d.fromSlug, d.body]).toEqual(['notes', 'notes', 'v1\n'])
    drafts.save({ id: d.id, name: 'notes', description: d.description, body: 'v2', fromSlug: 'notes', author: 'user' })
    const r = drafts.publish(d.id)
    expect([r.skillId, r.existed]).toEqual([s.id, true])
    expect(svc.fileText('notes', 'SKILL.md')).toContain('v2')
    expect(svc.get('notes')!.contentHash).not.toBe(s.contentHash)
  })

  it('built-ins are duplicate-to-edit only', () => {
    const { drafts } = setup()
    expect(() => drafts.fromSkill('charts-echarts', 'edit')).toThrow('Built-in skills are duplicate-to-edit only')
    const d = drafts.fromSkill('charts-echarts', 'duplicate')
    expect([d.name, d.fromSlug]).toEqual(['charts-echarts-copy', undefined])
    expect(drafts.fromSkill('charts-echarts', 'duplicate').name).toBe('charts-echarts-copy') // drafts are not skills, so the name is still free
  })

  it('export: a zip in the <name>/… folder layout that imports back', () => {
    const { drafts, add, svc } = setup()
    const s = add('exp', 'Body.', { files: { 'scripts/run.sh': 'echo hi' } })
    writeFileSync(join(svc.folderOf(s.id), 'scripts', 'run.sh'), 'echo hi')
    const z = drafts.exportZip('exp')
    expect(z.name).toBe('exp.zip')
    expect(readZip(z.zip).map((e) => [e.path, (e.mode & 0o777).toString(8)])).toEqual([['exp/SKILL.md', '644'], ['exp/scripts/run.sh', '755']])
    const b = readZip(drafts.exportZip('charts-echarts').zip)
    expect(b.map((e) => e.path)).toEqual(['charts-echarts/SKILL.md'])
    expect(b[0].data.toString()).toContain('name: charts-echarts')
  })
})
