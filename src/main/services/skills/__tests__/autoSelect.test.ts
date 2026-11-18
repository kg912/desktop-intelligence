// SKILLS spec §05 auto-select (Phase 5): embeddings recomputed only when a skill's description or triggers change;
// top k ≤ 2 at or above the threshold; never-auto-load, locked and already-loaded skills skipped; shared budget;
// recorded with its score. A bag-of-words embedder stands in for MiniLM so scores are exact.
import { describe, it, expect, vi } from 'vitest'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { makeService } from './helpers'

const VOCAB = ['chart', 'plot', 'report', 'weekly', 'notes', 'deploy', 'staging', 'recipe', 'mermaid', 'diagram', 'use', 'when', 'needed']
const embed = vi.fn(async (t: string) => {
  const w = t.toLowerCase().split(/[^a-z]+/)
  const v = VOCAB.map((x) => w.filter((y) => y === x).length)
  const n = Math.hypot(...v) || 1
  return v.map((x) => x / n)
})
const ctx = { provider: 'lmstudio' }

describe('embeddings', () => {
  it('computed once per skill; recomputed only when description or triggers change', async () => {
    const { svc, add, dir } = makeService()
    const s = add('weekly-report')
    add('deploy-helper')
    embed.mockClear()
    expect(await svc.refreshEmbeddings(embed)).toBe(3) // the two skills + the skill-builder built-in (Phase 6)
    expect(await svc.refreshEmbeddings(embed)).toBe(0)
    writeFileSync(join(dir, s.id, 'SKILL.md'), '---\nname: weekly-report\ndescription: Use when weekly-report is needed.\nmetadata:\n  desktop-intelligence:\n    triggers: ["friday notes"]\n---\n\nSteps.\n')
    svc.syncFolders()
    expect(await svc.refreshEmbeddings(embed)).toBe(1)
    expect(embed.mock.calls.at(-1)![0]).toBe('weekly-report: Use when weekly-report is needed.\nfriday notes')
  })

  it('a body-only edit does not re-embed', async () => {
    const { svc, add, dir } = makeService()
    const s = add('notes-skill', 'v1')
    await svc.refreshEmbeddings(embed)
    writeFileSync(join(dir, s.id, 'SKILL.md'), '---\nname: notes-skill\ndescription: Use when notes-skill is needed.\n---\n\nv2\n')
    svc.syncFolders()
    expect(await svc.refreshEmbeddings(embed)).toBe(0)
  })
})

describe('autoSelect', () => {
  const setup = async (over = {}) => {
    const m = makeService({ autoThreshold: 0.5, ...over })
    m.add('chart-plot', 'Chart rules.', { fm: 'metadata:\n  desktop-intelligence:\n    triggers: ["chart plot chart"]\n' })
    m.add('weekly-report', 'Report rules.', { fm: 'metadata:\n  desktop-intelligence:\n    triggers: ["weekly report notes"]\n' })
    m.add('deploy-staging', 'Deploy rules.', { fm: 'metadata:\n  desktop-intelligence:\n    triggers: ["deploy staging"]\n' })
    await m.svc.refreshEmbeddings(embed)
    return m
  }
  const q = (t: string) => embed(t)

  it('picks the best matches at or above the threshold, at most two, with scores; bodies become context', async () => {
    const { svc } = await setup()
    const r = svc.autoSelect(await q('please chart and plot this chart'), 'c', ctx, { exclude: new Set(), budget: 4000 })
    expect(r.blocks.map((b) => [b.slug, b.trigger, b.phase])).toEqual([['chart-plot', 'auto', 'done']])
    expect(r.blocks[0].score).toBeGreaterThanOrEqual(0.5)
    expect(r.context).toBe('[Skill: chart-plot]\nChart rules.\n[End of skill: chart-plot]')
    const two = svc.autoSelect(await q('weekly report notes then chart plot deploy staging'), 'c', ctx, { exclude: new Set(), budget: 4000 })
    expect(two.blocks.length).toBeLessThanOrEqual(2)
  })

  it('nothing below the threshold (false positives stay out)', async () => {
    const { svc } = await setup()
    expect(svc.autoSelect(await q('what is a good recipe'), 'c', ctx, { exclude: new Set(), budget: 4000 }).blocks).toEqual([])
  })

  it('skips never-auto-load, already-loaded, locked and disabled-for-chat skills; respects the budget', async () => {
    const { svc } = await setup()
    const v = await q('chart plot chart')
    svc.setNoAuto('chart-plot', true)
    expect(svc.autoSelect(v, 'c', ctx, { exclude: new Set(), budget: 4000 }).blocks).toEqual([])
    svc.setNoAuto('chart-plot', false)
    expect(svc.autoSelect(v, 'c', ctx, { exclude: new Set(['chart-plot']), budget: 4000 }).blocks).toEqual([])
    svc.setChatDisabled('c', 'chart-plot', true)
    expect(svc.autoSelect(v, 'c', ctx, { exclude: new Set(), budget: 4000 }).blocks).toEqual([])
    expect(svc.autoSelect(v, 'other', ctx, { exclude: new Set(), budget: 1 }).blocks).toEqual([])
    const s = svc.get('chart-plot')!
    svc.setTier(s.id, s.contentHash, 'high', 'rules')
    expect(svc.autoSelect(v, 'other', ctx, { exclude: new Set(), budget: 4000 }).blocks).toEqual([])
  })

  it('off when the master switch or auto-select is off', async () => {
    const m = await setup()
    const v = await q('chart plot chart')
    m.settings.autoSelect = false
    expect(m.svc.autoSelect(v, 'c', ctx, { exclude: new Set(), budget: 4000 }).blocks).toEqual([])
    m.settings.autoSelect = true; m.settings.enabled = false
    expect(m.svc.autoSelect(v, 'c', ctx, { exclude: new Set(), budget: 4000 }).blocks).toEqual([])
  })

  it('a stale vector (text changed, not refreshed) is skipped; the activation is recorded with its score', async () => {
    const { svc, db } = await setup()
    svc.autoSelect(await q('chart plot chart'), 'c9', ctx, { exclude: new Set(), budget: 4000 })
    const row = db.prepare("SELECT activation, trigger_score, status FROM chat_skills WHERE chat_id = 'c9'").get() as { activation: string; trigger_score: number; status: string }
    expect([row.activation, row.status, row.trigger_score >= 0.5]).toEqual(['auto', 'loaded', true])
    const s = svc.get('chart-plot')!
    writeFileSync(join(svc.folderOf(s.id), 'SKILL.md'), '---\nname: chart-plot\ndescription: Use when a recipe is needed.\n---\n\nChart rules.\n')
    svc.syncFolders()
    expect(svc.autoSelect(await q('chart plot chart'), 'c9', ctx, { exclude: new Set(), budget: 4000 }).blocks).toEqual([])
  })
})
