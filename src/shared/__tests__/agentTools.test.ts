// specs/agent-parity-part-2.md 3.1: agent tool settings (project context, web_fetch), on by default.
import { describe, it, expect } from 'vitest'
import { sanitizeAgentToolsSettings, defaultAgentToolsSettings } from '../agentTools'

describe('sanitizeAgentToolsSettings', () => {
  it('defaults both on', () => {
    expect(defaultAgentToolsSettings()).toEqual({ projectContext: true, webFetch: true })
    expect(sanitizeAgentToolsSettings(undefined)).toEqual({ projectContext: true, webFetch: true })
    expect(sanitizeAgentToolsSettings('x')).toEqual({ projectContext: true, webFetch: true })
  })

  it('only an explicit false turns a setting off; unknown keys are dropped', () => {
    expect(sanitizeAgentToolsSettings({ projectContext: false, webFetch: 0, shell: true })).toEqual({ projectContext: false, webFetch: true })
    expect(sanitizeAgentToolsSettings({ webFetch: false })).toEqual({ projectContext: true, webFetch: false })
  })
})
