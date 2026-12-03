// H1 in single chat (specs/agent-harness-reliability.md 5.1): on an agent turn the same policy runs before each request.
import { describe, it, expect, beforeAll } from 'vitest'
import { makeHarness, type Harness } from './harness'
import { c, type Scenario } from './script'

const P = '/Users/you/project'
const big = (n: number) => `file ${n}\n` + 'a line of text in a large file\n'.repeat(400) // ~12,400 chars, ~3,100 tokens
const read = (i: number) => ({ steps: [{ t: 5, toolCall: { index: 0, id: `call_${i}`, name: 'fs_read', args: JSON.stringify({ path: `${P}/f${i}.md` }) } }, { t: 5, finish: 'tool_calls' }], end: { kind: 'done' as const } })
const answer = { steps: [c('Done.', 5), { t: 5, finish: 'stop' }], end: { kind: 'done' as const } }

function scenario(contextLength: number): Scenario {
  return {
    id: 'H1-chat', title: 'five large reads', providers: ['lmstudio'],
    setup: { fs: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`${P}/f${n}.md`, big(n)])), settings: { contextLength } },
    requests: [read(1), read(2), read(3), read(4), read(5), answer],
    expect: 'COMPLETE',
  }
}

const toolContents = (body: Record<string, unknown>) =>
  (body.messages as Array<{ role: string; content: string }>).filter((m) => m.role === 'tool').map((m) => m.content)

describe('single chat: compaction only under pressure', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })

  it('a roomy window: every read stays in full in every request', async () => {
    const o = await h.runTurn(scenario(200_000), 'lmstudio')
    expect(o.requests).toHaveLength(6)
    expect(toolContents(o.requests[5].body).every((t) => t.startsWith('file '))).toBe(true)
    expect(o.obs.some((e) => e.type === 'compaction')).toBe(false)
  })

  it('above 60 % of a small window: oldest reads become stubs with real arguments, the last 3 rounds stay', async () => {
    const o = await h.runTurn(scenario(24_000), 'lmstudio')
    const last = toolContents(o.requests[5].body)
    expect(last.map((t) => t.startsWith('[earlier result of fs_read'))).toEqual([true, true, false, false, false])
    expect(last[0]).toBe(`[earlier result of fs_read {"path":"${P}/f1.md"}: ${big(1).length} characters, shown as a stub to fit the context window; call the tool again to see it]`)
    expect(o.obs.some((e) => e.type === 'compaction')).toBe(true)
    expect(o.terminal).toBe('COMPLETE')
  })
})
