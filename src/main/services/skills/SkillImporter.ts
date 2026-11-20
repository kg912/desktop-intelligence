// Importing third-party skills (SKILLS spec §07): fetch → quarantine → validate → (screen, Phase 4) → review →
// install DISABLED. Sources: a folder, a .zip, a GitHub URL (repo or sub-folder, pinned to a commit SHA), or a pasted
// SKILL.md. Everything lands in a staging folder first and is copied into the live skills folder only on commit.
// Imported content is data: nothing here executes or interprets it beyond parsing the frontmatter.

import { randomUUID } from 'crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { dirname, join, relative, sep } from 'path'
import { load, CORE_SCHEMA } from 'js-yaml'
import { parseSkillMd, writeSkillMd } from './skillFormat'
import { classifyFile, type SkillService } from './SkillService'
import { readZip, safeEntryPath, ZipError, ZIP_LIMITS } from './zip'
import { compose, runRules, rulesTier, type ScanFile } from './screener'
import type { SkillSummary } from '../../../shared/skills'

export type ImportSource =
  | { kind: 'folder'; path: string }
  | { kind: 'zip'; path: string }
  | { kind: 'paste'; text: string }
  | { kind: 'github'; url: string }

import type { SkillImportCandidate as ImportCandidate, SkillImportPreview as ImportPreview, SkillImportChoice as ImportChoice } from '../../../shared/skills'
export type { ImportCandidate, ImportPreview, ImportChoice }

type OwnFile = { rel: string; data: Buffer; mode: number }
interface Staged { byDir: Map<string, OwnFile[]>; preview: ImportPreview }

export interface GithubRef { owner: string; repo: string; ref?: string; path: string }

/** github.com/owner/repo[/tree|blob/ref[/path]] → parts; null when it is not a GitHub repository URL. */
export function parseGithubUrl(raw: string): GithubRef | null {
  let u: URL
  try { u = new URL(/^https?:\/\//.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`) } catch { return null }
  if (u.protocol !== 'https:' || (u.hostname !== 'github.com' && u.hostname !== 'www.github.com')) return null
  const parts = u.pathname.split('/').filter(Boolean)
  if (parts.length < 2) return null
  const [owner, repoRaw, mode, ref, ...rest] = parts
  const repo = repoRaw.replace(/\.git$/, '')
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return null
  if (mode && mode !== 'tree' && mode !== 'blob') return null
  let path = rest.join('/')
  if (mode === 'blob' && /(^|\/)SKILL\.md$/.test(path)) path = path.replace(/\/?SKILL\.md$/, '')
  return { owner, repo, ...(ref ? { ref } : {}), path }
}

export const githubSourceUrl = (g: GithubRef & { ref: string }): string =>
  `https://github.com/${g.owner}/${g.repo}/tree/${g.ref}${g.path ? `/${g.path}` : ''}`

const MAX_DOWNLOAD = 100 * 1024 * 1024
const PRELOAD_LINE = /^\s*!\s*`[^`]+`.*$/gm
const BYPASS_KEY = /^(permissionMode|permission-mode|allowed-tools|allowedTools|sandbox_permissions|dangerously.*|bypass.*|skip-permissions)$/i

/**
 * "Neutralise on import" (§10 hardening): pre-load execution lines and permission-bypass frontmatter keys are
 * stripped from the stored copy, so they cannot take effect if this app, or another tool pointed at the same folder,
 * loads the skill. The original is kept in quarantine for review. Returns null when there is nothing to strip.
 */
export function neutralise(skillMd: string): { text: string; removed: string[] } | null {
  const text = skillMd.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const m = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)
  if (!m) return null
  const removed: string[] = []
  let fm: Record<string, unknown>
  try { fm = load(m[1], { schema: CORE_SCHEMA }) as Record<string, unknown> } catch { return null }
  for (const k of Object.keys(fm ?? {})) if (BYPASS_KEY.test(k)) { removed.push(`frontmatter key "${k}"`); delete fm[k] }
  const body = text.slice(m[0].length).replace(PRELOAD_LINE, (line) => { removed.push(`pre-load command: ${line.trim().slice(0, 80)}`); return '[removed by Desktop Intelligence: pre-load command]' })
  return removed.length ? { text: writeSkillMd(fm, body), removed } : null
}

/** Scan input from in-memory files (import preview and the originals at commit). */
const toScan = (files: Array<{ rel: string; data: Buffer; mode: number }>): ScanFile[] => files.map((f) => {
  const kind = classifyFile(f.rel, f.data, f.mode)
  return { path: f.rel, kind, text: kind === 'binary' ? null : f.data.toString('utf8') }
})

export class SkillImporter {
  private staged = new Map<string, Staged>()

  constructor(private d: {
    svc: SkillService
    stagingDir: string
    /** Untouched copies of SKILL.md files that were neutralised on import (for review). */
    originalsDir?: string
    fetch?: typeof fetch
    /** Runs the screener after install with the ORIGINAL files (before neutralising). */
    onInstalled?: (slug: string, originals: ScanFile[]) => void
  }) {
    rmSync(d.stagingDir, { recursive: true, force: true }) // quarantine from a previous run is never reused
  }

  private get fetch(): typeof fetch { return this.d.fetch ?? globalThis.fetch }

  // ── Fetch ────────────────────────────────────────────────────────────────────────────────────────────────────

  private readFolderSafe(root: string): Array<{ path: string; data: Buffer; mode: number }> {
    const out: Array<{ path: string; data: Buffer; mode: number }> = []
    let total = 0
    const walk = (d: string): void => {
      for (const name of readdirSync(d).sort()) {
        if (name === '.git' || name === '.DS_Store') continue
        const full = join(d, name)
        const st = lstatSync(full)
        const rel = relative(root, full).split(sep).join('/')
        if (st.isSymbolicLink()) throw new ZipError(`"${rel}" is a symbolic link; links are not imported`)
        if (st.isDirectory()) { walk(full); continue }
        if (!st.isFile()) continue
        if (out.length >= ZIP_LIMITS.maxEntries) throw new ZipError(`Too many files in folder (over ${ZIP_LIMITS.maxEntries})`)
        if (st.size > ZIP_LIMITS.maxEntryBytes) throw new ZipError(`"${rel}" is too large (${st.size.toLocaleString()} bytes)`)
        total += st.size
        if (total > ZIP_LIMITS.maxTotalBytes) throw new ZipError(`Folder is too large (over ${ZIP_LIMITS.maxTotalBytes.toLocaleString()} bytes)`)
        out.push({ path: rel, data: readFileSync(full), mode: st.mode })
      }
    }
    walk(root)
    return out
  }

  private async github(url: string): Promise<{ files: Array<{ path: string; data: Buffer; mode: number }>; ref: string; sha: string; g: GithubRef }> {
    const g = parseGithubUrl(url)
    if (!g) throw new Error('Not a GitHub repository URL (expected https://github.com/owner/repo, optionally /tree/<ref>/<folder>)')
    const headers = { 'User-Agent': 'desktop-intelligence-skills', Accept: 'application/vnd.github+json' }
    let ref = g.ref
    if (!ref) {
      const r = await this.fetch(`https://api.github.com/repos/${g.owner}/${g.repo}`, { headers })
      if (!r.ok) throw new Error(`GitHub: repository not found or not accessible (${r.status})`)
      ref = String(((await r.json()) as { default_branch?: string }).default_branch ?? 'main')
    }
    const sha = await this.latestSha({ ...g, ref })
    const z = await this.fetch(`https://codeload.github.com/${g.owner}/${g.repo}/zip/${sha}`, { headers: { 'User-Agent': headers['User-Agent'] } })
    if (!z.ok) throw new Error(`GitHub: download failed (${z.status})`)
    const len = Number(z.headers.get('content-length') ?? 0)
    if (len > MAX_DOWNLOAD) throw new Error('GitHub: repository archive is too large')
    const buf = Buffer.from(await z.arrayBuffer())
    if (buf.length > MAX_DOWNLOAD) throw new Error('GitHub: repository archive is too large')
    // codeload archives have one top folder "<repo>-<sha>/"; keep only the requested sub-folder.
    const prefix = (top: string) => (g.path ? `${top}/${g.path}/` : `${top}/`)
    let top = ''
    const entries = readZip(buf, ZIP_LIMITS, (p) => {
      if (!top) top = p.split('/')[0]
      return p.startsWith(prefix(top))
    })
    const files = entries.map((e) => ({ path: e.path.slice(prefix(top).length), data: e.data, mode: e.mode }))
    if (!files.length) throw new Error(`GitHub: no files under "${g.path || '/'}" at ${sha.slice(0, 7)}`)
    return { files, ref, sha, g }
  }

  /** The commit SHA a branch, tag or SHA points to now. */
  async latestSha(g: GithubRef & { ref: string }): Promise<string> {
    const r = await this.fetch(`https://api.github.com/repos/${g.owner}/${g.repo}/commits/${encodeURIComponent(g.ref)}`,
      { headers: { 'User-Agent': 'desktop-intelligence-skills', Accept: 'application/vnd.github.sha' } })
    if (!r.ok) throw new Error(`GitHub: "${g.ref}" not found (${r.status})`)
    const sha = (await r.text()).trim()
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('GitHub: unexpected commit response')
    return sha
  }

  // ── Quarantine + validate ────────────────────────────────────────────────────────────────────────────────────

  async preview(src: ImportSource): Promise<ImportPreview> {
    let files: Array<{ path: string; data: Buffer; mode: number }>
    const source: ImportPreview['source'] = { kind: src.kind, label: '' }
    if (src.kind === 'paste') {
      files = [{ path: 'SKILL.md', data: Buffer.from(src.text, 'utf8'), mode: 0o100644 }]
      source.label = 'pasted SKILL.md'
    } else if (src.kind === 'folder') {
      files = this.readFolderSafe(src.path)
      source.label = src.path.split(/[\\/]/).filter(Boolean).pop() ?? 'folder'
    } else if (src.kind === 'zip') {
      files = readZip(readFileSync(src.path)).map((e) => ({ path: e.path, data: e.data, mode: e.mode }))
      source.label = src.path.split(/[\\/]/).pop() ?? 'archive.zip'
    } else {
      const gh = await this.github(src.url)
      files = gh.files
      source.url = githubSourceUrl({ ...gh.g, ref: gh.ref })
      source.ref = gh.sha
      source.label = `${gh.g.owner}/${gh.g.repo}${gh.g.path ? `/${gh.g.path}` : ''} @ ${gh.sha.slice(0, 7)}`
    }
    for (const f of files) f.path = safeEntryPath(f.path)

    // One skill per folder holding a SKILL.md; each file belongs to the deepest such folder above it.
    const dirs = files.filter((f) => f.path === 'SKILL.md' || f.path.endsWith('/SKILL.md')).map((f) => (f.path === 'SKILL.md' ? '' : f.path.slice(0, -'/SKILL.md'.length)))
    if (!dirs.length) throw new Error('No SKILL.md found. A skill is a folder with a SKILL.md file at its top.')
    const owner = (p: string) => dirs.filter((d) => d === '' || p.startsWith(d + '/')).sort((a, b) => b.length - a.length)[0]
    const existing = new Map(this.d.svc.list().map((s) => [s.slug, s]))
    const byDir = new Map<string, OwnFile[]>()
    const skills: ImportCandidate[] = dirs.sort().map((dir) => {
      const own = files.filter((f) => owner(f.path) === dir).map((f) => ({ rel: dir ? f.path.slice(dir.length + 1) : f.path, data: f.data, mode: f.mode }))
      byDir.set(dir, own)
      const md = own.find((f) => f.rel === 'SKILL.md')!
      const parsed = parseSkillMd(md.data.toString('utf8'))
      const name = parsed.ok ? parsed.skill.name : (dir.split('/').pop() || '(unnamed)')
      const hit = existing.get(name)
      const rules = runRules(toScan(own))
      const neu = parsed.ok ? neutralise(md.data.toString('utf8')) : null
      const fileList = own.map((f) => ({ path: f.rel, bytes: f.data.length, kind: classifyFile(f.rel, f.data, f.mode) }))
      // Import review (SKILL_SCREENER_SPEC §08): the same coverage and risk components, rules only; Jev and LLM not run.
      const c = compose({ files: fileList, rules })
      return {
        dir, name,
        description: parsed.ok ? parsed.skill.description : '',
        files: fileList,
        review: { contentHash: '', layers: {}, ...c },
        errors: parsed.ok ? [] : parsed.errors,
        warnings: parsed.ok ? parsed.warnings : [],
        collision: !!hit,
        collisionBuiltin: hit?.origin === 'builtin',
        ruleTier: rulesTier(rules.findings),
        ruleFindings: rules.findings.map((f) => ({ title: f.title, file: f.file, line: f.line, severity: f.severity })),
        ...(neu ? { neutralised: neu.removed } : {}),
      }
    })

    const importId = randomUUID()
    const stage = join(this.d.stagingDir, importId)
    for (const f of files) {
      const to = join(stage, ...f.path.split('/'))
      mkdirSync(dirname(to), { recursive: true })
      writeFileSync(to, f.data, { mode: f.mode & 0o111 ? 0o755 : 0o644 })
    }
    const preview: ImportPreview = { importId, source, skills }
    this.staged.set(importId, { byDir, preview })
    return preview
  }

  cancel(importId: string): void {
    this.staged.delete(importId)
    rmSync(join(this.d.stagingDir, importId), { recursive: true, force: true })
  }

  private freeName(base: string): string {
    const taken = new Set(this.d.svc.list().map((s) => s.slug))
    for (let i = 2; ; i++) {
      const n = `${base.slice(0, 60)}-${i}`
      if (!taken.has(n)) return n
    }
  }

  /** Installs the chosen candidates, disabled, then drops the quarantine. Invalid candidates are never installed. */
  commit(importId: string, choices: Record<string, ImportChoice>): SkillSummary[] {
    const st = this.staged.get(importId)
    if (!st) throw new Error('This import has expired; start it again')
    const installed: SkillSummary[] = []
    try {
      for (const c of st.preview.skills) {
        const choice = choices[c.dir] ?? (c.collision ? 'skip' : 'install')
        if (choice === 'skip' || c.errors.length) continue
        if (c.collision && choice === 'install') throw new Error(`"${c.name}" already exists: choose replace, keep both or skip`)
        if (choice === 'replace' && c.collisionBuiltin) throw new Error(`"${c.name}" is built in and cannot be replaced; keep both instead`)
        if (choice === 'replace') this.d.svc.remove(c.name)
        const id = randomUUID()
        const to = this.d.svc.folderOf(id)
        for (const f of st.byDir.get(c.dir) ?? []) { // only this skill's own files, never a nested skill's
          const dest = join(to, ...f.rel.split('/'))
          mkdirSync(dirname(dest), { recursive: true })
          writeFileSync(dest, f.data, { mode: f.mode & 0o111 ? 0o755 : 0o644 })
        }
        const neu = neutralise((st.byDir.get(c.dir) ?? []).find((f) => f.rel === 'SKILL.md')!.data.toString('utf8'))
        if (neu) {
          writeFileSync(join(to, 'SKILL.md'), neu.text)
          if (this.d.originalsDir) {
            mkdirSync(join(this.d.originalsDir, id), { recursive: true })
            writeFileSync(join(this.d.originalsDir, id, 'SKILL.md'), (st.byDir.get(c.dir) ?? []).find((f) => f.rel === 'SKILL.md')!.data)
          }
        }
        if (choice === 'rename') {
          const p = join(to, 'SKILL.md')
          const text = readFileSync(p, 'utf8').replace(/^﻿/, '').replace(/\r\n?/g, '\n')
          const m = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)!
          const fm = load(m[1], { schema: CORE_SCHEMA }) as Record<string, unknown>
          writeFileSync(p, writeSkillMd({ ...fm, name: this.freeName(c.name) }, text.slice(m[0].length)))
        }
        try {
          const s = this.d.svc.install(id, 'imported', { enabled: false, sourceUrl: st.preview.source.url, sourceRef: st.preview.source.ref })
          installed.push(s)
          this.d.onInstalled?.(s.slug, toScan(st.byDir.get(c.dir) ?? []))
        } catch (err) {
          rmSync(to, { recursive: true, force: true })
          throw err
        }
      }
    } finally {
      this.cancel(importId)
    }
    return installed
  }

  /** "Check for update" for a GitHub-sourced skill: compares the pinned SHA with the ref's current one. */
  async checkUpdate(slug: string): Promise<{ updateAvailable: boolean; currentRef: string; latestRef: string; url: string }> {
    const s = this.d.svc.get(slug)
    if (!s?.sourceUrl || !s.sourceRef) throw new Error('This skill was not imported from GitHub')
    const g = parseGithubUrl(s.sourceUrl)
    if (!g?.ref) throw new Error('The stored source URL is not a GitHub tree URL')
    const latest = await this.latestSha({ ...g, ref: g.ref })
    return { updateAvailable: latest !== s.sourceRef, currentRef: s.sourceRef, latestRef: latest, url: s.sourceUrl }
  }

  /** Whether an import is still staged (tests, IPC guard). */
  has(importId: string): boolean { return this.staged.has(importId) && existsSync(join(this.d.stagingDir, importId)) }
}
