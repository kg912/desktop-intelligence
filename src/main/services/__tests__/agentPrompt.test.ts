// H12 (specs/agent-harness-reliability.md 5.4; F10): agent turns get an agent prompt in place of the chat-minimalism sections.
import { describe, it, expect } from 'vitest'
import { AGENT_BLOCK, BASE_SYSTEM_PROMPT, CORE_SYSTEM_PROMPT, agentPrompt } from '../SystemPromptService'

const GONE = ['AGENT LOOP', 'FAILURE IS DEFINITIVE INFORMATION', 'MINIMUM TOOL PRINCIPLE', 'SUFFICIENCY CHECK', 'Never use shell access']

describe('agent prompt', () => {
  for (const [name, core] of [['CORE', CORE_SYSTEM_PROMPT], ['BASE', BASE_SYSTEM_PROMPT]] as const) {
    it(`${name}: the minimalism sections and the shell-discouraging paragraph are replaced by the agent block`, () => {
      const p = agentPrompt(core)
      for (const s of GONE) expect(core).toContain(s)
      for (const s of GONE) expect(p).not.toContain(s)
      expect(p).toContain(AGENT_BLOCK)
      expect(p).toContain('SECURITY RULES')
      expect(p).toContain('BUILT-IN EXECUTION CAPABILITIES')
      expect(p.length).toBeLessThan(core.length)
    })
  }

  it('the agent block says what 5.4 asks, in six short rules', () => {
    expect(AGENT_BLOCK).toMatch(/inspect/i)
    expect(AGENT_BLOCK).toMatch(/as many tool calls as the task needs/i)
    expect(AGENT_BLOCK).toMatch(/error/i)
    expect(AGENT_BLOCK).toMatch(/denial is final/i)
    expect(AGENT_BLOCK).toMatch(/verify/i)
    expect(AGENT_BLOCK).toMatch(/not done/i)
  })
})

import { makeHarness } from './faultHarness/harness'
import { c } from './faultHarness/script'

describe('the request body', () => {
  const answer = { steps: [c('ok', 5), { t: 5, finish: 'stop' as const }], end: { kind: 'done' as const } }
  const system = (o: { requests: Array<{ body: Record<string, unknown> }> }) => ((o.requests[0].body.messages as Array<{ role: string; content: string }>)[0]).content

  it('an agent turn (file tools offered) sends the agent block, not the minimalism sections', async () => {
    const h = await makeHarness()
    const o = await h.runTurn({ id: 'H12-on', title: 'fs', providers: ['openrouter'], setup: { fs: { '/Users/you/project/a.md': 'A' } }, requests: [answer], expect: 'COMPLETE' }, 'openrouter')
    expect(system(o)).toContain(AGENT_BLOCK)
    for (const s of GONE) expect(system(o)).not.toContain(s)
  })

  it('a tools-off turn keeps the chat prompt', async () => {
    const h = await makeHarness()
    const o = await h.runTurn({ id: 'H12-off', title: 'off', providers: ['openrouter'], requests: [answer], expect: 'COMPLETE' }, 'openrouter')
    expect(system(o)).toContain('AGENT LOOP')
    expect(system(o)).not.toContain(AGENT_BLOCK)
  })
})
