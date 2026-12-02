// specs/chat-renderer-rebuild.md D4 / 5.5: thinking blocks carry startedAt and endedAt from an injected clock, so the
// "Thought for Ns" label survives remounts and reloads. The fields are optional and additive.
import { describe, it, expect } from 'vitest'
import { processBuffer, closeThinkingBlock, type BufferContext } from '../chunkBuffer'

const ids = () => { let i = 0; return () => `id-${i++}` }
const empty = (): BufferContext => ({ blocks: [], activeBlockId: null, inThinkBlock: false })

describe('chunkBuffer thinking timestamps', () => {
  it('stamps startedAt on <think> and endedAt on </think> with the injected clock', () => {
    let now = 1000
    const clock = () => now
    const gen = ids()
    let r = processBuffer('<think>plan', empty(), gen, clock)
    expect(r.ctx.blocks[0]).toMatchObject({ type: 'thinking', startedAt: 1000 })
    expect(r.ctx.blocks[0]).not.toHaveProperty('endedAt')
    now = 4400
    r = processBuffer(' more</think>answer', r.ctx, gen, clock)
    expect(r.ctx.blocks[0]).toMatchObject({ content: 'plan more', startedAt: 1000, endedAt: 4400 })
    expect(r.ctx.blocks[1]).toMatchObject({ type: 'answer', content: 'answer' })
  })

  it('without a clock nothing is stamped (old behaviour, existing callers)', () => {
    const r = processBuffer('<think>a</think>b', empty(), ids())
    expect(r.ctx.blocks[0]).not.toHaveProperty('startedAt')
    expect(r.ctx.blocks[0]).not.toHaveProperty('endedAt')
  })

  it('closeThinkingBlock stamps an open thinking block once (tool call or stream end interrupting it)', () => {
    const blocks = [{ id: 't', type: 'thinking' as const, content: 'x', startedAt: 10 }]
    const closed = closeThinkingBlock(blocks, 't', 70)
    expect(closed[0]).toMatchObject({ endedAt: 70 })
    expect(closeThinkingBlock(closed, 't', 99)).toBe(closed)       // already closed: unchanged
    expect(closeThinkingBlock(blocks, 'missing', 70)).toBe(blocks)  // unknown id: unchanged
  })
})
