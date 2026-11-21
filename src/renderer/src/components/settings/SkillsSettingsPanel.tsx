import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Lock } from 'lucide-react'
import {
  fmtTokens, type SkillDraft, type SkillFileInfo, type SkillsSettings, type SkillSummary,
} from '../../../../shared/skills'
import type { SkillsBrowserTab } from '../../lib/skillHistory'
import { SkillImportDialog } from './SkillImportDialog'
import { SkillBuilder } from './SkillBuilder'
import { SecurityTab, OverrideDialog, tierText, needsOverride, isApproved } from './SkillSecurity'
import './skillsPanel.css'

/**
 * Settings → Skills (SKILLS spec §06 browser, §12 settings; mockup 1). Lists built-in, created and imported skills
 * with filters, an enable switch, tier badge and token cost; the detail pane has Overview, Files, Prompt impact,
 * Security and Source tabs. The renderer never reads skill files itself: every view goes through skills:* IPC.
 */

/** Set by a chat row's "Open in Skills browser" before Settings opens (Layout owns the event). */
export const pendingSkillSelection: { value: { slug?: string; tab?: SkillsBrowserTab } | null } = { value: null }

type Filter = 'all' | 'builtin' | 'created' | 'imported'
const TABS: Array<[SkillsBrowserTab, string]> = [['overview', 'Overview'], ['files', 'Files'], ['impact', 'Prompt impact'], ['security', 'Security'], ['source', 'Source']]

export function TierBadge({ tier, scanLabel, approved }: { tier: SkillSummary['tier']; scanLabel?: SkillSummary['scanLabel']; approved?: boolean }) {
  if (tier === 'builtin') return null
  const cls = tier === 'moderate' ? 'skp-t-mod' : tier === 'elevated' ? 'skp-t-elev' : tier === 'high' ? 'skp-t-hi' : tier === 'review' ? 'skp-t-rev' : 'skp-t-grey'
  return <span className={`skp-tier ${cls}`}>{tierText({ tier, scanLabel })}{approved && <span className="skp-approved-mark" data-approved="" title="You approved this version"> · approved</span>}</span>
}

export function Switch({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      role="switch" aria-label={label} aria-checked={checked} disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onChange(!checked) }}
      className={`skp-sw${checked ? ' skp-sw-on' : ''}`}
    />
  )
}

function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} minutes ago`
  if (s < 86400) return `${Math.round(s / 3600)} hours ago`
  return `${Math.round(s / 86400)} days ago`
}

function NumberField({ label, value, min, max, step = 1, onCommit }: { label: string; value: number; min: number; max: number; step?: number; onCommit: (n: number) => void }) {
  const [v, setV] = useState(String(value))
  useEffect(() => setV(String(value)), [value])
  return (
    <label className="skp-num">
      <span>{label}</span>
      <input type="number" min={min} max={max} step={step} value={v} onChange={(e) => setV(e.target.value)}
        onBlur={() => { const n = Number(v); if (Number.isFinite(n)) onCommit(n); else setV(String(value)) }} />
    </label>
  )
}

/** Settings → Skills → Scanning (SKILL_SCREENER_SPEC §08, screen 6): three layers; Scan with LLM always exists. */
function ScanningSettings({ s, save }: { s: SkillsSettings; save: (p: Partial<SkillsSettings>) => void }) {
  return (
    <div data-scanning-settings="">
      <div className="skp-cap">Scanning</div>
      <div className="skp-row">
        <div><div className="skp-title">Rule checks</div>
          <div className="skp-hint">Always on. Runs locally on import and whenever a skill changes. Catches known patterns.</div></div>
        <span className="skp-chip"><i />always</span>
      </div>
      <div className="skp-row">
        <div><div className="skp-title">Scan with LLM</div>
          <div className="skp-hint">Always available. Uses the model selected in chat, with no tools, outside the agent loop. Whether the text leaves this machine depends on that model, and is shown before every scan.</div></div>
        <span className="skp-chip"><i />available</span>
      </div>
      <div className="skp-row">
        <div><div className="skp-title">Jev screener</div>
          <div className="skp-hint">Adds the OpenRouter Decisions API ({s.screenerModel}) as a second, independent reading. Sends skill text to OpenRouter. Needs an OpenRouter key.</div></div>
        <Switch label="Jev screener" checked={s.modelScreener} onChange={(modelScreener) => save({ modelScreener })} />
      </div>
      <div className="skp-row">
        <div><div className="skp-title">Scan automatically</div>
          <div className="skp-hint">Which layers run on import and on change. Rule checks always run; Scan with LLM never runs automatically. Jev runs only after you have confirmed sending text to OpenRouter.</div></div>
        <select className="skp-select" aria-label="Scan automatically" value={s.autoScan} onChange={(e) => save({ autoScan: e.target.value as SkillsSettings['autoScan'] })}>
          <option value="off">Rules only</option><option value="import">Rules + Jev on import and update</option><option value="change">Rules + Jev on every change</option>
        </select>
      </div>
      <div className="skp-row">
        <div><div className="skp-title">Ask before sending text off this machine</div>
          <div className="skp-hint">Applies to Jev and to Scan with LLM when the selected model is on another computer or in the cloud.{s.llmScanThisMachineConfirmed && <> Models on this machine: not asked. <button className="skp-lk" onClick={() => save({ llmScanThisMachineConfirmed: false })}>Ask again</button></>}</div></div>
        <Switch label="Ask before sending text off this machine" checked={s.askBeforeSendingOffMachine} onChange={(askBeforeSendingOffMachine) => save({ askBeforeSendingOffMachine })} />
      </div>
      <table className="skp-table skp-avail" data-availability="">
        <thead><tr><th>situation</th><th>rules</th><th>jev</th><th>scan with LLM</th></tr></thead>
        <tbody>
          <tr><td>No OpenRouter key</td><td>yes</td><td>—</td><td>yes</td></tr>
          <tr><td>Key set, Jev off</td><td>yes</td><td>off</td><td>yes</td></tr>
          <tr><td>Key set, Jev on</td><td>yes</td><td>yes</td><td>yes</td></tr>
          <tr><td>No model selected, or provider not set up</td><td>yes</td><td>if set up</td><td>—</td></tr>
        </tbody>
      </table>
      <p className="skp-hint">A button that cannot run is disabled with the reason on hover.</p>
    </div>
  )
}

function SettingsBlock({ s, save }: { s: SkillsSettings; save: (p: Partial<SkillsSettings>) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="skp-settings" data-skills-settings="">
      <div className="skp-row">
        <div><div className="skp-title">Use skills</div><div className="skp-hint">Off: no skill index in the prompt, no load_skill tool, and /commands are sent as plain text.</div></div>
        <Switch label="Use skills" checked={s.enabled} onChange={(enabled) => save({ enabled })} />
      </div>
      <button className="skp-more" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} Index limits, scanning and scripts
      </button>
      {open && (
        <div className="skp-adv">
          <div className="skp-grid">
            <NumberField label="Index entries (max)" value={s.indexMaxEntries} min={0} max={200} onCommit={(indexMaxEntries) => save({ indexMaxEntries })} />
            <NumberField label="Index tokens (max)" value={s.indexMaxTokens} min={100} max={10000} onCommit={(indexMaxTokens) => save({ indexMaxTokens })} />
          </div>
          <ScanningSettings s={s} save={save} />
          <div className="skp-row">
            <div><div className="skp-title">Skill scripts</div>
              <div className="skp-hint">Off by default. On: a skill you loaded can run one of its bundled scripts after you approve that exact file. Scripts run in a sandbox with no network, can read only the skill's folder and write only a temporary folder. Skills rated Elevated, High or Needs review, or not yet rated, cannot run scripts.</div></div>
            <Switch label="Skill scripts" checked={s.scriptsEnabled} onChange={(scriptsEnabled) => save({ scriptsEnabled })} />
          </div>
        </div>
      )}
    </div>
  )
}

function Overview({ sk, budget, onPin }: { sk: SkillSummary; budget: { indexTokens: number; indexCap: number } | null; onPin: (on: boolean) => void }) {
  return (
    <div className="skp-pad">
      <p className="skp-desc">{sk.description}</p>
      {sk.lockReason && <div className="skp-callout"><Lock size={11} /> {sk.lockReason}</div>}
      <div className="skp-row" data-skill-pin="">
        <div><div className="skp-title">Always include in prompt</div>
          <div className="skp-hint skp-mono">index {sk.indexTokens.toLocaleString()} tok · body {sk.bodyTokens.toLocaleString()} tok · {sk.pinned ? `pinned adds ${sk.bodyTokens.toLocaleString()} tokens to every turn` : 'pinning adds the body to every turn, for models that do not call load_skill'}</div></div>
        <Switch label={`Always include ${sk.slug} in prompt`} checked={!!sk.pinned} onChange={onPin} />
      </div>
      <dl className="skp-kv">
        <dt>Activation</dt><dd>/{sk.slug} · model-invoked (load_skill)</dd>
        <dt>Index cost</dt><dd className="skp-mono">{sk.indexTokens.toLocaleString()} tokens (in the prompt while enabled)</dd>
        <dt>Body cost</dt><dd className="skp-mono">{sk.bodyTokens.toLocaleString()} tokens (only when active)</dd>
        <dt>Last used</dt><dd>{sk.lastUsedAt ? `${ago(sk.lastUsedAt)} · ${sk.useCount} load${sk.useCount === 1 ? '' : 's'}` : 'never'}</dd>
      </dl>
      {budget && (
        <>
          <div className="skp-cap">Prompt budget (all enabled skills)</div>
          <div className="skp-meter"><i style={{ width: `${Math.min(100, (budget.indexTokens / Math.max(1, budget.indexCap)) * 100)}%` }} /></div>
          <div className="skp-mono skp-sub">index {budget.indexTokens.toLocaleString()} / {budget.indexCap.toLocaleString()} tok</div>
        </>
      )}
    </div>
  )
}

/** focus: "Open file at line" from a Security finding opens that file here, scrolled to the line. */
function Files({ sk, focus }: { sk: SkillSummary; focus?: { path: string; line?: number } | null }) {
  const [files, setFiles] = useState<SkillFileInfo[]>([])
  const [viewing, setViewing] = useState<{ path: string; text: string | null; line?: number } | null>(null)
  const hit = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    window.api.skillsFiles(sk.slug).then(setFiles).catch(() => setFiles([]))
    setViewing(null)
    if (focus) window.api.skillsFileText(sk.slug, focus.path).then((text) => setViewing({ path: focus.path, text, line: focus.line })).catch(() => {})
  }, [sk.slug, sk.contentHash, focus])
  useEffect(() => { hit.current?.scrollIntoView?.({ block: 'center' }) }, [viewing])
  return (
    <div className="skp-pad">
      <ul className="skp-files">
        {files.map((f) => (
          <li key={f.path}>
            <button disabled={f.kind === 'binary'} onClick={() => window.api.skillsFileText(sk.slug, f.path).then((text) => setViewing({ path: f.path, text }))}>
              <span className="skp-mono">{f.path}</span>
              <span className={`skp-kind skp-kind-${f.kind}`}>{f.kind === 'binary' ? 'cannot be screened' : f.kind}</span>
              <span className="skp-mono skp-sub">{f.kind === 'binary' ? `${f.bytes.toLocaleString()} B` : `${fmtTokens(f.tokens)} tok`}</span>
            </button>
          </li>
        ))}
      </ul>
      {viewing && (viewing.line && viewing.text !== null
        ? <pre className="skp-viewer" aria-label={`Contents of ${viewing.path}`}>{viewing.text.split('\n').map((l, i) => (
          <div key={i} ref={i + 1 === viewing.line ? hit : undefined} className={i + 1 === viewing.line ? 'skp-line-hit' : undefined} data-line={i + 1}><span className="skp-ln">{i + 1}</span>{l}</div>
        ))}</pre>
        : <pre className="skp-viewer" aria-label={`Contents of ${viewing.path}`}>{viewing.text ?? '(cannot be shown)'}</pre>)}
    </div>
  )
}

function Impact({ sk }: { sk: SkillSummary }) {
  return (
    <div className="skp-pad">
      <dl className="skp-kv">
        <dt>Index line</dt><dd className="skp-mono">{sk.indexTokens} tok on every request while enabled</dd>
        <dt>Body</dt><dd className="skp-mono">{sk.bodyTokens.toLocaleString()} tok on the turns that load it</dd>
        <dt>Loads</dt><dd>{sk.useCount ?? 0}{sk.lastUsedAt ? ` · last ${ago(sk.lastUsedAt)}` : ''}</dd>
        {sk.pinned && <><dt>Pinned</dt><dd className="skp-mono">body inlined on every request ({sk.bodyTokens.toLocaleString()} tok)</dd></>}
      </dl>
    </div>
  )
}

function Source({ sk, onReimport }: { sk: SkillSummary; onReimport: (url: string) => void }) {
  const [upd, setUpd] = useState<string | null>(null)
  const [newer, setNewer] = useState(false)
  useEffect(() => { setUpd(null); setNewer(false) }, [sk.slug, sk.sourceRef])
  const check = () => {
    setUpd('Checking…')
    window.api.skillsCheckUpdate(sk.slug)
      .then((r) => { setNewer(r.updateAvailable); setUpd(r.updateAvailable ? `A newer commit is available (${r.latestRef.slice(0, 7)}). Updates are never applied silently: review it as a re-import.` : `Up to date (${r.currentRef.slice(0, 7)}).`) })
      .catch((e) => setUpd(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')))
  }
  return (
    <div className="skp-pad">
      <dl className="skp-kv">
        <dt>Origin</dt><dd>{sk.origin === 'builtin' ? 'Ships with the app' : sk.origin === 'created' ? 'Created in this app' : 'Imported'}</dd>
        {sk.sourceUrl && <><dt>Source</dt><dd className="skp-mono">{sk.sourceUrl}</dd></>}
        {sk.sourceRef && <><dt>Pinned commit</dt><dd className="skp-mono">{sk.sourceRef.slice(0, 12)}</dd></>}
        <dt>Content hash</dt><dd className="skp-mono">{sk.contentHash.slice(0, 12)}…</dd>
        <dt>Installed</dt><dd>{new Date(sk.installedAt).toLocaleString()}</dd>
        <dt>Updated</dt><dd>{new Date(sk.updatedAt).toLocaleString()}</dd>
      </dl>
      {sk.sourceUrl?.startsWith('https://github.com/') && (
        <div className="skp-btns skp-start skp-mt">
          <button className="skp-btn" onClick={check}>Check for update</button>
          {newer && <button className="skp-btn skp-btn-red" onClick={() => onReimport(sk.sourceUrl!)}>Review update</button>}
        </div>
      )}
      {upd && <p className="skp-hint skp-mt" role="status">{upd}</p>}
    </div>
  )
}

export function SkillsSettingsPanel() {
  const [list, setList] = useState<SkillSummary[]>([])
  const [settings, setSettings] = useState<SkillsSettings | null>(null)
  const [budget, setBudget] = useState<{ indexTokens: number; indexCap: number } | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [sel, setSel] = useState<string | null>(pendingSkillSelection.value?.slug ?? null)
  const [tab, setTab] = useState<SkillsBrowserTab>(pendingSkillSelection.value?.tab ?? 'overview')
  const [error, setError] = useState<string | null>(null)
  const [importing, setImporting] = useState<{ url?: string } | null>(null)
  const [overriding, setOverriding] = useState<SkillSummary | null>(null)
  const [drafts, setDrafts] = useState<SkillDraft[]>([])
  const [editing, setEditing] = useState<SkillDraft | 'new' | null>(null)
  const [opened, setOpened] = useState<Set<string>>(new Set())
  const [fileFocus, setFileFocus] = useState<{ path: string; line?: number } | null>(null)

  const refresh = useCallback(() => {
    window.api.skillsList().then(setList).catch(() => setList([]))
    window.api.skillsBudget().then(setBudget).catch(() => setBudget(null))
    window.api.skillsDrafts?.().then(setDrafts).catch(() => setDrafts([]))
  }, [])
  useEffect(() => {
    pendingSkillSelection.value = null
    refresh()
    window.api.skillsGetSettings().then(setSettings).catch(() => {})
    return window.api.onSkillsChanged(refresh)
  }, [refresh])

  const save = (patch: Partial<SkillsSettings>) => {
    if (!settings) return
    window.api.skillsSaveSettings({ ...settings, ...patch }).then((s) => { setSettings(s); refresh() }).catch((e) => setError(String(e?.message ?? e)))
  }
  const counts = useMemo(() => ({
    all: list.length,
    builtin: list.filter((s) => s.origin === 'builtin').length,
    created: list.filter((s) => s.origin === 'created').length,
    imported: list.filter((s) => s.origin === 'imported').length,
  }), [list])
  const shown = list.filter((s) => filter === 'all' || s.origin === filter)
  const sk = list.find((s) => s.slug === sel) ?? shown[0] ?? null

  const toggle = (s: SkillSummary, on: boolean) => {
    setError(null)
    if (on && needsOverride(s.tier) && s.trustState !== 'override') { setOverriding(s); return }
    window.api.skillsSetEnabled(s.slug, on).then(refresh).catch((e) => setError(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')))
  }
  const remove = (s: SkillSummary) => {
    if (!window.confirm(`Remove ${s.slug}? Its files are deleted from this app's skills folder.`)) return
    window.api.skillsRemove(s.slug).then(() => { setSel(null); refresh() }).catch((e) => setError(String(e?.message ?? e)))
  }

  return (
    <div className="skp" data-skills-panel="">
      <div className="skp-top">
        <div>
          <h2 className="skp-h">Skills</h2>
          <p className="skp-hint">Instructions the model loads only when a task needs them: type /name, or let the model call load_skill.</p>
        </div>
        <div className="skp-btns">
          <button className="skp-btn" onClick={() => setImporting({})}>Import</button>
          <button className="skp-btn skp-btn-red" onClick={() => setEditing('new')}>+ New</button>
        </div>
      </div>
      {settings && <SettingsBlock s={settings} save={save} />}
      {overriding && <OverrideDialog sk={overriding} findingsOpened={opened.has(overriding.slug)} onClose={() => setOverriding(null)} onDone={() => { setOverriding(null); refresh() }}
        onShowFindings={() => { setSel(overriding.slug); setTab('security'); setOpened((o) => new Set(o).add(overriding.slug)); setOverriding(null) }} />}
      {importing && <SkillImportDialog initialUrl={importing.url} onClose={() => { setImporting(null); refresh() }} />}
      {error && <div className="skp-error" role="alert">{error}</div>}
      {editing ? (
        <SkillBuilder key={editing === 'new' ? 'new' : editing.id} draft={editing === 'new' ? null : editing}
          onDone={(pub) => { setEditing(null); if (pub) { setSel(pub.slug); setTab('overview') } refresh() }} />
      ) : (
      <div className="skp-browser">
        <div className="skp-side">
          <div className="skp-seg" role="tablist" aria-label="Filter skills">
            {(['all', 'builtin', 'created', 'imported'] as Filter[]).map((f) => (
              <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? 'skp-on' : ''} onClick={() => setFilter(f)}>
                {f === 'all' ? 'All' : f === 'builtin' ? 'Built-in' : f[0].toUpperCase() + f.slice(1)} {counts[f]}
              </button>
            ))}
          </div>
          {drafts.length > 0 && (
            <div className="skp-drafts" aria-label="Drafts">
              <div className="skp-cap skp-pad-x">Drafts</div>
              {drafts.map((d) => (
                <button key={d.id} className="skp-item skp-draft" onClick={() => setEditing(d)}>
                  <div className="skp-n1"><span>{d.name || 'untitled'}</span><span className="skp-tier skp-t-grey">draft</span></div>
                  <div className="skp-n2"><span>{d.author === 'model' ? 'by the model' : d.fromSlug ? `editing ${d.fromSlug}` : 'new'}</span></div>
                </button>
              ))}
            </div>
          )}
          <div role="listbox" aria-label="Skills">
            {shown.map((s) => (
              <div key={s.id} role="option" aria-selected={sk?.id === s.id} tabIndex={0}
                className={`skp-item${sk?.id === s.id ? ' skp-item-on' : ''}${s.lockReason && s.enabled ? ' skp-item-lock' : ''}`}
                onClick={() => setSel(s.slug)} onKeyDown={(e) => { if (e.key === 'Enter') setSel(s.slug) }}>
                <div className="skp-n1"><span>{s.slug}</span>{s.origin === 'builtin' ? null : <TierBadge tier={s.tier} scanLabel={s.scanLabel} approved={isApproved(s)} />}</div>
                <div className="skp-n2">
                  <span>{s.origin === 'builtin' ? 'built-in' : s.origin}</span><span>{fmtTokens(s.bodyTokens)} tok</span>
                  <Switch label={`Enable ${s.slug}`} checked={s.enabled} onChange={(on) => toggle(s, on)} />
                </div>
              </div>
            ))}
            {shown.length === 0 && <div className="skp-empty">No {filter === 'all' ? '' : filter + ' '}skills yet.</div>}
          </div>
        </div>
        {sk && (
          <div className="skp-main">
            <div className="skp-pad skp-headrow">
              <div>
                <div className="skp-name">{sk.slug}</div>
                <div className="skp-mono skp-sub">{sk.origin === 'builtin' ? 'built-in' : sk.origin} · /{sk.slug}</div>
              </div>
              <div className="skp-btns">
                {sk.origin !== 'builtin' && <button className="skp-btn" onClick={() => window.api.skillsDraftFrom(sk.slug, 'edit').then(setEditing).catch((e) => setError(String(e?.message ?? e)))}>Edit</button>}
                <button className="skp-btn" onClick={() => window.api.skillsDraftFrom(sk.slug, 'duplicate').then(setEditing).catch((e) => setError(String(e?.message ?? e)))}>Duplicate</button>
                <button className="skp-btn" onClick={() => window.api.skillsExport(sk.slug).catch((e) => setError(String(e?.message ?? e)))}>Export</button>
                {sk.origin !== 'builtin' && <button className="skp-btn" onClick={() => remove(sk)}>Remove</button>}
              </div>
            </div>
            <div className="skp-tabs" role="tablist">
              {TABS.map(([k, label]) => (
                <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'skp-on' : ''} onClick={() => { setTab(k); setFileFocus(null); if (k === 'security') setOpened((o) => new Set(o).add(sk.slug)) }}>{label}</button>
              ))}
            </div>
            {tab === 'overview' && <Overview sk={sk} budget={budget} onPin={(on) => window.api.skillsSetPinned(sk.slug, on).then(refresh).catch((e) => setError(String(e?.message ?? e)))} />}
            {tab === 'files' && <Files sk={sk} focus={fileFocus} />}
            {tab === 'impact' && <Impact sk={sk} />}
            {tab === 'security' && <SecurityTab sk={sk} onOverride={() => setOverriding(sk)} onOpenFile={(path, line) => { setFileFocus({ path, line }); setTab('files') }} />}
            {tab === 'source' && <Source sk={sk} onReimport={(url) => setImporting({ url })} />}
          </div>
        )}
      </div>
      )}
    </div>
  )
}
