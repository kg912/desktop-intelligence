// SKILLS spec §05 slash ranking: prefix, word boundary, substring, subsequence; ties by recent use, then name.
import { describe, it, expect } from 'vitest'
import { matchName, rankSkills } from '../skillRank'
import type { SkillCommandInfo } from '../skillIndex'

const s = (slug: string, extra: Partial<SkillCommandInfo> = {}): SkillCommandInfo => ({ slug, description: '', tier: 'low', bodyTokens: 1, locked: false, ...extra })
const ALL = [s('charts-matplotlib', { origin: 'builtin' }), s('charts-echarts', { origin: 'builtin' }), s('weekly-report', { lastUsedAt: 5 }), s('mat-utils'), s('format-table')]

describe('matchName', () => {
  it('ranks and marks', () => {
    expect(matchName('charts-matplotlib', 'char')).toEqual({ rank: 0, marks: [0, 1, 2, 3] })
    expect(matchName('charts-matplotlib', 'mat')).toEqual({ rank: 1, marks: [7, 8, 9] })
    expect(matchName('format-table', 'mat')).toEqual({ rank: 2, marks: [3, 4, 5] })
    expect(matchName('weekly-report', 'wkr')).toEqual({ rank: 3, marks: [0, 3, 7] })
    expect(matchName('weekly-report', 'zz')).toEqual({ rank: -1, marks: [] })
  })
})

describe('rankSkills', () => {
  it('empty query: recently used, then built-in, then alphabetical', () => {
    expect(rankSkills(ALL, '').map((r) => r.info.slug)).toEqual(['weekly-report', 'charts-echarts', 'charts-matplotlib', 'format-table', 'mat-utils'])
  })
  it('typed: prefix, then word boundary, then substring', () => {
    expect(rankSkills(ALL, 'mat').map((r) => r.info.slug)).toEqual(['mat-utils', 'charts-matplotlib', 'format-table'])
  })
  it('a longer query narrows the previous result to the same answer as a full rescan', () => {
    const prev = { query: 'ma', result: rankSkills(ALL, 'ma') }
    expect(rankSkills(ALL, 'mat', prev)).toEqual(rankSkills(ALL, 'mat'))
  })
})
