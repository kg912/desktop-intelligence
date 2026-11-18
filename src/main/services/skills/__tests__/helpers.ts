// Test helpers: a SkillService on an in-memory DB and a temp skills folder (no Electron).
import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { applySkillsMigration } from '../skillsSchema'
import { SkillService } from '../SkillService'
import { defaultSkillsSettings, type SkillsSettings } from '../../../../shared/skills'

export const tok = (t: string): number => Math.ceil(t.length / 4)

export interface TestSkills {
  db: Database.Database
  dir: string
  settings: SkillsSettings
  svc: SkillService
  add: (name: string, body?: string, opts?: { origin?: 'created' | 'imported'; enabled?: boolean; fm?: string; files?: Record<string, string> }) => ReturnType<SkillService['install']>
  changed: { n: number }
}

export function makeService(over: Partial<SkillsSettings> = {}): TestSkills {
  const db: Database.Database = new Database(':memory:')
  applySkillsMigration(db)
  const dir = mkdtempSync(join(tmpdir(), 'di-skills-'))
  const settings: SkillsSettings = { ...defaultSkillsSettings(), ...over }
  let t = 1_000
  const changed = { n: 0 }
  const svc = new SkillService({ db, dir, settings: () => settings, countTokens: tok, now: () => ++t, onChanged: () => { changed.n++ } })
  /** Writes a folder skill and installs it. */
  const add = (name: string, body = `Steps for ${name}.`, opts: { origin?: 'created' | 'imported'; enabled?: boolean; fm?: string; files?: Record<string, string> } = {}) => {
    const id = `id-${name}`
    const folder = join(dir, id)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: Use when ${name} is needed.\n${opts.fm ?? ''}---\n\n${body}\n`)
    for (const [p, c] of Object.entries(opts.files ?? {})) { mkdirSync(dirname(join(folder, p)), { recursive: true }); writeFileSync(join(folder, p), c) }
    return svc.install(id, opts.origin ?? 'created', { enabled: opts.enabled ?? true })
  }
  return { db, dir, settings, svc, add, changed }
}

/** Switches every built-in off, so a test sees only its own skills (built-ins are indexed by default since SKILLS_SPEC_V2). */
export function builtinsOff(svc: SkillService): void {
  for (const s of svc.list()) if (s.origin === 'builtin') svc.setEnabled(s.slug, false)
}
