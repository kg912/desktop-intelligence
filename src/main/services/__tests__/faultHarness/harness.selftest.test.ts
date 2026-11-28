// Tests of the harness itself (spec §8 Phase 0): splits land where scripted, a hang ends only by abort, virtual
// time does not touch real time, the classifier labels hand-built outcomes, and every catalogue scenario encodes on
// every flavour it declares (§5.8).
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeBackend } from './fakeBackend'
import { encodeRequest } from './wire'
import { classify } from './invariants'
import { makeHarness, type Harness } from './harness'
import { ALL_FLAVOURS, answer, c, fin, DONE, HANG, type Scenario } from './script'
import { CATALOGUE } from './scenarios/catalogue'

const readAll = async (body: ReadableStream<Uint8Array>) => {
  const reader = body.getReader()
  const chunks: string[] = []
  for (;;) {
    const p = reader.read()
    await vi.runAllTimersAsync()
    const { done, value } = await p
    if (done) return chunks
    chunks.push(new TextDecoder().decode(value))
  }
}

describe('fault harness self-test', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })

  it('a scripted split lands at the scripted offset', async () => {
    const { fetch } = makeFakeBackend([{ frames: [{ delay: 0, text: 'abcdefghij' }], end: DONE, split: [3, 7] }])
    const res = (await fetch('u', { body: '{}' })) as { body: ReadableStream<Uint8Array> }
    expect(await readAll(res.body)).toEqual(['abc', 'defg', 'hij'])
  })

  it('a split can fall inside a multi-byte UTF-8 character', async () => {
    const { fetch } = makeFakeBackend([{ frames: [{ delay: 0, text: 'é' }], end: DONE, split: [1] }])
    const res = (await fetch('u', { body: '{}' })) as { body: ReadableStream<Uint8Array> }
    const reader = res.body.getReader()
    const a = reader.read(); await vi.runAllTimersAsync()
    expect(((await a).value as Uint8Array).length).toBe(1)
  })

  it('truncateAt stops delivery at the byte offset', async () => {
    const { fetch } = makeFakeBackend([{ frames: [{ delay: 0, text: 'abcdef' }], end: DONE, truncateAt: 4 }])
    const res = (await fetch('u', { body: '{}' })) as { body: ReadableStream<Uint8Array> }
    expect((await readAll(res.body)).join('')).toBe('abcd')
  })

  it('a hang only ends by abort', async () => {
    const ac = new AbortController()
    const { fetch, log } = makeFakeBackend([{ frames: [{ delay: 0, text: 'x' }], end: HANG }])
    const res = (await fetch('u', { body: '{}', signal: ac.signal })) as { body: ReadableStream<Uint8Array> }
    const reader = res.body.getReader()
    const first = reader.read()
    await vi.advanceTimersByTimeAsync(0)
    await first
    let settled = false
    const pending = reader.read().then(() => { settled = true }, (e: Error) => { settled = true; return e })
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(settled).toBe(false)
    expect(log[0].state).toBe('open')
    ac.abort()
    expect(((await pending) as Error).name).toBe('AbortError')
    expect(log[0].state).toBe('aborted')
  })

  it('virtual time: a four-minute wait (inside the first-byte bound) costs no real time', async () => {
    const sc: Scenario = { id: 'SELF', title: 'slow', providers: ['lmstudio'], expect: 'COMPLETE', requests: [{ steps: [c('late answer', 4 * 60_000), fin('stop')], end: DONE }] }
    const realStart = performance.now()
    const o = await h.runTurn(sc, 'lmstudio')
    const real = performance.now() - realStart
    expect(o.terminal).toBe('COMPLETE')
    expect(o.settledAt! - o.startedAt).toBeGreaterThanOrEqual(4 * 60_000)
    expect(real).toBeLessThan((o.settledAt! - o.startedAt) / 10)
  })

  it.each(ALL_FLAVOURS)('a plain answer completes on %s', async (flavour) => {
    const o = await h.runTurn({ id: 'SELF', title: 'plain', providers: [flavour], expect: 'COMPLETE', requests: [answer('Hello there.')] }, flavour)
    expect(o.terminal).toBe('COMPLETE')
    expect(o.text).toContain('Hello there.')
    expect(o.endCount).toBe(1)
  })

  it('the classifier labels hand-built outcomes', () => {
    const base = { end: { ttft: 0, tokensPerSec: 0, totalMs: 0, totalTokens: 0 }, errors: [] as string[], stopAt: null, lastClean: true, answer: 'answer' }
    expect(classify(base)).toBe('COMPLETE')
    expect(classify({ ...base, lastClean: false })).toBe('SILENT_TRUNCATION')
    expect(classify({ ...base, answer: '' })).toBe('SILENT_TRUNCATION')
    expect(classify({ ...base, lastClean: false, errors: ['boom'] })).toBe('INCOMPLETE_SURFACED')
    expect(classify({ ...base, end: { ...base.end, endReason: 'length', notice: 'ran out' } })).toBe('INCOMPLETE_SURFACED')
    expect(classify({ ...base, stopAt: 5, end: { ...base.end, aborted: true } })).toBe('STOPPED_BY_USER')
    expect(classify({ ...base, stopAt: 5, end: { ...base.end, aborted: true, endReason: 'aborted' } })).toBe('STOPPED_BY_USER')
  })

  it('every catalogue scenario has an encoding on every flavour it declares (§5.8)', () => {
    expect(CATALOGUE.length).toBeGreaterThan(0)
    for (const sc of CATALOGUE) {
      expect(sc.providers.length, sc.id).toBeGreaterThan(0)
      for (const f of sc.providers) {
        for (const r of sc.requests) {
          const frames = encodeRequest(f, r)
          if (r.end.kind !== 'http' && r.steps.length) expect(frames.length, `${sc.id} on ${f}`).toBeGreaterThan(0)
        }
      }
    }
  })
})
