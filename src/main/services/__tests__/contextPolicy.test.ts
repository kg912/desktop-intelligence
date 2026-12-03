// H1 (specs/agent-harness-reliability.md 5.1): one compaction rule for single chat and the sidecar. The cases live in
// resources/python/fixtures/context_policy_cases.json and the sidecar's test_context_policy.py runs the same file.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { planCompaction, compactMessages, contextWindowFor, COMPACT_AT, COMPACT_TO, KEEP_ROUNDS, type PolicyMessage } from '../contextPolicy'

const CASES: { cases: Array<{ name: string; window: number; extraTokens?: number; messages: PolicyMessage[]; expect: { stub: number[]; over: boolean } }> } =
  JSON.parse(readFileSync(join(__dirname, '../../../../resources/python/fixtures/context_policy_cases.json'), 'utf8'))

describe('planCompaction: the shared cases', () => {
  it('has the H1 thresholds', () => {
    expect([COMPACT_AT, COMPACT_TO, KEEP_ROUNDS]).toEqual([0.6, 0.5, 3])
  })
  for (const c of CASES.cases) {
    it(c.name, () => {
      const out = planCompaction(c.messages, c.window, c.extraTokens ?? 0)
      expect({ stub: out.stub, over: out.over }).toEqual(c.expect)
    })
  }
})

describe('compactMessages: wire messages', () => {
  const count = (s: string) => Math.ceil(s.length / 4)
  const call = (id: string, path: string) => ({ role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'fs_read', arguments: JSON.stringify({ path }) } }] })
  const res = (id: string, n: number) => ({ role: 'tool', tool_call_id: id, content: 'x'.repeat(n) })

  it('stubs the oldest result with the tool name, the real arguments and how to get it back', () => {
    const msgs = [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }, call('a', '/Users/you/project/README.md'), res('a', 8000), call('b', '/b'), res('b', 400), call('c', '/c'), res('c', 400), call('d', '/d'), res('d', 400)]
    const out = compactMessages(msgs, 3000, { count })
    expect(out.stubbed).toEqual([3])
    expect(out.messages[3].content).toBe('[earlier result of fs_read {"path":"/Users/you/project/README.md"}: 8000 characters, shown as a stub to fit the context window; call the tool again to see it]')
    expect(out.messages.slice(5)).toEqual(msgs.slice(5))
    expect(msgs[3].content).toHaveLength(8000) // input untouched
  })

  it('leaves a request under 60 % byte-identical', () => {
    const msgs = [{ role: 'user', content: 'u' }, call('a', '/a'), res('a', 100)]
    const out = compactMessages(msgs, 3000, { count })
    expect(out.messages).toBe(msgs)
    expect(out.stubbed).toEqual([])
  })
})

describe('contextWindowFor', () => {
  it('OpenRouter: the catalogue window, 128,000 when unknown; local: the configured context length', () => {
    expect(contextWindowFor('openrouter', { catalogue: 200000, configured: 32768 })).toBe(200000)
    expect(contextWindowFor('openrouter', { configured: 32768 })).toBe(128000)
    expect(contextWindowFor('lmstudio', { configured: 65536 })).toBe(65536)
    expect(contextWindowFor('ollama', {})).toBe(32768)
  })
})
