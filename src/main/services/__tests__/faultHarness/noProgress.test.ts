// H7 (specs/agent-harness-reliability.md 5.5; A9 second half): the repeat guard and no-progress detector in single chat.
import { describe, it, expect, beforeAll } from 'vitest'
import { makeHarness, type Harness } from './harness'
import { c, type RequestScript } from './script'
import { NO_PROGRESS_LINE } from '../../progressGuard'

const P = '/Users/you/project'
const FILES = { [`${P}/README.md`]: 'README text\n' }
let n = 0
const call = (name: string, args: Record<string, unknown>): RequestScript => ({ steps: [{ t: 5, toolCall: { index: 0, id: `call_${++n}`, name, args: JSON.stringify(args) } }, { t: 5, finish: 'tool_calls' }], end: { kind: 'done' } })
const read = () => call('fs_read', { path: `${P}/README.md` })
const answer = (text: string): RequestScript => ({ steps: [c(text, 5), { t: 5, finish: 'stop' }], end: { kind: 'done' } })
type M = { role: string; content: string }
const toolTexts = (body: Record<string, unknown>) => (body.messages as M[]).filter((m) => m.role === 'tool').map((m) => m.content)

describe('single chat: repeat guard and no progress (agent turns)', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })

  it('A9: a model that keeps reading the same file is paused by no-progress within 7 rounds, with no forced answer', async () => {
    const o = await h.runTurn({ id: 'H7-1', title: 'repeat read', providers: ['openrouter'], setup: { fs: FILES },
      requests: Array.from({ length: 12 }, read), expect: 'INCOMPLETE_SURFACED' }, 'openrouter')
    expect(o.requests.length).toBeLessThanOrEqual(7)
    expect(o.end?.endReason).toBe('no_progress')
    expect(o.end?.notice).toMatch(/Paused: the last 6 rounds returned nothing new/)
    const last = o.requests.at(-1)!.body
    expect(Array.isArray(last.tools) && (last.tools as unknown[]).length > 0).toBe(true) // never a tools-stripped final-answer request
    expect(JSON.stringify(last)).not.toContain('Do NOT emit any tool calls')
    // the line is appended once, after the third idle round
    const withLine = o.requests.filter((r) => toolTexts(r.body).some((t) => t.includes(NO_PROGRESS_LINE)))
    expect(withLine.length).toBeGreaterThan(0)
    expect(toolTexts(last).filter((t) => t.includes(NO_PROGRESS_LINE))).toHaveLength(1)
  })

  it('a successful write clears the identical-call memory', async () => {
    const o = await h.runTurn({ id: 'H7-2', title: 'read, read, edit, read', providers: ['openrouter'], setup: { fs: FILES },
      requests: [read(), read(), call('fs_edit', { path: `${P}/README.md`, old_string: 'README', new_string: 'Readme' }), read(), answer('done')], expect: 'COMPLETE' }, 'openrouter')
    expect(o.toolCalls.filter((t) => t.name === 'fs_read')).toHaveLength(3)
    expect(toolTexts(o.requests.at(-1)!.body).at(-1)).toBe('Readme text\n')
  })

  it('an agent turn is not capped after two refused repeats; a tools-off turn still is', async () => {
    const o = await h.runTurn({ id: 'H7-3', title: '4 reads then a different call', providers: ['openrouter'], setup: { fs: FILES },
      requests: [read(), read(), read(), read(), call('fs_list', { path: P }), answer('done')], expect: 'COMPLETE' }, 'openrouter')
    expect(o.requests).toHaveLength(6)
    expect(o.end?.endReason ?? 'stop').toBe('stop')
  })
})
