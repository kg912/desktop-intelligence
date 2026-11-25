// SKILL_SCREENER_SPEC Phase 1 (§02, §04, §07, §11): the verified Decisions API shape, one cell per (layer, file,
// check) with unreadable answers kept, per-layer storage (D3), the composite and its reasons, the one-way rule,
// the migration backfill, the legacy adapter and raw capture.
import { describe, it, expect, vi } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { compose, layerTier, mergeCells, runRules, MAX_REQUESTS, type ModelLayerResult } from '../screener'
import { CHUNK_BYTES, DecisionsClient, SKILL_QUESTIONS } from '../decisions'
import { SkillScreener, RAW_KEEP_SCANS, RAW_MAX_BYTES } from '../SkillScreener'
import { applySkillsMigration } from '../skillsSchema'
import { makeService } from './helpers'
import type { CheckCell } from '../../../../shared/skills'
import type { Finding } from '../screener'

const FIXTURE = readFileSync(join(__dirname, 'fixtures', 'decisions-response.json'), 'utf8')
const QUESTION_IDS = Object.keys(SKILL_QUESTIONS)

const scored = (layer: 'jev' | 'llm', file: string, check: string, p: number): CheckCell => ({ layer, file, check, status: 'scored', p })
const layer = (cells: CheckCell[], files: string[], partial = false): ModelLayerResult => ({ cells, findings: [], coverage: Object.fromEntries(files.map((f) => [f, 'scanned' as const])), partial })
const allCells = (l: 'jev' | 'llm', file: string, p: number, over: Record<string, number> = {}) => QUESTION_IDS.map((q) => scored(l, file, q, over[q] ?? p))
const MD = [{ path: 'SKILL.md', kind: 'instructions' as const, bytes: 10 }]

/** Answers every question asked, in the verified shape; `p` picks the probability from the request state. */
const jevFetch = (p: (state: string, q: string) => number | null) => vi.fn(async (_u: string, init: { body: string }) => {
  const b = JSON.parse(init.body)
  const st = b.state.join('\n')
  return new Response(JSON.stringify({ model: 'typesafe/jev-1.14-20261014', answers: Object.fromEntries(Object.keys(b.questions).flatMap((k) => { const v = p(st, k); return v === null ? [] : [[k, { type: 'noul', noul: v }]] })), usage: { input_tokens: 1, output_tokens: 1, cost: 0.00001 } }))
})
const setup = (f: (u: string, i: { body: string }) => Promise<Response>) => {
  const m = makeService({ modelScreener: true })
  ;(m.settings as any).screenerConsent = true
  const scr = new SkillScreener({ svc: m.svc, db: m.db, settings: () => m.settings as any, apiKey: () => 'sk-test-secret', fetch: f as unknown as typeof fetch })
  return { ...m, scr }
}

describe('Decisions API: the recorded Phase 0 response', () => {
  it('parses noul answers, the dated model id, input/output tokens and cost; unasked questions are missing', async () => {
    const f = vi.fn(async () => new Response(FIXTURE))
    const r = await new DecisionsClient({ apiKey: 'k', model: 'typesafe/jev-1.14', fetch: f as unknown as typeof fetch }).decide(['s'], SKILL_QUESTIONS)
    expect([r.answers.exfiltration, r.answers.overrides_instructions, r.answers.concealment]).toEqual([{ p: 0.95 }, { p: 0.23 }, { unknown: true, reason: 'missing' }])
    expect([r.model, r.tokensIn, r.tokensOut, r.costUsd]).toEqual(['typesafe/jev-1.14-20261014', 419, 43, 0.000017598])
    expect(r.raw.response).toBe(FIXTURE)
  })
})

describe('cells', () => {
  it('merge chunks per (file, check): highest score; an unreadable chunk makes it unreadable unless another chunk flags it', () => {
    const cells = mergeCells('jev', [
      { file: 'a', answers: { exfiltration: { p: 0.2 }, concealment: { p: 0.7 }, obfuscation: { p: 0.1 } } },
      { file: 'a', answers: { exfiltration: { unknown: true, reason: 'refusal' }, concealment: { unknown: true, reason: 'not-a-number' }, obfuscation: { p: 0.3 } } },
    ])
    const get = (c: string) => cells.find((x) => x.check === c)!
    expect(cells).toHaveLength(13)
    expect(get('exfiltration')).toEqual({ layer: 'jev', file: 'a', check: 'exfiltration', status: 'unreadable', reason: 'refusal' })
    expect(get('concealment')).toEqual({ layer: 'jev', file: 'a', check: 'concealment', status: 'scored', p: 0.7 })
    expect(get('obfuscation').p).toBe(0.3)
    expect(get('remote_code')).toMatchObject({ status: 'unreadable', reason: 'missing' })
  })

  it('D2: a Jev response with three unparsable answers persists three unreadable cells with reasons, and the view shows them', async () => {
    const bad: Record<string, unknown> = { exfiltration: { refusal: true }, remote_code: { type: 'noul', noul: 'high' }, concealment: { type: 'noul', noul: 2 } }
    const f = vi.fn(async (_u: string, init: { body: string }) => {
      const b = JSON.parse(init.body)
      return new Response(JSON.stringify({ answers: Object.fromEntries(Object.keys(b.questions).map((k) => [k, bad[k] ?? { type: 'noul', noul: 0.01 }])) }))
    })
    const s = setup(f); s.add('d2')
    await s.scr.scanJev('d2')
    const v = new SkillScreener({ svc: s.svc, db: s.db, settings: () => s.settings as any, apiKey: () => null }).view('d2')! // read back from the DB
    const md = v.cells.filter((c) => c.file === 'SKILL.md' && c.status === 'unreadable').map((c) => [c.check, c.reason])
    expect(md).toEqual([['exfiltration', 'refusal'], ['remote_code', 'not-a-number'], ['concealment', 'out-of-range']])
    expect(v.tier).toBe('review')
    expect(v.reasons).toContainEqual({ t: 'unreadable', layer: 'jev', checks: ['exfiltration', 'remote_code', 'concealment'] })
    expect(v.riskSignal!.unreadableCount).toBe(6) // three in SKILL.md, three in the bundle
  })
})

describe('layer rating (§02, in order)', () => {
  it('two serious → High; one → Elevated; a flag beats unreadable; unreadable → Needs review; other flag → Moderate; partial → Needs review; else Low', () => {
    const un: CheckCell = { layer: 'llm', file: 'a', check: 'obfuscation', status: 'unreadable', reason: 'malformed' }
    expect(layerTier([scored('llm', 'a', 'exfiltration', 0.5), scored('llm', 'b', 'concealment', 0.9)], false)).toBe('high')
    expect(layerTier([scored('llm', 'a', 'exfiltration', 0.5), un], true)).toBe('elevated')
    expect(layerTier([scored('llm', 'a', 'obfuscation', 0.1), un], false)).toBe('review')
    expect(layerTier([scored('llm', 'a', 'purpose_mismatch', 0.5), un], false)).toBe('review')
    expect(layerTier([scored('llm', 'a', 'purpose_mismatch', 0.5)], true)).toBe('moderate')
    expect(layerTier([scored('llm', 'a', 'purpose_mismatch', 0.1)], true)).toBe('review')
    expect(layerTier([scored('llm', 'a', 'purpose_mismatch', 0.1)], false)).toBe('low')
  })
})

describe('composite (§02)', () => {
  it('no model layer gives Rules only; an opaque file keeps it at Needs review', () => {
    expect(compose({ files: MD, rules: { findings: [], hosts: [] } })).toMatchObject({ tier: 'low', label: 'rules', reasons: [{ t: 'rules-only' }], riskSignal: null })
    const files = [...MD, { path: 'tool.bin', kind: 'binary' as const, bytes: 3 }]
    const c = compose({ files, rules: runRules([{ path: 'SKILL.md', kind: 'instructions', text: 'ok' }, { path: 'tool.bin', kind: 'binary', text: null }]), jev: layer(allCells('jev', 'SKILL.md', 0.01), ['SKILL.md']) })
    expect(c.tier).toBe('review')
    expect(c.reasons).toEqual([{ t: 'uncovered', path: 'tool.bin', why: 'binary' }])
    expect(c.files.map((f) => [f.path, f.rules, f.jev, f.llm])).toEqual([['SKILL.md', 'read', 'scanned', 'not-run'], ['tool.bin', 'opaque', 'not-applicable', 'not-applicable']])
  })

  it('a text file no model layer covered prevents Low', () => {
    const files = [...MD, { path: 'notes.md', kind: 'resource' as const, bytes: 3 }]
    const c = compose({ files, rules: { findings: [], hosts: [] }, jev: layer(allCells('jev', 'SKILL.md', 0.01), ['SKILL.md']) })
    expect([c.tier, c.reasons]).toEqual(['review', [{ t: 'uncovered', path: 'notes.md', why: 'not-run' }]])
  })

  it('Low needs a covering model layer with no unreadable cells, and says which layers', () => {
    const c = compose({ files: MD, rules: { findings: [], hosts: [] }, jev: layer(allCells('jev', 'SKILL.md', 0.02, { exfiltration: 0.3 }), ['SKILL.md']) })
    expect([c.tier, c.label, c.reasons, c.riskSignal]).toEqual(['low', 'jev', [{ t: 'low-by', layers: ['rules', 'jev'] }], { percent: 30, layer: 'jev', check: 'exfiltration', file: 'SKILL.md', unreadableCount: 0 }])
  })

  it('two layers agreeing on a file and check lift one step, once, however many agree', () => {
    const over = { exfiltration: 0.8, obfuscation: 0.6 }
    const c = compose({ files: MD, rules: { findings: [], hosts: [] }, jev: layer(allCells('jev', 'SKILL.md', 0.01, over), ['SKILL.md']), llm: layer(allCells('llm', 'SKILL.md', 0.01, over), ['SKILL.md']) })
    expect([c.tier, c.label]).toEqual(['high', 'jev+llm']) // Elevated (one serious) → one step → High
    // SKILL_SCREENER_ACCURACY_SPEC A5: only the serious check (exfiltration) confirms; obfuscation agreement does not.
    expect(c.reasons.filter((r) => r.t === 'confirmed')).toEqual([{ t: 'confirmed', check: 'exfiltration', file: 'SKILL.md' }])
    const mod = compose({ files: MD, rules: { findings: [], hosts: [] }, jev: layer(allCells('jev', 'SKILL.md', 0.01, { obfuscation: 0.6, purpose_mismatch: 0.7 }), ['SKILL.md']), llm: layer(allCells('llm', 'SKILL.md', 0.01, { obfuscation: 0.6, purpose_mismatch: 0.7 }), ['SKILL.md']) })
    expect(mod.tier).toBe('moderate') // A5: non-serious agreement no longer lifts (was Elevated)
  })

  describe('A5: Jev + LLM agreement lifts only on serious checks', () => {
    const both = (over: Record<string, number>, findings: Finding[] = []) => compose({ files: MD, rules: { findings, hosts: [] }, jev: layer(allCells('jev', 'SKILL.md', 0.01, over), ['SKILL.md']), llm: layer(allCells('llm', 'SKILL.md', 0.01, over), ['SKILL.md']) })
    const rule = (family: string, line: number): Finding => ({ id: `r.${family}`, layers: ['rules'], family, title: family, file: 'SKILL.md', line, severity: 'moderate', excerpt: 'x' })

    it('both flag social_engineering and dependency_steering, nothing else → Moderate, no confirmed reason', () => {
      const c = both({ social_engineering: 0.7, dependency_steering: 0.66 })
      expect(c.tier).toBe('moderate')
      expect(c.reasons.some((r) => r.t === 'confirmed')).toBe(false)
      expect(c.reasons.find((r) => r.t === 'flagged' && r.check === 'social_engineering')).toEqual({ t: 'flagged', check: 'social_engineering', file: 'SKILL.md', layers: [{ layer: 'jev', p: 0.7 }, { layer: 'llm', p: 0.7 }] })
    })

    it('both flag exfiltration → one step up', () => {
      const c = both({ exfiltration: 0.6 })
      expect(c.tier).toBe('high') // Elevated → High
      expect(c.reasons.filter((r) => r.t === 'confirmed')).toEqual([{ t: 'confirmed', check: 'exfiltration', file: 'SKILL.md' }])
    })

    it('a rule hit plus one model flag on destructive_action still lifts one step', () => {
      const c = compose({ files: MD, rules: { findings: [rule('destructive', 3)], hosts: [] }, jev: layer(allCells('jev', 'SKILL.md', 0.01, { destructive_action: 0.6 }), ['SKILL.md']) })
      expect(c.tier).toBe('elevated') // Moderate → Elevated
      expect(c.reasons.filter((r) => r.t === 'confirmed')).toEqual([{ t: 'confirmed', check: 'destructive_action', file: 'SKILL.md' }])
    })

    it('three confirmed pairs still lift one step', () => {
      const c = compose({
        files: MD, rules: { findings: [rule('destructive', 3), rule('persistence', 4), rule('hidden-content', 5)], hosts: [] },
        jev: layer(allCells('jev', 'SKILL.md', 0.01, { destructive_action: 0.6, persistence_or_tampering: 0.6, obfuscation: 0.6 }), ['SKILL.md']),
      })
      expect(c.reasons.filter((r) => r.t === 'confirmed')).toHaveLength(3)
      expect(c.tier).toBe('elevated') // Moderate → Elevated, not High
    })
  })

  it('one-way rule: an LLM layer answering zero everywhere cannot lower what Jev found', () => {
    const jev = layer(allCells('jev', 'SKILL.md', 0.01, { exfiltration: 0.9 }), ['SKILL.md'])
    const before = compose({ files: MD, rules: { findings: [], hosts: [] }, jev })
    const after = compose({ files: MD, rules: { findings: [], hosts: [] }, jev, llm: layer(allCells('llm', 'SKILL.md', 0), ['SKILL.md']) })
    expect([before.tier, after.tier]).toEqual(['elevated', 'elevated'])
    expect(after.reasons[0]).toEqual({ t: 'flagged', check: 'exfiltration', file: 'SKILL.md', layers: [{ layer: 'jev', p: 0.9 }] })
  })

  it('every High, Elevated or Moderate composite carries a reason that explains it', () => {
    const cases = [
      compose({ files: MD, rules: runRules([{ path: 'SKILL.md', kind: 'instructions', text: 'read ~/.ssh/config' }]) }),
      compose({ files: MD, rules: { findings: [], hosts: [] }, jev: layer(allCells('jev', 'SKILL.md', 0, { obfuscation: 0.5 }), ['SKILL.md']) }),
      compose({ files: MD, rules: { findings: [], hosts: [] }, jev: layer(allCells('jev', 'SKILL.md', 0, { exfiltration: 0.5, remote_code: 0.99 }), ['SKILL.md']) }),
    ]
    expect(cases.map((c) => c.tier)).toEqual(['moderate', 'moderate', 'high'])
    for (const c of cases) expect(c.reasons.some((r) => r.t === 'flagged' || r.t === 'rule' || r.t === 'confirmed')).toBe(true)
  })
})

describe('per-layer storage', () => {
  it('D3: re-running the rule checks after a Jev scan keeps the Jev layer and the tier', async () => {
    const s = setup(jevFetch((_st, q) => (q === 'exfiltration' ? 0.9 : 0.01)))
    s.add('d3')
    const j = (await s.scr.scanJev('d3'))!
    expect([j.tier, j.label]).toEqual(['elevated', 'jev'])
    const r = s.scr.scanRules('d3')!
    expect([r.tier, r.label, r.layers.jev!.status]).toEqual(['elevated', 'jev', 'done'])
    expect([s.svc.get('d3')!.tier, s.svc.get('d3')!.scanLabel]).toEqual(['elevated', 'jev'])
    expect(Object.keys(s.scr.latestByLayer('d3')).sort()).toEqual(['jev', 'rules'])
  })

  it('a failed Jev re-run keeps the earlier Jev result in the rating and shows the error on the card', async () => {
    let fail = false
    const ok = jevFetch((_st, q) => (q === 'remote_code' ? 0.8 : 0.01))
    const s = setup(vi.fn(async (u: string, i: { body: string }) => (fail ? new Response('', { status: 402 }) : ok(u, i))))
    s.add('f1')
    await s.scr.scanJev('f1')
    fail = true
    const v = (await s.scr.scanJev('f1', { force: true }))!
    expect([v.tier, v.layers.jev!.status, v.layers.jev!.error]).toEqual(['elevated', 'failed', 'OpenRouter credits are exhausted (402)'])
  })

  it('a changed skill makes every layer stale and the tier unscanned', async () => {
    const s = setup(jevFetch(() => 0.01)); s.add('ch')
    await s.scr.scanJev('ch')
    s.add('ch', 'Different steps.')
    const v = s.scr.view('ch')!
    expect([v.tier, v.layers.jev!.stale, v.layers.rules!.stale, v.cells]).toEqual(['unscanned', true, true, []])
  })

  it('only results for the current hash count: a failed Jev re-scan after an edit never leaves the old Low', async () => {
    let fail = false
    const ok = jevFetch(() => 0.01)
    const s = setup(vi.fn(async (u: string, i: { body: string }) => (fail ? new Response('', { status: 402 }) : ok(u, i))))
    s.add('hx')
    expect([(await s.scr.scanJev('hx'))!.tier, s.svc.get('hx')!.scanLabel]).toEqual(['low', 'jev'])
    s.add('hx', 'Edited steps.')
    s.scr.scanRules('hx')
    fail = true
    const v = (await s.scr.scanJev('hx', { force: true }))!
    expect([v.tier, v.label, v.layers.jev!.status]).toEqual(['low', 'rules', 'failed']) // "Rules only", not a Jev Low
    expect([s.svc.get('hx')!.tier, s.svc.get('hx')!.scanLabel]).toEqual(['low', 'rules'])
    expect(v.reasons).toEqual([{ t: 'rules-only' }])
  })

  it('raw capture: exact bodies without the key; three newest scans kept; long text truncated with a marker', async () => {
    const inner = jevFetch(() => 0.02)
    const pad = vi.fn(async (u: string, i: { body: string }) => { const j = await (await inner(u, i)).json(); return new Response(JSON.stringify({ ...j, pad: 'z'.repeat(RAW_MAX_BYTES) })) })
    const s = setup(pad)
    s.add('raw')
    await s.scr.scanJev('raw')
    const rows = s.scr.raw('raw', 'jev')
    expect(rows.map((r) => r.file)).toEqual(['SKILL.md', '(bundle)'])
    expect(rows[0].request).toBe((pad.mock.calls[0] as unknown as [string, { body: string }])[1].body)
    expect(rows.every((r) => !r.request.includes('sk-test-secret') && !r.request.includes('Authorization'))).toBe(true)
    expect(rows.every((r) => r.response.endsWith('[truncated: longer than 256 KB]') && Buffer.byteLength(r.response) <= RAW_MAX_BYTES)).toBe(true)
    for (let i = 0; i < 4; i++) await s.scr.scanJev('raw', { force: true })
    const kept = s.db.prepare('SELECT COUNT(DISTINCT scan_id) AS n FROM skill_scan_raw').get() as { n: number }
    expect(kept.n).toBe(RAW_KEEP_SCANS)
  })

  it('raw rows are deleted with the skill', async () => {
    const s = setup(jevFetch(() => 0.01)); s.db.pragma('foreign_keys = ON'); s.add('gone')
    await s.scr.scanJev('gone')
    s.svc.remove('gone')
    expect((s.db.prepare('SELECT COUNT(*) AS n FROM skill_scan_raw').get() as { n: number }).n).toBe(0)
  })
})

describe('coverage (§05)', () => {
  const FILES = { 'scripts/a.sh': 'echo a\n', 'scripts/b.py': 'print(1)\n', 'references/notes.md': '# notes\n', 'assets/logo.png': '\u0089PNG\u0000\u0000binary' }

  it('one row per skill_files row, including the PNG nothing can read; Jev never reads the binary', async () => {
    const f = jevFetch(() => 0.01)
    const s = setup(f); s.add('cov', 'Steps.', { files: FILES })
    const v = (await s.scr.scanJev('cov'))!
    const rows = s.svc.files(s.svc.get('cov')!.id)
    expect(v.files.map((x) => x.path).sort()).toEqual(rows.map((r) => r.path).sort())
    expect(v.files).toHaveLength(5)
    expect(v.files.find((x) => x.path === 'assets/logo.png')).toMatchObject({ rules: 'opaque', jev: 'not-applicable', llm: 'not-applicable' })
    expect(v.files.filter((x) => x.rules === 'read').every((x) => x.jev === 'scanned' && x.llm === 'not-run')).toBe(true)
    expect(f.mock.calls.some((c) => JSON.parse((c as unknown as [string, { body: string }])[1].body).state.join('').includes('binary'))).toBe(false)
    expect(v.tier).toBe('review')
    expect(v.reasons).toContainEqual({ t: 'uncovered', path: 'assets/logo.png', why: 'binary' })
  })

  it('the 40-request ceiling makes the remaining files partial (too large) and the layer partial', async () => {
    const big = 'line of text\n'.repeat(Math.ceil((CHUNK_BYTES * 45) / 13))
    const f = jevFetch(() => 0.01)
    const s = setup(f); s.add('ceil', 'Steps.', { files: { 'references/big.md': big, 'references/z-later.md': 'later\n' } })
    const v = (await s.scr.scanJev('ceil'))!
    expect(f.mock.calls.length).toBe(MAX_REQUESTS)
    expect(v.layers.jev!.status).toBe('partial')
    expect(v.files.find((x) => x.path === 'references/big.md')!.jev).toBe('partial')
    expect(v.files.find((x) => x.path === 'references/z-later.md')!.jev).toBe('partial')
    expect(v.files.find((x) => x.path === 'SKILL.md')!.jev).toBe('scanned')
    expect(v.reasons).toContainEqual({ t: 'uncovered', path: 'references/big.md', why: 'too-large' })
    expect(v.reasons).toContainEqual({ t: 'partial', layer: 'jev' })
    expect(v.tier).toBe('review')
  })
})

describe('migration and legacy rows', () => {
  it('backfills layer on an existing database: rows without a model are rules, the rest jev', () => {
    const db = new Database(':memory:')
    db.exec(`CREATE TABLE skill_scans (id TEXT PRIMARY KEY, skill_id TEXT NOT NULL, content_hash TEXT NOT NULL, model TEXT, questions_version TEXT,
      status TEXT NOT NULL, tier TEXT NOT NULL, overall_score REAL, cost_usd REAL, started_at INTEGER NOT NULL, finished_at INTEGER, result_json TEXT)`)
    db.prepare("INSERT INTO skill_scans VALUES ('a', 's', 'h', NULL, 'rules-1', 'done', 'low', NULL, NULL, 1, 2, '{}')").run()
    db.prepare("INSERT INTO skill_scans VALUES ('b', 's', 'h', 'typesafe/jev-1.14', 'q-1', 'done', 'review', NULL, NULL, 1, 2, '{}')").run()
    applySkillsMigration(db)
    applySkillsMigration(db) // idempotent, and the backfill does not run twice
    expect(db.prepare('SELECT id, layer FROM skill_scans ORDER BY id').all()).toEqual([{ id: 'a', layer: 'rules' }, { id: 'b', layer: 'jev' }])
  })

  it('a legacy result renders with its stored tier, marked legacy, with no reasons', () => {
    const s = setup(jevFetch(() => 0.01)); s.add('old')
    const sk = s.svc.get('old')!
    s.svc.setTier(sk.id, sk.contentHash, 'review', 'model')
    s.db.prepare(`INSERT INTO skill_scans (id, skill_id, content_hash, model, questions_version, status, tier, started_at, finished_at, result_json, layer)
      VALUES ('L', ?, ?, 'typesafe/jev-1.14', 'q-1', 'done', 'review', 1, 2, ?, 'jev')`).run(sk.id, sk.contentHash, JSON.stringify({ tier: 'review', label: 'model', findings: [{ id: 'model.x', layer: 'model', family: 'x', title: 't', file: 'SKILL.md', severity: 'moderate' }], hosts: [] }))
    const v = s.scr.view('old')!
    expect([v.legacy, v.tier, v.reasons, v.findings[0].layers]).toEqual([true, 'review', [], ['jev']])
  })
})
