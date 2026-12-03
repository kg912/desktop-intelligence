// H4 single chat (specs/agent-harness-reliability.md 5.3): on an agent turn, a stream that fails after content started
// is sent again up to 2 times (no tool from that request ran), its partial text cleared with the reset sentinel.
// Turns without file or shell tools keep today's behaviour.
import { describe, it, expect, beforeAll } from 'vitest'
import { makeHarness, type Harness } from './harness'
import { c, EOF, RESET, type RequestScript } from './script'
import { decideStreamEnd } from '../../streamPolicy'

const P = '/Users/you/project'
const FILES = { [`${P}/README.md`]: 'README text\n' }
const read: RequestScript = { steps: [{ t: 5, toolCall: { index: 0, id: 'call_1', name: 'fs_read', args: JSON.stringify({ path: `${P}/README.md` }) } }, { t: 5, finish: 'tool_calls' }], end: { kind: 'done' } }
const broken = (text: string, end = EOF): RequestScript => ({ steps: [c(text, 5)], end })
const answer = (text: string): RequestScript => ({ steps: [c(text, 5), { t: 5, finish: 'stop' }], end: { kind: 'done' } })

describe('decideStreamEnd: mid-stream retry', () => {
  const base = { contentStarted: true, hasContent: true, sawTerminator: false, toolCalls: 0, transportError: 'reset' } as never
  it('retries an agent turn up to 2 times, then surfaces', () => {
    expect(decideStreamEnd(base, { retries: 0, continuations: 0, agentTurn: true, midRetries: 0 })).toEqual({ kind: 'retry_mid' })
    expect(decideStreamEnd(base, { retries: 0, continuations: 0, agentTurn: true, midRetries: 1 })).toEqual({ kind: 'retry_mid' })
    expect(decideStreamEnd(base, { retries: 0, continuations: 0, agentTurn: true, midRetries: 2 }).kind).toBe('surface')
  })
  it('never on a tools-off turn, a user stop or a context overflow', () => {
    expect(decideStreamEnd(base, { retries: 0, continuations: 0 }).kind).toBe('surface')
    expect(decideStreamEnd({ ...(base as object), abortSource: 'user' } as never, { retries: 0, continuations: 0, agentTurn: true, midRetries: 0 }).kind).toBe('stopped')
    expect(decideStreamEnd({ ...(base as object), transportError: undefined, error: 'maximum context length exceeded' } as never,
      { retries: 0, continuations: 0, agentTurn: true, midRetries: 0 }).kind).toBe('surface')
  })
})

describe('single chat: mid-stream retry on agent turns', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })

  it('a connection drop mid-answer after a tool round: same request again, partial text gone, earlier result kept', async () => {
    const o = await h.runTurn({ id: 'R5-1', title: 'drop then answer', providers: ['openrouter'], setup: { fs: FILES },
      requests: [read, broken('Half an ans'), answer('The README says README text.')], expect: 'COMPLETE' }, 'openrouter')
    expect(o.requests).toHaveLength(3)
    expect(o.requests[2].body.messages).toEqual(o.requests[1].body.messages)
    expect(o.answer).not.toContain('Half an ans')
    expect(o.answer).toContain('The README says README text.')
    expect(o.toolCalls).toHaveLength(1)
    expect(o.end?.notice).toBeFalsy()
  })

  it('after 2 retries the failure is surfaced as today', async () => {
    const o = await h.runTurn({ id: 'R5-2', title: 'three drops', providers: ['openrouter'], setup: { fs: FILES },
      requests: [broken('one', RESET), broken('two', RESET), broken('three', RESET)], expect: 'INCOMPLETE_SURFACED' }, 'openrouter')
    expect(o.requests).toHaveLength(3)
    expect(o.end?.notice).toMatch(/partial answer is kept/)
    expect(o.answer).toContain('three')
    expect(o.answer).not.toContain('one')
  })

  it('a turn without file or shell tools keeps today\'s behaviour: no retry', async () => {
    const o = await h.runTurn({ id: 'R5-off', title: 'tools off', providers: ['openrouter'],
      requests: [broken('Half an ans'), answer('never sent')], expect: 'INCOMPLETE_SURFACED' }, 'openrouter')
    expect(o.requests).toHaveLength(1)
    expect(o.answer).toContain('Half an ans')
  })
})
