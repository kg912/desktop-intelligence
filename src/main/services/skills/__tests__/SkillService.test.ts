// SKILLS spec §03–§05, §11, §16: the store, eligibility, index, slash, load_skill, overrides and history records.
import { describe, it, expect } from 'vitest'
import { writeFileSync, existsSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { builtinsOff, makeService, tok } from './helpers'
import { SkillService, classifyFile, folderHash, needsOverride, wrapBody, SLASH_BODY_BUDGET } from '../SkillService'
import { defaultSkillsSettings } from '../../../../shared/skills'
import { BASE_SYSTEM_PROMPT, BUILTIN_PROMPT_SKILLS, CORE_SYSTEM_PROMPT, SKILLS_INDEX_HEADER } from '../../SystemPromptService'
import { applySkillsMigration } from '../skillsSchema'
import Database from 'better-sqlite3'

const ctx = { provider: 'lmstudio' }

describe('built-in skills', () => {
  it('are synced on start, enabled, tier builtin; locked as base prompt only under the dev monolith switch', () => {
    const { svc } = makeService()
    // skill-builder is not part of the base prompt (asserted in SkillDrafts.test.ts).
    const list = svc.list().filter((s) => s.slug !== 'skill-builder')
    expect(svc.list().map((s) => s.slug)).toContain('skill-builder')
    expect(list.map((s) => s.slug)).toEqual(['charts-echarts', 'charts-matplotlib', 'diagrams-mermaid', 'graphics-svg', 'stock-tools'])
    expect(list.every((s) => s.origin === 'builtin' && s.enabled && s.tier === 'builtin' && !s.lockReason && !s.pinned)).toBe(true)
    process.env.DI_SKILLS_MONOLITH = '1'
    try { expect(svc.get('charts-echarts')!.lockReason).toBe('Already part of the base prompt') } finally { delete process.env.DI_SKILLS_MONOLITH }
  })

  it('no enabled skill: the index is empty (no SKILLS block, no load_skill)', () => {
    const { svc } = makeService()
    builtinsOff(svc) // built-ins are indexed by default since SKILLS_SPEC_V2
    expect(svc.buildIndex(ctx)).toBe('')
  })

  it('built-ins are indexed by default (built-in before alphabetical); stock-tools only with its tools', () => {
    const { svc } = makeService()
    expect(svc.indexEntries(ctx).map((e) => e.slug)).toEqual(['charts-echarts', 'charts-matplotlib', 'diagrams-mermaid', 'graphics-svg', 'skill-builder', 'stock-tools'])
    expect(svc.indexEntries({ provider: 'lmstudio', toolNames: new Set(['get_ticker_price']) }).map((e) => e.slug)).not.toContain('stock-tools')
    const idx = svc.buildIndex(ctx)
    expect(idx.split('\n').slice(SKILLS_INDEX_HEADER.split('\n').length).filter((l) => !l.startsWith('- skill-builder:'))).toEqual(BUILTIN_PROMPT_SKILLS.map((b) => `- ${b.slug}: ${b.description}`).sort())
  })

  it('a built-in body is the verbatim slice, wrapped and token-counted', () => {
    const { svc } = makeService()
    const b = svc.body('charts-echarts')
    const raw = BUILTIN_PROMPT_SKILLS.find((s) => s.slug === 'charts-echarts')!.body
    expect(b.text).toBe(`[Skill: charts-echarts]\n${raw.trim()}\n[End of skill: charts-echarts]`)
    expect(b.tokens).toBe(tok(b.text))
  })

  it('cannot be removed', () => {
    expect(() => makeService().svc.remove('charts-echarts')).toThrow('Built-in skills cannot be removed')
  })
})

describe('folder skills', () => {
  it('install records hash, tokens and file kinds; created skills index; master switch off empties everything', () => {
    const { svc, add, settings } = makeService()
    builtinsOff(svc) // built-ins are indexed by default since SKILLS_SPEC_V2
    const s = add('weekly-report', 'Group by project.', { files: { 'scripts/run.sh': 'echo hi', 'resources/tpl.md': '# T', 'img.bin': '\u0000\u0001' } })
    expect(s.tier).toBe('unscanned')
    expect(s.lockReason).toBeUndefined()
    expect(svc.files('weekly-report').map((f) => [f.path, f.kind])).toEqual([['SKILL.md', 'instructions'], ['img.bin', 'binary'], ['resources/tpl.md', 'resource'], ['scripts/run.sh', 'script']])
    expect(svc.buildIndex(ctx)).toBe(`${SKILLS_INDEX_HEADER}\n- weekly-report [files]: Use when weekly-report is needed.`)
    settings.enabled = false
    expect(svc.buildIndex(ctx)).toBe('')
    expect(svc.resolveSlash('/weekly-report go', 'c', ctx)).toEqual({ text: '/weekly-report go', context: '', blocks: [] })
  })

  it('imported skills arrive disabled and are not indexed', () => {
    const { svc, add } = makeService()
    builtinsOff(svc)
    add('pdf-extract', 'x', { origin: 'imported', enabled: false })
    expect(svc.get('pdf-extract')!.lockReason).toBe('Turned off in the Skills browser')
    expect(svc.buildIndex(ctx)).toBe('')
  })

  it('a duplicate name is refused', () => {
    const { add } = makeService()
    add('dup')
    expect(() => add('charts-echarts')).toThrow('A skill named "charts-echarts" already exists')
  })

  it('an edit outside the app: the load is refused, the skill re-recorded unscanned with a new hash', () => {
    const { svc, add, dir } = makeService()
    const s = add('notes')
    writeFileSync(join(dir, s.id, 'SKILL.md'), '---\nname: notes\ndescription: Use when notes.\n---\n\nChanged.\n')
    expect(() => svc.body('notes')).toThrow('Its files changed since it was installed; review it in the Skills browser')
    const after = svc.get('notes')!
    expect(after.contentHash).not.toBe(s.contentHash)
    expect(svc.body('notes').text).toBe('[Skill: notes]\nChanged.\n[End of skill: notes]')
  })

  it('syncFolders returns the ids that changed and leaves unchanged ones', () => {
    const { svc, add, dir } = makeService()
    const a = add('aa'); add('bb')
    writeFileSync(join(dir, a.id, 'extra.md'), 'x')
    expect(svc.syncFolders()).toEqual([a.id])
    expect(svc.syncFolders()).toEqual([])
  })

  it('remove deletes the row and the folder', () => {
    const { svc, add, dir } = makeService()
    const s = add('gone')
    svc.remove('gone')
    expect(svc.get('gone')).toBeNull()
    expect(existsSync(join(dir, s.id))).toBe(false)
  })
})

describe('overrides (§10, §16 defaults)', () => {
  it('needsOverride: moderate, elevated, high, review — not low, unscanned or builtin', () => {
    expect(['low', 'unscanned', 'builtin', 'moderate', 'elevated', 'high', 'review'].map((t) => needsOverride(t as never))).toEqual([false, false, false, true, true, true, true])
  })

  it('a risky tier locks until an override for the current hash; an edit voids it', () => {
    const { svc, add, dir } = makeService()
    const s = add('risky')
    svc.setTier(s.id, s.contentHash, 'elevated', 'rules')
    expect(svc.get('risky')!.lockReason).toBe('Needs override (rated elevated)')
    svc.setEnabled('risky', false)
    expect(() => svc.setEnabled('risky', true)).toThrow('"risky" is rated elevated: enable it with an override')
    expect(svc.override('risky').lockReason).toBeUndefined()
    expect(svc.get('risky')!.trustState).toBe('override')
    writeFileSync(join(dir, s.id, 'SKILL.md'), '---\nname: risky\ndescription: Use when risky.\n---\n\nNew text.\n')
    svc.syncFolders()
    svc.setTier(s.id, svc.get('risky')!.contentHash, 'elevated', 'rules')
    expect(svc.get('risky')!.lockReason).toBe('Needs override (rated elevated)')
  })

  it('setTier ignores a stale hash (a scan finishing after an edit)', () => {
    const { svc, add } = makeService()
    const s = add('stale')
    svc.setTier(s.id, 'old-hash', 'high', 'model')
    expect(svc.get('stale')!.tier).toBe('unscanned')
  })

  it('review tier says to open the findings', () => {
    const { svc, add } = makeService()
    const s = add('rev')
    svc.setTier(s.id, s.contentHash, 'review', 'rules')
    expect(svc.get('rev')!.lockReason).toBe('Needs review: open the findings and decide')
  })
})

describe('slash (§05, §16 per turn)', () => {
  it('a loaded command is stripped; the body is returned as context; duplicates collapse; unknown names stay', () => {
    const { svc, add } = makeService()
    add('weekly-report', 'Group by project.')
    const r = svc.resolveSlash('/weekly-report turn /nope these /weekly-report notes', 'c', ctx)
    expect(r.text).toBe('turn /nope these notes')
    expect(r.context).toBe('[Skill: weekly-report]\nGroup by project.\n[End of skill: weekly-report]')
    expect(r.blocks.map((b) => [b.slug, b.trigger, b.phase])).toEqual([['weekly-report', 'slash', 'done']])
  })

  it('only the command: the model gets a one-line instruction instead of an empty message', () => {
    const { svc, add } = makeService()
    add('weekly-report')
    expect(svc.resolveSlash('/weekly-report', 'c', ctx).text).toBe('Use the weekly-report skill.')
  })

  it('a locked skill keeps its text and yields a blocked row with the reason', () => {
    const { svc, add } = makeService()
    const s = add('deploy-helper')
    svc.setTier(s.id, s.contentHash, 'high', 'model')
    const r = svc.resolveSlash('/deploy-helper push it', 'c', ctx)
    expect(r.text).toBe('/deploy-helper push it')
    expect(r.context).toBe('')
    expect(r.blocks.map((b) => [b.phase, b.reason])).toEqual([['blocked', 'Needs override (rated high)']])
  })

  it('code spans and fences are never commands; built-ins in the base prompt (dev monolith) are plain text', () => {
    const { svc, add } = makeService()
    add('aa')
    process.env.DI_SKILLS_MONOLITH = '1'
    try { expect(svc.resolveSlash('`/aa` and\n```\n/aa\n```\n/charts-echarts', 'c', ctx).blocks).toEqual([]) } finally { delete process.env.DI_SKILLS_MONOLITH }
  })

  it('the per-turn body budget blocks the overflow', () => {
    // The budget was the bodyBudgetTokens setting; SKILLS_SPEC_V2 §06 retired the key, so it is a constant now.
    const { svc, add } = makeService()
    add('big', 'x'.repeat(SLASH_BODY_BUDGET * 4)); add('small', 'y')
    const r = svc.resolveSlash('/small /big go', 'c', ctx)
    expect(r.blocks.map((b) => [b.slug, b.phase, b.reason])).toEqual([['small', 'done', undefined], ['big', 'blocked', "Over this turn's skill budget (4,000 tokens)"]])
  })

  it('every activation is recorded in chat_skills with status, hash and files', () => {
    const { svc, add, db } = makeService()
    const s = add('aa')
    svc.resolveSlash('/aa x', 'c1', ctx)
    expect(db.prepare('SELECT chat_id, skill_id, slug, activation, content_hash, status, files_json FROM chat_skills').all()).toEqual([
      { chat_id: 'c1', skill_id: s.id, slug: 'aa', activation: 'slash', content_hash: s.contentHash, status: 'loaded', files_json: JSON.stringify([{ path: 'SKILL.md', tokens: s.bodyTokens }]) },
    ])
  })
})

describe('load_skill (§05 model-invoked)', () => {
  it('loads a listed skill as the tool result', () => {
    const { svc, add } = makeService()
    add('aa', 'Body A')
    const r = svc.loadForModel('aa', 'c', ctx)
    expect(r.content).toBe(wrapBody('aa', 'Body A'))
    expect([r.block!.phase, r.block!.trigger]).toEqual(['done', 'model'])
  })

  it('an unknown name returns the corrective error listing valid names', () => {
    const { svc, add } = makeService()
    builtinsOff(svc)
    add('aa'); add('bb')
    const r = svc.loadForModel('chrts', 'c', ctx)
    expect(r.content).toBe('No skill named "chrts". Valid skill names: aa, bb. Call load_skill with one of these, or answer without a skill.')
    expect([r.block!.phase, r.block!.validNames]).toEqual(['error', ['aa', 'bb']])
  })

  it('a disabled or locked skill is refused with the reason (never injected)', () => {
    const { svc, add } = makeService()
    add('off', 'x', { enabled: false })
    expect(svc.loadForModel('off', 'c', ctx).content).toBe('The skill "off" cannot be loaded: Turned off in the Skills browser. Answer without it.')
  })

  it('a built-in still inside the base prompt (dev monolith) is unknown to load_skill', () => {
    const { svc } = makeService()
    process.env.DI_SKILLS_MONOLITH = '1'
    try { expect(svc.loadForModel('charts-echarts', 'c', ctx).block!.phase).toBe('error') } finally { delete process.env.DI_SKILLS_MONOLITH }
  })

  it('EOS tokens in a body never reach the model', () => {
    const { svc, add } = makeService()
    add('eos', 'a<|endoftext|>b<|im_end|>c')
    expect(svc.loadForModel('eos', 'c', ctx).content).toBe('[Skill: eos]\nabc\n[End of skill: eos]')
  })
})

describe('history (§05 reopened chats)', () => {
  it('versionState: current, earlier after an edit, removed after delete', () => {
    const { svc, add, dir } = makeService()
    const s = add('hist')
    expect(svc.versionState('hist', s.contentHash)).toBe('current')
    writeFileSync(join(dir, s.id, 'more.md'), 'x')
    svc.syncFolders()
    expect(svc.versionState('hist', s.contentHash)).toBe('earlier')
    svc.remove('hist')
    expect(svc.versionState('hist', s.contentHash)).toBe('removed')
  })

  it('recently used skills rank first in the index', () => {
    const { svc, add } = makeService()
    builtinsOff(svc)
    add('aa'); add('zz')
    svc.loadForModel('zz', 'c', ctx)
    expect(svc.indexEntries(ctx).map((e) => e.slug)).toEqual(['zz', 'aa'])
  })

  it('the index respects entry and token caps', () => {
    const { svc, add } = makeService({ indexMaxEntries: 2 })
    builtinsOff(svc)
    add('a1'); add('a2'); add('a3')
    expect(svc.indexEntries(ctx).map((e) => e.slug)).toEqual(['a1', 'a2'])
  })
})

describe('helpers', () => {
  it('classifyFile and folderHash', () => {
    expect(classifyFile('SKILL.md', Buffer.from('x'))).toBe('instructions')
    expect(classifyFile('a.py', Buffer.from('x'))).toBe('script')
    expect(classifyFile('tool', Buffer.from('x'), 0o755)).toBe('script')
    expect(classifyFile('a.md', Buffer.from([0, 1]))).toBe('binary')
    expect(classifyFile('a.md', Buffer.from('x'))).toBe('resource')
    const h = folderHash([{ path: 'a', buf: Buffer.from('1') }, { path: 'b', buf: Buffer.from('2') }])
    expect(folderHash([{ path: 'b', buf: Buffer.from('2') }, { path: 'a', buf: Buffer.from('1') }])).toBe(h)
    expect(folderHash([{ path: 'a', buf: Buffer.from('1') }, { path: 'b', buf: Buffer.from('3') }])).not.toBe(h)
  })
})

// ── SKILLS_SPEC_V2 Phase 2: split by default, pinned skills, index overflow, per-turn rules ──────────────────────
describe('v2 prompt: CORE plus built-in bodies', () => {
  it('every non-empty line of BASE is in CORE or in a built-in body as the model receives it (load_skill)', () => {
    const { svc } = makeService()
    const loaded = BUILTIN_PROMPT_SKILLS.map((b) => svc.loadForModel(b.slug, 'c', ctx).content)
    for (const line of BASE_SYSTEM_PROMPT.split('\n').map((l) => l.trim()).filter(Boolean)) {
      expect(CORE_SYSTEM_PROMPT.includes(line) || loaded.some((t) => t.includes(line)), line).toBe(true)
    }
  })
})

describe('pinned skills (§04)', () => {
  it('a pinned skill stays in the index and its body follows the index; unpinning removes it', () => {
    const { svc, add } = makeService()
    builtinsOff(svc)
    add('aa', 'Body A'); add('bb', 'Body B')
    expect(svc.setPinned('bb', true).pinned).toBe(true)
    // Pinned skills sort with the built-ins, ahead of the rest (the overflow rule keeps them first).
    expect(svc.buildIndex(ctx)).toBe(`${SKILLS_INDEX_HEADER}\n- bb: Use when bb is needed.\n- aa: Use when aa is needed.\n\n${wrapBody('bb', 'Body B')}`)
    expect(svc.setPinned('bb', false).pinned).toBeUndefined()
    expect(svc.buildIndex(ctx)).not.toContain('Body B')
  })

  it('built-ins are not pinned by default; a pinned built-in inlines its verbatim body', () => {
    const { svc } = makeService()
    expect(svc.list().some((s) => s.pinned)).toBe(false)
    svc.setPinned('graphics-svg', true)
    expect(svc.buildIndex(ctx).endsWith(svc.body('graphics-svg').text)).toBe(true)
  })

  it('a pinned skill that is locked (disabled) is neither indexed nor inlined', () => {
    const { svc, add } = makeService()
    builtinsOff(svc)
    add('aa', 'Body A')
    svc.setPinned('aa', true)
    expect(svc.buildIndex(ctx)).toContain('Body A')
    svc.setEnabled('aa', false)
    expect(svc.buildIndex(ctx)).toBe('')
  })

  it('load_skill on a pinned skill returns a short note, not a second copy, and no row', () => {
    const { svc, add } = makeService()
    add('aa', 'Body A')
    svc.setPinned('aa', true)
    expect(svc.loadForModel('aa', 'c', ctx)).toEqual({ content: 'The skill "aa" is already in the system prompt (always included). Follow it there.' })
  })

  it('the pinned column is added to an existing skills table (additive migration, idempotent)', () => {
    const db = new Database(':memory:')
    db.exec("CREATE TABLE skills (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, description TEXT NOT NULL, origin TEXT NOT NULL, source_url TEXT, source_ref TEXT, enabled INTEGER NOT NULL DEFAULT 0, trust_state TEXT NOT NULL DEFAULT 'ready', tier TEXT NOT NULL DEFAULT 'unscanned', scan_label TEXT, content_hash TEXT NOT NULL, index_tokens INTEGER NOT NULL DEFAULT 0, body_tokens INTEGER NOT NULL DEFAULT 0, triggers_json TEXT, no_auto INTEGER NOT NULL DEFAULT 0, installed_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE skill_embeddings (skill_id TEXT PRIMARY KEY, text_hash TEXT NOT NULL, vector BLOB NOT NULL)")
    applySkillsMigration(db)
    applySkillsMigration(db)
    expect((db.prepare('PRAGMA table_info(skills)').all() as Array<{ name: string }>).map((c) => c.name)).toContain('pinned')
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'skill_embeddings'").get()).toBeUndefined()
  })

  it('a database that still has the old per-chat disable table opens, and the table is dropped', () => {
    const db = new Database(':memory:')
    db.exec("CREATE TABLE chat_skill_disabled (chat_id TEXT NOT NULL, skill_id TEXT NOT NULL, PRIMARY KEY (chat_id, skill_id)); INSERT INTO chat_skill_disabled VALUES ('c1', 'builtin:graphics-svg')")
    applySkillsMigration(db)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'chat_skill_disabled'").get()).toBeUndefined()
    const svc = new SkillService({ db, dir: mkdtempSync(join(tmpdir(), 'di-skills-')), settings: defaultSkillsSettings, countTokens: (t) => t.length, onChanged: () => {} })
    expect(svc.buildIndex(ctx)).toContain('- graphics-svg:')
  })
})

describe('index overflow (§04)', () => {
  it('built-ins and pinned skills are kept first, then the most recently used; the block ends with the omitted count', () => {
    const { svc, add, settings } = makeService()
    add('aa'); add('bb'); add('cc'); add('zz')
    svc.setPinned('zz', true)
    svc.loadForModel('bb', 'c', ctx)
    settings.indexMaxEntries = 8 // 6 built-ins + zz (pinned) + bb (recent); aa and cc are omitted
    expect(svc.indexEntries(ctx).map((e) => e.slug)).toEqual(['charts-echarts', 'charts-matplotlib', 'diagrams-mermaid', 'graphics-svg', 'skill-builder', 'stock-tools', 'zz', 'bb'])
    const lines = svc.buildIndex(ctx).split('\n')
    expect(lines).toContain('(2 more skills not listed; the user can load one with /name.)')
    expect(lines.indexOf('(2 more skills not listed; the user can load one with /name.)')).toBe(lines.indexOf('- bb: Use when bb is needed.') + 1)
  })
})

describe('per-turn rules (§04)', () => {
  it('load_skill for a skill already loaded this turn (by /name) returns a short note and no row', () => {
    const { svc, add } = makeService()
    add('aa', 'Body A')
    expect(svc.loadForModel('aa', 'c', ctx, new Set(['aa']))).toEqual({ content: 'The skill "aa" is already loaded this turn. Follow it as given above.' })
    expect(svc.loadForModel('aa', 'c', ctx, new Set(['bb'])).content).toBe(wrapBody('aa', 'Body A'))
  })
})
