import { useState } from 'react'
import { RiskBar } from './RiskBar'
import { CoverageTable } from './CoverageTable'
import { X } from 'lucide-react'
import type { SkillImportChoice, SkillImportPreview } from '../../../../shared/skills'

/**
 * Import a third-party skill (SKILLS spec §07): folder, .zip, GitHub URL or pasted SKILL.md → quarantine and
 * validation in main → this review → install DISABLED. Folder and zip paths come from main's native picker.
 */
type Kind = 'folder' | 'zip' | 'github' | 'paste'
const KINDS: Array<[Kind, string]> = [['folder', 'Folder'], ['zip', '.zip'], ['github', 'GitHub URL'], ['paste', 'Paste SKILL.md']]
const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')

export function SkillImportDialog({ onClose, initialUrl }: { onClose: () => void; initialUrl?: string }) {
  const [kind, setKind] = useState<Kind>(initialUrl ? 'github' : 'folder')
  const [url, setUrl] = useState(initialUrl ?? '')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<SkillImportPreview | null>(null)
  const [choices, setChoices] = useState<Record<string, SkillImportChoice>>({})
  const [done, setDone] = useState<string[] | null>(null)

  const run = async (src: Parameters<typeof window.api.skillsImportPreview>[0]) => {
    setBusy(true); setError(null)
    try {
      const p = await window.api.skillsImportPreview(src)
      if (p) {
        setPreview(p)
        setChoices(Object.fromEntries(p.skills.map((s) => [s.dir, s.errors.length ? 'skip' : s.collision ? (s.collisionBuiltin ? 'rename' : 'skip') : 'install'])))
      }
    } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  const close = () => { if (preview && !done) void window.api.skillsImportCancel(preview.importId); onClose() }
  const install = async () => {
    if (!preview) return
    setBusy(true); setError(null)
    try { setDone((await window.api.skillsImportCommit(preview.importId, choices)).map((s) => s.slug)) }
    catch (e) { setError(errText(e)); setPreview(null) } finally { setBusy(false) }
  }
  const count = preview ? preview.skills.filter((s) => (choices[s.dir] ?? 'skip') !== 'skip').length : 0

  return (
    <div className="skp-modal" role="dialog" aria-modal="true" aria-label="Import skills" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="skp-modal-card">
        <div className="skp-modal-hd"><span>Import skills</span><button aria-label="Close" onClick={close}><X size={14} /></button></div>
        {done ? (
          <div className="skp-pad">
            <p className="skp-desc">{done.length ? `Installed ${done.join(', ')}, turned off. Review each one and switch it on in the list.` : 'Nothing was installed.'}</p>
            <div className="skp-btns"><button className="skp-btn skp-btn-red" onClick={onClose}>Done</button></div>
          </div>
        ) : !preview ? (
          <div className="skp-pad">
            <div className="skp-seg skp-seg-wide" role="tablist">
              {KINDS.map(([k, label]) => <button key={k} role="tab" aria-selected={kind === k} className={kind === k ? 'skp-on' : ''} onClick={() => setKind(k)}>{label}</button>)}
            </div>
            {kind === 'folder' && <p className="skp-hint">Choose a folder that contains a SKILL.md (or several skill folders).</p>}
            {kind === 'zip' && <p className="skp-hint">Choose a .zip with one or more skill folders. Links, encrypted files and oversized archives are refused.</p>}
            {kind === 'github' && (
              <>
                <p className="skp-hint">A repository or folder, e.g. https://github.com/owner/repo/tree/main/skills/name. The current commit is pinned.</p>
                <input className="skp-input" placeholder="https://github.com/owner/repo" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="GitHub URL" />
              </>
            )}
            {kind === 'paste' && <textarea className="skp-input skp-paste" placeholder={'---\nname: my-skill\ndescription: Use when …\n---\n\n# Instructions'} value={text} onChange={(e) => setText(e.target.value)} aria-label="SKILL.md text" />}
            {error && <div className="skp-error" role="alert">{error}</div>}
            <div className="skp-btns skp-mt">
              <button className="skp-btn" onClick={close}>Cancel</button>
              <button className="skp-btn skp-btn-red" disabled={busy || (kind === 'github' && !url.trim()) || (kind === 'paste' && !text.trim())}
                onClick={() => run(kind === 'github' ? { kind, url } : kind === 'paste' ? { kind, text } : { kind })}>
                {busy ? 'Checking…' : kind === 'folder' || kind === 'zip' ? 'Choose…' : 'Check'}
              </button>
            </div>
          </div>
        ) : (
          <div className="skp-pad">
            <p className="skp-hint">From {preview.source.label}. Files are held in quarantine until you install. Imported skills are installed <b>turned off</b>.</p>
            <div className="skp-cands">
              {preview.skills.map((s) => (
                <div key={s.dir} className="skp-cand" data-import-candidate={s.dir || '.'}>
                  <div className="skp-n1"><span className="skp-mono">{s.name}</span>
                    {s.errors.length ? <span className="skp-tier skp-t-hi">invalid</span> : (
                      <select aria-label={`What to do with ${s.name}`} value={choices[s.dir]} onChange={(e) => setChoices({ ...choices, [s.dir]: e.target.value as SkillImportChoice })}>
                        {s.collision ? (
                          <>
                            {!s.collisionBuiltin && <option value="replace">Replace the installed one</option>}
                            <option value="rename">Keep both (rename)</option>
                            <option value="skip">Skip</option>
                          </>
                        ) : (<><option value="install">Install</option><option value="skip">Skip</option></>)}
                      </select>
                    )}
                  </div>
                  {s.description && <div className="skp-hint">{s.description}</div>}
                  {s.collision && <div className="skp-warn">A skill named {s.name} is already installed{s.collisionBuiltin ? ' (built in)' : ''}.</div>}
                  {s.ruleTier && !s.errors.length && (
                    <div className="skp-hint">Rule checks: <b>{s.ruleTier === 'low' ? 'no rule findings' : s.ruleTier}</b>{s.ruleFindings?.length ? ` — ${s.ruleFindings.slice(0, 3).map((f) => `${f.title} (${f.file}${f.line ? `:${f.line}` : ''})`).join('; ')}${s.ruleFindings.length > 3 ? ` and ${s.ruleFindings.length - 3} more` : ''}` : ''}</div>
                  )}
                  {s.neutralised?.map((n) => <div key={n} className="skp-warn">Will be removed from the stored copy: {n}</div>)}
                  {s.errors.map((e) => <div key={e} className="skp-err">{e}</div>)}
                  {s.warnings.map((w) => <div key={w} className="skp-warn">{w}</div>)}
                  {s.review && !s.errors.length
                    ? <div data-import-review=""><RiskBar scan={s.review} /><CoverageTable files={s.review.files} /><p className="skp-hint">Jev and Scan with LLM have not run. Nothing is sent anywhere before you install and choose to scan.</p></div>
                    : <ul className="skp-flist">
                      {s.files.map((f) => <li key={f.path}><span className="skp-mono">{f.path}</span><span className={`skp-kind skp-kind-${f.kind}`}>{f.kind === 'binary' ? 'cannot be screened' : f.kind}</span><span className="skp-mono skp-sub">{f.bytes.toLocaleString()} B</span></li>)}
                    </ul>}
                </div>
              ))}
            </div>
            {error && <div className="skp-error" role="alert">{error}</div>}
            <div className="skp-btns skp-mt">
              <button className="skp-btn" onClick={close}>Cancel</button>
              <button className="skp-btn skp-btn-red" disabled={busy || count === 0} onClick={install}>Install {count} turned off</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
