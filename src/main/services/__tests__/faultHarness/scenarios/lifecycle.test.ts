import { runScenarios } from './run'
import { CONTEXT, LIFECYCLE } from './lifecycle'

runScenarios('CONTEXT', CONTEXT)
runScenarios('LIFECYCLE', LIFECYCLE)

// L03–L05 need more than one turn, so they drive the harness directly.
import { beforeAll, describe, expect } from 'vitest'
import { makeHarness, type Harness } from '../harness'
import { checkInvariants } from '../invariants'
import { caseFor } from '../knownGaps'
import { record } from './run'
import { ALL_FLAVOURS, answer, c, raw, HANG, type Scenario } from '../script'

describe('LIFECYCLE multi-turn', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })
  const partial = (f: string) => f === 'ollama' ? '{"message":{"role":"assistant","content":"LEFTOVER' : 'data: {"choices":[{"index":0,"delta":{"content":"LEFTOVER'

  for (const flavour of ALL_FLAVOURS) {
    caseFor('L03', flavour)(`L03 Stop then an immediate new send starts clean [${flavour}]`, async () => {
      const first: Scenario = { id: 'L03', title: 'stopped', providers: [flavour], expect: 'STOPPED_BY_USER', actions: [{ at: 1_000, user: 'stop' }], requests: [{ steps: [c('Half an answer'), raw(partial(flavour))], end: HANG }] }
      const second: Scenario = { id: 'L03', title: 'next', providers: [flavour], expect: 'COMPLETE', requests: [answer('Second turn is clean.')] }
      const a = await h.runTurn(first, flavour)
      const b = await h.runTurn(second, flavour)
      const v = [...checkInvariants(a, first), ...checkInvariants(b, second)]
      if (a.terminal !== 'STOPPED_BY_USER') v.push(`first turn ${a.terminal}`)
      if (b.terminal !== 'COMPLETE' || b.text.includes('LEFTOVER') || b.text !== 'Second turn is clean.') v.push(`second turn ${b.terminal} ${JSON.stringify(b.text)}`)
      record('L03', flavour, b, v)
      expect(v).toEqual([])
    })

    caseFor('L04', flavour)(`L04 a new send while a turn is streaming [${flavour}]`, async () => {
      const sc: Scenario = { id: 'L04', title: 'overlap', providers: [flavour], expect: 'COMPLETE', requests: [{ steps: [c('First turn, streaming'), c(' more', 60_000)], end: HANG }, answer('Second turn.')] }
      const o = await h.runTurn(sc, flavour, { secondSendAt: 1_000 })
      const v: string[] = []
      if (o.endCount !== 2) v.push(`I1: ${o.endCount} end events for two sends`)
      if (!o.sendResolved) v.push('I1: first send() did not resolve')
      if (o.requests.some((q) => q.state === 'open')) v.push('I10: a response stream was left open')
      const ends = o.events.filter((e) => e.channel === 'chat:streamEnd').map((e) => e.data as { aborted?: boolean; endReason?: string })
      if (!(ends[0]?.aborted || ends[0]?.endReason === 'aborted')) v.push('the superseded turn did not end as stopped')
      if (!o.text.endsWith('Second turn.')) v.push(`second turn text ${JSON.stringify(o.text)}`)
      record('L04', flavour, o, v)
      expect(v).toEqual([])
    })
  }

  caseFor('L05', 'lmstudio')('L05 provider switched between turns [lmstudio→ollama→openrouter]', async () => {
    const v: string[] = []
    const sc = (text: string): Scenario => ({ id: 'L05', title: 'switch', providers: [], expect: 'COMPLETE', requests: [{ steps: [c(text), raw(partial('lmstudio'))], end: HANG }] })
    const a = await h.runTurn({ ...sc('LM Studio turn.'), actions: [{ at: 500, user: 'stop' }] }, 'lmstudio')
    const b = await h.runTurn({ ...sc(''), requests: [answer('Ollama turn.')] }, 'ollama')
    const d = await h.runTurn({ ...sc(''), requests: [answer('OpenRouter turn.')] }, 'openrouter')
    if (a.terminal !== 'STOPPED_BY_USER') v.push(`lmstudio turn ${a.terminal}`)
    if (b.text !== 'Ollama turn.' || !b.requests[0].url.endsWith('/api/chat') || 'stream_options' in b.requests[0].body) v.push(`ollama turn carried state: ${JSON.stringify(b.text)}`)
    if (d.text !== 'OpenRouter turn.' || 'think' in d.requests[0].body || 'options' in d.requests[0].body) v.push(`openrouter turn carried state: ${JSON.stringify(d.text)}`)
    record('L05', 'lmstudio', d, v)
    expect(v).toEqual([])
  })
})
