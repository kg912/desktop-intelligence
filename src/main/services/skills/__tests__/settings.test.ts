// SKILLS_SPEC_V2 §06: settings keys. Old settings files with retired keys load cleanly and the keys are not kept.
import { describe, it, expect } from 'vitest'
import { defaultSkillsSettings, sanitizeSkillsSettings } from '../../../../shared/skills'

describe('sanitizeSkillsSettings', () => {
  it('drops promptSplit, autoSelect, autoThreshold and bodyBudgetTokens from an old file', () => {
    const old = { enabled: true, promptSplit: true, autoSelect: false, autoThreshold: 0.5, bodyBudgetTokens: 900, indexMaxEntries: 12 }
    const s = sanitizeSkillsSettings(old)
    expect(s).toEqual({ ...defaultSkillsSettings(), indexMaxEntries: 12 })
    for (const k of ['promptSplit', 'autoSelect', 'autoThreshold', 'bodyBudgetTokens']) expect(k in s, k).toBe(false)
  })
})
