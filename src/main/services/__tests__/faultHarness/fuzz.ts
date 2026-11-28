// Canonical transcripts and the seeded mutator for sweeps.test.ts (spec §5.9). Kept out of the test file so a
// failing seed can be replayed from any test.
import { FAKE_TOOL } from './harness'
import { answer, c, r, fin, tc, use, err, DONE, type RequestScript, type Step } from './script'

const call = (i: number): RequestScript => ({ steps: [r(`plan ${i}`), tc(0, { id: `call_${i}`, name: FAKE_TOOL, args: JSON.stringify({ q: `n${i}` }) }), fin('tool_calls'), use({ prompt_tokens: 100 + i, completion_tokens: 5 })], end: DONE })
export const TRANSCRIPTS: Record<string, RequestScript[]> = {
  plain: [answer('Plain answer: naïve café 日本語.')],
  reasoning: [{ steps: [r('Some reasoning.'), c('The answer.'), fin('stop'), use({ prompt_tokens: 50, completion_tokens: 9 })], end: DONE }],
  tool: [call(0), { steps: [r('done'), c('Answer after the tool.'), fin('stop')], end: DONE }],
  loop: [call(0), call(1), call(2), { steps: [c('Final after three tools.'), fin('stop')], end: DONE }],
}
// ── Seeded mutation fuzz ─────────────────────────────────────────────────────────────────────────────────────────
/** mulberry32: small, seedable, no dependency. */
export function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const FINISHES = ['stop', 'length', 'tool_calls', 'content_filter', null]

/** Apply 1–3 random mutations to one transcript. Returns the scripts plus byte split offsets per request. */
export function mutate(requests: RequestScript[], rand: () => number): { scripts: RequestScript[]; splits: number[][]; applied: string[] } {
  const scripts = requests.map((q) => ({ ...q, steps: q.steps.slice() }))
  const applied: string[] = []
  const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]
  const splits: number[][] = scripts.map(() => [])
  const n = 1 + Math.floor(rand() * 3)
  for (let m = 0; m < n; m++) {
    const k = Math.floor(rand() * scripts.length)
    const steps = scripts[k].steps
    const at = Math.floor(rand() * (steps.length + 1))
    const kind = pick(['split', 'keepAlive', 'duplicate', 'drop', 'error', 'usageFirst', 'finish', 'shuffleTools'])
    applied.push(`${kind}@${k}`)
    if (kind === 'split') splits[k].push(...Array.from({ length: 1 + Math.floor(rand() * 6) }, () => 1 + Math.floor(rand() * 400)))
    else if (kind === 'keepAlive') steps.splice(at, 0, { t: Math.floor(rand() * 20_000), keepAlive: true })
    else if (kind === 'duplicate' && steps.length) { const i = Math.floor(rand() * steps.length); steps.splice(i, 0, steps[i]) }
    else if (kind === 'drop' && steps.length) steps.splice(Math.floor(rand() * steps.length), 1)
    else if (kind === 'error') {
      steps.splice(at, 0, err({ message: 'fuzz error', code: 500 }))
      // Before any content the loop retries, and a retry consumes the next script: give it the original request.
      if (!steps.slice(0, at).some((s) => 'content' in s || 'reasoning' in s || 'toolCall' in s)) {
        scripts.splice(k + 1, 0, { ...requests[k], steps: requests[k].steps.slice() })
        splits.splice(k + 1, 0, [])
      }
    }
    else if (kind === 'usageFirst') { const u = steps.findIndex((s) => 'usage' in s); if (u > 0) steps.unshift(...steps.splice(u, 1)) }
    else if (kind === 'finish') { const f = steps.findIndex((s) => 'finish' in s); if (f !== -1) steps[f] = fin(pick(FINISHES)) }
    else if (kind === 'shuffleTools') {
      const idx = steps.map((s, i) => ('toolCall' in s ? i : -1)).filter((i) => i !== -1)
      const calls = idx.map((i) => steps[i]).sort(() => rand() - 0.5) as Step[]
      idx.forEach((i, j) => { steps[i] = calls[j] })
    }
  }
  return { scripts, splits, applied }
}

