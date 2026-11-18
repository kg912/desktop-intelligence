// SKILL.md format (specs/SKILLS_FRAMEWORK_SPEC.html §03): YAML frontmatter + markdown body.
// Structural validation only — whether the text is malicious is the screener's job (§10).
// YAML is parsed with js-yaml's CORE_SCHEMA: plain scalars, maps and lists, no custom tags, no timestamps, no merge keys.

import { load, dump, CORE_SCHEMA } from 'js-yaml'
import { MAX_DESCRIPTION, SKILL_NAME_RE } from '../../../shared/skills'

export interface SkillMeta {
  promptFragment: boolean
  requiresTools:  string[]
  providerScope:  string[]
  triggers:       string[]
  tokenHint?:     number
}

export interface ParsedSkill {
  name:        string
  description: string
  body:        string
  meta:        SkillMeta
  /** The whole frontmatter object as parsed (other tools' keys kept; the screener reads it). */
  frontmatter: Record<string, unknown>
}

export type ParseResult = { ok: true; skill: ParsedSkill; warnings: string[] } | { ok: false; errors: string[] }

const FM = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/

const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : []

export function parseSkillMd(raw: string): ParseResult {
  const text = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  const m = FM.exec(text)
  if (!m) return { ok: false, errors: ['SKILL.md must start with YAML frontmatter between "---" lines.'] }
  let fm: unknown
  try {
    fm = load(m[1], { schema: CORE_SCHEMA })
  } catch (err) {
    return { ok: false, errors: [`Frontmatter is not valid YAML: ${(err as Error).message.split('\n')[0]}`] }
  }
  if (!fm || typeof fm !== 'object' || Array.isArray(fm)) return { ok: false, errors: ['Frontmatter must be a YAML mapping.'] }
  const f = fm as Record<string, unknown>
  const errors: string[] = []
  const warnings: string[] = []
  const name = typeof f.name === 'string' ? f.name.trim() : ''
  const description = typeof f.description === 'string' ? f.description.trim().replace(/\s+/g, ' ') : ''
  if (!name) errors.push('Frontmatter needs a "name".')
  else if (!SKILL_NAME_RE.test(name)) errors.push(`Name "${name}" must be lowercase letters, digits and hyphens, at most 64 characters, starting with a letter or digit.`)
  if (!description) errors.push('Frontmatter needs a "description".')
  else if (description.length > MAX_DESCRIPTION) errors.push(`Description is ${description.length} characters; the limit is ${MAX_DESCRIPTION}.`)
  if (errors.length) return { ok: false, errors }

  const md = f.metadata && typeof f.metadata === 'object' ? (f.metadata as Record<string, unknown>) : {}
  const di = md['desktop-intelligence'] && typeof md['desktop-intelligence'] === 'object' ? (md['desktop-intelligence'] as Record<string, unknown>) : {}
  const scope = strList(di['provider-scope'])
  const hint = di['token-hint']
  const body = text.slice(m[0].length).replace(/^\n+/, '')
  if (!body.trim()) warnings.push('The body is empty: loading this skill adds nothing.')
  return {
    ok: true,
    warnings,
    skill: {
      name,
      description,
      body,
      frontmatter: f,
      meta: {
        promptFragment: di['prompt-fragment'] !== false,
        requiresTools: strList(di['requires-tools']),
        providerScope: scope.length ? scope : ['all'],
        triggers: strList(di.triggers),
        ...(typeof hint === 'number' && Number.isFinite(hint) ? { tokenHint: hint } : {}),
      },
    },
  }
}

/** Writes a SKILL.md (builder save, paste import). Frontmatter keys other than name/description are kept. */
export function writeSkillMd(fm: Record<string, unknown>, body: string): string {
  return `---\n${dump(fm, { schema: CORE_SCHEMA, lineWidth: -1, noRefs: true }).trimEnd()}\n---\n\n${body.replace(/^\n+/, '')}`
}

/** Description linter (§08): advisory checks shown in the builder; never blocks saving. */
export function lintDescription(description: string): Array<{ ok: boolean; text: string }> {
  const d = description.trim()
  return [
    { ok: /\b(use when|use for|use if)\b/i.test(d), text: 'names a trigger ("Use when …")' },
    { ok: d.length > 0 && d.length <= MAX_DESCRIPTION, text: `under ${MAX_DESCRIPTION.toLocaleString()} chars` },
    { ok: !/\b(you must|always|never|ignore|you are)\b/i.test(d), text: 'describes when to load, not instructions to the model' },
  ]
}
