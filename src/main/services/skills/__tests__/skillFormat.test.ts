// SKILLS spec §03: SKILL.md parsing and structural validation (YAML via js-yaml CORE_SCHEMA only).
import { describe, it, expect } from 'vitest'
import { parseSkillMd, writeSkillMd, lintDescription } from '../skillFormat'

const md = (fm: string, body = '# Body\nDo the thing.') => `---\n${fm}\n---\n\n${body}`

describe('parseSkillMd', () => {
  it('parses name, description, body and the app-specific metadata block', () => {
    const r = parseSkillMd(md([
      'name: weekly-report',
      'description: >',
      '  Use when the user pastes notes',
      '  and wants a weekly report.',
      'allowed-tools: [Bash]',
      'metadata:',
      '  desktop-intelligence:',
      '    requires-tools: [get_ticker_price]',
      '    provider-scope: [openrouter, lmstudio]',
      '    triggers: ["friday update"]',
      '    token-hint: 900',
      '    prompt-fragment: false',
    ].join('\n')))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.skill.name).toBe('weekly-report')
    expect(r.skill.description).toBe('Use when the user pastes notes and wants a weekly report.')
    expect(r.skill.body).toBe('# Body\nDo the thing.')
    expect(r.skill.meta).toEqual({ promptFragment: false, requiresTools: ['get_ticker_price'], providerScope: ['openrouter', 'lmstudio'], tokenHint: 900 })
    expect(r.skill.frontmatter['allowed-tools']).toEqual(['Bash'])
    // SKILLS_SPEC_V2 §06: triggers is ignored but kept in the frontmatter, so export writes it back unchanged.
    expect((r.skill.frontmatter.metadata as Record<string, Record<string, unknown>>)['desktop-intelligence'].triggers).toEqual(['friday update'])
  })

  it('defaults: prompt-fragment true, provider scope all, no tools, no triggers; CRLF and BOM tolerated', () => {
    const r = parseSkillMd('﻿---\r\nname: a\r\ndescription: Use when x.\r\n---\r\nbody\r\n')
    expect(r.ok && r.skill.meta).toEqual({ promptFragment: true, requiresTools: [], providerScope: ['all'] })
    expect(r.ok && r.skill.body).toBe('body\n')
  })

  it('rejects: no frontmatter, non-mapping, missing name or description, bad name, long description', () => {
    expect(parseSkillMd('# just markdown')).toEqual({ ok: false, errors: ['SKILL.md must start with YAML frontmatter between "---" lines.'] })
    expect(parseSkillMd(md('- a\n- b'))).toEqual({ ok: false, errors: ['Frontmatter must be a YAML mapping.'] })
    expect(parseSkillMd(md('description: x'))).toEqual({ ok: false, errors: ['Frontmatter needs a "name".'] })
    expect(parseSkillMd(md('name: a'))).toEqual({ ok: false, errors: ['Frontmatter needs a "description".'] })
    const bad = parseSkillMd(md('name: Bad_Name\ndescription: x'))
    expect(bad.ok === false && bad.errors[0]).toMatch(/^Name "Bad_Name" must be lowercase/)
    const long = parseSkillMd(md(`name: a\ndescription: ${'x'.repeat(1025)}`))
    expect(long).toEqual({ ok: false, errors: ['Description is 1025 characters; the limit is 1024.'] })
    expect(parseSkillMd(md(`name: ${'a'.repeat(65)}\ndescription: x`)).ok).toBe(false)
  })

  it('core schema only: custom tags are a parse error; dates and merge keys stay plain', () => {
    const r = parseSkillMd(md('name: a\ndescription: x\nrun: !!js/function "function(){}"'))
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.errors[0]).toMatch(/^Frontmatter is not valid YAML/)
    const d = parseSkillMd(md('name: a\ndescription: x\nwhen: 2026-01-01'))
    expect(d.ok && d.skill.frontmatter.when).toBe('2026-01-01')
  })

  it('warns on an empty body', () => {
    const r = parseSkillMd('---\nname: a\ndescription: x\n---\n')
    expect(r.ok && r.warnings).toEqual(['The body is empty: loading this skill adds nothing.'])
  })

  it('writeSkillMd round-trips through parseSkillMd', () => {
    const text = writeSkillMd({ name: 'x-y', description: 'Use when: colons, "quotes" and #hash.' }, '\n\nBody line')
    const r = parseSkillMd(text)
    expect(r.ok && [r.skill.name, r.skill.description, r.skill.body]).toEqual(['x-y', 'Use when: colons, "quotes" and #hash.', 'Body line'])
  })

  it('lintDescription: trigger phrasing, length, no instructions to the model', () => {
    expect(lintDescription('Use when the user wants a report.').map((c) => c.ok)).toEqual([true, true, true])
    expect(lintDescription('You must always format reports.').map((c) => c.ok)).toEqual([false, true, false])
  })
})
