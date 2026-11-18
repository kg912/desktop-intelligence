/**
 * Slash autocomplete ranking (SKILLS spec §05). Plain name matching only — picking a skill from a message's meaning
 * is the model's job (load_skill). Pure, so the popup can reuse the previous result when the query only grew (P8).
 */
import type { SkillCommandInfo } from './skillIndex'

export interface RankedSkill { info: SkillCommandInfo; marks: number[] }

/** 0 prefix, 1 word-boundary, 2 substring, 3 in-order subsequence, -1 none; marks are matched character indexes. */
export function matchName(name: string, q: string): { rank: number; marks: number[] } {
  if (!q) return { rank: 0, marks: [] }
  const run = (at: number) => Array.from({ length: q.length }, (_, i) => at + i)
  if (name.startsWith(q)) return { rank: 0, marks: run(0) }
  const wb = name.split('').findIndex((_, i) => i > 0 && name[i - 1] === '-' && name.startsWith(q, i))
  if (wb > 0) return { rank: 1, marks: run(wb) }
  const sub = name.indexOf(q)
  if (sub >= 0) return { rank: 2, marks: run(sub) }
  const marks: number[] = []
  let j = 0
  for (let i = 0; i < name.length && j < q.length; i++) if (name[i] === q[j]) { marks.push(i); j++ }
  return j === q.length ? { rank: 3, marks } : { rank: -1, marks: [] }
}

const recency = (s: SkillCommandInfo) => s.lastUsedAt ?? 0

/**
 * Empty query: recently used, then built-in, then alphabetical. Typed query: match rank, then recent use, then
 * alphabetical. `prev` (the result for a shorter prefix of the same query) narrows instead of rescanning.
 */
export function rankSkills(all: SkillCommandInfo[], query: string, prev?: { query: string; result: RankedSkill[] }): RankedSkill[] {
  const pool = prev && query.startsWith(prev.query) && prev.query !== '' ? prev.result.map((r) => r.info) : all
  if (!query) {
    return [...pool]
      .sort((a, b) => recency(b) - recency(a) || Number(b.origin === 'builtin') - Number(a.origin === 'builtin') || a.slug.localeCompare(b.slug))
      .map((info) => ({ info, marks: [] }))
  }
  const hits: Array<RankedSkill & { rank: number }> = []
  for (const info of pool) {
    const m = matchName(info.slug, query)
    if (m.rank >= 0) hits.push({ info, marks: m.marks, rank: m.rank })
  }
  hits.sort((a, b) => a.rank - b.rank || recency(b.info) - recency(a.info) || a.info.slug.localeCompare(b.info.slug))
  return hits.map(({ info, marks }) => ({ info, marks }))
}
