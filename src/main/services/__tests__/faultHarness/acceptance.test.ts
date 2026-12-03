// specs/agent-harness-reliability.md section 7, the single-chat rows (A3, A9, A11) replayed on the fixture repository.
// The scripted model reacts to each request: it reads the next file whose text is not in the conversation yet, and
// answers once it has what it needs, so lost history (A3) or a missing Continue transcript (A9) changes what it does.
// A12 is toolsOffGolden.test.ts (the golden captured at R0, unchanged). The shell and file rows are in
// shell/__tests__/acceptanceFixture.test.ts; the run rows in resources/python/test_acceptance_runs.py.
import { describe, it, expect, beforeAll } from 'vitest'
import { makeHarness, type Harness } from './harness'
import { c, type RequestScript } from './script'
import { CONTINUE_MESSAGE } from '../../../../shared/agentLimits'
import { textFiles } from '../acceptance/fixtureRepo'

const P = '/Users/you/project'
const FILES = textFiles(P)
const ORDER = Object.keys(FILES) // README, the three linked docs, docs/internal.md, docs/page01..12
type M = { role: string; content: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }
const messages = (body: Record<string, unknown>) => body.messages as M[]
const seen = (body: Record<string, unknown>) => messages(body).filter((m) => m.role === 'tool').map((m) => String(m.content)).join('\n')
let n = 0
const read = (path: string): RequestScript => ({ steps: [{ t: 5, toolCall: { index: 0, id: `call_${++n}`, name: 'fs_read', args: JSON.stringify({ path }) } }, { t: 5, finish: 'tool_calls' }], end: { kind: 'done' } })
const answer = (text: string): RequestScript => ({ steps: [c(text, 5), { t: 5, finish: 'stop' }], end: { kind: 'done' } })
/** Reads `wanted` in order, each only while its text is not in the request; then answers. */
const reader = (wanted: string[], done: string) => (body: Record<string, unknown>): RequestScript => {
  const next = wanted.find((p) => !seen(body).includes(FILES[p]))
  return next ? read(next) : answer(done)
}

describe('section 7 acceptance, single chat, on the fixture repository', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })

  it('A3: the second turn has every earlier call with its real arguments and results, so nothing is read again', async () => {
    const two = [`${P}/README.md`, `${P}/FEATURES.md`]
    const LONG = 'The README links three documents; FEATURES.md still says Version 1.0, so both need the new version number written in.'
    const first = await h.runTurn({ id: 'A3-1', title: 'read two', providers: ['openrouter'], setup: { fs: FILES }, requests: [], reactive: reader(two, LONG), expect: 'COMPLETE' }, 'openrouter')
    const transcript = (first.end as { transcript?: M[] }).transcript!
    const history = [{ role: 'user', content: 'check the docs' }, ...transcript.map((m) => ({ ...m, fromTranscript: true }))]
    const second = await h.runTurn({ id: 'A3-2', title: 'second turn', providers: ['openrouter'], setup: { fs: FILES, history: history as never },
      requests: [], reactive: reader(two, 'Both files are still in front of me.'), expect: 'COMPLETE' }, 'openrouter')
    expect(second.requests).toHaveLength(1) // the scripted model saw both files and read nothing again
    const msgs = messages(second.requests[0].body)
    expect(msgs.flatMap((m) => m.tool_calls ?? []).map((x) => x.function)).toEqual(two.map((path) => ({ name: 'fs_read', arguments: JSON.stringify({ path }) })))
    expect(msgs.filter((m) => m.role === 'tool').map((m) => m.content)).toEqual(two.map((p) => FILES[p]))
    expect(msgs.some((m) => m.content === LONG)).toBe(true)
  })

  it('A9: limit 10 pauses after 10 rounds with no eleventh request; Continue finishes the task without reading again', async () => {
    const settings = { agentMaxToolRounds: 10 }
    const DONE = 'Read all seventeen files.'
    const first = await h.runTurn({ id: 'A9-10', title: 'limit 10', providers: ['openrouter'], setup: { fs: FILES, settings }, requests: [], reactive: reader(ORDER, DONE), expect: 'INCOMPLETE_SURFACED' }, 'openrouter')
    expect(first.requests).toHaveLength(10)
    expect(first.end?.endReason).toBe('step_limit')
    const transcript = (first.end as { transcript?: M[] }).transcript!
    const history = [{ role: 'user', content: 'read every file' }, ...transcript.map((m) => ({ ...m, fromTranscript: true })), { role: 'user', content: CONTINUE_MESSAGE }]
    const next = await h.runTurn({ id: 'A9-cont', title: 'continue', providers: ['openrouter'], setup: { fs: FILES, settings, history: history as never }, requests: [], reactive: reader(ORDER, DONE), expect: 'COMPLETE' }, 'openrouter')
    expect(next.answer).toContain(DONE)
    expect(next.requests).toHaveLength(ORDER.length - 10 + 1)
  })

  it('A9: Unlimited with a model that repeats one read pauses through the no-progress rule within 7 rounds', async () => {
    const o = await h.runTurn({ id: 'A9-inf', title: 'repeat', providers: ['openrouter'], setup: { fs: FILES, settings: { agentMaxToolRounds: null } },
      requests: [], reactive: () => read(`${P}/README.md`), expect: 'INCOMPLETE_SURFACED' }, 'openrouter')
    expect(o.requests.length).toBeLessThanOrEqual(7)
    expect(o.end?.endReason).toBe('no_progress')
  })

  it('A11: custom instructions occur exactly once in every request of an agent turn', async () => {
    const o = await h.runTurn({ id: 'A11', title: 'instructions', providers: ['openrouter'], setup: { fs: FILES, systemPrompt: 'Always answer in British English.' },
      requests: [], reactive: reader([`${P}/README.md`], 'The README is about 19,000 characters long.'), expect: 'COMPLETE' }, 'openrouter')
    expect(o.requests).toHaveLength(2)
    for (const r of o.requests) expect(JSON.stringify(r.body).split('Always answer in British English.').length - 1).toBe(1)
  })
})
