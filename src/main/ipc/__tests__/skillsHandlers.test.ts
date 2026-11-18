// SKILLS spec §05 "What it lists": enabled skills plus enabled-but-locked ones; switched-off skills and built-ins
// still inside the base prompt are omitted; master switch off → empty.
import { describe, it, expect, vi } from 'vitest'
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
import { commandRows } from '../skillsHandlers'
import { defaultSkillsSettings, type SkillSummary } from '../../../shared/skills'

const sk = (slug: string, o: Partial<SkillSummary> = {}): SkillSummary => ({
  id: slug, slug, description: `d-${slug}`, origin: 'created', enabled: true, tier: 'low', trustState: 'ready',
  indexTokens: 1, bodyTokens: 10, contentHash: 'h', installedAt: 0, updatedAt: 0, ...o,
})

describe('commandRows', () => {
  it('filters and maps', () => {
    const list = [sk('a', { lastUsedAt: 7 }), sk('b', { enabled: false }), sk('c', { lockReason: 'Needs override (rated high)', tier: 'high' }), sk('d', { origin: 'builtin', tier: 'builtin', lockReason: 'Already part of the base prompt' })]
    expect(commandRows(list, defaultSkillsSettings())).toEqual([
      { slug: 'a', description: 'd-a', tier: 'low', bodyTokens: 10, origin: 'created', locked: false, lastUsedAt: 7 },
      { slug: 'c', description: 'd-c', tier: 'high', bodyTokens: 10, origin: 'created', locked: true, lockReason: 'Needs override (rated high)' },
      // SKILLS_SPEC_V2: no "in base prompt" class any more; a built-in locked by the dev monolith switch lists as locked.
      { slug: 'd', description: 'd-d', tier: 'builtin', bodyTokens: 10, origin: 'builtin', locked: true, lockReason: 'Already part of the base prompt' },
    ])
    expect(commandRows(list, { ...defaultSkillsSettings(), enabled: false })).toEqual([])
  })
})
