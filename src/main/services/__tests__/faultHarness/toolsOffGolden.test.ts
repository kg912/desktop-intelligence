// A12 (specs/agent-harness-reliability.md section 7): with file and shell tools off, every request body of a turn stays
// byte-identical to the capture taken before that spec's changes (unit R0, version 3.4.146). The turn replays a
// history with an earlier tool call (so the legacy history rewrites are pinned), calls one MCP tool and answers.
// Regenerate only on purpose: DI_WRITE_GOLDENS=1 npx vitest run <this file> (and name the reason in progress.md).
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { makeHarness, FAKE_TOOL, type Harness } from './harness'
import { c, type ProviderFlavour, type Scenario } from './script'

export const TOOLS_OFF_GOLDEN = join(__dirname, '..', 'fixtures', 'tools-off-golden', 'requests.json')

const LONG_ANSWER = 'An earlier answer that is long enough to be cut by the history rewrite for older tool turns. '.repeat(4)

export const TOOLS_OFF_SCENARIO: Scenario = {
  id: 'A12-tools-off',
  title: 'tools off: history with a tool call, one MCP call, then an answer',
  providers: ['lmstudio', 'openrouter', 'mtplx', 'ollama'],
  setup: {
    tools: { [FAKE_TOOL]: 'echo' },
    history: [
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: LONG_ANSWER, tool_calls: [{ id: 'call_old', type: 'function', function: { name: FAKE_TOOL, arguments: '{"q":"old"}' } }] } as never,
      { role: 'tool', tool_call_id: 'call_old', content: 'old tool result text' } as never,
      { role: 'assistant', content: 'first final answer' },
    ],
  },
  requests: [
    { steps: [{ t: 10, toolCall: { index: 0, id: 'call_1', name: FAKE_TOOL, args: '{"q":"n1"}' } }, { t: 10, finish: 'tool_calls' }], end: { kind: 'done' } },
    { steps: [c('The answer.', 10), { t: 10, finish: 'stop' }], end: { kind: 'done' } },
  ],
  expect: 'COMPLETE',
}

/** Request bodies with the parts that legitimately vary per run (the date line) normalised. */
export async function toolsOffBodies(h: Harness, flavours = TOOLS_OFF_SCENARIO.providers): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {}
  for (const f of flavours as ProviderFlavour[]) {
    vi.setSystemTime(new Date('2026-11-09T09:00:00Z'))
    const o = await h.runTurn(TOOLS_OFF_SCENARIO, f)
    out[f] = o.requests.map((r) => JSON.parse(JSON.stringify(r.body).replace(/Current date[^"\\]*/g, 'Current date <normalised>')))
  }
  return out
}

describe('A12: tools-off request bodies match the pre-change golden', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })

  it('every request body of the turn, on four providers', async () => {
    const bodies = await toolsOffBodies(h)
    const text = JSON.stringify(bodies, null, 2) + '\n'
    if (process.env.DI_WRITE_GOLDENS === '1') {
      mkdirSync(join(TOOLS_OFF_GOLDEN, '..'), { recursive: true })
      writeFileSync(TOOLS_OFF_GOLDEN, text)
    }
    expect(text).toBe(readFileSync(TOOLS_OFF_GOLDEN, 'utf8'))
    // The capture really is a tool turn: two requests each, the second carrying the tool result.
    for (const reqs of Object.values(bodies)) expect(reqs).toHaveLength(2)
  }, 60_000)
})
