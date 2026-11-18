import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Lock } from 'lucide-react'
import {
  fmtTokens, type SkillDraft, type SkillFileInfo, type SkillsSettings, type SkillSummary,
} from '../../../../shared/skills'
import type { SkillsBrowserTab } from '../../lib/skillHistory'
import { SkillImportDialog } from './SkillImportDialog'
import { SkillBuilder } from './SkillBuilder'
import { SecurityTab, OverrideDialog, tierText, needsOverride } from './SkillSecurity'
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

export function TierBadge({ tier, scanLabel }: { tier: SkillSummary['tier']; scanLabel?: SkillSummary['scanLabel'] }) {
  if (tier === 'builtin') return null
  const cls = tier === 'moderate' ? 'skp-t-mod' : tier === 'elevated' ? 'skp-t-elev' : tier === 'high' ? 'skp-t-hi' : tier === 'review' ? 'skp-t-rev' : 'skp-t-grey'
  return <span className={`skp-tier ${cls}`}>{tierText({ tier, scanLabel })}</span>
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

function SettingsBlock({ s, save }: { s: SkillsSettings; save: (p: Partial<SkillsSettings>) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="skp-settings">
      <div className="skp-row">
        <div><div className="skp-title">Use skills</div><div className="skp-hint">Off: no skill index in the prompt, no load_skill tool, and /commands are sent as plain text.</div></div>
        <Switch label="Use skills" checked={s.enabled} onChange={(enabled) => save({ enabled })} />
      </div>
      <div className="skp-row">
        <div><div className="skp-title">Auto-select skills</div><div className="skp-hint">Load up to two skills whose description matches your message (shown as "auto" on the reply). Turn one off per skill with "Never auto-load".</div></div>
        <Switch label="Auto-select skills" checked={s.autoSelect} disabled={!s.enabled} onChange={(autoSelect) => save({ autoSelect })} />
      </div>
      <button className="skp-more" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} Prompt budget and experimental options
      </button>
      {open && (
        <div className="skp-adv">
          <div className="skp-grid">
            <NumberField label="Index entries (max)" value={s.indexMaxEntries} min={0} max={200} onCommit={(indexMaxEntries) => save({ indexMaxEntries })} />
            <NumberField label="Index tokens (max)" value={s.indexMaxTokens} min={100} max={10000} onCommit={(indexMaxTokens) => save({ indexMaxTokens })} />
            <NumberField label="Skill bodies per turn (tokens)" value={s.bodyBudgetTokens} min={500} max={32000} onCommit={(bodyBudgetTokens) => save({ bodyBudgetTokens })} />
            <NumberField label="Auto-select similarity (0.30–0.95)" value={s.autoThreshold} min={0.3} max={0.95} step={0.01} onCommit={(autoThreshold) => save({ autoThreshold })} />
          </div>
          <div className="skp-row">
            <div><div className="skp-title">Scan skills automatically</div>
              <div className="skp-hint">Rule checks always run on import and on change. This controls the model screener; without it the scan is queued.</div></div>
            <select className="skp-select" aria-label="Scan skills automatically" value={s.autoScan} onChange={(e) => save({ autoScan: e.target.value as SkillsSettings['autoScan'] })}>
              <option value="off">Off</option><option value="import">On import and update</option><option value="change">On every change</option>
            </select>
          </div>
          <div className="skp-row">
            <div><div className="skp-title">Model screener <span className="skp-exp">uncalibrated</span></div>
              <div className="skp-hint">Sends skill text to the OpenRouter Decisions API ({s.screenerModel}) when an OpenRouter key is set. Off until its thresholds are calibrated.</div></div>
            <Switch label="Model screener" checked={s.modelScreener} onChange={(modelScreener) => save({ modelScreener })} />
          </div>
          <div className="skp-row">
            <div><div className="skp-title">Skill scripts</div>
              <div className="skp-hint">Scripts in skills cannot run yet: the sandboxed runner for skills is not built. They are listed, screened and flagged.</div></div>
            <Switch label="Skill scripts" checked={false} disabled onChange={() => {}} />
          </div>
          <div className="skp-row">
            <div><div className="skp-title">Split the base prompt into built-in skills <span className="skp-exp">experimental</span></div>
              <div className="skp-hint">Chart, diagram, SVG and stock-tool rules leave the system prompt and load as skills when needed. Off until a chart-quality comparison shows no regression.</div></div>
            <Switch label="Split the base prompt" checked={s.promptSplit} onChange={(promptSplit) => save({ promptSplit })} />
          </div>
        </div>
      )}
    </div>
  )
}

function Overview({ sk, budget }: { sk: SkillSummary; budget: { indexTokens: number; indexCap: number; bodyBudget: number } | null }) {
  return (
    <div className="skp-pad">
      <p className="skp-desc">{sk.description}</p>
      {sk.lockReason && <div className="skp-callout"><Lock size={11} /> {sk.lockReason}</div>}
      <dl className="skp-kv">
        <dt>Activation</dt><dd>{sk.noAuto ? 'Slash · model-invoked (auto-select off for this skill)' : 'Slash · auto-select · model-invoked'}
          {' '}<button className="skp-link" onClick={() => void window.api.skillsNoAuto(sk.slug, !sk.noAuto)}>{sk.noAuto ? 'Allow auto-select' : 'Never auto-load'}</button></dd>
        <dt>Index cost</dt><dd className="skp-mono">{sk.indexTokens.toLocaleString()} tokens (in the prompt while enabled)</dd>
        <dt>Body cost</dt><dd className="skp-mono">{sk.bodyTokens.toLocaleString()} tokens (only when active)</dd>
        <dt>Last used</dt><dd>{sk.lastUsedAt ? `${ago(sk.lastUsedAt)} · ${sk.useCount} load${sk.useCount === 1 ? '' : 's'}` : 'never'}</dd>
      </dl>
      {budget && (
        <>
          <div className="skp-cap">Prompt budget (all enabled skills)</div>
          <div className="skp-meter"><i style={{ width: `${Math.min(100, (budget.indexTokens / Math.max(1, budget.indexCap)) * 100)}%` }} /></div>
          <div className="skp-mono skp-sub">index {budget.indexTokens.toLocaleString()} / {budget.indexCap.toLocaleString()} tok · bodies up to {budget.bodyBudget.toLocaleString()} tok per turn</div>
        </>
      )}
    </div>
  )
}

function Files({ sk }: { sk: SkillSummary }) {
  const [files, setFiles] = useState<SkillFileInfo[]>([])
  const [viewing, setViewing] = useState<{ path: string; text: string | null } | null>(null)
  useEffect(() => { window.api.skillsFiles(sk.slug).then(setFiles).catch(() => setFiles([])); setViewing(null) }, [sk.slug, sk.contentHash])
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
      {viewing && <pre className="skp-viewer" aria-label={`Contents of ${viewing.path}`}>{viewing.text ?? '(cannot be shown)'}</pre>}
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
        {sk.inBasePrompt && <><dt>Note</dt><dd>Its rules are still part of the base prompt (the split option is off), so it costs nothing extra and is not listed.</dd></>}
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
  const [budget, setBudget] = useState<{ indexTokens: number; indexCap: number; bodyBudget: number } | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [sel, setSel] = useState<string | null>(pendingSkillSelection.value?.slug ?? null)
  const [tab, setTab] = useState<SkillsBrowserTab>(pendingSkillSelection.value?.tab ?? 'overview')
  const [error, setError] = useState<string | null>(null)
  const [importing, setImporting] = useState<{ url?: string } | null>(null)
  const [overriding, setOverriding] = useState<SkillSummary | null>(null)
  const [drafts, setDrafts] = useState<SkillDraft[]>([])
  const [editing, setEditing] = useState<SkillDraft | 'new' | null>(null)
  const [opened, setOpened] = useState<Set<string>>(new Set())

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
      {overriding && <OverrideDialog sk={overriding} findingsOpened={opened.has(overriding.slug)} onClose={() => setOverriding(null)} onDone={() => { setOverriding(null); refresh() }} />}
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
                <div className="skp-n1"><span>{s.slug}</span>{s.origin === 'builtin' ? null : <TierBadge tier={s.tier} scanLabel={s.scanLabel} />}</div>
                <div className="skp-n2">
                  <span>{s.origin === 'builtin' ? 'built-in' : s.origin}</span><span>{fmtTokens(s.bodyTokens)} tok</span>
                  {s.inBasePrompt ? <span className="skp-inbase">in base prompt</span>
                    : <Switch label={`Enable ${s.slug}`} checked={s.enabled} onChange={(on) => toggle(s, on)} />}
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
                <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'skp-on' : ''} onClick={() => { setTab(k); if (k === 'security') setOpened((o) => new Set(o).add(sk.slug)) }}>{label}</button>
              ))}
            </div>
            {tab === 'overview' && <Overview sk={sk} budget={budget} />}
            {tab === 'files' && <Files sk={sk} />}
            {tab === 'impact' && <Impact sk={sk} />}
            {tab === 'security' && <SecurityTab sk={sk} onOverride={() => setOverriding(sk)} />}
            {tab === 'source' && <Source sk={sk} onReimport={(url) => setImporting({ url })} />}
          </div>
        )}
      </div>
      )}
    </div>
  )
}
