// H2 (specs/agent-harness-reliability.md 5.2; F6): a message with a transcript replays every call of its turn with the
// real arguments and results; messages without one behave as before.
import { describe, it, expect } from 'vitest'
import { buildWireMessages } from '../wireMessages'
import type { WireMessage } from '../../../../shared/types'

const base = { stats: null, isThinking: false, isStreaming: false, isSearching: false, error: null }
const transcript: WireMessage[] = [
  { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'fs_read', arguments: '{"path":"/Users/you/project/README.md"}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: 'README text' },
  { role: 'assistant', content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'fs_edit', arguments: '{"path":"/Users/you/project/README.md","old_string":"a","new_string":"b"}' } }] },
  { role: 'tool', tool_call_id: 'c2', content: 'Edited' },
  { role: 'assistant', content: 'Updated the README.' },
]

describe('buildWireMessages with a transcript', () => {
  it('replays the transcript in place of the one-block summary', () => {
    const wire = buildWireMessages([
      { ...base, id: '1', role: 'user', content: 'update the readme' },
      { ...base, id: '2', role: 'assistant', content: 'Updated the README.', transcript,
        blocks: [{ id: 'b', type: 'search', phase: 'done', query: 'x', toolName: 'fs_edit', formattedContent: 'Edited' } as never] },
      { ...base, id: '3', role: 'user', content: 'now commit' },
    ])
    expect(wire).toEqual([
      { role: 'user', content: 'update the readme' },
      ...transcript.map((m) => ({ ...m, fromTranscript: true })),
      { role: 'user', content: 'now commit' },
    ])
  })

  it('a message without a transcript keeps the old shape', () => {
    const wire = buildWireMessages([{ ...base, id: '2', role: 'assistant', content: 'plain' }])
    expect(wire).toEqual([{ role: 'assistant', content: 'plain' }])
  })
})
