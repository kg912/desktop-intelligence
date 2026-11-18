// Skill builder drafts (SKILLS spec §08). The draft area is the only place the model can write to (through the
// save_skill_draft tool, offered only while the skill-builder skill is loaded). Drafts are never loadable: a person
// publishes one from the editor, which validates it, installs it (rules screening runs), and leaves enabling to them.

import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { MAX_DESCRIPTION, SKILL_NAME_RE, type SkillDraft } from '../../../shared/skills'
import { parseSkillMd, writeSkillMd, lintDescription } from './skillFormat'
import { wrapBody, type SkillService } from './SkillService'
import { writeZip } from './zip'

export const MAX_DRAFT_BODY = 64 * 1024

export const SAVE_SKILL_DRAFT_TOOL_NAME = 'save_skill_draft'
export const SAVE_SKILL_DRAFT_TOOL = {
  type: 'function' as const,
  function: {
    name: SAVE_SKILL_DRAFT_TOOL_NAME,
    description: 'Save a skill DRAFT for the user to review in Settings → Skills. It cannot publish or enable anything.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'lowercase-with-hyphens, at most 64 characters' },
        description: { type: 'string', description: 'When to load the skill, starting "Use when …" (at most 1,024 characters)' },
        body: { type: 'string', description: 'The markdown instructions of the skill' },
      },
      required: ['name', 'description', 'body'],
    },
  },
}

export interface DraftCheck {
  errors: string[]
  lint: Array<{ ok: boolean; text: string }>
  indexTokens: number
  bodyTokens: number
  /** The exact text a turn would inject when this skill loads. */
  injected: string
}

export class SkillDrafts {
  constructor(private d: { dir: string; svc: SkillService; countTokens: (t: string) => number; now?: () => number }) {
    mkdirSync(d.dir, { recursive: true })
  }

  private now(): number { return (this.d.now ?? Date.now)() }
  private file(id: string): string {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid draft id')
    return join(this.d.dir, `${id}.json`)
  }

  list(): SkillDraft[] {
    return readdirSync(this.d.dir).filter((f) => f.endsWith('.json'))
      .map((f) => { try { return JSON.parse(readFileSync(join(this.d.dir, f), 'utf8')) as SkillDraft } catch { return null } })
      .filter((x): x is SkillDraft => !!x)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  get(id: string): SkillDraft | null {
    const p = this.file(id)
    return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as SkillDraft) : null
  }

  /** Saves (creates when no id). Size-capped; content is stored as given and validated on check/publish. */
  save(input: { id?: string; name: string; description: string; body: string; fromSlug?: string; author: 'user' | 'model' }): SkillDraft {
    const body = String(input.body ?? '')
    if (Buffer.byteLength(body) > MAX_DRAFT_BODY) throw new Error(`The body is over ${MAX_DRAFT_BODY / 1024} KB`)
    const prev = input.id ? this.get(input.id) : null
    const draft: SkillDraft = {
      id: prev?.id ?? randomUUID(),
      name: String(input.name ?? '').trim().slice(0, 64),
      description: String(input.description ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION + 200),
      body,
      ...(input.fromSlug ?? prev?.fromSlug ? { fromSlug: input.fromSlug ?? prev?.fromSlug } : {}),
      author: input.author,
      updatedAt: this.now(),
    }
    writeFileSync(this.file(draft.id), JSON.stringify(draft, null, 2))
    return draft
  }

  remove(id: string): void { rmSync(this.file(id), { force: true }) }

  skillMd(d: Pick<SkillDraft, 'name' | 'description' | 'body'>): string {
    return writeSkillMd({ name: d.name, description: d.description }, d.body)
  }

  /** Validation, the description linter, exact token counts and the injected text (the editor's live meter). */
  check(d: Pick<SkillDraft, 'name' | 'description' | 'body'> & { fromSlug?: string }): DraftCheck {
    const errors: string[] = []
    if (!SKILL_NAME_RE.test(d.name)) errors.push('Name: lowercase letters, digits and hyphens, at most 64 characters.')
    else {
      const clash = this.d.svc.get(d.name)
      if (clash && clash.slug !== d.fromSlug) errors.push(`A skill named "${d.name}" already exists.`)
    }
    if (!d.description.trim()) errors.push('Add a description: it decides when the skill loads.')
    if (d.description.length > MAX_DESCRIPTION) errors.push(`Description is ${d.description.length} characters; the limit is ${MAX_DESCRIPTION}.`)
    if (errors.length === 0) {
      const p = parseSkillMd(this.skillMd(d))
      if (!p.ok) errors.push(...p.errors)
    }
    const injected = wrapBody(d.name || 'untitled', d.body)
    return {
      errors,
      lint: lintDescription(d.description),
      indexTokens: this.d.countTokens(`- ${d.name}: ${d.description}`),
      bodyTokens: this.d.countTokens(injected),
      injected,
    }
  }

  /**
   * Publishes a draft (a person's click, never the model's): a new skill, or the edited skill it came from
   * (created or imported; built-ins are duplicate-to-edit only). Returns the installed skill id. Enabling is left
   * to the caller (the user), so a skill never enables itself.
   */
  publish(id: string): { skillId: string; existed: boolean } {
    const d = this.get(id)
    if (!d) throw new Error('This draft no longer exists')
    const c = this.check(d)
    if (c.errors.length) throw new Error(c.errors.join(' '))
    const from = d.fromSlug ? this.d.svc.get(d.fromSlug) : null
    const editing = from && from.origin !== 'builtin' ? from : null
    const skillId = editing?.id ?? randomUUID()
    const folder = this.d.svc.folderOf(skillId)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'SKILL.md'), this.skillMd(d))
    this.d.svc.install(skillId, editing ? (editing.origin as 'created' | 'imported') : 'created', { enabled: editing ? editing.enabled : false })
    this.remove(id)
    return { skillId, existed: !!editing }
  }

  /** A draft copy of an installed skill (duplicate-to-edit for built-ins; "Edit" for created/imported). */
  fromSkill(slug: string, mode: 'edit' | 'duplicate'): SkillDraft {
    const s = this.d.svc.get(slug)
    if (!s) throw new Error('No such skill')
    if (mode === 'edit' && s.origin === 'builtin') throw new Error('Built-in skills are duplicate-to-edit only')
    const p = parseSkillMd(this.d.svc.fileText(slug, 'SKILL.md') ?? '')
    if (!p.ok) throw new Error('SKILL.md is invalid')
    let name = s.slug
    if (mode === 'duplicate') for (let i = 1; ; i++) { name = `${s.slug}-copy${i > 1 ? `-${i}` : ''}`.slice(0, 64); if (!this.d.svc.get(name)) break }
    return this.save({ name, description: p.skill.description, body: p.skill.body, ...(mode === 'edit' ? { fromSlug: s.slug } : {}), author: 'user' })
  }

  /** Zip in the same folder layout (<name>/SKILL.md …) so other tools can import it (§08 export). */
  exportZip(slug: string): { name: string; zip: Buffer } {
    const s = this.d.svc.get(slug)
    if (!s) throw new Error('No such skill')
    const files = this.d.svc.files(slug).filter((f) => f.kind !== 'binary' || s.origin !== 'builtin').map((f) => ({
      path: `${s.slug}/${f.path}`,
      data: s.origin === 'builtin' ? Buffer.from(this.d.svc.fileText(slug, f.path) ?? '') : readFileSync(join(this.d.svc.folderOf(s.id), ...f.path.split('/'))),
      mode: f.kind === 'script' ? 0o100755 : 0o100644,
    }))
    return { name: `${s.slug}.zip`, zip: writeZip(files) }
  }
}
