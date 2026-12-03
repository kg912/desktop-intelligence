// A11 (specs/agent-harness-reliability.md 5.11, F11): custom instructions occur exactly once in the request body. The
// handler half (the saved prompt is not added again when the renderer sent it) is in ipc/__tests__/chatSendPerRequest.
import { describe, it, expect, beforeAll } from 'vitest'
import { makeHarness, type Harness } from './harness'
import { c, type ProviderFlavour } from './script'

const INSTRUCTIONS = 'Always answer in French.\n\nPer chat: be brief.'

describe('A11: custom instructions once in the request', () => {
  let h: Harness
  beforeAll(async () => { h = await makeHarness() })
  for (const f of ['lmstudio', 'openrouter', 'ollama', 'mtplx'] as ProviderFlavour[]) {
    it(f, async () => {
      const o = await h.runTurn({ id: 'A11', title: 'instructions', providers: [f], setup: { systemPrompt: INSTRUCTIONS },
        requests: [{ steps: [c('Bonjour.'), { t: 1, finish: 'stop' }], end: { kind: 'done' } }], expect: 'COMPLETE' }, f)
      const body = JSON.stringify(o.requests[0].body)
      expect(body.split('Always answer in French.').length - 1).toBe(1)
      expect(body.split('Per chat: be brief.').length - 1).toBe(1)
    })
  }
})
