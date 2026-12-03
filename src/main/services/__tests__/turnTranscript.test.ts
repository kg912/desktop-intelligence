// H2 (specs/agent-harness-reliability.md 5.2): the transcript builder on its own.
import { describe, it, expect } from 'vitest'
import { turnTranscript, NOT_RUN, TRANSCRIPT_MAX_CHARS } from '../turnTranscript'

const call = (ids: string[]) => ({ role: 'assistant', content: null, tool_calls: ids.map((id) => ({ id, type: 'function' as const, function: { name: 'fs_read', arguments: `{"path":"/${id}"}` } })), reasoning_details: [{ text: 'secret' }] })
const res = (id: string, content: string) => ({ role: 'tool', tool_call_id: id, content })

describe('turnTranscript', () => {
  it('starts after the history, keeps calls and results, drops other fields and adds the final text', () => {
    const msgs = [{ role: 'user', content: 'old' }, { role: 'user', content: 'now' }, call(['a']), res('a', 'A'), { role: 'user', content: 'Continue exactly where you stopped.' }]
    expect(turnTranscript(msgs, 1, new Map(), 'final')).toEqual([
      { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'fs_read', arguments: '{"path":"/a"}' } }] },
      { role: 'tool', tool_call_id: 'a', content: 'A' },
      { role: 'assistant', content: 'final' },
    ])
  })

  it('a call that never ran gets a result saying so, so no call is replayed without one', () => {
    const t = turnTranscript([call(['a', 'b']), res('a', 'A')], 0, new Map(), '')
    expect(t.slice(1)).toEqual([{ role: 'tool', tool_call_id: 'a', content: 'A' }, { role: 'tool', tool_call_id: 'b', content: NOT_RUN }])
  })

  it('a result stubbed for compaction is kept as first sent', () => {
    const stub = '[earlier result of fs_read {"path":"/a"}: 5 characters, shown as a stub to fit the context window; call the tool again to see it]'
    expect(turnTranscript([call(['a']), res('a', stub)], 0, new Map([['a', 'AAAAA']]), '')[1].content).toBe('AAAAA')
  })

  it('caps at 400,000 characters by stubbing the oldest results', () => {
    const big = 'x'.repeat(150_000)
    const t = turnTranscript([call(['a']), res('a', big), call(['b']), res('b', big), call(['c']), res('c', big)], 0, new Map(), 'end')
    expect(JSON.stringify(t).length).toBeLessThanOrEqual(TRANSCRIPT_MAX_CHARS)
    expect(t.filter((m) => m.role === 'tool').map((m) => m.content.length === 150_000)).toEqual([false, true, true])
    expect(t[1].content).toContain('fs_read {"path":"/a"}: 150000 characters')
  })

  it('image parts become a placeholder with their size', () => {
    const t = turnTranscript([call(['a']), { role: 'tool', tool_call_id: 'a', content: [{ type: 'text', text: 'see' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }], 0, new Map(), '')
    expect(t[1].content).toBe('see\n[image, 26 characters of data]')
  })
})
