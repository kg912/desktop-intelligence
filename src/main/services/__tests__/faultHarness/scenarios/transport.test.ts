import { runScenarios } from './run'
import { TRANSPORT, FINISH } from './transport'

runScenarios('TRANSPORT', TRANSPORT)
runScenarios('FINISH', FINISH)

// F09: a JSON frame split at every byte offset (including inside multi-byte UTF-8) parses identically to the unsplit stream.
import { beforeAll, describe, expect } from 'vitest'
import { makeHarness, type Harness } from '../harness'
import { checkInvariants } from '../invariants'
import { caseFor } from '../knownGaps'
import { record } from './run'
import { encodeRequest } from '../wire'
import { ALL_FLAVOURS, r, c, fin, DONE, type Scenario } from '../script'

describe('F09 split frames', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })
  const sc: Scenario = {
    id: 'F09', title: 'frame split at every offset', providers: ALL_FLAVOURS, expect: 'COMPLETE',
    requests: [{ steps: [r('Pensée: naïve'), c('Réponse — café 日本語 🎉.'), fin('stop')], end: DONE }],
  }
  for (const flavour of ALL_FLAVOURS) {
    caseFor('F09', flavour)(`F09 frame split at every byte offset [${flavour}]`, async () => {
      const whole = await h.runTurn(sc, flavour)
      const frames = encodeRequest(flavour, sc.requests[0])
      const total = frames.reduce((n, f) => n + new TextEncoder().encode(f.text).length, 0)
      const failures: string[] = []
      for (let at = 1; at < total; at++) {
        const o = await h.runTurn(sc, flavour, { plans: [{ frames, end: DONE, split: [at] }] })
        const v = checkInvariants(o, sc)
        if (o.text !== whole.text) v.push(`text differs: ${JSON.stringify(o.text)}`)
        if (v.length) failures.push(`split at ${at}: ${v.join('; ')}`)
      }
      record('F09', flavour, whole, failures.slice(0, 3))
      expect(whole.terminal).toBe('COMPLETE')
      expect(failures.slice(0, 3)).toEqual([])
    }, 120_000)
  }
})
