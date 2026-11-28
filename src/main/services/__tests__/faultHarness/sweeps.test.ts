// §5.9 Generated suites. Truncate-everywhere: every canonical transcript cut at every byte offset of every request,
// with each terminator kind. Seeded mutation fuzz: random combinations of frame-level mutations, reproducible from
// the seed. Each test aggregates one transcript × flavour and reports the first failing offset or seed.
// The default stride (9) keeps the suite well under a minute; its phase shifts per flavour and terminator so the
// combinations together cover more offsets. FAULT_SWEEP_STRIDE=1 cuts at every byte; FAULT_FUZZ_SEED and
// FAULT_FUZZ_RUNS allow longer fuzz runs.
import { beforeAll, describe, expect } from 'vitest'
import { FAKE_TOOL, makeHarness, type Harness } from './harness'
import { checkInvariants } from './invariants'
import { caseFor } from './knownGaps'
import { record } from './scenarios/run'
import { encodeRequest, isCleanCompletion } from './wire'
import type { BackendPlan } from './fakeBackend'
import { ALL_FLAVOURS, type ProviderFlavour, type RequestScript, type Scenario, type Terminator } from './script'
import { TRANSCRIPTS, mutate, prng } from './fuzz'

const STRIDE = Math.max(1, Number(process.env.FAULT_SWEEP_STRIDE ?? 9))
const TERMINATORS: Terminator[] = [{ kind: 'eof' }, { kind: 'reset' }, { kind: 'hang' }]

const scenarioOf = (id: string, requests: RequestScript[]): Scenario => ({
  id, title: id, providers: [], requests, expect: 'COMPLETE', setup: { tools: { [FAKE_TOOL]: 'echo' } },
})

/** Run one generated case; returns its violations (the terminal class only has to be non-silent). */
async function runCase(h: Harness, sc: Scenario, flavour: ProviderFlavour, plans: BackendPlan[], clean: boolean[]): Promise<string[]> {
  const o = await h.runTurn(sc, flavour, { plans, cleanByIndex: clean })
  return checkInvariants(o, sc)
}

describe('truncate-everywhere sweep', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })
  for (const [name, requests] of Object.entries(TRANSCRIPTS)) {
    for (const [fi, flavour] of ALL_FLAVOURS.entries()) {
      for (const [ti, end] of TERMINATORS.entries()) {
        const phase = (fi * TERMINATORS.length + ti) % STRIDE
        const id = `SWEEP-${name}-${end.kind}`
        caseFor(id, flavour)(`${id} [${flavour}]`, async () => {
          const sc = scenarioOf(id, requests)
          const base = requests.map((q) => ({ frames: encodeRequest(flavour, q), end: q.end }))
          const failures: string[] = []
          let cases = 0
          for (let k = 0; k < requests.length; k++) {
            const total = base[k].frames.reduce((n, f) => n + new TextEncoder().encode(f.text).length, 0)
            for (let at = Math.min(phase, total - 1); at < total; at += STRIDE) {
              const plans = base.map((p, i) => (i === k ? { ...p, end, truncateAt: at } : p))
              // A cut after the whole terminator line ([DONE] / done:true) left nothing unread: still a clean answer.
              const full = base[k].frames.map((f) => f.text).join('')
              const prefix = new TextDecoder().decode(new TextEncoder().encode(full).slice(0, at))
              const term = flavour === 'ollama' ? base[k].frames[base[k].frames.length - 1]?.text ?? '' : 'data: [DONE]\n'
              const clean = requests.map((q, i) => isCleanCompletion(q) && (i !== k || (!!term && prefix.includes(term))))
              const v = await runCase(h, sc, flavour, plans, clean)
              cases++
              if (v.length) failures.push(`request ${k} cut at byte ${at}: ${v.join('; ')}`)
            }
          }
          record(id, flavour, null, failures.slice(0, 3).concat(failures.length > 3 ? [`… ${failures.length} of ${cases} cases failed`] : []), 'sweep')
          expect(failures.slice(0, 3), `${failures.length} of ${cases} cut points failed`).toEqual([])
        }, 300_000)
      }
    }
  }
})

const FUZZ_SEED = Number(process.env.FAULT_FUZZ_SEED ?? 1)
const FUZZ_RUNS = Number(process.env.FAULT_FUZZ_RUNS ?? 40)

describe('seeded mutation fuzz', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })
  for (const flavour of ALL_FLAVOURS) {
    const id = 'FUZZ'
    caseFor(id, flavour)(`${id} ${FUZZ_RUNS} runs from seed ${FUZZ_SEED} [${flavour}]`, async () => {
      const failures: string[] = []
      for (let run = 0; run < FUZZ_RUNS; run++) {
        const seed = FUZZ_SEED + run
        const rand = prng(seed)
        const [name, base] = Object.entries(TRANSCRIPTS)[Math.floor(rand() * Object.keys(TRANSCRIPTS).length)]
        const { scripts, splits, applied } = mutate(base, rand)
        const sc = scenarioOf(`FUZZ-${name}`, scripts)
        const plans = scripts.map((q, i) => ({ frames: encodeRequest(flavour, q), end: q.end, split: splits[i] }))
        const v = await runCase(h, sc, flavour, plans, scripts.map((q) => isCleanCompletion(q, flavour)))
        if (v.length) failures.push(`seed ${seed} (${name}: ${applied.join(', ')}): ${v.join('; ')}`)
      }
      if (failures.length) console.log(`[fault-fuzz] ${flavour}: first failing seed — ${failures[0]}`)
      record(id, flavour, null, failures.slice(0, 3).concat(failures.length > 3 ? [`… ${failures.length} of ${FUZZ_RUNS} runs failed`] : []), 'fuzz')
      expect(failures.slice(0, 3), `${failures.length} of ${FUZZ_RUNS} runs failed`).toEqual([])
    }, 300_000)
  }
})
